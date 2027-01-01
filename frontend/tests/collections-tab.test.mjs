import { describe, it, expect } from 'vitest';
import {
  resolveSituationTabId,
  buildCollectionsTabUrl,
  SITUATION_PRESCRIPTIONS,
  UNIFIED_TAXONOMY,
} from '@/lib/constants/curation-categories';

describe('collections tab URL helpers', () => {
  it('resolves exact situation tab ids and normalizes casing/hyphens', () => {
    expect(resolveSituationTabId('sleep')).toBe('sleep');
    expect(resolveSituationTabId('SLEEP')).toBe('sleep');
    expect(resolveSituationTabId('social')).toBe('social');
    expect(resolveSituationTabId('curated_hall')).toBe('curated_hall');
    expect(resolveSituationTabId('curated-hall')).toBe('curated_hall');
    expect(resolveSituationTabId('self-esteem')).toBe('self_esteem');
    expect(resolveSituationTabId('all')).toBe('all');
  });

  it('resolves Korean tab names, curation tags, and tag synonyms to their situation tab id', () => {
    expect(resolveSituationTabId('잠자리·수면')).toBe('sleep');
    expect(resolveSituationTabId('친구·사회성')).toBe('social');
    expect(resolveSituationTabId('잠자리')).toBe('sleep');
    expect(resolveSituationTabId('#잠자리')).toBe('sleep');
    expect(resolveSituationTabId('칼데콧')).toBe('curated_hall');
    expect(resolveSituationTabId('친구관계')).toBe('social');
  });

  it('falls back safely to all for empty or unknown tab params', () => {
    expect(resolveSituationTabId(null)).toBe('all');
    expect(resolveSituationTabId(undefined)).toBe('all');
    expect(resolveSituationTabId('')).toBe('all');
    expect(resolveSituationTabId('   ')).toBe('all');
    expect(resolveSituationTabId('unknown-tab-xyz')).toBe('all');
  });

  it('resolves every defined SITUATION_PRESCRIPTIONS id back to itself', () => {
    for (const item of SITUATION_PRESCRIPTIONS) {
      expect(resolveSituationTabId(item.id)).toBe(item.id);
    }
  });

  it('builds /collections?tab=<id> URLs and removes tab when selecting all while preserving other params', () => {
    expect(buildCollectionsTabUrl('/collections', '', 'sleep')).toBe('/collections?tab=sleep');
    expect(buildCollectionsTabUrl('/collections', 'tab=sleep', 'social')).toBe('/collections?tab=social');
    expect(buildCollectionsTabUrl('/collections', 'tab=sleep', 'all')).toBe('/collections');
    expect(
      buildCollectionsTabUrl('/collections', 'utm_source=threads&utm_medium=referral', 'sleep')
    ).toBe('/collections?utm_source=threads&utm_medium=referral&tab=sleep');
    expect(
      buildCollectionsTabUrl('/collections', 'utm_source=threads&tab=sleep', 'all')
    ).toBe('/collections?utm_source=threads');
  });

  it('includes special curations (칼데콧, 어린이도서연구회) in UNIFIED_TAXONOMY for /c/[tag] short links', () => {
    const caldecott = UNIFIED_TAXONOMY.find((item) => item.tag === '칼데콧');
    const research = UNIFIED_TAXONOMY.find((item) => item.tag === '어린이도서연구회');
    expect(caldecott?.slug).toBe('caldecott');
    expect(research?.slug).toBe('research-council');
  });
});
