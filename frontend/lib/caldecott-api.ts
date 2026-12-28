import { createClient } from './supabase'
import { Book } from './types'
import { SupabaseClient } from '@supabase/supabase-js'
import { prioritizeRecentCaldecottBooks } from './utils/curation-filter'

/**
 * 칼데콧 수상작 가져오기 (2000-2027)
 * curation_tag = 'caldecott'인 도서 조회 (최신 연도 수상작 최우선 + 기존 수상작 제목 ㄱㄴㄷ 순)
 */
export async function getCaldecottBooks(client?: SupabaseClient, includeLibraryInfo: boolean = false, failOnError: boolean = false): Promise<Book[]> {
    const supabase = client || createClient()

    const selectFields = includeLibraryInfo
        ? 'id, title, author, publisher, category, age, image_url, isbn, curation_tag, created_at, library_info:book_library_info(library_name, callno)'
        : 'id, title, author, publisher, category, age, image_url, isbn, curation_tag, created_at';

    const { data, error } = await supabase
        .from('childbook_items')
        .select(selectFields)
        .ilike('curation_tag', '%caldecott%')
        .or('is_hidden.is.null,is_hidden.eq.false')
        .not('image_url', 'is', null)
        .neq('image_url', '')
        .not('image_url', 'ilike', '%noimg%')
        .order('title', { ascending: true })

    if (error) {
        console.error('Error fetching Caldecott books:', error)
        if (failOnError) {
            throw new Error(`Error fetching Caldecott books: ${error.message}`)
        }
        return []
    }

    return prioritizeRecentCaldecottBooks(((data as any) || []) as Book[])
}
