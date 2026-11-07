// fork: all text
import {
  countAllTextTerms,
  escapeLikePattern,
  escapeRegexPattern,
  isWholeWordTerm,
  normalizeAbbreviations,
  parseAllTextQuery,
  storageRootPattern,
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

  it('keeps abbreviation dots in terms but treats dotted and plain spellings as duplicates', () => {
    expect(parseAllTextQuery('U.N. "U.S.A trip"')).toEqual([['U.N.'], ['U.S.A trip']]);
    expect(parseAllTextQuery('U.N. UN un')).toEqual([['U.N.']]);
  });

  it('builds OR groups before removing duplicates, so a repeated word never widens the query', () => {
    // May AND (May OR Delta): the repeat must not turn into (May OR Delta)
    expect(parseAllTextQuery('May May OR Delta')).toEqual([['May'], ['May', 'Delta']]);
    expect(parseAllTextQuery('Delta UN Delta OR Echo')).toEqual([['Delta'], ['UN'], ['Delta', 'Echo']]);
  });

  it('removes duplicate terms within a group and duplicate groups', () => {
    expect(parseAllTextQuery('UN OR un OR Delta')).toEqual([['UN', 'Delta']]);
    expect(parseAllTextQuery('UN OR Delta church delta OR U.N.')).toEqual([['UN', 'Delta'], ['church']]);
  });

  it('does not join across a skipped empty term', () => {
    expect(parseAllTextQuery('a OR "" b')).toEqual([['a'], ['b']]);
    expect(parseAllTextQuery('a OR "  " b')).toEqual([['a'], ['b']]);
  });

  it('does not truncate long queries; the caller rejects them', () => {
    const query = Array.from({ length: 50 }, (_, i) => `w${i}`).join(' ');
    expect(countAllTextTerms(parseAllTextQuery(query))).toBe(50);
    expect(countAllTextTerms(parseAllTextQuery('a OR b c'))).toBe(3);
  });
});

const strip = (mediaLocation: string, path: string) => path.replace(new RegExp(storageRootPattern(mediaLocation)), '');

describe('storageRootPattern', () => {
  it('strips the media location, upload/library folder and user folder', () => {
    expect(strip('/data', '/data/upload/1234-uuid/ab/cd/x.jpg')).toBe('ab/cd/x.jpg');
    expect(strip('/data/', '/data/library/user/2024/x.jpg')).toBe('2024/x.jpg');
    expect(strip('', '/upload/1234-uuid/x.jpg')).toBe('x.jpg');
    expect(strip('/usr/src/app/upload', '/usr/src/app/upload/upload/u/x.jpg')).toBe('x.jpg');
  });

  it('leaves external library paths whole', () => {
    expect(strip('/data', '/mnt/photos/upload/u/x.jpg')).toBe('/mnt/photos/upload/u/x.jpg');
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
