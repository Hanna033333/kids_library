export interface ParsedPreferredLibrary {
    name: string | null
    code: string | null
}

export interface LibrarySyncDecision {
    action: 'apply_db' | 'backfill_db' | 'none'
    name: string | null
    code: string | null
    dbBackfillValue: string | null
}

const PAREN_CODE_RE = /^(.+?)\s*\((\d{5,})\)$/
const PIPE_CODE_RE = /^(.+?)\|(\d{5,})$/

/**
 * DB `members.preferred_library` 문자열을 `{ name, code }`로 파싱한다.
 * - `"판교도서관 (141231)"` -> `{ name: "판교도서관", code: "141231" }`
 * - `"판교도서관|141231"` -> `{ name: "판교도서관", code: "141231" }`
 * - `"판교도서관"` -> `{ name: "판교도서관", code: null }`
 */
export function parsePreferredLibrary(raw: string | null | undefined): ParsedPreferredLibrary {
    if (!raw) return { name: null, code: null }
    const trimmed = raw.trim()
    if (!trimmed) return { name: null, code: null }

    const parenMatch = trimmed.match(PAREN_CODE_RE)
    if (parenMatch) {
        return {
            name: parenMatch[1].trim() || null,
            code: parenMatch[2].trim() || null,
        }
    }

    const pipeMatch = trimmed.match(PIPE_CODE_RE)
    if (pipeMatch) {
        return {
            name: pipeMatch[1].trim() || null,
            code: pipeMatch[2].trim() || null,
        }
    }

    return { name: trimmed, code: null }
}

/**
 * 도서관명과 6자리 기관코드를 `members.preferred_library` 저장 포맷으로 직렬화한다.
 * 이미 포맷된 문자열이 들어와도 중복 감싸지 않도록 멱등성을 보장한다.
 */
export function formatPreferredLibrary(
    name: string | null | undefined,
    code?: string | null
): string | null {
    const parsed = parsePreferredLibrary(name)
    if (!parsed.name) return null

    const cleanCode = (code ?? parsed.code ?? '').trim()
    return cleanCode ? `${parsed.name} (${cleanCode})` : parsed.name
}

/**
 * 로그인 직후 또는 앱 마운트 시 DB `members.preferred_library`와 `localStorage` 간 동기화 방향을 결정한다.
 * 1) DB에 값이 있으면 DB를 단일 진실 공급원(SSOT)으로 적용 (단, DB에 코드가 없고 로컬에 같은 도서관의 코드가 있으면 코드 보강 백필)
 * 2) DB가 비어(`NULL`) 있고 로컬에 기존 선택 도서관이 있으면 DB로 자동 백필 (기존 회원 마이그레이션)
 */
export function resolveLibrarySyncDecision(params: {
    dbRaw: string | null | undefined
    localName: string | null | undefined
    localCode: string | null | undefined
}): LibrarySyncDecision {
    const db = parsePreferredLibrary(params.dbRaw)
    const localName = params.localName?.trim() || null
    const localCode = params.localCode?.trim() || null

    if (db.name) {
        if (!db.code && localName === db.name && localCode) {
            return {
                action: 'backfill_db',
                name: db.name,
                code: localCode,
                dbBackfillValue: formatPreferredLibrary(db.name, localCode),
            }
        }
        return {
            action: 'apply_db',
            name: db.name,
            code: db.code,
            dbBackfillValue: null,
        }
    }

    if (localName) {
        return {
            action: 'backfill_db',
            name: localName,
            code: localCode,
            dbBackfillValue: formatPreferredLibrary(localName, localCode),
        }
    }

    return {
        action: 'none',
        name: null,
        code: null,
        dbBackfillValue: null,
    }
}
