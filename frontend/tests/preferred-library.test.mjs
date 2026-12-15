import { describe, it, expect } from 'vitest';
import {
  formatPreferredLibrary,
  parsePreferredLibrary,
  resolveLibrarySyncDecision,
} from '@/lib/preferred-library';

describe('preferred-library helper', () => {
  it('formats library name and 6-digit code idempotently', () => {
    expect(formatPreferredLibrary('판교도서관', '141231')).toBe('판교도서관 (141231)');
    expect(formatPreferredLibrary('판교도서관', null)).toBe('판교도서관');
    expect(formatPreferredLibrary('  삼성도서관  ', ' 711267 ')).toBe('삼성도서관 (711267)');
    // 이미 포맷된 문자열이 다시 들어와도 중복 감싸지 않음
    expect(formatPreferredLibrary('판교도서관 (141231)', '141231')).toBe('판교도서관 (141231)');
    expect(formatPreferredLibrary('판교도서관 (141231)')).toBe('판교도서관 (141231)');
    expect(formatPreferredLibrary('')).toBeNull();
    expect(formatPreferredLibrary(null)).toBeNull();
  });

  it('parses formatted DB values and legacy plain library names', () => {
    expect(parsePreferredLibrary('판교도서관 (141231)')).toEqual({
      name: '판교도서관',
      code: '141231',
    });
    expect(parsePreferredLibrary('삼성도서관|711267')).toEqual({
      name: '삼성도서관',
      code: '711267',
    });
    expect(parsePreferredLibrary('서울특별시교육청서울시립어린이도서관')).toEqual({
      name: '서울특별시교육청서울시립어린이도서관',
      code: null,
    });
    expect(parsePreferredLibrary(null)).toEqual({ name: null, code: null });
    expect(parsePreferredLibrary('   ')).toEqual({ name: null, code: null });
  });

  it('restores DB library when localStorage is empty (cross-browser / in-app webview login)', () => {
    const decision = resolveLibrarySyncDecision({
      dbRaw: '수원시립호매실도서관 (141552)',
      localName: null,
      localCode: null,
    });
    expect(decision).toEqual({
      action: 'apply_db',
      name: '수원시립호매실도서관',
      code: '141552',
      dbBackfillValue: null,
    });
  });

  it('backfills existing localStorage library to DB when DB is NULL (existing member migration)', () => {
    const decision = resolveLibrarySyncDecision({
      dbRaw: null,
      localName: '판교도서관',
      localCode: '141231',
    });
    expect(decision).toEqual({
      action: 'backfill_db',
      name: '판교도서관',
      code: '141231',
      dbBackfillValue: '판교도서관 (141231)',
    });
  });

  it('upgrades DB value with code if DB only had plain name matching localStorage', () => {
    const decision = resolveLibrarySyncDecision({
      dbRaw: '삼성도서관',
      localName: '삼성도서관',
      localCode: '711267',
    });
    expect(decision).toEqual({
      action: 'backfill_db',
      name: '삼성도서관',
      code: '711267',
      dbBackfillValue: '삼성도서관 (711267)',
    });
  });

  it('returns none when neither DB nor localStorage has a library', () => {
    expect(
      resolveLibrarySyncDecision({ dbRaw: null, localName: null, localCode: null })
    ).toEqual({
      action: 'none',
      name: null,
      code: null,
      dbBackfillValue: null,
    });
  });
});
