# 책자리(Kids Library) 서비스 장애 모니터링 및 텔레그램 알림 설계서

- **작성일**: 2026-12-12
- **상태**: 초안 완료 (검토 대기)
- **알림 채널**: 기존 운영 텔레그램 봇 (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`)

---

## 1. 목적 및 범위

서비스 이용을 직접적으로 막는 차단(Blocking) 이슈를 놓치지 않고 즉시 인지·대응하기 위해, 외부 SaaS 가입 없이 기존 텔레그램 봇과 코드베이스만으로 **3중 장애 감시망**을 구축한다.

### 감지 대상 (In-Scope)
1. **백엔드 API 5xx 에러 및 미처리 예외** (FastAPI / AWS Lightsail)
2. **로그인·회원가입 불가** (카카오/구글 OAuth 실패, `/auth/callback` 오류, 신규 회원 등록 API 실패/타임아웃, Supabase Auth 장애)
3. **외부 핵심 API 연속 장애** (정보나루 `Data4Library` 대출 조회 API 5분 내 3회 연속 실패, Supabase DB 오류)
4. **사이트/서버 완전 다운 및 복구** (`https://checkjari.com`, `https://api.checkjari.com/health` 외부 주기 점검)

### 제외 대상 (Out-of-Scope)
- 4xx 정상 클라이언트 오류 (404 없는 페이지, 401 일반 토큰 만료, 422 입력값 검증 실패)
- 로컬 개발(`localhost`) 및 Vercel Preview 환경에서 발생하는 테스트 오류
- 프론트엔드 일반 UI/JS 비차단 에러 (Sentry 도입 없음)

---

## 2. 전체 아키텍처 (3중 감시 레이어)

단일 장애점(SPOF)을 없애기 위해 백엔드·프론트엔드·외부 스케줄러가 각각 **독립적으로** 텔레그램 API를 호출한다.

```text
[레이어 1] 백엔드 실시간 감지 (AWS Lightsail · FastAPI)
  ├─ 전역 5xx / 미처리 예외 미들웨어 ──▶ Telegram API 직접 발송
  ├─ 정보나루(Data4Library) 연속 실패 감지 ──▶ Telegram API 직접 발송
  └─ GET /health 심층 헬스체크 (Supabase DB + Supabase Auth)

[레이어 2] 프론트엔드 로그인/차단 감지 (Vercel · Next.js)
  ├─ AuthClient.tsx (OAuth 시작 실패)
  ├─ auth/callback/page.tsx (세션·회원조회·가입 등록 실패/타임아웃)
  ├─ lib/api.ts (백엔드 네트워크 단절 / 타임아웃 / 5xx)
  └─ POST /api/alert (Next.js Route Handler) ──▶ 백엔드 경유 없이 Telegram API 직접 발송

[레이어 3] 외부 생존 감시 (GitHub Actions Cron · 10분 주기)
  ├─ GET https://checkjari.com (HTTP 200 확인)
  ├─ GET https://api.checkjari.com/health (HTTP 200 + DB/Auth 정상 확인)
  └─ 실패 시 10초 후 1회 재시도 ──▶ 여전히 실패면 Telegram 긴급 알림 / 정상화 시 복구 알림
```

---

## 3. 기획자 친화적 알림 메시지 포맷

모바일 텔레그램 푸시에서 한눈에 파악할 수 있도록 **4줄 이내의 쉬운 한글 요약**을 앞에 두고, 에이전트/개발자 전달용 기술 정보 1줄을 하단에 배치한다.

### 장애 알림 템플릿
```text
🚨 [책자리 장애] {쉬운 한글 제목} ({HH:MM})
• 원인: {기획자용 한 줄 원인}
• 조치: {즉시 할 일 안내}
🛠 {기술 요약 1줄}
```

### 대표 예시
- **백엔드 5xx (책 검색)**
  ```text
  🚨 [책자리 장애] 책 검색이 안 되고 있어요 (13:05)
  • 원인: DB 응답 지연 또는 서버 내부 오류
  • 조치: 5분 뒤에도 뜨면 점검 요청해 주세요
  🛠 GET /api/books/search | 500 | ConnectTimeout
  ```
- **로그인/가입 실패**
  ```text
  🚨 [책자리 장애] 로그인·회원가입이 막혔어요 (13:10)
  • 원인: 카카오 로그인 후 회원 등록 실패
  • 조치: 직접 로그인 확인 후 점검 요청해 주세요
  🛠 auth_signup_failed | kakao | timeout
  ```
- **정보나루 연속 실패**
  ```text
  🚨 [책자리 장애] 도서관 대출 여부가 안 나와요 (13:15)
  • 원인: 공공 도서관(정보나루) API 3회 연속 실패
  • 조치: 외부 점검일 수 있어 30분 이상 지속 시 점검 필요
  🛠 data4library | 3 fails/5m | HTTP 502
  ```
- **외부 생존 감시 복구**
  ```text
  ✅ [책자리 복구] 사이트·서버가 다시 정상화됐어요 (13:20)
  ```

---

## 4. 알림 폭탄 방지 및 보안 정책

### 4.1 중복 억제 (Deduplication & Cooldown)
- **백엔드 5xx / 예외**: 동일 키(`{status}:{method}:{path_group}`)는 **10분(600초) 쿨다운** 적용. 쿨다운 종료 후 재발생 시 그동안 억제된 누적 건수(`+N건 누적`)를 제목 옆에 표기한다.
- **정보나루 외부 API**: 간헐적 타임아웃 노이즈 방지를 위해 **최근 5분(300초) 윈도우 내 3회 이상 연속 실패** 시에만 1회 발송하고 10분 쿨다운을 건다. 1회라도 성공하면 연속 실패 카운터를 즉시 0으로 리셋한다.
- **프론트엔드 `/api/alert`**: 동일 에러 키(`{code}:{detail_key}`)에 대해 **5분(300초) 인메모리 쿨다운**을 적용한다.
- **GitHub Actions 외부 감시**: 직전 완료된 워크플로우 실행(`status=completed`) 결과를 GitHub API(`GITHUB_TOKEN`)로 조회하여:
  - 직전 `success` → 현재 `failure`: `🚨 [책자리 긴급]` 발송
  - 직전 `failure` → 현재 `failure`: 중복 알림 억제 (연속 6회=약 1시간마다 리마인드 1회만 발송)
  - 직전 `failure` → 현재 `success`: `✅ [책자리 복구]` 발송

### 4.2 환경 분리 및 보안
- **상용 전용 발송**:
  - 백엔드: 환경변수 `ALERT_ENABLED=true`일 때만 발송 (로컬 개발 기본값 `false`).
  - 프론트엔드: `window.location.hostname`이 `checkjari.com` 또는 `www.checkjari.com`일 때만 `/api/alert` 호출.
- **개인정보(PII) 차단**: 이메일, 닉네임, JWT 토큰, 요청 본문(body)은 알림 메시지에 절대 포함하지 않는다.
- **프론트 `/api/alert` 어뷰징 방어**:
  1. `Origin` 또는 `Referer` 헤더가 `https://checkjari.com` / `https://www.checkjari.com`인지 검증 (불일치 시 403)
  2. 허용된 `code` 화이트리스트(`auth_oauth_failed`, `auth_callback_failed`, `auth_signup_failed`, `auth_member_fetch_failed`, `api_unreachable`, `api_gateway_error`)만 수락 (그 외 400)
  3. 메시지 길이를 120자 이내로 제한 및 제어문자 제거
- **비차단(Non-blocking) 보장**: 텔레그램 전송 실패나 타임아웃(5초)이 발생하더라도 본 API 응답이나 프론트엔드 사용자 화면 흐름을 절대 중단시키지 않는다.

---

## 5. 컴포넌트별 세부 설계

### 5.1 백엔드 (`backend/`)
1. **`backend/services/alert_notifier.py` (신규)**
   - `PATH_DESCRIPTIONS`: API 경로 프리픽스별 쉬운 한글 설명 사전
     - `/api/books/search`, `/api/books` → `책 검색·목록이 안 열려요`
     - `/api/books/{id}/loan` → `도서관 대출 여부가 안 나와요`
     - `/api/auth` → `로그인·회원 정보 처리가 안 돼요`
     - `/api/wishlists` → `책 찜하기가 안 돼요`
     - `/api/reviews` → `도서 리뷰 처리가 안 돼요`
     - `/api/libraries` → `도서관 목록 조회가 안 돼요`
     - 기본값 → `서비스 API 오류가 발생했어요`
   - `send_service_alert(alert_key, title, cause, action, tech_detail, cooldown_sec=600) -> bool`: 쿨다운 검사 후 비동기 Telegram `sendMessage` 호출.
   - `report_external_api_failure(service_name, reason)` / `report_external_api_success(service_name)`: 슬라이딩 윈도우(5분) 내 3회 연속 실패 감지.
2. **`backend/main.py` (수정)**
   - HTTP 미들웨어 추가: 응답 `status_code >= 500` 또는 미처리 `Exception` 발생 시 `asyncio.create_task`로 백그라운드 알림 전송 후 원래 응답/예외 유지.
   - `GET /health` 엔드포인트 추가:
     - Supabase DB: `childbook_items` `select("id").limit(1)` (타임아웃 5초)
     - Supabase Auth: `GET {SUPABASE_URL}/auth/v1/health` (`apikey` 헤더 포함, 타임아웃 5초)
     - 둘 다 정상이면 `200 OK`, 하나라도 실패하면 `503 Service Unavailable` + 실패 컴포넌트 명시.
3. **`backend/services/loan_status.py` (수정)**
   - 정보나루 API 호출 성공 시 `report_external_api_success("data4library")`, 예외/비정상 응답 시 `report_external_api_failure("data4library", reason)` 호출.

### 5.2 프론트엔드 (`frontend/`)
1. **`frontend/app/api/alert/route.ts` (신규)**
   - `POST /api/alert`: Origin 검증 → `code` 화이트리스트 검증 → 5분 인메모리 쿨다운 → 사전 매핑된 쉬운 한글 메시지로 Telegram `sendMessage` 직접 호출.
   - 서버 전용 환경변수 `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` 사용 (`NEXT_PUBLIC_` 미사용).
2. **`frontend/lib/alert.ts` (신규)**
   - `reportBlockingError(code, detail?)`: 상용 도메인(`checkjari.com`, `www.checkjari.com`)에서만 `/api/alert`로 fire-and-forget 요청 전송 (`keepalive: true`, 예외 완전 무시).
3. **연동 지점 (3개 파일 최소 수정)**
   - `frontend/app/auth/AuthClient.tsx`: 카카오/구글 `signInWithOAuth` 에러 시 `reportBlockingError('auth_oauth_failed', provider)`
   - `frontend/app/auth/callback/page.tsx`:
     - `sessionError` (중복 이메일 제외) → `reportBlockingError('auth_callback_failed', errorCode)`
     - `memberError` (`PGRST116` 제외) → `reportBlockingError('auth_member_fetch_failed', memberError.code)`
     - `/api/auth/me/agreements` 실패/타임아웃 → `reportBlockingError('auth_signup_failed', reason)`
   - `frontend/lib/api.ts`: `apiFetch`에서 네트워크 단절/타임아웃(`TypeError`/`AbortError`) 시 `reportBlockingError('api_unreachable', path)`, 게이트웨이/프록시 장애(`502`/`503`/`504`, FastAPI 미도달 영역) 시 `reportBlockingError('api_gateway_error', `${status}:${path}`)` (일반 `500`은 백엔드 레이어 1과 중복 알림을 피하기 위해 프론트에서 제외)

### 5.3 외부 생존 감시 (`.github/workflows/uptime-monitor.yml`, 신규)
- **트리거**: `schedule: cron: '*/10 * * * *'` + `workflow_dispatch` (수동 테스트용)
- **점검 항목**:
  1. `https://checkjari.com` → HTTP 200 (10초 타임아웃, 실패 시 10초 후 1회 재시도)
  2. `https://api.checkjari.com/health` → HTTP 200 (10초 타임아웃, 실패 시 10초 후 1회 재시도)
- **상태 전환 알림**:
  - 장애 발생 시: 직전 run이 성공이었거나 6회 연속 실패 시에만 텔레그램 긴급 알림 발송 후 step을 `exit 1`로 실패 처리.
  - 정상 복구 시: 직전 run이 실패였다면 `✅ [책자리 복구]` 알림 발송.

---

## 6. 테스트 및 배포 체크리스트

### 단위 테스트
- **백엔드 (`backend/tests/test_alert_notifier.py`)**:
  - 동일 키 10분 쿨다운 억제 및 누적 건수 표기 검증
  - 4xx 무시, 5xx / 미처리 예외 알림 발송 검증
  - 정보나루 2회 실패 시 미발송 → 3회 연속 실패 시 발송 → 성공 시 리셋 검증
  - `ALERT_ENABLED=false` 시 미발송 검증
  - `GET /health` 정상(200) 및 DB/Auth 실패(503) 검증
- **프론트엔드 (`frontend/app/api/alert/route.test.ts`)**:
  - 비허용 Origin 차단(403), 비허용 에러코드 차단(400)
  - 허용된 요청 정상 발송(200) 및 5분 쿨다운 억제 검증

### 배포 시 환경변수 설정 (사용자 수동 확인 항목)
1. **AWS Lightsail (`backend/.env`)**: `ALERT_ENABLED=true` 추가 후 `sudo systemctl restart fastapi.service` (기존 `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` 재사용)
2. **Vercel (Production Env)**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` 추가 (Server-side only)
3. **GitHub Repository Secrets**: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` 추가
