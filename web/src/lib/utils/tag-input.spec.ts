// fork: tests for the info-panel tag input helpers
import {
  findExactTag,
  getCurrentTerm,
  getTagSuggestions,
  MAX_TAG_SUGGESTIONS,
  normalizeTagValue,
  planTagTerms,
  replaceCurrentTerm,
  splitTagTerms,
} from '$lib/utils/tag-input';

const tag = (id: string, value: string) => ({ id, value });

describe('splitTagTerms', () => {
  it('splits on commas and trims', () => {
    expect(splitTagTerms(' a, b ,c ')).toEqual(['a', 'b', 'c']);
  });

  it('drops empty terms', () => {
    expect(splitTagTerms(',, a ,, ,b,')).toEqual(['a', 'b']);
    expect(splitTagTerms(' '.repeat(3))).toEqual([]);
  });

  it('drops case-insensitive duplicates keeping the first spelling', () => {
    expect(splitTagTerms('Trip, trip, TRIP, beach')).toEqual(['Trip', 'beach']);
  });

  it('keeps nested values intact', () => {
    expect(splitTagTerms('travel/2024, family/kids')).toEqual(['travel/2024', 'family/kids']);
  });
});

describe('getCurrentTerm / replaceCurrentTerm', () => {
  it('returns the text after the last comma', () => {
    expect(getCurrentTerm('a, b, be')).toBe('be');
    expect(getCurrentTerm('  beach ')).toBe('beach');
    expect(getCurrentTerm('a, ')).toBe('');
  });

  it('replaces only the term being typed', () => {
    expect(replaceCurrentTerm('a, b, be', 'beach')).toBe('a, b, beach');
    expect(replaceCurrentTerm('be', 'beach')).toBe('beach');
  });
});

describe('getTagSuggestions', () => {
  const all = [
    tag('1', 'Beach'),
    tag('2', 'summer/beach-day'),
    tag('3', 'seabeach'),
    tag('4', 'beaches'),
    tag('5', 'mountain'),
    tag('6', 'travel/Berlin'),
  ];

  it('returns nothing for an empty term', () => {
    expect(getTagSuggestions(all, '  ')).toEqual([]);
  });

  it('matches case-insensitively, prefix (full value or last segment) before substring', () => {
    expect(getTagSuggestions(all, 'BEA').map((t) => t.value)).toEqual([
      'Beach',
      'beaches',
      'summer/beach-day',
      'seabeach',
    ]);
  });

  it('matches nested tags on their last segment and full value', () => {
    expect(getTagSuggestions(all, 'ber').map((t) => t.id)).toEqual(['6']);
    expect(getTagSuggestions(all, 'travel/').map((t) => t.id)).toEqual(['6']);
  });

  it('excludes tags already on the asset', () => {
    expect(getTagSuggestions(all, 'bea', ['1', '4']).map((t) => t.id)).toEqual(['2', '3']);
  });

  it('returns at most 8 suggestions', () => {
    const many = Array.from({ length: 20 }, (_, i) => tag(String(i), `tag${String(i).padStart(2, '0')}`));
    const result = getTagSuggestions(many, 'tag');
    expect(MAX_TAG_SUGGESTIONS).toBe(8);
    expect(result).toHaveLength(8);
    expect(result[0].value).toBe('tag00');
  });
});

describe('findExactTag', () => {
  it('matches the full value case-insensitively', () => {
    const all = [tag('1', 'Travel'), tag('2', 'trip/travel')];
    expect(findExactTag(all, ' travel ')?.id).toBe('1');
    expect(findExactTag(all, 'trav')).toBeUndefined();
    expect(findExactTag(all, '')).toBeUndefined();
  });
});

describe('planTagTerms', () => {
  const all = [tag('1', 'travel'), tag('2', 'family'), tag('3', 'beach')];

  it('reuses existing tags case-insensitively and creates the rest', () => {
    expect(planTagTerms(['Travel', 'new one', 'Beach'], [], all)).toEqual({
      existingIds: ['1', '3'],
      toCreate: ['new one'],
    });
  });

  it('ignores terms already on the asset (case-insensitive)', () => {
    expect(planTagTerms(['FAMILY', 'beach'], [tag('2', 'family')], all)).toEqual({
      existingIds: ['3'],
      toCreate: [],
    });
  });

  it('ignores terms already on the asset even before the tag list has loaded', () => {
    expect(planTagTerms(['Family', 'new'], [tag('2', 'family')], [])).toEqual({
      existingIds: [],
      toCreate: ['new'],
    });
  });

  it('ignores duplicate and empty terms', () => {
    expect(planTagTerms(['x', 'X', ' ', 'travel', 'TRAVEL'], [], all)).toEqual({
      existingIds: ['1'],
      toCreate: ['x'],
    });
  });

  it('only plans additions: tags on the asset that were not typed are never part of the plan', () => {
    const plan = planTagTerms(['new'], [tag('1', 'travel'), tag('2', 'family')], all);
    expect(plan.existingIds).toEqual([]);
    expect(plan.toCreate).toEqual(['new']);
  });
});

describe('nested tag values (review fix 9)', () => {
  it('trims each / segment and drops empty ones', () => {
    expect(normalizeTagValue(' Places / new ')).toBe('Places/new');
    expect(normalizeTagValue('a//b/')).toBe('a/b');
    expect(normalizeTagValue('/')).toBe('');
  });

  it('reuses the casing of an existing ancestor', () => {
    expect(planTagTerms(['Places/new'], [], [tag('1', 'places')])).toEqual({
      existingIds: [],
      toCreate: ['places/new'],
    });
    expect(planTagTerms(['PLACES/Paris/Louvre'], [], [tag('1', 'places'), tag('2', 'places/paris')])).toEqual({
      existingIds: [],
      toCreate: ['places/paris/Louvre'],
    });
  });

  it('matches existing nested tags after normalising segments', () => {
    expect(planTagTerms([' Places / New '], [], [tag('1', 'places/new')])).toEqual({
      existingIds: ['1'],
      toCreate: [],
    });
    expect(findExactTag([tag('1', 'places/new')], 'places / NEW')?.id).toBe('1');
  });

  it('ignores a spaced variant of a chip already on the asset', () => {
    expect(planTagTerms(['places / new'], [tag('1', 'places/new')], [])).toEqual({ existingIds: [], toCreate: [] });
  });

  it('creates a normalised value when nothing exists yet', () => {
    expect(planTagTerms([' trips /  2024 '], [], [])).toEqual({ existingIds: [], toCreate: ['trips/2024'] });
  });
});
