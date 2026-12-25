import { describe, it, expect, vi } from 'vitest';
import {
  isMobileShareEnvironment,
  buildNativeUrlSharePayload,
  buildBookListShareUrl,
  buildBookListShareTitle,
  shareLink,
  shareTextContent,
  parseBookIdParam,
} from '@/lib/utils/share';

const UA = {
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  safariMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
  edgeWin:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  safariIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  ipadDesktopMode:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  chromeAndroid:
    'Mozilla/5.0 (Linux; Android 14; SM-S928N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
  kakaoIos:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 11.0.5',
};

describe('share utility (URL corruption prevention & PC/Mobile share routing)', () => {
  it('treats macOS and Windows desktop browsers (even touch Windows laptops) as non-mobile clipboard targets', () => {
    expect(isMobileShareEnvironment(UA.chromeMac, 0)).toBe(false);
    expect(isMobileShareEnvironment(UA.safariMac, 0)).toBe(false);
    expect(isMobileShareEnvironment(UA.edgeWin, 0)).toBe(false);
    expect(isMobileShareEnvironment(UA.edgeWin, 10)).toBe(false);
  });

  it('treats iOS, iPadOS (desktop-class UA with multi-touch), Android, and KakaoTalk in-app as mobile share targets', () => {
    expect(isMobileShareEnvironment(UA.safariIos, 5)).toBe(true);
    expect(isMobileShareEnvironment(UA.ipadDesktopMode, 5)).toBe(true);
    expect(isMobileShareEnvironment(UA.chromeAndroid, 5)).toBe(true);
    expect(isMobileShareEnvironment(UA.kakaoIos, 5)).toBe(true);
  });

  it('omits text from native URL share payload so url+text are never glued without whitespace', () => {
    const payload = buildNativeUrlSharePayload({
      title: '물고기를 절대 믿지 마세요',
      url: 'https://checkjari.com/book/11757',
    });
    expect(payload).toEqual({
      title: '물고기를 절대 믿지 마세요',
      url: 'https://checkjari.com/book/11757',
    });
    expect('text' in payload).toBe(false);
  });

  it('copies ONLY the clean URL to clipboard on PC even when desktop navigator.share exists', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);

    const result = await shareLink(
      {
        title: '물고기를 절대 믿지 마세요',
        url: 'https://kids-library-git-dev-test.vercel.app/book/11757',
      },
      {
        userAgent: UA.chromeMac,
        maxTouchPoints: 0,
        share: shareSpy,
        writeText: writeTextSpy,
      }
    );

    expect(shareSpy).not.toHaveBeenCalled();
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(writeTextSpy).toHaveBeenCalledWith(
      'https://kids-library-git-dev-test.vercel.app/book/11757'
    );
    expect(result).toEqual({ method: 'clipboard', completed: true });
  });

  it('uses native navigator.share with clean { title, url } on mobile devices', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);

    const result = await shareLink(
      {
        title: '물고기를 절대 믿지 마세요',
        url: 'https://checkjari.com/book/11757',
      },
      {
        userAgent: UA.safariIos,
        maxTouchPoints: 5,
        share: shareSpy,
        writeText: writeTextSpy,
      }
    );

    expect(shareSpy).toHaveBeenCalledTimes(1);
    expect(shareSpy).toHaveBeenCalledWith({
      title: '물고기를 절대 믿지 마세요',
      url: 'https://checkjari.com/book/11757',
    });
    expect(writeTextSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ method: 'native_share', completed: true });
  });

  it('does not fall back to clipboard or report completion when mobile user cancels native share sheet (AbortError)', async () => {
    const abortErr = Object.assign(new Error('Share canceled'), { name: 'AbortError' });
    const shareSpy = vi.fn().mockRejectedValue(abortErr);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);

    const result = await shareLink(
      {
        title: '물고기를 절대 믿지 마세요',
        url: 'https://checkjari.com/book/11757',
      },
      {
        userAgent: UA.safariIos,
        maxTouchPoints: 5,
        share: shareSpy,
        writeText: writeTextSpy,
      }
    );

    expect(writeTextSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ method: 'native_share', completed: false });
  });

  it('falls back to clipboard copy on mobile when navigator.share throws a non-abort WebView error', async () => {
    const shareSpy = vi.fn().mockRejectedValue(new Error('WebView share unsupported'));
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);

    const result = await shareLink(
      {
        title: '물고기를 절대 믿지 마세요',
        url: 'https://checkjari.com/book/11757',
      },
      {
        userAgent: UA.kakaoIos,
        maxTouchPoints: 5,
        share: shareSpy,
        writeText: writeTextSpy,
      }
    );

    expect(writeTextSpy).toHaveBeenCalledWith('https://checkjari.com/book/11757');
    expect(result).toEqual({ method: 'clipboard', completed: true });
  });

  it('copies formatted list text directly to clipboard on PC in shareTextContent', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    const writeTextSpy = vi.fn().mockResolvedValue(undefined);
    const listText = '[책자리] 판교도서관 도서 목록 (1권)\n\n1. 물고기를 절대 믿지 마세요';

    const result = await shareTextContent(
      { title: '[책자리] 판교도서관 도서 목록 (1권)', text: listText },
      {
        userAgent: UA.chromeMac,
        maxTouchPoints: 0,
        share: shareSpy,
        writeText: writeTextSpy,
      }
    );

    expect(shareSpy).not.toHaveBeenCalled();
    expect(writeTextSpy).toHaveBeenCalledWith(listText);
    expect(result).toEqual({ method: 'clipboard', completed: true });
  });

  it('parses book ID route params and recovers leading numeric IDs when trailing Hangul/punctuation is glued', () => {
    expect(parseBookIdParam('11757')).toEqual({ kind: 'exact', id: 11757 });

    // Glued text from KakaoTalk paste or Korean particle attachment
    expect(parseBookIdParam('11757물고기를')).toEqual({ kind: 'redirect', cleanId: '11757' });
    expect(parseBookIdParam('11757%EB%AC%BC%EA%B3%A0%EA%B8%B0%EB%A5%BC')).toEqual({
      kind: 'redirect',
      cleanId: '11757',
    });
    expect(parseBookIdParam('11757도')).toEqual({ kind: 'redirect', cleanId: '11757' });
    expect(parseBookIdParam('11757)')).toEqual({ kind: 'redirect', cleanId: '11757' });

    // Invalid IDs
    expect(parseBookIdParam('0')).toEqual({ kind: 'invalid' });
    expect(parseBookIdParam('-12')).toEqual({ kind: 'invalid' });
    expect(parseBookIdParam('unknown-book')).toEqual({ kind: 'invalid' });
    expect(parseBookIdParam('')).toEqual({ kind: 'invalid' });
  });

  describe('buildBookListShareUrl & buildBookListShareTitle (filter preservation in share links)', () => {
    it('preserves selected age filter on /collections/curation/[slug] without duplicating curation param', () => {
      const url = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/collections/curation/bedtime',
        curation: '잠자리',
        age: '4-7',
        sort: 'confidence_score_desc',
        defaultSort: 'confidence_score_desc',
      });
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/collections/curation/bedtime');
      expect(parsed.searchParams.get('curation')).toBeNull();
      expect(parsed.searchParams.get('age')).toBe('4-7');
      expect(parsed.searchParams.get('sort')).toBeNull();
      expect(parsed.searchParams.get('utm_source')).toBe('share');
      expect(parsed.searchParams.get('utm_medium')).toBe('social');
      expect(parsed.searchParams.get('utm_campaign')).toBe('curation_잠자리');
    });

    it('preserves selected textbook grade tag on /books and /collections/curation/textbook', () => {
      const booksUrl = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/books',
        curation: '교과서수록',
        tag: '초등2학년',
        sort: 'title',
        defaultSort: 'title',
      });
      const parsedBooks = new URL(booksUrl);
      expect(parsedBooks.pathname).toBe('/books');
      expect(parsedBooks.searchParams.get('curation')).toBe('교과서수록');
      expect(parsedBooks.searchParams.get('tag')).toBe('초등2학년');

      const slugUrl = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/collections/curation/textbook',
        curation: '교과서수록',
        tag: '초등3학년',
      });
      const parsedSlug = new URL(slugUrl);
      expect(parsedSlug.pathname).toBe('/collections/curation/textbook');
      expect(parsedSlug.searchParams.get('curation')).toBeNull();
      expect(parsedSlug.searchParams.get('tag')).toBe('초등3학년');
    });

    it('preserves search query, age, author, and non-default sort on /books', () => {
      const url = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/books',
        q: '공룡',
        age: '0-3',
        sort: 'callno',
        defaultSort: 'title',
      });
      const parsed = new URL(url);
      expect(parsed.searchParams.get('q')).toBe('공룡');
      expect(parsed.searchParams.get('age')).toBe('0-3');
      expect(parsed.searchParams.get('sort')).toBe('callno');
      expect(parsed.searchParams.get('utm_campaign')).toBe('age_0-3');
    });

    it('avoids duplicating path age on /collections/age/[age] (including teen <-> 13+) while preserving search & sort', () => {
      const url = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/collections/age/teen',
        age: '13+',
        q: '우주',
        sort: 'callno',
        defaultSort: 'title',
      });
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/collections/age/teen');
      expect(parsed.searchParams.get('age')).toBeNull();
      expect(parsed.searchParams.get('q')).toBe('우주');
      expect(parsed.searchParams.get('sort')).toBe('callno');
      expect(parsed.searchParams.get('utm_campaign')).toBe('age_13+');
    });

    it('preserves selected age on /collections/research-council without duplicating curation param', () => {
      const url = buildBookListShareUrl({
        origin: 'https://checkjari.com',
        pathname: '/collections/research-council',
        curation: '어린이도서연구회',
        age: '8-12',
      });
      const parsed = new URL(url);
      expect(parsed.pathname).toBe('/collections/research-council');
      expect(parsed.searchParams.get('curation')).toBeNull();
      expect(parsed.searchParams.get('age')).toBe('8-12');
      expect(parsed.searchParams.get('utm_campaign')).toBe('curation_어린이도서연구회');
    });

    it('formats share titles with active filter badges without duplicating labels already in title', () => {
      expect(
        buildBookListShareTitle({ baseTitle: '스르륵 꿀잠 그림책', age: '4-7' })
      ).toBe('책자리 - 스르륵 꿀잠 그림책 (4~7세)');

      expect(
        buildBookListShareTitle({ baseTitle: '교과서 수록도서', tag: '초등2학년' })
      ).toBe('책자리 - 교과서 수록도서 (초등 2학년)');

      expect(
        buildBookListShareTitle({ baseTitle: '4~7세 추천 도서', age: '4-7' })
      ).toBe('책자리 - 4~7세 추천 도서');

      expect(
        buildBookListShareTitle({ baseTitle: '도서 검색', q: '공룡', age: '0-3' })
      ).toBe("책자리 - '공룡' 도서 검색 (0~3세)");
    });
  });
});
