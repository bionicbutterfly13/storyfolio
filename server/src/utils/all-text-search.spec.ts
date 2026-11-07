// fork: all text
import {
  ALL_TEXT_MAX_TERMS,
  escapeLikePattern,
  escapeRegexPattern,
  isWholeWordTerm,
  normalizeAbbreviations,
  parseAllTextQuery,
  wholeWordPattern,
} from 'src/utils/all-text-search.js';

describe('parseAllTextQuery', () => {
  it('splits on any whitespace into AND-ed terms', () => {
    expect(parseAllTextQuery('  river\tmother \n church ')).toEqual([['river'], ['mother'], ['church']]);
  });

  it('keeps double-quoted text as one phrase', () => {
    expect(parseAllTextQuery('"red  apple" pear')).toEqual([['red apple'], ['pear']]);
    expect(parseAllTextQuery('note"red apple"pear')).toEqual([['note'], ['red apple'], ['pear']]);
  });

  it('runs an unterminated quote to the end', () => {
    expect(parseAllTextQuery('pear "red apple')).toEqual([['pear'], ['red apple']]);
  });

  it('drops empty phrases and case-insensitive duplicates', () => {
    expect(parseAllTextQuery('"" "  " River river')).toEqual([['River']]);
    expect(parseAllTextQuery('')).toEqual([]);
  });

  it('groups terms joined by OR, binding tighter than AND', () => {
    expect(parseAllTextQuery('UN OR Delta')).toEqual([['UN', 'Delta']]);
    expect(parseAllTextQuery('May UN OR Delta OR Echo church')).toEqual([['May'], ['UN', 'Delta', 'Echo'], ['church']]);
  });

  it('ignores dangling OR and treats lower-case or quoted OR as a word', () => {
    expect(parseAllTextQuery('OR UN OR')).toEqual([['UN']]);
    expect(parseAllTextQuery('UN or Delta')).toEqual([['UN'], ['or'], ['Delta']]);
    expect(parseAllTextQuery('UN "OR" Delta')).toEqual([['UN'], ['OR'], ['Delta']]);
  });

  it('drops abbreviation dots from terms', () => {
    expect(parseAllTextQuery('U.N. "U.S.A trip"')).toEqual([['UN'], ['USA trip']]);
  });

  it('caps the number of terms', () => {
    const query = Array.from({ length: 50 }, (_, i) => `w${i}`).join(' ');
    expect(parseAllTextQuery(query).flat()).toHaveLength(ALL_TEXT_MAX_TERMS);
  });
});

describe('normalizeAbbreviations', () => {
  it('drops a dot after a single letter starting a word', () => {
    expect(normalizeAbbreviations('U.N.')).toBe('UN');
    expect(normalizeAbbreviations('U.N')).toBe('UN');
    expect(normalizeAbbreviations('met U.N. at 3.5 pm, Dr. X')).toBe('met UN at 3.5 pm, Dr. X');
    expect(normalizeAbbreviations('file.jpg')).toBe('file.jpg');
  });
});

describe('whole-word terms', () => {
  it('applies to terms of 1-3 characters', () => {
    expect(isWholeWordTerm('UN')).toBe(true);
    expect(isWholeWordTerm('May')).toBe(true);
    expect(isWholeWordTerm('Delta')).toBe(false);
  });

  it('requires a boundary only at alphanumeric ends', () => {
    expect(wholeWordPattern('UN')).toBe('(^|[^[:alnum:]])UN([^[:alnum:]]|$)');
    expect(wholeWordPattern('%')).toBe('%');
    expect(wholeWordPattern('#1')).toBe('#1([^[:alnum:]]|$)');
  });
});

describe('escaping', () => {
  it('escapes LIKE wildcards and the escape character', () => {
    expect(escapeLikePattern(String.raw`100%_a\b`)).toBe(String.raw`100\%\_a\\b`);
  });

  it('escapes regex metacharacters', () => {
    expect(escapeRegexPattern('a.b*(c)')).toBe(String.raw`a\.b\*\(c\)`);
  });
});
