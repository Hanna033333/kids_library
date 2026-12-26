# 로그인 / 회원가입 (`/auth`, `/auth/callback`)

> 파일: `app/auth/page.tsx`, `app/auth/AuthClient.tsx`, `app/auth/signup/page.tsx`, `app/auth/callback/page.tsx`, `app/auth/login/page.tsx`, `app/login/page.tsx`, `app/signup/page.tsx`, `lib/google-oauth.ts`, `lib/google-one-tap.ts`, `lib/inapp-browser.ts`, `components/ui/LoginPromptModal.tsx`

---

## 1. 현재 구현된 기능 (As-Is)

### 1-1. 라우트 정리
- `/auth`, `/auth/signup`: 동일 로그인/가입 화면(`AuthClient`) 렌더링 (`force-dynamic`, `noindex`)
- `/auth/login`, `/login` → `/auth` 리다이렉트
- `/signup` → `/auth/signup` 리다이렉트
- `/auth/callback`: OAuth 콜백 후처리 전용 (처리 중 `PageLoader`만 표시)

### 1-2. 로그인 / 가입 화면 (`AuthClient`)
- **UI**: 좌상단 `BackButton`, 로고, USP 문구, 조건부 에러 박스, **카카오로 로그인** 버튼, **Google로 로그인** 버튼, 약관 동의 안내(`/terms`, `/privacy` 링크)
- **OAuth 전용**: 이메일/비밀번호 입력 폼 없음
  - **카카오**: `supabase.auth.signInWithOAuth({ provider: 'kakao' })` 사용
  - **Google**: 동의 화면에 `*.supabase.co` 대신 `checkjari.com`이 노출되도록 상용(`checkjari.com`, `www.checkjari.com`) 및 로컬(`localhost`, `127.0.0.1`)에서는 Google OIDC(`response_type=id_token`, SHA-256 `nonce`, CSRF `state`)로 직접 이동(`redirect_uri=${origin}/auth/callback`)하며, 유동적인 Vercel Preview(`*.vercel.app`) 도메인에서만 Supabase OAuth로 자동 폴백 (`lib/google-oauth.ts`)
  - **Google 클릭 시 환경별 분기** (`startGoogleOAuthFlow`, 유저가 Google 버튼을 직접 눌렀을 때만 실행):
    - **카카오톡 인앱(iOS·Android)**: `kakaotalk://web/openExternal`로 Safari/Chrome 자동 전환 (Google `403 disallowed_useragent` 차단 방지)
    - **스레드·인스타·페북·네이버·라인 등 Android 인앱**: `intent://`로 Chrome 자동 전환 (미설치 시 `S.browser_fallback_url`로 기본 브라우저)
    - 외부 전환 시 `/auth?provider=google&returnUrl=...&pendingAction=...` 브릿지 URL로 원래 보던 페이지·대기 액션(도서관 선택/찜) 전달, 인앱 탭은 1.5초 후 로딩 해제
    - **iOS 스레드·인스타 등 외부 전환 불가 인앱**: 기존 Google 계정 로그인 화면(OIDC)으로 진행
    - **일반 브라우저**: 로그인 모달 오픈/`/auth` 진입 시 `gsi/client` 스크립트만 백그라운드 프리로드 → Google 클릭 시 **Google One Tap 바텀팝업** 노출 → 계정 선택 시 `signInWithIdToken` 후 `/auth/callback?step=2` 합류 / 미노출(쿨다운·미로그인·원본 미등록 등) 시 계정 선택 화면으로 즉시 폴백 / 유저가 바텀팝업을 닫으면 버튼 선택 상태로 복귀
  - **복귀 컨텍스트 보존 및 브릿지 보안**:
    - 도서 상세·목록(도서관 CTA, 찜, 우측 상단 로그인 아이콘, 리뷰 작성 로그인 유도)에서 로그인 진입 시 `returnUrl`·`pendingAction`을 `sessionStorage`와 10분 TTL `localStorage` 백업(`checkjari_auth_return_ctx`)에 동시 기록하고, Supabase OAuth / One Tap 콜백 URL 쿼리 파라미터에도 함께 전달해 외부 브라우저 전환·탭 전환 시 유실을 방지
    - `returnUrl`은 `/` 시작 내부 경로만 허용(`//`, `/\`, 제어문자, `/auth` 루프 차단), `pendingAction`은 `open_library_selector`·`like_book_{id}`만 허용 (`lib/inapp-browser.ts`)
- **마지막 로그인 표시**: `localStorage('last_login_provider')` 일치 버튼에 `"마지막 로그인"` 뱃지 노출
- **QA 버튼**: 개발/Preview(비운영) 환경에서만 `"QA 테스터로 로그인 (개발용)"` 버튼 노출
- **자동/예외 처리**:
  - 이미 로그인 상태면 브릿지 쿼리(`returnUrl`) → `sessionStorage` → 10분 TTL `localStorage` 백업 → `/` 순으로 1회만 안전 리다이렉트 (초기 세션 이중 이벤트로 인한 `/` 덮어쓰기 차단)
  - `?provider=kakao|google` 진입 시 해당 OAuth 1회 자동 실행
  - 외부 OAuth 화면에서 뒤로가기/BFCache 복귀 시 로딩 해제 및 `returnUrl` 복귀
  - 에러 쿼리 안내: `existing_account`(이메일 중복), `auth_failed`(처리 오류), `email_required`(이메일 미제공)

### 1-3. OAuth 콜백 후처리 (`/auth/callback`)
1. **Google 직접 OAuth 토큰 교환 & 세션 확인**:
   - URL 해시에 Google `#id_token`이 있는 경우 `state` 검증 및 해시 제거 후 `supabase.auth.signInWithIdToken({ provider: 'google', token, nonce })`로 Supabase 세션 생성 (사용자가 Google 동의 화면에서 취소(`access_denied`)한 경우 `returnUrl` 또는 `/auth`로 즉시 복귀)
   - 그 외(카카오 등)는 `supabase.auth.getSession()`으로 세션 확인 (실패 시 에러 쿼리와 함께 로그인 화면 리다이렉트)
2. **이메일 미제공 차단**: 이메일이 없으면 강제 `signOut()` 후 `/auth?error=email_required` 이동
3. **신규/미완료 프로필 자동 등록**: `members`에 없거나 닉네임이 없으면 랜덤 닉네임으로 `POST /api/auth/me/agreements` 호출 (약관/개인정보 동의 `true`, 마케팅 `false`, 409 시 새 랜덤 닉네임으로 1회 재시도)
4. **가입 축하 온보딩 플래그**: 생성 5분 이내 신규 계정이고 미노출 상태면 `sessionStorage`에 `showSignupComplete` 설정 (홈/복귀 페이지에서 `SignupWelcomeModal` 오픈)
5. 콜백 URL 쿼리 → `sessionStorage` → 10분 TTL `localStorage` 백업 순으로 `returnUrl` 및 `pendingAction`을 복원·정리한 뒤 해당 경로(없으면 `/`)로 `window.location.replace` 이동

---

## 2. 수정/추가 요청 (Draft)

<!-- 여기에 로그인/회원가입 흐름에 수정하거나 추가하고 싶은 기능을 편하게 적어주세요 -->
- [ ]

---

## 3. 정책 / 주의사항
- 로그인/가입 페이지는 검색엔진 색인 제외(`robots: noindex, nofollow`).
- 이메일 미제공 카카오 계정은 가입 차단 처리 유지.
- Google One Tap은 로그인 팝업에서 유저가 Google을 선택했을 때만 노출(자동 노출 금지). 상용 노출을 위해 Google Cloud Console OAuth 클라이언트의 `승인된 자바스크립트 원본`에 `https://checkjari.com`, `https://www.checkjari.com` 등록 필요 (미등록 시 계정 선택 화면으로 자동 폴백).
