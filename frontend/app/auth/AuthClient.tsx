'use client'

import { useState, useEffect, useRef } from 'react'
import { createClient } from '@/lib/supabase'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { PageLoader } from '@/components/ui/PageLoader'
import { sendGAEvent } from '@/lib/analytics'
import { reportBlockingError } from '@/lib/alert'
import { startGoogleOAuthFlow, clearGoogleOAuthStorage, shouldUseDirectGoogleOAuth } from '@/lib/google-oauth'
import { preloadGoogleOneTapScript } from '@/lib/google-one-tap'
import {
    detectInAppBrowser,
    buildAuthCallbackRedirectUrl,
    persistAuthReturnContext,
    resolveAuthenticatedRedirectTarget,
} from '@/lib/inapp-browser'
import BackButton from '@/components/BackButton'
import { useAuth } from '@/context/AuthContext'


export default function AuthClient() {
    const [isLoading, setIsLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [lastProvider, setLastProvider] = useState<string | null>(null)
    const [showQaBtn, setShowQaBtn] = useState(false)
    const router = useRouter()
    const searchParams = useSearchParams()
    const supabase = createClient()
    const { user, isLoading: authLoading } = useAuth()
    const hasTriggeredRef = useRef(false)
    const hasRestoredBridgeRef = useRef(false)
    const hasRedirectedUserRef = useRef(false)
    const isStartingOAuthRef = useRef(false)

    // Preview 및 개발 환경에서 QA 버튼 노출 여부 체크
    useEffect(() => {
        const isDev = process.env.NODE_ENV === 'development'
        const isQaAllowed = process.env.NEXT_PUBLIC_ALLOW_QA_MOCK === 'true'
        const isVercelPreview = process.env.NEXT_PUBLIC_VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'preview'
        const isNonProdDomain = typeof window !== 'undefined' &&
            !window.location.hostname.includes('checkjari.com') &&
            window.location.hostname !== 'www.checkjari.com'

        if (isDev || isQaAllowed || isVercelPreview || isNonProdDomain) {
            setShowQaBtn(true)
        }
    }, [])

    // 일반 브라우저에서 진입 시 Google One Tap 스크립트만 백그라운드 프리로드 (바텀팝업은 Google 버튼 클릭 시에만 노출)
    useEffect(() => {
        if (detectInAppBrowser(navigator.userAgent).isInApp) return
        if (!shouldUseDirectGoogleOAuth(window.location.hostname)) return
        preloadGoogleOneTapScript().catch(() => { })
    }, [])

    // BFCache (뒤로가기 페이지 복원) 대응: 스피너 상태 초기화 및 oauth_in_progress 정리
    useEffect(() => {
        const handlePageShow = (event: PageTransitionEvent) => {
            isStartingOAuthRef.current = false
            setIsLoading(false)
            if (sessionStorage.getItem('oauth_in_progress')) {
                sessionStorage.removeItem('oauth_in_progress')
            }
            clearGoogleOAuthStorage()
        }
        window.addEventListener('pageshow', handlePageShow)
        return () => window.removeEventListener('pageshow', handlePageShow)
    }, [])

    useEffect(() => {
        if (authLoading) return

        // 인앱 → 외부 브라우저 브릿지로 넘어온 경우: 원래 보던 페이지·대기 액션을 검증 후 1회 복원
        // (외부 브라우저에 이미 로그인되어 있어도 보던 페이지로 복귀되도록 로그인 상태 확인보다 먼저 수행)
        const bridgedReturnUrl = searchParams.get('returnUrl')
        const bridgedPendingAction = searchParams.get('pendingAction')
        if (!hasRestoredBridgeRef.current) {
            hasRestoredBridgeRef.current = true
            if (bridgedReturnUrl || bridgedPendingAction) {
                persistAuthReturnContext({
                    returnUrl: bridgedReturnUrl,
                    pendingAction: bridgedPendingAction,
                })
            }
        }

        // 이미 로그인된 사용자가 가입/로그인 페이지로 들어왔거나 인앱 브릿지로 전환된 경우
        if (user) {
            if (hasRedirectedUserRef.current) return
            hasRedirectedUserRef.current = true
            if (sessionStorage.getItem('oauth_in_progress')) sessionStorage.removeItem('oauth_in_progress')
            const targetUrl = resolveAuthenticatedRedirectTarget({
                bridgedReturnUrl,
                bridgedPendingAction,
            })
            router.replace(targetUrl || '/')
            return
        }

        // 외부 OAuth 로그인 페이지(카카오/구글)에서 'Back' 키를 눌러 취소하고 되돌아온 경우
        // (방금 현 마운트에서 OAuth 리다이렉트를 시작한 직후의 리렌더에서는 returnUrl이 지워지지 않도록 보호)
        if (sessionStorage.getItem('oauth_in_progress') && !isStartingOAuthRef.current) {
            sessionStorage.removeItem('oauth_in_progress')
            clearGoogleOAuthStorage()
            setIsLoading(false)
            const returnUrl = sessionStorage.getItem('returnUrl')
            if (returnUrl) {
                sessionStorage.removeItem('returnUrl')
                router.replace(returnUrl)
                return
            }
        }

        // 로컬스토리지에서 마지막 로그인 수단 가져오기
        const savedProvider = localStorage.getItem('last_login_provider')
        if (savedProvider) {
            setLastProvider(savedProvider)
        }

        // URL 파라미터에서 에러 확인 (이메일 중복 등)
        const errorCode = searchParams.get('error')
        if (errorCode === 'existing_account') {
            setError('동일한 이메일로 이미 가입된 기록이 있습니다. 다른 소셜 로그인(카카오/구글)을 시도해 보세요.')
        } else if (errorCode === 'auth_failed') {
            setError('로그인 처리 중 오류가 발생했습니다. 다시 시도해 주세요.')
        } else if (errorCode === 'email_required') {
            setError('가입에는 이메일이 필요해요. 다시 로그인하실 때 이메일 제공에 동의해 주세요.')
        }

        // provider 파라미터가 있고 아직 자동 실행하지 않았다면 1회만 실행
        const autoProvider = searchParams.get('provider')
        if (autoProvider && !hasTriggeredRef.current) {
            hasTriggeredRef.current = true

            if (autoProvider === 'kakao') {
                handleKakaoLogin()
            } else if (autoProvider === 'google') {
                handleGoogleLogin()
            }
        }
    }, [user, authLoading, searchParams, router])

    const handleKakaoLogin = async () => {
        isStartingOAuthRef.current = true
        sessionStorage.setItem('oauth_in_progress', 'true')
        setIsLoading(true)
        setError(null)
        const activeReturnUrl = searchParams.get('returnUrl') || sessionStorage.getItem('returnUrl')
        const activePendingAction = searchParams.get('pendingAction') || sessionStorage.getItem('pendingAction')
        persistAuthReturnContext({
            returnUrl: activeReturnUrl,
            pendingAction: activePendingAction,
        })
        sendGAEvent('login_attempt', { method: 'kakao' })
        localStorage.setItem('last_login_provider', 'kakao')
        try {
            const { error } = await supabase.auth.signInWithOAuth({
                provider: 'kakao',
                options: {
                    redirectTo: buildAuthCallbackRedirectUrl({
                        origin: window.location.origin,
                        returnUrl: activeReturnUrl,
                        pendingAction: activePendingAction,
                    }),
                },
            })
            if (error) throw error
        } catch (err: any) {
            isStartingOAuthRef.current = false
            reportBlockingError('auth_oauth_failed', `kakao:${err?.status || err?.name || 'error'}`)
            sessionStorage.removeItem('oauth_in_progress')
            setError('카카오 로그인 중 오류가 발생했습니다.')
            setIsLoading(false)
        }
    }

    const handleGoogleLogin = async () => {
        isStartingOAuthRef.current = true
        sessionStorage.setItem('oauth_in_progress', 'true')
        setIsLoading(true)
        setError(null)
        const activeReturnUrl = searchParams.get('returnUrl') || sessionStorage.getItem('returnUrl')
        const activePendingAction = searchParams.get('pendingAction') || sessionStorage.getItem('pendingAction')
        persistAuthReturnContext({
            returnUrl: activeReturnUrl,
            pendingAction: activePendingAction,
        })
        sendGAEvent('login_attempt', { method: 'google' })
        localStorage.setItem('last_login_provider', 'google')
        try {
            const result = await startGoogleOAuthFlow(supabase)
            if (result.outcome === 'dismissed') {
                // 유저가 One Tap 바텀팝업을 직접 닫음 → 버튼 선택 상태로 복귀
                isStartingOAuthRef.current = false
                sessionStorage.removeItem('oauth_in_progress')
                setIsLoading(false)
            } else if (result.outcome === 'external_browser_launched') {
                // 외부 브라우저로 넘어간 뒤 인앱 탭이 먹통으로 남지 않도록 로딩 해제
                isStartingOAuthRef.current = false
                sessionStorage.removeItem('oauth_in_progress')
                setTimeout(() => setIsLoading(false), 1500)
            }
        } catch (err: any) {
            isStartingOAuthRef.current = false
            reportBlockingError('auth_oauth_failed', `google:${err?.status || err?.name || 'error'}`)
            sessionStorage.removeItem('oauth_in_progress')
            clearGoogleOAuthStorage()
            setError('구글 로그인 중 오류가 발생했습니다.')
            setIsLoading(false)
        }
    }

    return (
        <div className="min-h-screen flex flex-col items-center justify-center bg-white px-6 pb-20 relative">
            {/* 뒤로가기 버튼 */}
            <div className="absolute top-6 left-6">
                <BackButton />
            </div>

            <div className="w-full max-w-[320px] flex flex-col items-center text-center">
                {/* 로고 */}
                <img
                    src="/logo.png"
                    alt="책자리"
                    className="w-16 h-auto mb-8"
                />

                {/* USP 텍스트 */}
                <div className="space-y-3 mb-12">
                    <h1 className="text-2xl font-bold text-gray-900 leading-snug whitespace-pre-wrap">
                        도서관 헛걸음은 그만,{'\n'}
                        책자리로 확인하세요!
                    </h1>
                    <p className="text-gray-500 text-sm leading-relaxed whitespace-pre-wrap">
                        우리 아이 맞춤 도서 추천부터{'\n'}
                        대출 가능 여부까지 한 번에
                    </p>
                </div>

                {/* 에러 메시지 표시 */}
                {error && (
                    <div className="w-full mb-6 p-4 bg-red-50 border border-red-100 rounded-lg">
                        <p className="text-sm text-red-600 font-medium">{error}</p>
                    </div>
                )}

                {/* 소셜 로그인 버튼 */}
                <div className="w-full space-y-4">
                    {/* 카카오 로그인 */}
                    <div className="relative pt-2">
                        {lastProvider === 'kakao' && (
                            <div className="absolute -top-1 right-0 z-10">
                                <span className="bg-brand-primary text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm">
                                    마지막 로그인
                                </span>
                            </div>
                        )}
                        <Button
                            onClick={handleKakaoLogin}
                            variant="kakao"
                            size="lg"
                            disabled={isLoading}
                            className="w-full relative py-7"
                        >
                            <div className="absolute left-6">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                                    <path d="M12 3C5.373 3 0 7.373 0 12.765c0 3.39 2.15 6.42 5.513 8.212l-1.092 4.098c-.12.45.33.84.72.63l4.62-2.31c.712.09 1.442.138 2.18.138 6.627 0 12-4.373 12-9.765C24 7.373 18.627 3 12 3z" />
                                </svg>
                            </div>
                            <span className="text-[16px] font-semibold">카카오로 로그인</span>
                        </Button>
                    </div>

                    {/* 구글 로그인 */}
                    <div className="relative pt-2">
                        {lastProvider === 'google' && (
                            <div className="absolute -top-1 right-0 z-10">
                                <span className="bg-blue-600 text-white text-[10px] font-bold px-2 py-0.5 rounded-full shadow-sm">
                                    마지막 로그인
                                </span>
                            </div>
                        )}
                        <Button
                            onClick={handleGoogleLogin}
                            variant="google"
                            size="lg"
                            disabled={isLoading}
                            className="w-full relative py-7"
                        >
                            <div className="absolute left-6">
                                <svg width="20" height="20" viewBox="0 0 24 24">
                                    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                                    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                                    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                                    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                                </svg>
                            </div>
                            <span className="text-[16px] font-semibold">Google로 로그인</span>
                        </Button>
                    </div>

                    {/* 약관 고지 */}
                    <p className="text-center text-[12px] text-gray-400 leading-relaxed px-2 pt-1">
                        로그인하면{' '}
                        <a href="/terms" className="underline underline-offset-2">이용약관</a>
                        {' '}및{' '}
                        <a href="/privacy" className="underline underline-offset-2">개인정보처리방침</a>
                        에 동의하는 것으로<br />간주됩니다.
                    </p>

                    {/* QA 테스터 로그인 (개발 및 Preview 환경 전용) */}
                    {showQaBtn && (
                        <Button
                            onClick={() => {
                                localStorage.setItem('supabase.auth.token', 'TEST_QA_TOKEN');
                                sessionStorage.setItem('qa_mode', 'true');
                                // 새 가입 시도 시 이전 QA 상태 초기화하여 가입 웰컴 팝업 보장
                                sessionStorage.removeItem('qa_member_state');
                                sessionStorage.removeItem('qa_saved_nickname');
                                sessionStorage.removeItem('generatedNickname');
                                window.location.href = buildAuthCallbackRedirectUrl({
                                    returnUrl: searchParams.get('returnUrl') || sessionStorage.getItem('returnUrl'),
                                    pendingAction: searchParams.get('pendingAction') || sessionStorage.getItem('pendingAction'),
                                });
                            }}
                            variant="outline"
                            size="lg"
                            className="w-full py-7 border-dashed border-2 border-brand-primary text-brand-primary mt-2"
                        >
                            <span className="text-[16px] font-bold">QA 테스터로 로그인 (개발용)</span>
                        </Button>
                    )}
                </div>
            </div>
            {isLoading && <PageLoader />}
        </div>
    )
}
