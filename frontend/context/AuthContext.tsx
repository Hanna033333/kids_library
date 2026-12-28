'use client'

import React, { createContext, useContext, useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { User, Session } from '@supabase/supabase-js'

const VALID_CHILD_AGES = ['0-3', '4-7', '8-12', '13+'] as const

const normalizeChildAge = (age: string | null | undefined): string | null => {
    if (!age) return null
    return (VALID_CHILD_AGES as readonly string[]).includes(age) ? age : null
}

export type MemberProfileStatus = 'idle' | 'loaded' | 'error'

type MemberProfileResult = {
    status: 'loaded' | 'error'
    preferredChildAge: string | null
    preferredLibrary: string | null
}

type AuthContextType = {
    user: User | null
    session: Session | null
    isLoading: boolean
    preferredChildAge: string | null
    dbPreferredLibrary: string | null
    memberProfileStatus: MemberProfileStatus
    updatePreferredChildAge: (age: string | null) => Promise<boolean>
    signOut: () => Promise<void>
}

export const AuthContext = createContext<AuthContextType>({
    user: null,
    session: null,
    isLoading: true,
    preferredChildAge: null,
    dbPreferredLibrary: null,
    memberProfileStatus: 'idle',
    updatePreferredChildAge: async () => false,
    signOut: async () => { },
})

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
    const [user, setUser] = useState<User | null>(null)
    const [session, setSession] = useState<Session | null>(null)
    const [isLoading, setIsLoading] = useState(true)
    const [preferredChildAge, setPreferredChildAge] = useState<string | null>(null)
    const [dbPreferredLibrary, setDbPreferredLibrary] = useState<string | null>(null)
    const [memberProfileStatus, setMemberProfileStatus] = useState<MemberProfileStatus>('idle')

    const inFlightProfileRef = useRef<{ userId: string; promise: Promise<MemberProfileResult> } | null>(null)
    const loadedProfileRef = useRef<{ userId: string; result: MemberProfileResult } | null>(null)

    const syncLocalPreferredAge = (age: string | null) => {
        if (typeof window === 'undefined') return
        if (age) {
            localStorage.setItem('preferred_child_age', age)
        } else {
            localStorage.removeItem('preferred_child_age')
        }
    }

    // members 테이블에서 preferred_child_age와 preferred_library를 단일 쿼리로 함께 조회 (동시/중복 호출 제거)
    const fetchMemberProfile = async (userId: string): Promise<MemberProfileResult> => {
        if (loadedProfileRef.current?.userId === userId) {
            return loadedProfileRef.current.result
        }
        if (inFlightProfileRef.current?.userId === userId) {
            return inFlightProfileRef.current.promise
        }

        const promise = (async (): Promise<MemberProfileResult> => {
            try {
                const queryPromise = supabase
                    .from('members')
                    .select('preferred_child_age, preferred_library')
                    .eq('id', userId)
                    .maybeSingle()

                const result = await Promise.race([
                    queryPromise,
                    new Promise<{ data: null; error: Error }>((resolve) =>
                        setTimeout(() => resolve({ data: null, error: new Error('timeout') }), 3000)
                    ),
                ])

                if (result.error) {
                    console.warn('member profile fetch skipped:', result.error.message)
                    return { status: 'error', preferredChildAge: null, preferredLibrary: null }
                }

                const row = result.data as {
                    preferred_child_age?: string | null
                    preferred_library?: string | null
                } | null
                const age = normalizeChildAge(row?.preferred_child_age)
                const library = row?.preferred_library ?? null
                syncLocalPreferredAge(age)

                const loaded: MemberProfileResult = {
                    status: 'loaded',
                    preferredChildAge: age,
                    preferredLibrary: library,
                }
                loadedProfileRef.current = { userId, result: loaded }
                return loaded
            } catch (err) {
                console.warn('member profile fetch error:', err)
                return { status: 'error', preferredChildAge: null, preferredLibrary: null }
            } finally {
                if (inFlightProfileRef.current?.userId === userId) {
                    inFlightProfileRef.current = null
                }
            }
        })()

        inFlightProfileRef.current = { userId, promise }
        return promise
    }

    useEffect(() => {
        const applySession = async (nextSession: Session | null) => {
            setSession(nextSession)
            setUser(nextSession?.user ?? null)
            if (nextSession?.user) {
                const profile = await fetchMemberProfile(nextSession.user.id)
                setPreferredChildAge(profile.preferredChildAge)
                setDbPreferredLibrary(profile.preferredLibrary)
                setMemberProfileStatus(profile.status)
            } else {
                loadedProfileRef.current = null
                inFlightProfileRef.current = null
                setPreferredChildAge(null)
                setDbPreferredLibrary(null)
                setMemberProfileStatus('idle')
                syncLocalPreferredAge(null)
            }
        }

        const setData = async () => {
            // Check for QA Mock Token first
            const isQaMode = typeof window !== 'undefined' && localStorage.getItem('supabase.auth.token') === 'TEST_QA_TOKEN';
            
            if (isQaMode) {
                const mockUser = {
                    id: '00000000-0000-0000-0000-000000000000',
                    email: 'qa-tester@checkjari.com',
                    app_metadata: { provider: 'kakao' },
                    user_metadata: { provider_id: 'qa-tester-001' }
                } as any;
                setUser(mockUser);
                setSession({ user: mockUser, access_token: 'TEST_QA_TOKEN' } as any);
                const qaAge = normalizeChildAge(sessionStorage.getItem('qa_preferred_child_age'))
                const qaLib = sessionStorage.getItem('qa_preferred_library')
                setPreferredChildAge(qaAge)
                setDbPreferredLibrary(qaLib)
                setMemberProfileStatus('loaded')
                syncLocalPreferredAge(qaAge)
                setIsLoading(false);
                return;
            }

            try {
                const { data: { session }, error } = await supabase.auth.getSession()
                if (error) {
                    console.error("Session fetch error:", error);
                    setPreferredChildAge(null)
                    setDbPreferredLibrary(null)
                    setMemberProfileStatus('error')
                    setIsLoading(false);
                    return;
                }
                await applySession(session)
            } catch (err) {
                console.error("Unexpected auth error:", err);
                setPreferredChildAge(null)
                setDbPreferredLibrary(null)
                setMemberProfileStatus('error')
            } finally {
                setIsLoading(false)
            }
        }

        setData()

        // Also check periodically or on storage events for the mock token in dev
        const handleStorageChange = (e: StorageEvent) => {
            if (e.key === 'supabase.auth.token') {
                setData();
            }
        };
        window.addEventListener('storage', handleStorageChange);

        const { data: { subscription } } = supabase.auth.onAuthStateChange(async (_event, session) => {
            // If we are in QA mode, don't let Supabase override the mock user
            const isQaMode = typeof window !== 'undefined' && localStorage.getItem('supabase.auth.token') === 'TEST_QA_TOKEN';
            if (isQaMode) return;

            await applySession(session)
            setIsLoading(false)
        })

        return () => {
            subscription.unsubscribe()
            window.removeEventListener('storage', handleStorageChange);
        }
    }, [supabase.auth])

    const updatePreferredChildAge = async (age: string | null): Promise<boolean> => {
        const normalized = normalizeChildAge(age)
        setPreferredChildAge(normalized)
        syncLocalPreferredAge(normalized)

        if (user && loadedProfileRef.current?.userId === user.id) {
            loadedProfileRef.current = {
                userId: user.id,
                result: {
                    ...loadedProfileRef.current.result,
                    preferredChildAge: normalized,
                },
            }
        }

        const isQaMode = typeof window !== 'undefined' && (
            sessionStorage.getItem('qa_mode') === 'true' ||
            localStorage.getItem('supabase.auth.token') === 'TEST_QA_TOKEN'
        )
        if (isQaMode) {
            if (normalized) {
                sessionStorage.setItem('qa_preferred_child_age', normalized)
            } else {
                sessionStorage.removeItem('qa_preferred_child_age')
            }
            return true
        }

        if (!user) return false

        try {
            const { error } = await supabase
                .from('members')
                .update({ preferred_child_age: normalized })
                .eq('id', user.id)
            if (error) {
                console.error('preferred_child_age update failed:', error)
                return false
            }
            return true
        } catch (err) {
            console.error('preferred_child_age update error:', err)
            return false
        }
    }

    const signOut = async () => {
        await supabase.auth.signOut()
        loadedProfileRef.current = null
        inFlightProfileRef.current = null
        localStorage.removeItem('supabase.auth.token') // Clear mock token too
        localStorage.removeItem('preferred_child_age')
        localStorage.removeItem('preferred_library')
        localStorage.removeItem('preferred_library_code')
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new Event('checkjari:signout'))
        }
        sessionStorage.removeItem('qa_mode')
        sessionStorage.removeItem('qa_member_state')
        sessionStorage.removeItem('qa_saved_nickname')
        sessionStorage.removeItem('qa_preferred_child_age')
        sessionStorage.removeItem('qa_preferred_library')
        sessionStorage.removeItem('generatedNickname')
        sessionStorage.removeItem('showSignupComplete')
        sessionStorage.removeItem('pendingAction')
        sessionStorage.removeItem('returnUrl')
        localStorage.removeItem('checkjari_auth_return_ctx')
        setUser(null)
        setSession(null)
        setPreferredChildAge(null)
        setDbPreferredLibrary(null)
        setMemberProfileStatus('idle')
    }

    return (
        <AuthContext.Provider value={{ user, session, isLoading, preferredChildAge, dbPreferredLibrary, memberProfileStatus, updatePreferredChildAge, signOut }}>
            {children}
        </AuthContext.Provider>
    )
}

export const useAuth = () => useContext(AuthContext)
