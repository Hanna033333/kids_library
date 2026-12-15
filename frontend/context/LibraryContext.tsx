'use client'

import { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react'
import { useAuth } from '@/context/AuthContext'
import { supabase } from '@/lib/supabase'
import {
    formatPreferredLibrary,
    parsePreferredLibrary,
    resolveLibrarySyncDecision,
} from '@/lib/preferred-library'

export const VERIFIED_LIBRARIES = [
    '광주광역시립무등도서관',
    '부산광역시 강서기적의도서관',
    '서울특별시교육청서울시립어린이도서관',
    '손기정 어린이도서관',
    '송파어린이도서관',
    '수원시립호매실도서관',
    '수지도서관',
    '아이꿈 작은도서관',
    '울산도서관',
    '판교도서관',
    '평택시립장당도서관',
    '하남시 위례도서관',
    '한밭도서관'
] as const

export type LibraryName = string

export function getStoredPreferredLibrary(): LibraryName | null {
    if (typeof window === 'undefined') return null
    const stored = localStorage.getItem('preferred_library')
    if (stored && stored.trim()) {
        return parsePreferredLibrary(stored).name
    }
    return null
}

export function getStoredPreferredLibraryCode(): string | null {
    if (typeof window === 'undefined') return null
    const storedCode = localStorage.getItem('preferred_library_code')
    if (storedCode && storedCode.trim()) {
        return storedCode.trim()
    }
    const storedLib = localStorage.getItem('preferred_library')
    if (storedLib && storedLib.trim()) {
        return parsePreferredLibrary(storedLib).code
    }
    return null
}

function syncLocalStorageLibrary(name: string | null, code: string | null) {
    if (typeof window === 'undefined') return
    if (name) {
        localStorage.setItem('preferred_library', name)
    } else {
        localStorage.removeItem('preferred_library')
    }
    if (name && code) {
        localStorage.setItem('preferred_library_code', code)
    } else {
        localStorage.removeItem('preferred_library_code')
    }
}

interface LibraryContextType {
    selectedLibrary: LibraryName | null
    selectedLibraryCode?: string | null
    isLibrarySynced?: boolean
    setSelectedLibrary: (library: LibraryName, code?: string | null) => void
    availableLibraries: readonly string[]
}

export const LibraryContext = createContext<LibraryContextType | undefined>(undefined)

export function LibraryProvider({ children }: { children: ReactNode }) {
    const { user, isLoading: isAuthLoading } = useAuth()
    const [selectedLibrary, setSelectedLibraryState] = useState<LibraryName | null>(null)
    const [selectedLibraryCode, setSelectedLibraryCodeState] = useState<string | null>(null)
    const [isLibrarySynced, setIsLibrarySynced] = useState<boolean>(false)
    const mutationSeqRef = useRef<number>(0)
    const syncedUserIdRef = useRef<string | null>(null)

    useEffect(() => {
        const stored = getStoredPreferredLibrary()
        const storedCode = getStoredPreferredLibraryCode()
        if (stored) {
            setSelectedLibraryState(stored)
        }
        if (storedCode) {
            setSelectedLibraryCodeState(storedCode)
        }

        const handleSignOut = () => {
            syncedUserIdRef.current = null
            setSelectedLibraryState(null)
            setSelectedLibraryCodeState(null)
        }
        window.addEventListener('checkjari:signout', handleSignOut)
        return () => window.removeEventListener('checkjari:signout', handleSignOut)
    }, [])

    // 로그인 세션 확정 시 DB members.preferred_library <-> localStorage 양방향 동기화
    useEffect(() => {
        if (isAuthLoading) return

        const userId = user?.id ?? null
        if (!userId) {
            syncedUserIdRef.current = null
            setIsLibrarySynced(true)
            return
        }

        if (syncedUserIdRef.current === userId) {
            setIsLibrarySynced(true)
            return
        }

        const isQaMode =
            userId === '00000000-0000-0000-0000-000000000000' ||
            (typeof window !== 'undefined' &&
                (sessionStorage.getItem('qa_mode') === 'true' ||
                    localStorage.getItem('supabase.auth.token') === 'TEST_QA_TOKEN'))

        if (isQaMode) {
            const qaParsed = parsePreferredLibrary(
                typeof window !== 'undefined' ? sessionStorage.getItem('qa_preferred_library') : null
            )
            if (qaParsed.name) {
                setSelectedLibraryState(qaParsed.name)
                setSelectedLibraryCodeState(qaParsed.code)
                syncLocalStorageLibrary(qaParsed.name, qaParsed.code)
            }
            syncedUserIdRef.current = userId
            setIsLibrarySynced(true)
            return
        }

        let isCancelled = false
        const seqAtStart = mutationSeqRef.current
        setIsLibrarySynced(false)

        const syncFromDb = async () => {
            try {
                const queryPromise = supabase
                    .from('members')
                    .select('preferred_library')
                    .eq('id', userId)
                    .maybeSingle()

                const result = await Promise.race([
                    queryPromise,
                    new Promise<{ data: null; error: Error }>((resolve) =>
                        setTimeout(() => resolve({ data: null, error: new Error('timeout') }), 3000)
                    ),
                ])

                if (isCancelled) return

                if (result.error) {
                    console.warn('preferred_library fetch skipped:', result.error.message)
                    return
                }

                // 조회 도중 사용자가 직접 도서관을 새로 선택한 경우 덮어쓰지 않음
                if (mutationSeqRef.current !== seqAtStart) return

                const dbRaw = (result.data as { preferred_library?: string | null } | null)?.preferred_library
                const decision = resolveLibrarySyncDecision({
                    dbRaw,
                    localName: getStoredPreferredLibrary(),
                    localCode: getStoredPreferredLibraryCode(),
                })

                if (decision.action === 'apply_db') {
                    setSelectedLibraryState(decision.name)
                    setSelectedLibraryCodeState(decision.code)
                    syncLocalStorageLibrary(decision.name, decision.code)
                } else if (decision.action === 'backfill_db') {
                    setSelectedLibraryState(decision.name)
                    setSelectedLibraryCodeState(decision.code)
                    syncLocalStorageLibrary(decision.name, decision.code)
                    if (decision.dbBackfillValue) {
                        const { error: backfillError } = await supabase
                            .from('members')
                            .update({ preferred_library: decision.dbBackfillValue })
                            .eq('id', userId)
                        if (backfillError) {
                            console.warn('preferred_library backfill failed:', backfillError.message)
                        }
                    }
                }
            } catch (err) {
                console.warn('preferred_library sync error:', err)
            } finally {
                if (!isCancelled) {
                    syncedUserIdRef.current = userId
                    setIsLibrarySynced(true)
                }
            }
        }

        void syncFromDb()

        return () => {
            isCancelled = true
        }
    }, [user?.id, isAuthLoading])

    const setSelectedLibrary = (library: LibraryName, code?: string | null) => {
        mutationSeqRef.current += 1
        const parsed = parsePreferredLibrary(library)
        const cleanName = parsed.name
        const cleanCode = (code ?? parsed.code ?? '').trim() || null

        setSelectedLibraryState(cleanName)
        setSelectedLibraryCodeState(cleanCode)
        syncLocalStorageLibrary(cleanName, cleanCode)

        const dbValue = formatPreferredLibrary(cleanName, cleanCode)

        const isQaMode =
            typeof window !== 'undefined' &&
            (sessionStorage.getItem('qa_mode') === 'true' ||
                localStorage.getItem('supabase.auth.token') === 'TEST_QA_TOKEN')

        if (isQaMode) {
            if (dbValue) {
                sessionStorage.setItem('qa_preferred_library', dbValue)
            } else {
                sessionStorage.removeItem('qa_preferred_library')
            }
            return
        }

        void (async () => {
            try {
                let targetUserId = user?.id
                if (!targetUserId) {
                    const { data } = await supabase.auth.getSession()
                    targetUserId = data.session?.user?.id
                }
                if (!targetUserId || targetUserId === '00000000-0000-0000-0000-000000000000') return

                const { error } = await supabase
                    .from('members')
                    .update({ preferred_library: dbValue })
                    .eq('id', targetUserId)

                if (error) {
                    console.error('preferred_library update failed:', error)
                }
            } catch (err) {
                console.error('preferred_library update error:', err)
            }
        })()
    }

    return (
        <LibraryContext.Provider
            value={{
                selectedLibrary,
                selectedLibraryCode,
                isLibrarySynced,
                setSelectedLibrary,
                availableLibraries: VERIFIED_LIBRARIES,
            }}
        >
            {children}
        </LibraryContext.Provider>
    )
}

export function useLibrary() {
    const context = useContext(LibraryContext)
    if (context === undefined) {
        throw new Error('useLibrary must be used within a LibraryProvider')
    }
    return context
}
