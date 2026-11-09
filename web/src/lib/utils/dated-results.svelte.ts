// fork: search results view - date grouping and mention stepping for the dated results list.
import { findMentions, type MentionRange } from '$lib/utils/mentions';

type DatedAsset = { id: string; localDateTime: string; fileCreatedAt?: string; originalFileName?: string };

export type DateGroup<T> = { day: string; items: T[] };

/** Journal day of an asset: the calendar date of its local date-time, as stored (no time-zone shift). */
export const journalDay = (asset: Pick<DatedAsset, 'localDateTime'>) => asset.localDateTime.slice(0, 10);

const compareText = (a = '', b = '') => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Sort by journal date-time (oldest first unless `descending`), then file created time and file name like the
 * timeline, and group consecutive assets that share a day. Input order does not matter.
 */
export const groupByDay = <T extends DatedAsset>(assets: T[], descending = false): DateGroup<T>[] => {
  const sorted = assets.toSorted((a, b) => {
    const order =
      compareText(a.localDateTime, b.localDateTime) ||
      compareText(a.fileCreatedAt, b.fileCreatedAt) ||
      compareText(a.originalFileName, b.originalFileName);
    return descending ? -order : order;
  });
  const groups: DateGroup<T>[] = [];
  for (const asset of sorted) {
    const day = journalDay(asset);
    const last = groups.at(-1);
    if (last?.day === day) {
      last.items.push(asset);
    } else {
      groups.push({ day, items: [asset] });
    }
  }
  return groups;
};

export type MentionedItem<T> = { asset: T; text: string; mentions: MentionRange[]; firstMention: number };

/** Mentions per asset in display order; `firstMention` is the global index of the asset's first mention. */
export const collectMentions = <T>(assets: T[], getText: (asset: T) => string, terms: string[]) => {
  let total = 0;
  let pages = 0;
  const items: MentionedItem<T>[] = assets.map((asset) => {
    const text = getText(asset);
    const mentions = findMentions(text, terms);
    const item = { asset, text, mentions, firstMention: total };
    total += mentions.length;
    if (mentions.length > 0) {
      pages++;
    }
    return item;
  });
  return { items, total, pages };
};

/** Which asset (by position) and which mention inside it a global mention index points at. */
export const locateMention = (counts: number[], index: number) => {
  let remaining = index;
  for (const [position, count] of counts.entries()) {
    if (remaining < count) {
      return { position, mention: remaining };
    }
    remaining -= count;
  }
  return undefined;
};

/**
 * Steps through `total` mentions. Starts before the first one (current = -1); next/previous wrap around, so the
 * first "next" lands on mention 1 and "previous" from the start lands on the last one.
 */
export class MentionCursor {
  #total = $state(0);
  #current = $state(-1);

  constructor(total = 0) {
    this.#total = total;
  }

  get total() {
    return this.#total;
  }

  /** 0-based index of the highlighted mention, -1 for none. */
  get current() {
    return this.#current;
  }

  /** Keep the position when results grow (more pages loaded); reset when it falls outside. */
  setTotal(total: number) {
    this.#total = total;
    if (this.#current >= total) {
      this.#current = -1;
    }
  }

  reset() {
    this.#current = -1;
  }

  next() {
    if (this.#total > 0) {
      this.#current = (this.#current + 1) % this.#total;
    }
    return this.#current;
  }

  previous() {
    if (this.#total > 0) {
      this.#current = this.#current <= 0 ? this.#total - 1 : this.#current - 1;
    }
    return this.#current;
  }
}
