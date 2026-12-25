'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { supabase } from '@/lib/supabase';
import { sendGAEvent } from '@/lib/analytics';
import { reportBlockingError } from '@/lib/alert';
import { startGoogleOAuthFlow, clearGoogleOAuthStorage, shouldUseDirectGoogleOAuth } from '@/lib/google-oauth';
import { preloadGoogleOneTapScript } from '@/lib/google-one-tap';
import {
    detectInAppBrowser,
    buildAuthCallbackRedirectUrl,
    persistAuthReturnContext,
} from '@/lib/inapp-browser';

interface LoginPromptModalProps {
    isOpen: boolean;
    onClose: () => void;
    title?: string;
    description?: string;
}

export default function LoginPromptModal({
    isOpen,
    onClose,
    title = '마음에 드는 책, 책장에 쏙!',
    description = '3초 간편 로그인으로 내 책장에 모아두고\n도서관 갈 때 꺼내 보세요.'
}: LoginPromptModalProps) {
    const router = useRouter();
    const [isLoading, setIsLoading] = useState(false);

    // 외부 OAuth(카카오/구글) 창 이동 후 Back 키로 되돌아왔을 때 dimmed(disabled) 상태 해제
    useEffect(() => {
        const handleRestore = () => {
            setIsLoading(false);
        };

        window.addEventListener('pageshow', handleRestore);
        window.addEventListener('focus', handleRestore);
        document.addEventListener('visibilitychange', handleRestore);

        return () => {
            window.removeEventListener('pageshow', handleRestore);
            window.removeEventListener('focus', handleRestore);
            document.removeEventListener('visibilitychange', handleRestore);
        };
    }, []);

    // 일반 브라우저에서 모달이 열리면 Google One Tap 스크립트만 백그라운드 프리로드 (바텀팝업은 Google 버튼 클릭 시에만 노출)
    useEffect(() => {
        if (!isOpen || typeof window === 'undefined') return;
        if (detectInAppBrowser(navigator.userAgent).isInApp) return;
        if (!shouldUseDirectGoogleOAuth(window.location.hostname)) return;
        preloadGoogleOneTapScript().catch(() => { });
    }, [isOpen]);

    const handleSocialLogin = async (provider: 'kakao' | 'google') => {
        setIsLoading(true);
        const activeReturnUrl =
            typeof window !== 'undefined'
                ? sessionStorage.getItem('returnUrl') || window.location.pathname + window.location.search
                : '/';
        const activePendingAction =
            typeof window !== 'undefined' ? sessionStorage.getItem('pendingAction') : null;
        if (typeof window !== 'undefined') {
            persistAuthReturnContext({
                returnUrl: activeReturnUrl,
                pendingAction: activePendingAction,
            });
        }
        sendGAEvent('login_attempt', { method: provider, entry_point: 'login_prompt_modal' });
        localStorage.setItem('last_login_provider', provider);

        try {
            if (provider === 'google') {
                const result = await startGoogleOAuthFlow(supabase);
                if (result.outcome === 'dismissed') {
                    // 유저가 One Tap 바텀팝업을 직접 닫음 → 다시 카카오/구글 선택 가능하도록 복귀
                    setIsLoading(false);
                } else if (result.outcome === 'external_browser_launched') {
                    // 외부 브라우저로 넘어간 뒤 인앱 탭으로 돌아왔을 때 먹통 화면 방지
                    setTimeout(() => setIsLoading(false), 1500);
                }
            } else {
                const { error } = await supabase.auth.signInWithOAuth({
                    provider,
                    options: {
                        redirectTo: buildAuthCallbackRedirectUrl({
                            origin: window.location.origin,
                            returnUrl: activeReturnUrl,
                            pendingAction: activePendingAction,
                        }),
                    },
                });
                if (error) throw error;
            }
        } catch (err: any) {
            console.error(`${provider} login error:`, err);
            reportBlockingError('auth_oauth_failed', `${provider}:${err?.status || err?.name || 'error'}`);
            if (provider === 'google') clearGoogleOAuthStorage();
            setIsLoading(false);
        }
    };

    return (
        <Modal isOpen={isOpen} onClose={onClose} maxWidth="max-w-[344px]">
            <div className="p-6 text-left">
                <h3 className="text-[19px] font-bold text-gray-900 leading-snug mb-2 pr-6 tracking-tight break-keep whitespace-pre-line">
                    {title}
                </h3>
                <p className="text-gray-600 text-[14px] mb-6 leading-relaxed tracking-tight break-keep whitespace-pre-line font-normal">
                    {description}
                </p>

                <div className="flex flex-col gap-2.5 w-full">
                    <Button
                        onClick={() => handleSocialLogin('kakao')}
                        variant="kakao"
                        size="md"
                        disabled={isLoading}
                        className="w-full relative rounded-xl font-bold h-12 text-[14.5px] active:scale-[0.98] transition-transform"
                    >
                        <div className="absolute left-4 top-1/2 -translate-y-1/2">
                            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M12 3C5.373 3 0 7.373 0 12.765c0 3.39 2.15 6.42 5.513 8.212l-1.092 4.098c-.12.45.33.84.72.63l4.62-2.31c.712.09 1.442.138 2.18.138 6.627 0 12-4.373 12-9.765C24 7.373 18.627 3 12 3z" />
                            </svg>
                        </div>
                        카카오로 3초 만에 시작하기
                    </Button>
                    <Button
                        onClick={() => handleSocialLogin('google')}
                        variant="google"
                        size="md"
                        disabled={isLoading}
                        className="w-full relative rounded-xl font-bold h-12 text-[14px] active:scale-[0.98] transition-transform"
                    >
                        <div className="absolute left-4 top-1/2 -translate-y-1/2">
                            <svg width="18" height="18" viewBox="0 0 24 24">
                                <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                                <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                                <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05" />
                                <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                            </svg>
                        </div>
                        Google로 시작하기
                    </Button>
                </div>
            </div>
        </Modal>
    );
}
