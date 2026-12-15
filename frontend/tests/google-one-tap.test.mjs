import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { requestGoogleOneTapIdToken } from '@/lib/google-one-tap';

function makeNotification(overrides = {}) {
  return {
    isDisplayed: () => false,
    isNotDisplayed: () => false,
    getNotDisplayedReason: () => '',
    isSkippedMoment: () => false,
    getSkippedReason: () => '',
    isDismissedMoment: () => false,
    getDismissedReason: () => '',
    ...overrides,
  };
}

describe('google-one-tap helper', () => {
  it('returns credential and matching rawNonce while passing SHA-256 hashedNonce to GIS initialize', async () => {
    let capturedConfig = null;
    const mockApi = {
      cancel: () => {},
      initialize: (cfg) => {
        capturedConfig = cfg;
      },
      prompt: (listener) => {
        listener?.(makeNotification({ isDisplayed: () => true }));
        setTimeout(() => {
          listener?.(
            makeNotification({
              isDismissedMoment: () => true,
              getDismissedReason: () => 'credential_returned',
            })
          );
          capturedConfig.callback({ credential: 'eyJ.onetap.jwt' });
        }, 10);
      },
    };

    const res = await requestGoogleOneTapIdToken({
      clientId: 'test-client-id',
      getGoogleIdApi: async () => mockApi,
    });

    expect(res.status).toBe('credential');
    if (res.status === 'credential') {
      expect(res.idToken).toBe('eyJ.onetap.jwt');
      const expectedHashed = createHash('sha256').update(res.rawNonce).digest('hex');
      expect(capturedConfig.nonce).toBe(expectedHashed);
      expect(capturedConfig.client_id).toBe('test-client-id');
    }
  });

  it('returns unavailable immediately when One Tap is not displayed or skipped', async () => {
    const notDisplayedApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        listener?.(
          makeNotification({
            isNotDisplayed: () => true,
            getNotDisplayedReason: () => 'opt_out_or_no_session',
          })
        );
      },
    };

    const res1 = await requestGoogleOneTapIdToken({
      getGoogleIdApi: async () => notDisplayedApi,
    });
    expect(res1).toEqual({
      status: 'unavailable',
      reason: 'opt_out_or_no_session',
    });

    const skippedApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        listener?.(
          makeNotification({
            isSkippedMoment: () => true,
            getSkippedReason: () => 'issuing_failed',
          })
        );
      },
    };

    const res2 = await requestGoogleOneTapIdToken({
      getGoogleIdApi: async () => skippedApi,
    });
    expect(res2).toEqual({
      status: 'unavailable',
      reason: 'issuing_failed',
    });
  });

  it('returns dismissed (without fallback redirect) when user explicitly closes One Tap or FedCM popup', async () => {
    const dismissedApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        listener?.(makeNotification({ isDisplayed: () => true }));
        setTimeout(() => {
          listener?.(
            makeNotification({
              isDismissedMoment: () => true,
              getDismissedReason: () => 'cancel_called',
            })
          );
        }, 10);
      },
    };

    const res = await requestGoogleOneTapIdToken({
      getGoogleIdApi: async () => dismissedApi,
    });
    expect(res).toEqual({ status: 'dismissed' });

    // FedCM mode reports manual X button close via isSkippedMoment + reason === 'user_cancel'
    const fedCmCancelledApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        setTimeout(() => {
          listener?.(
            makeNotification({
              isSkippedMoment: () => true,
              getSkippedReason: () => 'user_cancel',
            })
          );
        }, 10);
      },
    };

    const fedCmRes = await requestGoogleOneTapIdToken({
      getGoogleIdApi: async () => fedCmCancelledApi,
    });
    expect(fedCmRes).toEqual({ status: 'dismissed' });

    // Chrome 128+ FedCM privacy behavior:
    // 1) When popup WAS shown and user clicks X after >=500ms, GIS fires isSkippedMoment('issuing_failed' | 'unknown_reason') -> must be 'dismissed'
    const fedCmDelayedCloseApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        setTimeout(() => {
          listener?.(
            makeNotification({
              isSkippedMoment: () => true,
              getSkippedReason: () => 'issuing_failed',
            })
          );
        }, 60);
      },
    };

    const delayedCloseRes = await requestGoogleOneTapIdToken({
      hasNativeFedCm: true,
      fedCmDisplayThresholdMs: 40,
      getGoogleIdApi: async () => fedCmDelayedCloseApi,
    });
    expect(delayedCloseRes).toEqual({ status: 'dismissed' });

    // 2) When FedCM is in cooldown, Chrome delays isNotDisplayed() by ~1s for anti-fingerprinting.
    // Because isNotDisplayed() means NO popup was ever shown, it MUST still return 'unavailable' (fallback)!
    const fedCmCooldownDelayedNotDisplayedApi = {
      cancel: () => {},
      initialize: () => {},
      prompt: (listener) => {
        setTimeout(() => {
          listener?.(
            makeNotification({
              isNotDisplayed: () => true,
              getNotDisplayedReason: () => 'suppressed_by_user',
            })
          );
        }, 60);
      },
    };

    const cooldownRes = await requestGoogleOneTapIdToken({
      hasNativeFedCm: true,
      fedCmDisplayThresholdMs: 40,
      getGoogleIdApi: async () => fedCmCooldownDelayedNotDisplayedApi,
    });
    expect(cooldownRes).toEqual({
      status: 'unavailable',
      reason: 'suppressed_by_user',
    });
  });

  it('falls back with prompt_timeout if prompt hangs without displaying, but waits once displayed', async () => {
    let cancelCalled = 0;
    const hangingApi = {
      cancel: () => {
        cancelCalled += 1;
      },
      initialize: () => {},
      prompt: () => {
        // Never calls listener
      },
    };

    const timeoutRes = await requestGoogleOneTapIdToken({
      promptTimeoutMs: 40,
      getGoogleIdApi: async () => hangingApi,
    });
    expect(timeoutRes).toEqual({
      status: 'unavailable',
      reason: 'prompt_timeout',
    });
    expect(cancelCalled).toBeGreaterThanOrEqual(2); // initial cancel + timeout cancel

    // Once isDisplayed() fires, promptTimeoutMs must NOT cancel while user thinks
    let displayedConfig = null;
    const displayedApi = {
      cancel: () => {},
      initialize: (cfg) => {
        displayedConfig = cfg;
      },
      prompt: (listener) => {
        listener?.(makeNotification({ isDisplayed: () => true }));
        setTimeout(() => {
          displayedConfig.callback({ credential: 'eyJ.delayed.choice' });
        }, 70);
      },
    };

    const patientRes = await requestGoogleOneTapIdToken({
      promptTimeoutMs: 30,
      getGoogleIdApi: async () => displayedApi,
    });
    expect(patientRes.status).toBe('credential');
  });

  it('returns script_load_failed when GIS script fails to load', async () => {
    const res = await requestGoogleOneTapIdToken({
      getGoogleIdApi: async () => null,
    });
    expect(res).toEqual({
      status: 'unavailable',
      reason: 'script_load_failed',
    });
  });
});
