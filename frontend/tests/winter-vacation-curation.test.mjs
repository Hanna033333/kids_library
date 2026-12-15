import { describe, it, expect } from 'vitest'
import {
  isWinterVacationCurationActive,
  formatGradeBadge,
  resolveDbCurationTag,
  getPrimaryCurationTag,
  getTopicCurationTag,
} from '@/lib/utils/curation-filter'
import { getCurationMoreLink } from '@/lib/utils/curation-link'

describe('2026 겨울방학 큐레이션 필터 및 기간/학년 뱃지 검증', () => {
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

    expect(decodeURIComponent(getCurationMoreLink({ curation: '겨울방학2026' }))).toBe('/books?curation=겨울방학2026')
  })
})
