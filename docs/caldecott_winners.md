# 칼데콧상 수상작 (2000-2027년 예정)

2000년 이후 칼데콧 메달(Caldecott Medal) 수상작 목록입니다. 국내 번역본이 있는 경우 해당 제목을 기재했습니다.

> **2027년 수상작 발표 예정일**: **2027년 1월 26일 (KST)** (미국도서관협회 ALA Youth Media Awards)  
> 발표 당일 오전 9시(KST)에 백엔드 리마인더 스케줄러(`backend/services/caldecott_reminder.py`)가 텔레그램(및 설정 시 Slack)으로 알림을 자동 발송합니다.

| 연도 | 제목 (한글/원제) | 작가 (글/그림) |
|------|------------------|----------------|
| 2027 | *(2027-01-26 발표 예정 — 발표 후 추가)* | - |
| 2026 | **Fireworks** (번역 미출간) | Cátia Chien (그림), Matthew Burgess (글) |
| 2025 | **Chooch Helped** (번역 미출간) | Rebecca Lee Kunz (그림), Andrea L. Rogers (글) |
| 2024 | **빅** (Big) | 바시티 해리슨 (Vashti Harrison) |
| 2023 | **핫도그** (Hot Dog) | 더그 살라티 (Doug Salati) |
| 2022 | **물냉이** (Watercress) | 제이슨 친 (그림), 안드레아 왕 (글) |
| 2021 | **우리는 물의 수호자입니다** (We Are Water Protectors) | 미카엘라 고드 (그림), 캐롤 린드스트롬 (글) |
| 2020 | **The Undefeated** (더 언디피티드) | 카디르 넬슨 (그림), 콰미 알렉산더 (글) |
| 2019 | **안녕, 나의 등대** (Hello Lighthouse) | 소피 블랙올 (Sophie Blackall) |
| 2018 | **눈보라** (Wolf in the Snow) | 매튜 코델 (Matthew Cordell) |
| 2017 | **빛나는 아이** (Radiant Child) | 자바카 셉토 (Javaka Steptoe) |
| 2016 | **위니를 찾아서** (Finding Winnie) | 소피 블랙올 (그림), 린지 매틱 (글) |
| 2015 | **비클의 모험** (The Adventures of Beekle) | 댄 샌탯 (Dan Santat) |
| 2014 | **로커모티브** (Locomotive) | 브라이언 플로카 (Brian Floca) |
| 2013 | **이건 내 모자가 아니야** (This Is Not My Hat) | 존 클라센 (Jon Klassen) |
| 2012 | **데이지의 공** (A Ball for Daisy) | 크리스 라쉬카 (Chris Raschka) |
| 2011 | **아모스 할아버지가 아픈 날** (A Sick Day for Amos McGee) | 에린 E. 스테드 (그림), 필립 C. 스테드 (글) |
| 2010 | **사자와 생쥐** (The Lion & the Mouse) | 제리 핑크니 (Jerry Pinkney) |
| 2009 | **한밤의 선물** (The House in the Night) | 베스 크롬스 (그림), 수잔 마리 스완슨 (글) |
| 2008 | **위고 카브레** (The Invention of Hugo Cabret) | 브라이언 셀즈닉 (Brian Selznick) |
| 2007 | **시간 상자** (Flotsam) | 데이비드 위즈너 (David Wiesner) |
| 2006 | **안녕, 빠이빠이 창문** (The Hello, Goodbye Window) | 크리스 라쉬카 (그림), 노튼 저스터 (글) |
| 2005 | **달을 먹은 아기 고양이** (Kitten's First Full Moon) | 케빈 헹크스 (Kevin Henkes) |
| 2004 | **쌍둥이 빌딩 사이를 걸어간 남자** (The Man Who Walked Between the Towers) | 모디캐이 저스타인 (Mordicai Gerstein) |
| 2003 | **내 친구 토끼** (My Friend Rabbit) | 에릭 로만 (Eric Rohmann) |
| 2002 | **아기 돼지 세 마리** (The Three Pigs) | 데이비드 위즈너 (David Wiesner) |
| 2001 | **대통령이 되고 싶다고?** (So You Want to Be President?) | 데이비드 스몰 (그림), 주디스 세인트 조지 (글) |
| 2000 | **요셉의 작고 낡은 오버코트** (Joseph Had a Little Overcoat) | 심스 태백 (Simms Taback) |

> 참고: 연도는 수상 연도 기준이며, 출판 연도는 보통 그 전해입니다.

---

## 2027 칼데콧 수상작 발표일(2027-01-26) 도서 추가 체크리스트

발표 당일 아래 순서대로 진행하면 칼데콧 수상작 DB 등록과 SEO 메타데이터 반영을 5분 내에 마칠 수 있습니다.

1. **ALA 공식 발표 확인**
   - [ALA Caldecott Medal 공식 페이지](https://www.ala.org/alsc/awardsgrants/bookmedia/caldecott)에서 2027 메달 수상작(필요 시 아너상 포함)의 영문 원제, 작가(글/그림), 출판사, ISBN13을 확인합니다.
2. **Supabase DB 등록 (`add_caldecott_winner.py`)**
   - 먼저 `--dry-run`으로 알라딘 조회 결과(국내서 → 원서 폴백)와 표지 이미지(`cover500`) 유무를 검증합니다.
   ```bash
   python3 backend/scripts/add_caldecott_winner.py --isbn <ISBN13> --year 2027 --extra-tags "#테마1,#테마2" --dry-run
   python3 backend/scripts/add_caldecott_winner.py --isbn <ISBN13> --year 2027 --extra-tags "#테마1,#테마2"
   ```
   - 알라딘에 아직 미등록된 원서라면 `--no-aladin` 옵션과 `--title`, `--author`, `--publisher`, `--image-url`을 함께 지정합니다.
   - 홈/칼데콧 페이지 Visual First 정책상 유효한 표지 이미지(`image_url`, `noimg` 제외)가 있어야 화면에 노출됩니다.
3. **프론트엔드 SEO 연도 문구 업데이트 (`2000-2026` → `2000-2027`)**
   - `frontend/app/caldecott/page.tsx`
   - `frontend/lib/caldecott-api.ts`
   - `frontend/app/books/page.tsx`
   - `frontend/app/collections/curation/[tag]/page.tsx`
4. **수상작 목록 문서 반영**
   - 이 문서(`docs/caldecott_winners.md`) 상단 표의 `2027` 행을 실제 수상작 제목·작가로 갱신합니다.
5. **검증 및 배포**
   - 프리뷰 브랜치에서 `/caldecott`, `/books?curation=caldecott`, 홈 칼데콧 섹션에 신규 수상작 카드와 표지가 정상 노출되는지 확인 후 배포합니다.
