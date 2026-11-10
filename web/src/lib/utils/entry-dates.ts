// fork: entry dates - pages listed under every entry date written on them (an entry that starts mid-page)
import type { EntryDateItemDto, EntryDateSearchDto } from '@immich/sdk';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_DAY = /^(\d{2})-(\d{2})$/;

const validMonthDay = (month: number, day: number, year = 2000) => {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
};

/** The search request for `/entry-dates?date=YYYY-MM-DD` or `?md=MM-DD` (every year), or undefined when neither is a
 * real date. */
export const entryDateRequest = (params: URLSearchParams): EntryDateSearchDto | undefined => {
  const date = params.get('date');
  const iso = date ? ISO_DATE.exec(date) : null;
  if (iso && validMonthDay(Number(iso[2]), Number(iso[3]), Number(iso[1]))) {
    return { date: date! };
  }
  const md = params.get('md');
  const monthDay = md ? MONTH_DAY.exec(md) : null;
  if (monthDay && validMonthDay(Number(monthDay[1]), Number(monthDay[2]))) {
    return { month: Number(monthDay[1]), day: Number(monthDay[2]) };
  }
  return undefined;
};

const pad = (n: number) => String(n).padStart(2, '0');

/** `/entry-dates` query params for a parsed search date: a year pins one day, no year means every year. */
export const entryDateParams = ({ month, day, year }: { month: number; day: number; year?: number }) =>
  year === undefined ? { md: `${pad(month)}-${pad(day)}` } : { date: `${year}-${pad(month)}-${pad(day)}` };

export type EntryDateGroup = { entryDate: string; items: EntryDateItemDto[] };

/** Items grouped by entry date, keeping the server's order. */
export const groupByEntryDate = (items: EntryDateItemDto[]): EntryDateGroup[] => {
  const groups: EntryDateGroup[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.entryDate === item.entryDate) {
      last.items.push(item);
    } else {
      groups.push({ entryDate: item.entryDate, items: [item] });
    }
  }
  return groups;
};

export const countMidPage = (items: EntryDateItemDto[]) => items.filter((item) => item.midPage).length;
