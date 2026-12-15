'use client'

import { useState, useEffect, useRef, useMemo, useTransition } from 'react'
import Link from 'next/link'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Book } from '@/lib/types'
import { getAllWinterBooks } from '@/lib/home-api'
import BookCard from './BookCard'
import { sendGAEvent } from '@/lib/analytics'
import { isValidCoverImage } from '@/lib/utils/image'
import { getCurationMoreLink } from '@/lib/utils/curation-link'
import { parseCurationTags, isGradeTag } from '@/lib/utils/curation-filter'

export interface WinterTab {
  id: string
  label: string
  gradeTags: string[]
}

export const WINTER_VACATION_TABS: WinterTab[] = [
  { id: 'toddler', label: '유아', gradeTags: [] },
  { id: 'grade-1-2', label: '초등 1~2학년', gradeTags: ['초등1학년', '초등2학년'] },
  { id: 'grade-3-4', label: '초등 3~4학년', gradeTags: ['초등3학년', '초등4학년'] },
  { id: 'grade-5-6', label: '초등 5~6학년', gradeTags: ['초등5학년', '초등6학년'] },
]

function filterBooksForWinterTab(books: Book[], tab: WinterTab): Book[] {
  return books.filter((book) => {
    const tags = parseCurationTags(book.curation_tag)
    if (tab.gradeTags.length === 0) {
      return !tags.some((t) => isGradeTag(t))
    }
    return tab.gradeTags.some((g) => tags.includes(g))
  })
}

interface WinterVacationShowcaseProps {
  initialTab?: string
  initialBooks?: Book[]
  bgColor?: string
}

export default function WinterVacationShowcase({
  initialTab = 'toddler',
  initialBooks = [],
  bgColor = 'bg-white',
}: WinterVacationShowcaseProps) {
  const [books, setBooks] = useState<Book[]>(initialBooks)
  const [activeTabId, setActiveTabId] = useState<string>(initialTab)
  const [, startTransition] = useTransition()
  const sliderRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (initialBooks.length > 0) {
      setBooks(initialBooks)
      return
    }
    let cancelled = false
    getAllWinterBooks()
      .then((fetched) => {
        if (!cancelled && fetched.length > 0) {
          setBooks(fetched)
        }
      })
      .catch((err) => console.error('Error loading winter vacation books:', err))
    return () => {
      cancelled = true
    }
  }, [initialBooks])

  const validBooks = useMemo(
    () => books.filter((b) => isValidCoverImage(b.image_url)),
    [books]
  )

  const booksByTab = useMemo(() => {
    const map: Record<string, Book[]> = {}
    for (const tab of WINTER_VACATION_TABS) {
      map[tab.id] = filterBooksForWinterTab(validBooks, tab).slice(0, 10)
    }
    return map
  }, [validBooks])

  // 7-Book Rule: 도서가 7권 이상인 탭만 노출
  const visibleTabs = useMemo(
    () => WINTER_VACATION_TABS.filter((tab) => (booksByTab[tab.id]?.length || 0) >= 7),
    [booksByTab]
  )

  const currentTab = useMemo(
    () => visibleTabs.find((tab) => tab.id === activeTabId) || visibleTabs[0],
    [visibleTabs, activeTabId]
  )

  // 전체 유효 도서가 7권 미만이거나 노출 가능한 탭이 없으면 섹션 미노출
  if (validBooks.length < 7 || !currentTab) {
    return null
  }

  const currentBooks = booksByTab[currentTab.id] || []
  const viewMoreUrl = getCurationMoreLink({ curation: '겨울방학2026' })

  const handleTabClick = (tab: WinterTab) => {
    if (tab.id === currentTab.id) return

    sendGAEvent('click_winter_showcase_tab', {
      tab_id: tab.id,
      tab_label: tab.label,
    })

    startTransition(() => {
      setActiveTabId(tab.id)
    })

    if (sliderRef.current) {
      sliderRef.current.scrollTo({ left: 0, behavior: 'smooth' })
    }
  }

  const scrollSlider = (direction: 'left' | 'right') => {
    if (!sliderRef.current) return
    const scrollAmount = 450
    sliderRef.current.scrollBy({
      left: direction === 'left' ? -scrollAmount : scrollAmount,
      behavior: 'smooth',
    })
  }

  return (
    <section className={`py-8 px-4 ${bgColor}`}>
      <div className="max-w-[1200px] mx-auto">
        {/* 섹션 헤더 (2단 타이틀, 이모지 없음) */}
        <div className="mb-6 px-2">
          <span className="text-[13px] font-semibold text-gray-500 tracking-tight">
            서울시교육청어린이도서관이 고른 학년별 필독서
          </span>
          <h2 className="text-xl sm:text-2xl font-bold text-gray-900 tracking-tight leading-tight mt-1">
            2026 겨울방학 추천도서
          </h2>
        </div>

        {/* 가로 스크롤 학년 탭 바 (+ 전체 보기 '>' 버튼) */}
        <div className="overflow-x-auto scrollbar-hide -mx-4 mb-6">
          <div className="flex items-center gap-2 pb-1 pl-6 w-max min-w-full">
            {visibleTabs.map((tab) => {
              const isActive = tab.id === currentTab.id
              return (
                <button
                  key={tab.id}
                  onClick={() => handleTabClick(tab)}
                  className={`shrink-0 px-4 py-2 rounded-full text-[14px] transition-all cursor-pointer outline-none focus:outline-none active:scale-95 ${
                    isActive
                      ? 'bg-brand-primary text-white font-bold shadow-xs active:bg-brand-primary-dark'
                      : 'bg-white text-gray-700 font-medium border border-gray-200/80 active:bg-gray-100'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}

            {/* 겨울방학 전체 도서 더보기 '>' 아이콘 버튼 */}
            <Link
              href={viewMoreUrl}
              onClick={() => sendGAEvent('click_winter_showcase_more_chip')}
              className="shrink-0 w-10 h-10 rounded-full bg-white border border-gray-200/80 flex items-center justify-center text-gray-400 active:text-gray-900 active:bg-gray-100 transition-all cursor-pointer active:scale-95 shadow-sm"
              aria-label="2026 겨울방학 추천도서 전체보기"
            >
              <ChevronRight className="w-5 h-5" />
            </Link>
            <div className="shrink-0 w-2" aria-hidden="true" />
          </div>
        </div>

        {/* 도서 슬라이더 영역 */}
        <div>
          <div className="relative group/slider">
            {/* PC 데스크톱 좌측 스크롤 버튼 */}
            <button
              onClick={() => scrollSlider('left')}
              className="hidden sm:flex absolute -left-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/90 shadow-md border border-gray-200 items-center justify-center text-gray-700 active:scale-95 cursor-pointer"
              aria-label="이전 도서 보기"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            {/* 슬라이더 컨테이너 */}
            <div
              ref={sliderRef}
              className="overflow-x-auto scrollbar-hide -mx-4 scroll-smooth"
            >
              <div className="flex gap-2.5 sm:gap-4 pb-4 items-stretch pl-6 w-max min-w-full">
                {currentBooks.map((book, idx) => (
                  <div
                    key={book.id}
                    className="flex-shrink-0 w-[140px] sm:w-[190px]"
                  >
                    <BookCard
                      book={book}
                      priority={idx < 3}
                      excludeTag="겨울방학2026"
                    />
                  </div>
                ))}
                <div className="shrink-0 w-2 sm:w-0" aria-hidden="true" />
              </div>
            </div>

            {/* PC 데스크톱 우측 스크롤 버튼 */}
            <button
              onClick={() => scrollSlider('right')}
              className="hidden sm:flex absolute -right-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-white/90 shadow-md border border-gray-200 items-center justify-center text-gray-700 active:scale-95 cursor-pointer"
              aria-label="다음 도서 보기"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>

          {/* 하단: 디자인 시스템 표준 미니멀 텍스트 링크 */}
          <div className="mt-3 text-center">
            <Link
              href={viewMoreUrl}
              onClick={() => sendGAEvent('click_view_more', { section: `winter_vacation_${currentTab.id}` })}
              className="inline-flex items-center gap-1 text-[13.5px] font-bold text-gray-500 active:text-gray-900 transition-colors py-1 group cursor-pointer"
            >
              <span>2026 겨울방학 추천도서 전체보기</span>
              <ChevronRight className="w-4 h-4 text-gray-400" />
            </Link>
          </div>
        </div>
      </div>
    </section>
  )
}
