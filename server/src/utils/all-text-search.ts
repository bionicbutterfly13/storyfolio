// fork: all text
import { type Expression, type Kysely, type SqlBool, expressionBuilder, sql } from 'kysely';
import { DB } from 'src/schema/index.js';
import { stripControlCharacters } from 'src/utils/page-text-markers.js'; // fork: search text
import { vaultPersonFilter } from 'src/utils/vault-access.js';

export const ALL_TEXT_MAX_TERMS = 20;

/** AND of OR-groups: every group must match, and a group matches when any of its terms does. */
export type AllTextQuery = string[][];

type Token = { kind: 'term'; value: string } | { kind: 'or' };

/**
 * Drop the dot after a single letter that starts a word, so "U.N." and "U.N" read as "UN".
 * The SQL side applies the same rule to the searched text (f_search_text in src/schema/functions.ts).
 */
export const normalizeAbbreviations = (value: string) => value.replaceAll(/(?<![\p{L}\p{N}_])(\p{L})\./gu, '$1');

const tokenize = (query: string): Token[] => {
  const tokens: Token[] = [];
  let index = 0;
  while (index < query.length) {
    const char = query[index];
    if (/\s/.test(char)) {
      index++;
      continue;
    }

    if (char === '"') {
      const end = query.indexOf('"', index + 1);
      const stop = end === -1 ? query.length : end;
      tokens.push({ kind: 'term', value: query.slice(index + 1, stop) });
      index = stop + 1;
      continue;
    }

    let stop = index;
    while (stop < query.length && !/\s/.test(query[stop]) && query[stop] !== '"') {
      stop++;
    }
    const word = query.slice(index, stop);
    // Only an unquoted, upper-case OR is the operator; "or" and "OR" in quotes stay searchable.
    tokens.push(word === 'OR' ? { kind: 'or' } : { kind: 'term', value: word });
    index = stop;
  }
  return tokens;
};

/** Key under which two terms count as the same: case-insensitive, abbreviation dots ignored. */
const termKey = (term: string) => normalizeAbbreviations(term).toLowerCase();

/**
 * Parse an all-text query. Whitespace separates terms, which are AND-ed; double quotes group a phrase (an
 * unterminated quote runs to the end); `a OR b` puts neighbouring terms in one OR-group (binding tighter than
 * AND, so `x a OR b` = x AND (a OR b)). Empty terms are ignored (and break an OR chain). Groups are built first,
 * then duplicate terms are removed within each group and duplicate groups are dropped, so deduplication never
 * changes the meaning of the query. Terms keep their abbreviation dots here; matching decides where to drop them.
 * The caller enforces ALL_TEXT_MAX_TERMS (see countAllTextTerms).
 */
export const parseAllTextQuery = (query: string): AllTextQuery => {
  const groups: AllTextQuery = [];
  let pendingOr = false;
  // fork: search text - control characters (the stored search text's barrier U+0002 among them) never reach a term
  const text = stripControlCharacters(query);

  for (const token of tokenize(text)) {
    if (token.kind === 'or') {
      pendingOr = groups.length > 0;
      continue;
    }

    const term = token.value.replaceAll(/\s+/g, ' ').trim();
    if (!term) {
      // `a OR "" b` must not become `a OR b`
      pendingOr = false;
      continue;
    }

    const lastGroup = groups.at(-1);
    if (pendingOr && lastGroup) {
      lastGroup.push(term);
    } else {
      groups.push([term]);
    }
    pendingOr = false;
  }

  const result: AllTextQuery = [];
  const seenGroups = new Set<string>();
  for (const group of groups) {
    const keys = new Set<string>();
    const unique = group.filter((term) => {
      const key = termKey(term);
      if (keys.has(key)) {
        return false;
      }
      keys.add(key);
      return true;
    });
    const groupKey = JSON.stringify([...keys].toSorted());
    if (seenGroups.has(groupKey)) {
      continue;
    }
    seenGroups.add(groupKey);
    result.push(unique);
  }
  return result;
};

export const countAllTextTerms = (query: AllTextQuery) => query.reduce((total, group) => total + group.length, 0);

/** Escape LIKE wildcards so user input is matched literally (Postgres default escape is backslash). */
export const escapeLikePattern = (value: string) => value.replaceAll(/[\\%_]/g, (match) => `\\${match}`);

/** Escape Postgres ARE regex metacharacters. */
export const escapeRegexPattern = (value: string) => value.replaceAll(/[\\^$.|?*+()[\]{}-]/g, (match) => `\\${match}`);

const isAlphanumeric = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);

// A hyphen between two letters/digits joins them into one word ("X-ray", "Ray-Ban"), so a word never matches
// inside a hyphenated one. Anything else ends a word: space, punctuation, apostrophe ("Rex's"), underscore, or a
// dash with no letter/digit on its far side ("Rex - then", "Rex--then").
const WORD_START = '(^|[^[:alnum:]-]|(^|[^[:alnum:]])-)';
const WORD_END = '([^[:alnum:]-]|$|-([^[:alnum:]]|$))';

/**
 * Regex for a whole-word match of a term or phrase, whatever its length. A boundary is required only at ends of
 * the term that are letters/digits ("#1" may follow anything); inner characters, hyphens included, match as typed.
 */
export const wholeWordPattern = (term: string) => {
  const chars = [...term];
  const start = isAlphanumeric(chars[0]) ? WORD_START : '';
  const end = isAlphanumeric(chars.at(-1)) ? WORD_END : '';
  return `${start}${phrasePattern(term)}${end}`;
};

/**
 * fork: phrase across lines - the words of a phrase match with any run of whitespace between them, so a quoted
 * phrase still matches when the page text breaks the line between its words ("turned\non" for "turned on").
 */
const phrasePattern = (term: string) => term.split(/\s+/).map(escapeRegexPattern).join('[[:space:]]+');

/** The cheap ILIKE pre-filter for a term: its words in order with anything between (never drops a regex match). */
export const likePrefilter = (term: string) => `%${term.split(/\s+/).map(escapeLikePattern).join('%')}%`;

/**
 * fork: search expand - like wholeWordPattern, but the term may also be the start of a longer word: "zest" matches
 * "zest", "zestful", "zesty" and "Zestfulness". The word must still start where the term starts, and a hyphenated word is
 * still one word ("zest" does not match "zest-ed", "ray" does not match "X-ray").
 */
export const wordFormPattern = (term: string) => {
  const chars = [...term];
  const start = isAlphanumeric(chars[0]) ? WORD_START : '';
  const end = isAlphanumeric(chars.at(-1)) ? `([[:alnum:]]|${WORD_END})` : '';
  return `${start}${phrasePattern(term)}${end}`;
};

/**
 * fork: search groups - a term matched anywhere, also inside a longer word: "bump" in "bumping" and "speedbumper",
 * "carol" in "Carolina". A phrase keeps its words in order with any whitespace between them.
 */
export const partialWordPattern = (term: string) => phrasePattern(term);

/**
 * fork: search groups - terms shorter than this (letters and digits) are never matched inside longer words, or a
 * term like "a" or "it" would match nearly every page.
 */
export const PARTIAL_WORD_MIN_LENGTH = 3;

export const allowsPartialWords = (term: string) =>
  [...term].filter((char) => isAlphanumeric(char)).length >= PARTIAL_WORD_MIN_LENGTH;

/**
 * Regex matching the storage root of an upload/library original (`<media location>/upload/<user>/` or
 * `<media location>/library/<user or storage label>/`), so generic words like "upload" or a user's UUID do not
 * match every asset. Paths outside the media location (external libraries) are left whole.
 */
export const storageRootPattern = (mediaLocation: string) => {
  const media = mediaLocation.replace(/\/+$/, '');
  return `^(${escapeRegexPattern(media)})?/?(upload|library)/[^/]+/`;
};

/**
 * fork: transcribed pages - the OCR text is a machine's guess at the page. Once a page has transcribed text (a
 * description with words left after its markers are removed), only that text is matched, so a misread word never
 * lists the page. Every match of the OCR text goes through this one rule.
 */
const hasNoTranscribedText = (): Expression<SqlBool> => {
  const eb = expressionBuilder<DB, 'asset'>();
  return eb.not(
    eb.exists(
      eb
        .selectFrom('description_search_text as all_text_transcribed')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_transcribed.assetId', '=', 'asset.id')
        .where(sql<boolean>`btrim(${sql.ref('all_text_transcribed.text')}) <> ''`),
    ),
  );
};

/**
 * fork: search groups - the term anywhere in the page text (stored search text of the description, or the OCR text
 * of a page with no transcribed text).
 */
const pageTextPartialPredicate = (normalizedTerm: string): Expression<SqlBool> => {
  const eb = expressionBuilder<DB, 'asset'>();
  const match = (text: Expression<string>) =>
    sql<boolean>`(${text} ilike ${likePrefilter(normalizedTerm)} and ${text} ~* ${partialWordPattern(normalizedTerm)})`;
  return eb.or([
    eb.exists(
      eb
        .selectFrom('description_search_text as partial_description')
        .select(sql.lit(1).as('exists'))
        .whereRef('partial_description.assetId', '=', 'asset.id')
        .where(match(sql.ref('partial_description.text'))),
    ),
    eb.and([
      eb.exists(
        eb
          .selectFrom('ocr_search as partial_ocr')
          .select(sql.lit(1).as('exists'))
          .whereRef('partial_ocr.assetId', '=', 'asset.id')
          .where(match(sql<string>`f_search_text(${sql.ref('partial_ocr.text')})`)),
      ),
      hasNoTranscribedText(),
    ]),
  ]);
};

/**
 * One term matches an asset when it appears in any searchable text field, case/accent-insensitively. `term` must
 * already be unaccented (f_unaccent) so escaping happens after unaccenting. Abbreviation dots are ignored on both
 * sides for free-text fields (description, OCR, tags, people, albums, place and camera fields); the file name and
 * path are matched as stored, against the term with or without its dots. The description is matched without its
 * transcription markers (fork: search text, src/utils/page-text-markers.ts), so "turned [?] on" matches the phrase
 * "turned on" and marker words such as "crossed out" never match. The OCR text is matched only for an asset with
 * no transcribed text (fork: transcribed pages). Every term and phrase must be a whole
 * word (see wholeWordPattern: a hyphenated word is one word, so "ray" never matches "X-ray"). Related tables are
 * probed with correlated EXISTS subqueries so no rows are multiplied. Tags and people are the viewer's own; albums
 * are ones the viewer belongs to.
 */
export const allTextTermPredicate = (
  term: string,
  {
    viewingUserId,
    mediaLocation,
    pageTextOnly = false,
    wordForms = false,
    partialWords = false,
  }: {
    viewingUserId: string;
    mediaLocation: string;
    /** fork: album search - match only the page text (description, or OCR where there is none), same word rules */
    pageTextOnly?: boolean;
    /** fork: search expand - a term also matches words that start with it (wordFormPattern) */
    wordForms?: boolean;
    /**
     * fork: search groups - a term also matches inside a longer word of the page text (description and OCR only;
     * partialWordPattern), when it has at least PARTIAL_WORD_MIN_LENGTH letters/digits
     */
    partialWords?: boolean;
  },
): Expression<SqlBool> => {
  const eb = expressionBuilder<DB, 'asset'>();
  if (partialWords && allowsPartialWords(term)) {
    return eb.or([
      allTextTermPredicate(term, { viewingUserId, mediaLocation, pageTextOnly, wordForms }),
      pageTextPartialPredicate(normalizeAbbreviations(term)),
    ]);
  }
  const pattern = wordForms ? wordFormPattern : wholeWordPattern;
  // The cheap ILIKE rules out most rows before the word-boundary regex runs; it can never drop a regex match,
  // because a whole-word match contains the term.
  const matcher = (value: string) => (text: Expression<string>) =>
    sql<boolean>`(${text} ilike ${likePrefilter(value)} and ${text} ~* ${pattern(value)})`;

  const normalizedTerm = normalizeAbbreviations(term);
  const freeTextMatch = matcher(normalizedTerm);
  // fork: search text - f_search_text = unaccent + abbreviation dots; the OCR trigram index idx_ocr_search_search_text
  // is on this same expression
  const matches = (column: string) => freeTextMatch(sql<string>`f_search_text(${sql.ref(column)})`);
  const fileMatchers = [...new Set([term, normalizedTerm])].map((value) => matcher(value));
  const matchesFile = (text: Expression<string>) => eb.or(fileMatchers.map((match) => match(sql`f_unaccent(${text})`)));

  // fork: transcribed pages - the OCR text only where the page has no transcribed text (hasNoTranscribedText)
  const ocrMatch = eb.and([
    eb.exists(
      eb
        .selectFrom('ocr_search as all_text_ocr')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_ocr.assetId', '=', 'asset.id')
        .where(matches('all_text_ocr.text')),
    ),
    hasNoTranscribedText(),
  ]);

  // fork: search text - the description is matched in its stored search form (description_search_text: markers
  // removed, already f_search_text), whose trigram index backs the ILIKE pre-filter
  const descriptionMatch = eb.exists(
    eb
      .selectFrom('description_search_text as all_text_description')
      .select(sql.lit(1).as('exists'))
      .whereRef('all_text_description.assetId', '=', 'asset.id')
      .where(freeTextMatch(sql.ref('all_text_description.text'))),
  );

  // fork: album search - page text only: the description, or the OCR text of an untranscribed page, nothing else
  if (pageTextOnly) {
    return eb.or([descriptionMatch, ocrMatch]);
  }

  return eb.or([
    matchesFile(sql.ref('asset.originalFileName')),
    matchesFile(sql`regexp_replace(${sql.ref('asset.originalPath')}, ${storageRootPattern(mediaLocation)}, '')`),
    eb.exists(
      eb
        .selectFrom('asset_exif as all_text_exif')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_exif.assetId', '=', 'asset.id')
        .where((eb) =>
          eb.or(
            (['city', 'state', 'country', 'make', 'model', 'lensModel'] as const).map((column) =>
              matches(`all_text_exif.${column}`),
            ),
          ),
        ),
    ),
    descriptionMatch,
    ocrMatch,
    // Only the viewer's own tags, so another user's tag names on a shared/partner asset cannot be probed.
    eb.exists(
      eb
        .selectFrom('tag_asset as all_text_tag_asset')
        .innerJoin('tag as all_text_tag', 'all_text_tag.id', 'all_text_tag_asset.tagId')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_tag_asset.assetId', '=', 'asset.id')
        .where('all_text_tag.userId', '=', viewingUserId)
        .where(matches('all_text_tag.value')),
    ),
    // People names are the viewer's own names for the face's person group (what the UI shows them); hidden people
    // and people the vault hides are skipped.
    eb.exists(
      eb
        .selectFrom('asset_face as all_text_face')
        .innerJoin('person as all_text_person', 'all_text_person.personGroupId', 'all_text_face.personGroupId')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_face.assetId', '=', 'asset.id')
        .where('all_text_face.deletedAt', 'is', null)
        .where('all_text_face.isVisible', 'is', true)
        .where('all_text_person.ownerId', '=', viewingUserId)
        .where('all_text_person.isHidden', '=', false)
        .$call(vaultPersonFilter('all_text_person'))
        .where(matches('all_text_person.name')),
    ),
    // Only names of albums the viewer belongs to (owner or shared member), never someone else's private album.
    // (Assets in a vault-hidden album are already excluded by the asset-level vault filter.)
    eb.exists(
      eb
        .selectFrom('album_asset as all_text_album_asset')
        .innerJoin('album as all_text_album', (join) =>
          join
            .onRef('all_text_album.id', '=', 'all_text_album_asset.albumId')
            .on('all_text_album.deletedAt', 'is', null),
        )
        .innerJoin('album_user as all_text_album_user', (join) =>
          join
            .onRef('all_text_album_user.albumId', '=', 'all_text_album.id')
            .on('all_text_album_user.userId', '=', viewingUserId),
        )
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_album_asset.assetId', '=', 'asset.id')
        .where(matches('all_text_album.albumName')),
    ),
  ]);
};

/**
 * The terms of a parsed query unaccented (f_unaccent), in their groups. Matching unaccents the terms first so LIKE and
 * regex escaping apply to the text actually compared (f_unaccent can turn a plain character into a wildcard, e.g. '…'
 * into '...').
 */
export const unaccentAllTextQuery = async (db: Kysely<DB>, query: AllTextQuery): Promise<AllTextQuery> => {
  const flat = query.flat();
  if (flat.length === 0) {
    return [];
  }
  const { rows } = await sql<{ terms: string[] }>`
    select array(select f_unaccent(t) from unnest(${flat}::text[]) with ordinality as u(t, n) order by n) as terms
  `.execute(db);
  const unaccented = rows[0].terms;
  let index = 0;
  return query.map((group) => group.map(() => unaccented[index++]));
};

/**
 * An asset matches an all-text query (terms already unaccented, see unaccentAllTextQuery) when every group matches,
 * and a group matches when any of its terms does (allTextTermPredicate).
 */
export const allTextQueryPredicate = (
  groups: AllTextQuery,
  options: Parameters<typeof allTextTermPredicate>[1],
): Expression<SqlBool> => {
  const eb = expressionBuilder<DB, 'asset'>();
  return eb.and(groups.map((group) => eb.or(group.map((term) => allTextTermPredicate(term, options)))));
};
