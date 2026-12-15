# 책자리(Kids Library) 인앱 브라우저 외부 전환 및 클릭형 Google One Tap 로그인 설계서

- **작성일**: 2026-12-14
- **상태**: 설계 확정 (구현 계획 수립 전 검토 단계)
- **관련 화면 명세**: `docs/pages/auth.md`, `docs/pages/_common.md`

---

## 1. 배경 및 목적

1. **스레드·카카오톡 바이럴 유입 시 인앱 브라우저 로그인 이탈 해결**
   - 스레드(Threads)·인스타그램 인앱 브라우저는 기본 브라우저(Safari/Chrome)와 쿠키가 격리된 임시 WebView이므로, Google 로그인 클릭 시 이메일·비밀번호를 처음부터 직접 타이핑해야 하는 마찰이 발생한다.
   - 카카오톡 인앱 브라우저는 Google 보안 정책상 임베디드 WebView에서의 OAuth 요청이 `403 disallowed_useragent` 에러로 원천 차단된다.
2. **일반 브라우저에서의 이메일 무입력 바텀팝업(`Google One Tap`) 경험 제공**
   - 일반 모바일/데스크톱 브라우저(Chrome·Safari 등) 및 외부 브라우저로 전환된 환경에서는 페이지 전체 이동 없이 내 구글 계정을 바텀팝업(One Tap)으로 즉시 선택해 로그인할 수 있도록 개선한다.
3. **유저 선택권 존중 (방식 C 채택)**
   - 로그인 팝업(`LoginPromptModal`) 및 `/auth` 화면의 기존 버튼 UI(카카오 / Google 2버튼, 추가 유도 배지 없음)는 100% 그대로 유지한다.
   - 유저가 카카오로 로그인할지 Google로 로그인할지 결정하기 전에 Google 바텀팝업을 멋대로 띄우지 않고, **유저가 직접 `Google` 로그인 버튼을 클릭한 순간에만** 환경별 최적 플로우를 실행한다.

---

## 2. 환경별 동작 매트릭스

| 접속 환경 | `카카오` 클릭 시 | `Google` 클릭 시 |
| :--- | :--- | :--- |
| **카카오톡 인앱 (iOS · Android 공통)** | 기존과 동일 (인앱 내 1초 로그인) | `kakaotalk://web/openExternal` 스킴으로 **Safari/Chrome 외부 브라우저 자동 실행** (`403 차단` 원천 방지) |
| **스레드·인스타·페북·네이버·라인 인앱 (Android)** | 기존과 동일 (카톡 앱 전환) | Android `intent://` 스킴으로 **Chrome 외부 브라우저 자동 실행** (미설치 시 기본 브라우저 폴백) |
| **스레드·인스타 등 타 인앱 (iOS)** | 기존과 동일 (카톡 앱 전환) | iOS 서드파티 인앱의 Safari 강제 호출 제한으로 인해 **기존 인앱 Google OIDC 로그인 화면 그대로 진행** |
| **일반 브라우저 (Safari · Chrome 등) 및 전환된 외부 브라우저** | 기존과 동일 | 사전 로드된 **Google One Tap 바텀팝업 즉시 호출** ➔ 미노출 환경일 경우 대기 없이 기존 Google '계정 선택' 화면으로 즉시 자동 폴백 |

> **참고**: 유동 도메인을 사용하는 Vercel Preview(`*.vercel.app`) 환경은 Google Cloud Console에 와일드카드 원본을 등록할 수 없으므로, 기존과 동일하게 `shouldUseDirectGoogleOAuth(hostname) === false` 분기를 통해 Supabase OAuth로 안전 폴백한다.

---

## 3. 전체 사용자 및 데이터 흐름

### 3.1 일반 브라우저: 백그라운드 사전 로딩 + 클릭형 Google One Tap
```text
[1] 비로그인 유저가 LoginPromptModal 오픈 또는 /auth 진입
    └─ 화면에는 기존 카카오/Google 버튼만 노출 (바텀팝업 자동 호출 안 함)
    └─ 백그라운드에서 accounts.google.com/gsi/client 스크립트만 조용히 preload

[2] 유저가 'Google로 시작하기' 클릭
    └─ rawNonce 생성 및 SHA-256 hashedNonce 계산
    └─ google.accounts.id.initialize({ client_id, nonce: hashedNonce, ... }) + prompt() 즉시 실행
       ├─ (케이스 A: 바텀팝업 노출 & 유저가 계정 선택)
       │    └─ credential(id_token) 수신
       │    └─ supabase.auth.signInWithIdToken({ provider: 'google', token: credential, nonce: rawNonce })
       │    └─ window.location.replace('/auth/callback?step=2') 이동 -> 기존 단일 후처리 파이프라인 합류
       ├─ (케이스 B: 브라우저 설정·쿨다운·미로그인 등으로 바텀팝업 미노출 / 1.5초 초과)
       │    └─ 지체 없이 기존 buildGoogleIdTokenAuthUrl() 리다이렉트(구글 공식 계정 선택 화면)로 즉시 폴백
       └─ (케이스 C: 바텀팝업이 떴으나 유저가 직접 닫기 'X' 클릭)
            └─ 강제 리다이렉트하지 않고 로딩 스피너 해제(isLoading = false) 후 모달/페이지 버튼 선택 상태로 복귀
```

### 3.2 인앱 브라우저(카톡 iOS·Android / 스레드 Android): 외부 브라우저 브릿지 전환
```text
[1] 인앱 브라우저에서 유저가 도서관 조회 또는 도서 찜 클릭 -> LoginPromptModal 오픈
    └─ 인앱 sessionStorage에 returnUrl, pendingAction('open_library_selector' | 'like_book_{id}') 저장됨

[2] 유저가 'Google로 시작하기' 클릭
    └─ 현재 returnUrl과 pendingAction을 읽어 외부 전환용 브릿지 URL 조립:
       https://{host}/auth?provider=google&returnUrl={검증된경로}&pendingAction={검증된액션}
    └─ 환경별 외부 브라우저 실행:
       • 카톡 인앱: kakaotalk://web/openExternal?url={encodedBridgeUrl}
       • Android 타 인앱: intent://{host}/auth?...#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url={encodedBridgeUrl};end
    └─ 뒤에 남은 인앱 브라우저 탭은 1.5초 후 로딩 상태를 해제하여 먹통 화면 방지

[3] 외부 브라우저(Safari / Chrome)에서 /auth?provider=google&... 오픈
    └─ AuthClient가 returnUrl, pendingAction 쿼리를 화이트리스트 검증 후 외부 브라우저의 sessionStorage에 복원
    └─ 즉시 handleGoogleLogin() 자동 실행 (3.1의 Google One Tap 시도 -> 미노출 시 구글 계정 선택 화면 폴백)

[4] 로그인 완료 후 /auth/callback 단일 후처리
    └─ 신규 회원 약관/닉네임 자동 등록, 가입 축하 모달 플래그, 선호 도서관 동기화, GA4 이벤트 전송 완료
    └─ 외부 브라우저에서 원래 보던 returnUrl(예: 칼데콧 큐레이션)로 이동 + 도서관 선택 바텀시트 자동 오픈!
```

---

## 4. 컴포넌트별 세부 설계

### 4.1 `frontend/lib/inapp-browser.ts` (신규)
인앱 브라우저 판별, 외부 브라우저 스킴 생성, URL 컨텍스트 전달용 보안 검증을 전담하는 순수 함수 모듈이다.

1. **`detectInAppBrowser(userAgent: string)`**
   - 반환 타입:
     ```ts
     export interface InAppBrowserInfo {
       isInApp: boolean;
       app: 'kakaotalk' | 'threads' | 'instagram' | 'facebook' | 'naver' | 'line' | 'other' | null;
       os: 'ios' | 'android' | 'other';
       canBreakOutToExternalBrowser: boolean;
     }
     ```
   - 판별 규칙:
     - `KAKAOTALK` ➔ `app: 'kakaotalk'`, iOS/Android 모두 `canBreakOutToExternalBrowser: true`
     - `Barcelona` 또는 `Threads` ➔ `app: 'threads'`, Android일 때만 `canBreakOutToExternalBrowser: true` (iOS는 `false`)
     - `Instagram` ➔ `app: 'instagram'`, Android일 때만 `canBreakOutToExternalBrowser: true`
     - `FBAN` / `FBAV` / `FB_IAB` ➔ `app: 'facebook'`, Android일 때만 `canBreakOutToExternalBrowser: true`
     - `NAVER(` ➔ `app: 'naver'`, Android일 때만 `canBreakOutToExternalBrowser: true`
     - `Line/` ➔ `app: 'line'`, Android일 때만 `canBreakOutToExternalBrowser: true`
     - 기타 Android WebView(`; wv)` 포함) ➔ `app: 'other'`, `canBreakOutToExternalBrowser: true`
2. **`sanitizeReturnUrl(raw: string | null | undefined): string`**
   - 빈 값, `/`로 시작하지 않는 문자열, `//` 또는 `/\`로 시작하는 프로토콜 상대 URL, 제어문자 포함 문자열, `/auth`로 시작하는 인증 루프 경로는 모두 `'/'`로 치환하여 Open Redirect 및 무한 루프를 차단한다.
3. **`sanitizePendingAction(raw: string | null | undefined): string | null`**
   - `'open_library_selector'` 또는 `/^like_book_\d+$/`와 정확히 일치할 때만 그대로 반환하고, 그 외 모든 값은 `null`을 반환한다.
4. **`buildExternalGoogleAuthUrl(params: { origin: string; returnUrl?: string | null; pendingAction?: string | null }): string`**
   - 검증된 `returnUrl`(`'/'`가 아닐 때만 포함)과 `pendingAction`(유효할 때만 포함)을 담아 `${origin}/auth?provider=google...` URL을 생성한다.
5. **`buildExternalBrowserLaunchUrl(targetUrl: string, userAgent: string): string | null`**
   - 카카오톡 인앱: `kakaotalk://web/openExternal?url=${encodeURIComponent(targetUrl)}`
   - Android 타 인앱: `targetUrl`에서 스킴(`https://` 또는 `http://`)을 분리해 `intent://${hostAndPath}#Intent;scheme=${scheme};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(targetUrl)};end` 반환
   - 전환 불가 환경(일반 브라우저, iOS 스레드 인앱 등): `null` 반환

### 4.2 `frontend/lib/google-one-tap.ts` (신규)
Google Identity Services(`accounts.google.com/gsi/client`) 스크립트 지연 로딩과 클릭 시점 `prompt()` 실행을 담당한다.

1. **`preloadGoogleOneTapScript(): Promise<boolean>`**
   - 이미 `window.google?.accounts?.id`가 존재하면 즉시 `true` 반환.
   - 진행 중인 로딩 Promise가 있으면 재사용(중복 `<script>` 삽입 방지).
   - 스크립트 로드 실패 또는 4초 타임아웃 시 에러를 던지지 않고 `false`를 반환하여 항상 안전 폴백이 가능하게 한다.
2. **`requestGoogleOneTapIdToken(options?: { clientId?: string; promptTimeoutMs?: number }): Promise<GoogleOneTapResult>`**
   - 반환 타입:
     ```ts
     export type GoogleOneTapResult =
       | { status: 'credential'; idToken: string; rawNonce: string }
       | { status: 'dismissed' }
       | { status: 'unavailable'; reason: string };
     ```
   - 동작:
     1. 스크립트 미로드 시 `preloadGoogleOneTapScript()` 대기 (실패 시 `{ status: 'unavailable', reason: 'script_load_failed' }`).
     2. `generateRandomHex(32)`로 `rawNonce` 생성 후 `sha256Hex(rawNonce)`로 `hashedNonce` 계산.
     3. 이전 프롬프트가 남아 있을 수 있으므로 `google.accounts.id.cancel()`을 선행 호출한 뒤, `google.accounts.id.initialize({ client_id, nonce: hashedNonce, callback, cancel_on_tap_outside: false })` 설정.
     4. `google.accounts.id.prompt((notification) => ...)` 실행:
        - `notification.isNotDisplayed()` ➔ `{ status: 'unavailable', reason: notification.getNotDisplayedReason() || 'not_displayed' }` 즉시 resolve
        - `notification.isSkippedMoment()` ➔ `{ status: 'unavailable', reason: notification.getSkippedReason() || 'skipped' }` 즉시 resolve
        - `notification.isDismissedMoment()`:
          - `notification.getDismissedReason() === 'credential_returned'`이면 `callback`에서 처리하므로 대기 유지
          - 그 외(유저가 직접 `X` 닫기 클릭) ➔ `{ status: 'dismissed' }` resolve
     5. **노출 판정 타임아웃(`promptTimeoutMs = 1500`)**: 일부 브라우저/확장 프로그램에서 `prompt` 콜백이 아예 응답하지 않는 경우 1.5초 후 `google.accounts.id.cancel()` 호출 및 `{ status: 'unavailable', reason: 'prompt_timeout' }`을 반환해 유저가 멈춰 있는 화면을 보지 않게 한다. (단, 바텀팝업이 정상 노출된 `isDisplayed()` 상태에서는 유저가 계정을 고를 때까지 타임아웃을 해제하고 기다린다.)

### 4.3 `frontend/lib/google-oauth.ts` (수정)
기존 직접 OIDC 리다이렉트 헬퍼와 신규 인앱 탈출 / Google One Tap을 하나의 진입점 `startGoogleOAuthFlow`에서 조율한다.

- 반환 타입:
  ```ts
  export type GoogleOAuthStartResult =
    | { outcome: 'redirected' }
    | { outcome: 'external_browser_launched' }
    | { outcome: 'dismissed' };
  ```
- 실행 순서:
  1. **인앱 외부 전환 우선 검사**: `detectInAppBrowser(navigator.userAgent).canBreakOutToExternalBrowser`가 `true`이면 `sessionStorage`의 `returnUrl`(없으면 현재 경로)과 `pendingAction`으로 브릿지 URL을 만들어 `window.location.href = launchUrl`을 실행하고 `{ outcome: 'external_browser_launched' }` 반환.
  2. **일반 브라우저 + 직접 Google OAuth 대상 호스트(`checkjari.com`, `www.checkjari.com`, `localhost`, `127.0.0.1`)**:
     - 인앱 브라우저가 아닌 경우(`!inApp.isInApp`), `requestGoogleOneTapIdToken()`을 먼저 호출한다.
     - `status === 'credential'`이면 `supabase.auth.signInWithIdToken({ provider: 'google', token: idToken, nonce: rawNonce })`를 실행하고 성공 시 `window.location.replace('/auth/callback?step=2')`로 이동 후 `{ outcome: 'redirected' }` 반환 (에러 시 에러 throw하여 기존 에러 핸들러/텔레그램 알림 연동).
     - `status === 'dismissed'`이면 `{ outcome: 'dismissed' }` 반환.
     - `status === 'unavailable'`이거나 iOS 스레드 인앱(`inApp.isInApp === true`)이면 기존 `buildGoogleIdTokenAuthUrl` 전체 페이지 리다이렉트로 즉시 폴백하고 `{ outcome: 'redirected' }` 반환.
  3. **그 외 호스트(Vercel Preview `*.vercel.app`)**: 기존 `supabase.auth.signInWithOAuth({ provider: 'google' })` 실행 후 `{ outcome: 'redirected' }` 반환.

### 4.4 `LoginPromptModal.tsx` 및 `AuthClient.tsx` 연동 (수정)
1. **`LoginPromptModal.tsx`**
   - `isOpen`이 `true`가 될 때 일반 브라우저이면서 직접 OAuth 대상 호스트이면 `preloadGoogleOneTapScript()`를 백그라운드로 호출한다.
   - `startGoogleOAuthFlow(supabase)` 결과가 `dismissed`이면 즉시 `setIsLoading(false)`로 복구하고, `external_browser_launched`이면 1.5초 타이머 후 `setIsLoading(false)`로 복구한다.
2. **`AuthClient.tsx`**
   - 마운트 시 일반 브라우저이면서 직접 OAuth 대상 호스트이면 `preloadGoogleOneTapScript()`를 백그라운드로 호출한다.
   - URL 쿼리에 `returnUrl`이 있으면 `sanitizeReturnUrl`을 거쳐 `sessionStorage.setItem('returnUrl', ...)`에 저장하고, `pendingAction`이 있으면 `sanitizePendingAction` 통과 시에만 `sessionStorage.setItem('pendingAction', ...)`에 복원한다. (외부 브라우저 전환 브릿지 수신)
   - `startGoogleOAuthFlow(supabase)` 결과가 `dismissed` 또는 `external_browser_launched`이면 `sessionStorage.removeItem('oauth_in_progress')` 정리 및 로딩 스피너를 해제한다.

---

## 5. 에러 처리 및 보안 정책

1. **Open Redirect 원천 차단**: `returnUrl` 파라미터에 `https://evil.com`, `//evil.com`, `javascript:...` 등이 전달되어도 `sanitizeReturnUrl`이 무조건 `'/'`로 강제 초기화한다.
2. **기존 3중 장애 모니터링 호환**: One Tap `signInWithIdToken` 실패 시 기존 `reportBlockingError('auth_oauth_failed', ...)`를 동일하게 호출해 상용 장애 시 텔레그램 알림이 누락되지 않는다.
3. **초기 성능(LCP/TTFB) 영향 0%**: `gsi/client` 스크립트는 전역 `layout.tsx`에 넣지 않고, 로그인 모달이 열리거나 `/auth`에 진입했을 때만 동적 로드한다.

---

## 6. 테스트 및 검증 계획

### 단위 테스트 (`vitest`)
1. **`frontend/tests/inapp-browser.test.mjs` (신규)**
   - iOS/Android별 카카오톡, 스레드(`Barcelona`/`Threads`), 인스타그램, 페이스북, 네이버, 라인, 일반 Safari/Chrome UA 판별 검증
   - 카톡 `kakaotalk://web/openExternal` 및 Android `intent://`(`package=com.android.chrome`, `S.browser_fallback_url` 포함) 생성 검증
   - `sanitizeReturnUrl` 오픈 리다이렉트 및 `/auth` 루프 차단 검증
   - `sanitizePendingAction` 화이트리스트(`open_library_selector`, `like_book_123`) 검증
2. **`frontend/tests/google-one-tap.test.mjs` (신규)**
   - One Tap `credential` 수신 시 SHA-256 `nonce` 생성 및 `idToken`/`rawNonce` 반환 검증
   - `not_displayed` / `skipped` / 1.5초 미응답 타임아웃 시 `unavailable` 즉시 폴백 검증 (팝업이 `isDisplayed()`된 이후에는 타임아웃 해제 검증)
   - 유저가 직접 `X`로 닫았을 때(`dismissed`) 폴백하지 않고 `dismissed` 반환 검증
3. **`frontend/tests/google-oauth.test.mjs` (기존 + 확장)**
   - 기존 OIDC URL 조립 및 콜백 파싱 회귀 통과

### 상용 배포 전 수동 설정 확인 항목 (1회)
- **Google Cloud Console** > `API 및 서비스` > `사용자 인증 정보` > OAuth 2.0 클라이언트 ID (`868070836558-9qmh3rqu45hg2a7auvgmc0gr4cfj94o4.apps.googleusercontent.com`)
  - **`승인된 자바스크립트 원본 (Authorized JavaScript origins)`**에 아래 도메인이 등록되어 있는지 확인:
    - `https://checkjari.com`
    - `https://www.checkjari.com`
    - `http://localhost:3000` (로컬 테스트용)
  - *(미등록 상태여도 `not_displayed`로 판정되어 기존 Google 계정 선택 화면으로 에러 없이 자동 폴백됨)*
