'use client'
import { useState, useCallback, useEffect } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Share2 } from 'lucide-react'
import BookList from '@/components/BookList'
import SearchBar from '@/components/SearchBar'
import FilterBar from '@/components/FilterBar'
import IntegratedFilterModal from '@/components/IntegratedFilterModal'
import PageHeader from '@/components/PageHeader'
import Toast from '@/components/ui/Toast'
import { sendGAEvent } from '@/lib/analytics'
import { shareLink, buildBookListShareUrl, buildBookListShareTitle } from '@/lib/utils/share'

import { BooksResponse } from '@/lib/types'

interface AgeCollectionClientProps {
    age: string;
    initialPage?: BooksResponse;
}

const ageDisplayNames: Record<string, string> = {
    '0-3': '0~3세', '4-7': '4~7세', '8-12': '8~12세', '13+': '13세 이상', 'teen': '13세 이상'
}
const ageDescriptions: Record<string, string> = {
    '0-3': '영유아 발달에 꼭 맞는 그림책을 만나보세요',
    '4-7': '상상력과 언어 발달을 돕는 유아 그림책',
    '8-12': '독서 습관을 기르는 초등학생 필독서',
    'teen': '사고력을 키우는 청소년 권장도서'
}

export default function AgeCollectionClient({ age, initialPage }: AgeCollectionClientProps) {
    const router = useRouter()
    const searchParams = useSearchParams()
    const normalizedRouteAge = age === 'teen' ? '13+' : age
    const routeQuery = searchParams.get('q') || ''
    const rawSort = searchParams.get('sort')
    const routeSort: 'callno' | 'title' = rawSort === 'callno' ? 'callno' : 'title'

    const [searchQuery, setSearchQuery] = useState(routeQuery)
    const [selectedAge, setSelectedAge] = useState<string>(normalizedRouteAge)
    const [sortBy, setSortBy] = useState<'callno' | 'title'>(routeSort)
    const [isFilterModalOpen, setIsFilterModalOpen] = useState(false)
    const [toastMessage, setToastMessage] = useState('')

    useEffect(() => {
        setSelectedAge(normalizedRouteAge)
    }, [normalizedRouteAge])

    useEffect(() => {
        setSearchQuery(routeQuery)
        setSortBy(routeSort)
    }, [routeQuery, routeSort])

    const updateURL = useCallback((params: Record<string, string>) => {
        const nextParams = new URLSearchParams(window.location.search)
        Object.entries(params).forEach(([key, value]) => {
            if (value && value !== '전체' && value !== 'all') {
                nextParams.set(key, value)
            } else {
                nextParams.delete(key)
            }
        })
        const nextQuery = nextParams.toString()
        router.replace(nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname, { scroll: false })
    }, [router])

    const handleSearch = useCallback((query: string) => {
        if (query === searchQuery) return
        setSearchQuery(query)
        const trimmed = query.trim()
        if (trimmed && !/^[ㄱ-ㅎㅏ-ㅣ]+$/.test(trimmed)) {
            sendGAEvent('search', {
                search_term: trimmed,
                keyword: trimmed,
                age: selectedAge,
            })
        }
        updateURL({ q: query, sort: sortBy !== 'title' ? sortBy : '' })
    }, [searchQuery, selectedAge, sortBy, updateURL])

    // 탭 클릭 시 URL 이동 → 뒤로가기 UX 정상화 + GA 추적 정확도 향상
    const handleAgeChange = useCallback((newAge: string) => {
        setSelectedAge(newAge)
        sendGAEvent('filter_change', { type: 'age', value: newAge || 'all' })

        const extraParams = new URLSearchParams()
        if (searchQuery.trim()) extraParams.set('q', searchQuery.trim())
        if (sortBy !== 'title') extraParams.set('sort', sortBy)
        const qs = extraParams.toString()

        if (!newAge) {
            router.push(qs ? `/books?${qs}` : '/books')
            return
        }

        const urlAge = newAge === '13+' ? 'teen' : newAge
        if (urlAge !== age) {
            router.push(`/collections/age/${urlAge}${qs ? `?${qs}` : ''}`)
        }
    }, [age, router, searchQuery, sortBy])

    const handleSortChange = useCallback((sort: string) => {
        const nextSort: 'callno' | 'title' = sort === 'callno' ? 'callno' : 'title'
        setSortBy(nextSort)
        sendGAEvent('filter_change', { type: 'sort', value: nextSort })
        updateURL({ q: searchQuery, sort: nextSort !== 'title' ? nextSort : '' })
    }, [searchQuery, updateURL])

    const handleShareList = async () => {
        const pageTitle = `${ageDisplayNames[age] || selectedAge} 추천 도서`
        const shareUrl = buildBookListShareUrl({
            origin: window.location.origin,
            pathname: window.location.pathname,
            age: selectedAge || undefined,
            q: searchQuery || undefined,
            sort: sortBy,
            defaultSort: 'title',
        })
        const shareTitle = buildBookListShareTitle({
            baseTitle: pageTitle,
            age: selectedAge || undefined,
            q: searchQuery || undefined,
        })

        const result = await shareLink({ title: shareTitle, url: shareUrl })
        if (!result.completed) return

        if (result.method === 'clipboard') {
            setToastMessage('추천 리스트 링크가 복사되었습니다! 단톡방에 공유해 보세요.')
        }

        sendGAEvent('share_curation_list', {
            age_tag: selectedAge || undefined,
            search_term: searchQuery.trim() || undefined,
            sort: sortBy !== 'title' ? sortBy : undefined,
            curation_title: pageTitle,
            method: result.method,
        })
    }

    // 서버가 조회한 연령·검색·정렬 조건이 같을 때만 첫 페이지를 재사용한다.
    const currentInitialPage = selectedAge === normalizedRouteAge && !searchQuery && sortBy === 'title' ? initialPage : undefined;

    return (
        <div className="min-h-screen bg-[#F7F7F7]">
            <PageHeader title={`${ageDisplayNames[age]} 추천 도서`} showHome={true} />
            <div className="container mx-auto px-4 py-8 max-w-7xl">
                <div className="mb-4">
                    <SearchBar onSearch={handleSearch} initialQuery={searchQuery} />
                </div>
                <IntegratedFilterModal isOpen={isFilterModalOpen} onClose={() => setIsFilterModalOpen(false)}
                    selectedAge={selectedAge} selectedSort={sortBy} onAgeChange={handleAgeChange}
                    onSortChange={handleSortChange} />
                <BookList
                    searchQuery={searchQuery}
                    ageFilter={selectedAge}
                    sortFilter={sortBy}
                    initialPage={currentInitialPage}
                    filterBar={
                        <FilterBar
                            embedded={true}
                            selectedAge={selectedAge}
                            onAgeChange={handleAgeChange}
                            onFilterClick={() => setIsFilterModalOpen(true)}
                        />
                    }
                    toolbarRightSlot={
                        <button
                            type="button"
                            onClick={handleShareList}
                            className="w-9 h-9 flex items-center justify-center rounded-full bg-white text-gray-700 border border-gray-200/90 active:bg-gray-50 active:scale-95 transition-all cursor-pointer outline-none focus:outline-none"
                            aria-label="도서 리스트 공유하기"
                        >
                            <Share2 className="w-4 h-4" />
                        </button>
                    }
                />
            </div>
            <Toast
                message={toastMessage}
                isVisible={!!toastMessage}
                onClose={() => setToastMessage('')}
            />
        </div>
    )
}
