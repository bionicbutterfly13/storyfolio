// fork: all text
import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { DB } from 'src/schema/index.js';
import {
  allTextTermPredicate, // fork: search text
  allowsPartialWords, // fork: search groups
  countAllTextTerms,
  escapeLikePattern,
  escapeRegexPattern,
  likePrefilter,
  normalizeAbbreviations,
  parseAllTextQuery,
  partialWordPattern, // fork: search groups
  storageRootPattern,
  wholeWordPattern,
  wordFormPattern, // fork: search expand
} from 'src/utils/all-text-search.js';

describe('parseAllTextQuery', () => {
  // fork: search text - the barrier of the stored search text (U+0002) and other control characters never reach a term
  it('drops control characters from the query', () => {
    expect(parseAllTextQuery('\u{2}')).toEqual([]);
    expect(parseAllTextQuery('turned\u{2} on "a \u{1}b"')).toEqual([['turned'], ['on'], ['a b']]);
    expect(parseAllTextQuery('rex\tmay')).toEqual([['rex'], ['may']]);
  });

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

// Run a Postgres ARE from wholeWordPattern as a JS regex (case-insensitive like `~*`). The fixtures below are
// ASCII plus Latin-1 letters, which is all this [:alnum:] stand-in covers.
const matchesWord = (term: string, text: string) =>
  new RegExp(
    wholeWordPattern(term)
      .replaceAll('[:alnum:]', String.raw`0-9A-Za-z\u00C0-\u024F`)
      .replaceAll('[[:space:]]', String.raw`\s`),
    'i',
  ).test(text);

describe('whole-word terms', () => {
  it('requires a boundary only at alphanumeric ends', () => {
    expect(matchesWord('%', 'at 100% now')).toBe(true);
    expect(matchesWord('#1', 'page #1.')).toBe(true);
    expect(matchesWord('#1', 'page #12')).toBe(false);
  });

  it('never matches inside a hyphenated word', () => {
    expect(matchesWord('rex', 'had a chest X-rex today')).toBe(false);
    expect(matchesWord('rex', 'new Rex-Ban glasses')).toBe(false);
    expect(matchesWord('x-rex', 'had a chest X-rex today')).toBe(true);
    expect(matchesWord('x-rex', 'two X-rexes')).toBe(false);
  });

  it('never matches inside a longer word, whatever the term length', () => {
    expect(matchesWord('rex', 'an array of things')).toBe(false);
    expect(matchesWord('rex', 'we pray')).toBe(false);
    expect(matchesWord('rex', 'rex2')).toBe(false);
    expect(matchesWord('spec', 'a special day')).toBe(false);
    expect(matchesWord('mayo', 'the mayor')).toBe(false);
  });

  it('matches the word next to spaces, punctuation, apostrophes and free-standing dashes', () => {
    expect(matchesWord('rex', 'Rex')).toBe(true);
    expect(matchesWord('rex', "I read Rex's note")).toBe(true);
    expect(matchesWord('rex', 'Mike & Rex. I')).toBe(true);
    expect(matchesWord('rex', 'a sketch of Rex - a sketch')).toBe(true);
    expect(matchesWord('rex', 'Rex--then')).toBe(true);
    expect(matchesWord('rex', '(Rex)')).toBe(true);
    expect(matchesWord('rex', 'scan_rex_01.jpg')).toBe(true);
  });

  it('applies the edge rule to both ends of a phrase only', () => {
    expect(matchesWord('chest x-rex', 'a chest X-rex today')).toBe(true);
    expect(matchesWord('of rex', 'a sketch of Rex - a sketch')).toBe(true);
    expect(matchesWord('of rex', 'cost-of Rex')).toBe(false);
    expect(matchesWord('of rex', 'of Rex-Ban')).toBe(false);
  });

  // fork: phrase across lines
  it('matches a phrase whose words are split by a line break or extra spaces, never the words apart', () => {
    expect(matchesWord('turned on', 'he turned\non the light')).toBe(true);
    expect(matchesWord('turned on', 'he turned   on')).toBe(true);
    expect(matchesWord('turned on', 'he turned it on')).toBe(false);
    expect(matchesWord('turned on', 'turned only')).toBe(false);
  });

  it('pre-filters a phrase with its words in order, so a line break between them is not ruled out', () => {
    expect(likePrefilter('turned on')).toBe('%turned%on%');
    expect(likePrefilter('100%')).toBe(String.raw`%100\%%`);
  });
});

// fork: search expand
const matchesForm = (term: string, text: string) =>
  new RegExp(wordFormPattern(term).replaceAll('[:alnum:]', String.raw`0-9A-Za-z\u00C0-\u024F`), 'i').test(text);

describe('word-form terms', () => {
  it('matches the whole word and longer words that start with the term', () => {
    expect(matchesForm('zest', 'about zest.')).toBe(true);
    expect(matchesForm('zest', 'a zestful remark')).toBe(true);
    expect(matchesForm('zest', 'Zesty')).toBe(true);
    expect(matchesForm('zest', 'Zestfulness, again')).toBe(true);
    expect(matchesForm('zest', "the zests' rights")).toBe(true);
  });

  it('still needs the word to start where the term starts', () => {
    expect(matchesForm('zest', 'a lemonzest jacket')).toBe(false);
    expect(matchesForm('rex', 'had a chest X-rex today')).toBe(false);
    expect(matchesForm('rex', 'an array')).toBe(false);
  });

  it('keeps a hyphenated word one word', () => {
    expect(matchesForm('zest', 'the zest-ed class')).toBe(false);
    expect(matchesForm('rex', 'new Rex-Ban glasses')).toBe(false);
    expect(matchesForm('zest', 'zestful-ity')).toBe(true);
  });

  it('treats ends like the whole-word rule: none after a symbol, more digits after a digit', () => {
    expect(matchesForm('100%', 'at 100%x')).toBe(true);
    expect(matchesForm('100%', 'at 1100%')).toBe(false);
    expect(matchesForm('#1', 'page #12')).toBe(true);
    expect(matchesWord('#1', 'page #12')).toBe(false);
  });
});

// fork: search groups
const matchesPartial = (term: string, text: string) =>
  new RegExp(partialWordPattern(term).replaceAll('[[:space:]]', String.raw`\s`), 'i').test(text);

describe('partial-word terms', () => {
  it('matches the term anywhere, also inside longer words', () => {
    expect(matchesPartial('bump', 'what the bump')).toBe(true);
    expect(matchesPartial('bump', 'bumping hell')).toBe(true);
    expect(matchesPartial('bump', 'a speedbumper')).toBe(true);
    expect(matchesPartial('carol', 'driving to Carolina')).toBe(true);
    expect(matchesWord('carol', 'driving to Carolina')).toBe(false);
    expect(matchesPartial('bump', 'nothing here')).toBe(false);
  });

  it('keeps the words of a phrase in order across any whitespace', () => {
    expect(matchesPartial('turned on', 'returned\nonly')).toBe(true);
    expect(matchesPartial('turned on', 'on turned')).toBe(false);
  });

  it('allows partial matches only for terms of 3 or more letters or digits', () => {
    expect(allowsPartialWords('a')).toBe(false);
    expect(allowsPartialWords('it')).toBe(false);
    expect(allowsPartialWords('#1')).toBe(false);
    expect(allowsPartialWords('zest')).toBe(true);
    expect(allowsPartialWords('a b c')).toBe(true);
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

// fork: search text - the description is matched in its stored search form, the other fields through f_search_text
describe('allTextTermPredicate SQL', () => {
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new DummyDriver(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const compile = (term: string, pageTextOnly: boolean) =>
    db
      .selectFrom('asset')
      .select('asset.id')
      .where(allTextTermPredicate(term, { viewingUserId: 'user-id', mediaLocation: '/data', pageTextOnly }))
      .compile();

  it.each([false, true])('matches the stored description text as indexed (pageTextOnly %s)', (pageTextOnly) => {
    const { sql, parameters } = compile('turned on', pageTextOnly);
    expect(sql).toContain('from "description_search_text" as "all_text_description"');
    // exactly the indexed column (description_search_text_trgm_idx), no per-row cleaning
    expect(sql).toContain('("all_text_description"."text" ilike $');
    expect(sql).toContain('and "all_text_description"."text" ~* $');
    expect(sql).not.toContain('"all_text_exif"."description"');
    // the OCR text through the indexed expression (idx_ocr_search_search_text)
    expect(sql).toContain('(f_search_text("all_text_ocr"."text") ilike $');
    expect(sql).not.toContain('regexp_replace(f_unaccent');
    expect(parameters).toContain('%turned%on%');
  });

  // fork: search groups
  it('adds a page-text-only partial match beside the whole-word match', () => {
    const { sql, parameters } = db
      .selectFrom('asset')
      .select('asset.id')
      .where(allTextTermPredicate('bump', { viewingUserId: 'user-id', mediaLocation: '/data', partialWords: true }))
      .compile();
    expect(sql).toContain('from "description_search_text" as "partial_description"');
    expect(sql).toContain('(f_search_text("partial_ocr"."text") ilike $');
    // fork: transcribed pages - the same rule as the whole-word match: no OCR text once a page is transcribed
    expect(sql).toMatch(
      /from "ocr_search" as "partial_ocr" .*\) and not exists \(select [^()]* from "description_search_text" as "all_text_transcribed"/,
    );
    expect(sql).not.toContain('"partial_exif"');
    expect(sql).toContain('"all_text_tag"."value"');
    expect(parameters).toContain('bump');
  });

  it('never adds a partial match for short terms', () => {
    const { sql } = db
      .selectFrom('asset')
      .select('asset.id')
      .where(allTextTermPredicate('it', { viewingUserId: 'user-id', mediaLocation: '/data', partialWords: true }))
      .compile();
    expect(sql).not.toContain('partial_description');
  });

  // fork: transcribed pages - the machine reading (OCR) of a page is a guess; once a page has transcribed text,
  // only that text is matched
  it.each([false, true])(
    'reads the OCR text only where the page has no transcribed text (pageTextOnly %s)',
    (pageTextOnly) => {
      const { sql } = compile('rex', pageTextOnly);
      expect(sql).toContain('from "description_search_text" as "all_text_transcribed"');
      expect(sql).toContain('btrim("all_text_transcribed"."text") <> ');
      expect(sql).toMatch(
        /exists \(select [^()]* from "ocr_search" as "all_text_ocr" .*\) and not exists \(select [^()]* from "description_search_text" as "all_text_transcribed"/,
      );
    },
  );

  it('keeps the other fields in normal mode only', () => {
    const normal = compile('rex', false).sql;
    expect(normal).toContain('f_search_text("all_text_exif"."city")');
    expect(normal).toContain('f_search_text("all_text_tag"."value")');
    expect(normal).toContain('f_unaccent("asset"."originalFileName")');
    const pageOnly = compile('rex', true).sql;
    expect(pageOnly).not.toContain('asset_exif');
    expect(pageOnly).not.toContain('originalFileName');
  });
});
