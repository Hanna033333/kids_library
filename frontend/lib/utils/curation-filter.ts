/**
 * 큐레이션 필터 유틸리티 (SSOT - Single Source of Truth)
 *
 * URL 파라미터 → DB 태그 매핑, 특수 태그 판별, 기본 정렬 결정 로직을
 * 목록 조회 경로에서 URL 파라미터와 DB 필터 규칙을 일관되게 적용합니다.
 */

/** URL 파라미터 값 → DB curation_tag 값 매핑 */
export const CURATION_TAG_MAPPING: Record<string, string> = {
  '겨울방학': '겨울방학2026',       // Backward compatibility
  'winter-vacation': '겨울방학2026',
  '겨울방학2026': '겨울방학2026',
  'summer-vacation': '여름방학2026',
  '여름방학': '여름방학2026',
  '여름방학2026': '여름방학2026',
  '어린이도서연구회': '어린이도서연구회', // Backward compatibility
  'research-council': '어린이도서연구회',
  '교과서수록': '교과서수록',
  'textbook': '교과서수록',
}

/** ilike '%tag%' 매칭을 사용하는 특수 큐레이션 태그 목록 */
export const SPECIAL_CURATION_TAGS = ['겨울방학2026', '여름방학2026', '어린이도서연구회', 'caldecott', '교과서수록'] as const

/** 특별 큐레이션으로 분류되는 URL 파라미터 값 목록 (정렬 기본값 결정 시 사용) */
export const SPECIAL_CURATION_PARAMS = [
  'caldecott', 'winter-vacation', '겨울방학', '겨울방학2026', 'summer-vacation', '여름방학', '여름방학2026', 'research-council', '어린이도서연구회', 'textbook', '교과서수록'
] as const

/**
 * URL 파라미터 값을 DB curation_tag 값으로 변환합니다.
 */
export function resolveDbCurationTag(urlParam: string): string {
  return CURATION_TAG_MAPPING[urlParam] || urlParam
}

/**
 * 해당 DB 태그가 특수(Special) 큐레이션인지 판별합니다.
 * Special 태그는 ilike '%tag%' 매칭을 사용합니다.
 */
export function isSpecialTag(dbTag: string): boolean {
  return (SPECIAL_CURATION_TAGS as readonly string[]).includes(dbTag)
}

/**
 * 큐레이션 + 연령 필터 상태에 따른 기본 정렬 필드를 결정합니다.
 * 특별 큐레이션 또는 연령대 필터가 적용된 경우 제목(ㄱㄴㄷ 순)으로 기본 정렬합니다.
 */
export function resolveDefaultSortField(
  currentSort: string | undefined,
  curation: string | undefined,
  age: string | undefined,
): string {
  const sortField = currentSort || 'title'

  const isSpecialCuration = !!curation &&
    (SPECIAL_CURATION_PARAMS as readonly string[]).includes(curation)

  if ((sortField === 'callno' || sortField === 'pangyo_callno' || !currentSort) && (isSpecialCuration || age)) {
    return 'title'
  }

  return sortField
}

/**
 * 일반(비특수) 큐레이션 태그에 대한 첫 번째 태그 정밀 매칭 OR 필터 문자열을 생성합니다.
 */
export function buildCurationOrFilter(dbTag: string): string {
  return `curation_tag.eq."${dbTag}",curation_tag.like."${dbTag},%",curation_tag.eq."#${dbTag}",curation_tag.like."#${dbTag},%"`
}

/**
 * 여름방학 추천도서 큐레이션 활성화 여부 확인 (8/20까지만 활성화)
 * KST 기준 2026년 8월 20일 23:59:59 (YYYY-MM-DD <= '2026-08-20') 까지만 true 반환
 */
export function isSummerCurationActive(targetDate: Date = new Date()): boolean {
  const utc = targetDate.getTime() + (targetDate.getTimezoneOffset() * 60 * 1000)
  const kst = new Date(utc + (9 * 60 * 60 * 1000))
  const yyyy = kst.getFullYear()
  const mm = String(kst.getMonth() + 1).padStart(2, '0')
  const dd = String(kst.getDate()).padStart(2, '0')
  const dateStr = `${yyyy}-${mm}-${dd}`

  return dateStr <= '2026-08-20'
}

/**
 * 2026 겨울방학 추천도서 홈 최상단 고정 노출 여부 확인 (2026-12-15 ~ 2027-02-28)
 * KST 기준 2026년 12월 15일부터 2027년 2월 말일(2/28)까지만 true 반환
 */
export function isWinterVacationCurationActive(targetDate: Date = new Date()): boolean {
  const utc = targetDate.getTime() + (targetDate.getTimezoneOffset() * 60 * 1000)
  const kst = new Date(utc + (9 * 60 * 60 * 1000))
  const yyyy = kst.getFullYear()
  const mm = String(kst.getMonth() + 1).padStart(2, '0')
  const dd = String(kst.getDate()).padStart(2, '0')
  const dateStr = `${yyyy}-${mm}-${dd}`

  return dateStr >= '2026-12-15' && dateStr <= '2027-02-28'
}

/**
 * 크리스마스 테마 큐레이션 홈 첫 번째 섹션 고정 노출 여부 확인 (12/25까지만 활성화)
 * KST 기준 2026년 12월 25일 23:59:59 (YYYY-MM-DD <= '2026-12-25') 까지만 true 반환
 */
export function isChristmasCurationActive(targetDate: Date = new Date()): boolean {
  const utc = targetDate.getTime() + (targetDate.getTimezoneOffset() * 60 * 1000)
  const kst = new Date(utc + (9 * 60 * 60 * 1000))
  const yyyy = kst.getFullYear()
  const mm = String(kst.getMonth() + 1).padStart(2, '0')
  const dd = String(kst.getDate()).padStart(2, '0')
  const dateStr = `${yyyy}-${mm}-${dd}`

  return dateStr <= '2026-12-25'
}

/**
 * 새해 테마 큐레이션 홈 첫 번째 섹션 고정 노출 여부 확인 (2026-12-26 ~ 2027-01-31)
 * 크리스마스(12/25) 종료 직후부터 2027년 1월 내내 공백 없이 활성화
 */
export function isNewYearCurationActive(targetDate: Date = new Date()): boolean {
  const utc = targetDate.getTime() + (targetDate.getTimezoneOffset() * 60 * 1000)
  const kst = new Date(utc + (9 * 60 * 60 * 1000))
  const yyyy = kst.getFullYear()
  const mm = String(kst.getMonth() + 1).padStart(2, '0')
  const dd = String(kst.getDate()).padStart(2, '0')
  const dateStr = `${yyyy}-${mm}-${dd}`

  return dateStr >= '2026-12-26' && dateStr <= '2027-01-31'
}

/**
 * 도서 카드/상세에서 UI에 노출하지 않는 특수 태그 목록 (SSOT)
 * BookItem, BookDetailClient 등 모든 UI 컴포넌트가 이 목록을 공유합니다.
 * 연도별 시의성(Seasonal) 기획 태그(여름방학 등)는 상세 페이지 추천/배너/태그에서 제외하고
 * 홈 화면 특별 섹션 및 전용 기획전 페이지에서만 독립적으로 소비되도록 차단합니다.
 */
export const HIDDEN_UI_TAGS = new Set<string>([
  '여름방학2026',
  '여름방학',
  'summer-vacation',
])

/**
 * UI 표시용 큐레이션 태그 한글 변환 매핑
 */
export const TAG_DISPLAY_NAMES: Record<string, string> = {
  'caldecott': '칼데콧',
  'research-council': '어린이도서연구회',
  'winter-vacation': '겨울방학',
  'summer-vacation': '여름방학',
  '여름방학2026': '여름방학',
  '겨울방학2026': '겨울방학',
  'textbook': '교과서수록',
  '교과서수록': '교과서수록',
  '초등1학년': '초등 1학년',
  '초등2학년': '초등 2학년',
  '초등3학년': '초등 3학년',
  '초등4학년': '초등 4학년',
  '초등5학년': '초등 5학년',
  '초등6학년': '초등 6학년',
}

/**
 * 큐레이션 태그 문자열을 안전하게 정제합니다 (오염된 쿼리스트링 ? & 제거, # 제거, 공백 제거)
 */
export function cleanCurationTag(tag: string | null | undefined): string {
  if (!tag) return ''
  return tag.replace(/^#/, '').split(/[?&]/)[0].trim()
}

/**
 * 큐레이션 태그를 UI 표시용 명칭(한글)으로 변환합니다.
 * @example formatCurationTag('caldecott') → '칼데콧'
 */
export function formatCurationTag(tag: string | null | undefined): string {
  if (!tag) return ''
  const clean = cleanCurationTag(tag)
  return TAG_DISPLAY_NAMES[clean] || clean
}

/**
 * 해당 태그가 초등 학년 태그(예: '초등1학년', '1학년', '#초등2학년')인지 판별합니다.
 */
export function isGradeTag(tag: string | null | undefined): boolean {
  if (!tag) return false
  const clean = cleanCurationTag(tag)
  return /^초등\s*[1-6]학년$/.test(clean) || /^[1-6]학년$/.test(clean)
}

/**
 * book.curation_tag 문자열을 파싱하여 UI에 표시할 태그 배열을 반환합니다. (SSOT)
 *
 * - `#` 접두사 제거 및 오염된 쿼리스트링(? &) 분리 정제
 * - HIDDEN_UI_TAGS에 속하는 특수 태그 제외
 * - limit 개수만큼만 반환 (기본 전체)
 *
 * @example
 * parseCurationTags('잠자리, caldecott, 가족사랑', 2) → ['잠자리', '가족사랑']
 */
export function parseCurationTags(raw: string | null | undefined, limit?: number): string[] {
  if (!raw) return []
  const tags = raw
    .split(/[,/]/)
    .map((t) => cleanCurationTag(t))
    .filter((t) => t && !HIDDEN_UI_TAGS.has(t))
  const uniqueTags = Array.from(new Set(tags))
  return limit !== undefined ? uniqueTags.slice(0, limit) : uniqueTags
}

/**
 * curation_tag 문자열에서 첫 번째 학년 태그를 추출합니다.
 */
export function extractGradeTag(raw: string | null | undefined): string | null {
  if (!raw) return null
  const tags = parseCurationTags(raw)
  const gradeTag = tags.find((t) => isGradeTag(t))
  return gradeTag ?? null
}

/**
 * curation_tag 문자열 내 학년 태그를 UI 뱃지용 라벨로 변환합니다.
 * 연속된 두 학년(예: 초등1학년+초등2학년)이 함께 있으면 '초등 1~2학년'으로 묶어 표시하고,
 * 단일 학년이면 '초등 N학년'으로 반환합니다.
 */
export function formatGradeBadge(raw: string | null | undefined): string | null {
  if (!raw) return null
  const gradeNums = parseCurationTags(raw)
    .filter((t) => isGradeTag(t))
    .map((t) => {
      const m = t.match(/([1-6])학년/)
      return m ? Number(m[1]) : null
    })
    .filter((n): n is number => n !== null)

  const unique = Array.from(new Set(gradeNums)).sort((a, b) => a - b)
  if (unique.length === 0) return null
  if (unique.length === 2 && unique[1] - unique[0] === 1) {
    return `초등 ${unique[0]}~${unique[1]}학년`
  }
  if (unique.length >= 2) {
    return `초등 ${unique[0]}~${unique[unique.length - 1]}학년`
  }
  return `초등 ${unique[0]}학년`
}

/**
 * book.curation_tag의 첫 번째 유효 태그를 반환합니다.
 * 큐레이션 목록 링크 등 단일 태그가 필요한 곳에서 사용합니다.
 *
 * @example
 * getFirstCurationTag('caldecott, 가족사랑') → '가족사랑'
 */
export function getFirstCurationTag(raw: string | null | undefined): string {
  return parseCurationTags(raw, 1)[0] ?? ''
}

/**
 * book.curation_tag에서 특수 태그(교과서수록, 방학, 칼데콧 등) 및 학년 태그를 제외한
 * 순수 AI 주제/내용 큐레이션 태그 중 첫 번째 태그를 반환합니다.
 *
 * @example
 * getTopicCurationTag('교과서수록, 초등1학년, 친구관계, 상상력') → '친구관계'
 * getTopicCurationTag('가족사랑, 감정표현') → '가족사랑'
 */
export function getTopicCurationTag(raw: string | null | undefined): string {
  if (!raw) return ''
  const tags = parseCurationTags(raw)
  const topicTag = tags.find((t) => !isSpecialTag(t) && !isGradeTag(t))
  return topicTag ?? ''
}

/**
 * 도서 상세의 1번 대표 큐레이션 태그를 결정합니다.
 * 교과서수록, 칼데콧, 방학 등 특수 큐레이션 태그가 포함되어 있다면 특수 태그를 우선 반환하고,
 * 일반 도서인 경우 첫 번째 태그를 반환합니다.
 *
 * @example
 * getPrimaryCurationTag('상상력, 교과서수록, 초등1학년') → '교과서수록'
 * getPrimaryCurationTag('가족사랑, 감정표현') → '가족사랑'
 */
export function getPrimaryCurationTag(raw: string | null | undefined): string {
  if (!raw) return ''
  const tags = parseCurationTags(raw)
  const specialTag = tags.find((t) => isSpecialTag(t))
  if (specialTag) return specialTag
  return tags[0] ?? ''
}

export interface WinterTab {
  id: string
  label: string
  gradeTags: string[]
}

export const WINTER_VACATION_TABS: WinterTab[] = [
  { id: 'all', label: '전체', gradeTags: [] },
  { id: 'toddler', label: '유아', gradeTags: [] },
  { id: 'grade-1-2', label: '초등 1~2학년', gradeTags: ['초등1학년', '초등2학년'] },
  { id: 'grade-3-4', label: '초등 3~4학년', gradeTags: ['초등3학년', '초등4학년'] },
  { id: 'grade-5-6', label: '초등 5~6학년', gradeTags: ['초등5학년', '초등6학년'] },
]

export function filterBooksForWinterTab<T extends { curation_tag?: string | null }>(
  books: T[],
  tab: WinterTab
): T[] {
  if (tab.id === 'all') {
    return books
  }
  return books.filter((book) => {
    const tags = parseCurationTags(book.curation_tag)
    if (tab.gradeTags.length === 0) {
      return !tags.some((t) => isGradeTag(t))
    }
    return tab.gradeTags.some((g) => tags.includes(g))
  })
}

/**
 * 가로 슬라이더의 스크롤 위치를 애니메이션 중단 없이 즉시 맨 앞(left: 0)으로 초기화합니다.
 * 모바일에서 탭 전환으로 내부 카드 DOM이 교체될 때 smooth 스크롤이 취소되는 현상을 방지합니다.
 */
export function resetHorizontalScroll(
  el: { scrollLeft: number; scrollTo?: (options: ScrollToOptions) => void } | null | undefined
): void {
  if (!el) return
  if (typeof el.scrollTo === 'function') {
    try {
      el.scrollTo({ left: 0, behavior: 'instant' as ScrollBehavior })
    } catch {
      el.scrollLeft = 0
    }
  }
  el.scrollLeft = 0
}
