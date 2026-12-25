"""
Gemini API 기반 스레드 콘텐츠(캡션 + 카드 설명) 생성 서비스.

generate_ai_threads_content()  : 신규 콘텐츠 생성
apply_feedback_with_gemini()   : 관리자 피드백 반영 재생성
generate_fallback_content()    : Gemini 불가 시 로컬 DB 기반 폴백
"""

import asyncio
import datetime
import json
import re
import urllib.parse
from typing import Optional, List

import google.generativeai as genai

from core.config import GEMINI_API_KEY
from services.text_trimmer import force_trim_description, trim_text_fallback
from services.card_generator import clean_book_title


def remove_hashtags_and_clean(caption: str, curation_tag: Optional[str] = None) -> str:
    """
    본문 캡션에서 다중 해시태그를 정제하되, 스레드(Threads)의 1게시물 1공식토픽 정책에 맞춰
    첫 번째 대표 토픽을 항상 '#그림책'으로 고정하고, 뒤이어 세부 테마 태그를 배치합니다.
    """
    # 모든 해시태그 검색
    tags = re.findall(r'#\S+', caption)
    # 본문에서 해시태그 모두 제거
    cleaned = re.sub(r'#\S+', '', caption)
    # 각 줄의 연속 공백 정리 및 strip
    lines = [re.sub(r'[ \t]+', ' ', line).strip() for line in cleaned.split('\n')]
    cleaned = '\n'.join(lines)
    # 연속 줄바꿈(3개 이상) 정돈
    cleaned = re.sub(r'\n{3,}', '\n\n', cleaned).strip()
    
    # 핵심 대표 토픽 태그 구성: 첫 번째 태그는 항상 '#그림책' 고정 (스레드 메인 토픽 지정용)
    valid_tags = ["#그림책"]
    if tags:
        for t in tags:
            clean_t = re.sub(r'[^\w#가-힣]', '', t.strip())
            if not clean_t.startswith("#"):
                clean_t = f"#{clean_t}"
            if clean_t not in valid_tags and clean_t != "#그림책":
                valid_tags.append(clean_t)
                
    if len(valid_tags) == 1 and curation_tag:
        clean_c = curation_tag.lstrip("#")
        if clean_c and f"#{clean_c}" not in valid_tags and clean_c != "그림책":
            valid_tags.append(f"#{clean_c}")
            
    if "#책육아" not in valid_tags and len(valid_tags) < 3:
        valid_tags.append("#책육아")

    # 최대 3개까지만 취함 (#그림책 + 세부태그 1~2개)
    selected_tags = valid_tags[:3]
    tag_str = " ".join(selected_tags)
    cleaned = f"{cleaned}\n\n{tag_str}".strip()
            
    return cleaned


def normalize_caption_intro(caption: str) -> str:
    """기존 캡션 상단에 존재할 수 있는 고정된 공식 인사말(안녕하세요, 책자리 입니다)을 제거하여 피드 첫 줄 훅(Hook)이 즉시 노출되도록 정리합니다."""
    lines = caption.split('\n')
    if lines and '안녕하세요' in lines[0] and '책자리' in lines[0]:
        lines.pop(0)
        while lines and not lines[0].strip():
            lines.pop(0)
        caption = '\n'.join(lines)
    return caption.strip()


GEMINI_MODEL_CANDIDATES = ("gemini-2.5-flash", "gemini-3-flash-preview", "gemini-flash-latest")
GEMINI_REQUEST_TIMEOUT_SEC = 20


def _configure_gemini():
    """Gemini API 설정을 초기화합니다."""
    if GEMINI_API_KEY:
        genai.configure(api_key=GEMINI_API_KEY)



def generate_fallback_content(
    curation_title: str, curation_tag: str, books: List[dict]
) -> dict:
    """Gemini API 호출이 불가할 때 로컬 DB의 도서 소개 및 요약 정보를 정제하여 스마트 폴백 텍스트를 구성합니다."""
    tag_clean = curation_tag.lstrip("#") if curation_tag else "도서추천"
    caption = (
        f"도서관에서 30권씩 빌려보다가 결국 반납 못 하고 내돈내산한 그림책.\n\n"
        f"수십만 원짜리 전집보다 이 단행본들이 아이 반응 훨씬 터짐...\n"
        f"아이들은 재밌으면 알아서 책 좋아하게 되어있거든!\n\n"
        f"실패 없는 <{curation_title}> 5권, 이번 주말 도서관 갈 때 저장해두고 찾아봐 📌\n\n"
        f"#그림책 #{tag_clean} #책육아"
    )
    caption = normalize_caption_intro(caption)

    card_descriptions = []
    for b in books[:5]:
        raw_desc = b.get("description") or b.get("curation_note") or f"{b.get('title')} 도서입니다."
        card_descriptions.append(trim_text_fallback(raw_desc))

    return {
        "caption": caption,
        "card_descriptions": card_descriptions,
        "is_fallback": True,
    }


def generate_ai_threads_content(
    curation_title: str, curation_tag: str, books: List[dict]
) -> dict:
    """Gemini API를 사용하여 스레드용 캡션 및 5권 도서의 3줄 요약 설명(각 65자 내외)을 생성합니다."""
    if not GEMINI_API_KEY:
        print("⚠️ GEMINI_API_KEY가 존재하지 않아 스마트 폴백 메커니즘을 작동합니다.")
        return generate_fallback_content(curation_title, curation_tag, books)

    _configure_gemini()


    books_info = [
        {
            "index": idx + 1,
            "title": clean_book_title(b.get("title") or ""),
            "publisher": b.get("publisher"),
            "description": b.get("description") or b.get("curation_note") or "",
        }
        for idx, b in enumerate(books[:5])
    ]

    prompt = f"""
당신은 아동 도서 큐레이션 서비스 '책자리'의 10만 팔로워 육아 인플루언서이자 전문 사서입니다.
아래 도서 목록과 큐레이션 테마 정보를 바탕으로, 스레드(Threads)에서 조회수 10만 이상 터지는 초압축 사이다 캡션(caption)과 각 도서 카드뉴스 이미지용 3줄 요약 설명 5개(card_descriptions)를 생성해 주세요.

[큐레이션 정보]
- 테마 제목: {curation_title}
- 분류 태그: {curation_tag}

[도서 목록 (총 5권)]
{json.dumps(books_info, ensure_ascii=False, indent=2)}

[작성 지침 - 10만 바이럴 5대 앵글 지능형 선택 & 초압축 사이다 구어체]
1. 본문 캡션(caption) 작성 지침:
   - **글자 수**: 공백 포함 **180자에서 250자 내외 (초압축 6~8줄)**. 길고 뻔한 에세이 반성문은 절대 금지합니다!
   - **🔥 5대 바이럴 앵글 중 테마에 가장 적합한 1가지를 자율 선택하여 작성**:
     * **[앵글 1: 현실 팩폭 / 사이다형]**
       "솔직히 전집 100만 원어치 살 필요 없음. 도서관에서 이 5권이면 끝남."
       "책만 펴면 3초 만에 도망가던 5세 아이가 웬일로 엉덩이 붙이고 20분 동안 본 책."
     * **[앵글 2: 선배맘/사서 찐 경험 & 권위형]**
       "도서관에서 30권씩 빌려보다가 결국 반납 못 하고 직접 사버린 그림책."
       "우리 집 TV 없앤 지 3년째, 아이가 매일 스스로 뽑아오는 그림책들."
     * **[앵글 3: 상황별 즉각 처방 / 결핍 직격형]**
       "밤 11시까지 안 자고 버티는 4~7세 아이 10분 만에 기절시키는 책."
       "어린이집 등원할 때마다 문 앞에서 우는 아이에게 읽어줬더니 마법처럼 통함."
     * **[앵글 4: 아이들 찐 반응 / 유머형]**
       "엄마가 읽어주다 빵 터지고 아이는 숨넘어가게 웃은 그림책들."
       "아이들은 교훈적인 책보다 이런 엉뚱한 책에 환장하거든..."
     * **[앵글 5: 도서관 대출 꿀팁 / 실패 방지형]**
       "이번 주말 도서관 가기 전에 무조건 저장해둬야 할 4~7세 필독서."
       "도서관 수만 권 중에 뭘 골라야 할지 모르겠다면 그냥 이 5권 집어와!"
   
   - **본문 구성 (6~8줄 초간결 구조)**:
     1. [1~2줄]: 선택한 앵글의 강력한 첫 줄 도파민 훅
     2. [2~3줄]: 짧고 명쾌한 사이다 공감 & 현실 육아 에피소드 (예: "아이들은 재밌으면 알아서 책 좋아하게 되어있거든!")
     3. [1줄]: 테마 소개 (<{curation_title}> 5권 묶어둠!)
     4. [1줄]: 도서관 대출/저장 유도 ("이번 주말 도서관 갈 때 저장해두고 찾아봐 📌")
     5. [빈 줄 후]: 핵심 토픽 태그 2~3개 (첫 번째 태그는 대표 토픽 선정을 위해 반드시 `#그림책`, 이어서 `#{curation_tag} #책육아`)
   
   - **어조/문체**: **100% 반말 구어체 필수** (~야, ~해봐, ~했어, ~이거든, ~추천해, ~끝남, ~찾아봐).
   - **절대 금지**: 존댓말(~해요, ~하세요, ~입니다) 사용 금지 / 매번 똑같은 고정 인사말 / 장황한 반성문 에세이 / 본문 내 책 제목 나열 / URL / 구걸성 멘트('스하리' 등)

2. 카드뉴스 도서 요약(card_descriptions) 작성 지침:
    - 5권 각각에 대해 각 도서별 3줄 요약 설명 (공백 포함 60자에서 70자 사이, 총 5개).
    - 문장이 뚝뚝 끊기지 않고 앞뒤 문장이 자연스럽게 이어지는 완성형 문장으로 작성.
    - 정중한 존댓말 종결 어미 사용 (반말 금지, "~이야기입니다" 연속 반복 지양).
    - 추천평 배제, 순수 줄거리 요약으로만 구성.

[반환 형식]
반드시 다음 JSON 구조로 응답해야 합니다:
{{
  "caption": "1~2줄 도파민 훅\\n\\n사이다 공감 2~3줄\\n<{curation_title}> 5권 묶어둠!\\n이번 주말 도서관 갈 때 저장해두고 찾아봐 📌\\n\\n#그림책 #{curation_tag} #책육아",
  "card_descriptions": [
    "1번 책의 3줄 요약 (60~70자)",
    "2번 책의 3줄 요약 (60~70자)",
    "3번 책의 3줄 요약 (60~70자)",
    "4번 책의 3줄 요약 (60~70자)",
    "5번 책의 3줄 요약 (60~70자)"
  ]
}}
"""

    last_error = None
    for model_name in GEMINI_MODEL_CANDIDATES:
        try:
            model = genai.GenerativeModel(
                model_name,
                generation_config={"response_mime_type": "application/json"},
            )
            response = model.generate_content(
                prompt,
                request_options={"timeout": GEMINI_REQUEST_TIMEOUT_SEC},
            )
            res_data = json.loads(response.text)
            if not res_data.get("caption") or len(res_data.get("card_descriptions", [])) < 5:
                raise ValueError("Invalid response structure")
                
            caption = res_data["caption"].strip()
            caption = remove_hashtags_and_clean(caption, curation_tag)
            caption = normalize_caption_intro(caption)
            res_data["caption"] = caption
            
            res_data["card_descriptions"] = [
                force_trim_description(desc) for desc in res_data.get("card_descriptions", [])
            ]
            res_data["is_fallback"] = False
            return res_data
        except Exception as e:
            last_error = e
            print(f"❌ Gemini API ({model_name}) 오류 발생: {e}")
            continue

    print(f"❌ 모든 Gemini 모델 호출 실패: {last_error}. 스마트 폴백 메커니즘을 작동합니다.")
    return generate_fallback_content(curation_title, curation_tag, books)


async def apply_feedback_with_gemini(
    feedback_text: str,
    old_caption: str,
    old_descriptions: List[str],
    books: List[dict],
) -> tuple[Optional[dict], Optional[str]]:
    """Gemini API에 기존 텍스트 시안과 관리자의 피드백 내용을 전달하여 텍스트를 정교하게 재생성합니다."""
    if not GEMINI_API_KEY:
        return None, "GEMINI_API_KEY가 설정되어 있지 않습니다."

    _configure_gemini()

    books_info = [
        {
            "index": idx + 1,
            "title": clean_book_title(b.get("title") or ""),
            "publisher": b.get("publisher"),
            "old_description": old_descriptions[idx] if idx < len(old_descriptions) else "",
        }
        for idx, b in enumerate(books[:5])
    ]

    prompt = f"""
당신은 아동 도서 전문 큐레이션 서비스 '책자리'의 10만 팔로워 육아 인플루언서이자 전문 사서입니다.
사용자(관리자)로부터 이전에 작성된 스레드 캡션 및 개별 도서 5권 요약본에 대한 수정 요청(피드백)을 받았습니다.

[사용자 수정 요청 (피드백)]
"{feedback_text}"

[기존 캡션]
"{old_caption}"

[기존 도서 정보 및 이전 요약]
{json.dumps(books_info, ensure_ascii=False, indent=2)}

[작성 지침 - 초압축 사이다 구어체]
1. 본문 캡션(caption) 작성 지침:
   - 사용자의 피드백을 반영하되, 반드시 공백 포함 180자에서 250자 내외 초압축 6~8줄 구조(첫 줄 도파민 훅 ➔ 사이다 공감 ➔ 5권 안내 ➔ 도서관 저장 유도 📌 + 끝에 핵심 해시태그 2~3개)를 유지하세요.
   - 첫 번째 해시태그는 스레드 대표 토픽 배정을 위해 반드시 `#그림책`으로 작성하세요.
   - static 인사말("안녕하세요"), '스하리', '댓글 달아주세요', URL, 본문 내 책 제목 나열은 금지합니다.

2. 카드뉴스 도서 요약(card_descriptions) 작성 지침:
    - 5권 각각에 대해 공백 포함 60자에서 70자 사이 3줄 요약.
    - 정중한 존댓말 종결 어미 사용.

[반환 형식]
반드시 다음 JSON 구조로 응답해야 합니다:
{{
  "caption": "수정 반영된 초압축 6~8줄 캡션\\n\\n#그림책 #세부주제 #책육아",
  "card_descriptions": [
    "수정 반영된 1번 책의 3줄 요약 (60~70자)",
    "수정 반영된 2번 책의 3줄 요약 (60~70자)",
    "수정 반영된 3번 책의 3줄 요약 (60~70자)",
    "수정 반영된 4번 책의 3줄 요약 (60~70자)",
    "수정 반영된 5번 책의 3줄 요약 (60~70자)"
  ]
}}
"""

    last_error = None
    for model_name in GEMINI_MODEL_CANDIDATES:
        try:
            model = genai.GenerativeModel(
                model_name,
                generation_config={"response_mime_type": "application/json"},
            )
            response = await asyncio.to_thread(
                model.generate_content,
                prompt,
                request_options={"timeout": GEMINI_REQUEST_TIMEOUT_SEC},
            )
            res_data = json.loads(response.text)
            if not res_data.get("caption") or len(res_data.get("card_descriptions", [])) < 3:
                raise ValueError("Invalid response structure")
                
            caption = res_data["caption"].strip()
            caption = remove_hashtags_and_clean(caption)
            caption = normalize_caption_intro(caption)
            res_data["caption"] = caption
            
            res_data["card_descriptions"] = [
                force_trim_description(desc) for desc in res_data.get("card_descriptions", [])
            ]
            return res_data, None
        except Exception as e:
            last_error = e
            print(f"❌ Gemini 피드백 수정 ({model_name}) 오류: {e}")
            continue

    return None, str(last_error) if last_error else "알 수 없는 오류"


# ==============================================================================
# 메이커 스토리 ("내 얘기" - 기획자 & 6살 엄마의 책자리 개발기) 주간 로테이션
# ==============================================================================

MAKER_STORY_EPISODES: List[dict] = [
    {
        "id": 1,
        "title": "청구기호 찾기 귀찮아서 직접 만들기 시작",
        "topic": "기획자이자 6살 아이 엄마인데, 추천 도서 리스트 받아서 도서관 갈 때마다 검색대 앞에서 청구기호 하나씩 적는 게 너무 귀찮아서 직접 웹을 만들기 시작한 계기",
        "fallback_caption": (
            "본업은 서비스 기획자인데, 6살 아이 키우면서 도서관 다니다가 결국 내가 직접 사이트를 만들어버렸어.\n\n"
            "추천 도서 리스트 저장해놓고 도서관 가면 매번 검색대 앞에서 청구기호 하나씩 받아 적는 게 진짜 너무 귀찮더라고...\n"
            "옆에서 6살 아이는 빨리 가자고 소매 잡아당기지, 대출 중이면 또 허탕이지.\n\n"
            "그래서 '그냥 내가 편하게 쓰려고' 밤에 육퇴하고 뚝딱뚝딱 시작했는데, 쉽지 않은데 의외로 너무 재밌네?\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 2,
        "title": "기능 1 붙인 썰 - 전국 도서관 실시간 대출 조회",
        "topic": "처음엔 우리 동네 도서관 청구기호만 보려고 만들었는데, '지금 빌릴 수 있는지도 바로 알면 좋겠는데?' 싶어서 전국 1,600개 공공도서관 실시간 대출 여부까지 붙이게 된 이야기",
        "fallback_caption": (
            "처음엔 진짜 우리 동네 도서관 청구기호만 띄우려고 시작했거든?\n\n"
            "근데 막상 쓰다 보니까 '이 책 지금 대출 중이면 어쩌지?' 싶어서 실시간 대출 여부 기능을 붙였어.\n"
            "거기서 멈췄어야 했는데 욕심이 나서 전국 1,600개 도서관까지 연결해버림...\n\n"
            "기획자라 에러 뜰 때마다 식은땀 나는데, 파란불 '대출 가능' 뜰 때 그 쾌감이 미쳐서 계속 하게 돼.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 3,
        "title": "기능 2 붙인 썰 - 연령별·상황별 그림책 큐레이션",
        "topic": "청구기호만 찾으면 끝날 줄 알았는데 막상 도서관 가면 '6살한테 뭐 읽히지?' 고민돼서 잠자리·감정조절·어린이도서연구회 추천 도서 큐레이션까지 정리해 넣은 이야기",
        "fallback_caption": (
            "도서관 청구기호 기능 만들고 나니까 이번엔 다른 고민이 생기더라.\n\n"
            "'그래서 이번 주말엔 6살한테 무슨 책을 빌려주지?'\n"
            "매번 맘카페랑 블로그 뒤지는 것도 일이라서, 아예 잠자리·감정조절·어린이도서연구회 추천 책들을 테마별로 묶어두는 큐레이션 기능까지 붙여버렸어.\n\n"
            "내 귀찮음 해결하려고 시작한 건데 점점 진짜 서비스 같아져서 밤마다 뿌듯해하는 중.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 4,
        "title": "기능 3 붙인 썰 - 도서관 가기 전 내 책장 찜하기",
        "topic": "도서관 서가 앞에서 메모장 켜고 폰 번갈아 보다가 불편해서, 가기 전에 미리 담아두는 '내 책장(찜하기)' 기능까지 결국 붙여버린 이야기",
        "fallback_caption": (
            "주말에 6살 아이 데리고 도서관 갔다가 또 기능을 하나 더 붙이게 됐어.\n\n"
            "평소에 괜찮은 책 보이면 카톡 나에게 보내기에 쌓아두는데, 막상 서가 앞에 서면 다 섞여서 못 찾겠더라고.\n"
            "그래서 도서관 가기 전에 미리 담아두는 '내 책장' 찜하기 기능을 뚝딱 추가했지.\n\n"
            "불편한 거 하나씩 고칠 때마다 육퇴 시간이 순삭되는데, 이게 은근 힐링이야.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 5,
        "title": "낮엔 기획자, 저녁엔 6살 엄마, 밤엔 야간 개발자",
        "topic": "낮엔 회사 다니는 기획자, 저녁엔 6살 엄마, 밤 10시 육퇴 후엔 노트북 열고 버그 잡는 일상. 쉽지 않은데 하나씩 굴러가는 거 보면 묘하게 중독되고 재밌다는 이야기",
        "fallback_caption": (
            "낮엔 회사에서 기획서 쓰고, 저녁엔 6살 아이 밥 먹이고 책 읽어주고.\n"
            "밤 10시 육퇴하면 그때부터 노트북 열고 책자리 기능 고치는 게 요즘 내 루틴이야.\n\n"
            "솔직히 체력적으로 쉽진 않거든? 눈 침침할 때도 많고.\n"
            "근데 내가 머릿속으로만 그리던 기능이 화면에서 실제로 딱 돌아가는 순간이 너무 재밌어서 오늘도 못 자고 노트북 열었어.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 6,
        "title": "기획자가 직접 만들어보니 알게 된 것들",
        "topic": "회사에선 기획서 쓰고 개발자님께 넘기기만 했는데, 직접 부딪혀보니까 버튼 하나 위치 바꾸고 데이터 맞추는 게 이렇게 손이 많이 가는지 처음 알았다는 인간적인 깨달음",
        "fallback_caption": (
            "회사에서 기획할 땐 '이 버튼 위치만 살짝 옮겨주시면 돼요~' 쉽게 말했었는데...\n\n"
            "6살 아이 도서관 책 찾기 사이트 직접 만들어보면서 반성 진짜 많이 했어.\n"
            "모바일 화면 안 깨지게 맞추고, 도서관 데이터 꼬인 거 풀다 보면 새벽 1시가 순삭이더라.\n\n"
            "쉽지 않은데 내가 직접 만져보니까 기획 시야도 넓어지고, 무엇보다 내 손으로 만드는 재미가 쏠쏠해.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 7,
        "title": "내가 만든 걸로 도서관에서 5분 컷한 주말",
        "topic": "주말에 6살 아이 손잡고 도서관 가서 내가 만든 책자리 켜고 청구기호 보면서 5분 만에 책 5권 쏙쏙 뽑아온 날의 소소한 쾌감",
        "fallback_caption": (
            "이번 주말에 6살 아이 손잡고 도서관 가서 내가 만든 사이트 처음으로 제대로 써먹었어.\n\n"
            "집에서 미리 대출 가능한 책 찜해두고, 서가 앞에서 청구기호 보면서 5분 만에 5권 쏙쏙 뽑아옴!\n"
            "예전엔 검색대 앞에서 땀 뻘뻘 흘렸는데, 아이랑 책 읽을 시간이 확 늘었더라.\n\n"
            "별거 아닌 것 같아도 '아, 이 맛에 밤새웠지' 싶어서 혼자 엄청 뿌듯했던 하루.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 8,
        "title": "로그인 벽 과감하게 없애버린 이유",
        "topic": "처음엔 로그인해야 도서관 조회되게 만들었는데, 내가 엄마 입장에서 써보니까 귀찮아서 바로 뒤로가기 누르겠더라. 그래서 비로그인도 바로 조회되게 확 열어버린 이야기",
        "fallback_caption": (
            "처음엔 로그인해야 우리 동네 도서관 대출 여부 보이게 만들어뒀었거든.\n\n"
            "근데 도서관 앞에서 내가 직접 써보니까... 한 손엔 아이 손 잡고 있는데 로그인하라고 뜨면 나라도 바로 뒤로가기 누르겠더라.\n"
            "그래서 고민 안 하고 비로그인도 바로 도서관 검색이랑 청구기호 보게 확 열어버렸어.\n\n"
            "내가 진짜 쓰는 사람이 되니까 기획서 백 장보다 답이 빨리 보이네.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 9,
        "title": "6살 아이가 내 첫 번째 베타 테스터",
        "topic": "밤에 화면 만지고 있으면 6살 아이가 와서 '엄마 이거 내가 좋아하는 책 찾아주는 거야?' 하며 같이 표지 고르는 모습 보고 피곤이 싹 풀린 이야기",
        "fallback_caption": (
            "책자리 첫 번째 베타 테스터는 우리 집 6살이야.\n\n"
            "노트북 앞에서 그림책 표지 정리하고 있으면 슬쩍 옆에 와서 '엄마 이거 재밌겠다, 내일 도서관에서 빌려줘!' 하고 손가락으로 콕콕 찍거든.\n"
            "청구기호 찾기 귀찮아서 시작한 작은 프로젝트가 어느새 아이랑 주말 도서관 약속 잡는 놀이가 됐어.\n\n"
            "만드는 과정은 좌충우돌이지만 이 맛에 계속 굴려보는 것 같아.\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
    {
        "id": 10,
        "title": "어제까지 잘 되던 게 안 될 때의 식은땀",
        "topic": "분명 어제까지 잘 되던 도서관 검색이 갑자기 안 돼서 육퇴 후 식은땀 흘리며 고친 썰. 쉽지 않지만 누가 써준다는 생각에 오늘도 노트북을 연다는 이야기",
        "fallback_caption": (
            "사이드 프로젝트 하면서 제일 무서운 순간: 분명 어제까지 멀쩡하던 기능이 오늘 갑자기 안 될 때.\n\n"
            "어젯밤에도 육퇴하고 들어갔더니 도서관 검색이 삐걱거려서 한참 씨름했거든.\n"
            "기획자가 이걸 왜 사서 고생하나 싶다가도, 누가 책자리에서 책 찾아서 빌려봤다는 얘기 들으면 피로가 싹 날아가.\n\n"
            "완벽하진 않아도 매일 조금씩 고쳐가는 재미로 오늘도 굴려보는 중!\n\n"
            "#그림책 #책육아 #사이드프로젝트"
        ),
    },
]


def get_weekly_maker_story_episode(
    target_date: Optional[datetime.date] = None,
    episode_index: Optional[int] = None,
) -> dict:
    """주차(ISO week) 기반으로 매주 겹치지 않는 메이커 스토리 에피소드를 선택합니다."""
    if episode_index is not None:
        return MAKER_STORY_EPISODES[episode_index % len(MAKER_STORY_EPISODES)]

    if target_date is None:
        tz_kst = datetime.timezone(datetime.timedelta(hours=9))
        target_date = datetime.datetime.now(tz_kst).date()

    iso_year, iso_week, _ = target_date.isocalendar()
    week_seq = iso_year * 53 + iso_week
    return MAKER_STORY_EPISODES[week_seq % len(MAKER_STORY_EPISODES)]


def _clean_maker_story_hashtags(caption: str) -> str:
    """메이커 스토리 캡션의 해시태그를 깔끔하게 정제합니다 (최대 3개, #그림책 1순위 고정)."""
    tags = re.findall(r"#\S+", caption)
    cleaned = re.sub(r"#\S+", "", caption)
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in cleaned.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()

    valid_tags = ["#그림책"]
    for t in tags:
        clean_t = re.sub(r"[^\w#가-힣]", "", t.strip())
        if not clean_t.startswith("#"):
            clean_t = f"#{clean_t}"
        if clean_t not in valid_tags and clean_t != "#그림책":
            valid_tags.append(clean_t)

    for default_tag in ("#책육아", "#사이드프로젝트"):
        if default_tag not in valid_tags and len(valid_tags) < 3:
            valid_tags.append(default_tag)

    tag_str = " ".join(valid_tags[:3])
    return f"{cleaned}\n\n{tag_str}".strip()


def generate_maker_story_fallback(episode: dict) -> dict:
    """Gemini API 호출 불가 시 메이커 스토리 폴백 텍스트를 반환합니다."""
    caption = normalize_caption_intro(episode["fallback_caption"])
    caption = _clean_maker_story_hashtags(caption)
    return {
        "title": f"메이커 스토리 EP.{episode['id']} - {episode['title']}",
        "caption": caption,
        "episode_id": episode["id"],
        "is_fallback": True,
    }


def generate_ai_maker_story(
    episode: Optional[dict] = None,
    target_date: Optional[datetime.date] = None,
) -> dict:
    """Gemini API를 사용하여 6살 엄마 기획자의 인간적인 메이커 스토리('내 얘기') 스레드 본문을 생성합니다."""
    ep = episode or get_weekly_maker_story_episode(target_date=target_date)
    story_title = f"메이커 스토리 EP.{ep['id']} - {ep['title']}"

    if not GEMINI_API_KEY:
        print("⚠️ GEMINI_API_KEY가 존재하지 않아 메이커 스토리 폴백을 작동합니다.")
        return generate_maker_story_fallback(ep)

    _configure_gemini()

    prompt = f"""
당신은 IT 서비스 기획자이자 6살 아이를 키우는 엄마입니다.
추천 도서를 들고 도서관에 갈 때마다 매번 검색대 앞에서 청구기호를 찾는 게 너무 귀찮아서,
직접 아동 도서 큐레이션 & 도서관 실시간 대출 조회 웹 서비스 '책자리'를 육퇴 후 틈틈이 만들고 있습니다.

아래 [이번 주 이야기 주제]를 바탕으로 스레드(Threads)에 올릴 인간적이고 솔직한 텍스트 글을 작성해 주세요.

[화자 배경 (사실 기반, 과장 금지)]
- 본업: IT 서비스 기획자 / 6살 아이 엄마
- 시작한 계기: 추천 도서 보고 도서관 갈 때마다 청구기호 찾기 너무 귀찮아서 내가 쓰려고 만들기 시작함
- 만들다 보니 하나씩 붙인 실제 기능들:
  1) 전국 1,600+ 공공도서관 실시간 대출 가능 여부 & 청구기호 한 번에 조회
  2) 연령별·상황별(잠자리, 감정조절, 어린이도서연구회 등) 그림책 큐레이션
  3) 도서관 가기 전에 미리 담아두는 '내 책장(찜하기)'
  4) 엄마 입장에서 귀찮아서 비로그인도 바로 조회되게 로그인 벽 제거
- 정서: 육아와 회사 일 병행하며 만드는 게 쉽지 않지만, 내가 만든 기능이 실제로 굴러가고 도서관에서 써먹을 때 진짜 재밌고 뿌듯함

[이번 주 이야기 주제]
- 에피소드: {ep['title']}
- 핵심 소재: {ep['topic']}

[작성 지침]
1. **분량**: 공백 포함 **220자~330자 내외 (7~10줄)**. 모바일 스레드에서 한눈에 편하게 읽히도록 2~3문장마다 빈 줄을 넣어주세요.
2. **톤앤매너**:
   - **100% 친근하고 솔직한 반말 구어체** (~어, ~거든, ~더라고, ~해, ~중이야).
   - 거창한 스타트업 대표 느낌, 홍보/광고 느낌, 뻔한 성공담은 절대 금지!
   - 진짜 옆집 6살 엄마 기획자가 육퇴하고 스레드에 툭 털어놓는 듯한 인간미와 소소한 유머, 진정성이 느껴져야 합니다.
3. **금지 사항**:
   - 존댓말(~해요, ~입니다) 금지
   - "안녕하세요, 책자리입니다" 같은 고정 인사말 금지
   - URL(https://...) 본문 포함 금지 (링크는 첫 댓글로 별도 등록됨)
   - 없는 기능 지어내기 금지 (위 실제 기능 범위 안에서만 자연스럽게 언급)
4. **해시태그**:
   - 마지막 빈 줄 뒤에 `#그림책 #책육아 #사이드프로젝트` 등 3개만 깔끔하게 배치 (첫 번째는 반드시 `#그림책`).

[반환 형식]
반드시 다음 JSON 구조로 응답해야 합니다:
{{
  "caption": "인간적인 메이커 스토리 본문\\n\\n#그림책 #책육아 #사이드프로젝트"
}}
"""

    last_error = None
    for model_name in GEMINI_MODEL_CANDIDATES:
        try:
            model = genai.GenerativeModel(
                model_name,
                generation_config={"response_mime_type": "application/json"},
            )
            response = model.generate_content(
                prompt,
                request_options={"timeout": GEMINI_REQUEST_TIMEOUT_SEC},
            )
            res_data = json.loads(response.text)
            if not res_data.get("caption"):
                raise ValueError("Invalid maker story response structure")

            caption = normalize_caption_intro(res_data["caption"].strip())
            caption = _clean_maker_story_hashtags(caption)
            return {
                "title": story_title,
                "caption": caption,
                "episode_id": ep["id"],
                "is_fallback": False,
            }
        except Exception as e:
            last_error = e
            print(f"❌ Gemini API 메이커 스토리 ({model_name}) 오류 발생: {e}")
            continue

    print(f"❌ 모든 Gemini 모델 메이커 스토리 호출 실패: {last_error}. 폴백을 작동합니다.")
    return generate_maker_story_fallback(ep)


async def apply_maker_story_feedback_with_gemini(
    feedback_text: str,
    old_caption: str,
) -> tuple[Optional[dict], Optional[str]]:
    """관리자의 텔레그램 피드백을 반영하여 메이커 스토리 텍스트 시안을 수정합니다."""
    if not GEMINI_API_KEY:
        return None, "GEMINI_API_KEY가 설정되어 있지 않습니다."

    _configure_gemini()

    prompt = f"""
당신은 IT 서비스 기획자이자 6살 아이를 키우는 엄마로, 도서관 청구기호 찾기 귀찮아서 직접 '책자리' 서비스를 만들고 있습니다.
관리자(본인)로부터 이전에 작성한 메이커 스토리 스레드 글에 대한 수정 요청을 받았습니다.

[수정 요청 (피드백)]
"{feedback_text}"

[기존 글]
"{old_caption}"

[작성 지침]
- 피드백을 정확히 반영하되, 공백 포함 220자~350자 내외의 솔직하고 인간적인 반말 구어체를 유지하세요.
- 존댓말, 고정 인사말("안녕하세요"), 본문 내 URL은 금지합니다.
- 마지막 빈 줄 뒤에 `#그림책 #책육아 #사이드프로젝트` 등 핵심 해시태그 3개를 유지하세요 (첫 번째는 반드시 `#그림책`).

[반환 형식]
반드시 다음 JSON 구조로 응답해야 합니다:
{{
  "caption": "수정 반영된 메이커 스토리 본문\\n\\n #그림책 #책육아 #사이드프로젝트"
}}
"""

    last_error = None
    for model_name in GEMINI_MODEL_CANDIDATES:
        try:
            model = genai.GenerativeModel(
                model_name,
                generation_config={"response_mime_type": "application/json"},
            )
            response = await asyncio.to_thread(
                model.generate_content,
                prompt,
                request_options={"timeout": GEMINI_REQUEST_TIMEOUT_SEC},
            )
            res_data = json.loads(response.text)
            if not res_data.get("caption"):
                raise ValueError("Invalid maker story feedback response structure")

            caption = normalize_caption_intro(res_data["caption"].strip())
            caption = _clean_maker_story_hashtags(caption)
            return {"caption": caption}, None
        except Exception as e:
            last_error = e
            print(f"❌ Gemini 메이커 스토리 피드백 수정 ({model_name}) 오류: {e}")
            continue

    return None, str(last_error) if last_error else "알 수 없는 오류"


