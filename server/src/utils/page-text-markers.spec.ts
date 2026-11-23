// fork: search text
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { wholeWordPattern } from 'src/utils/all-text-search.js';
import {
  MARKER_PATTERNS,
  SEARCH_DROPS_STRUCK_TEXT,
  descriptionSearchTextSql,
  pageTextForEmbedding,
  sqlPattern,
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
  it('matches a phrase across a removed marker, never a marker word', () => {
    const text = stripPageMarkers('he turned [?] on the [crossed out] light', { dropStruck: false });
    expect(matchesWord('turned on', text)).toBe(true);
    expect(matchesWord('the light', text)).toBe(true);
    expect(matchesWord('crossed', text)).toBe(false);
  });

  it('never joins two words, and never makes a phrase across a dropped struck span', () => {
    expect(matchesWord('turned', stripPageMarkers('tur[?]ned', { dropStruck: false }))).toBe(false);
    const page = 'went [strike]to the[/strike] home';
    expect(matchesWord('went to the home', stripPageMarkers(page, { dropStruck: false }))).toBe(true);
    expect(matchesWord('went home', stripPageMarkers(page, { dropStruck: false }))).toBe(false);
    const dropped = stripPageMarkers(page, { dropStruck: true });
    expect(matchesWord('went home', dropped)).toBe(false);
    expect(matchesWord('went', dropped) && matchesWord('home', dropped)).toBe(true);
    expect(matchesWord('to', dropped)).toBe(false);
  });
});

describe('pageTextForEmbedding', () => {
  it('drops markers and struck-through text, keeping case, accents and punctuation', () => {
    expect(pageTextForEmbedding('Café [?] at [strike]nine[/strike] ten [crossed out: maybe].')).toBe('Café at ten.');
    expect(pageTextForEmbedding('[strike]First[/strike] line\nnext [del]x[/del]\n[illegible]')).toBe('line\nnext');
    expect(pageTextForEmbedding('[illegible] [?]')).toBe('');
    expect(pageTextForEmbedding('keep [my note] and [illegible: maybe] words')).toBe('keep [my note] and maybe words');
  });
});

describe('SQL', () => {
  it('builds the function body from the shared patterns', () => {
    const body = stripPageMarkersSqlBody();
    for (const pattern of Object.values(MARKER_PATTERNS)) {
      expect(body).toContain(`'${sqlPattern(pattern)}'`);
    }
    expect(body).toContain('CASE WHEN $2 THEN');
    expect(body).not.toContain('ALNUM');
    expect(body).toContain('[[:alnum:]-]');
  });

  it('stores search text per the one struck-text switch', () => {
    expect(SEARCH_DROPS_STRUCK_TEXT).toBe(false);
    expect(descriptionSearchTextSql('NEW.description')).toBe(
      'f_search_text(f_strip_page_markers(NEW.description, false))',
    );
  });
});
