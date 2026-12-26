export interface ShareEnvironmentDeps {
    userAgent?: string
    maxTouchPoints?: number
    share?: (data: ShareData) => Promise<void>
    canShare?: (data: ShareData) => boolean
    writeText?: (text: string) => Promise<void>
}

export interface ShareResult {
    method: 'native_share' | 'clipboard'
    completed: boolean
}

export interface BookListShareUrlParams {
    origin: string
    pathname: string
    curation?: string
    age?: string
    tag?: string
    q?: string
    author?: string
    sort?: string
    defaultSort?: string
}

const SHARE_AGE_LABELS: Record<string, string> = {
    '0-3': '0~3세',
    '4-7': '4~7세',
    '8-12': '8~12세',
    '13+': '13세 이상',
    'teen': '13세 이상',
}

function formatShareTagLabel(tag: string): string {
    const gradeMatch = tag.match(/^초등\s*([1-6])학년$/)
    if (gradeMatch) {
        return `초등 ${gradeMatch[1]}학년`
    }
    return tag
}

/**
 * 도서 리스트 페이지의 현재 선택된 모든 필터 상태(큐레이션, 연령, 학년 태그, 검색어, 작가, 정렬)를
 * 쿼리스트링에 보존한 공유 URL을 생성한다.
 * 경로 자체에 이미 포함된 슬러그(/collections/curation/*, /collections/age/*, /collections/research-council)는
 * 중복 쿼리 파라미터로 추가하지 않으며, 기본 정렬과 동일한 sort 값도 생략해 깔끔한 URL을 유지한다.
 */
export function buildBookListShareUrl({
    origin,
    pathname,
    curation,
    age,
    tag,
    q,
    author,
    sort,
    defaultSort = 'title',
}: BookListShareUrlParams): string {
    const cleanOrigin = origin.replace(/\/$/, '')
    const cleanPath = pathname || '/books'

    const isCurationSlugPath =
        cleanPath.startsWith('/collections/curation/') ||
        cleanPath === '/collections/research-council'
    const isAgeSlugPath = cleanPath.startsWith('/collections/age/')
    const pathAgeSegment = isAgeSlugPath
        ? cleanPath.split('/collections/age/')[1]?.split('/')[0] || ''
        : ''
    const normalizedPathAge = pathAgeSegment === 'teen' ? '13+' : pathAgeSegment

    const cleanCuration = curation?.trim() || ''
    const cleanAge = age && age !== '전체' && age !== 'all' ? (age === 'teen' ? '13+' : age.trim()) : ''
    const cleanTag = tag && tag !== '전체' && tag !== 'all' ? tag.trim() : ''
    const cleanQuery = q?.trim() || ''
    const cleanAuthor = author?.trim() || ''
    const cleanSort = sort?.trim() || ''

    const params = new URLSearchParams()

    if (cleanCuration && !isCurationSlugPath) {
        params.set('curation', cleanCuration)
    }

    if (cleanAge && (!isAgeSlugPath || cleanAge !== normalizedPathAge)) {
        params.set('age', cleanAge)
    }

    if (cleanTag) {
        params.set('tag', cleanTag)
    }

    if (cleanQuery) {
        params.set('q', cleanQuery)
    }

    if (cleanAuthor) {
        params.set('author', cleanAuthor)
    }

    if (cleanSort && cleanSort !== defaultSort) {
        params.set('sort', cleanSort)
    }

    params.set('utm_source', 'share')
    params.set('utm_medium', 'social')

    const campaign = cleanCuration
        ? `curation_${cleanCuration}`
        : cleanAge
            ? `age_${cleanAge}`
            : cleanAuthor
                ? `author_${cleanAuthor}`
                : cleanQuery
                    ? 'search'
                    : 'book_list'
    params.set('utm_campaign', campaign)

    return `${cleanOrigin}${cleanPath}?${params.toString()}`
}

/**
 * 도서 리스트 공유 시트에 표시할 제목을 조립한다.
 * 선택된 연령/학년 필터가 기본 타이틀에 아직 포함되어 있지 않으면 괄호로 덧붙여 맥락을 명확히 전달한다.
 */
export function buildBookListShareTitle(params: {
    baseTitle: string
    age?: string
    tag?: string
    q?: string
}): string {
    const { baseTitle, age, tag, q } = params
    const trimmedQuery = q?.trim() || ''
    let titleCore = baseTitle.trim() || '추천 도서'

    if (trimmedQuery && titleCore === '도서 검색') {
        titleCore = `'${trimmedQuery}' 도서 검색`
    }

    const badges: string[] = []
    if (tag && tag !== '전체' && tag !== 'all') {
        const tagLabel = formatShareTagLabel(tag.trim())
        if (tagLabel && !titleCore.includes(tagLabel)) {
            badges.push(tagLabel)
        }
    }
    if (age && age !== '전체' && age !== 'all') {
        const ageLabel = SHARE_AGE_LABELS[age.trim()] || age.trim()
        if (ageLabel && !titleCore.includes(ageLabel)) {
            badges.push(ageLabel)
        }
    }

    const suffix = badges.length > 0 ? ` (${badges.join(' · ')})` : ''
    return `책자리 - ${titleCore}${suffix}`
}

export type ParsedBookIdParam =
    | { kind: 'exact'; id: number }
    | { kind: 'redirect'; cleanId: string }
    | { kind: 'invalid' }

/**
 * 모바일/태블릿(iOS, iPadOS, Android) 환경일 때만 네이티브 공유 시트를 허용한다.
 * macOS/Windows 등 데스크톱 PC 브라우저는 navigator.share가 존재하더라도
 * OS 공유 팝업 대신 즉시 클립보드 복사로 연결하여 원클릭 붙여넣기 UX와 URL 정합성을 보장한다.
 */
export function isMobileShareEnvironment(userAgent: string, maxTouchPoints = 0): boolean {
    const ua = userAgent || ''
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) {
        return true
    }
    // iPadOS Safari 데스크톱 모드 (Macintosh UA + 멀티터치 지원)
    if (/Macintosh/i.test(ua) && maxTouchPoints > 1) {
        return true
    }
    return false
}

/**
 * URL 공유 시 text 필드를 함께 전달하면 macOS/iOS 공유 시트('복사하기' 및 카카오톡 전달)에서
 * url과 text가 공백 없이 이어붙어(예: https://checkjari.com/book/11757물고기를...) 404를 유발한다.
 * 따라서 링크 공유 페이로드에는 title과 순수 url만 포함하고 미리보기는 페이지 OG 메타태그에 위임한다.
 */
export function buildNativeUrlSharePayload(params: { title?: string; url: string }): ShareData {
    const cleanUrl = params.url.trim()
    if (params.title) {
        return { title: params.title, url: cleanUrl }
    }
    return { url: cleanUrl }
}

function legacyCopyToClipboard(text: string): boolean {
    if (typeof document === 'undefined') return false
    try {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.setAttribute('readonly', '')
        textarea.style.position = 'fixed'
        textarea.style.top = '-9999px'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(textarea)
        return ok
    } catch {
        return false
    }
}

async function copyToClipboard(text: string, customWriteText?: (t: string) => Promise<void>): Promise<boolean> {
    const writeFn =
        customWriteText ??
        (typeof navigator !== 'undefined' && navigator.clipboard?.writeText
            ? navigator.clipboard.writeText.bind(navigator.clipboard)
            : undefined)

    if (writeFn) {
        try {
            await writeFn(text)
            return true
        } catch {
            // 비보안 컨텍스트 또는 일부 인앱 WebView 제한 시 execCommand 폴백 시도
        }
    }
    return legacyCopyToClipboard(text)
}

function resolveEnv(deps?: ShareEnvironmentDeps) {
    const nav = typeof navigator !== 'undefined' ? navigator : undefined
    return {
        userAgent: deps?.userAgent ?? nav?.userAgent ?? '',
        maxTouchPoints: deps?.maxTouchPoints ?? nav?.maxTouchPoints ?? 0,
        share:
            deps?.share ??
            (nav && typeof nav.share === 'function' ? nav.share.bind(nav) : undefined),
        canShare:
            deps?.canShare ??
            (nav && typeof nav.canShare === 'function' ? nav.canShare.bind(nav) : undefined),
        writeText: deps?.writeText,
    }
}

export async function shareLink(
    params: { title?: string; url: string },
    deps?: ShareEnvironmentDeps
): Promise<ShareResult> {
    const cleanUrl = params.url.trim()
    if (!cleanUrl) {
        return { method: 'clipboard', completed: false }
    }

    const env = resolveEnv(deps)
    const payload = buildNativeUrlSharePayload({ title: params.title, url: cleanUrl })
    const canUseNative =
        isMobileShareEnvironment(env.userAgent, env.maxTouchPoints) &&
        typeof env.share === 'function' &&
        (!env.canShare || env.canShare(payload))

    if (canUseNative && env.share) {
        try {
            await env.share(payload)
            return { method: 'native_share', completed: true }
        } catch (err: unknown) {
            if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
                return { method: 'native_share', completed: false }
            }
            // 인앱 브라우저 등에서 navigator.share 호출이 실패하면 클립보드 복사로 안전 폴백
        }
    }

    const copied = await copyToClipboard(cleanUrl, env.writeText)
    return { method: 'clipboard', completed: copied }
}

export async function shareTextContent(
    params: { title?: string; text: string },
    deps?: ShareEnvironmentDeps
): Promise<ShareResult> {
    const text = params.text.trim()
    if (!text) {
        return { method: 'clipboard', completed: false }
    }

    const env = resolveEnv(deps)
    const payload: ShareData = params.title ? { title: params.title, text } : { text }
    const canUseNative =
        isMobileShareEnvironment(env.userAgent, env.maxTouchPoints) &&
        typeof env.share === 'function' &&
        (!env.canShare || env.canShare(payload))

    if (canUseNative && env.share) {
        try {
            await env.share(payload)
            return { method: 'native_share', completed: true }
        } catch (err: unknown) {
            if (err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError') {
                return { method: 'native_share', completed: false }
            }
        }
    }

    const copied = await copyToClipboard(text, env.writeText)
    return { method: 'clipboard', completed: copied }
}

/**
 * /book/[id] 라우트 파라미터 검증 및 오염 URL 복구.
 * 카카오톡 등에서 URL 뒤에 한글/문장부호가 공백 없이 붙은 링크(예: /book/11757물고기를, /book/11757도)로
 * 진입하더라도 404 대신 정상 도서 ID(/book/11757)로 안전하게 복구할 수 있도록 판별한다.
 */
export function parseBookIdParam(rawParam: string): ParsedBookIdParam {
    if (!rawParam || typeof rawParam !== 'string') {
        return { kind: 'invalid' }
    }

    let decoded = rawParam.trim()
    try {
        decoded = decodeURIComponent(decoded).trim()
    } catch {
        // 잘못된 퍼센트 인코딩은 원본 문자열 기준으로 검사
    }

    if (/^[1-9]\d*$/.test(decoded)) {
        const numericId = Number(decoded)
        if (Number.isSafeInteger(numericId) && numericId > 0) {
            return { kind: 'exact', id: numericId }
        }
        return { kind: 'invalid' }
    }

    const leadingMatch = decoded.match(/^([1-9]\d*)/)
    if (leadingMatch) {
        const cleanId = leadingMatch[1]
        const numericId = Number(cleanId)
        if (Number.isSafeInteger(numericId) && numericId > 0) {
            return { kind: 'redirect', cleanId }
        }
    }

    return { kind: 'invalid' }
}
