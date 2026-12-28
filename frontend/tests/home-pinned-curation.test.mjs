import { describe, it, expect } from 'vitest'
import {
  HOME_PINNED_CURATIONS,
  getKstDateString,
  getActiveHomePin,
  applyHomePinnedCuration,
  isNewYearCurationActive,
  isRecentCaldecottBook,
  prioritizeRecentCaldecottBooks,
  resolveHomeSectionBgColors,
} from '@/lib/utils/curation-filter'
import { ALL_TAXONOMY } from '@/lib/constants/taxonomy'
import weeklySchedule from '@/shared/weekly_schedule.json'

function getWeeklyTagsForKstDate(isoWithOffset) {
  const dateStr = getKstDateString(new Date(isoWithOffset))
  const matched = weeklySchedule.find((item) => dateStr >= item.start && dateStr <= item.end)
  return matched ? matched.curations : []
}

describe('홈 첫 큐레이션 시즌 고정 스케줄(HOME_PINNED_CURATIONS) 검증', () => {
  it('고정 스케줄 구간은 오름차순으로 정렬되어 있고 서로 겹치지 않는다', () => {
    for (let i = 0; i < HOME_PINNED_CURATIONS.length; i++) {
      const current = HOME_PINNED_CURATIONS[i]
      expect(current.start <= current.end).toBe(true)
      if (i > 0) {
        const prev = HOME_PINNED_CURATIONS[i - 1]
        expect(prev.end < current.start).toBe(true)
      }
    }
  })

  it('KST 날짜 경계별로 정확한 고정 큐레이션(또는 null)을 반환한다', () => {
    // 새해 (2026-12-26 ~ 2027-01-10)
    expect(getActiveHomePin(new Date('2026-12-25T23:59:59+09:00'))?.tag).toBe('크리스마스')
    expect(getActiveHomePin(new Date('2026-12-26T00:00:00+09:00'))?.tag).toBe('새해')
    expect(getActiveHomePin(new Date('2027-01-10T23:59:59+09:00'))?.tag).toBe('새해')
    expect(isNewYearCurationActive(new Date('2027-01-10T23:59:59+09:00'))).toBe(true)
    expect(isNewYearCurationActive(new Date('2027-01-11T00:00:00+09:00'))).toBe(false)

    // 고정 없음 (2027-01-11 ~ 2027-01-25)
    expect(getActiveHomePin(new Date('2027-01-11T00:00:00+09:00'))).toBeNull()
    expect(getActiveHomePin(new Date('2027-01-25T23:59:59+09:00'))).toBeNull()

    // 칼데콧 최상단 승격 (2027-01-26 ~ 2027-02-01)
    expect(getActiveHomePin(new Date('2027-01-26T00:00:00+09:00'))).toMatchObject({
      kind: 'caldecott',
      tag: 'caldecott',
    })
    expect(getActiveHomePin(new Date('2027-02-01T23:59:59+09:00'))?.kind).toBe('caldecott')

    // 명절 (2027-02-02 ~ 2027-02-09)
    expect(getActiveHomePin(new Date('2027-02-02T00:00:00+09:00'))?.tag).toBe('명절')
    expect(getActiveHomePin(new Date('2027-02-09T23:59:59+09:00'))?.tag).toBe('명절')

    // 적응 (2027-02-10 ~ 2027-03-14)
    expect(getActiveHomePin(new Date('2027-02-10T00:00:00+09:00'))?.tag).toBe('적응')
    expect(getActiveHomePin(new Date('2027-03-14T23:59:59+09:00'))?.tag).toBe('적응')

    // 우정 (2027-03-15 ~ 2027-03-28)
    expect(getActiveHomePin(new Date('2027-03-15T00:00:00+09:00'))?.tag).toBe('우정')
    expect(getActiveHomePin(new Date('2027-03-28T23:59:59+09:00'))?.tag).toBe('우정')

    // 봄 (2027-03-29 ~ 2027-04-11) & 이후 로테이션 복귀
    expect(getActiveHomePin(new Date('2027-03-29T00:00:00+09:00'))?.tag).toBe('봄')
    expect(getActiveHomePin(new Date('2027-04-11T23:59:59+09:00'))?.tag).toBe('봄')
    expect(getActiveHomePin(new Date('2027-04-12T00:00:00+09:00'))).toBeNull()
  })

  it('실제 weekly_schedule.json과 결합 시 기간별 3~4개 노출 순서와 중복 제거가 정확히 동작한다', () => {
    const check = (iso, expectedTags, expectedCaldecottPinned = false) => {
      const weekly = getWeeklyTagsForKstDate(iso)
      const result = applyHomePinnedCuration(weekly, ALL_TAXONOMY, new Date(iso))
      expect(result.dynamicTags.map((t) => t.tag)).toEqual(expectedTags)
      expect(result.isCaldecottPinned).toBe(expectedCaldecottPinned)
    }

    // 12/28~01/10: 새해(고정) + weekly 3개 = 4개
    check('2026-12-28T12:00:00+09:00', ['새해', '생활습관', '진로', '용기'])
    // 01/11~01/24: 고정 없음 = 3개
    check('2027-01-11T12:00:00+09:00', ['겨울', '상상력', '과학원리'])
    // 01/25: 고정 없음, weekly 명절이 자연스럽게 맨 앞 = 3개
    check('2027-01-25T12:00:00+09:00', ['명절', '우리문화', '전래동화'])
    // 01/26~02/01: 칼데콧 상단 승격 + weekly 3개 = 총 4개
    check('2027-01-26T12:00:00+09:00', ['명절', '우리문화', '전래동화'], true)
    // 02/02~02/07: 명절 고정(weekly와 중복 제거) = 3개
    check('2027-02-02T12:00:00+09:00', ['명절', '우리문화', '전래동화'])
    // 02/08~02/09: 명절 고정 + 새 weekly 3개 = 4개
    check('2027-02-08T12:00:00+09:00', ['명절', '가족사랑', '경제', '판타지'])
    // 02/10~02/21: 적응 고정 + weekly 3개 = 4개
    check('2027-02-10T12:00:00+09:00', ['적응', '가족사랑', '경제', '판타지'])
    // 02/22~03/07: 적응 고정(중복 제거) + 사회성·잠자리 = 3개 (우정 선행 중복 제거됨)
    check('2027-02-22T12:00:00+09:00', ['적응', '사회성', '잠자리'])
    // 03/08~03/14: 적응 고정 + 자존감·위로·이웃 = 4개 (봄 선행 중복 제거됨)
    check('2027-03-08T12:00:00+09:00', ['적응', '자존감', '위로', '이웃'])
    // 03/15~03/21: 우정 고정(최초 등장) + 자존감·위로·이웃 = 4개
    check('2027-03-15T12:00:00+09:00', ['우정', '자존감', '위로', '이웃'])
    // 03/22~03/28: 우정 고정 + 자연관찰·환경보호·글쓰기 = 4개
    check('2027-03-22T12:00:00+09:00', ['우정', '자연관찰', '환경보호', '글쓰기'])
    // 03/29~04/04: 봄 고정(최초 등장) + 자연관찰·환경보호·글쓰기 = 4개
    check('2027-03-29T12:00:00+09:00', ['봄', '자연관찰', '환경보호', '글쓰기'])
    // 04/05~04/11: 봄 고정 + 우주·인공지능·인체 = 4개
    check('2027-04-05T12:00:00+09:00', ['봄', '우주', '인공지능', '인체'])
    // 04/12~04/18: 일반 weekly 복귀 = 3개
    check('2027-04-12T12:00:00+09:00', ['우주', '인공지능', '인체'])
  })

  it('2027+ 칼데콧 수상작은 제목이 ㄱㄴㄷ 뒤쪽이어도 최상단에 우선 정렬된다', () => {
    const books = [
      { id: 1, title: '가나다', curation_tag: '상상력,caldecott', created_at: '2026-02-06T00:00:00Z' },
      { id: 2, title: '하늘의 선물', curation_tag: '가족사랑,caldecott', created_at: '2027-01-26T00:00:00Z' },
      { id: 3, title: '나비의 꿈', curation_tag: '자연관찰,caldecott', created_at: '2025-12-05T00:00:00Z' },
      { id: 4, title: '파란 구름', curation_tag: '모험,caldecott,caldecott2027', created_at: '2026-11-01T00:00:00Z' },
    ]

    expect(isRecentCaldecottBook(books[0])).toBe(false)
    expect(isRecentCaldecottBook(books[1])).toBe(true)
    expect(isRecentCaldecottBook(books[3])).toBe(true)

    const sorted = prioritizeRecentCaldecottBooks(books)
    // 2027 태그 지정 도서와 2027 신규 등록 도서가 기존 2000~2026 ㄱㄴㄷ 목록보다 먼저 노출
    expect(sorted.map((b) => b.id)).toEqual([4, 2, 1, 3])
  })

  it('어떤 섹션 노출 조합에서도 인접 섹션 배경색(bg-white ↔ bg-muted-bg)이 겹치지 않는다', () => {
    const scenarios = [
      { showWinterShowcase: true, showTopCaldecott: true, dynamicCount: 3, showBottomCaldecott: false, showSummerSection: false, showResearchSection: true },
      { showWinterShowcase: true, showTopCaldecott: false, dynamicCount: 4, showBottomCaldecott: true, showSummerSection: false, showResearchSection: true },
      { showWinterShowcase: false, showTopCaldecott: false, dynamicCount: 3, showBottomCaldecott: true, showSummerSection: false, showResearchSection: true },
      { showWinterShowcase: false, showTopCaldecott: false, dynamicCount: 4, showBottomCaldecott: true, showSummerSection: true, showResearchSection: true },
    ]

    for (const s of scenarios) {
      const colors = resolveHomeSectionBgColors(s)
      const rendered = [
        ...(s.showWinterShowcase ? [colors.winter] : []),
        ...(s.showTopCaldecott ? [colors.topCaldecott] : []),
        ...colors.dynamic,
        colors.theme,
        colors.textbook,
        ...(s.showBottomCaldecott ? [colors.bottomCaldecott] : []),
        ...(s.showSummerSection ? [colors.summer] : []),
        ...(s.showResearchSection ? [colors.research] : []),
      ]

      expect(rendered[0]).toBe('bg-white')
      for (let i = 1; i < rendered.length; i++) {
        expect(rendered[i]).not.toBe(rendered[i - 1])
      }
    }
  })
})
