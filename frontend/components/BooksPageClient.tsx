"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import SearchBar from "@/components/SearchBar";
import BookList from "@/components/BookList";
import { BooksResponse } from "@/lib/types";
import { useAuth } from "@/context/AuthContext";
import { LogIn, User, Search, Share2, Home, ChevronRight } from "lucide-react";
import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { sendGAEvent } from "@/lib/analytics";
import { shareLink, buildBookListShareUrl, buildBookListShareTitle } from "@/lib/utils/share";
import UserAvatar from "@/components/UserAvatar";
import Toast from "@/components/ui/Toast";
import FilterBar from "@/components/FilterBar";
import IntegratedFilterModal from "@/components/IntegratedFilterModal";
import BackButton from "@/components/BackButton";
import { ALL_TAXONOMY } from "@/lib/constants/taxonomy";
import { cleanCurationTag } from "@/lib/utils/curation-filter";
import { getAgeGroupKey } from "@/lib/utils/age";
import { PageLoader } from "@/components/ui/PageLoader";
import { persistAuthReturnContext } from "@/lib/inapp-browser";

interface BooksPageClientProps {
    overrideCuration?: string;
    overrideAge?: string;
    initialPage?: BooksResponse;
    initialSort?: string;
    initialCuration?: string;
    initialAge?: string;
    initialTag?: string;
    initialAvailableAges?: string[];
}

const FILTERABLE_AGE_GROUPS = ['0-3', '4-7', '8-12'] as const;

const AGE_LABELS: Record<string, string> = {
    '0-3': '0~3세',
    '4-7': '4~7세',
    '8-12': '8~12세',
    '13+': '13세 이상',
};

// AI 큐레이션이 아닌 정적/특수 큐레이션 목록 (AI 신뢰도순 정렬 제외)
const NON_AI_CURATIONS = ['겨울방학', 'winter-vacation', '겨울방학2026', '여름방학', 'summer-vacation', '여름방학2026', '어린이도서연구회', 'research-council', 'caldecott', 'textbook', '교과서수록'];

export default function BooksPageClient({ overrideCuration, overrideAge, initialPage, initialSort, initialCuration, initialAge, initialTag, initialAvailableAges }: BooksPageClientProps) {
    const initialBooks = initialPage?.data;
    const router = useRouter();
    const searchParams = useSearchParams();

    // URL에서 초기 상태 읽기 (teen → 13+ 정규화, all → 빈 값 정규화, 학년 태그 정규화)
    const safeDecode = (val: string) => {
        try {
            return decodeURIComponent(val);
        } catch {
            return val;
        }
    };
    const normalizeAge = (age: string) => (age === "teen" ? "13+" : age === "all" ? "" : age);
    const normalizeGradeTag = (tag: string) => {
        if (!tag || tag === 'all') return '';
        const match = tag.match(/초등\s*(\d)학년|초등학교\s*(\d)학년|(\d)학년/);
        if (match) {
            const num = match[1] || match[2] || match[3];
            return `초등${num}학년`;
        }
        return tag;
    };

    // curation 파라미터 오염 방어 헬퍼 (?age=8-12 등이 curation 값에 붙어 들어온 경우 자동 분리 복구)
    const parseCurationParams = (rawCuration: string | null) => {
        if (!rawCuration) return { cleanTag: '', extraAge: '', extraTag: '', extraSort: '' };
        if (rawCuration.includes('?') || rawCuration.includes('&')) {
            try {
                const parts = rawCuration.split(/[?&]/);
                const pureTag = parts[0];
                const queryString = rawCuration.substring(pureTag.length + 1);
                const urlParams = new URLSearchParams(queryString);
                return {
                    cleanTag: cleanCurationTag(pureTag),
                    extraAge: urlParams.get('age') || '',
                    extraTag: urlParams.get('tag') || '',
                    extraSort: urlParams.get('sort') || '',
                };
            } catch {
                return { cleanTag: cleanCurationTag(rawCuration), extraAge: '', extraTag: '', extraSort: '' };
            }
        }
        return { cleanTag: cleanCurationTag(rawCuration), extraAge: '', extraTag: '', extraSort: '' };
    };

    const rawRouteCuration = overrideCuration || searchParams.get('curation') || "";
    const parsedRouteCuration = parseCurationParams(rawRouteCuration);
    const routeSearchQuery = searchParams.get('q') || "";
    const routeAuthorFilter = searchParams.get('author') ? safeDecode(searchParams.get('author')!) : "";
    const routeAgeFilter = normalizeAge(overrideAge || searchParams.get('age') || parsedRouteCuration.extraAge || "");
    const routeCurationFilter = parsedRouteCuration.cleanTag;
    const rawRouteTag = searchParams.get('tag') ? safeDecode(searchParams.get('tag')!) : parsedRouteCuration.extraTag;
    const routeTagFilter = normalizeGradeTag(rawRouteTag);
    const defaultSortForCuration = routeCurationFilter && !NON_AI_CURATIONS.includes(routeCurationFilter) ? 'confidence_score_desc' : 'title';
    const routeSortFilter = searchParams.get('sort') || parsedRouteCuration.extraSort || defaultSortForCuration;

    const [searchQuery, setSearchQuery] = useState(routeSearchQuery);
    const [authorFilter, setAuthorFilter] = useState(routeAuthorFilter);
    const [ageFilter, setAgeFilter] = useState(routeAgeFilter);
    const [curationFilter, setCurationFilter] = useState(routeCurationFilter);
    const [tagFilter, setTagFilter] = useState(routeTagFilter);
    const [isSearchVisible, setIsSearchVisible] = useState(() => {
        return !!searchQuery || (!overrideCuration && !searchParams.get('curation') && !searchParams.get('age') && !searchParams.get('author'));
    });

    // AI 큐레이션은 기본적으로 신뢰도(confidence_score) 높은 순으로 정렬하여 홈 화면과 동일한 순서를 유지
    const [sortFilter, setSortFilter] = useState(() => {
        return routeSortFilter;
    });
    const [isFilterModalOpen, setIsFilterModalOpen] = useState(false);
    const { user, isLoading: authLoading, preferredChildAge, signOut } = useAuth();
    const [toastMessage, setToastMessage] = useState("");

    // 교과서 수록도서 큐레이션 여부
    const isTextbook = curationFilter === 'textbook' || curationFilter === '교과서수록';

    // AI 큐레이션 태그 여부 (알려진 non-AI 큐레이션 제외)
    const isAiCuration = !!curationFilter && !NON_AI_CURATIONS.includes(curationFilter);

    // 특정 큐레이션 진입 시 해당 큐레이션 내 연령대별 도서 존재 여부 조회 (0권인 연령 칩 비활성화용)
    const initialCurationMatches = curationFilter === (overrideCuration || parsedRouteCuration.cleanTag);
    const derivedInitialAges = useMemo(() => {
        if (!initialCurationMatches) return undefined;
        if (initialAvailableAges) return initialAvailableAges;
        if (initialBooks && initialBooks.length > 0 && initialBooks.length < 24) {
            return Array.from(new Set(initialBooks.map(b => b.age ? getAgeGroupKey(b.age) : '').filter(Boolean)));
        }
        return undefined;
    }, [initialCurationMatches, initialAvailableAges, initialBooks]);

    const { data: availableAgesForCuration } = useQuery<string[]>({
        queryKey: ['curation-available-ages', curationFilter],
        queryFn: async () => {
            const { getAvailableAgesForCuration } = await import('@/lib/home-api');
            return getAvailableAgesForCuration(curationFilter);
        },
        enabled: !!curationFilter && !isTextbook,
        initialData: derivedInitialAges,
        staleTime: 10 * 60 * 1000,
    });

    const disabledAges = useMemo(() => {
        if (!curationFilter || isTextbook || !availableAgesForCuration) return [];
        return FILTERABLE_AGE_GROUPS.filter(age => !availableAgesForCuration.includes(age));
    }, [curationFilter, isTextbook, availableAgesForCuration]);

    // URL 업데이트 함수
    const updateURL = useCallback((params: Record<string, string>) => {
        // Use window.location.search to get current params without dependency
        const newParams = new URLSearchParams(window.location.search);

        Object.entries(params).forEach(([key, value]) => {
            // 슬러그 기반 라우트(/collections/curation/[tag], /collections/age/[age])에서는 경로에 이미 포함된 파라미터 중복 추가 방지
            if (key === 'curation' && overrideCuration && value === overrideCuration) {
                newParams.delete('curation');
                return;
            }
            if (key === 'age' && overrideAge && value === normalizeAge(overrideAge)) {
                newParams.delete('age');
                return;
            }
            if (value && value !== "전체" && value !== "all") {
                newParams.set(key, value);
            } else {
                newParams.delete(key);
            }
        });

        const nextQuery = newParams.toString();
        router.replace(nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname, { scroll: false });
    }, [router, overrideCuration, overrideAge]);

    // URL 파라미터 변경 시 상태 동기화 (브라우저 뒤로가기/앞으로가기 대응)
    useEffect(() => {
        setSearchQuery(routeSearchQuery);
        setAuthorFilter(routeAuthorFilter);
        setAgeFilter(routeAgeFilter);
        setCurationFilter(routeCurationFilter);
        setTagFilter(routeTagFilter);
        setSortFilter(routeSortFilter);

        if (routeSearchQuery) {
            setIsSearchVisible(true);
        } else if (routeAuthorFilter || routeCurationFilter || routeAgeFilter) {
            setIsSearchVisible(false);
        } else if (!routeCurationFilter && !routeAgeFilter && !routeTagFilter && !routeAuthorFilter) {
            setIsSearchVisible(true);
        }
    }, [routeSearchQuery, routeAuthorFilter, routeAgeFilter, routeCurationFilter, routeTagFilter, routeSortFilter]);

    // 도서 리스트 진입 시, 로그인 유저의 선호 연령대가 설정되어 있고 URL에 age가 없으면 해당 연령대 필터를 기본값으로 자동 선택
    // 단, 공유 링크(utm_source=share)로 진입한 경우에는 공유자가 선택한 필터 상태(전체 연령 포함)를 그대로 보존한다.
    // 또한 큐레이션 진입 시 해당 큐레이션에 선호 연령대 도서가 0권이면 필터를 걸지 않고 전체 연령으로 노출 + 토스트 안내
    const initialAgeAppliedRef = useRef(false);
    useEffect(() => {
        if (authLoading || initialAgeAppliedRef.current) return;

        // 큐레이션 진입 시 가용 연령대 목록 로딩이 완료될 때까지 대기
        if (curationFilter && !isTextbook && availableAgesForCuration === undefined) {
            return;
        }

        initialAgeAppliedRef.current = true;

        const isSharedEntry = searchParams.get('utm_source') === 'share';
        if (user && preferredChildAge && !isSharedEntry && !routeAgeFilter && !overrideAge && !searchParams.get('age') && !isTextbook) {
            if (curationFilter && availableAgesForCuration && !availableAgesForCuration.includes(preferredChildAge)) {
                const ageLabel = AGE_LABELS[preferredChildAge] ?? preferredChildAge;
                setToastMessage(`${ageLabel} 도서가 없어 전체 연령으로 보여드려요`);
                return;
            }
            setAgeFilter(preferredChildAge);
            updateURL({ age: preferredChildAge });
        }
    }, [authLoading, user, preferredChildAge, routeAgeFilter, overrideAge, searchParams, isTextbook, curationFilter, availableAgesForCuration, updateURL]);

    const POPULAR_THEME_CHIPS = [
        { label: '잠자리', tag: '잠자리' },
        { label: '자존감', tag: '자존감' },
        { label: '첫 사회성', tag: '사회성' },
        { label: '기관적응', tag: '적응' },
        { label: '감정·마음', tag: '감정조절' },
        { label: '공룡', tag: '공룡' },
        { label: '자연·생태', tag: '자연관찰' },
        { label: '예술·창의', tag: '예술감성' },
        { label: '호기심·과학', tag: '과학원리' },
        { label: '가족사랑', tag: '가족사랑' },
    ];

    // 이모티콘 제거 헬퍼 함수
    const stripEmoji = (text: string): string =>
        text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\u2600-\u27BF\uFE0F\u200D]/g, '').trim();

    const handleCurationSelect = useCallback((tag: string) => {
        const nextCuration = curationFilter === tag ? "" : tag;
        setCurationFilter(nextCuration);
        setTagFilter("");
        sendGAEvent('filter_change', { type: 'curation_chip', value: nextCuration || 'all' });
        updateURL({ q: searchQuery, age: ageFilter, curation: nextCuration, sort: sortFilter, tag: "", author: authorFilter });
    }, [curationFilter, searchQuery, ageFilter, sortFilter, authorFilter, updateURL]);

    const lastTrackedSearchRef = useRef<string>("");

    // URL 직접 진입(/books?q=...) 또는 SearchDiscoveryHub 키워드 클릭 진입 시에도 search 이벤트 누락 방지
    useEffect(() => {
        const trimmed = routeSearchQuery.trim();
        if (!trimmed || /^[ㄱ-ㅎㅏ-ㅣ]+$/.test(trimmed)) return;
        if (lastTrackedSearchRef.current === trimmed) return;
        lastTrackedSearchRef.current = trimmed;
        sendGAEvent('search', {
            search_term: trimmed,
            keyword: trimmed,
        });
    }, [routeSearchQuery]);

    const handleSearch = useCallback((query: string) => {
        if (query === searchQuery) return;
        setSearchQuery(query);
        setAuthorFilter("");
        const trimmed = query.trim();
        if (trimmed && !/^[ㄱ-ㅎㅏ-ㅣ]+$/.test(trimmed)) {
            lastTrackedSearchRef.current = trimmed;
            sendGAEvent('search', {
                search_term: trimmed,
                keyword: trimmed,
            });
        }
        updateURL({ q: query, age: ageFilter, curation: curationFilter, sort: sortFilter, tag: tagFilter, author: "" });
    }, [searchQuery, ageFilter, curationFilter, sortFilter, tagFilter, updateURL]);

    const handleAgeChange = useCallback((age: string) => {
        setAgeFilter(age);
        sendGAEvent('filter_change', { type: 'age', value: age });
        updateURL({ q: searchQuery, age, curation: curationFilter, sort: sortFilter, tag: tagFilter, author: authorFilter });
    }, [searchQuery, curationFilter, sortFilter, tagFilter, authorFilter, updateURL]);

    const handleTagChange = useCallback((tag: string) => {
        setTagFilter(tag);
        sendGAEvent('filter_change', { type: 'textbook_grade', value: tag || 'all' });
        updateURL({ q: searchQuery, age: ageFilter, curation: curationFilter, sort: sortFilter, tag, author: authorFilter });
    }, [searchQuery, ageFilter, curationFilter, sortFilter, authorFilter, updateURL]);

    const handleSortChange = useCallback((sort: string) => {
        setSortFilter(sort);
        sendGAEvent('filter_change', { type: 'sort', value: sort });
        updateURL({ q: searchQuery, age: ageFilter, curation: curationFilter, sort, tag: tagFilter, author: authorFilter });
    }, [searchQuery, ageFilter, curationFilter, tagFilter, authorFilter, updateURL]);

    const openIntegratedFilter = () => {
        setIsFilterModalOpen(true);
    };


    // URL 파라미터에 따라 동적 타이틀 결정 (공백 포함 11자 이내, 이모티콘 없이 순수 텍스트로 노출)
    const getPageTitle = () => {
        const currentTag = tagFilter || (searchParams.get('tag') ? decodeURIComponent(searchParams.get('tag')!) : "");

        // 0. 작가별 전용 리스트 타이틀
        if (authorFilter) {
            return authorFilter.length > 7 ? authorFilter : `${authorFilter} 작가의 책`;
        }

        // 1. 교과서 수록도서
        if (curationFilter === 'textbook' || curationFilter === '교과서수록') {
            return '교과서 수록도서';
        }

        // 2. 특수 큐레이션
        if (curationFilter === 'research-council' || curationFilter === '어린이도서연구회') return '어린이도서연구회 추천';
        if (curationFilter === 'winter-vacation' || curationFilter === '겨울방학' || curationFilter === '겨울방학2026') return '겨울방학 추천도서';
        if (curationFilter === 'summer-vacation' || curationFilter === '여름방학' || curationFilter === '여름방학2026') return '여름방학 추천도서';
        if (curationFilter === 'caldecott') return '칼데콧 수상작';

        // 3. ALL_TAXONOMY 기반 매핑 (이모티콘 제거)
        if (curationFilter) {
            const matched = ALL_TAXONOMY.find(item => item.tag === curationFilter || item.slug === curationFilter);
            if (matched) {
                return stripEmoji(matched.title);
            }
            return stripEmoji(curationFilter);
        }

        // 4. 검색 및 연령별 타이틀
        if (searchQuery) return '도서 검색';
        if (ageFilter === '0-3') return '0~3세 추천 도서';
        if (ageFilter === '4-7') return '4~7세 추천 도서';
        if (ageFilter === '8-12') return '8~12세 추천 도서';
        if (ageFilter === 'teen' || ageFilter === '13+') return '13세 이상 추천 도서';
        return '도서 검색';
    };

    const canShareList = Boolean(curationFilter || ageFilter || tagFilter || searchQuery.trim() || authorFilter);

    const handleShareCuration = async () => {
        if (!canShareList) return;

        const curationTitle = getPageTitle();
        const currentDefaultSort = curationFilter && !NON_AI_CURATIONS.includes(curationFilter) ? 'confidence_score_desc' : 'title';
        const shareUrl = buildBookListShareUrl({
            origin: window.location.origin,
            pathname: window.location.pathname,
            curation: curationFilter || undefined,
            age: ageFilter || undefined,
            tag: tagFilter || undefined,
            q: searchQuery || undefined,
            author: authorFilter || undefined,
            sort: sortFilter || undefined,
            defaultSort: currentDefaultSort,
        });
        const shareTitle = buildBookListShareTitle({
            baseTitle: curationTitle,
            age: ageFilter || undefined,
            tag: tagFilter || undefined,
            q: searchQuery || undefined,
        });

        const result = await shareLink({
            title: shareTitle,
            url: shareUrl,
        });

        if (!result.completed) return;

        if (result.method === 'clipboard') {
            setToastMessage('추천 리스트 링크가 복사되었습니다! 단톡방에 공유해 보세요.');
        }

        sendGAEvent('share_curation_list', {
            curation_tag: curationFilter || undefined,
            age_tag: ageFilter || undefined,
            grade_tag: tagFilter || undefined,
            search_term: searchQuery.trim() || undefined,
            author: authorFilter || undefined,
            sort: sortFilter !== currentDefaultSort ? sortFilter : undefined,
            curation_title: curationTitle,
            method: result.method,
        });
    };

    // 서버 첫 페이지는 큐레이션·정렬이 같고 추가 필터가 없을 때만 전달한다.
    const isRouteStateSynced =
        searchQuery === routeSearchQuery &&
        authorFilter === routeAuthorFilter &&
        ageFilter === routeAgeFilter &&
        curationFilter === routeCurationFilter &&
        tagFilter === routeTagFilter &&
        sortFilter === routeSortFilter;

    // 같은 클라이언트 컴포넌트에서 URL만 바뀌는 순간, 이전 큐레이션 캐시가 한 프레임 노출되는 것을 차단한다.
    if (!isRouteStateSynced) {
        return <PageLoader />;
    }

    const expectedInitialCuration = initialCuration ?? overrideCuration ?? '';
    const expectedInitialAge = initialAge ?? (overrideAge ? normalizeAge(overrideAge) : '');
    const expectedInitialTag = initialTag ?? '';
    const currentInitialPage = (
        initialPage &&
        sortFilter === initialSort &&
        curationFilter === expectedInitialCuration &&
        ageFilter === expectedInitialAge &&
        tagFilter === expectedInitialTag &&
        !searchQuery &&
        !authorFilter
    )
        ? initialPage
        : undefined;

    return (
        <main className="min-h-screen">
            {/* Header */}
            <PageHeader
                title={getPageTitle()}
                showHome={true}
                rightSlot={
                    <div className="flex items-center gap-3">
                        <button
                            type="button"
                            onClick={() => setIsSearchVisible(!isSearchVisible)}
                            className="text-gray-500 active:text-gray-900 active:scale-95 transition-all p-1 cursor-pointer outline-none focus:outline-none"
                            aria-label="검색 열기"
                        >
                            <Search className="w-6 h-6" />
                        </button>
                        {user ? (
                            <button
                                onClick={() => router.push('/my-page')}
                                className="hover:text-gray-900 transition-colors p-1 flex items-center justify-center group"
                                aria-label="마이 페이지"
                            >
                                <UserAvatar user={user} size={24} className="text-gray-500 group-hover:text-gray-900 transition-colors" />
                            </button>
                        ) : (
                            <button
                                onClick={() => {
                                    persistAuthReturnContext({
                                        returnUrl: window.location.pathname + window.location.search,
                                    });
                                    router.push('/auth/signup');
                                }}
                                className="hover:text-gray-900 transition-colors p-1 flex items-center justify-center group"
                                aria-label="로그인"
                            >
                                <UserAvatar user={null} size={24} className="text-gray-500 group-hover:text-gray-900 transition-colors" />
                            </button>
                        )}
                    </div>
                }
            />


            {/* 검색 바 */}
            <div className={`transition-all ${isSearchVisible ? 'block' : 'hidden'}`}>
                <SearchBar
                    onSearch={handleSearch}
                    initialQuery={searchQuery}
                />
            </div>

            {/* 통합 필터 모달 */}
            <IntegratedFilterModal
                isOpen={isFilterModalOpen}
                onClose={() => setIsFilterModalOpen(false)}
                selectedAge={ageFilter}
                onAgeChange={handleAgeChange}
                selectedSort={sortFilter}
                onSortChange={handleSortChange}
                isTextbook={isTextbook}
                selectedTag={tagFilter}
                onTagChange={handleTagChange}
                disabledAges={disabledAges}
            />

            {/* 책 리스트 (대출 배너/인라인 도서관 선택기 + 필터 바 → 도서 목록) */}
            <div className="w-full max-w-7xl mx-auto pb-4 md:pb-6 pt-3">
                <BookList
                    searchQuery={searchQuery || authorFilter || undefined}
                    ageFilter={ageFilter || undefined}
                    curationFilter={curationFilter || undefined}
                    curationTitle={curationFilter ? getPageTitle() : undefined}
                    tagFilter={tagFilter || undefined}
                    sortFilter={sortFilter}
                    initialPage={currentInitialPage}
                    filterBar={
                        <FilterBar
                            embedded={true}
                            selectedAge={ageFilter}
                            onAgeChange={handleAgeChange}
                            onFilterClick={openIntegratedFilter}
                            showFilterButton={!!searchQuery || !!authorFilter}
                            isTextbook={isTextbook}
                            selectedTag={tagFilter}
                            onTagChange={handleTagChange}
                            disabledAges={disabledAges}
                        />
                    }
                    toolbarRightSlot={
                        canShareList ? (
                            <button
                                type="button"
                                onClick={handleShareCuration}
                                className="w-9 h-9 flex items-center justify-center rounded-full bg-white text-gray-700 border border-gray-200/90 active:bg-gray-50 active:scale-95 transition-all cursor-pointer outline-none focus:outline-none"
                                aria-label="도서 리스트 공유하기"
                            >
                                <Share2 className="w-4 h-4" />
                            </button>
                        ) : undefined
                    }
                />
            </div>

            {/* 토스트 팝업 알림 */}
            <Toast
                message={toastMessage}
                isVisible={!!toastMessage}
                onClose={() => setToastMessage('')}
            />
        </main>
    );
}
