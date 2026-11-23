// fork: search text
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wholeWordPattern } from 'src/utils/all-text-search.js';
import {
  MARKER_PATTERNS,
  SEARCH_DROPS_STRUCK_TEXT,
  descriptionSearchTextSql,
  pageTextForEmbedding,
  stripControlCharacters,
  stripPageMarkers,
  stripPageMarkersMapped,
  stripPageMarkersSqlBody,
} from 'src/utils/page-text-markers.js';

type MarkerCase = { name: string; text: string; keep: string; drop: string };

// Shared with the web copy (web/src/lib/utils/page-text-markers.spec.ts) and Postgres
// (test/medium/specs/repositories/search-text.spec.ts).
const { cases } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../test/fixtures/page-text-marker-cases.json'), 'utf8'),
) as { cases: MarkerCase[] };

// The server's whole-word regex, run in JavaScript (POSIX classes spelled out), on stripped text.
const matchesWord = (term: string, text: string) =>
  new RegExp(
    wholeWordPattern(term)
      .replaceAll('[:alnum:]', String.raw`\p{L}\p{N}`)
      .replaceAll('[[:space:]]', String.raw`\s`),
    'iu',
  ).test(text);

describe('stripPageMarkers (shared cases)', () => {
  it('covers every marker variant counted in the library', () => {
    const names = cases.map(({ name }) => name).join('\n');
    for (const variant of [
      '?',
      'crossed out',
      'strikethrough',
      '/strikethrough',
      'strike',
      '/strike',
      'cut off',
      '/crossed out',
      'crossed out text',
      '...',
      'cross-out',
      'del',
      '/del',
      'scribble',
      'covered',
      'struck-through text',
      '/cross-out',
      'struck through',
      'crossed out word',
      'strikeout',
      '/strikeout',
      'struck through text',
      'crossout',
      'illegible',
      'strike-through',
      '/strike-through',
      'left page',
      'cross-through',
      'struck through word',
      'crossed-out text',
      'right page',
      '/cross-through',
      '/crossout',
      '/struck-through text',
      'obscured',
      'cross out',
      'crossed out: ...',
      'deleted',
      '/deleted',
      'struck-through word',
      'gap',
      'crossed out words',
      '/cross out',
      'covered by finger',
      'scratched out',
      'symbol',
      'strokeout',
      '/strokeout',
      'struckthrough text',
      '/struckthrough text',
    ]) {
      expect(names, variant).toContain(`[${variant}]`);
    }
  });

  it.each(cases)('$name', ({ text, keep, drop }) => {
    expect(stripPageMarkers(text, { dropStruck: false })).toBe(keep);
    expect(stripPageMarkers(text, { dropStruck: true })).toBe(drop);
  });
});

describe('stripPageMarkersMapped', () => {
  it('maps each kept character to its original position', () => {
    const text = 'a [crossed out: to] b [?] c';
    const { text: stripped, map } = stripPageMarkersMapped(text, { dropStruck: false });
    expect(stripped).toBe('a to b c');
    expect(map).toHaveLength(stripped.length + 1);
    // a, to, b and c of the stripped text, at their places in the original
    expect([0, 2, 5, 7].map((index) => map[index])).toEqual([0, 16, 20, 26]);
    expect([0, 16, 20, 26].map((index) => text[index])).toEqual(['a', 't', 'b', 'c']);
    expect(map.at(-1)).toBe(text.length);
  });
});

describe('phrases and words after stripping', () => {
  it('matches a phrase across a transparent marker, never a marker word', () => {
    const text = stripPageMarkers('he turned [?] on the [left page] light', { dropStruck: false });
    expect(matchesWord('turned on', text)).toBe(true);
    expect(matchesWord('the light', text)).toBe(true);
    expect(matchesWord('left', text)).toBe(false);
  });

  it('never matches a phrase across an omission or an unpaired struck marker', () => {
    for (const marker of [
      '[...]',
      '[…]',
      '[illegible]',
      '[gap]',
      '[cut off]',
      '[covered by finger]',
      '[crossed out]',
    ]) {
      const text = stripPageMarkers(`he turned ${marker} on`, { dropStruck: false });
      expect(matchesWord('turned on', text), marker).toBe(false);
      expect(matchesWord('turned', text) && matchesWord('on', text), marker).toBe(true);
    }
  });

  it('never joins two words, and never makes a phrase across a dropped struck span', () => {
    expect(matchesWord('turned', stripPageMarkers('tur[?]ned', { dropStruck: false }))).toBe(false);
    expect(matchesWord('cafénoir', stripPageMarkers('café[?]noir', { dropStruck: false }))).toBe(false);
    const page = 'went [strike]to the[/strike] home';
    expect(matchesWord('went to the home', stripPageMarkers(page, { dropStruck: false }))).toBe(true);
    expect(matchesWord('went home', stripPageMarkers(page, { dropStruck: false }))).toBe(false);
    const dropped = stripPageMarkers(page, { dropStruck: true });
    expect(matchesWord('went home', dropped)).toBe(false);
    expect(matchesWord('went', dropped) && matchesWord('home', dropped)).toBe(true);
    expect(matchesWord('to', dropped)).toBe(false);
  });
});

describe('struck spans when struck text is dropped', () => {
  it('drops the whole outer span of nested spans', () => {
    expect(stripPageMarkers('a [strike]b [del]c[/del] d[/strike] e', { dropStruck: true })).toBe('a \u{2} e');
  });

  it('closes a tag-style span with any tag-style closer', () => {
    expect(stripPageMarkers('a [strikethrough]b[/del] c', { dropStruck: true })).toBe('a \u{2} c');
  });

  it('never pairs a descriptive label with a tag-style closer, however far apart', () => {
    const page = `a [crossed out] b${' word'.repeat(500)} c[/strike] d`;
    expect(stripPageMarkers(page, { dropStruck: true })).toBe(`a \u{2} b${' word'.repeat(500)} c\u{2} d`);
    expect(pageTextForEmbedding(page)).toBe(`a b${' word'.repeat(500)} c d`);
  });

  it('pairs a descriptive label only with the next label of its family when that is a closer', () => {
    expect(stripPageMarkers('a [crossed out]b[/cross-out] c', { dropStruck: true })).toBe('a \u{2} c');
    expect(stripPageMarkers('a [crossed out] b [crossed out]c[/crossed out] d', { dropStruck: true })).toBe(
      'a \u{2} b \u{2} d',
    );
  });

  it('leaves the text after an unclosed tag', () => {
    expect(stripPageMarkers('a [strike]b c', { dropStruck: true })).toBe('a \u{2}b c');
  });
});

// The old regex passes rescanned whitespace runs (quadratic); the scanner reads every character a fixed number of times.
describe('linear time on adversarial pages', () => {
  const pages: Record<string, string> = {
    '200,000 spaces': ' '.repeat(200_000),
    '200,000 spaces then a word': ' '.repeat(200_000) + 'x',
    '200,000 line breaks': '\n'.repeat(200_000),
    '50,000 open brackets': '['.repeat(50_000),
    '1 MB without markers': 'lorem ipsum dolor sit amet, consectetur.\n'.repeat(25_000),
    '50,000 unclosed tags': '[strike] word '.repeat(50_000),
    '50,000 nested spans': '[strike]'.repeat(50_000) + 'x' + '[/strike]'.repeat(50_000),
    '50,000 transparent markers in one run': '   [?]   '.repeat(50_000),
    'one unclosed bracket before 1 MB': '[' + 'a'.repeat(1_000_000),
    '200,000 spaces before x [illegible] y': ' '.repeat(200_000) + 'x [illegible] y',
    '2,000 barriers each after 1,000 spaces': (' '.repeat(1000) + 'x [illegible] ').repeat(2000),
    '20,000 barriers each after 100 spaces': (' '.repeat(100) + 'x [crossed out] ').repeat(20_000),
  };

  it.each(Object.entries(pages))('%s', (_, page) => {
    const start = performance.now();
    stripPageMarkersMapped(page, { dropStruck: false });
    stripPageMarkers(page, { dropStruck: true });
    pageTextForEmbedding(page);
    // generous: about 0.1-0.3 s each on a loaded machine; the old passes took 13 s for 40,000 spaces
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('control characters', () => {
  it('are dropped before cleaning, so no barrier can be forged or hidden', () => {
    expect(stripControlCharacters('a\u{1}b\u{2}c\td\ne\rf\u{1F}')).toBe('abc\td\ne\rf');
    expect(stripPageMarkers('turned \u{2} on', { dropStruck: false })).toBe('turned  on');
    expect(stripPageMarkers('turned [ill\u{2}egible] on', { dropStruck: false })).toBe('turned \u{2} on');
  });

  it('keep the map pointing at the original text', () => {
    const page = 'a\u{2}\u{2}b [?] c';
    const { text, map } = stripPageMarkersMapped(page, { dropStruck: false });
    expect(text).toBe('ab c');
    expect([...text].map((char, index) => page[map[index]] === char || char === ' ')).toEqual([true, true, true, true]);
    expect(map[1]).toBe(3);
    expect(map.at(-1)).toBe(page.length);
  });
});

describe('pageTextForEmbedding', () => {
  it('drops markers and struck-through text, keeping case, accents and punctuation', () => {
    expect(pageTextForEmbedding('Café [?] at [strike]nine[/strike] ten [crossed out: maybe].')).toBe('Café at ten.');
    expect(pageTextForEmbedding('[strike]First[/strike] line\nnext [del]x[/del]\n[illegible]')).toBe('line\nnext');
    expect(pageTextForEmbedding('[illegible] [?]')).toBe('');
    expect(pageTextForEmbedding('he turned [illegible] on')).toBe('he turned on');
    expect(pageTextForEmbedding('keep [my note] and [illegible: maybe] words')).toBe('keep [my note] and maybe words');
  });
});

describe('SQL', () => {
  it('builds the PL/pgSQL body from the shared patterns', () => {
    const body = stripPageMarkersSqlBody();
    expect(body).toContain(`'(${MARKER_PATTERNS.token})'`);
    for (const [name, pattern] of Object.entries(MARKER_PATTERNS)) {
      if (name !== 'token') {
        expect(body, name).toContain(`'${pattern}'`);
      }
    }
    expect(body).toContain('[[:alnum:]');
  });

  it('stores search text per the one struck-text switch', () => {
    expect(SEARCH_DROPS_STRUCK_TEXT).toBe(false);
    expect(descriptionSearchTextSql('NEW.description')).toBe(
      'f_search_text(f_strip_page_markers(NEW.description, false))',
    );
  });
});
