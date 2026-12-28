import BooksPageClient from "@/components/BooksPageClient";
import { Metadata } from 'next'
import { VALID_TAXONOMY, VALID_AI_TAGS } from '@/lib/constants/taxonomy'
import { Suspense } from 'react'
import { PageLoader } from '@/components/ui/PageLoader'

interface Props {
    searchParams: {
        age?: string;
        curation?: string;
        category?: string;
        q?: string;
        tag?: string;
        sort?: string;
        author?: string;
    }
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
    const { age: rawAge, curation: rawCuration, tag: rawTag, q } = searchParams
    const cleanCur = rawCuration ? decodeURIComponent(rawCuration).replace(/^#/, '').split(/[?&]/)[0].trim() : undefined
    const curation = cleanCur || undefined
    const age = rawAge ? decodeURIComponent(rawAge) : undefined
    const tag = rawTag ? decodeURIComponent(rawTag) : undefined

    let title = '내 주변 도서관 책 검색 및 상황별 맞춤 도서 큐레이션'
    let description = '아이 발달 맞춤형 그림책 큐레이션과 내 주변 도서관 실시간 책 검색을 한 번에! 도서관 대출 가능 여부와 청구기호 조회를 3초 만에 확인해 보세요.'
    let keywords = '주변 도서관 책 검색, 어린이 도서 추천, 아동 도서 검색, 도서 큐레이션, 어린이 정서 발달, 상황별 그림책, 도서 대출 확인'

    const matchedTaxonomy = VALID_TAXONOMY.find(item => item.tag === curation || item.slug === curation);

    if (curation === 'winter-vacation' || curation === '겨울방학' || curation === '겨울방학2026') {
        title = '2026 겨울방학 추천도서 목록 (서울시교육청 권장도서) & 도서관 대출'
        description = '서울특별시교육청어린이도서관이 엄선한 유아·초등 학년별 2026 겨울방학 권장도서 40선! 내 주변 도서관 실시간 대출 가능 상태와 청구기호를 3초 만에 확인해 보세요.'
        keywords = '2026 겨울방학 추천도서, 서울시교육청 겨울방학 권장도서, 초등 겨울방학 필독서, 유아 겨울방학 그림책, 학년별 추천 도서, 도서관 대출, 책자리'
    } else if (curation === 'summer-vacation' || curation === '여름방학' || curation === '여름방학2026') {
        title = '2026 여름방학 사서 추천도서 목록 & 도서관 대출'
        description = '여름방학 독서 걱정 끝! 교육청과 현직 사서가 엄선한 초등/유아 학년별 여름방학 필수 도서 목록을 확인하고, 내 주변 도서관에서 바로 대출하거나 소장 상태를 조회해 보세요.'
        keywords = '여름방학 추천도서, 초등 여름방학 필독서, 사서 추천 도서 목록, 방학 독서록 쓰기 좋은 책, 학년별 권장 도서, 책자리'
    } else if (curation === 'research-council' || curation === '어린이도서연구회') {
        title = "전문가가 보증하는 '찐' 필독서 모음 | 어린이도서연구회 추천도서"
        description = '엄마표 독서 고민 끝! 어린이 도서 연구회가 엄선한 필독서를 도서관에서 바로 대출하세요. 전문가 추천 베스트 어린이 책 리스트를 지금 확인하세요.'
        keywords = '어린이 도서 연구회, 전문가 추천 도서, 사서 추천, 어린이 필독서, 베스트 어린이 책, 권장도서'
    } else if (curation === 'caldecott') {
        title = "2000-2026 칼데콧 수상작 | 세계 최고의 어린이 그림책 리스트"
        description = '2000년부터 2026년까지 칼데콧 메달을 수상한 세계 최고의 어린이 그림책 목록입니다. 전국 도서관 소장 여부와 실시간 대출 정보를 확인하고 바로 읽혀보세요.'
        keywords = '칼데콧상, Caldecott Medal, 어린이 그림책, 수상작, 추천 도서, 전국 도서관 대출, 그림책 노벨상'
    } else if (curation === 'textbook' || curation === '교과서수록') {
        if (tag && (tag.includes('초등') || tag.includes('학년'))) {
            title = `${tag} 국어 교과서 수록도서 목록 & 도서관 대출`
            description = `초등학교 ${tag} 국어 교과서에 실제로 실린 필독서 목록! 내 주변 도서관 실시간 소장 상태와 대출 여부, 청구기호를 즉시 확인하세요.`
            keywords = `${tag} 교과서 수록도서, ${tag} 국어 교과서 책, 초등 교과서 수록도서, 초등 필독서, 주변 도서관 책 검색, 도서관 대출, 책자리`
        } else {
            title = '초등 국어 교과서 수록도서 (1~6학년 전학년) & 도서관 대출'
            description = '초등학교 국어 교과서에 실제로 실린 1학년부터 6학년까지의 전학년 교과서 수록도서 및 필독서 목록! 내 주변 도서관 실시간 소장 및 대출 가능 여부를 확인하세요.'
            keywords = '초등 교과서 수록도서, 교과서 수록 도서, 초등 국어 교과서 책, 초등학교 교과서 수록도서, 초등 필독서, 도서관 대출, 책자리'
        }
    } else if (matchedTaxonomy) {
        title = `${matchedTaxonomy.subtitle} | ${matchedTaxonomy.title}`
        description = `"${matchedTaxonomy.subtitle}" 우리 아이의 마음과 정서에 꼭 맞는 '${matchedTaxonomy.tag}' 엄선 그림책 리스트! 주변 도서관 소장 상태, 대출 정보 및 교보문고 바로 구매 링크를 만나보세요.`
        keywords = `${matchedTaxonomy.tag}, ${matchedTaxonomy.title}, 그림책 큐레이션, 그림책 추천, 어린이 도서, 책자리, 부모 필독서, 정서 발달`
    } else if (age) {
        // 다양한 연령대 입력(예: 0-3, 0-2세, 3-4세, 4-7, 5-7세 등)을 지원하기 위해 정규화
        const ageClean = age.replace(/\s+/g, '');
        if (ageClean === '0-3' || ageClean === '0-2세' || ageClean.includes('0세') || ageClean.includes('1세') || ageClean.includes('2세') || ageClean.includes('3세')) {
            title = '0~3세 영유아 그림책 추천, 신체 발달과 감각 자극 맞춤 단권'
            description = '전집 고민 그만! 0세, 1세, 2세, 3세 우리 아기 신체 발달과 감각 자극에 딱 맞는 연령별 추천 그림책 리스트를 지금 만나보세요.'
            keywords = '3세 그림책, 3세 책 추천 단권, 0-3세 추천 도서, 영유아 그림책, 아기2살 책종류, 3-4개월 아기 책추천'
        } else if (ageClean === '4-7' || ageClean === '3-4세' || ageClean === '5-7세' || ageClean.includes('4세') || ageClean.includes('5세') || ageClean.includes('6세') || ageClean.includes('7세') || ageClean.includes('유치원')) {
            title = '7세 책 추천 리스트, 전집 대신 상황별 맞춤 단권으로!'
            description = '초등 입학 전, 어떤 책을 읽혀야 할지 막막하신가요? 7세 발달 단계와 사서가 엄선한 실패 없는 단권 도서 리스트를 3초 만에 확인하고 도서관 대출 여부까지 즉시 조회하세요.'
            keywords = '7세 책 추천 리스트, 유치원생 필독도서, 유치원생 책 추천, 7세 추천도서 그림책, 7세 동화책 추천순, 도서관 책 소장 검색'
        } else if (ageClean === '8-12' || ageClean === '8-13세' || ageClean.includes('8세') || ageClean.includes('9세') || ageClean.includes('10세') || ageClean.includes('11세') || ageClean.includes('12세') || ageClean.includes('초등')) {
            title = '8~12세 초등 필독서 추천, 아이의 문해력과 자존감을 키우는 책'
            description = '초등학생 자녀의 어휘력과 자존감, 정서 발달을 키워줄 상황별 필독 동화책 목록! 전국 도서관 대출 가능 상태와 교보문고 바로 구매를 확인하세요.'
            keywords = '8세 스테디셀러 동화, 초등학생 필독서, 초등 추천 도서, 학년별 권장도서, 사서 추천'
        } else {
            title = `우리 아이 나이에 딱! ${age} 맞춤 도서`
            description = `우리 아이 ${age} 연령대 발달 단계와 정서적 필요에 딱 맞춘 추천 그림책과 동화책 리스트! 내 주변 도서관 대출 여부와 교보 구매까지 즉시 연결해 드립니다.`
            keywords = `${age} 추천 도서, 어린이 책 추천, 학년별 권장도서, 책자리`
        }
    } else if (q) {
        title = `"${q}" 내 주변 도서관 책 검색 및 실시간 대출 조회`
        description = `도서관 가기 전 헛걸음 방지! "${q}" 도서의 내 주변 도서관 책 검색, 실시간 대출 상태와 청구기호를 3초 만에 바로 확인하세요.`
        keywords = `${q}, 주변 도서관 책 검색, 도서 검색, 어린이 도서 큐레이션, 도서 대출 확인, 책자리`
    }

    const fullTitle = `${title} | 책자리`

    // Generate canonical URL: 알려진 큐레이션은 정식 랜딩 경로로 정규화하여 중복 색인 방지
    const searchEntries = Object.entries(searchParams).filter(([_, v]) => v !== undefined) as [string, string][]
    const params = new URLSearchParams(searchEntries).toString()
    let canonicalUrl = params ? `/books?${params}` : '/books'
    if (curation && !tag && !q) {
        if (curation === 'caldecott') {
            canonicalUrl = '/caldecott'
        } else if (curation === 'research-council' || curation === '어린이도서연구회') {
            canonicalUrl = '/collections/research-council'
        } else if (curation === 'winter-vacation' || curation === '겨울방학' || curation === '겨울방학2026') {
            canonicalUrl = '/collections/curation/winter-vacation'
        } else if (curation === 'summer-vacation' || curation === '여름방학' || curation === '여름방학2026') {
            canonicalUrl = '/collections/curation/summer-vacation'
        } else if (curation === 'textbook' || curation === '교과서수록') {
            canonicalUrl = '/collections/curation/textbook'
        } else if (matchedTaxonomy) {
            canonicalUrl = `/collections/curation/${encodeURIComponent(matchedTaxonomy.slug)}`
        }
    }

    const shouldIndex = !q

    return {
        metadataBase: new URL('https://checkjari.com'),
        title,
        description,
        keywords,
        authors: [{ name: '책자리' }],
        alternates: {
            canonical: canonicalUrl
        },
        openGraph: {
            title: fullTitle,
            description,
            type: 'website',
            siteName: '책자리',
            locale: 'ko_KR',
            url: `https://checkjari.com${canonicalUrl}`,
            images: [
                {
                    url: '/logo.png',
                    width: 512,
                    height: 512,
                    alt: fullTitle
                }
            ]
        },
        twitter: {
            card: 'summary_large_image',
            title: fullTitle,
            description,
            images: ['/logo.png']
        },
        robots: {
            index: shouldIndex,
            follow: true,
            googleBot: {
                index: shouldIndex,
                follow: true
            }
        }
    }
}

import { createClient } from '@/lib/supabase'
import { getBooksFromServer } from '@/lib/books-api-server'
import { getAvailableAgesForCuration } from '@/lib/home-api'
import { BooksResponse } from '@/lib/types'
import { cleanCurationTag } from '@/lib/utils/curation-filter'
import { permanentRedirect } from 'next/navigation'
import { buildWinterVacationRedirectUrl } from '@/lib/utils/curation-link'

export const dynamic = 'force-dynamic';

const SPECIAL_CURATIONS = [
    'winter-vacation', '겨울방학', '겨울방학2026',
    'summer-vacation', '여름방학', '여름방학2026',
    'research-council', '어린이도서연구회',
    'caldecott', 'textbook', '교과서수록',
];

function safeDecodeParam(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

export default async function BooksPage({ searchParams }: Props) {
    const winterRedirectUrl = buildWinterVacationRedirectUrl(searchParams)
    if (winterRedirectUrl) {
        permanentRedirect(winterRedirectUrl)
    }

    const { curation: rawCuration, tag: rawTag, age: rawAge, sort: rawSort, q: rawQ, author: rawAuthor } = searchParams
    const decodedCuration = rawCuration ? safeDecodeParam(rawCuration) : undefined
    const hasPollutedCuration = Boolean(decodedCuration && (decodedCuration.includes('?') || decodedCuration.includes('&')))
    const curation = decodedCuration && !hasPollutedCuration ? cleanCurationTag(decodedCuration) : undefined
    const decodedTag = rawTag ? safeDecodeParam(rawTag) : undefined
    const normalizedTag = (() => {
        if (!decodedTag || decodedTag === 'all') return undefined
        const match = decodedTag.match(/초등\s*(\d)학년|초등학교\s*(\d)학년|(\d)학년/)
        if (match) {
            const num = match[1] || match[2] || match[3]
            return `초등${num}학년`
        }
        return decodedTag
    })()
    const decodedAge = rawAge ? safeDecodeParam(rawAge) : undefined
    const normalizedAge = decodedAge === 'teen' ? '13+' : (decodedAge === 'all' ? undefined : decodedAge)
    const hasSearchOrAuthor = Boolean(rawQ?.trim() || rawAuthor?.trim())

    let jsonLd = null;
    let initialPage: BooksResponse | undefined = undefined;
    let initialAvailableAges: string[] | undefined = undefined;

    const searchEntries = Object.entries(searchParams).filter(([_, v]) => v !== undefined) as [string, string][]
    const queryString = new URLSearchParams(searchEntries).toString()
    const pageKey = queryString || 'default'

    // curation 값이 있고 알려진 큐레이션 태그인 경우 서버에서 1페이지를 조회해 JSON-LD와 초기 목록을 함께 제공 (클라이언트 이중 조회 방지)
    const isKnownCuration = Boolean(
        curation && (SPECIAL_CURATIONS.includes(curation) || VALID_AI_TAGS.includes(curation))
    );
    const isTextbook = curation === 'textbook' || curation === '교과서수록';
    const defaultSort = curation && !SPECIAL_CURATIONS.includes(curation) ? 'confidence_score_desc' : 'title';
    const resolvedSort = rawSort || defaultSort;

    if (curation && isKnownCuration && !hasSearchOrAuthor) {
        const supabase = createClient()
        try {
            const [booksPage, availableAges] = await Promise.all([
                getBooksFromServer({
                    page: 1,
                    limit: 24,
                    filters: {
                        curation,
                        age: normalizedAge,
                        tag: normalizedTag,
                        sort: resolvedSort,
                    },
                    client: supabase,
                }),
                isTextbook
                    ? Promise.resolve(undefined)
                    : getAvailableAgesForCuration(curation, supabase),
            ])
            initialPage = booksPage
            initialAvailableAges = availableAges

            if (booksPage.data.length > 0) {
                jsonLd = {
                    '@context': 'https://schema.org',
                    '@type': 'ItemList',
                    name: `${curation} 도서 목록 - 책자리`,
                    description: `${curation} 관련 도서 및 그림책 목록`,
                    url: `https://checkjari.com/books${queryString ? `?${queryString}` : ''}`,
                    numberOfItems: booksPage.total,
                    itemListElement: booksPage.data.slice(0, 10).map((book, index) => ({
                        '@type': 'ListItem',
                        position: index + 1,
                        item: {
                            '@type': 'Book',
                            name: book.title,
                            author: {
                                '@type': 'Person',
                                name: book.author || '저자 미상',
                            },
                            isbn: book.isbn || '',
                            image: book.image_url || '',
                            url: `https://checkjari.com/book/${book.id}`,
                        },
                    })),
                }
            }
        } catch (err) {
            console.error('Error fetching initial books for /books:', err)
        }
    }

    const canReuseInitialPage = Boolean(initialPage && resolvedSort !== 'callno' && resolvedSort !== 'pangyo_callno')

    return (
        <>
            {jsonLd && (
                <script
                    type="application/ld+json"
                    dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
                />
            )}
            <Suspense fallback={<PageLoader />}>
                <BooksPageClient
                    key={pageKey}
                    initialPage={canReuseInitialPage ? initialPage : undefined}
                    initialSort={canReuseInitialPage ? resolvedSort : undefined}
                    initialCuration={canReuseInitialPage ? curation : undefined}
                    initialAge={canReuseInitialPage ? normalizedAge : undefined}
                    initialTag={canReuseInitialPage ? normalizedTag : undefined}
                    initialAvailableAges={initialAvailableAges}
                />
            </Suspense>
        </>
    );
}
