import { Metadata } from 'next'
import { getCaldecottBooks } from '@/lib/caldecott-api'
import { createClient } from '@/lib/supabase'
import PageHeader from '@/components/PageHeader'
import CaldecottClient from './CaldecottClient'
import { getHighResImageUrl } from '@/lib/utils/image'
import { createDefaultOgImage, DEFAULT_OG_IMAGE_PATH } from '@/lib/constants/seo'

export const revalidate = 86400

export const metadata: Metadata = {
    metadataBase: new URL("https://checkjari.com"),
    alternates: { canonical: '/caldecott' },
    title: "칼데콧 수상작 (2000-2026)",
    description: "2000년부터 2026년까지 칼데콧 메달을 수상한 세계 최고의 어린이 그림책 목록입니다. 내 주변 전국 공공도서관 대출 가능 여부와 청구기호를 3초 만에 확인하세요.",
    keywords: "칼데콧상, Caldecott Medal, 어린이 그림책, 수상작, 추천 도서, 전국 도서관 대출, 주변 도서관 책 검색",
    openGraph: {
        title: "칼데콧 수상작 (2000-2026) - 책자리",
        description: "2000년부터 2026년까지 칼데콧 메달을 수상한 세계 최고의 어린이 그림책 목록입니다.",
        url: "https://checkjari.com/caldecott",
        siteName: "책자리",
        locale: "ko_KR",
        type: "website",
        images: [createDefaultOgImage("책자리 - 칼데콧 수상작")],
    },
    twitter: {
        card: "summary_large_image",
        title: "칼데콧 수상작 (2000-2026) - 책자리",
        description: "2000년부터 2026년까지 칼데콧 메달을 수상한 세계 최고의 어린이 그림책 목록입니다.",
        images: [DEFAULT_OG_IMAGE_PATH],
    },
};

export default async function CaldecottPage() {
    const supabase = createClient()
    const books = await getCaldecottBooks(supabase)

    const jsonLd = {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        itemListElement: books.map((book, index) => ({
            '@type': 'ListItem',
            position: index + 1,
            item: {
                '@type': 'Book',
                name: book.title,
                author: {
                    '@type': 'Person',
                    name: book.author,
                },
                isbn: book.isbn,
                image: getHighResImageUrl(book.image_url),
                url: `https://checkjari.com/book/${book.id}`,
            },
        })),
    }

    return (
        <div className="min-h-screen bg-[#F7F7F7]">
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
            />
            <PageHeader title="칼데콧 수상작" showHome={true} />

            <div className="max-w-7xl mx-auto px-4 py-8">
                <div className="text-center mb-8">
                    <p className="text-gray-500 text-sm">
                        2000년대이후 칼데콧 메달 수상작 &middot; 총 {books.length}권
                    </p>
                </div>

                {/* Books Grid */}
                <CaldecottClient books={books} />

                {/* Info Section */}
                <div className="mt-16 bg-white rounded-lg shadow-sm p-8 border border-gray-200">
                    <h2 className="text-2xl font-bold text-gray-900 mb-4">
                        칼데콧 메달이란?
                    </h2>
                    <p className="text-gray-700 leading-relaxed mb-4">
                        칼데콧 메달(Caldecott Medal)은 미국도서관협회(ALA)에서 매년 전년도에 출판된
                        가장 뛰어난 미국 어린이 그림책의 일러스트레이터에게 수여하는 상입니다.
                    </p>
                    <p className="text-gray-700 leading-relaxed">
                        1938년부터 시작된 이 상은 뉴베리상(Newbery Medal)과 함께 미국에서 가장 권위 있는
                        아동 문학상으로 인정받고 있습니다.
                    </p>
                </div>
            </div>
        </div>
    )
}
