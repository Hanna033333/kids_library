'use client'

import { useState, useEffect, useRef, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/context/AuthContext'
import { supabase } from '@/lib/supabase'
import { saveBook, unsaveBook, getSavedBookIds } from '@/lib/supabase-api'
import { fetchLoanStatuses } from '@/lib/api'
import { Book, LoanStatus } from '@/lib/types'
import {
    Heart,
    Loader2,
    BookOpen,
    MapPin,
    Share2,
    ShoppingCart,
    Home,
    ChevronRight,
    User,
} from 'lucide-react'
import Link from 'next/link'
import BookCard from '@/components/home/BookCard'
import LibrarySelector from '@/components/LibrarySelector'
import BackButton from '@/components/BackButton'
import { useLibrary, LibraryName, getStoredPreferredLibrary } from '@/context/LibraryContext'
import { sendGAEvent } from '@/lib/analytics'
import LoginPromptModal from '@/components/ui/LoginPromptModal'
import ProfileDropdown from '@/components/ProfileDropdown'
import { Button } from '@/components/ui/Button'
import PageHeader from '@/components/PageHeader'
import { getAgeDisplayLabel } from '@/lib/utils/age'
import { sanitizeDescriptionHtml } from '@/lib/utils/sanitize-html'
import Image from 'next/image'
import BookReviewSection from '@/components/BookReviewSection'
import { getOptimizedImageUrl } from '@/lib/utils/image'
import UserAvatar from '@/components/UserAvatar'
import BookPreviewModal from '@/components/BookPreviewModal'
import { cleanAuthorName } from '@/lib/home-api'
import { parseCurationTags, getPrimaryCurationTag, getTopicCurationTag, extractGradeTag, formatCurationTag, formatGradeBadge, isGradeTag } from '@/lib/utils/curation-filter'
import { getAgeGroupKey } from '@/lib/utils/age'
import { getCurationMoreLink } from '@/lib/utils/curation-link'

interface BookDetailClientProps {
    book: Book
    curationRecommended: Book[]
    ageRecommended: Book[]
    topicRecommended?: Book[]
    authorRecommended?: Book[]
}
export default function BookDetailClient({
    book: initialBook,
    curationRecommended,
    ageRecommended,
    topicRecommended = [],
    authorRecommended = []
}: BookDetailClientProps) {
    const router = useRouter()
    const queryClient = useQueryClient()
    const hasTrackedView = useRef<string | null>(null)
    const hasTrackedCallNumber = useRef<string | null>(null)
    const { user, isLoading: isAuthLoading } = useAuth()
    const [book, setBook] = useState<Book>(initialBook)
    const [isSaved, setIsSaved] = useState(false)
    const [saveCount, setSaveCount] = useState(initialBook.save_count || 0)
    const [isToggling, setIsToggling] = useState(false)
    const [imgSrc, setImgSrc] = useState<string | null>(() =>
        initialBook.image_url ? getOptimizedImageUrl(initialBook.image_url, 'detail') : null
    )
    const [isPreviewModalOpen, setIsPreviewModalOpen] = useState(false)
    const { selectedLibrary, selectedLibraryCode, isLibrarySynced = true } = useLibrary()
    // 미로그인 상태에서는 도서관 대출 상태/청구기호를 노출하지 않고, 로그인 후 확인 CTA를 노출한다
    const effectiveLibrary: LibraryName | null = isAuthLoading
        ? selectedLibrary
        : (user ? selectedLibrary : null)

    // Handle book navigation
    useEffect(() => {
        setBook(initialBook)
        setSaveCount(initialBook.save_count || 0)
        setImgSrc(initialBook.image_url ? getOptimizedImageUrl(initialBook.image_url, 'detail') : null)
        setIsSaved(false)
    }, [initialBook])

    // 태그 리스트 생성 — SSOT: parseCurationTags 및 isGradeTag 사용
    // 규칙: [메타 태그 1개 (구체적 학년 태그 맨 앞 우선, 없으면 연령 태그)] + [주제/큐레이션 태그 최대 3개] = 최대 4개
    const visibleTags = useMemo(() => {
        const rawCurationTags = parseCurationTags(book.curation_tag);
        const gradeTag = rawCurationTags.find((t) => isGradeTag(t));
        const nonGradeCurationTags = rawCurationTags.filter((t) => !isGradeTag(t));

        // 1. 메타 태그 슬롯 (1개: 학년 태그 우선, 학년 태그 존재 시 연령 태그 배제)
        const isTextbookBook = rawCurationTags.includes('교과서수록') || rawCurationTags.includes('textbook');
        const isWinterBook = rawCurationTags.includes('겨울방학2026') || rawCurationTags.includes('겨울방학');
        const gradeBadgeText = formatGradeBadge(book.curation_tag);
        const metaTag = gradeTag
            ? {
                type: 'grade' as const,
                rawTag: gradeTag,
                text: gradeBadgeText || formatCurationTag(gradeTag),
                href: isTextbookBook
                    ? getCurationMoreLink({ curation: '교과서수록', tag: gradeTag })
                    : isWinterBook
                        ? getCurationMoreLink({ curation: '겨울방학2026' })
                        : `/books?tag=${encodeURIComponent(gradeTag)}`,
            }
            : (book.age
                ? {
                    type: 'age' as const,
                    rawTag: getAgeGroupKey(book.age),
                    text: getAgeDisplayLabel(book.age).replace(/^#/, ''),
                    href: getCurationMoreLink({ age: getAgeGroupKey(book.age) }),
                }
                : null);

        // 2. 큐레이션/주제 태그 슬롯 (최대 3개)
        const curationTags = nonGradeCurationTags.slice(0, 3).map((tag) => {
            const cleanTag = tag.replace(/^#/, '');
            return {
                type: 'curation' as const,
                rawTag: cleanTag,
                text: formatCurationTag(cleanTag),
                href: getCurationMoreLink({ curation: cleanTag }),
            };
        });

        // 3. 메타 태그(맨 앞) + 주제 태그(최대 3개) = 총 최대 4개
        return [
            ...(metaTag ? [metaTag] : []),
            ...curationTags,
        ];
    }, [book.age, book.curation_tag])

    // const supabase = createClient()  <-- 제거됨

    // ISR 캐시된 상세 페이지에 신규 추가 도서관(평택시립장당도서관 등)의 library_info가 누락된 경우를 대비해 클라이언트에서 최신 소장 정보 동기화
    const hasInitialLibraryMatch = useMemo(() => {
        if (!effectiveLibrary || !book.library_info) return false
        return book.library_info.some(
            l => l.library_name === effectiveLibrary || l.library_name.includes(effectiveLibrary)
        )
    }, [book.library_info, effectiveLibrary])

    const { data: liveLibraryInfo, isFetching: isLibraryInfoFetching } = useQuery({
        queryKey: ['book-library-info', book.id],
        queryFn: async () => {
            const { data, error } = await supabase
                .from('book_library_info')
                .select('library_name, callno')
                .eq('book_id', book.id)
            if (error) throw error
            return data || []
        },
        enabled: !!user && !!effectiveLibrary,
        staleTime: 5 * 60 * 1000,
        refetchOnWindowFocus: false,
    })

    const effectiveLibraryInfo = liveLibraryInfo ?? book.library_info
    const isCheckingLibraryInfo = !!effectiveLibrary && !hasInitialLibraryMatch && !liveLibraryInfo && isLibraryInfoFetching

    // 소장 중인 고유 도서관 수 (미로그인/도서관 미선택 CTA 힌트용)
    const holdingLibraryCount = useMemo(() => {
        if (!effectiveLibraryInfo || effectiveLibraryInfo.length === 0) return 0
        const uniqueLibraries = new Set(
            effectiveLibraryInfo
                .filter(l => l.callno && l.callno !== '없음')
                .map(l => l.library_name)
        )
        return uniqueLibraries.size
    }, [effectiveLibraryInfo])

    // React Query for Loan Status (전국 도서관 On-Demand 실시간 대출 + 단건 청구기호 조회)
    const { data: loanStatuses, isError: isLoanError, isFetching: isLoanFetching } = useQuery({
        queryKey: ['book-loan-status', book.id, effectiveLibrary, selectedLibraryCode],
        queryFn: async () => {
            if (!effectiveLibrary) return {};
            return await fetchLoanStatuses([book.id], effectiveLibrary, {
                libCode: selectedLibraryCode,
                includeCallno: true,
            });
        },
        enabled: !!user && !!effectiveLibrary,
        staleTime: 5 * 60 * 1000,
        retry: 1,
        refetchOnWindowFocus: false,
    });

    const rawLoanStatus = loanStatuses?.[book.id];

    // 청구기호 결정 로직 (DB book_library_info 우선, 없으면 On-Demand itemSrch 결과 활용)
    let displayCallNo = '청구기호 없음'
    if (!effectiveLibrary) {
        displayCallNo = '도서관을 선택해주세요'
    } else {
        const info = effectiveLibraryInfo?.find(
            l => l.library_name === effectiveLibrary || l.library_name.includes(effectiveLibrary)
        )
        if (info && info.callno && info.callno !== '없음') {
            displayCallNo = info.callno
        } else if (rawLoanStatus?.callno && rawLoanStatus.callno !== '없음') {
            displayCallNo = rawLoanStatus.callno
        } else {
            displayCallNo = '보유 정보 없음'
        }
    }

    // Derive final status (전국 도서관 실시간 결과 우선)
    const normalizedStatus = (() => {
        if (!effectiveLibrary) {
            return { status: "미소장", available: null };
        }

        if (rawLoanStatus) {
            const status = rawLoanStatus.status;
            if (status === "시간초과" || status === "확인불가" || status === "확인중") {
                return { ...rawLoanStatus, status: "확인중", available: null };
            }
            if (status === "정보없음" || status === "미소장") {
                return { ...rawLoanStatus, status: "미소장", available: null };
            }
            return rawLoanStatus;
        }

        if (isLoanFetching || isCheckingLibraryInfo) {
            return undefined;
        }

        if (isLoanError) {
            return { status: "확인중", available: null };
        }

        return undefined;
    })();

    const isCheckingStatus = Boolean(effectiveLibrary && !rawLoanStatus && (isLoanFetching || isCheckingLibraryInfo));
    const isOwnedWithoutCallno = Boolean(
        normalizedStatus &&
        (normalizedStatus.status === '대출가능' || normalizedStatus.status === '대출중') &&
        (displayCallNo === '보유 정보 없음' || displayCallNo === '청구기호 없음')
    );
    const libraryHomepage = rawLoanStatus?.library_homepage || '';

    // 맥락적 CTA 분기 구조 설계
    const getPurchaseButtonProps = () => {
        return {
            subText: "도서관에 갈 시간이 없다면",
            mainText: "지금 바로 주문하세요",
            variant: "primary" as const,
            className: "flex-1 w-full h-14 flex-col gap-0.5 px-2"
        };
    };

    const ctaProps = getPurchaseButtonProps();

    // 청구기호 실제 노출 이벤트 — 유저(로그인/비로그인 프리뷰 포함)가 실제 청구기호를 봤을 때 발송
    const PLACEHOLDER_CALL_NOS = ['청구기호 없음', '보유 정보 없음', '도서관을 선택해주세요']
    useEffect(() => {
        if (!effectiveLibrary) return;
        if (PLACEHOLDER_CALL_NOS.includes(displayCallNo)) return;
        if (normalizedStatus === undefined) return; // 대출 상태 아직 로딩 중

        const trackKey = `${book.id}_${effectiveLibrary}_${displayCallNo}_${!!user}`
        if (hasTrackedCallNumber.current === trackKey) return;

        sendGAEvent('view_call_number', {
            book_id: book.id,
            book_title: book.title,
            library: effectiveLibrary,
            call_number: displayCallNo,
            loan_status: normalizedStatus.status,
            loan_available: normalizedStatus.available,
            is_logged_in: !!user,
        });
        hasTrackedCallNumber.current = trackKey;
    }, [user, effectiveLibrary, displayCallNo, normalizedStatus, book.id, book.title]);

    // Send GA event when book detail page is viewed (waits for loan status to resolve to send accurate data)
    useEffect(() => {
        if (normalizedStatus === undefined) return;

        const trackKey = `${book.id}_${normalizedStatus.status}`;
        if (hasTrackedView.current === trackKey) return;

        sendGAEvent('view_book_detail', {
            book_id: book.id,
            book_title: book.title,
            call_number: displayCallNo,
            category: book.category,
            age: book.age,
            loan_status: normalizedStatus.status,
            loan_available: normalizedStatus.available
        });
        hasTrackedView.current = trackKey;
    }, [book.id, normalizedStatus, displayCallNo]);

    // 전역 찜 ID 캐시 연동
    const { data: savedBookIds } = useQuery<number[]>({
        queryKey: ['saved-book-ids', user?.id],
        queryFn: () => (user?.id ? getSavedBookIds(supabase, user.id) : Promise.resolve([])),
        enabled: !!user?.id,
        staleTime: 60 * 1000,
    })

    // 전역 캐시에 현재 도서가 있는지 동기화
    useEffect(() => {
        if (user && savedBookIds) {
            setIsSaved(savedBookIds.includes(Number(book.id)))
        }
    }, [user, savedBookIds, book.id])

    // Check if book is saved (DB 직접 확인 및 상태 갱신)
    useEffect(() => {
        const checkSaved = async () => {
            if (user) {
                if (user.id === '00000000-0000-0000-0000-000000000000') {
                    const ids = await getSavedBookIds(supabase, user.id)
                    setIsSaved(ids.includes(Number(book.id)))
                    return
                }
                const { data: savedData } = await supabase
                    .from('wishlists')
                    .select('id')
                    .match({ user_id: user.id, book_id: Number(book.id) })
                    .maybeSingle()

                setIsSaved(Boolean(savedData))
            } else {
                setIsSaved(false)
            }
        }
        checkSaved()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user, book.id])

    const [isLoginModalOpen, setIsLoginModalOpen] = useState(false)
    const [shouldAutoOpenLibrary, setShouldAutoOpenLibrary] = useState(false)
    const [loginModalProps, setLoginModalProps] = useState({
        title: "도서관 헛걸음 끝!\n대출 가능한 책만 1초 스캔",
        description: "우리 동네 도서관만 등록하면,\n지금 빌릴 수 있는 책과 책장 위치가 바로 보여요."
    })

    const handleGuestLibraryChange = () => {
        sessionStorage.setItem('returnUrl', window.location.pathname + window.location.search)
        sessionStorage.setItem('pendingAction', 'open_library_selector')
        sendGAEvent('click_library_cta_unauth', {
            book_id: book.id,
            source: 'book_detail_unauth_cta',
            holding_library_count: holdingLibraryCount,
        })
        setLoginModalProps({
            title: "도서관 헛걸음 끝!\n대출 가능한 책만 1초 스캔",
            description: "우리 동네 도서관만 등록하면,\n지금 빌릴 수 있는 책과 책장 위치가 바로 보여요."
        })
        setIsLoginModalOpen(true)
    }

    const handleToggleSave = async () => {
        if (!user) {
            sessionStorage.setItem('returnUrl', window.location.pathname + window.location.search)
            sessionStorage.setItem('pendingAction', `like_book_${book.id}`)
            sendGAEvent('click_bookmark_unauth', { book_id: book.id })
            setLoginModalProps({
                title: "마음에 드는 책, 책장에 쏙!",
                description: "3초 간편 로그인으로 내 책장에 모아두고\n도서관 갈 때 꺼내 보세요."
            })
            setIsLoginModalOpen(true)
            return
        }

        if (isToggling) return

        // 낙관적 업데이트: DB 응답 기다리지 않고 즉시 UI 반영
        const prevSaved = isSaved
        const prevCount = saveCount
        const nextSaved = !isSaved
        setIsSaved(nextSaved)
        setSaveCount(prev => isSaved ? Math.max(0, prev - 1) : prev + 1)
        setIsToggling(true)

        if (nextSaved) {
            queryClient.setQueryData<number[]>(['saved-book-ids', user.id], (old = []) => [...new Set([...old, Number(book.id)])])
        } else {
            queryClient.setQueryData<number[]>(['saved-book-ids', user.id], (old = []) => old.filter(id => id !== Number(book.id)))
        }

        try {
            if (prevSaved) {
                await unsaveBook(supabase, user.id, book.id)
            } else {
                await saveBook(supabase, user.id, book.id)
            }
            queryClient.invalidateQueries({ queryKey: ['saved-books', user.id] })
            queryClient.invalidateQueries({ queryKey: ['saved-book-ids', user.id] })
            sendGAEvent('toggle_save_book', {
                book_id: book.id,
                book_title: book.title,
                state: nextSaved ? 'save' : 'unsave'
            })
        } catch (err) {
            // 실패 시 이전 상태로 롤백 (반짝임 최소화: state 직접 복원)
            console.error('Failed to toggle save:', err)
            setIsSaved(prevSaved)
            setSaveCount(prevCount)
        } finally {
            setIsToggling(false)
        }
    }

    // Auto-Action: 로그인/가입 후 방금 페이지로 돌아오면 도서관 선택기 오픈 또는 찜하기 자동 실행
    useEffect(() => {
        const userId = user?.id
        if (!userId || !isLibrarySynced || typeof window === 'undefined') return

        const pendingAction = sessionStorage.getItem('pendingAction')
        if (!pendingAction) return

        if (pendingAction === 'open_library_selector') {
            sessionStorage.removeItem('pendingAction')
            sessionStorage.removeItem('returnUrl')
            const hasPreferredLibrary = Boolean(selectedLibrary || getStoredPreferredLibrary())
            if (sessionStorage.getItem('showSignupComplete') !== 'true' && !hasPreferredLibrary) {
                setShouldAutoOpenLibrary(true)
            }
            return
        }

        if (pendingAction !== `like_book_${book.id}`) return

        // isSaved는 checkSaved가 비동기로 체크하므로 잠시 대기 후 실행
        const timer = setTimeout(async () => {
            // 이미 찜한 상태면 실행 안 함
            const { data: savedData } = await supabase
                .from('wishlists')
                .select('id')
                .match({ user_id: userId, book_id: book.id })
                .maybeSingle()

            if (savedData) {
                // 이미 찜되어 있음
                setIsSaved(true)
                sessionStorage.removeItem('pendingAction')
                sessionStorage.removeItem('returnUrl')
                return
            }

            setIsToggling(true)
            try {
                await saveBook(supabase, userId, book.id)
                setIsSaved(true)
                setSaveCount(prev => prev + 1)
                sessionStorage.removeItem('pendingAction')
                sessionStorage.removeItem('returnUrl')
            } catch (err) {
                console.error('Failed auto save:', err)
            } finally {
                setIsToggling(false)
            }
        }, 600)
        return () => clearTimeout(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user?.id, isLibrarySynced, book.id])

    const handleShare = async () => {
        const shareData = {
            title: book.title,
            text: `${book.title}${book.age ? ` (${book.age} 추천)` : ''} - 책자리에서 발견했어요. 도서관 청구기호도 바로 확인 가능!`,
            url: window.location.href
        }

        try {
            if (typeof navigator.share === 'function') {
                await navigator.share(shareData)
            } else {
                await navigator.clipboard.writeText(window.location.href)
                alert('링크가 클립보드에 복사되었습니다!')
            }
        } catch (err) {
            console.error('Share failed:', err)
        } finally {
            sendGAEvent('share_book', {
                book_id: book.id,
                book_title: book.title,
                method: typeof navigator.share === 'function' ? 'native_share' : 'clipboard'
            })
        }


    }

    const generateKyoboDeepLink = (isbn: string) => {
        // 교보문고 상품 상세 URL로 직접 이동이 불가하여(Internal ID 필요), 검색 결과 페이지로 랜딩
        const targetUrl = `https://search.kyobobook.co.kr/search?keyword=${isbn}&gbCode=TOT&target=total`
        const encodedTargetUrl = encodeURIComponent(targetUrl)

        // LinkPrice Deep Link (Corrected based on sample)
        // m: merchant id (kbbook)
        // a: affiliate id (A100702199)
        // l: link id (9999)
        // l_cd1: 3, l_cd2: 0
        // tu: target url
        return `https://linkmoa.kr/click.php?m=kbbook&a=A100702199&l=9999&l_cd1=3&l_cd2=0&tu=${encodedTargetUrl}`
    }

    const handleBuyKyobo = () => {
        if (!book.isbn) {
            alert('ISBN 정보가 없어 구매 페이지로 이동할 수 없습니다.')
            return
        }

        const deepLink = generateKyoboDeepLink(book.isbn)

        sendGAEvent('click_buy_kyobo', {
            book_id: book.id,
            book_title: book.title,
            isbn: book.isbn,
            link_type: 'deep_link'
        })

        window.open(deepLink, '_blank')
    }

    return (
        <main className="min-h-screen bg-white pb-6">
            {/* Top Header */}
            <PageHeader
                title="도서 정보"
                showHome={true}
                headingTag="div"
                rightSlot={
                    <div className="flex items-center">
                        {user ? (
                            <button
                                onClick={() => router.push('/my-page')}
                                className="p-2 flex items-center justify-center group -mr-2"
                                aria-label="마이 페이지"
                            >
                                <UserAvatar user={user} size={24} className="text-gray-500" />
                            </button>
                        ) : (
                            <button
                                onClick={() => router.push('/auth/signup')}
                                className="p-2 flex items-center justify-center group -mr-2"
                                aria-label="로그인"
                            >
                                <User className="w-6 h-6 text-gray-500 group-hover:text-gray-900 transition-colors" />
                            </button>
                        )}
                    </div>
                }
            />

            <div className="max-w-4xl mx-auto px-6 pt-8">
                <div className="flex flex-col md:flex-row gap-8 md:items-start max-w-5xl mx-auto">
                    {/* Left: Image Card */}
                    <div className="w-full md:w-[35%] shrink-0 max-w-[320px] mx-auto md:mx-0">
                        <div className="relative aspect-[3/4] bg-gray-50 rounded-[28px] overflow-hidden shadow-sm">
                            {imgSrc ? (
                                <Image
                                    src={imgSrc}
                                    alt={`${book.title} 표지`}
                                    fill
                                    priority
                                    sizes="(max-width: 768px) 100vw, 400px"
                                    className="object-cover"
                                    onError={() => {
                                        // cover500 실패 시 원본 URL로 폴백, 원본도 실패하면 플레이스홀더
                                        const fallback = book.image_url
                                        if (fallback && imgSrc !== fallback) {
                                            setImgSrc(fallback)
                                        } else {
                                            setImgSrc(null)
                                        }
                                    }}
                                />
                            ) : (
                                <div className="w-full h-full flex items-center justify-center text-gray-300">
                                    <BookOpen className="w-16 h-16 opacity-20" />
                                </div>
                            )}
                        </div>
                        {/* Preview Trigger Button - WIP 기능 (미노출 처리) */}
                        {/* {book.preview_urls && book.preview_urls.length > 0 && (
                            <button
                                onClick={() => setIsPreviewModalOpen(true)}
                                className="mt-3 w-full py-3 px-4 bg-gray-50 active:bg-gray-100 active:scale-[0.98] border border-gray-200 rounded-xl text-sm font-bold text-gray-700 flex items-center justify-center gap-2 transition-all shadow-sm"
                            >
                                <BookOpen className="w-[18px] h-[18px] text-amber-500 shrink-0" />
                                <span>미리보기</span>
                            </button>
                        )} */}
                    </div>

                    {/* Right: Info Area */}
                    <div className="w-full md:w-[65%] flex flex-col pt-1">
                        <div className="mb-4">
                            {/* Tags Row — 클릭 가능한 인터랙티브 뱃지 (미니 셰브론 포함) */}
                            <div className="flex flex-wrap gap-2 mb-3">
                                {visibleTags.map((tag, idx) => (
                                    <Link
                                        key={`${tag.type}-${tag.text}-${idx}`}
                                        href={tag.href}
                                        onClick={() => {
                                            sendGAEvent('click_book_detail_tag', {
                                                type: tag.type,
                                                tag_text: tag.text,
                                                book_id: book.id
                                            });
                                        }}
                                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs sm:text-[13px] font-semibold bg-gray-50 hover:bg-amber-50/70 active:bg-gray-200 border border-gray-200/80 hover:border-amber-300 text-gray-700 transition-all active:scale-[0.96] shadow-2xs group cursor-pointer"
                                        title={`${tag.text} 도서 모아보기`}
                                    >
                                        <span>{tag.text}</span>
                                        <ChevronRight className="w-3 h-3 text-gray-400 group-hover:text-amber-600 transition-colors shrink-0" />
                                    </Link>
                                ))}
                            </div>

                            <h1 className="text-2xl sm:text-3xl font-extrabold text-gray-900 leading-tight mb-2.5 tracking-tight line-clamp-3">
                                {book.title}
                            </h1>

                            <div className="flex flex-col gap-0.5 text-gray-600 font-medium text-base mb-5">
                                <span>{book.author || '정보 없음'}</span>
                                <span className="text-gray-400 text-sm">{book.publisher || '정보 없음'}</span>
                            </div>

                            {/* AI Curation Note */}
                            {book.curation_note && (
                                <div className="mt-6 mb-5 p-4 bg-gray-50 rounded-2xl border border-gray-100 relative">
                                    <div className="absolute top-0 right-4 -translate-y-1/2 px-2.5 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 text-xs font-medium rounded-full shadow-sm">
                                        전문 사서의 추천 포인트
                                    </div>
                                    <p className="text-[14.5px] text-gray-700 font-normal leading-relaxed tracking-tight">
                                        “{book.curation_note}”
                                    </p>
                                </div>
                            )}

                            {/* 🏛️ Library Info Section (Flat & Minimal Line — 로그인+도서관 설정 시 청구기호/대출 상태, 미로그인/미선택 시 내 도서관 확인 CTA) */}
                            <div className={`${effectiveLibrary ? 'pt-4 pb-1' : 'py-2'} border-t border-gray-100 flex flex-col gap-2.5`}>
                                {effectiveLibrary ? (
                                    <>
                                        {/* 1행: 설정한 도서관 선택기 */}
                                        <div className="flex items-center min-w-0">
                                            <LibrarySelector
                                                source="book_detail_change"
                                                autoOpen={shouldAutoOpenLibrary}
                                                displayLibrary={effectiveLibrary}
                                                onTriggerClick={!user ? handleGuestLibraryChange : undefined}
                                                onClose={() => setShouldAutoOpenLibrary(false)}
                                            />
                                        </div>

                                        {/* 2행: 청구기호 & 대출 상태 뱃지 (모바일: 하단 제보 버튼, PC: 우측 제보 버튼) */}
                                        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between sm:flex-wrap gap-2 pt-0.5">
                                            <div className="flex items-center gap-3 flex-wrap">
                                                {isCheckingStatus ? (
                                                    <span className="inline-block w-36 h-7 bg-gray-100 rounded-md animate-pulse" />
                                                ) : (
                                                    <>
                                                        {isOwnedWithoutCallno ? (
                                                            <span className="font-bold text-xl md:text-2xl text-gray-800 tracking-tight">
                                                                청구기호 미제공
                                                            </span>
                                                        ) : (
                                                            <span className={`font-bold text-xl md:text-2xl tracking-normal ${displayCallNo === '보유 정보 없음' || displayCallNo === '청구기호 없음' ? 'text-gray-400' : 'text-gray-900'
                                                                }`}>
                                                                {(() => {
                                                                    const normalizedVol = book.vol ? String(book.vol).replace(/^-+/, '').trim() : '';
                                                                    const hasVolOrCopy = (displayCallNo.match(/-/g) || []).length >= 2 || displayCallNo.includes('=');
                                                                    if (normalizedVol && effectiveLibrary && !PLACEHOLDER_CALL_NOS.includes(displayCallNo) && !hasVolOrCopy) {
                                                                        return `${displayCallNo}-${normalizedVol}`;
                                                                    }
                                                                    return displayCallNo;
                                                                })()}
                                                            </span>
                                                        )}
                                                        {normalizedStatus && normalizedStatus.status !== "확인중" && (
                                                            <span className={`inline-flex items-center justify-center px-3 py-1.5 rounded-full text-xs font-bold leading-none text-center ${normalizedStatus.available === true
                                                                ? "bg-[#ECFDF5] text-[#059669] border border-emerald-200"
                                                                : normalizedStatus.available === false
                                                                    ? "bg-red-50 text-red-600 border border-red-200"
                                                                    : normalizedStatus.status === "미소장"
                                                                        ? "bg-[#F3F4F6] text-[#6B7280]"
                                                                        : "bg-white text-gray-600 border border-gray-300"
                                                                }`}>
                                                                {normalizedStatus.status}
                                                            </span>
                                                        )}
                                                        {isOwnedWithoutCallno && libraryHomepage && (
                                                            <a
                                                                href={libraryHomepage}
                                                                target="_blank"
                                                                rel="noopener noreferrer"
                                                                className="text-xs font-semibold text-amber-700 underline underline-offset-4"
                                                            >
                                                                도서관 홈페이지 확인 ↗
                                                            </a>
                                                        )}
                                                    </>
                                                )}
                                            </div>
                                            <button
                                                onClick={() => {
                                                    sendGAEvent('click_report_error', { book_id: book.id });
                                                    window.open('https://docs.google.com/forms/d/e/1FAIpQLSflKo4QGT_7DUZiwq-w_5lo2ubEDQtJqVsGeX2fsp5P778vhQ/viewform?usp=dialog', '_blank');
                                                }}
                                                className="flex items-center gap-1 text-gray-400 hover:text-gray-600 active:text-gray-600 text-xs font-medium transition-colors shrink-0 self-start sm:self-auto"
                                            >
                                                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m16 2 2 2-7 7H9v-2l7-7Z" /><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 1 1-7.6-11.7 8.38 8.38 0 0 1 3.8.9" /><path d="M12 22v-4" /></svg>
                                                정보가 다른가요? 제보하기
                                            </button>
                                        </div>
                                    </>
                                ) : (
                                    /* 미로그인 또는 도서관 미선택 상태 -> 미로그인 시 로그인 모달, 로그인 시 전국 도서관 선택 바텀시트 오픈 */
                                    <LibrarySelector
                                        source="book_detail"
                                        autoOpen={shouldAutoOpenLibrary}
                                        onClose={() => setShouldAutoOpenLibrary(false)}
                                        customTrigger={(open) => (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    if (!user) {
                                                        handleGuestLibraryChange();
                                                        return;
                                                    }
                                                    sendGAEvent('click_library_cta', { source: 'book_detail', authenticated: true });
                                                    open();
                                                }}
                                                className="-mx-2 px-2 py-2.5 w-[calc(100%+1rem)] min-h-[52px] text-left flex items-center justify-between rounded-xl active:bg-gray-50 active:scale-[0.99] transition-all cursor-pointer outline-none focus:outline-none"
                                            >
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    <MapPin className="w-[18px] h-[18px] text-gray-500 shrink-0" />
                                                    <div className="flex flex-col gap-0.5 min-w-0">
                                                        <div className="text-sm font-semibold text-gray-800 leading-snug break-keep">
                                                            우리 동네 도서관에 지금 있을까?
                                                        </div>
                                                        <p className="text-xs text-gray-500 font-normal leading-snug break-keep">
                                                            전국 1,600+ 공공도서관 실시간 대출 확인
                                                        </p>
                                                    </div>
                                                </div>
                                                <span className="inline-flex items-center justify-center px-3 py-1.5 rounded-full bg-white border border-gray-200 text-xs font-semibold text-gray-700 shrink-0 ml-2">
                                                    확인하기
                                                </span>
                                            </button>
                                        )}
                                    />
                                )}
                            </div>
                        </div>

                        {/* Save & Share Area */}
                        <div className="mt-2 pt-6 border-t border-gray-100 flex gap-3 items-end">
                            <div className="relative z-20">
                                <button
                                    onClick={handleToggleSave}
                                    disabled={isToggling}
                                    className={`w-14 h-14 rounded-lg flex items-center justify-center transition-all transform active:scale-[0.98] border disabled:opacity-60 disabled:cursor-not-allowed ${isSaved
                                        ? "bg-brand-primary/5 text-brand-primary border-brand-primary/30"
                                        : "bg-white text-gray-600 border-gray-200"
                                        }`}
                                    title={isSaved ? "찜 취소" : "찜하기"}
                                >
                                    <Heart className={`w-6 h-6 transition-all ${isSaved ? "fill-current" : ""}`} />
                                </button>
                            </div>
                            <button
                                onClick={handleShare}
                                className="w-14 h-14 flex items-center justify-center bg-white text-gray-600 rounded-lg transition-colors border border-gray-200 active:scale-[0.98] transform"
                                title="공유하기"
                            >
                                <Share2 className="w-6 h-6" />
                            </button>
                            <Button
                                variant={ctaProps.variant}
                                size="lg"
                                onClick={handleBuyKyobo}
                                className={ctaProps.className}
                            >
                                <span className={`text-[10px] font-medium leading-none ${ctaProps.variant === 'primary' ? 'text-white/80' : 'text-gray-400'}`}>
                                    {ctaProps.subText}
                                </span>
                                <div className={`flex items-center font-bold text-sm leading-none ${ctaProps.variant === 'primary' ? 'text-white' : 'text-gray-700'}`}>
                                    <ShoppingCart className="w-4 h-4 mr-1.5 shrink-0" />
                                    <span className="truncate">{ctaProps.mainText}</span>
                                </div>
                            </Button>
                        </div>

                        {/* 🎯 소속 큐레이션 전체 보기 배너 제거됨 (하단 추천 섹션 및 상단 태그 칩과 중복 해소) */}
                    </div>
                </div>
            </div>

            {/* Book Description Section */}
            <div className="mt-12 max-w-4xl mx-auto px-6">
                <h3 className="text-lg font-bold text-gray-900 mb-4 flex items-center gap-2">
                    도서 소개
                </h3>
                <div className="text-gray-600 leading-relaxed text-sm md:text-base font-medium">
                    {book.description ? (
                        <div
                            dangerouslySetInnerHTML={{ __html: sanitizeDescriptionHtml(book.description) }}
                            className="prose prose-sm max-w-none prose-p:mb-3 prose-strong:text-brand-primary"
                        />
                    ) : (
                        <p className="text-gray-400 italic">등록된 도서 소개 정보가 없습니다.</p>
                    )}
                </div>
            </div>

            {/* Book Review & Badge Section */}
            <BookReviewSection bookId={book.id} bookTitle={book.title} />

            {/* Recommendations Section 1: Representative/Textbook Curation (bg-muted-bg) */}
            {curationRecommended && curationRecommended.length > 0 && (() => {
                const primaryTag = getPrimaryCurationTag(book.curation_tag);
                const gradeTag = extractGradeTag(book.curation_tag);
                const ageKey = getAgeGroupKey(book.age);
                const primaryHref = getCurationMoreLink({
                    curation: primaryTag,
                    tag: gradeTag,
                    age: ageKey,
                });

                return (
                    <div className="bg-muted-bg pt-8 pb-10 mt-12 w-full px-6">
                        <div className="max-w-4xl mx-auto">
                            <div className="flex items-end justify-between mb-6 px-2">
                                <div className="flex flex-col gap-0.5">
                                    <span className="text-[12px] font-semibold text-gray-500 tracking-tight">
                                        이 책과 함께 읽으면 좋은
                                    </span>
                                    <h3 className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight leading-tight">
                                        {formatCurationTag(primaryTag) || '추천'} 책 추천 리스트
                                    </h3>
                                </div>
                                <Link
                                    href={primaryHref}
                                    className="text-gray-950 p-1 mb-0.5"
                                    aria-label="더보기"
                                >
                                    <ChevronRight className="w-6 h-6" />
                                </Link>
                            </div>
                            <div className="overflow-x-auto scrollbar-hide -mx-6">
                                <div className="flex gap-2.5 sm:gap-4 pb-2 pl-6 w-max min-w-full">
                                    {curationRecommended.map((b) => (
                                        <div key={`curation-rec-${b.id}`} className="flex-shrink-0 w-[140px] sm:w-[190px]">
                                            <BookCard key={b.id} book={b} />
                                        </div>
                                    ))}
                                    <div className="shrink-0 w-2 sm:w-0" aria-hidden="true" />
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Recommendations Section 2: Age Group Popular (bg-white) */}
            {ageRecommended && ageRecommended.length > 0 && (() => {
                const ageKey = getAgeGroupKey(book.age);
                const ageHref = getCurationMoreLink({
                    age: ageKey,
                    sort: 'popular',
                });

                return (
                    <div className="bg-white pt-8 pb-10 w-full px-6">
                        <div className="max-w-4xl mx-auto">
                            <div className="flex items-end justify-between mb-6 px-2">
                                <div className="flex flex-col gap-0.5">
                                    <span className="text-[12px] font-semibold text-gray-500 tracking-tight">
                                        또래 아이들이 많이 보는
                                    </span>
                                    <h3 className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight leading-tight">
                                        {getAgeDisplayLabel(book.age)} 책 추천 리스트
                                    </h3>
                                </div>
                                <Link
                                    href={ageHref}
                                    className="text-gray-950 p-1 mb-0.5"
                                    aria-label="더보기"
                                >
                                    <ChevronRight className="w-6 h-6" />
                                </Link>
                            </div>
                            <div className="overflow-x-auto scrollbar-hide -mx-6">
                                <div className="flex gap-2.5 sm:gap-4 pb-2 pl-6 w-max min-w-full">
                                    {ageRecommended.map((b) => (
                                        <div key={`age-rec-${b.id}`} className="flex-shrink-0 w-[140px] sm:w-[190px]">
                                            <BookCard key={b.id} book={b} />
                                        </div>
                                    ))}
                                    <div className="shrink-0 w-2 sm:w-0" aria-hidden="true" />
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Recommendations Section 3: AI Topic Curation (bg-muted-bg, rendered when distinct topic exists) */}
            {topicRecommended && topicRecommended.length > 0 && (() => {
                const topicTag = getTopicCurationTag(book.curation_tag);
                const gradeTag = extractGradeTag(book.curation_tag);
                const ageKey = getAgeGroupKey(book.age);
                const topicHref = getCurationMoreLink({
                    curation: topicTag,
                    age: ageKey,
                    tag: gradeTag,
                });

                return (
                    <div className="bg-muted-bg pt-8 pb-10 w-full px-6">
                        <div className="max-w-4xl mx-auto">
                            <div className="flex items-end justify-between mb-6 px-2">
                                <div className="flex flex-col gap-0.5">
                                    <span className="text-[12px] font-semibold text-gray-500 tracking-tight">
                                        이 책과 비슷한 주제의
                                    </span>
                                    <h3 className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight leading-tight">
                                        {formatCurationTag(topicTag) || '주제별'} 책 추천 리스트
                                    </h3>
                                </div>
                                <Link
                                    href={topicHref}
                                    className="text-gray-950 p-1 mb-0.5"
                                    aria-label="더보기"
                                >
                                    <ChevronRight className="w-6 h-6" />
                                </Link>
                            </div>
                            <div className="overflow-x-auto scrollbar-hide -mx-6">
                                <div className="flex gap-2.5 sm:gap-4 pb-2 pl-6 w-max min-w-full">
                                    {topicRecommended.map((b) => (
                                        <div key={`topic-rec-${b.id}`} className="flex-shrink-0 w-[140px] sm:w-[190px]">
                                            <BookCard key={b.id} book={b} />
                                        </div>
                                    ))}
                                    <div className="shrink-0 w-2 sm:w-0" aria-hidden="true" />
                                </div>
                            </div>
                        </div>
                    </div>
                );
            })()}

            {/* Recommendations Section 4: Same Author Books (bg-white if topic section exists, else bg-muted-bg) */}
            {authorRecommended && authorRecommended.length > 0 && (
                <div className={`${topicRecommended && topicRecommended.length > 0 ? 'bg-white' : 'bg-muted-bg'} pt-8 pb-10 w-full px-6`}>
                    <div className="max-w-4xl mx-auto">
                        <div className="flex items-end justify-between mb-6 px-2">
                            <div className="flex flex-col gap-0.5">
                                <span className="text-[12px] font-semibold text-gray-500 tracking-tight">
                                    이 작가의 다른 그림책
                                </span>
                                <h3 className="text-lg sm:text-xl font-bold text-gray-900 tracking-tight leading-tight">
                                    {cleanAuthorName(book.author)} 작가 추천 리스트
                                </h3>
                            </div>
                        </div>
                        <div className="overflow-x-auto scrollbar-hide -mx-6">
                            <div className="flex gap-2.5 sm:gap-4 pb-2 pl-6 w-max min-w-full">
                                {authorRecommended.map((b) => (
                                    <div key={`author-rec-${b.id}`} className="flex-shrink-0 w-[140px] sm:w-[190px]">
                                        <BookCard key={b.id} book={b} />
                                    </div>
                                ))}
                                <div className="shrink-0 w-2 sm:w-0" aria-hidden="true" />
                            </div>
                        </div>
                    </div>
                </div>
            )}

            <LoginPromptModal
                isOpen={isLoginModalOpen}
                onClose={() => {
                    setIsLoginModalOpen(false)
                    if (typeof window !== 'undefined') {
                        sessionStorage.removeItem('pendingAction')
                        sessionStorage.removeItem('returnUrl')
                    }
                }}
                title={loginModalProps.title}
                description={loginModalProps.description}
            />

            {/* WIP 미리보기 모달 (미노출 처리) */}
            {/* <BookPreviewModal
                isOpen={isPreviewModalOpen}
                onClose={() => setIsPreviewModalOpen(false)}
                bookTitle={book.title}
                coverUrl={book.image_url}
                previewUrls={book.preview_urls}
            /> */}
        </main >
    )
}
