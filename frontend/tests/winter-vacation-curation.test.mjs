import { describe, it, expect } from 'vitest'
import {
  isWinterVacationCurationActive,
  formatGradeBadge,
  resolveDbCurationTag,
  getPrimaryCurationTag,
  getTopicCurationTag,
  WINTER_VACATION_TABS,
  filterBooksForWinterTab,
  resetHorizontalScroll,
} from '@/lib/utils/curation-filter'
import { getCurationMoreLink, buildWinterVacationRedirectUrl } from '@/lib/utils/curation-link'

describe('2026 겨울방학 큐레이션 필터 및 기간/학년 뱃지 검증', () => {
  it('쇼케이스 탭 맨 앞에 전체 탭이 기본 배치되고 탭별 도서 필터링이 정확히 동작한다', () => {
    expect(WINTER_VACATION_TABS.map((t) => t.label)).toEqual([
      '전체',
      '유아',
      '초등 1~2학년',
      '초등 3~4학년',
      '초등 5~6학년',
    ])
    expect(WINTER_VACATION_TABS[0].id).toBe('all')

    const sampleBooks = [
      { id: 1, title: '유아책', curation_tag: '겨울방학2026,상상력' },
      { id: 2, title: '초12책', curation_tag: '겨울방학2026,우정,초등1학년,초등2학년' },
      { id: 3, title: '초34책', curation_tag: '겨울방학2026,과학원리,초등3학년,초등4학년' },
      { id: 4, title: '초56책', curation_tag: '겨울방학2026,역사,초등5학년,초등6학년' },
    ]

    const [allTab, toddlerTab, g12Tab, g34Tab, g56Tab] = WINTER_VACATION_TABS
    expect(filterBooksForWinterTab(sampleBooks, allTab).map((b) => b.id)).toEqual([1, 2, 3, 4])
    expect(filterBooksForWinterTab(sampleBooks, toddlerTab).map((b) => b.id)).toEqual([1])
    expect(filterBooksForWinterTab(sampleBooks, g12Tab).map((b) => b.id)).toEqual([2])
    expect(filterBooksForWinterTab(sampleBooks, g34Tab).map((b) => b.id)).toEqual([3])
    expect(filterBooksForWinterTab(sampleBooks, g56Tab).map((b) => b.id)).toEqual([4])
  })
  it('KST 기준 2026-12-15 ~ 2027-02-28 기간에만 홈 고정 노출이 활성화된다', () => {
    expect(isWinterVacationCurationActive(new Date('2026-12-14T23:59:59+09:00'))).toBe(false)
    expect(isWinterVacationCurationActive(new Date('2026-12-15T00:00:00+09:00'))).toBe(true)
    expect(isWinterVacationCurationActive(new Date('2027-01-15T12:00:00+09:00'))).toBe(true)
    expect(isWinterVacationCurationActive(new Date('2027-02-28T23:59:59+09:00'))).toBe(true)
    expect(isWinterVacationCurationActive(new Date('2027-03-01T00:00:00+09:00'))).toBe(false)
  })

  it('연속 학년 쌍 태그는 초등 N~M학년으로 묶고 단일 학년은 초등 N학년으로 표기한다', () => {
    expect(formatGradeBadge('겨울방학2026,이웃,행복')).toBeNull()
    expect(formatGradeBadge('겨울방학2026,이웃,사회성,초등1학년,초등2학년')).toBe('초등 1~2학년')
    expect(formatGradeBadge('겨울방학2026,진로,이웃,초등3학년,초등4학년')).toBe('초등 3~4학년')
    expect(formatGradeBadge('겨울방학2026,인공지능,과학원리,초등5학년,초등6학년')).toBe('초등 5~6학년')
    expect(formatGradeBadge('교과서수록,초등2학년,우정')).toBe('초등 2학년')
  })

  it('겨울방학2026 태그의 DB 매핑, 대표/주제 태그 분리 및 더보기 링크가 일관되게 동작한다', () => {
    expect(resolveDbCurationTag('겨울방학2026')).toBe('겨울방학2026')
    expect(resolveDbCurationTag('winter-vacation')).toBe('겨울방학2026')
    expect(resolveDbCurationTag('겨울방학')).toBe('겨울방학2026')

    const sampleTag = '겨울방학2026,우정,용기,초등1학년,초등2학년'
    expect(getPrimaryCurationTag(sampleTag)).toBe('겨울방학2026')
    expect(getTopicCurationTag(sampleTag)).toBe('우정')

    expect(getCurationMoreLink({ curation: '겨울방학2026' })).toBe('/collections/curation/winter-vacation')
    expect(getCurationMoreLink({ curation: 'winter-vacation' })).toBe('/collections/curation/winter-vacation')
    expect(getCurationMoreLink({ curation: '겨울방학', age: '8-12' })).toBe('/collections/curation/winter-vacation?age=8-12')
  })

  it('기존 /books?curation=겨울방학* 진입 시 쿼리를 보존하여 /collections/curation/winter-vacation으로 리다이렉트 URL을 생성한다', () => {
    expect(buildWinterVacationRedirectUrl({ curation: '겨울방학2026' })).toBe('/collections/curation/winter-vacation')
    expect(buildWinterVacationRedirectUrl({ curation: 'winter-vacation', utm_source: 'threads', age: '8-12' })).toBe(
      '/collections/curation/winter-vacation?utm_source=threads&age=8-12'
    )
    // 검색어(q)가 있거나 다른 큐레이션이면 리다이렉트하지 않음
    expect(buildWinterVacationRedirectUrl({ curation: '겨울방학2026', q: '눈사람' })).toBeNull()
    expect(buildWinterVacationRedirectUrl({ curation: 'caldecott' })).toBeNull()
  })

  it('탭 전환 시 슬라이더 가로 스크롤을 애니메이션 취소 없이 즉시 left: 0으로 초기화한다', () => {
    const calls = []
    const mockEl = {
      scrollLeft: 420,
      scrollTo(opts) {
        calls.push(opts)
        this.scrollLeft = opts.left
      },
    }
    resetHorizontalScroll(mockEl)
    expect(calls).toEqual([{ left: 0, behavior: 'instant' }])
    expect(mockEl.scrollLeft).toBe(0)
  })
})
