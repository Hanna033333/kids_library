'use client'

import { useState, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

import { Search, Bell, User } from 'lucide-react'
import { getResearchCouncilBooks, getSummerBooks } from '@/lib/home-api'
import { type Book } from '@/lib/types'
import { useAuth } from '@/context/AuthContext'
import Footer from '@/components/Footer'
import ConfirmModal from '@/components/ui/ConfirmModal'
import { sendGAEvent } from '@/lib/analytics'
import Toast from '@/components/ui/Toast'
import UserAvatar from '@/components/UserAvatar'
import CurationSection from '@/components/home/CurationSection'
import TextbookCurationShowcase from '@/components/home/TextbookCurationShowcase'
import ThemeCurationShowcase from '@/components/home/ThemeCurationShowcase'
import WinterVacationShowcase from '@/components/home/WinterVacationShowcase'
import SpotlightBanner from '@/components/home/SpotlightBanner'
import {
  isSummerCurationActive,
  isWinterVacationCurationActive,
  isRecentCaldecottBook,
  resolveHomeSectionBgColors,
} from '@/lib/utils/curation-filter'
import { getCurationMoreLink } from '@/lib/utils/curation-link'
import { sortBooksByAgePreference } from '@/lib/utils/age'
import latestNotice from '@/shared/latest_notice.json'

interface DynamicCuration {
  subtitle: string;
  title: string;
  tag: string;
  books: Book[];
}

interface HomePageClientProps {
  initialCaldecottBooks?: Book[];
  initialResearchBooks?: Book[];
  initialSummerBooks?: Book[];
  initialWinterBooks?: Book[];
  initialTextbookBooks?: Book[];
  initialThemeBooks?: Book[];
  dynamicCurations?: DynamicCuration[];
  isCaldecottPinned?: boolean;
  isWinterVacationActive?: boolean;
  isSummerVacationActive?: boolean;
}

export default function HomePageClient({
  initialCaldecottBooks = [],
  initialResearchBooks = [],
  initialSummerBooks = [],
  initialWinterBooks = [],
  initialTextbookBooks = [],
  initialThemeBooks = [],
  dynamicCurations = [],
  isCaldecottPinned = false,
  isWinterVacationActive = isWinterVacationCurationActive(),
  isSummerVacationActive = isSummerCurationActive(),
}: HomePageClientProps) {
  const router = useRouter()
  const { user, preferredChildAge } = useAuth()
  const [researchBooks, setResearchBooks] = useState<Book[]>(initialResearchBooks)
  const [caldecottBooks] = useState<Book[]>(initialCaldecottBooks)
  const [summerBooks, setSummerBooks] = useState<Book[]>(initialSummerBooks)
  const preferredAge = user ? preferredChildAge : null

  // 교과서 수록 도서를 제외한 모든 큐레이션 서가에 선호 연령대 우선 맞춤 정렬 적용
  const displayedDynamicCurations = useMemo(() => {
    return dynamicCurations.map(curation => ({
      ...curation,
      books: sortBooksByAgePreference(curation.books, preferredAge, 7)
    }))
  }, [dynamicCurations, preferredAge])

  // 칼데콧 승격 기간에는 2027+ 최신 수상작을 선호 연령대 정렬보다 우선 고정해 홈 7권 내 노출 보장
  const displayedCaldecottBooks = useMemo(() => {
    if (isCaldecottPinned) {
      const recent = caldecottBooks.filter((b) => isRecentCaldecottBook(b))
      const older = caldecottBooks.filter((b) => !isRecentCaldecottBook(b))
      if (recent.length > 0) {
        return [
          ...sortBooksByAgePreference(recent, preferredAge),
          ...sortBooksByAgePreference(older, preferredAge),
        ].slice(0, 7)
      }
    }
    return sortBooksByAgePreference(caldecottBooks, preferredAge, 7)
  }, [caldecottBooks, preferredAge, isCaldecottPinned])

  const displayedSummerBooks = useMemo(() => {
    return sortBooksByAgePreference(summerBooks, preferredAge, 7)
  }, [summerBooks, preferredAge])

  const displayedResearchBooks = useMemo(() => {
    return sortBooksByAgePreference(researchBooks, preferredAge, 7)
  }, [researchBooks, preferredAge])

  const showWinterShowcase = isWinterVacationActive && initialWinterBooks.length >= 7
  const showTopCaldecott = isCaldecottPinned && displayedCaldecottBooks.length >= 7
  const visibleDynamicCurations = displayedDynamicCurations.filter((c) => c.books.length >= 7)
  const showBottomCaldecott = !showTopCaldecott && displayedCaldecottBooks.length >= 7
  const showSummerSection = isSummerVacationActive && displayedSummerBooks.length >= 7
  const showResearchSection = displayedResearchBooks.length >= 7

  const sectionBgColors = resolveHomeSectionBgColors({
    showWinterShowcase,
    showTopCaldecott,
    dynamicCount: visibleDynamicCurations.length,
    showBottomCaldecott,
    showSummerSection,
    showResearchSection,
  })

  // 회원 탈퇴 팝업 상태
  const [isWithdrawnPopupOpen, setIsWithdrawnPopupOpen] = useState(false)
  const [logoutToastMessage, setLogoutToastMessage] = useState('')

  // 회원 탈퇴 후 랜딩 시 팝업 띄우기
  useEffect(() => {
    if (typeof window !== 'undefined') {
      if (sessionStorage.getItem('showWithdrawnPopup') === 'true') {
        setIsWithdrawnPopupOpen(true)
        sessionStorage.removeItem('showWithdrawnPopup')
      }
      if (sessionStorage.getItem('showLogoutToast') === 'true') {
        setLogoutToastMessage('로그아웃 되었습니다.')
        sessionStorage.removeItem('showLogoutToast')
      }
    }
  }, [])

  // 도서 연구회 책 로드 (초기 데이터 없으면 로드)
  useEffect(() => {
    if (researchBooks.length === 0) {
      getResearchCouncilBooks(7).then(setResearchBooks)
    }
  }, []) // researchBooks 의존성 제거

  // 여름방학 추천 도서 로드 (8/20까지만 활성화)
  useEffect(() => {
    if (isSummerVacationActive && summerBooks.length === 0) {
      getSummerBooks(7).then(setSummerBooks)
    }
  }, [isSummerVacationActive])

  return (
    <main className="min-h-screen bg-muted-bg">
      <header className="w-full h-14 sm:h-16 bg-white flex items-center justify-center px-6 sticky top-0 z-50 relative">
        {/* 로고 중앙 정렬 */}
        <h1 className="flex items-center justify-center">
          <button
            onClick={() => router.push('/')}
            className="relative inline-flex items-center justify-center cursor-pointer"
          >
            <img
              src="/logo.png"
              alt="책자리"
              className="h-8 sm:h-9 w-auto object-contain"
            />
          </button>
        </h1>

        {/* 도서관 선택 버튼 숨김 처리 */}
        {/* <LibrarySelector /> */}

        <div className="absolute right-6 top-1/2 -translate-y-1/2 flex items-center gap-3 md:gap-4">
          <Link
            href="/books"
            className="p-1 flex items-center justify-center group"
            aria-label="검색"
          >
            <Search className="w-6 h-6 text-gray-500 group-hover:text-gray-900 transition-colors" />
          </Link>
          {user ? (
            <button
              onClick={() => router.push('/my-page')}
              className="p-1 flex items-center justify-center group"
              aria-label="마이 페이지"
            >
              <UserAvatar user={user} size={24} className="text-gray-500" />
            </button>
          ) : (
            <button
              onClick={() => router.push('/auth/signup')}
              className="p-1 flex items-center justify-center group"
              aria-label="로그인"
            >
              <User className="w-6 h-6 text-gray-500 group-hover:text-gray-900 transition-colors" />
            </button>
          )}
        </div>
      </header>


      {/* 에디터 스포트라이트 롤링 캐러셀 배너 */}
      <SpotlightBanner />

      {/* 0. 2026 겨울방학 추천도서 학년별 탭 쇼케이스 (2026-12-15 ~ 2027-02-28 홈 첫 번째 섹션 고정) */}
      {showWinterShowcase && (
        <WinterVacationShowcase
          initialBooks={initialWinterBooks}
          bgColor={sectionBgColors.winter}
        />
      )}

      {/* 0-b. 칼데콧 수상작 최상단 승격 섹션 (2027-01-26 ~ 2027-02-01, 승격 시 하단 중복 숨김) */}
      {showTopCaldecott && (
        <CurationSection
          subtitle="미국 도서관 최고의 영예"
          title="칼데콧 수상작"
          books={displayedCaldecottBooks}
          href={getCurationMoreLink({ curation: 'caldecott' })}
          onViewMore={() => sendGAEvent('click_view_more', { section: 'caldecott' })}
          bgColor={sectionBgColors.topCaldecott}
          sectionTag="caldecott"
        />
      )}

      {/* 1. AI 주간 큐레이션 서가 */}
      {visibleDynamicCurations.map((curation, index) => (
        <CurationSection
          key={curation.tag}
          subtitle={curation.subtitle}
          title={curation.title}
          books={curation.books}
          href={getCurationMoreLink({ curation: curation.tag, age: preferredAge })}
          onViewMore={() => sendGAEvent('click_view_more', { section: curation.tag })}
          bgColor={sectionBgColors.dynamic[index]}
          sectionTag={curation.tag}
        />
      ))}

      {/* 2. 50+ 전문 테마 큐레이션 모음 (우리 아이 맞춤 그림책 처방전 쇼케이스) */}
      <ThemeCurationShowcase
        initialBooks={initialThemeBooks}
        preferredAge={preferredAge}
        bgColor={sectionBgColors.theme}
      />

      {/* 3. 📖 2022 개정 교과서 수록도서 쇼케이스 (학년별 가로 스크롤 탭) */}
      <TextbookCurationShowcase initialBooks={initialTextbookBooks} bgColor={sectionBgColors.textbook} />

      {/* 4. 칼데콧 수상작 섹션 (상단 승격 기간에는 중복 노출 방지) */}
      {showBottomCaldecott && (
        <CurationSection
          subtitle="미국 도서관 최고의 영예"
          title="칼데콧 수상작"
          books={displayedCaldecottBooks}
          href={getCurationMoreLink({ curation: 'caldecott' })}
          onViewMore={() => sendGAEvent('click_view_more', { section: 'caldecott' })}
          bgColor={sectionBgColors.bottomCaldecott}
          sectionTag="caldecott"
        />
      )}

      {/* 5. 2026 여름방학 추천도서 섹션 (시즌 조건부) */}
      {showSummerSection && (
        <CurationSection
          subtitle="교육청이 엄선한 학년별 필독서"
          title="여름방학 추천도서"
          books={displayedSummerBooks}
          href={getCurationMoreLink({ curation: 'summer-vacation' })}
          onViewMore={() => sendGAEvent('click_view_more', { section: 'summer_vacation' })}
          bgColor={sectionBgColors.summer}
          sectionTag="여름방학2026"
        />
      )}

      {/* 6. 어린이도서연구회 추천 섹션 */}
      {showResearchSection && (
        <CurationSection
          subtitle="전문가가 엄선한 필독서"
          title="어린이도서연구회 추천"
          books={displayedResearchBooks}
          href={getCurationMoreLink({ curation: 'research-council' })}
          onViewMore={() => sendGAEvent('click_view_more', { section: 'research_council' })}
          bgColor={sectionBgColors.research}
          sectionTag="어린이도서연구회"
        />
      )}

      {/* 디바이더 */}
      < div className="border-t border-gray-200" ></div >

      {/* 공지사항 섹션 */}
      <section className="py-6 px-4 bg-white">
        <div className="max-w-6xl mx-auto">
          <a
            href={latestNotice.url || "https://app.notion.com/p/2e4939f003ba807d9580c056baacf0fa?source=copy_link"}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-3 text-gray-700 hover:text-gray-900 transition-colors group"
          >
            <Bell className="w-5 h-5 text-brand-primary group-hover:text-brand-primary-hover transition-colors flex-shrink-0" />
            <span className="text-sm font-medium">{latestNotice.title || "서비스 공지사항"}</span>
          </a>
        </div>
      </section>

      <Footer />

      {/* 회원 탈퇴 완료 팝업 */}
      <ConfirmModal
        isOpen={isWithdrawnPopupOpen}
        onClose={() => setIsWithdrawnPopupOpen(false)}
        onConfirm={() => setIsWithdrawnPopupOpen(false)}
        title="회원 탈퇴 완료"
        description={
          <div className="text-gray-600 leading-relaxed text-center break-keep">
            회원 탈퇴가 완료되었습니다.<br />
            아이와 도서관 나들이가 생각날 때<br />
            언제든 다시 책자리를 찾아주세요.
          </div>
        }
        confirmLabel="확인"
        cancelLabel=""
        confirmVariant="primary"
      />

      {/* 하단 토스트 팝업 */}
      <Toast
        message={logoutToastMessage}
        isVisible={!!logoutToastMessage}
        onClose={() => setLogoutToastMessage('')}
      />
    </main >
  )
}
