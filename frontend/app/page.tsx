import { Metadata } from 'next'
import HomePageClient from '@/components/HomePageClient'
import { getResearchCouncilBooks, getBooksByTag, getSummerBooks, getAllWinterBooks, getTextbookBooks } from '@/lib/home-api'
import { getCaldecottBooks } from '@/lib/caldecott-api'
import { createClient } from '@/lib/supabase'
import { ALL_TAXONOMY, CurationTag } from '@/lib/constants/taxonomy'
import weeklySchedule from '../shared/weekly_schedule.json'

import { isSummerCurationActive, isWinterVacationCurationActive, isChristmasCurationActive, isNewYearCurationActive } from '@/lib/utils/curation-filter'
import { createDefaultOgImage, DEFAULT_OG_IMAGE_PATH } from '@/lib/constants/seo'

export const revalidate = 3600; // 1시간 주기 ISR 캐시 활성화

export const metadata: Metadata = {
  metadataBase: new URL("https://checkjari.com"),
  alternates: { canonical: '/' },
  title: "내 주변 도서관 책 검색 & 그림책 대출 가능 여부 3초 조회",
  description: "도서관 가기 전 헛걸음 방지! 내 주변 도서관의 책 검색, 실시간 대출 가능 상태와 청구기호를 3초 만에 조회하세요. 연령 및 정서 발달에 딱 맞는 그림책 큐레이션도 제공합니다.",
  keywords: "어린이 도서 추천, 유아 그림책 큐레이션, 초등 필독서, 칼데콧 수상작, 어린이도서연구회, 연령별 추천도서, 책자리, 어린이 정서 교육, 아이 감정 발달, 상황별 그림책, 주변 도서관 책 검색, 도서관 대출",
  authors: [{ name: "책자리" }],
  openGraph: {
    title: "내 주변 도서관 책 검색 & 그림책 대출 가능 여부 3초 조회 | 책자리",
    description: "도서관 가기 전 헛걸음 방지! 내 주변 도서관의 책 검색, 실시간 대출 가능 상태와 청구기호를 3초 만에 조회하세요. 연령 및 정서 발달에 딱 맞는 그림책 큐레이션도 제공합니다.",
    url: "https://checkjari.com",
    siteName: "책자리",
    locale: "ko_KR",
    type: "website",
    images: [createDefaultOgImage()],
  },
  twitter: {
    card: "summary_large_image",
    title: "내 주변 도서관 책 검색 & 그림책 대출 가능 여부 3초 조회 | 책자리",
    description: "도서관 가기 전 헛걸음 방지! 내 주변 도서관의 책 검색, 실시간 대출 가능 상태와 청구기호를 3초 만에 조회하세요. 연령 및 정서 발달에 딱 맞는 그림책 큐레이션도 제공합니다.",
    images: [DEFAULT_OG_IMAGE_PATH],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
    },
  },
};

export default async function HomePage() {
  const supabase = createClient()

  // KST (UTC+9) 날짜 구하기
  const now = new Date()
  const kstOffset = 9 * 60 * 60 * 1000
  const kstNow = new Date(now.getTime() + kstOffset)
  const dateStr = kstNow.toISOString().split('T')[0] // "YYYY-MM-DD"

  let selectedTags: CurationTag[];
  const matched = weeklySchedule.find(item => dateStr >= item.start && dateStr <= item.end);
  if (matched) {
    selectedTags = matched.curations as any[];
  } else {
    // 14일(2주) 단위 시드 계산 (UTC Unix timestamp 기반 일수 계산으로 백엔드와 100% 동기화)
    const daysSinceEpoch = Math.floor(now.getTime() / (1000 * 60 * 60 * 24))
    const seed = Math.floor(daysSinceEpoch / 14)

    // LCG(선형합동법) 기반 시드 난수 생성기
    let lcgState = (seed * 1664525 + 1013904223) & 0xffffffff
    const seededRandom = () => {
      lcgState = (lcgState * 1664525 + 1013904223) & 0xffffffff
      return (lcgState >>> 0) / 0x100000000
    }

    // 이미 검증된 weeklySchedule 세트 중 하나를 대칭적으로 선택 (FE/BE 100% 정합성 및 가용성 보장)
    const targetIdx = Math.floor(seededRandom() * weeklySchedule.length)
    const safeIdx = Math.max(0, Math.min(targetIdx, weeklySchedule.length - 1))
    selectedTags = weeklySchedule[safeIdx].curations as any[]
  }

  // 2026년 12월 25일(KST)까지 크리스마스 테마를 홈 첫 번째 섹션에 고정 배치 (중복 제거)
  if (isChristmasCurationActive(now)) {
    const christmasTag = ALL_TAXONOMY.find(t => t.tag === '크리스마스')
    if (christmasTag) {
      selectedTags = [christmasTag, ...selectedTags.filter(t => t.tag !== '크리스마스')]
    }
  } else if (isNewYearCurationActive(now)) {
    // 2026년 12월 26일 ~ 2027년 1월 31일(KST)까지 새해 테마를 홈 첫 번째 섹션에 고정 배치 (중복 제거)
    const newYearTag = ALL_TAXONOMY.find(t => t.tag === '새해')
    if (newYearTag) {
      selectedTags = [newYearTag, ...selectedTags.filter(t => t.tag !== '새해')]
    }
  }

  // 서버 사이드 병렬 데이터 페칭 (홈 화면에서는 도서관 소장 정보 조인을 생략하여 TTFB 단축)
  // 클라이언트에서 유저의 선호 연령대에 맞춰 우선 재정렬할 수 있도록 서가별로 14권씩 페칭합니다.
  const [researchBooks, caldecottBooks, summerBooks, winterBooks, textbookBooks, themeBooks, ...dynamicBooks] = await Promise.all([
    getResearchCouncilBooks(14, supabase, false, true),
    getCaldecottBooks(supabase, false, true),
    isSummerCurationActive(now) ? getSummerBooks(14, supabase, false, true) : Promise.resolve([]),
    isWinterVacationCurationActive(now) ? getAllWinterBooks(supabase, false, true) : Promise.resolve([]),
    getTextbookBooks(undefined, 6, supabase, false, true),
    getBooksByTag('환경보호', 14, supabase, false, true),
    ...selectedTags.map(t => getBooksByTag(t.tag, 14, supabase, false, true))
  ])

  // HomePageClient에 전달할 동적 큐레이션 데이터 구성
  const dynamicCurations = selectedTags.map((tag, index) => ({
    subtitle: tag.subtitle,
    title: tag.title,
    tag: tag.tag,
    books: dynamicBooks[index]
  }))

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': 'https://checkjari.com/#website',
        url: 'https://checkjari.com',
        name: '책자리',
        description: '내 주변 도서관 책 검색 및 연령별 그림책 큐레이션 서비스',
        inLanguage: 'ko-KR',
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: 'https://checkjari.com/books?q={search_term_string}',
          },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'Organization',
        '@id': 'https://checkjari.com/#organization',
        name: '책자리',
        url: 'https://checkjari.com',
        logo: {
          '@type': 'ImageObject',
          url: 'https://checkjari.com/logo.png',
          width: 322,
          height: 135,
        },
        sameAs: [
          'https://www.threads.net/@checkjari',
        ],
      },
    ],
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <HomePageClient
        initialCaldecottBooks={caldecottBooks.slice(0, 7)}
        initialResearchBooks={researchBooks}
        initialSummerBooks={summerBooks}
        initialWinterBooks={winterBooks}
        initialTextbookBooks={textbookBooks}
        initialThemeBooks={themeBooks}
        dynamicCurations={dynamicCurations}
      />
    </>
  )
}
