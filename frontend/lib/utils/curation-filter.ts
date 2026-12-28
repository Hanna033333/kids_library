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
 * 주어진 Date를 KST(UTC+9) 기준 'YYYY-MM-DD' 문자열로 변환합니다.
 * 서버(UTC)와 브라우저(로컬 타임존) 어디서 실행해도 동일한 KST 날짜를 반환합니다.
 */
export function getKstDateString(targetDate: Date = new Date()): string {
  const kst = new Date(targetDate.getTime() + 9 * 60 * 60 * 1000)
  const yyyy = kst.getUTCFullYear()
  const mm = String(kst.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(kst.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * 여름방학 추천도서 큐레이션 활성화 여부 확인 (8/20까지만 활성화)
 * KST 기준 2026년 8월 20일 23:59:59 (YYYY-MM-DD <= '2026-08-20') 까지만 true 반환
 */
export function isSummerCurationActive(targetDate: Date = new Date()): boolean {
  return getKstDateString(targetDate) <= '2026-08-20'
}

/**
 * 2026 겨울방학 추천도서 홈 최상단 고정 노출 여부 확인 (2026-12-15 ~ 2027-02-28)
 * KST 기준 2026년 12월 15일부터 2027년 2월 말일(2/28)까지만 true 반환
 */
export function isWinterVacationCurationActive(targetDate: Date = new Date()): boolean {
  const dateStr = getKstDateString(targetDate)
  return dateStr >= '2026-12-15' && dateStr <= '2027-02-28'
}

export interface HomePinnedCuration {
  /** KST 기준 노출 시작일 (YYYY-MM-DD, inclusive) */
  start: string
  /** KST 기준 노출 종료일 (YYYY-MM-DD, inclusive) */
  end: string
  /** 고정 방식: 'taxonomy'는 ALL_TAXONOMY 일반 태그, 'caldecott'는 칼데콧 최상단 승격 */
  kind: 'taxonomy' | 'caldecott'
  /** 큐레이션 태그 */
  tag: string
  /** 운영 메모 */
  label: string
}

/**
 * 홈 동적 큐레이션 첫 번째 슬롯 시즌 고정 스케줄 (SSOT, KST 기준)
 * - 구간은 서로 겹치지 않게 관리합니다.
 * - 'taxonomy' 타입: weekly 3개 앞에 붙이고 weekly 내 동일 태그는 중복 제거 (3~4개 가변 노출)
 * - 'caldecott' 타입: 칼데콧 수상작을 상단 첫 슬롯으로 승격하고 하단 고정 슬롯을 숨김
 */
export const HOME_PINNED_CURATIONS: readonly HomePinnedCuration[] = [
  { start: '2026-12-01', end: '2026-12-25', kind: 'taxonomy', tag: '크리스마스', label: '크리스마스 시즌' },
  { start: '2026-12-26', end: '2027-01-10', kind: 'taxonomy', tag: '새해', label: '새해 시즌' },
  { start: '2027-01-26', end: '2027-02-01', kind: 'caldecott', tag: 'caldecott', label: '2027 칼데콧 발표 주간' },
  { start: '2027-02-02', end: '2027-02-09', kind: 'taxonomy', tag: '명절', label: '설 연휴 시즌' },
  { start: '2027-02-10', end: '2027-03-14', kind: 'taxonomy', tag: '적응', label: '새학기 입학·적응 시즌' },
  { start: '2027-03-15', end: '2027-03-28', kind: 'taxonomy', tag: '우정', label: '새학기 친구·우정 시즌' },
  { start: '2027-03-29', end: '2027-04-11', kind: 'taxonomy', tag: '봄', label: '봄 그림책 시즌' },
] as const

/**
 * 주어진 날짜(KST)에 활성화된 홈 첫 번째 고정 큐레이션을 반환합니다. (없으면 null)
 */
export function getActiveHomePin(targetDate: Date = new Date()): HomePinnedCuration | null {
  const dateStr = getKstDateString(targetDate)
  return HOME_PINNED_CURATIONS.find((pin) => dateStr >= pin.start && dateStr <= pin.end) ?? null
}

export interface ResolvedHomeSchedule<T extends { tag: string }> {
  dynamicTags: T[]
  activePin: HomePinnedCuration | null
  isCaldecottPinned: boolean
}

/**
 * 주간 스케줄 3개에 활성 홈 고정 큐레이션을 결합합니다. (SSOT)
 * - 'taxonomy' 고정: 맨 앞에 삽입하고 weekly 내 동일 태그는 중복 제거 (총 3~4개)
 * - 'caldecott' 고정: dynamicTags는 weekly 3개 유지, isCaldecottPinned=true 반환
 */
export function applyHomePinnedCuration<T extends { tag: string }>(
  weeklyTags: readonly T[],
  allTaxonomy: readonly T[],
  targetDate: Date = new Date(),
): ResolvedHomeSchedule<T> {
  const activePin = getActiveHomePin(targetDate)
  if (!activePin) {
    return {
      dynamicTags: [...weeklyTags],
      activePin: null,
      isCaldecottPinned: false,
    }
  }

  if (activePin.kind === 'caldecott') {
    return {
      dynamicTags: [...weeklyTags],
      activePin,
      isCaldecottPinned: true,
    }
  }

  const pinnedItem = allTaxonomy.find((t) => t.tag === activePin.tag)
  if (!pinnedItem) {
    return {
      dynamicTags: [...weeklyTags],
      activePin,
      isCaldecottPinned: false,
    }
  }

  return {
    dynamicTags: [pinnedItem, ...weeklyTags.filter((t) => t.tag !== activePin.tag)],
    activePin,
    isCaldecottPinned: false,
  }
}

/**
 * 크리스마스 테마 큐레이션 홈 첫 번째 섹션 고정 노출 여부 확인 (12/25까지만 활성화)
 */
export function isChristmasCurationActive(targetDate: Date = new Date()): boolean {
  return getKstDateString(targetDate) <= '2026-12-25'
}

/**
 * 새해 테마 큐레이션 홈 첫 번째 섹션 고정 노출 여부 확인 (2026-12-26 ~ 2027-01-10)
 */
export function isNewYearCurationActive(targetDate: Date = new Date()): boolean {
  const dateStr = getKstDateString(targetDate)
  return dateStr >= '2026-12-26' && dateStr <= '2027-01-10'
}

function getCaldecottTagYear(raw: string | null | undefined): number {
  if (!raw) return 0
  const regex = /(?:caldecott|칼데콧)[-_]?(20\d{2})/gi
  let maxYear = 0
  let match: RegExpExecArray | null
  while ((match = regex.exec(raw)) !== null) {
    const year = Number(match[1])
    if (year > maxYear) maxYear = year
  }
  return maxYear
}

/**
 * 2027+ 최신 칼데콧 수상작 여부 판별
 * - curation_tag에 연도 지정 태그(예: caldecott2027, 칼데콧2027)가 포함되었거나
 * - 2027-01-01 이후 신규 등록(created_at >= '2027-01-01')된 칼데콧 도서를 최신 수상작으로 식별합니다.
 */
export function isRecentCaldecottBook(
  book: { curation_tag?: string | null; created_at?: string | null },
  recentSinceDate: string = '2027-01-01',
): boolean {
  const recentThresholdYear = Number(recentSinceDate.slice(0, 4)) || 2027
  if (getCaldecottTagYear(book.curation_tag) >= recentThresholdYear) {
    return true
  }
  const createdDate = book.created_at ? book.created_at.slice(0, 10) : ''
  return createdDate >= recentSinceDate
}

/**
 * 칼데콧 수상작 목록에서 최신 연도(2027+) 수상작을 최상단에 우선 배치합니다.
 * - 최신 수상작이 ㄱㄴㄷ 뒤쪽 제목이어도 홈 7권 슬라이더와 목록 최상단에 노출되도록 보장합니다.
 * - 기존 2000~2026 수상작은 제목 오름차순(ㄱㄴㄷ) 정렬을 그대로 유지합니다.
 */
export function prioritizeRecentCaldecottBooks<
  T extends { title: string; curation_tag?: string | null; created_at?: string | null }
>(books: readonly T[], recentSinceDate: string = '2027-01-01'): T[] {
  return [...books].sort((a, b) => {
    const isRecentA = isRecentCaldecottBook(a, recentSinceDate)
    const isRecentB = isRecentCaldecottBook(b, recentSinceDate)

    if (isRecentA !== isRecentB) {
      return isRecentA ? -1 : 1
    }

    if (isRecentA && isRecentB) {
      const yearA = getCaldecottTagYear(a.curation_tag)
      const yearB = getCaldecottTagYear(b.curation_tag)
      if (yearA !== yearB) return yearB - yearA

      const createdA = a.created_at ? a.created_at.slice(0, 10) : ''
      const createdB = b.created_at ? b.created_at.slice(0, 10) : ''
      if (createdA !== createdB) return createdB.localeCompare(createdA)
    }

    return a.title.localeCompare(b.title, 'ko')
  })
}

export interface HomeSectionVisibility {
  showWinterShowcase: boolean
  showTopCaldecott: boolean
  dynamicCount: number
  showBottomCaldecott: boolean
  showSummerSection: boolean
  showResearchSection: boolean
}

export type SectionBgColor = 'bg-white' | 'bg-muted-bg'

export interface HomeSectionBgColors {
  winter: SectionBgColor
  topCaldecott: SectionBgColor
  dynamic: SectionBgColor[]
  theme: SectionBgColor
  textbook: SectionBgColor
  bottomCaldecott: SectionBgColor
  summer: SectionBgColor
  research: SectionBgColor
}

/**
 * 홈 화면에 실제 노출되는 섹션 순서에 맞춰 bg-white ↔ bg-muted-bg 교차 배경색을 계산합니다.
 * 칼데콧 상단 승격(하단 숨김), 방학 쇼케이스 유무, 3~4개 가변 동적 섹션 등
 * 어떤 조합에서도 인접 섹션 배경색이 겹치지 않도록 보장합니다.
 */
export function resolveHomeSectionBgColors(visibility: HomeSectionVisibility): HomeSectionBgColors {
  let idx = 0
  const next = (): SectionBgColor => (idx++ % 2 === 0 ? 'bg-white' : 'bg-muted-bg')

  const winter = visibility.showWinterShowcase ? next() : 'bg-white'
  const topCaldecott = visibility.showTopCaldecott ? next() : 'bg-white'
  const dynamic = Array.from({ length: visibility.dynamicCount }, () => next())
  const theme = next()
  const textbook = next()
  const bottomCaldecott = visibility.showBottomCaldecott ? next() : 'bg-white'
  const summer = visibility.showSummerSection ? next() : 'bg-white'
  const research = visibility.showResearchSection ? next() : 'bg-white'

  return { winter, topCaldecott, dynamic, theme, textbook, bottomCaldecott, summer, research }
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
