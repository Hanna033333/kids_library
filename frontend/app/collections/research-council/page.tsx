import { Metadata } from 'next'
import { Suspense } from 'react'
import { PageLoader } from '@/components/ui/PageLoader'
import ResearchCouncilClient from './ResearchCouncilClient'
import { createClient } from '@/lib/supabase'
import { getResearchCouncilBooks } from '@/lib/home-api'
import { createDefaultOgImage, DEFAULT_OG_IMAGE_PATH } from '@/lib/constants/seo'

export const metadata: Metadata = {
    metadataBase: new URL("https://checkjari.com"),
    alternates: { canonical: "/collections/research-council" },
    title: "어린이 도서 연구회 추천 도서 | 전문가 선정 필독서",
    description: "어린이 도서 전문가가 엄선한 필독서! 믿고 보는 사서 추천 도서를 도서관에서 바로 대출하세요. 검증된 베스트 어린이 책 리스트를 지금 확인하세요.",
    keywords: "어린이 도서 연구회, 사서 추천 도서, 전문가 추천, 어린이 필독서, 베스트 어린이 책, 권장도서, 인기 어린이 도서",
    authors: [{ name: "책자리" }],
    openGraph: {
        title: "어린이 도서 연구회 추천 도서 | 전문가 선정 필독서",
        description: "어린이 도서 전문가가 엄선한 필독서! 믿고 보는 사서 추천 도서를 도서관에서 바로 대출하세요.",
        url: "https://checkjari.com/collections/research-council",
        siteName: "책자리",
        locale: "ko_KR",
        type: "website",
        images: [createDefaultOgImage("어린이 도서 연구회 추천 도서 - 책자리")]
    },
    twitter: {
        card: "summary_large_image",
        title: "어린이 도서 연구회 추천 도서 | 전문가 선정 필독서",
        description: "어린이 도서 전문가가 엄선한 필독서! 믿고 보는 사서 추천 도서를 도서관에서 바로 대출하세요.",
        images: [DEFAULT_OG_IMAGE_PATH]
    },
    robots: { index: true, follow: true, googleBot: { index: true, follow: true } }
}

export const revalidate = 86400

export default async function ResearchCouncilPage() {
    const supabase = createClient()
    const books = await getResearchCouncilBooks(20, supabase, false, true)

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: '어린이 도서 연구회 추천 도서 - 책자리',
        description: '어린이 도서 전문가가 엄선한 믿고 보는 필독서 리스트',
        url: 'https://checkjari.com/collections/research-council',
        numberOfItems: books.length,
        itemListElement: books.slice(0, 10).map((book: any, index: number) => ({
            '@type': 'ListItem',
            position: index + 1,
            item: {
                '@type': 'Book',
                name: book.title,
                ...(book.author ? { author: { '@type': 'Person', name: book.author } } : {}),
                ...(book.isbn ? { isbn: book.isbn } : {}),
                ...(book.image_url ? { image: book.image_url } : {}),
                url: `https://checkjari.com/book/${book.id}`,
            },
        })),
    }

    return (
        <>
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
            />
            <Suspense fallback={<PageLoader />}>
                <ResearchCouncilClient />
            </Suspense>
        </>
    )
}
