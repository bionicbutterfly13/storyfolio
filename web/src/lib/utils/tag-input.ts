// fork: pure helpers for the info-panel tag input (comma-separated entry + WordPress-style autocomplete).
// Kept free of Svelte/SDK calls so they can be unit tested directly.

export const MAX_TAG_SUGGESTIONS = 8;

export type TagLike = { id: string; value: string };

const normalize = (text: string) => text.trim().toLowerCase();

/** Trim each "/" segment of a (nested) tag value and drop empty ones: " Places / new/ " -> "Places/new". */
export const normalizeTagValue = (value: string): string =>
  value
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join('/');

/** Case-insensitive comparison key for a tag value. */
const tagKey = (value: string) => normalizeTagValue(value).toLowerCase();

/**
 * Reuse the spelling of the longest existing ancestor, so "Places/new" next to an existing "places" becomes
 * "places/new" instead of creating a "Places" twin of the parent.
 */
const applyAncestorCasing = (value: string, allTags: TagLike[]): string => {
  const known = new Map<string, string>();
  for (const tag of allTags) {
    const segments = normalizeTagValue(tag.value).split('/');
    for (let index = segments.length; index >= 1; index--) {
      const path = segments.slice(0, index).join('/');
      const key = path.toLowerCase();
      // a tag's own spelling beats a spelling inferred from a descendant
      if (index === segments.length || !known.has(key)) {
        known.set(key, path);
      }
    }
  }

  const segments = value.split('/');
  for (let index = segments.length - 1; index >= 1; index--) {
    const match = known.get(segments.slice(0, index).join('/').toLowerCase());
    if (match) {
      return [match, ...segments.slice(index)].join('/');
    }
  }
  return value;
};

/** Split "a, b ,c" into trimmed, non-empty terms, dropping case-insensitive duplicates (first spelling wins). */
export const splitTagTerms = (text: string): string[] => {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of text.split(',')) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (term.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    terms.push(term);
  }
  return terms;
};

/** The term currently being typed: the text after the last comma, trimmed. */
export const getCurrentTerm = (text: string): string => {
  const index = text.lastIndexOf(',');
  return (index === -1 ? text : text.slice(index + 1)).trim();
};

/** Replace the term being typed (text after the last comma) with `value`. */
export const replaceCurrentTerm = (text: string, value: string): string => {
  const index = text.lastIndexOf(',');
  return index === -1 ? value : `${text.slice(0, index + 1)} ${value}`;
};

const lastSegment = (value: string) => {
  const index = value.lastIndexOf('/');
  return index === -1 ? value : value.slice(index + 1);
};

/**
 * Autocomplete suggestions for `term` from `allTags`: case-insensitive, matched on the full value and on the
 * last path segment (nested tags "a/b"). Prefix matches come first, then substring matches; each group is sorted
 * by value. Tags already on the asset (`excludeIds`) are left out. At most `limit` results.
 */
export const getTagSuggestions = <T extends TagLike>(
  allTags: T[],
  term: string,
  excludeIds: Iterable<string> = [],
  limit = MAX_TAG_SUGGESTIONS,
): T[] => {
  const query = normalize(term);
  if (query.length === 0) {
    return [];
  }

  const excluded = new Set(excludeIds);
  const prefix: T[] = [];
  const substring: T[] = [];

  for (const tag of allTags) {
    if (excluded.has(tag.id)) {
      continue;
    }
    const value = tag.value.toLowerCase();
    const segment = lastSegment(value);
    if (value.startsWith(query) || segment.startsWith(query)) {
      prefix.push(tag);
    } else if (value.includes(query)) {
      substring.push(tag);
    }
  }

  const byValue = (a: T, b: T) => a.value.localeCompare(b.value);
  return [...prefix.sort(byValue), ...substring.sort(byValue)].slice(0, limit);
};

/** Existing tag whose full value equals `term`, case-insensitively (ignoring spaces around "/"). */
export const findExactTag = <T extends TagLike>(allTags: T[], term: string): T | undefined => {
  const query = tagKey(term);
  if (query.length === 0) {
    return undefined;
  }
  return allTags.find((tag) => tagKey(tag.value) === query);
};

export type TagTermPlan = {
  /** ids of existing tags to apply to the asset */
  existingIds: string[];
  /** values that don't exist yet and must be created (upserted) first */
  toCreate: string[];
};

/**
 * Work out what committing `terms` means for an asset that already has `assetTags`.
 * Terms matching a chip already on the asset (case-insensitive) are ignored. Terms matching an existing tag
 * (case-insensitive) reuse it, so "Travel" applies the existing "travel" tag instead of creating a twin. New
 * nested values are normalised ("a / b" -> "a/b") and reuse an existing ancestor's spelling.
 * Only additions are planned: nothing here ever removes a tag.
 */
export const planTagTerms = (terms: string[], assetTags: TagLike[], allTags: TagLike[]): TagTermPlan => {
  const onAsset = new Set(assetTags.map((tag) => tagKey(tag.value)));
  const onAssetIds = new Set(assetTags.map((tag) => tag.id));
  const existingIds: string[] = [];
  const toCreate: string[] = [];
  const seen = new Set<string>();

  for (const term of terms) {
    const key = tagKey(term);
    if (key.length === 0 || onAsset.has(key) || seen.has(key)) {
      continue;
    }
    seen.add(key);

    const match = findExactTag(allTags, term);
    if (match) {
      if (!onAssetIds.has(match.id) && !existingIds.includes(match.id)) {
        existingIds.push(match.id);
      }
    } else {
      toCreate.push(applyAncestorCasing(normalizeTagValue(term), allTags));
    }
  }

  return { existingIds, toCreate };
};
