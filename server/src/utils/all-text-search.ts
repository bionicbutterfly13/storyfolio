// fork: all text
import { type Expression, type SqlBool, expressionBuilder, sql } from 'kysely';
import { DB } from 'src/schema/index.js';

export const ALL_TEXT_MAX_TERMS = 20;
/** Terms this short (after abbreviation dots are dropped) match whole words only. */
export const ALL_TEXT_WHOLE_WORD_MAX_LENGTH = 3;

/** AND of OR-groups: every group must match, and a group matches when any of its terms does. */
export type AllTextQuery = string[][];

type Token = { kind: 'term'; value: string } | { kind: 'or' };

/**
 * Drop the dot after a single letter that starts a word, so "U.N." and "U.N" read as "UN".
 * The SQL side applies the same rule to the searched text (ABBREVIATION_SQL_PATTERN).
 */
export const normalizeAbbreviations = (value: string) => value.replaceAll(/(?<![\p{L}\p{N}_])(\p{L})\./gu, '$1');
const ABBREVIATION_SQL_PATTERN = String.raw`\m([[:alpha:]])\.`;
const ABBREVIATION_SQL_REPLACEMENT = String.raw`\1`;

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

/**
 * Parse an all-text query. Whitespace separates terms, which are AND-ed; double quotes group a phrase (an
 * unterminated quote runs to the end); `a OR b` puts neighbouring terms in one OR-group (binding tighter than
 * AND, so `x a OR b` = x AND (a OR b)). Abbreviation dots are dropped, empty terms ignored, duplicates removed,
 * and at most ALL_TEXT_MAX_TERMS terms are kept.
 */
export const parseAllTextQuery = (query: string): AllTextQuery => {
  const groups: AllTextQuery = [];
  let pendingOr = false;
  let count = 0;

  for (const token of tokenize(query)) {
    if (token.kind === 'or') {
      pendingOr = groups.length > 0;
      continue;
    }

    const term = normalizeAbbreviations(token.value.replaceAll(/\s+/g, ' ').trim());
    if (!term || count >= ALL_TEXT_MAX_TERMS) {
      continue;
    }

    const lastGroup = groups.at(-1);
    if (pendingOr && lastGroup) {
      if (lastGroup.every((existing) => existing.toLowerCase() !== term.toLowerCase())) {
        lastGroup.push(term);
        count++;
      }
    } else if (groups.every((group) => !(group.length === 1 && group[0].toLowerCase() === term.toLowerCase()))) {
      groups.push([term]);
      count++;
    }
    pendingOr = false;
  }

  return groups;
};

/** Escape LIKE wildcards so user input is matched literally (Postgres default escape is backslash). */
export const escapeLikePattern = (value: string) => value.replaceAll(/[\\%_]/g, (match) => `\\${match}`);

/** Escape Postgres ARE regex metacharacters. */
export const escapeRegexPattern = (value: string) => value.replaceAll(/[\\^$.|?*+()[\]{}-]/g, (match) => `\\${match}`);

export const isWholeWordTerm = (term: string) => [...term].length <= ALL_TEXT_WHOLE_WORD_MAX_LENGTH;

const isAlphanumeric = (char: string | undefined) => !!char && /[\p{L}\p{N}]/u.test(char);

/** Regex for a whole-word match: a word boundary is required only at ends of the term that are letters/digits. */
export const wholeWordPattern = (term: string) => {
  const chars = [...term];
  const start = isAlphanumeric(chars[0]) ? '(^|[^[:alnum:]])' : '';
  const end = isAlphanumeric(chars.at(-1)) ? '([^[:alnum:]]|$)' : '';
  return `${start}${escapeRegexPattern(term)}${end}`;
};

/**
 * One term matches an asset when it appears in any searchable text field, case/accent-insensitively and with
 * abbreviation dots ignored on both sides. Terms of 1-3 characters must be whole words (bounded by non-alphanumeric
 * characters or the ends); longer terms match as substrings. Related tables are probed with correlated EXISTS
 * subqueries so no rows are multiplied.
 */
export const allTextTermPredicate = (term: string, viewingUserId: string): Expression<SqlBool> => {
  const eb = expressionBuilder<DB, 'asset'>();
  const normalized = (column: string) =>
    sql`regexp_replace(f_unaccent(${sql.ref(column)}), ${ABBREVIATION_SQL_PATTERN}, ${ABBREVIATION_SQL_REPLACEMENT}, 'g')`;
  const matches = isWholeWordTerm(term)
    ? (column: string) => sql<boolean>`${normalized(column)} ~* f_unaccent(${wholeWordPattern(term)})`
    : (column: string) => sql<boolean>`${normalized(column)} ilike f_unaccent(${`%${escapeLikePattern(term)}%`})`;

  return eb.or([
    matches('asset.originalFileName'),
    matches('asset.originalPath'),
    eb.exists(
      eb
        .selectFrom('asset_exif as all_text_exif')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_exif.assetId', '=', 'asset.id')
        .where((eb) =>
          eb.or(
            (['description', 'city', 'state', 'country', 'make', 'model', 'lensModel'] as const).map((column) =>
              matches(`all_text_exif.${column}`),
            ),
          ),
        ),
    ),
    eb.exists(
      eb
        .selectFrom('ocr_search as all_text_ocr')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_ocr.assetId', '=', 'asset.id')
        .where(matches('all_text_ocr.text')),
    ),
    eb.exists(
      eb
        .selectFrom('tag_asset as all_text_tag_asset')
        .innerJoin('tag as all_text_tag', 'all_text_tag.id', 'all_text_tag_asset.tagId')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_tag_asset.assetId', '=', 'asset.id')
        .where(matches('all_text_tag.value')),
    ),
    // People names are the viewer's own names for the face's person group (what the UI shows them).
    eb.exists(
      eb
        .selectFrom('asset_face as all_text_face')
        .innerJoin('person as all_text_person', 'all_text_person.personGroupId', 'all_text_face.personGroupId')
        .select(sql.lit(1).as('exists'))
        .whereRef('all_text_face.assetId', '=', 'asset.id')
        .where('all_text_face.deletedAt', 'is', null)
        .where('all_text_face.isVisible', 'is', true)
        .where('all_text_person.ownerId', '=', viewingUserId)
        .where(matches('all_text_person.name')),
    ),
    // Only names of albums the viewer belongs to (owner or shared member), never someone else's private album.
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
