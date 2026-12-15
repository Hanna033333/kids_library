# 인앱 브라우저 외부 전환 및 클릭형 Google One Tap 로그인 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 카카오톡·스레드(Android) 등 인앱 브라우저에서 Google 로그인 클릭 시 원래 보던 페이지·대기 액션을 유지한 채 외부 브라우저(Safari/Chrome)로 자동 전환하고, 일반 브라우저에서는 `Google` 버튼 클릭 시점에 사전 로드된 Google One Tap 바텀팝업을 즉시 띄우며 미노출 시 기존 Google 계정 선택 화면으로 무지연 폴백한다.

**Architecture:** 순수 함수 기반의 인앱 판별/스킴 조립 모듈(`lib/inapp-browser.ts`)과 Google Identity Services 지연 로더/프롬프트 모듈(`lib/google-one-tap.ts`)을 분리하고, 기존 `lib/google-oauth.ts`의 `startGoogleOAuthFlow`에서 단일 오케스트레이션으로 결합한다. `LoginPromptModal`과 `AuthClient`는 UI 변경 없이 백그라운드 스크립트 프리로드 및 반환 상태(`redirected` / `external_browser_launched` / `dismissed`)에 따른 로딩 해제·컨텍스트 복원만 수행한다.

**Tech Stack:** Next.js 14 (App Router), TypeScript 5, Supabase Auth (`@supabase/supabase-js` v2 `signInWithIdToken`), Google Identity Services (`accounts.google.com/gsi/client`), Vitest 4

## Global Constraints

- 기존 로그인 UI(`LoginPromptModal`, `AuthClient`)의 버튼 구성과 디자인(카카오/Google 2버튼, 추가 유도 배지 없음)은 100% 그대로 유지한다.
- 로그인 팝업 오픈 또는 `/auth` 진입 시점에 Google 바텀팝업을 자동 노출하지 않으며, 유저가 직접 `Google` 버튼을 클릭한 순간에만 실행한다 (단, `gsi/client` 스크립트 백그라운드 preload만 수행).
- `returnUrl`은 반드시 `/`로 시작하고 `//`, `/\`, 제어문자, `/auth` 루프가 없는 내부 경로만 허용한다(Open Redirect 방지).
- `pendingAction`은 `'open_library_selector'` 또는 `/^like_book_\d+$/`만 화이트리스트로 허용한다.
- 모든 단위 테스트는 `vitest.unit.config.mjs` (`environment: 'node'`)에서 실행 가능하도록 브라우저 전역 의존성을 주입 가능하게 설계한다.

---

### Task 1: 인앱 브라우저 판별 및 외부 브라우저 브릿지 모듈 (`lib/inapp-browser.ts`)

**Files:**
- Create: `frontend/lib/inapp-browser.ts`
- Test: `frontend/tests/inapp-browser.test.mjs`

**Interfaces:**
- Produces:
  - `detectInAppBrowser(userAgent: string): InAppBrowserInfo`
  - `sanitizeReturnUrl(raw: string | null | undefined): string`
  - `sanitizePendingAction(raw: string | null | undefined): string | null`
  - `buildExternalGoogleAuthUrl(params: { origin: string; returnUrl?: string | null; pendingAction?: string | null }): string`
  - `buildExternalBrowserLaunchUrl(targetUrl: string, userAgent: string): string | null`

- [ ] **Step 1: 실패하는 단위 테스트 작성 (`frontend/tests/inapp-browser.test.mjs`)**
  - iOS/Android별 `KAKAOTALK`, `Barcelona`/`Threads`, `Instagram`, `FBAN`, `NAVER(`, `Line/`, Android WebView(`; wv)`), 일반 Safari/Chrome UA 판별 검증
  - `sanitizeReturnUrl` 및 `sanitizePendingAction` 보안 필터링 검증
  - `buildExternalGoogleAuthUrl` 및 `buildExternalBrowserLaunchUrl` (`kakaotalk://web/openExternal`, Android `intent://` + `S.browser_fallback_url`) 검증

- [ ] **Step 2: 테스트 실패 확인 (RED)**
  - Run: `npm --prefix frontend run test:unit -- tests/inapp-browser.test.mjs`
  - Expected: FAIL (`Cannot find module '@/lib/inapp-browser'`)

- [ ] **Step 3: 최소 구현 작성 (`frontend/lib/inapp-browser.ts`)**
  - 명세된 5개 순수 함수 및 타입 구현

- [ ] **Step 4: 테스트 통과 확인 (GREEN)**
  - Run: `npm --prefix frontend run test:unit -- tests/inapp-browser.test.mjs`
  - Expected: PASS

---

### Task 2: 클릭형 Google One Tap 로더 및 프롬프트 모듈 (`lib/google-one-tap.ts`)

**Files:**
- Create: `frontend/lib/google-one-tap.ts`
- Test: `frontend/tests/google-one-tap.test.mjs`

**Interfaces:**
- Consumes: `DEFAULT_GOOGLE_CLIENT_ID`, `getGoogleClientId`, `generateRandomHex`, `sha256Hex` from `frontend/lib/google-oauth.ts`
- Produces:
  - `preloadGoogleOneTapScript(deps?): Promise<boolean>`
  - `requestGoogleOneTapIdToken(options?): Promise<GoogleOneTapResult>`

- [ ] **Step 1: 실패하는 단위 테스트 작성 (`frontend/tests/google-one-tap.test.mjs`)**
  - `credential` 반환 시 SHA-256 `hashedNonce`가 `initialize`에 전달되고 원본 `rawNonce`와 `idToken`이 반환되는지 검증
  - `isNotDisplayed()` / `isSkippedMoment()` 시 즉시 `{ status: 'unavailable', reason }` 반환 검증
  - 유저가 직접 `X`로 닫은 `isDismissedMoment()` (`reason !== 'credential_returned'`) 시 `{ status: 'dismissed' }` 반환 검증
  - `prompt` 콜백 무응답 시 `promptTimeoutMs` 후 `unavailable` 폴백하되, `isDisplayed()` 이후에는 타임아웃이 해제되어 유저 선택을 기다리는지 검증

- [ ] **Step 2: 테스트 실패 확인 (RED)**
  - Run: `npm --prefix frontend run test:unit -- tests/google-one-tap.test.mjs`
  - Expected: FAIL (`Cannot find module '@/lib/google-one-tap'`)

- [ ] **Step 3: 최소 구현 작성 (`frontend/lib/google-one-tap.ts`)**
  - 싱글톤 `<script src="https://accounts.google.com/gsi/client" async defer>` 로더 및 `requestGoogleOneTapIdToken` 구현

- [ ] **Step 4: 테스트 통과 확인 (GREEN)**
  - Run: `npm --prefix frontend run test:unit -- tests/google-one-tap.test.mjs`
  - Expected: PASS

---

### Task 3: Google OAuth 오케스트레이션 통합 (`lib/google-oauth.ts`)

**Files:**
- Modify: `frontend/lib/google-oauth.ts`
- Modify: `frontend/tests/google-oauth.test.mjs`

**Interfaces:**
- Consumes: `detectInAppBrowser`, `buildExternalGoogleAuthUrl`, `buildExternalBrowserLaunchUrl` from `lib/inapp-browser.ts`; `requestGoogleOneTapIdToken` from `lib/google-one-tap.ts`
- Produces: `startGoogleOAuthFlow(supabase, deps?): Promise<GoogleOAuthStartResult>`

- [ ] **Step 1: 오케스트레이션 분기 단위 테스트 추가 (`frontend/tests/google-oauth.test.mjs`)**
  - 카톡/Android 스레드 인앱에서 `external_browser_launched` 반환 및 브릿지 URL로 외부 스킴 이동 검증
  - 일반 브라우저에서 One Tap `credential` 수신 시 `supabase.auth.signInWithIdToken` 호출 후 `/auth/callback?step=2` 이동 검증
  - 일반 브라우저에서 One Tap `unavailable` 시 기존 `accounts.google.com/o/oauth2/v2/auth` 리다이렉트 폴백 검증
  - 일반 브라우저에서 One Tap `dismissed` 시 리다이렉트 없이 `{ outcome: 'dismissed' }` 반환 검증
  - iOS 스레드 인앱에서 One Tap 생략 후 기존 OIDC 리다이렉트 진행 검증

- [ ] **Step 2: 테스트 실패 확인 (RED)**
  - Run: `npm --prefix frontend run test:unit -- tests/google-oauth.test.mjs`
  - Expected: FAIL

- [ ] **Step 3: `startGoogleOAuthFlow` 통합 구현 (`frontend/lib/google-oauth.ts`)**
  - 인앱 외부 전환 ➔ 일반 브라우저 One Tap ➔ 직접 OIDC 폴백 ➔ Vercel Preview Supabase OAuth 폴백 순으로 구현

- [ ] **Step 4: 테스트 통과 확인 (GREEN)**
  - Run: `npm --prefix frontend run test:unit -- tests/google-oauth.test.mjs`
  - Expected: PASS

---

### Task 4: `LoginPromptModal` 및 `AuthClient` 연동 + 문서 동기화

**Files:**
- Modify: `frontend/components/ui/LoginPromptModal.tsx`
- Modify: `frontend/app/auth/AuthClient.tsx`
- Modify: `docs/pages/auth.md`
- Modify: `docs/pages/_common.md`

- [ ] **Step 1: `LoginPromptModal.tsx` 백그라운드 프리로드 및 상태 복구 반영**
  - 모달 오픈 시 일반 브라우저 + 직접 OAuth 호스트면 `preloadGoogleOneTapScript()` 호출
  - `dismissed` 시 즉시 `setIsLoading(false)`, `external_browser_launched` 시 1.5초 후 `setIsLoading(false)` 해제

- [ ] **Step 2: `AuthClient.tsx` 외부 브라우저 쿼리 복원 및 프리로드 반영**
  - 마운트 시 `returnUrl`, `pendingAction` 쿼리 파라미터를 `sanitizeReturnUrl` / `sanitizePendingAction`으로 검증하여 `sessionStorage`에 복원한 뒤 `?provider=google|kakao` 자동 실행
  - 일반 브라우저 + 직접 OAuth 호스트면 `preloadGoogleOneTapScript()` 호출
  - `dismissed` 또는 `external_browser_launched` 시 `oauth_in_progress` 정리 및 `setIsLoading(false)` 복구

- [ ] **Step 3: `docs/pages/auth.md` 및 `docs/pages/_common.md` 자동 동기화**
  - 인앱 외부 브라우저 전환 및 클릭형 Google One Tap 동작을 `As-Is` 명세에 반영

- [ ] **Step 4: 전체 단위 테스트 및 Next.js 프로덕션 빌드 검증**
  - Run: `npm --prefix frontend run test:unit`
  - Run: `npm --prefix frontend run build`
  - Expected: 모든 테스트 PASS 및 빌드 exit 0
