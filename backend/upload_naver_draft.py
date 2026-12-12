"""
네이버 블로그 스마트에디터 ONE 임시저장 자동화 스크립트

기존 `backend/generate_blog_post.py`가 생성한 원고(`.md`)와 카드뉴스 이미지(`card_1~5.png`)를
읽어 네이버 블로그 글쓰기 화면에 자동 입력하고 [저장(임시저장)]까지만 수행합니다.
(발행은 사용자가 네이버 블로그에서 직접 검수 후 클릭합니다.)

사용법:
  1) 최초 1회 로그인 세션 저장 (수동 로그인):
     backend/venv/bin/python backend/upload_naver_draft.py --login

  2) 특정 태그 원고 임시저장:
     backend/venv/bin/python backend/upload_naver_draft.py --tag 겨울

  3) 가장 최근 생성된 원고 임시저장:
     backend/venv/bin/python backend/upload_naver_draft.py

  4) 파싱 결과만 미리 확인 (브라우저 실행 안 함):
     backend/venv/bin/python backend/upload_naver_draft.py --tag 겨울 --dry-run
"""

from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple

from dotenv import load_dotenv

# backend/.env 로드
BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR / ".env")

DEFAULT_BLOG_ID = os.getenv("NAVER_BLOG_ID", "rkdgkssk02")
DEFAULT_FONT_FAMILY = "다시 시작해"
DEFAULT_FONT_SIZE = "fs16"
BLOG_POSTS_DIR = BACKEND_DIR / "output" / "blog_posts"
PROFILE_DIR = Path.home() / ".checkjari_naver_chrome_profile"

IMAGE_MARKER_RE = re.compile(
    r"^\[사진 첨부[^\]]*-\s*(.+?\.(?:png|jpg|jpeg|webp))\]$",
    re.IGNORECASE,
)
URL_LINE_RE = re.compile(r"^https?://\S+$")
BOOK_HEADER_RE = re.compile(r"^📖\s*(\d+)\.\s*(.+)$")
AGE_PAREN_RE = re.compile(r"\(추천\s*연령\s*:\s*([^)]+)\)")


@dataclass
class ParsedBlogPost:
    source_file: Path
    title: str
    # block types: "text" | "section_title" | "image" | "url" | "hr" | "spacer"
    blocks: List[Tuple[str, str]] = field(default_factory=list)
    tags: List[str] = field(default_factory=list)


def _split_book_header(raw_rest: str) -> Tuple[str, str, str]:
    """'도서명 - 저자 / 출판사 (추천 연령: 4~6세)'를 (도서명, 추천연령, 저자/출판사)로 분리합니다."""
    age_text = ""
    age_match = AGE_PAREN_RE.search(raw_rest)
    if age_match:
        age_text = f"(추천 연령: {age_match.group(1).strip()})"
        raw_rest = (raw_rest[: age_match.start()] + raw_rest[age_match.end() :]).strip()

    if " - " in raw_rest:
        book_title, author_pub = raw_rest.split(" - ", 1)
    else:
        book_title, author_pub = raw_rest, ""

    return book_title.strip(), age_text.strip(), author_pub.strip()


def _wrap_for_center_readability(line: str) -> List[str]:
    """문장 중간이 어색하게 끊기지 않도록 완전한 문장 끝(. ! ?)이나 긴 문장의 쉼표(,)에서만 자연스럽게 줄바꿈합니다."""
    stripped = line.strip()
    if not stripped:
        return [""]
    if stripped.startswith("[") and stripped.endswith("]"):
        return [stripped]
    if stripped.startswith("(") and stripped.endswith(")"):
        return [stripped]

    # 1차: 완전한 문장 끝(? ! .) 뒤에서만 분리 (따옴표 안의 문장부호는 분리하지 않음)
    sentences = re.split(r'(?<=[.!?])\s+(?![^"]*"(?:[^"]*"[^"]*")*$)', stripped)
    result: List[str] = []
    for sent in sentences:
        sent = sent.strip()
        if not sent:
            continue
        # 2차: 한 문장이 42자를 넘고 쉼표(,)가 있을 때만 쉼표 뒤에서 자연스럽게 호흡 분리
        if len(sent) > 42 and ", " in sent:
            clauses = sent.split(", ")
            for idx, clause in enumerate(clauses):
                suffix = "," if idx < len(clauses) - 1 else ""
                result.append(f"{clause.strip()}{suffix}")
        else:
            result.append(sent)
    return result


def copy_to_clipboard(text: str) -> None:
    """macOS 클립보드에 UTF-8 텍스트를 복사합니다 (이모지/한글 완벽 지원)."""
    subprocess.run(["pbcopy"], input=text.encode("utf-8"), check=True)


def send_telegram_message(text: str) -> bool:
    """backend/.env의 TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID로 알림을 전송합니다."""
    token = os.getenv("TELEGRAM_BOT_TOKEN")
    chat_id = os.getenv("TELEGRAM_CHAT_ID")
    if not token or not chat_id:
        print("⚠️ 텔레그램 환경변수가 없어 알림을 건너뜁니다.")
        return False
    try:
        import requests

        resp = requests.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
            timeout=15,
        )
        return resp.ok
    except Exception as e:
        print(f"⚠️ 텔레그램 알림 전송 실패: {e}")
        return False


def parse_blog_markdown(file_path: Path) -> ParsedBlogPost:
    """generate_blog_post.py가 생성한 원고를 참고 블로그(checkjari/224493040766) 스타일 블록으로 파싱합니다."""
    raw = file_path.read_text(encoding="utf-8")

    title_match = re.search(
        r"===\s*네이버 블로그 제목[^\n]*===\s*\n(.*?)\n={10,}",
        raw,
        re.DOTALL,
    )
    body_match = re.search(
        r"===\s*네이버 블로그 본문[^\n]*===\s*\n(.*?)\n={10,}",
        raw,
        re.DOTALL,
    )
    tags_match = re.search(
        r"===\s*네이버 블로그 태그[^\n]*===\s*\n(.*?)(?:\n={10,}|\Z)",
        raw,
        re.DOTALL,
    )

    if not title_match or not body_match:
        raise ValueError(
            f"원고 형식을 인식할 수 없습니다: {file_path}\n"
            "'=== 네이버 블로그 제목 ... ===' 및 '=== 네이버 블로그 본문 ... ===' 섹션이 필요합니다."
        )

    title = title_match.group(1).strip()
    body_raw = body_match.group(1).strip("\n")
    tags_raw = tags_match.group(1).strip() if tags_match else ""
    tags = [t.lstrip("#").strip() for t in tags_raw.split() if t.strip()]

    blocks: List[Tuple[str, str]] = []
    text_buffer: List[str] = []
    book_count_seen = 0
    seen_last_book_reason = False
    outro_hr_inserted = False

    def flush_text() -> None:
        if not text_buffer:
            return
        # 스마트에디터 ONE은 평문 Cmd+V 시 연속 빈 줄(\n\n)을 축소하는 경향이 있으므로
        # 빈 줄 기준으로 단락을 분리하고 단락 사이에 명시적 spacer("1")를 삽입합니다.
        paragraphs: List[str] = []
        current_para: List[str] = []
        for buf_line in text_buffer:
            if not buf_line.strip():
                if current_para:
                    paragraphs.append("\n".join(current_para))
                    current_para = []
            else:
                current_para.append(buf_line)
        if current_para:
            paragraphs.append("\n".join(current_para))

        for p_idx, para in enumerate(paragraphs):
            blocks.append(("text", para))
            if p_idx < len(paragraphs) - 1:
                blocks.append(("spacer", "1"))
        text_buffer.clear()

    lines = body_raw.splitlines()
    for idx, line in enumerate(lines):
        stripped = line.strip()

        # 기계적 라벨 제거 (참고 포스트 형식 일치)
        if stripped == "[직접 읽어준 줄거리 & 우리 아이 반응]":
            continue

        # URL 직전의 '👉 우리동네 도서관...' 안내 문구 제거 (OG 링크 카드만 깔끔하게 노출)
        if stripped.startswith("👉"):
            next_non_empty = ""
            for nxt in lines[idx + 1 :]:
                if nxt.strip():
                    next_non_empty = nxt.strip()
                    break
            if URL_LINE_RE.match(next_non_empty):
                continue

        # 도서 소제목 감지: 📖 1. 도서명 - 저자 / 출판사 (추천 연령: X~X세)
        book_match = BOOK_HEADER_RE.match(stripped)
        if book_match:
            flush_text()
            book_num = int(book_match.group(1))
            book_count_seen = max(book_count_seen, book_num)
            book_title, age_text, author_pub = _split_book_header(book_match.group(2).strip())

            if book_num == 1:
                blocks.append(("hr", ""))
            else:
                blocks.append(("spacer", "2"))

            blocks.append(("section_title", f"📖 {book_num}. {book_title}"))
            meta_lines = [m for m in (age_text, author_pub) if m]
            if meta_lines:
                blocks.append(("text", "\n".join(meta_lines)))
            continue

        # 이미지 마커
        img_match = IMAGE_MARKER_RE.match(stripped)
        if img_match:
            flush_text()
            img_path = img_match.group(1).strip()
            blocks.append(("image", img_path))
            continue

        # URL 단독 줄 (OG 링크 카드)
        if URL_LINE_RE.match(stripped):
            flush_text()
            blocks.append(("url", stripped))
            continue

        # '[책 읽고 아이와 나눈 질문 & 3분 독후활동]' 라벨은 볼드 단독 줄로 분리
        if stripped.startswith("[책 읽고 아이와 나눈 질문") and stripped.endswith("]"):
            had_blank_before = bool(text_buffer and not text_buffer[-1].strip())
            flush_text()
            if had_blank_before and blocks and blocks[-1][0] != "spacer":
                blocks.append(("spacer", "1"))
            blocks.append(("bold_line", stripped))
            continue

        # 5번째 책의 [이 책이 좋았던 이유] 이후 아웃트로 시작 지점에 구분선 자동 삽입
        if book_count_seen >= 5 and stripped == "[이 책이 좋았던 이유]":
            seen_last_book_reason = True
            text_buffer.append(stripped)
            continue

        if (
            seen_last_book_reason
            and not outro_hr_inserted
            and stripped
            and ("책자리" in stripped or "사실 저는" in stripped or "도서관에서 찾기" in stripped or "매주 아이와 도서관" in stripped)
        ):
            flush_text()
            blocks.append(("spacer", "2"))
            blocks.append(("hr", ""))
            outro_hr_inserted = True

        if not stripped:
            text_buffer.append("")
        else:
            text_buffer.extend(_wrap_for_center_readability(stripped))

    flush_text()

    return ParsedBlogPost(
        source_file=file_path,
        title=title,
        blocks=blocks,
        tags=tags,
    )


def resolve_markdown_file(file_arg: Optional[str], tag_arg: Optional[str]) -> Path:
    if file_arg:
        path = Path(file_arg).expanduser().resolve()
        if not path.exists():
            raise FileNotFoundError(f"지정한 원고 파일이 없습니다: {path}")
        return path

    if tag_arg:
        clean_tag = tag_arg.lstrip("#").strip()
        path = BLOG_POSTS_DIR / f"naver_blog_post_{clean_tag}.md"
        if not path.exists():
            raise FileNotFoundError(
                f"'{clean_tag}' 태그 원고 파일이 없습니다: {path}\n"
                f"먼저 `backend/venv/bin/python backend/generate_blog_post.py --tag {clean_tag}`를 실행하세요."
            )
        return path

    candidates = sorted(
        BLOG_POSTS_DIR.glob("naver_blog_post_*.md"),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not candidates:
        raise FileNotFoundError(f"생성된 블로그 원고가 없습니다: {BLOG_POSTS_DIR}")
    return candidates[0]


def create_chrome_driver():
    """지속 프로필(로그인 세션 유지)을 사용하는 로컬 Chrome WebDriver를 생성합니다."""
    from selenium import webdriver
    from selenium.webdriver.chrome.options import Options

    PROFILE_DIR.mkdir(parents=True, exist_ok=True)

    options = Options()
    options.add_argument(f"--user-data-dir={PROFILE_DIR}")
    options.add_argument("--profile-directory=Default")
    options.add_argument("--window-size=1280,960")
    options.add_argument("--disable-blink-features=AutomationControlled")
    options.add_experimental_option("excludeSwitches", ["enable-automation"])
    options.add_experimental_option("useAutomationExtension", False)

    driver = webdriver.Chrome(options=options)
    driver.execute_cdp_cmd(
        "Page.addScriptToEvaluateOnNewDocument",
        {
            "source": "Object.defineProperty(navigator, 'webdriver', {get: () => undefined});"
        },
    )
    return driver


def run_login_flow(blog_id: str) -> None:
    """최초 1회 사용자가 직접 네이버에 로그인하여 프로필 세션을 저장합니다."""
    driver = create_chrome_driver()
    try:
        print("\n🔐 네이버 로그인 창을 열었습니다.")
        print("   1) 브라우저에서 직접 로그인해 주세요. ('로그인 상태 유지' 체크 권장)")
        print("   2) 2단계 인증/보안문자가 뜨면 직접 완료해 주세요.")
        print("   3) 로그인이 끝나면 터미널로 돌아와 [Enter]를 눌러주세요.\n")

        driver.get("https://nid.naver.com/nidlogin.login?mode=form&url=https://blog.naver.com/" + blog_id)
        input("👉 로그인을 완료하셨다면 [Enter]를 누르세요...")

        driver.get(f"https://blog.naver.com/{blog_id}/postwrite")
        time.sleep(3)
        if "nidlogin" in driver.current_url:
            print("⚠️ 아직 로그인이 완료되지 않은 것 같습니다. 다시 `--login`으로 시도해 주세요.")
        else:
            print(f"✅ 로그인 세션이 저장되었습니다! ({PROFILE_DIR})")
            print("   이제 `--tag 겨울` 등으로 임시저장 자동화를 실행할 수 있습니다.")
    finally:
        driver.quit()


def _paste_and_enter(driver, text: str, press_enter: bool = True, wait_after: float = 0.4) -> None:
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.keys import Keys

    copy_to_clipboard(text)
    time.sleep(0.15)
    actions = ActionChains(driver)
    actions.key_down(Keys.COMMAND).send_keys("v").key_up(Keys.COMMAND).perform()
    time.sleep(wait_after)
    if press_enter:
        ActionChains(driver).send_keys(Keys.ENTER).perform()
        time.sleep(0.25)


def _dismiss_editor_popups(driver) -> None:
    """스마트에디터 ONE의 '작성 중인 글이 있습니다' 팝업 및 도움말 패널을 닫습니다."""
    from selenium.webdriver.common.by import By

    time.sleep(1.5)
    # 1) 임시저장 복구 팝업 -> 취소
    cancel_selectors = [
        "button.se-popup-button-cancel",
        ".se-popup-alert-confirm button.se-popup-button-cancel",
    ]
    for sel in cancel_selectors:
        btns = driver.find_elements(By.CSS_SELECTOR, sel)
        if btns and btns[0].is_displayed():
            btns[0].click()
            print("ℹ️  이전 작성글 복구 팝업을 닫았습니다 (새 글 작성).")
            time.sleep(0.8)
            break

    # 2) 우측 도움말 패널 닫기
    help_btns = driver.find_elements(By.CSS_SELECTOR, "button.se-help-panel-close-button")
    if help_btns and help_btns[0].is_displayed():
        help_btns[0].click()
        time.sleep(0.4)


def _upload_image_in_editor(driver, image_path: Path) -> None:
    """네이티브 macOS 파일 선택창을 띄우지 않고 스마트에디터 ONE에 이미지를 첨부합니다."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys
    from selenium.webdriver.support.ui import WebDriverWait

    if not image_path.exists():
        print(f"⚠️ 이미지 파일을 찾을 수 없어 건너뜁니다: {image_path}")
        return

    before_count = len(driver.find_elements(By.CSS_SELECTOR, ".se-component.se-image"))

    # 네이티브 파일 다이얼로그 차단 후 input[type=file] 캡처
    driver.execute_script(
        """
        window.__cjLastFileInput = null;
        if (!window.__cjOrigInputClick) {
            window.__cjOrigInputClick = HTMLInputElement.prototype.click;
        }
        HTMLInputElement.prototype.click = function() {
            if (this.type === 'file') {
                window.__cjLastFileInput = this;
                return;
            }
            return window.__cjOrigInputClick.apply(this, arguments);
        };
        """
    )

    try:
        img_btn = None
        for sel in [
            "button[data-name='image']",
            "button.se-image-toolbar-button",
            "li.se-toolbar-item-image button",
        ]:
            found = driver.find_elements(By.CSS_SELECTOR, sel)
            if found and found[0].is_displayed():
                img_btn = found[0]
                break

        if not img_btn:
            raise RuntimeError("스마트에디터 사진 첨부 버튼을 찾지 못했습니다.")

        img_btn.click()
        time.sleep(0.6)

        file_input = driver.execute_script("return window.__cjLastFileInput;")
        if file_input is None:
            inputs = driver.find_elements(By.CSS_SELECTOR, "input[type='file']")
            file_input = inputs[-1] if inputs else None

        if file_input is None:
            raise RuntimeError("이미지 업로드용 input[type='file'] 요소를 찾지 못했습니다.")

        file_input.send_keys(str(image_path.resolve()))
    finally:
        driver.execute_script(
            """
            if (window.__cjOrigInputClick) {
                HTMLInputElement.prototype.click = window.__cjOrigInputClick;
            }
            """
        )

    # 이미지 컴포넌트가 실제로 추가될 때까지 대기
    WebDriverWait(driver, 20).until(
        lambda d: len(d.find_elements(By.CSS_SELECTOR, ".se-component.se-image")) > before_count
    )
    time.sleep(1.2)

    # 이미지 아래 새 문단으로 커서 이동
    ActionChains(driver).send_keys(Keys.ENTER).perform()
    time.sleep(0.4)


def _find_visible(driver, selectors: List[str]):
    from selenium.webdriver.common.by import By

    for sel in selectors:
        for el in driver.find_elements(By.CSS_SELECTOR, sel):
            if el.is_displayed():
                return el
    return None


def _apply_center_align(driver) -> bool:
    """스마트에디터 ONE 툴바에서 '가운데 정렬'을 적용합니다."""
    center_option_selectors = [
        "button.se-toolbar-option-align-center-button",
        "button[data-value='center']",
        "button[data-name='align-center']",
    ]

    # 1) 드롭다운이 이미 열려있지 않다면 정렬 드롭다운 버튼 클릭
    center_btn = _find_visible(driver, center_option_selectors)
    if center_btn is None:
        dropdown_selectors = [
            "button[data-name='align-drop-down-with-justify']",
            "li.se-toolbar-item-align button",
            "button.se-align-left-toolbar-button",
            "button.se-align-center-toolbar-button",
            "button.se-align-right-toolbar-button",
            "button[data-name^='align-']",
        ]
        trigger = _find_visible(driver, dropdown_selectors)
        if trigger is None:
            return False
        trigger.click()
        time.sleep(0.35)
        center_btn = _find_visible(driver, center_option_selectors)

    if center_btn is None:
        return False

    center_btn.click()
    time.sleep(0.35)
    return True


def _insert_horizontal_line(driver) -> bool:
    """스마트에디터 ONE 기본 구분선(se-horizontalLine)을 삽입합니다."""
    hr_btn = _find_visible(
        driver,
        [
            "button[data-name='horizontal-line']",
            "button.se-horizontal-line-toolbar-button",
            "li.se-toolbar-item-horizontal-line button",
        ],
    )
    if hr_btn is None:
        return False
    hr_btn.click()
    time.sleep(0.6)
    return True


FONT_FAMILY_CODE_MAP = {
    "다시 시작해": ["nanumdasisijaghae", "dasisijaghae"],
    "나눔손글씨 다시 시작해": ["nanumdasisijaghae", "dasisijaghae"],
    "나눔고딕": ["nanumgothic"],
    "나눔명조": ["nanummyeongjo"],
    "나눔바른고딕": ["nanumbarungothic"],
    "나눔스퀘어": ["nanumsquare"],
    "마루부리": ["nanummaruburi", "maruburi"],
}


def _normalize_font_size(size_value: str) -> str:
    raw = (size_value or "").strip().lower()
    if raw.startswith("fs"):
        return raw
    if raw.isdigit():
        return f"fs{raw}"
    return raw or DEFAULT_FONT_SIZE


def _set_font_family(driver, font_name: str) -> bool:
    """스마트에디터 ONE 글꼴(서체)을 변경합니다 (예: '다시 시작해')."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys

    target_name = (font_name or "").strip()
    if not target_name:
        return False

    codes = FONT_FAMILY_CODE_MAP.get(target_name, [target_name])
    option_selectors: List[str] = []
    for code in codes:
        option_selectors.extend(
            [
                f"button.se-toolbar-option-font-family-{code}-button",
                f"button[data-value='{code}']",
                f"button[data-name='font-family'][data-value='{code}']",
            ]
        )

    def _find_font_option():
        opt = _find_visible(driver, option_selectors)
        if opt is not None:
            return opt
        normalized_target = re.sub(r"\s+", "", target_name)
        for btn in driver.find_elements(
            By.CSS_SELECTOR,
            ".se-toolbar-option-font-family button, button[class*='se-toolbar-option-font-family-'], .se-popup-content button",
        ):
            try:
                txt = (btn.text or "").strip()
                if not txt:
                    continue
                first_line = txt.splitlines()[0].strip()
                norm_txt = re.sub(r"\s+", "", first_line)
                if (
                    first_line == target_name
                    or norm_txt == normalized_target
                    or normalized_target in norm_txt
                ):
                    return btn
            except Exception:
                continue
        return None

    opt = _find_font_option()
    if opt is None:
        trigger = _find_visible(
            driver,
            [
                "button[data-name='font-family']",
                "li.se-toolbar-item-font-family button",
                "button.se-font-family-toolbar-button",
                "button[class*='font-family-toolbar-button']",
            ],
        )
        if trigger is None:
            return False
        try:
            trigger.click()
        except Exception:
            driver.execute_script("arguments[0].click();", trigger)
        time.sleep(0.4)
        opt = _find_font_option()

    if opt is None:
        try:
            ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        except Exception:
            pass
        return False

    try:
        driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", opt)
        time.sleep(0.15)
        opt.click()
    except Exception:
        driver.execute_script("arguments[0].click();", opt)
    time.sleep(0.3)
    return True


def _set_font_size(driver, size_value: str) -> bool:
    """스마트에디터 ONE 글자 크기를 변경합니다 (예: 'fs24', 'fs16', '16')."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys

    normalized = _normalize_font_size(size_value)
    numeric_label = normalized.replace("fs", "")

    def _find_size_option():
        opt = _find_visible(
            driver,
            [
                f"button.se-toolbar-option-font-size-code-{normalized}-button",
                f"button[data-value='{normalized}']",
            ],
        )
        if opt is not None:
            return opt
        for btn in driver.find_elements(
            By.CSS_SELECTOR,
            ".se-toolbar-option-font-size-code button, button[class*='se-toolbar-option-font-size-code-']",
        ):
            try:
                txt = (btn.text or "").strip()
                if txt == numeric_label or txt.splitlines()[0].strip() == numeric_label:
                    return btn
            except Exception:
                continue
        return None

    opt = _find_size_option()
    if opt is None:
        trigger = _find_visible(
            driver,
            [
                "button[data-name='font-size']",
                "li.se-toolbar-item-font-size-code button",
                "button.se-font-size-code-toolbar-button",
            ],
        )
        if trigger is None:
            return False
        try:
            trigger.click()
        except Exception:
            driver.execute_script("arguments[0].click();", trigger)
        time.sleep(0.35)
        opt = _find_size_option()

    if opt is None:
        try:
            ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        except Exception:
            pass
        return False

    try:
        driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", opt)
        time.sleep(0.1)
        opt.click()
    except Exception:
        driver.execute_script("arguments[0].click();", opt)
    time.sleep(0.25)
    return True


def _find_visible_by_text(driver, exact_texts: List[str]):
    """보이는 <button> 중 첫 줄 텍스트가 exact_texts와 일치하는 버튼을 찾습니다."""
    from selenium.webdriver.common.by import By

    for btn in driver.find_elements(By.TAG_NAME, "button"):
        try:
            if not btn.is_displayed():
                continue
            raw_txt = (btn.text or "").strip()
            first_line = raw_txt.splitlines()[0].strip() if raw_txt else ""
            if first_line in exact_texts or raw_txt in exact_texts:
                return btn
        except Exception:
            continue
    return None


def _apply_bold_to_current_line(driver) -> bool:
    """현재 커서가 위치한 줄(소제목 등) 전체를 선택하고 굵게(Bold)를 적용한 뒤 선택을 해제합니다."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.keys import Keys

    # macOS: 현재 줄 끝 -> 줄 시작으로 전체 선택 (Cmd+Shift+Left)
    ActionChains(driver).key_down(Keys.COMMAND).key_down(Keys.SHIFT).send_keys(Keys.ARROW_LEFT).key_up(
        Keys.SHIFT
    ).key_up(Keys.COMMAND).perform()
    time.sleep(0.25)

    bold_btn = _find_visible(
        driver,
        [
            "button[data-name='bold']",
            "button.se-bold-toolbar-button",
            "li.se-toolbar-item-bold button",
        ],
    )
    applied = False
    if bold_btn is not None:
        cls = bold_btn.get_attribute("class") or ""
        if "se-is-selected" not in cls:
            try:
                bold_btn.click()
            except Exception:
                driver.execute_script("arguments[0].click();", bold_btn)
            time.sleep(0.25)
        applied = True
    else:
        ActionChains(driver).key_down(Keys.COMMAND).send_keys("b").key_up(Keys.COMMAND).perform()
        time.sleep(0.25)
        applied = True

    # 선택 해제 후 줄 끝으로 이동
    ActionChains(driver).send_keys(Keys.ARROW_RIGHT).perform()
    time.sleep(0.15)
    return applied


def _ensure_bold_off(driver) -> None:
    """다음 본문 줄에 볼드 상태가 상속되지 않도록 굵게(Bold) 버튼이 켜져 있으면 끕니다."""
    bold_btn = _find_visible(
        driver,
        [
            "button[data-name='bold']",
            "button.se-bold-toolbar-button",
            "li.se-toolbar-item-bold button",
        ],
    )
    if bold_btn is not None:
        cls = bold_btn.get_attribute("class") or ""
        if "se-is-selected" in cls:
            try:
                bold_btn.click()
            except Exception:
                driver.execute_script("arguments[0].click();", bold_btn)
            time.sleep(0.2)


def _insert_bold_line(driver, text: str) -> None:
    """일반 본문 내 특정 라벨 줄(예: [책 읽고 아이와 나눈 질문 & 3분 독후활동])을 볼드 처리해 삽입합니다."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.keys import Keys

    _paste_and_enter(driver, text, press_enter=False, wait_after=0.3)
    _apply_bold_to_current_line(driver)
    ActionChains(driver).send_keys(Keys.ENTER).perform()
    time.sleep(0.25)
    _ensure_bold_off(driver)


def _insert_section_title(driver, text: str, body_font_size: str = DEFAULT_FONT_SIZE) -> None:
    """스마트에디터 ONE '소제목(se-sectionTitle)' + 볼드 스타일로 도서 제목을 삽입합니다.

    주의: 스마트에디터 ONE에서는 빈 줄에서 소제목 서식을 먼저 고른 뒤 Cmd+V 붙여넣기를 하면
    일반 본문(se-text)으로 되돌아가는 경우가 있으므로, 반드시 텍스트를 먼저 붙여넣은 뒤
    해당 줄에 커서를 둔 상태에서 '본문 -> 소제목' 서식을 적용하고 볼드 처리 후 Enter로 이동합니다.
    """
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.keys import Keys

    # 1) 먼저 현재 줄에 텍스트만 붙여넣기 (Enter는 누르지 않음)
    _paste_and_enter(driver, text, press_enter=False, wait_after=0.35)

    # 2) 현재 문단에 '문단 서식 -> 소제목(sectionTitle)' 적용
    applied_section_title = False
    fmt_trigger = _find_visible(
        driver,
        [
            "button[data-name='text-format']",
            "button.se-text-format-toolbar-button",
            "li.se-toolbar-item-text-format button",
            "button[class*='text-format']",
        ],
    )
    if fmt_trigger is None:
        fmt_trigger = _find_visible_by_text(driver, ["본문", "소제목", "인용구", "서식"])

    if fmt_trigger is not None:
        try:
            fmt_trigger.click()
        except Exception:
            driver.execute_script("arguments[0].click();", fmt_trigger)
        time.sleep(0.4)

        sec_opt = _find_visible(
            driver,
            [
                "button.se-toolbar-option-text-format-sectionTitle-button",
                "button[data-value='sectionTitle']",
                "button[data-name='sectionTitle']",
            ],
        )
        if sec_opt is None:
            sec_opt = _find_visible_by_text(driver, ["소제목"])

        if sec_opt is not None:
            try:
                sec_opt.click()
            except Exception:
                driver.execute_script("arguments[0].click();", sec_opt)
            time.sleep(0.45)
            applied_section_title = True
        else:
            # 드롭다운 닫기
            ActionChains(driver).send_keys(Keys.ESCAPE).perform()
            time.sleep(0.2)

    if applied_section_title:
        # 3) 소제목 텍스트에 볼드(굵게) 적용
        _apply_bold_to_current_line(driver)
        # Enter를 누르면 se-sectionTitle 다음 줄에 일반 본문(se-text) 컴포넌트가 자동 생성됨
        ActionChains(driver).send_keys(Keys.ENTER).perform()
        time.sleep(0.35)
        return

    # 2순위 폴백: 소제목 버튼을 찾지 못한 경우 현재 줄 전체 선택 후 24pt + 볼드 적용 -> Enter -> 15pt 복구
    print("ℹ️  '소제목' 서식 버튼을 찾지 못해 24pt 볼드 폴백을 적용합니다.")
    ActionChains(driver).key_down(Keys.COMMAND).key_down(Keys.SHIFT).send_keys(Keys.ARROW_LEFT).key_up(
        Keys.SHIFT
    ).key_up(Keys.COMMAND).perform()
    time.sleep(0.15)
    _set_font_size(driver, "fs24")
    _apply_bold_to_current_line(driver)
    ActionChains(driver).send_keys(Keys.ENTER).perform()
    time.sleep(0.3)
    _set_font_size(driver, body_font_size)


def _click_save_draft(driver) -> bool:
    """[저장(임시저장)] 버튼만 클릭합니다. 절대 [발행] 버튼은 누르지 않습니다."""
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys

    # 열려 있을 수 있는 드롭다운/선택 해제
    try:
        ActionChains(driver).send_keys(Keys.ESCAPE).perform()
        time.sleep(0.3)
    except Exception:
        pass

    save_btn = None
    css_candidates = [
        "button.save_btn__bzc5B",
        "button[class*='save_btn']",
        "button[data-click-area='tpb.save']",
    ]
    for sel in css_candidates:
        for el in driver.find_elements(By.CSS_SELECTOR, sel):
            if el.is_displayed():
                save_btn = el
                break
        if save_btn:
            break

    if save_btn is None:
        # 텍스트 기반 폴백 ('저장'으로 시작하고 '발행'은 아닌 버튼)
        for btn in driver.find_elements(By.TAG_NAME, "button"):
            txt = (btn.text or "").strip().splitlines()[0].strip() if btn.text else ""
            if txt == "저장" and btn.is_displayed():
                save_btn = btn
                break

    if save_btn is None:
        # 버튼 탐색 실패 시 Cmd+S 단축키로 임시저장 시도
        try:
            ActionChains(driver).key_down(Keys.COMMAND).send_keys("s").key_up(Keys.COMMAND).perform()
            time.sleep(3.0)
            return True
        except Exception:
            return False

    try:
        driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", save_btn)
        time.sleep(0.2)
        save_btn.click()
    except Exception:
        driver.execute_script("arguments[0].click();", save_btn)

    time.sleep(3.5)
    return True


def upload_draft(
    post: ParsedBlogPost,
    blog_id: str,
    append_tags: bool = False,
    keep_open: bool = True,
    align: str = "center",
    font_family: str = DEFAULT_FONT_FAMILY,
    font_size: str = DEFAULT_FONT_SIZE,
    notify: bool = False,
) -> None:
    from selenium.webdriver.common.action_chains import ActionChains
    from selenium.webdriver.common.by import By
    from selenium.webdriver.common.keys import Keys
    from selenium.webdriver.support import expected_conditions as EC
    from selenium.webdriver.support.ui import WebDriverWait

    driver = create_chrome_driver()
    try:
        write_url = f"https://blog.naver.com/{blog_id}/postwrite"
        print(f"\n🌐 네이버 블로그 글쓰기 페이지로 이동합니다: {write_url}")
        driver.get(write_url)
        time.sleep(3)

        # 로그인 필요 시 안내
        if "nidlogin" in driver.current_url or "nid.naver.com" in driver.current_url:
            if not keep_open:
                msg = (
                    "⚠️ [책자리 네이버 블로그 자동 임시저장 실패]\n\n"
                    "네이버 로그인 세션이 만료되었습니다.\n"
                    "Mac 터미널에서 아래 명령으로 1회 재로그인해 주세요:\n"
                    "backend/venv/bin/python backend/upload_naver_draft.py --login"
                )
                print(msg)
                if notify:
                    send_telegram_message(msg)
                sys.exit(2)
            print("\n🔐 네이버 로그인이 필요합니다. 열린 브라우저에서 직접 로그인해 주세요.")
            input("👉 로그인 후 글쓰기 화면이 열리면 [Enter]를 눌러 계속 진행하세요...")
            if "postwrite" not in driver.current_url:
                driver.get(write_url)
                time.sleep(3)

        # iframe#mainFrame이 존재하는 경우 전환
        frames = driver.find_elements(By.ID, "mainFrame")
        if frames:
            driver.switch_to.frame(frames[0])
            time.sleep(1)

        # 에디터 로딩 대기
        WebDriverWait(driver, 20).until(
            EC.presence_of_element_located((By.CSS_SELECTOR, ".se-section-documentTitle, .se-documentTitle"))
        )

        _dismiss_editor_popups(driver)

        # 1) 제목 입력
        print(f"📝 제목 입력: {post.title}")
        title_el = driver.find_element(
            By.CSS_SELECTOR,
            ".se-section-documentTitle .se-text-paragraph, .se-documentTitle .se-text-paragraph",
        )
        title_el.click()
        time.sleep(0.3)
        _paste_and_enter(driver, post.title, press_enter=False, wait_after=0.5)
        if align == "center":
            try:
                _apply_center_align(driver)
            except Exception as e:
                print(f"⚠️ 제목 가운데 정렬 중 무시된 경고: {e}")

        # 2) 본문 영역 클릭
        body_el = driver.find_element(
            By.CSS_SELECTOR,
            ".se-section-text .se-text-paragraph",
        )
        body_el.click()
        time.sleep(0.4)
        if align == "center":
            try:
                _apply_center_align(driver)
            except Exception as e:
                print(f"⚠️ 본문 초기 가운데 정렬 중 무시된 경고: {e}")
        if font_family:
            try:
                _set_font_family(driver, font_family)
            except Exception as e:
                print(f"⚠️ 본문 초기 글꼴 설정 중 무시된 경고: {e}")
        if font_size:
            try:
                _set_font_size(driver, font_size)
            except Exception as e:
                print(f"⚠️ 본문 초기 글자 크기 설정 중 무시된 경고: {e}")

        # 3) 본문 블록 순차 입력 (텍스트 / 소제목 / 구분선 / 여백 / 이미지 / URL)
        img_idx = 0
        for block_type, value in post.blocks:
            if block_type == "hr":
                print("➖ 구분선 삽입")
                _insert_horizontal_line(driver)
            elif block_type == "spacer":
                count = int(value) if value.isdigit() else 1
                for _ in range(count):
                    ActionChains(driver).send_keys(Keys.ENTER).perform()
                    time.sleep(0.15)
            elif block_type == "section_title":
                print(f"📌 소제목 입력: {value}")
                _insert_section_title(driver, value, body_font_size=font_size)
            elif block_type == "bold_line":
                print(f"🅱️  볼드 라벨 입력: {value}")
                _insert_bold_line(driver, value)
            elif block_type == "text":
                _paste_and_enter(driver, value, press_enter=True, wait_after=0.5)
            elif block_type == "url":
                print(f"🔗 링크 삽입 (OG 카드 변환 대기): {value}")
                _paste_and_enter(driver, value, press_enter=True, wait_after=0.5)
                time.sleep(2.0)
            elif block_type == "image":
                img_idx += 1
                img_path = Path(value)
                print(f"🖼️  이미지 {img_idx} 업로드 중: {img_path.name}")
                _upload_image_in_editor(driver, img_path)

        # 선택 옵션: 본문 하단에 태그 메모 추가
        if append_tags and post.tags:
            tag_memo = "\n\n[발행 시 태그 복사 후 삭제]\n" + " ".join(f"#{t}" for t in post.tags)
            _paste_and_enter(driver, tag_memo, press_enter=False, wait_after=0.4)

        # 3-1) 본문 전체(텍스트/이미지/링크) 가운데 정렬 및 글꼴/글자 크기 일괄 적용
        print(f"🎨 본문 서식 일괄 적용 중... (정렬: {align}, 글꼴: {font_family}, 크기: {font_size})")
        try:
            body_paragraphs = driver.find_elements(By.CSS_SELECTOR, ".se-section-text .se-text-paragraph")
            if body_paragraphs:
                target_p = body_paragraphs[-1]
                driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", target_p)
                time.sleep(0.3)
                try:
                    target_p.click()
                except Exception:
                    driver.execute_script("arguments[0].click();", target_p)
                time.sleep(0.3)
            ActionChains(driver).key_down(Keys.COMMAND).send_keys("a").key_up(Keys.COMMAND).perform()
            time.sleep(0.4)
            if align == "center":
                if not _apply_center_align(driver):
                    print("⚠️ 가운데 정렬 버튼을 찾지 못했습니다. 에디터에서 확인해 주세요.")
                time.sleep(0.25)
            if font_family:
                if not _set_font_family(driver, font_family):
                    print(f"⚠️ 글꼴 '{font_family}' 버튼을 찾지 못했습니다. 에디터에서 확인해 주세요.")
                time.sleep(0.25)
            if font_size:
                if not _set_font_size(driver, font_size):
                    print(f"⚠️ 글자 크기 '{font_size}' 버튼을 찾지 못했습니다. 에디터에서 확인해 주세요.")
                time.sleep(0.25)
        except Exception as e:
            print(f"⚠️ 전체 서식 적용 중 예외가 발생했지만 계속 진행합니다: {e}")

        # 3-2) Cmd+A 글자 크기 일괄 적용으로 소제목 크기가 축소된 경우 24pt로 복원
        if font_size:
            try:
                sec_title_paragraphs = driver.find_elements(
                    By.CSS_SELECTOR, ".se-component.se-sectionTitle .se-text-paragraph"
                )
                for sec_p in sec_title_paragraphs:
                    driver.execute_script("arguments[0].scrollIntoView({block: 'center'});", sec_p)
                    time.sleep(0.15)
                    try:
                        sec_p.click()
                    except Exception:
                        driver.execute_script("arguments[0].click();", sec_p)
                    time.sleep(0.15)
                    ActionChains(driver).send_keys(Keys.END).perform()
                    ActionChains(driver).key_down(Keys.COMMAND).key_down(Keys.SHIFT).send_keys(
                        Keys.ARROW_LEFT
                    ).key_up(Keys.SHIFT).key_up(Keys.COMMAND).perform()
                    time.sleep(0.15)
                    _set_font_size(driver, "fs24")
            except Exception as e:
                print(f"⚠️ 소제목 글자 크기 복원 중 무시된 경고: {e}")

        # 4) 임시저장 클릭 전 소제목(볼드 포함) 및 단락 여백 검증 로그
        sec_title_els = driver.find_elements(By.CSS_SELECTOR, ".se-component.se-sectionTitle")
        expected_sec_cnt = sum(1 for t, _ in post.blocks if t == "section_title")
        bold_sec_cnt = driver.execute_script(
            """
            const els = document.querySelectorAll('.se-component.se-sectionTitle');
            let boldCount = 0;
            els.forEach(el => {
                const hasBoldTag = el.querySelector('b, strong') !== null;
                const spans = el.querySelectorAll('span');
                let hasBoldStyle = false;
                spans.forEach(sp => {
                    const fw = window.getComputedStyle(sp).fontWeight;
                    if (fw === 'bold' || parseInt(fw, 10) >= 600) hasBoldStyle = true;
                });
                if (hasBoldTag || hasBoldStyle) boldCount += 1;
            });
            return boldCount;
            """
        )
        bold_label_cnt = driver.execute_script(
            """
            const ps = document.querySelectorAll('.se-component.se-text .se-text-paragraph');
            let count = 0;
            ps.forEach(p => {
                if ((p.textContent || '').includes('[책 읽고 아이와 나눈 질문')) {
                    const hasBoldTag = p.querySelector('b, strong') !== null;
                    let hasBoldStyle = false;
                    p.querySelectorAll('span').forEach(sp => {
                        const fw = window.getComputedStyle(sp).fontWeight;
                        if (fw === 'bold' || parseInt(fw, 10) >= 600) hasBoldStyle = true;
                    });
                    if (hasBoldTag || hasBoldStyle) count += 1;
                }
            });
            return count;
            """
        )
        expected_bold_cnt = sum(1 for t, _ in post.blocks if t == "bold_line")
        body_style_stats = driver.execute_script(
            """
            const spans = Array.from(document.querySelectorAll('.se-component.se-text .se-text-paragraph span'))
                .filter(sp => (sp.textContent || '').trim().length > 0);
            const sample = spans.slice(0, 5).map(sp => {
                const cs = window.getComputedStyle(sp);
                return { cls: sp.className, ff: cs.fontFamily, fs: cs.fontSize };
            });
            const secSpans = Array.from(document.querySelectorAll('.se-component.se-sectionTitle .se-text-paragraph span'))
                .filter(sp => (sp.textContent || '').trim().length > 0);
            const secSample = secSpans.slice(0, 2).map(sp => {
                const cs = window.getComputedStyle(sp);
                return { cls: sp.className, ff: cs.fontFamily, fs: cs.fontSize };
            });
            return { total: spans.length, sample, secSample };
            """
        )
        print(f"🔎 소제목(se-sectionTitle) 적용 확인: {len(sec_title_els)}/{expected_sec_cnt}개 (볼드 적용: {bold_sec_cnt}/{len(sec_title_els)}개)")
        print(f"🔎 독후활동 라벨 볼드 적용 확인: {bold_label_cnt}/{expected_bold_cnt}개")
        if body_style_stats and body_style_stats.get("sample"):
            s0 = body_style_stats["sample"][0]
            print(f"🔎 본문 스타일 확인 (총 {body_style_stats['total']}개 span): class='{s0['cls']}', fontFamily='{s0['ff']}', fontSize='{s0['fs']}'")
        if body_style_stats and body_style_stats.get("secSample"):
            ss0 = body_style_stats["secSample"][0]
            print(f"🔎 소제목 스타일 확인: class='{ss0['cls']}', fontFamily='{ss0['ff']}', fontSize='{ss0['fs']}'")

        print("💾 [저장(임시저장)] 버튼 클릭 중...")
        saved = _click_save_draft(driver)

        # 5) 태그 클립보드 복사 & 텔레그램 알림
        hash_tags_str = " ".join(f"#{t}" for t in post.tags)
        if hash_tags_str:
            copy_to_clipboard(hash_tags_str)

        if saved:
            print("\n✅ 네이버 블로그 임시저장 요청을 완료했습니다!")
            print(f"   - 블로그: https://blog.naver.com/{blog_id}/postwrite")
            if hash_tags_str:
                print(f"   - 📋 태그 {len(post.tags)}개가 클립보드에 자동 복사되었습니다:")
                print(f"     {hash_tags_str}")
            print("   - 열린 브라우저에서 임시저장 상태와 레이아웃을 확인하신 뒤 [발행] 또는 [저장]을 눌러주세요.\n")
            if notify:
                tg_msg = (
                    f"✅ [책자리 네이버 블로그 임시저장 완료]\n\n"
                    f"📌 제목: {post.title}\n"
                    f"🔗 임시저장함 열기: https://blog.naver.com/{blog_id}/postwrite\n"
                    f"(우측 상단 '저장' 숫자 클릭 → 확인 후 발행)\n\n"
                    f"🏷️ 복사용 태그 ({len(post.tags)}개):\n"
                    f"{hash_tags_str}"
                )
                send_telegram_message(tg_msg)
        else:
            print("\n⚠️ [저장] 버튼을 자동으로 찾지 못했습니다. 열린 브라우저에서 직접 [저장]을 눌러주세요.")
            if notify:
                send_telegram_message(
                    f"⚠️ [책자리 네이버 블로그 임시저장 확인 필요]\n\n"
                    f"제목: {post.title}\n"
                    f"[저장] 버튼을 자동으로 찾지 못했습니다. Mac에서 확인해 주세요."
                )
            if keep_open:
                input("👉 브라우저를 닫으려면 [Enter]를 누르세요...")
            else:
                sys.exit(1)

        if keep_open:
            input("👉 확인이 끝나고 브라우저를 닫으려면 [Enter]를 누르세요...")
        else:
            time.sleep(2)
    except SystemExit:
        raise
    except Exception as e:
        print(f"\n❌ 실행 중 오류가 발생했습니다: {e}")
        if notify:
            send_telegram_message(
                f"❌ [책자리 네이버 블로그 임시저장 오류]\n\n"
                f"파일: {post.source_file.name}\n오류: {str(e)[:200]}"
            )
        if keep_open:
            print("   작성 중인 내용이 날아가지 않도록 브라우저를 열어둡니다.")
            input("👉 브라우저에서 확인 후 닫으려면 [Enter]를 누르세요...")
        else:
            sys.exit(1)
    finally:
        driver.quit()


def main() -> None:
    parser = argparse.ArgumentParser(
        description="생성된 네이버 블로그 원고를 스마트에디터 ONE에 자동 입력하고 임시저장합니다."
    )
    parser.add_argument("--login", action="store_true", help="최초 1회 수동 로그인 및 세션 저장")
    parser.add_argument("--blog-id", default=DEFAULT_BLOG_ID, help=f"네이버 블로그 ID (기본: {DEFAULT_BLOG_ID})")
    parser.add_argument("--file", help="업로드할 원고 마크다운 파일 경로")
    parser.add_argument("--tag", help="큐레이션 태그명 (예: 겨울 -> naver_blog_post_겨울.md)")
    parser.add_argument("--append-tags", action="store_true", help="본문 맨 아래에 태그 메모도 함께 삽입")
    parser.add_argument("--align", choices=["center", "left"], default="center", help="정렬 방식 (기본: center)")
    parser.add_argument("--font-family", default=DEFAULT_FONT_FAMILY, help=f"본문 글꼴 (기본: {DEFAULT_FONT_FAMILY})")
    parser.add_argument("--font-size", default=DEFAULT_FONT_SIZE, help=f"본문 글자 크기 (기본: {DEFAULT_FONT_SIZE})")
    parser.add_argument("--keep-open", action="store_true", default=True, help="임시저장 후 브라우저 유지 (기본값)")
    parser.add_argument("--auto-close", action="store_true", help="임시저장 후 브라우저 자동 종료 (스케줄러용)")
    parser.add_argument("--notify", action="store_true", help="완료/오류 시 텔레그램 알림 발송")
    parser.add_argument("--dry-run", action="store_true", help="브라우저를 열지 않고 파싱 결과만 출력")
    args = parser.parse_args()

    if args.login:
        run_login_flow(args.blog_id)
        return

    md_file = resolve_markdown_file(args.file, args.tag)
    post = parse_blog_markdown(md_file)

    text_cnt = sum(1 for t, _ in post.blocks if t == "text")
    img_blocks = [v for t, v in post.blocks if t == "image"]
    url_blocks = [v for t, v in post.blocks if t == "url"]

    print(f"\n📄 원고 로드 완료: {post.source_file}")
    print(f"   - 제목: {post.title}")
    print(f"   - 텍스트 블록: {text_cnt}개 / 이미지: {len(img_blocks)}장 / URL: {len(url_blocks)}개 / 태그: {len(post.tags)}개")

    if args.dry_run:
        sec_cnt = sum(1 for t, _ in post.blocks if t == "section_title")
        hr_cnt = sum(1 for t, _ in post.blocks if t == "hr")
        print(f"   - 소제목: {sec_cnt}개 / 구분선: {hr_cnt}개")
        for idx, (btype, val) in enumerate(post.blocks, 1):
            if btype == "hr":
                print(f"   [{idx:02d}] ─── 구분선 (HR) ───")
            elif btype == "spacer":
                print(f"   [{idx:02d}] (여백 {val}줄)")
            elif btype == "section_title":
                print(f"   [{idx:02d}] [소제목] {val}")
            elif btype == "bold_line":
                print(f"   [{idx:02d}] [볼드줄] {val}")
            elif btype == "image":
                exists = "✅" if Path(val).exists() else "❌ 없음"
                print(f"   [{idx:02d}] [이미지] {exists} {Path(val).name}")
            elif btype == "url":
                print(f"   [{idx:02d}] [OG링크] {val}")
            elif btype == "text":
                first_line = val.splitlines()[0] if val.splitlines() else ""
                print(f"   [{idx:02d}] [본문 {len(val.splitlines())}줄] {first_line[:45]}...")
        print(f"   - 태그: {' '.join(post.tags)}")
        return

    upload_draft(
        post=post,
        blog_id=args.blog_id,
        append_tags=args.append_tags,
        keep_open=not args.auto_close,
        align=args.align,
        font_family=args.font_family,
        font_size=args.font_size,
        notify=args.notify,
    )


if __name__ == "__main__":
    main()
