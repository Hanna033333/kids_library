import { MetadataRoute } from 'next'
import { createClient } from '@/lib/supabase'
import { VALID_TAXONOMY } from '@/lib/constants/taxonomy'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const supabase = createClient()

    // Supabase 기본 1,000건 제한을 우회하여 실제 소장 도서 전체를 페이지네이션 조회
    const books: { id: number; updated_at: string | null }[] = []
    const PAGE_SIZE = 1000
    let from = 0

    while (true) {
        const { data, error } = await supabase
            .from('childbook_items')
            .select('id, updated_at')
            .or('is_hidden.is.null,is_hidden.eq.false')
            .not('pangyo_callno', 'is', null)
            .neq('pangyo_callno', '없음')
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1)

        if (error || !data || data.length === 0) break
        books.push(...data)
        if (data.length < PAGE_SIZE) break
        from += PAGE_SIZE
    }

    const baseUrl = 'https://checkjari.com'

    const routes: MetadataRoute.Sitemap = [
        { url: baseUrl, lastModified: new Date(), changeFrequency: 'daily', priority: 1 },
        { url: `${baseUrl}/collections`, lastModified: new Date(), changeFrequency: 'daily', priority: 0.95 },
        // { url: `${baseUrl}/books?curation=winter-vacation`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/collections/age/0-3`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/collections/age/4-7`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/collections/age/8-12`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/collections/age/teen`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/collections/research-council`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 },
        { url: `${baseUrl}/caldecott`, lastModified: new Date(), changeFrequency: 'weekly', priority: 0.9 }
    ]

    // AI curation tags (Canonical semantic path parameter style — force-dynamic /books?curation=... 중복 제거)
    VALID_TAXONOMY.forEach((item) => {
        routes.push({
            url: `${baseUrl}/collections/curation/${encodeURIComponent(item.slug)}`,
            lastModified: new Date(),
            changeFrequency: 'weekly',
            priority: 0.9,
        })
    })

    // Additional specific curations (research-council, caldecott는 전용 경로와 중복되므로 제외)
    const specialCurations = ['winter-vacation', 'summer-vacation', 'textbook']
    specialCurations.forEach((curation) => {
        routes.push({
            url: `${baseUrl}/collections/curation/${encodeURIComponent(curation)}`,
            lastModified: new Date(),
            changeFrequency: 'weekly',
            priority: 0.9,
        })
    })

    // 교과서 수록도서 학년별 상세 경로 (XML 표준 준수를 위해 &amp; 이스케이프 필수)
    const textbookGrades = ['초등1학년', '초등2학년', '초등3학년', '초등4학년', '초등5학년', '초등6학년']
    textbookGrades.forEach((grade) => {
        routes.push({
            url: `${baseUrl}/books?curation=textbook&amp;tag=${encodeURIComponent(grade)}`,
            lastModified: new Date(),
            changeFrequency: 'weekly',
            priority: 0.88,
        })
    })

    // Book detail pages
    if (books) {
        books.forEach((book) => {
            routes.push({
                url: `${baseUrl}/book/${book.id}`,
                lastModified: book.updated_at ? new Date(book.updated_at) : new Date(),
                changeFrequency: 'weekly',
                priority: 0.8,
            })
        })
    }

    return routes
}
