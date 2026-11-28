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
    // fork: search text - the legacy filters match the text as written on the server
    expect(mentionTermsForSearch({ description: ' crescent moon ' })).toEqual([{ raw: 'crescent moon' }]);
    expect(mentionTermsForSearch({ ocr: 'moon' })).toEqual([{ raw: 'moon' }]);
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

// fork: search groups - synthetic text only
const foundPartial = (text: string, ...terms: string[]) =>
  findMentions(text, terms, { partialWords: true }).map(({ start, end }) => text.slice(start, end));

describe('findMentions with partial words (server partialWordPattern)', () => {
  it('marks the whole word a term sits in, anywhere in the word', () => {
    expect(foundPartial('Bumping hell, a speedbumper, bump.', 'bump')).toEqual(['Bumping', 'speedbumper', 'bump']);
    expect(foundPartial('South Carolina, a carol', 'carol')).toEqual(['Carolina', 'carol']);
    expect(found('South Carolina, a carol', 'carol')).toEqual(['carol']);
  });

  it('keeps short terms to whole words', () => {
    expect(foundPartial('it was a bit of italian', 'it')).toEqual(['it']);
  });

  it('marks a phrase across its words and the words around it', () => {
    expect(foundPartial('she returned only once', 'turned on')).toEqual(['returned only']);
  });

  it('skips transcription markers like the whole-word rule', () => {
    expect(foundPartial('a bump[?]ing day [crossed out] speedbump', 'bump')).toEqual(['bump', 'speedbump']);
  });
});

describe('splitByMentions', () => {
  // fork: meaning highlight
  it('cuts segments at the passage ends and marks the ones inside it', () => {
    const text = 'Rex met Rex at noon.';
    expect(splitByMentions(text, findMentions(text, ['rex']), { start: 4, end: 10 })).toEqual([
      { text: 'Rex', mention: 0 },
      { text: ' ' },
      { text: 'met ', passage: true },
      { text: 'Re', mention: 1, passage: true },
      { text: 'x', mention: 1 },
      { text: ' at noon.' },
    ]);
  });

  it('ignores an empty or out-of-range passage', () => {
    const text = 'Rex met Rex.';
    const plain = splitByMentions(text, findMentions(text, ['rex']));
    expect(splitByMentions(text, findMentions(text, ['rex']), { start: 5, end: 5 })).toEqual(plain);
    expect(splitByMentions(text, [], { start: 0, end: 999 })).toEqual([{ text, passage: true }]);
  });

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

// fork: search text
describe('findMentions skips transcription markers like the server', () => {
  it('matches a phrase across a removed marker and highlights the original span', () => {
    expect(found('he turned [?] on the light', 'turned on')).toEqual(['turned [?] on']);
    expect(found('he turned [?]\non', 'turned on')).toEqual(['turned [?]\non']);
    expect(found('went [strike]to the[/strike] home', 'went to the home')).toEqual([
      'went [strike]to the[/strike] home',
    ]);
  });

  it('never matches a phrase across an omission or an unpaired struck marker', () => {
    expect(found('he turned [illegible] on', 'turned on')).toEqual([]);
    expect(found('he turned [...] on', 'turned on')).toEqual([]);
    expect(found('he turned [crossed out] on', 'turned on')).toEqual([]);
    expect(found('he turned [illegible] on', 'turned', 'on')).toEqual(['turned', 'on']);
    expect(found('he turned [left page] on', 'turned on')).toEqual(['turned [left page] on']);
  });

  it('never counts marker words', () => {
    expect(found('one [crossed out] two [illegible] [cut off]', 'crossed', 'crossed out', 'illegible', 'cut')).toEqual(
      [],
    );
    expect(found('I crossed out a line [crossed out]', 'crossed out')).toEqual(['crossed out']);
  });

  it('counts the words the writer wrote inside struck tags and colon markers', () => {
    expect(found('went [strike]home[/strike] early', 'home')).toEqual(['home']);
    expect(found('I [crossed out: went] stayed', 'went')).toEqual(['went']);
  });

  it('counts words in brackets that are not markers', () => {
    expect(found('keep [my note] here', 'note')).toEqual(['note']);
    expect(found('a [gap year] then', 'gap')).toEqual(['gap']);
  });

  it('never joins the two halves of a word split by a marker', () => {
    expect(found('tur[?]ned', 'turned')).toEqual([]);
    expect(found('tur[?]ned', 'tur')).toEqual(['tur']);
  });
});

// fork: search text - Postgres unaccent vs JavaScript: the client folds with the server's table
describe('findMentions folds text like f_unaccent and maps back onto the original', () => {
  it('expands ligatures and letters without a decomposition', () => {
    expect(found('a ﬁne day', 'fine')).toEqual(['ﬁne']);
    expect(found('ﬁ ﬂ rex', 'rex')).toEqual(['rex']);
    expect(found('Æsop and Łódź', 'aesop', 'lodz')).toEqual(['Æsop', 'Łódź']);
  });

  it('keeps offsets right after characters outside the basic plane', () => {
    const text = '😀 rex 𝒜 rex';
    expect(findMentions(text, ['rex'])).toEqual([
      { start: 3, end: 6 },
      { start: 10, end: 13 },
    ]);
    expect(found('a 😀 b', '😀')).toEqual(['😀']);
  });

  it('covers combining marks that unaccent deletes', () => {
    expect(found('café ok', 'cafe')).toEqual(['café']);
    expect(found('café ok', 'café')).toEqual(['café']);
  });

  it('reads typographic punctuation as the server does', () => {
    expect(found('Rex’s hat', 'rex')).toEqual(['Rex']);
    // unaccent turns an em dash into a hyphen, which joins the words into one
    expect(found('Rex—Ban', 'rex')).toEqual([]);
    expect(found('Rex—Ban', 'rex-ban')).toEqual(['Rex—Ban']);
  });
});

// fork: search text - legacy description / OCR filters: the server matches the stored text as written
describe('findMentions for legacy filter terms', () => {
  it('matches raw terms against the text as written, markers included', () => {
    const text = 'a [crossed out] b and turned [?] on';
    expect(findMentions(text, [{ raw: 'crossed out' }]).map(({ start, end }) => text.slice(start, end))).toEqual([
      'crossed out',
    ]);
    expect(findMentions(text, [{ raw: 'turned on' }])).toEqual([]);
    expect(findMentions(text, ['crossed out'])).toEqual([]);
  });

  it('mixes search terms and raw terms in one count', () => {
    const text = 'turned [?] on, then [illegible] again';
    expect(
      findMentions(text, ['turned on', { raw: 'illegible' }]).map(({ start, end }) => text.slice(start, end)),
    ).toEqual(['turned [?] on', 'illegible']);
  });
});

// fork: search text - the barrier the server stores (U+0002) and other control characters are never part of a term
describe('control characters in mention terms', () => {
  it('drops them, so a term made of them highlights nothing', () => {
    expect(findMentions('turned [illegible] on', ['\u{2}'])).toEqual([]);
    expect(findMentions('turned [illegible] on', ['turned \u{2} on'])).toEqual([]);
    expect(found('rex', 'r\u{1}ex')).toEqual(['rex']);
    expect(queryTerms('\u{2} rex')).toEqual(['rex']);
  });

  it('never meets a control character of the page either', () => {
    expect(found('turned \u{2} on', 'turned on')).toEqual(['turned \u{2} on']);
  });
});
