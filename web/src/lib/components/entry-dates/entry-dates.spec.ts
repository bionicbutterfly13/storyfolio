// fork: entry dates - the /entry-dates page and the search-page link.
import { searchEntryDate, type EntryDateItemDto, type EntryDateSearchResponseDto } from '@immich/sdk';
import { render, screen, waitFor } from '@testing-library/svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import EntryDatesPage from '../../../routes/(user)/entry-dates/+page.svelte';
import EntryDateSearchLink from './EntryDateSearchLink.svelte';

const location = vi.hoisted(() => ({ url: new URL('http://localhost/entry-dates') }));

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, searchEntryDate: vi.fn() };
});
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
vi.mock('$app/state', async () => {
  const actual = await vi.importActual<typeof import('$app/state')>('$app/state');
  return {
    ...actual,
    page: new Proxy(actual.page, {
      get: (target, key) => (key === 'url' ? location.url : Reflect.get(target, key)),
    }),
  };
});
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('../browse-order/__test__/LayoutMock.svelte'));

vi.setConfig({ testTimeout: 30_000 });

const item = (id: string, entryDate: string, pageDate: string, line: number): EntryDateItemDto =>
  ({
    asset: { id, originalFileName: `${id}.jpg`, thumbhash: null },
    entryDate,
    pageDate,
    line,
    source: line > 0 ? 'header' : 'page',
    confidence: line > 0 ? 0.9 : 1,
    midPage: entryDate !== pageDate,
  }) as unknown as EntryDateItemDto;

const response: EntryDateSearchResponseDto = {
  items: [item('mid', '1995-07-28', '1995-07-27', 8), item('own', '1995-07-28', '1995-07-28', 0)],
  month: 7,
  day: 28,
  year: 1995,
};

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
});

beforeEach(() => {
  vi.mocked(searchEntryDate).mockReset();
});

describe('entry dates page', () => {
  it('lists a mid-page entry under its own date, with the badge and the page date', async () => {
    location.url = new URL('http://localhost/entry-dates?date=1995-07-28');
    vi.mocked(searchEntryDate).mockResolvedValue(response);
    render(EntryDatesPage, { data: { meta: { title: 'Entry dates' } } as never });

    await waitFor(() => expect(screen.getAllByTestId('entry-date-item')).toHaveLength(2));
    expect(searchEntryDate).toHaveBeenCalledWith({ entryDateSearchDto: { date: '1995-07-28', size: 1000 } });
    expect(screen.getByTestId('entry-date-group').dataset.entryDate).toBe('1995-07-28');
    const [mid, own] = screen.getAllByTestId('entry-date-item');
    expect(mid.dataset.midPage).toBe('true');
    expect(mid.textContent).toContain('starts mid-page · line 8');
    expect(mid.textContent).toContain('Page dated');
    expect(mid.getAttribute('href')).toBe('/photos/mid');
    expect(own.dataset.midPage).toBe('false');
    expect(own.querySelector('[data-testid="mid-page-badge"]')).toBeNull();
    expect(screen.getByTestId('entry-date-summary').textContent).toContain('2 pages, 1 start mid-page');
  });

  it('md= searches month+day across years; no date makes no request', async () => {
    location.url = new URL('http://localhost/entry-dates?md=06-16');
    vi.mocked(searchEntryDate).mockResolvedValue({ items: [], month: 6, day: 16 });
    const { unmount } = render(EntryDatesPage, { data: { meta: { title: 'Entry dates' } } as never });
    await waitFor(() =>
      expect(searchEntryDate).toHaveBeenCalledWith({ entryDateSearchDto: { month: 6, day: 16, size: 1000 } }),
    );
    unmount();

    vi.mocked(searchEntryDate).mockClear();
    location.url = new URL('http://localhost/entry-dates');
    render(EntryDatesPage, { data: { meta: { title: 'Entry dates' } } as never });
    await screen.findByText('Pick a date to see the journal entries written for it.');
    expect(searchEntryDate).not.toHaveBeenCalled();
  });
});

describe('EntryDateSearchLink', () => {
  it('a date query links to the entry-date page with counts', async () => {
    vi.mocked(searchEntryDate).mockResolvedValue({ ...response, year: undefined });
    render(EntryDateSearchLink, { query: 'July 28' });
    const link = await screen.findByTestId('entry-date-search-link');
    expect(searchEntryDate).toHaveBeenCalledWith({ entryDateSearchDto: { query: 'July 28', size: 1000 } });
    expect(link.getAttribute('href')).toBe('/entry-dates?md=07-28');
    expect(link.textContent).toContain('2 pages (1 start mid-page)');
  });

  it('a query with a year pins the day', async () => {
    vi.mocked(searchEntryDate).mockResolvedValue(response);
    render(EntryDateSearchLink, { query: '7/28/95' });
    expect((await screen.findByTestId('entry-date-search-link')).getAttribute('href')).toBe(
      '/entry-dates?date=1995-07-28',
    );
  });

  it('no request for a query without a digit; no link when nothing matches', async () => {
    render(EntryDateSearchLink, { query: 'tulip garden' });
    expect(searchEntryDate).not.toHaveBeenCalled();

    vi.mocked(searchEntryDate).mockResolvedValue({ items: [] });
    render(EntryDateSearchLink, { query: 'room 12' });
    await waitFor(() => expect(searchEntryDate).toHaveBeenCalled());
    expect(screen.queryByTestId('entry-date-search-link')).toBeNull();
  });
});
