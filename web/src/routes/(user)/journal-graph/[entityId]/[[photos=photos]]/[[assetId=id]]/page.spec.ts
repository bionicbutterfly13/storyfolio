// fork: journal graph - the entity view: who or what it is, what it connects to, and its pages by date (made-up data)
import {
  AssetOrder,
  getJournalGraphEntity,
  getJournalGraphEntityPages,
  type JournalGraphConnectionDto,
  type JournalGraphEntityResponseDto,
} from '@immich/sdk';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { searchOrderManager } from '$lib/managers/search-order-manager.svelte';
import { assetFactory } from '@test-data/factories/asset-factory';
import { load } from './+page';
import EntityPage from './+page.svelte';

vi.mock('$app/state', () => ({
  page: { url: new URL('http://localhost/journal-graph/1'), route: { id: null }, params: {} },
}));
vi.mock('$app/navigation', () => ({ goto: vi.fn(), afterNavigate: vi.fn(), beforeNavigate: vi.fn() }));
vi.mock('$lib/components/layouts/UserPageLayout.svelte', () => import('./__test__/WrapperMock.svelte'));
vi.mock(
  '$lib/components/shared-components/gallery-viewer/GalleryViewer.svelte',
  () => import('./__test__/GalleryMock.svelte'),
);
vi.mock('@immich/sdk', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@immich/sdk')>()),
  getJournalGraphEntityPages: vi.fn(),
  getJournalGraphEntity: vi.fn(),
}));
vi.mock('$lib/utils/auth', () => ({ authenticate: vi.fn() }));
vi.mock('$lib/utils/handle-error', () => ({ handleError: vi.fn() }));
vi.mock('$lib/managers/journal-graph-manager.svelte', () => ({
  journalGraphManager: { available: true, ensure: () => Promise.resolve(true) },
}));

vi.setConfig({ testTimeout: 30_000 });

const connection = (id: number, name: string, extra: Partial<JournalGraphConnectionDto> = {}) => ({
  entity: { id, name, type: 'person', kind: null },
  types: [{ type: 'knows', outgoing: true }],
  pageCount: 2,
  firstDate: '1990-01-01',
  lastDate: '1991-01-01',
  ...extra,
});

const ann = (extra: Partial<JournalGraphEntityResponseDto> = {}): JournalGraphEntityResponseDto => ({
  id: 1,
  name: 'Ann Example',
  type: 'person',
  kind: 'fictional',
  note: 'A friend from Springfield.',
  aliases: ['Annie', 'A.E.', 'Ann E.', 'Nan', 'Anna', 'Annette', 'Ann of Springfield', 'The Neighbor'],
  pageCount: 12,
  firstDate: '1990-01-02',
  lastDate: '1994-07-26',
  connections: [
    connection(2, 'Bob Sample', {
      types: [
        { type: 'works-for', outgoing: true },
        { type: 'knows', outgoing: false },
      ],
      pageCount: 5,
    }),
    connection(3, 'Springfield', { entity: { id: 3, name: 'Springfield', type: 'place', kind: null } }),
  ],
  ...extra,
});
const bob = { ...ann(), id: 2, name: 'Bob Sample', kind: null, aliases: [], connections: [] };

const pageAsset = (id: string, day: string) =>
  assetFactory.build({ id, localDateTime: `${day}T10:00:00.000Z`, fileCreatedAt: `${day}T10:00:00.000Z` });

const mount = (data: Record<string, unknown>) =>
  render(EntityPage, { data: { meta: { title: 'Ann Example' }, ...data } as never });

beforeAll(async () => {
  await init({ fallbackLocale: 'en-US' });
  register('en-US', () => import('$i18n/en.json'));
  await waitLocale('en-US');
});

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  searchOrderManager.reset();
  vi.mocked(getJournalGraphEntityPages).mockResolvedValue({
    assets: { items: [pageAsset('p2', '1994-07-26'), pageAsset('p1', '1990-01-02')], nextPage: null },
    total: 2,
  });
});

describe('entity view', () => {
  it('says who or what it is: name, type and kind, other names, note, pages and dates', () => {
    mount({ entity: ann() });
    const header = screen.getByTestId('entity-header');
    expect(within(header).getByRole('heading', { level: 1 })).toHaveTextContent('Ann Example');
    expect(within(header).getByTestId('entity-type-kind')).toHaveTextContent('Person · fictional');
    expect(within(header).getByTestId('entity-note')).toHaveTextContent('A friend from Springfield.');
    expect(within(header).getByTestId('entity-pages')).toHaveTextContent('12 pages, January 2, 1990 to July 26, 1994');
  });

  it('lists 6 other names, then "+N more"', async () => {
    mount({ entity: ann() });
    const aliases = screen.getByTestId('entity-aliases');
    expect(aliases).toHaveTextContent('Also written as: Annie, A.E., Ann E., Nan, Anna, Annette');
    expect(aliases).not.toHaveTextContent('The Neighbor');
    await fireEvent.click(within(aliases).getByRole('button', { name: '+2 more' }));
    expect(aliases).toHaveTextContent('Ann of Springfield, The Neighbor');
  });

  it('lists the connections as the server sorts them, each with its links, shared pages and "Together"', () => {
    mount({ entity: ann() });
    const rows = screen.getAllByTestId('entity-connection');
    expect(rows).toHaveLength(2);
    const [first, second] = rows;
    expect(within(first).getByRole('link', { name: 'Bob Sample' })).toHaveAttribute('href', '/journal-graph/2');
    expect(first).toHaveTextContent('works for → Bob Sample');
    expect(first).toHaveTextContent('Bob Sample → knows');
    expect(first).toHaveTextContent('5 shared pages');
    expect(within(first).getByRole('link', { name: 'Together' })).toHaveAttribute('href', '/journal-graph/1?with=2');
    expect(within(second).getByRole('link', { name: 'Springfield' })).toHaveAttribute('href', '/journal-graph/3');
  });

  it('calls a placeholder name "Unnamed" with its type, in the header and the connections', () => {
    mount({
      entity: ann({ name: 'entity 1', connections: [connection(4, 'entity 4')], aliases: [] }),
    });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Unnamed person');
    const row = screen.getByTestId('entity-connection');
    expect(within(row).getByRole('link', { name: 'Unnamed person' })).toHaveAttribute('href', '/journal-graph/4');
    expect(row).toHaveTextContent('knows → Unnamed person');
    expect(row).not.toHaveTextContent('entity 4');
  });

  it('lists 20 connections, then "Show all"', async () => {
    const many = Array.from({ length: 23 }, (_, index) => connection(index + 10, `Person ${index + 10}`));
    mount({ entity: ann({ connections: many }) });
    expect(screen.getAllByTestId('entity-connection')).toHaveLength(20);
    await fireEvent.click(screen.getByTestId('entity-connections-all'));
    expect(screen.getAllByTestId('entity-connection')).toHaveLength(23);
  });

  it('lists its pages by date, oldest first, in the dated list', async () => {
    mount({ entity: ann() });
    await waitFor(() => expect(screen.getAllByTestId('dated-result')).toHaveLength(2));
    expect(screen.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual(['p1', 'p2']);
    expect(getJournalGraphEntityPages).toHaveBeenCalledExactlyOnceWith({
      id: 1,
      journalGraphEntityPagesDto: { page: 1, size: 100, order: AssetOrder.Asc, withExif: true },
    });
    expect(screen.getByTestId('gallery')).toHaveAttribute('data-count', '2');
  });

  it('drops a page the viewer removed (trashed, archived) from the list, as the search page does', async () => {
    mount({ entity: ann() });
    await waitFor(() => expect(screen.getAllByTestId('dated-result')).toHaveLength(2));
    await fireEvent.click(screen.getByTestId('viewer-remove-first'));
    await waitFor(() => expect(screen.getAllByTestId('dated-result')).toHaveLength(1));
  });

  it('turns to newest first with the order switch', async () => {
    mount({ entity: ann() });
    await waitFor(() => expect(getJournalGraphEntityPages).toHaveBeenCalledOnce());
    await fireEvent.click(screen.getByTestId('entity-order-toggle'));
    await waitFor(() => expect(getJournalGraphEntityPages).toHaveBeenCalledTimes(2));
    expect(vi.mocked(getJournalGraphEntityPages).mock.calls[1][0].journalGraphEntityPagesDto.order).toBe(
      AssetOrder.Desc,
    );
    await waitFor(() =>
      expect(screen.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual(['p2', 'p1']),
    );
  });

  it('with another entity: only the pages of both, and a link back to all of them', async () => {
    mount({ entity: ann(), withEntity: bob });
    expect(screen.getByTestId('entity-with')).toHaveTextContent('Pages with both Ann Example and Bob Sample');
    expect(within(screen.getByTestId('entity-with')).getByRole('link', { name: 'Show all pages' })).toHaveAttribute(
      'href',
      '/journal-graph/1',
    );
    await waitFor(() => expect(getJournalGraphEntityPages).toHaveBeenCalledOnce());
    expect(vi.mocked(getJournalGraphEntityPages).mock.calls[0][0].journalGraphEntityPagesDto.withEntityId).toBe(2);
  });

  it('a "with" entity that is not there: the pair is not found, with a link to the first entity alone', () => {
    mount({ entity: ann(), withMissing: true });
    const missing = screen.getByTestId('entity-with-missing');
    expect(missing).toHaveTextContent('Not found');
    expect(within(missing).getByRole('link', { name: 'Ann Example' })).toHaveAttribute('href', '/journal-graph/1');
    expect(screen.queryByTestId('dated-result')).toBeNull();
    expect(screen.queryByTestId('entity-header')).toBeNull();
    expect(getJournalGraphEntityPages).not.toHaveBeenCalled();
  });

  it('a failed page load says so and tries again on "Retry"', async () => {
    vi.mocked(getJournalGraphEntityPages).mockRejectedValueOnce(new Error('server down'));
    mount({ entity: ann() });
    const failed = await screen.findByTestId('entity-pages-failed');
    expect(screen.queryByTestId('dated-result')).toBeNull();
    await fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getAllByTestId('dated-result')).toHaveLength(2));
    expect(screen.queryByTestId('entity-pages-failed')).toBeNull();
    expect(getJournalGraphEntityPages).toHaveBeenCalledTimes(2);
  });

  // a private name must not stay in the browser history after a sign-out
  it('titles the page "Journal graph", never with the entity name', async () => {
    vi.mocked(getJournalGraphEntity).mockResolvedValue(ann());
    const data = await load({
      params: { entityId: '1' },
      url: new URL('http://localhost/journal-graph/1'),
    } as never);
    expect(data).toMatchObject({ entity: { name: 'Ann Example' }, meta: { title: 'Journal graph' } });
  });

  it('shows the not-found state for an unknown entity (or when the user has no graph), and asks nothing', () => {
    mount({});
    expect(screen.getByTestId('entity-not-found')).toHaveTextContent('Not found');
    expect(screen.queryByTestId('entity-header')).toBeNull();
    expect(getJournalGraphEntityPages).not.toHaveBeenCalled();
  });
});
