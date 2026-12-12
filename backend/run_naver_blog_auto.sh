#!/bin/zsh
# 매주 월·수·금 Mac이 켜져 있을 때(아침 포함) 오늘치 네이버 블로그 임시저장을 1회 자동 실행합니다.
# 수동 강제 테스트: ./backend/run_naver_blog_auto.sh --force

set -uo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
export TZ="Asia/Seoul"
export LANG="ko_KR.UTF-8"

PROJECT_DIR="/Users/1004823/Desktop/kids_library"
PYTHON="$PROJECT_DIR/backend/venv/bin/python"
STATE_FILE="$HOME/.checkjari_naver_blog_last_run.txt"
LOCK_DIR="/tmp/checkjari_naver_blog.lock"
LOG_FILE="$HOME/Library/Logs/checkjari_naver_blog.log"

mkdir -p "$(dirname "$LOG_FILE")"

FORCE=0
if [[ "${1:-}" == "--force" ]]; then
  FORCE=1
fi

TODAY="$(date +%Y-%m-%d)"
WEEKDAY="$(date +%u)"   # 1=월, 2=화, 3=수, 4=목, 5=금, 6=토, 7=일
HOUR="$(date +%H)"

if [[ "$FORCE" -eq 0 ]]; then
  # 1) 월(1), 수(3), 금(5)만 실행
  if [[ "$WEEKDAY" != "1" && "$WEEKDAY" != "3" && "$WEEKDAY" != "5" ]]; then
    exit 0
  fi

  # 2) 오늘 이미 완료했으면 종료
  if [[ -f "$STATE_FILE" ]] && [[ "$(cat "$STATE_FILE" 2>/dev/null)" == "$TODAY" ]]; then
    exit 0
  fi
fi

# 중복 실행 방지 락
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 이미 실행 중이어서 건너뜁니다." >> "$LOG_FILE"
  exit 0
fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT

{
  echo "============================================================"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 🚀 네이버 블로그 자동 임시저장 시작 (TODAY=$TODAY, WEEKDAY=$WEEKDAY)"

  cd "$PROJECT_DIR" || exit 1

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 1/2 원고 및 카드뉴스 생성 중..."
  if ! "$PYTHON" "$PROJECT_DIR/backend/generate_blog_post.py"; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] ❌ 원고 생성 실패"
    exit 1
  fi

  echo "[$(date '+%Y-%m-%d %H:%M:%S')] 2/2 네이버 블로그 임시저장 + 텔레그램 알림 발송 중..."
  if ! "$PYTHON" "$PROJECT_DIR/backend/upload_naver_draft.py" --auto-close --notify; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] ❌ 임시저장 실패"
    exit 1
  fi

  echo "$TODAY" > "$STATE_FILE"
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] ✅ 오늘($TODAY) 자동 임시저장 완료!"
} >> "$LOG_FILE" 2>&1

