// fork: entry dates. Dates written on a journal page as entry headers (a new entry that starts mid-page).
// Port of scripts/entry_dates.py (a separate import-scripts repository); both must give identical results on
// test/fixtures/entry-date-cases.json. Rules: .planning/specs/entry-dates.md ("Extraction rules").

export const ENTRY_DATE_MIN_CONFIDENCE = 0.5;
const HEADER_CONFIDENCE = 0.9;
const HEADER_TEXT_CONFIDENCE = 0.7;
const HEADER_FAR_CONFIDENCE = 0.3;
const MENTION_CONFIDENCE = 0.2;
const FAR_DAYS = 40;

export type EntryDateSource = 'header' | 'mention';

export type EntryDateHit = {
  /** YYYY-MM-DD */
  date: string;
  /** 1-based line number */
  line: number;
  source: EntryDateSource;
  confidence: number;
  /** the matched date text */
  text: string;
};

export type DateQuery = { month: number; day: number; year?: number };

const MONTHS: Record<string, number> = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const WEEKDAYS = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'mon',
  'tue',
  'tues',
  'wed',
  'thu',
  'thur',
  'thurs',
  'fri',
  'sat',
  'sun',
];

// longest first: "sept" before "sep"
const alt = (words: string[]) => [...words].sort((a, b) => b.length - a.length).join('|');

const WEEKDAY = String.raw`\b(?:${alt(WEEKDAYS)})(?![a-z])`;
const SPELLED =
  String.raw`\b(?<mon>${alt(Object.keys(MONTHS))})(?![a-z])(?:\.\s*|\s+)(?<sday>\d{1,2})(?!\d)(?:st|nd|rd|th)?(?![a-z])` +
  String.raw`(?:,\s*(?<sy4>\d{4})(?!\d)|\s+(?<sy4b>\d{4})(?!\d)|,\s*'(?<sy2>\d{2})(?!\d))?`;
const SLASH = String.raw`(?<![\p{L}\p{N}_/-])(?<nm>\d{1,2})\/(?<nd>\d{1,2})(?:\/(?<ny>\d{4}|\d{2}))?(?![\d/])`;
const DASH = String.raw`(?<![\p{L}\p{N}_/-])(?<dm>\d{1,2})-(?<dd>\d{1,2})-(?<dy>\d{4}|\d{2})(?![\d-])`;
const DATE = `${SPELLED}|${SLASH}|${DASH}`;

const MARKERS_RE = /^[\s*\-•{[(>#]*/u;
const WEEKDAY_PREFIX_RE = new RegExp(String.raw`${WEEKDAY}\.?,?\s*`, 'iuy');
// what may follow a 0.9 header: weekday names, a time, punctuation, whitespace
const TIME_RE = /\b\d{1,2}(?::\d{2})?\s*[ap]\.?\s*m\b\.?|\bnoon\b|\bmidnight\b/giu;
const WEEKDAY_WORD_RE = new RegExp(WEEKDAY, 'giu');
const ALNUM_RE = /[\p{L}\p{N}]/u;
const ISO_RE = /^(?<y>\d{4})-(?<m>\d{1,2})-(?<d>\d{1,2})$/u;
const QUERY_RE = new RegExp(String.raw`^(?:${WEEKDAY}\.?,?\s*)?(?:${DATE})$`, 'iu');

const DAY_MS = 86_400_000;

const toYear = (s: string) => {
  const y = Number.parseInt(s, 10);
  if (s.length === 2) {
    return y <= 30 ? 2000 + y : 1900 + y;
  }
  return y;
};

/** days since epoch for a valid date, else null */
const dayNumber = (y: number, m: number, d: number): number | null => {
  if (m < 1 || m > 12 || d < 1 || d > 31) {
    return null;
  }
  const t = Date.UTC(y, m - 1, d);
  const date = new Date(t);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return t / DAY_MS;
};

/** true only for a strict YYYY-MM-DD string naming a real calendar day (2018-02-30 is false) */
export const isIsoCalendarDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return !!match && dayNumber(Number(match[1]), Number(match[2]), Number(match[3])) !== null;
};

const isoOf = (dayNum: number) => new Date(dayNum * DAY_MS).toISOString().slice(0, 10);

const parsePageDate = (pageDate: string) => {
  const [y, m, d] = pageDate.slice(0, 10).split('-').map(Number);
  const n = dayNumber(y, m, d);
  if (n === null) {
    throw new Error(`invalid page date ${pageDate}`);
  }
  return { year: y, n };
};

/** explicit year: that date or null. No year: the page's year, unless the previous or next year puts the date
 * within FAR_DAYS of the page date; the closest such candidate wins (ties: same year, previous, next). */
const resolve = (year: number | undefined, month: number, day: number, page: { year: number; n: number }) => {
  if (year !== undefined) {
    return dayNumber(year, month, day);
  }
  let best: number | null = null;
  for (const k of [0, -1, 1]) {
    const c = dayNumber(page.year + k, month, day);
    if (c === null || (k !== 0 && Math.abs(c - page.n) > FAR_DAYS)) {
      continue;
    }
    if (best === null || Math.abs(c - page.n) < Math.abs(best - page.n)) {
      best = c;
    }
  }
  return best;
};

const partsOf = (g: Record<string, string | undefined>) => {
  if (g.mon) {
    const y = g.sy4 ?? g.sy4b ?? g.sy2;
    return {
      year: y ? toYear(y) : undefined,
      month: MONTHS[g.mon.toLowerCase()],
      day: Number(g.sday),
      numeric: false,
    };
  }
  if (g.nm) {
    return { year: g.ny ? toYear(g.ny) : undefined, month: Number(g.nm), day: Number(g.nd), numeric: true };
  }
  return { year: toYear(g.dy!), month: Number(g.dm), day: Number(g.dd), numeric: true };
};

const headerConfidence = (rest: string, n: number, pageN: number) => {
  if (Math.abs(n - pageN) > FAR_DAYS) {
    return HEADER_FAR_CONFIDENCE;
  }
  const stripped = rest.replaceAll(TIME_RE, ' ').replaceAll(WEEKDAY_WORD_RE, ' ');
  return ALNUM_RE.test(stripped) ? HEADER_TEXT_CONFIDENCE : HEADER_CONFIDENCE;
};

/** Every date written on the page, sorted by line then column. pageDate = YYYY-MM-DD (asset local date). */
export const extractEntryDates = (text: string | null | undefined, pageDate: string): EntryDateHit[] => {
  const page = parsePageDate(pageDate);
  const hits: (EntryDateHit & { col: number })[] = [];
  const lines = (text ?? '').split('\n');
  for (const [index, line] of lines.entries()) {
    const start = MARKERS_RE.exec(line)![0].length;
    WEEKDAY_PREFIX_RE.lastIndex = start;
    const wd = WEEKDAY_PREFIX_RE.exec(line);
    const headerAt = new Set([start, wd ? start + wd[0].length : start]);
    let i = 0;
    for (const m of line.matchAll(new RegExp(DATE, 'giu'))) {
      const first = i++ === 0;
      const { year, month, day, numeric } = partsOf(m.groups ?? {});
      const isHeader = first && headerAt.has(m.index);
      if (!isHeader && numeric && year === undefined) {
        continue; // 1/2, 3/4: fractions, not dates
      }
      const n = resolve(year, month, day, page);
      if (n === null) {
        continue;
      }
      hits.push({
        date: isoOf(n),
        line: index + 1,
        source: isHeader ? 'header' : 'mention',
        confidence: isHeader ? headerConfidence(line.slice(m.index + m[0].length), n, page.n) : MENTION_CONFIDENCE,
        text: m[0].trim(),
        col: m.index,
      });
    }
  }
  hits.sort((a, b) => a.line - b.line || a.col - b.col);
  return hits.map(({ col: _col, ...hit }) => hit);
};

/** Headers confident enough to count as entry dates. */
export const entryDatesOf = (hits: EntryDateHit[]) =>
  hits.filter((h) => h.source === 'header' && h.confidence >= ENTRY_DATE_MIN_CONFIDENCE);

/** The query as a date when the whole query is one date (June 16, 6/16, June 16th, June 16, 1995, 6/16/95,
 * 1995-06-16, optional weekday prefix), else null. Month+day without a year must exist in some year. */
export const parseDateQuery = (query: string | null | undefined): DateQuery | null => {
  const q = (query ?? '').trim();
  let parts: { year?: number; month: number; day: number };
  const iso = ISO_RE.exec(q);
  if (iso) {
    parts = { year: Number(iso.groups!.y), month: Number(iso.groups!.m), day: Number(iso.groups!.d) };
  } else {
    const m = QUERY_RE.exec(q);
    if (!m) {
      return null;
    }
    parts = partsOf(m.groups ?? {});
  }
  // 2000 is a leap year: Feb 29 without a year is a real date
  if (dayNumber(parts.year ?? 2000, parts.month, parts.day) === null) {
    return null;
  }
  return parts.year === undefined
    ? { month: parts.month, day: parts.day }
    : { month: parts.month, day: parts.day, year: parts.year };
};
