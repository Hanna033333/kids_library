export type BlockingAlertCode =
  | 'auth_oauth_failed'
  | 'auth_callback_failed'
  | 'auth_signup_failed'
  | 'auth_member_fetch_failed'
  | 'api_unreachable'
  | 'api_gateway_error';

export interface AlertTemplate {
  title: string;
  cause: string;
  action: string;
}

export const ALLOWED_ORIGINS = new Set<string>([
  'https://checkjari.com',
  'https://www.checkjari.com',
]);

export const ALERT_TEMPLATES: Record<BlockingAlertCode, AlertTemplate> = {
  auth_oauth_failed: {
    title: '소셜 로그인 시작이 안 되고 있어요',
    cause: '카카오/구글 로그인 연결 실패',
    action: '직접 로그인 확인 후 점검 요청해 주세요',
  },
  auth_callback_failed: {
    title: '로그인 완료 처리가 막혔어요',
    cause: '로그인 인증 세션 확인 실패',
    action: '직접 로그인 확인 후 점검 요청해 주세요',
  },
  auth_signup_failed: {
    title: '로그인·회원가입이 막혔어요',
    cause: '신규 회원 등록 API 응답 실패/지연',
    action: '직접 로그인 확인 후 점검 요청해 주세요',
  },
  auth_member_fetch_failed: {
    title: '로그인 후 회원 조회가 안 되고 있어요',
    cause: '회원 데이터베이스 조회 오류',
    action: '직접 로그인 확인 후 점검 요청해 주세요',
  },
  api_unreachable: {
    title: '책자리 서버와 연결이 끊겼어요',
    cause: '백엔드 서버 응답 없음 또는 네트워크 타임아웃',
    action: '사이트에서 책 검색이 되는지 바로 확인해 주세요',
  },
  api_gateway_error: {
    title: '책자리 서버가 응답하지 않고 있어요',
    cause: '서버 게이트웨이 오류 (502~504)',
    action: '5분 뒤에도 뜨면 서버 재시작 점검이 필요해요',
  },
};

export function isValidAlertCode(code: unknown): code is BlockingAlertCode {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ALERT_TEMPLATES, code);
}

export function isAllowedRequestOrigin(origin: string | null, referer: string | null): boolean {
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    return true;
  }
  if (referer) {
    try {
      const parsed = new URL(referer);
      return ALLOWED_ORIGINS.has(parsed.origin);
    } catch {
      return false;
    }
  }
  return false;
}

export function sanitizeDetail(detail: unknown): string {
  if (typeof detail !== 'string') return '';
  // 제어문자 및 줄바꿈 제거, 120자 제한 (PII 방지 위해 경로/에러코드만 허용)
  return detail.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

const BOT_UA_REGEX =
  /(?:google|bing|yandex|duckduck|apple|petal|telegram|twitter|slack|discord|baidu|semrush|ahrefs|mj12|dot|roger|uptimerobot|pingdom|statuscake|gpt|claude|perplexity|oai-search|amazon|meta-external|facebook)bot|\bbot\b|spider|crawl|exauser|headlesschrome|phantomjs|lighthouse|slurp|mediapartners|inspectiontool|facebookexternalhit|kakaotalk-scrap|go-http-client/i;

export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  if (!userAgent || typeof userAgent !== 'string') return false;
  return BOT_UA_REGEX.test(userAgent);
}

export interface ClientAlertEnvironment {
  isUnloading?: boolean;
  visibilityState?: string;
  onLine?: boolean;
  userAgent?: string;
  webdriver?: boolean;
}

/**
 * 모바일 페이지 이탈·백그라운드 전환·단말 오프라인·검색 크롤러 봇에서 발생하는
 * 클라이언트 측 fetch 취소(TypeError: Load failed / Failed to fetch) 오탐을 필터링한다.
 * 로그인(auth_*) 및 게이트웨이(502~504) 오류에는 적용하지 않는다.
 */
export function shouldIgnoreClientNetworkAlert(
  code: BlockingAlertCode,
  env: ClientAlertEnvironment
): boolean {
  if (code !== 'api_unreachable') return false;
  if (env.isUnloading) return true;
  if (env.visibilityState === 'hidden') return true;
  if (env.onLine === false) return true;
  if (env.webdriver) return true;
  if (isBotUserAgent(env.userAgent)) return true;
  return false;
}

export function formatFrontendAlertMessage(
  code: BlockingAlertCode,
  detail: string,
  suppressedCount: number = 0,
  now: Date = new Date()
): string {
  const tpl = ALERT_TEMPLATES[code];
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const hh = String(kst.getUTCHours()).padStart(2, '0');
  const mm = String(kst.getUTCMinutes()).padStart(2, '0');
  const suffix = suppressedCount > 0 ? ` (+${suppressedCount}건 누적)` : '';
  const tech = detail ? `${code} | ${detail}` : code;

  return [
    `🚨 [책자리 장애] ${tpl.title} (${hh}:${mm})${suffix}`,
    `• 원인: ${tpl.cause}`,
    `• 조치: ${tpl.action}`,
    `🛠 ${tech}`,
  ].join('\n');
}

const COOLDOWN_MS = 5 * 60 * 1000; // 5분
const cooldownMap = new Map<string, { lastSentAt: number; suppressed: number }>();

export function resetAlertCooldownForTest(): void {
  cooldownMap.clear();
}

export function checkAndReserveCooldown(
  alertKey: string,
  nowMs: number = Date.now()
): { allowed: boolean; suppressed: number } {
  const prev = cooldownMap.get(alertKey);
  let suppressed = 0;
  if (prev) {
    if (nowMs - prev.lastSentAt < COOLDOWN_MS) {
      cooldownMap.set(alertKey, { lastSentAt: prev.lastSentAt, suppressed: prev.suppressed + 1 });
      return { allowed: false, suppressed: prev.suppressed + 1 };
    }
    suppressed = prev.suppressed;
  }
  cooldownMap.set(alertKey, { lastSentAt: nowMs, suppressed: 0 });
  return { allowed: true, suppressed };
}
