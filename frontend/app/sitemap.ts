import { MetadataRoute } from 'next'
import { createClient } from '@/lib/supabase'
import { VALID_TAXONOMY } from '@/lib/constants/taxonomy'
import { SITE_URL } from '@/lib/constants/seo'

// 별도 정식 랜딩 경로(/caldecott, /collections/research-council)를 가진 슬러그는
// /collections/curation/{slug} 경로로 중복 노출되지 않도록 제외
const DEDICATED_ROUTE_SLUGS = new Set(['caldecott', 'research-council'])

function dedupeSitemapEntries(entries: MetadataRoute.Sitemap): MetadataRoute.Sitemap {
    const seen = new Set<string>()
    const deduped: MetadataRoute.Sitemap = []
    for (const entry of entries) {
        if (seen.has(entry.url)) continue
        seen.add(entry.url)
        deduped.push(entry)
    }
    return deduped
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const supabase = createClient()

    // Supabase 기본 1,000건 제한을 우회하여 실제 소장 도서 전체를 페이지네이션 조회
    const books: { id: number; updated_at: string | null }[] = []
    const seenBookIds = new Set<number>()
    const PAGE_SIZE = 1000
    let from = 0

    while (true) {
        const { data, error } = await supabase
            .from('childbook_items')
            .select('id, updated_at')
            .or('is_hidden.is.null,is_hidden.eq.false')
            .order('id', { ascending: true })
            .range(from, from + PAGE_SIZE - 1)

        if (error || !data || data.length === 0) break
        for (const row of data) {
            if (seenBookIds.has(row.id)) continue
            seenBookIds.add(row.id)
            books.push(row)
        }
        if (data.length < PAGE_SIZE) break
        from += PAGE_SIZE
    }

    const now = new Date()

    const routes: MetadataRoute.Sitemap = [
        { url: SITE_URL, lastModified: now, changeFrequency: 'daily', priority: 1 },
        { url: `${SITE_URL}/collections`, lastModified: now, changeFrequency: 'daily', priority: 0.95 },
        { url: `${SITE_URL}/intro`, lastModified: now, changeFrequency: 'monthly', priority: 0.8 },
        { url: `${SITE_URL}/collections/age/0-3`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
        { url: `${SITE_URL}/collections/age/4-7`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
        { url: `${SITE_URL}/collections/age/8-12`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
        { url: `${SITE_URL}/collections/age/teen`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
        { url: `${SITE_URL}/collections/research-council`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
        { url: `${SITE_URL}/caldecott`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
    ]

    // AI 큐레이션 및 특수 큐레이션 (VALID_TAXONOMY에 winter-vacation/summer-vacation/textbook 포함,
    // 별도 정식 경로 보유 슬러그 제외 및 중복 제거)
    const curationSlugs = Array.from(
        new Set(
            VALID_TAXONOMY.map((item) => item.slug).filter(
                (slug) => Boolean(slug) && !DEDICATED_ROUTE_SLUGS.has(slug)
            )
        )
    )
    curationSlugs.forEach((slug) => {
        routes.push({
            url: `${SITE_URL}/collections/curation/${encodeURIComponent(slug)}`,
            lastModified: now,
            changeFrequency: 'weekly',
            priority: 0.9,
        })
    })

    // 교과서 수록도서 학년별 상세 경로 (XML 표준 준수를 위해 &amp; 이스케이프 필수)
    const textbookGrades = ['초등1학년', '초등2학년', '초등3학년', '초등4학년', '초등5학년', '초등6학년']
    textbookGrades.forEach((grade) => {
        routes.push({
            url: `${SITE_URL}/books?curation=textbook&amp;tag=${encodeURIComponent(grade)}`,
            lastModified: now,
            changeFrequency: 'weekly',
            priority: 0.88,
        })
    })

    // Book detail pages
    books.forEach((book) => {
        routes.push({
            url: `${SITE_URL}/book/${book.id}`,
            lastModified: book.updated_at ? new Date(book.updated_at) : now,
            changeFrequency: 'weekly',
            priority: 0.8,
        })
    })

    return dedupeSitemapEntries(routes)
}
