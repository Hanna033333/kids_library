'use client'
import { useEffect, useState, useCallback, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { Share2 } from 'lucide-react'
import BookList from '@/components/BookList'
import SearchBar from '@/components/SearchBar'
import FilterBar from '@/components/FilterBar'
import IntegratedFilterModal from '@/components/IntegratedFilterModal'
import PageHeader from '@/components/PageHeader'
import Toast from '@/components/ui/Toast'
import { useAuth } from '@/context/AuthContext'
import { sendGAEvent } from '@/lib/analytics'
import { shareLink, buildBookListShareUrl, buildBookListShareTitle } from '@/lib/utils/share'

export default function ResearchCouncilClient() {
    const router = useRouter()
    const searchParams = useSearchParams()
    const { user, isLoading: authLoading, preferredChildAge } = useAuth()

    const normalizeAge = (age: string) => (age === 'teen' ? '13+' : age === 'all' ? '' : age)
    const routeAge = normalizeAge(searchParams.get('age') || '')
    const routeQuery = searchParams.get('q') || ''
    const routeSort: 'callno' | 'title' = searchParams.get('sort') === 'callno' ? 'callno' : 'title'

    const [searchQuery, setSearchQuery] = useState(routeQuery)
    const [selectedAge, setSelectedAge] = useState<string>(routeAge)
    const [sortBy, setSortBy] = useState<'callno' | 'title'>(routeSort)
    const [isFilterModalOpen, setIsFilterModalOpen] = useState(false)
    const [toastMessage, setToastMessage] = useState('')
    const initialAgeAppliedRef = useRef(false)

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

    useEffect(() => {
        setSearchQuery(routeQuery)
        setSelectedAge(routeAge)
        setSortBy(routeSort)
    }, [routeQuery, routeAge, routeSort])

    useEffect(() => {
        if (authLoading || initialAgeAppliedRef.current) return
        initialAgeAppliedRef.current = true

        const isSharedEntry = searchParams.get('utm_source') === 'share'
        if (user && preferredChildAge && !isSharedEntry && !routeAge && !searchParams.get('age')) {
            setSelectedAge(preferredChildAge)
            updateURL({ age: preferredChildAge })
        }
    }, [authLoading, user, preferredChildAge, routeAge, searchParams, updateURL])

    const handleSearch = useCallback((query: string) => {
        if (query === searchQuery) return
        setSearchQuery(query)
        const trimmed = query.trim()
        if (trimmed && !/^[ㄱ-ㅎㅏ-ㅣ]+$/.test(trimmed)) {
            sendGAEvent('search', {
                search_term: trimmed,
                keyword: trimmed,
                curation: '어린이도서연구회',
            })
        }
        updateURL({ q: query, age: selectedAge, sort: sortBy !== 'title' ? sortBy : '' })
    }, [searchQuery, selectedAge, sortBy, updateURL])

    const handleAgeChange = useCallback((nextAge: string) => {
        setSelectedAge(nextAge)
        sendGAEvent('filter_change', { type: 'age', value: nextAge || 'all' })
        updateURL({ q: searchQuery, age: nextAge, sort: sortBy !== 'title' ? sortBy : '' })
    }, [searchQuery, sortBy, updateURL])

    const handleSortChange = useCallback((sort: string) => {
        const nextSort: 'callno' | 'title' = sort === 'callno' ? 'callno' : 'title'
        setSortBy(nextSort)
        sendGAEvent('filter_change', { type: 'sort', value: nextSort })
        updateURL({ q: searchQuery, age: selectedAge, sort: nextSort !== 'title' ? nextSort : '' })
    }, [searchQuery, selectedAge, updateURL])

    const handleShareList = async () => {
        const pageTitle = '어린이도서연구회 추천'
        const shareUrl = buildBookListShareUrl({
            origin: window.location.origin,
            pathname: window.location.pathname,
            curation: '어린이도서연구회',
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
            curation_tag: '어린이도서연구회',
            age_tag: selectedAge || undefined,
            search_term: searchQuery.trim() || undefined,
            sort: sortBy !== 'title' ? sortBy : undefined,
            curation_title: pageTitle,
            method: result.method,
        })
    }

    return (
        <div className="min-h-screen bg-[#F7F7F7]">
            <PageHeader title="어린이도서연구회" showHome={true} />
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
                    curationFilter="어린이도서연구회"
                    sortFilter={sortBy}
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
                            aria-label="큐레이션 리스트 공유하기"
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
