// fork: search results view
import {
  findMentions,
  mentionTermsForSearch,
  mentionTermsForTagPath,
  mentionTermsFromUrl,
  parseAllTextQuery,
  queryTerms,
  splitByMentions,
} from '$lib/utils/mentions';

const found = (text: string, ...terms: string[]) =>
  findMentions(text, terms).map(({ start, end }) => text.slice(start, end));

// fork: search expand
const foundForms = (text: string, ...terms: string[]) =>
  findMentions(text, terms, { wordForms: true }).map(({ start, end }) => text.slice(start, end));

describe('findMentions with word forms (server wordFormPattern)', () => {
  it('marks the whole longer word, and the word itself', () => {
    expect(foundForms('Zest, zestful talk, a Zesty dress, Zestfulness.', 'zest')).toEqual([
      'Zest',
      'zestful',
      'Zesty',
      'Zestfulness',
    ]);
    expect(found('Zest, zestful talk', 'zest')).toEqual(['Zest']);
  });

  it('never starts inside a word and keeps hyphenated words whole', () => {
    expect(foundForms('a lemonzest jacket, the zest-ed class, an X-rex', 'zest', 'rex')).toEqual([]);
    expect(foundForms('zestful-ity', 'zest')).toEqual(['zestful']);
  });
});

describe('findMentions (same word rule as the server all-text matcher)', () => {
  it('never matches inside a hyphenated word', () => {
    expect(found('had a chest X-rex today', 'rex')).toEqual([]);
    expect(found('new Rex-Ban glasses', 'rex')).toEqual([]);
    expect(found('had a chest X-rex today', 'x-rex')).toEqual(['X-rex']);
    expect(found('two X-rexes', 'x-rex')).toEqual([]);
  });

  it('never matches inside a longer word', () => {
    expect(found('an array of things', 'rex')).toEqual([]);
    expect(found('we pray', 'rex')).toEqual([]);
    expect(found('rex2', 'rex')).toEqual([]);
    expect(found('Praying', 'rex')).toEqual([]);
  });

  it('matches next to spaces, punctuation, apostrophes and free-standing dashes', () => {
    expect(found('Rex', 'rex')).toEqual(['Rex']);
    expect(found("I read Rex's note", 'rex')).toEqual(['Rex']);
    expect(found('Mike & Rex. I', 'rex')).toEqual(['Rex']);
    expect(found('a sketch of Rex - a sketch', 'rex')).toEqual(['Rex']);
    expect(found('Rex--then', 'rex')).toEqual(['Rex']);
    expect(found('(Rex)', 'rex')).toEqual(['Rex']);
    expect(found('scan_rex_01.jpg', 'rex')).toEqual(['rex']);
  });

  it('applies the edge rule to both ends of a phrase only', () => {
    expect(found('a chest X-rex today', 'chest x-rex')).toEqual(['chest X-rex']);
    expect(found('cost-of Rex', 'of rex')).toEqual([]);
    expect(found('of Rex-Ban', 'of rex')).toEqual([]);
  });

  // fork: phrase across lines
  it('highlights a phrase split by a line break, never its words apart', () => {
    expect(found('he turned\non the light', 'turned on')).toEqual(['turned\non']);
    expect(found('he turned it on', 'turned on')).toEqual([]);
  });

  it('counts every occurrence, in text order, as ranges into the original text', () => {
    const text = 'Rex called. Later REX came by, not the X-rex guy. rex!';
    expect(findMentions(text, ['rex'])).toEqual([
      { start: 0, end: 3 },
      { start: 18, end: 21 },
      { start: 50, end: 53 },
    ]);
  });

  it('ignores accents and abbreviation dots on both sides', () => {
    expect(found('Zoë and Zoe', 'zoe')).toEqual(['Zoë', 'Zoe']);
    expect(found('met U.N. today and UN again', 'UN')).toEqual(['U.N', 'UN']);
    expect(found('met UN today', 'U.N.')).toEqual(['UN']);
  });

  it('counts any term of the query and merges overlaps', () => {
    expect(found('Rex and Miguel and Rex', 'rex', 'miguel')).toEqual(['Rex', 'Miguel', 'Rex']);
    expect(found('Rex Smith', 'rex', 'rex smith')).toEqual(['Rex Smith']);
  });

  it('returns nothing for empty text or no terms', () => {
    expect(findMentions('', ['rex'])).toEqual([]);
    expect(findMentions(null, ['rex'])).toEqual([]);
    expect(findMentions('Rex', [])).toEqual([]);
  });
});

describe('query terms', () => {
  it('parses all-text queries like the server', () => {
    expect(parseAllTextQuery('rex OR miguel "chest x-rex" OR')).toEqual([['rex', 'miguel'], ['chest x-rex']]);
    expect(queryTerms('rex Rex REX')).toEqual(['rex']);
  });

  it('takes the terms of an all-text, description or OCR search', () => {
    expect(mentionTermsForSearch({ allText: 'rex OR miguel' })).toEqual(['rex', 'miguel']);
    expect(mentionTermsForSearch({ description: ' crescent moon ' })).toEqual(['crescent moon']);
    expect(mentionTermsForSearch({})).toEqual([]);
  });

  it('uses the tag name for a tag view', () => {
    expect(mentionTermsForTagPath('Rex')).toEqual(['Rex']);
    expect(mentionTermsForTagPath('People/Rex')).toEqual(['Rex']);
    expect(mentionTermsForTagPath('')).toEqual([]);
  });

  it('reads the terms from the page the viewer was opened on', () => {
    const search = new URL('http://x/search/photos/abc?query=' + encodeURIComponent('{"allText":"rex"}'));
    expect(mentionTermsFromUrl(search)).toEqual(['rex']);
    expect(mentionTermsFromUrl(new URL('http://x/tags/photos/abc?path=Rex'))).toEqual(['Rex']);
    expect(mentionTermsFromUrl(new URL('http://x/photos/abc'))).toEqual([]);
    expect(mentionTermsFromUrl(new URL('http://x/search?query=not-json'))).toEqual([]);
  });
});

describe('splitByMentions', () => {
  it('splits text into plain and numbered mention segments', () => {
    const text = 'Rex met Rex.';
    expect(splitByMentions(text, findMentions(text, ['rex']))).toEqual([
      { text: 'Rex', mention: 0 },
      { text: ' met ' },
      { text: 'Rex', mention: 1 },
      { text: '.' },
    ]);
  });
});
