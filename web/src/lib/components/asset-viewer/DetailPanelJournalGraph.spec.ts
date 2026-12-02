// fork: journal graph - "On this page" in the viewer's detail panel: the people, places, events, groups and things a
// page names, and the relations it is evidence for (made-up names only)
import { getJournalGraphAsset, type JournalGraphAssetResponseDto } from '@immich/sdk';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { assetFactory } from '@test-data/factories/asset-factory';
import DetailPanelJournalGraph from './DetailPanelJournalGraph.svelte';

const journalGraph = vi.hoisted(() => ({ available: true }));
vi.mock('$lib/managers/journal-graph-manager.svelte', () => ({
  journalGraphManager: {
    get available() {
      return journalGraph.available;
    },
    ensure: () => Promise.resolve(journalGraph.available),
  },
}));
vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return { ...sdk, getJournalGraphAsset: vi.fn() };
});

const ann = { id: 1, name: 'Ann Example', type: 'person' };
const bob = { id: 2, name: 'Bob Sample', type: 'person' };
const town = { id: 3, name: 'Springfield', type: 'place' };

const pageGraph = (relations = 2): JournalGraphAssetResponseDto => ({
  entities: [
    { ...ann, nameOnPage: 'Annie', kind: null, note: null, pageCount: 12, unsure: false },
    { ...bob, nameOnPage: 'Bob Sample', kind: null, note: null, pageCount: 3, unsure: true },
    { ...town, nameOnPage: 'Springfield', kind: 'fictional', note: null, pageCount: 5, unsure: false },
    {
      id: 4,
      type: 'thing',
      name: 'Red Bicycle',
      nameOnPage: 'Red Bicycle',
      kind: null,
      note: null,
      pageCount: 1,
      unsure: false,
    },
  ],
  relations: [
    {
      id: 1,
      type: 'lives-in',
      src: ann,
      dst: town,
      start: '1991-07-09',
      end: null,
      whenText: 'that summer',
      unsure: false,
    },
    { id: 2, type: 'knows', src: ann, dst: bob, start: null, end: null, whenText: 'since school', unsure: true },
    ...Array.from({ length: relations - 2 }, (_, index) => ({
      id: index + 3,
      type: 'writes-to',
      src: bob,
      dst: ann,
      start: null,
      end: null,
      whenText: null,
      unsure: false,
    })),
  ],
});

const renderPanel = (asset = assetFactory.build({ id: 'asset-1' })) => render(DetailPanelJournalGraph, { asset });

describe('DetailPanelJournalGraph', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    journalGraph.available = true;
  });

  it('groups what the page names under People, Places, Things, each a chip to its entity view', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(pageGraph());
    renderPanel();
    const panel = await screen.findByTestId('journal-graph-panel');
    expect(within(panel).getByText('journal_graph_on_this_page')).toBeInTheDocument();
    const groups = within(panel).getAllByTestId('journal-graph-group');
    expect(groups.map((group) => group.dataset.type)).toEqual(['person', 'place', 'thing']);
    expect(within(groups[0]).getByText('journal_graph_types_person')).toBeInTheDocument();
    const chips = within(groups[0]).getAllByTestId('entity-chip');
    expect(chips.map((chip) => chip.getAttribute('href'))).toEqual(['/journal-graph/1', '/journal-graph/2']);
  });

  it('shows the name as the page writes it, marks an unsure one with "?", and a fictional one', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(pageGraph());
    renderPanel();
    await screen.findByTestId('journal-graph-panel');
    const [annChip, bobChip] = screen.getAllByTestId('entity-chip');
    expect(within(annChip).getByTestId('entity-name-on-page')).toHaveTextContent('Annie');
    expect(annChip).toHaveAttribute('title', 'Annie');
    expect(bobChip).toHaveTextContent('Bob Sample?');
    expect(bobChip).toHaveAttribute('title', 'journal_graph_not_certain');
    expect(within(bobChip).queryByTestId('entity-name-on-page')).toBeNull();
    const fictional = screen.getAllByTestId('entity-fictional');
    expect(fictional).toHaveLength(1);
    expect(fictional[0].closest('a')).toHaveTextContent('Springfield');
    expect(fictional[0]).toHaveTextContent('journal_graph_fictional');
  });

  it('lists the relations in plain words with their date or the words of the page', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(pageGraph());
    renderPanel();
    const lines = await screen.findAllByTestId('journal-graph-relation');
    expect(lines[0]).toHaveTextContent('Ann Example — lives in → Springfield');
    expect(within(lines[0]).getByTestId('journal-graph-relation-when')).toHaveTextContent('1991');
    expect(lines[1]).toHaveTextContent('Ann Example — knows → Bob Sample');
    expect(within(lines[1]).getByTestId('journal-graph-relation-when')).toHaveTextContent('since school');
    expect(within(lines[1]).getByTestId('journal-graph-relation-unsure')).toHaveTextContent('?');
    expect(within(lines[0]).queryByTestId('journal-graph-relation-unsure')).toBeNull();
    expect(
      within(lines[0])
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/journal-graph/1', '/journal-graph/3']);
  });

  it('calls an entity with a placeholder name unnamed, with its type, still linking to its view', async () => {
    const stranger = { id: 9, name: 'entity 9', type: 'person' };
    vi.mocked(getJournalGraphAsset).mockResolvedValue({
      entities: [{ ...ann, nameOnPage: 'Ann', kind: null, note: null, pageCount: 1, unsure: false }],
      relations: [
        { id: 1, type: 'knows', src: ann, dst: stranger, start: null, end: null, whenText: null, unsure: false },
      ],
    });
    renderPanel();
    const [line] = await screen.findAllByTestId('journal-graph-relation');
    expect(line).toHaveTextContent('Ann Example — knows → journal_graph_unnamed');
    expect(within(line).getByRole('link', { name: 'journal_graph_unnamed' })).toHaveAttribute(
      'href',
      '/journal-graph/9',
    );
    expect(line).not.toHaveTextContent('entity 9');
  });

  it('shows a page that is evidence for relations even when it names no entity itself', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue({
      entities: [],
      relations: [{ id: 1, type: 'knows', src: ann, dst: bob, start: null, end: null, whenText: null, unsure: false }],
    });
    renderPanel();
    const panel = await screen.findByTestId('journal-graph-panel');
    expect(within(panel).queryAllByTestId('journal-graph-group')).toHaveLength(0);
    expect(within(panel).getByTestId('journal-graph-relation')).toHaveTextContent('Ann Example — knows → Bob Sample');
  });

  it('lists 12 relations, then "Show all"', async () => {
    vi.mocked(getJournalGraphAsset).mockResolvedValue(pageGraph(15));
    renderPanel();
    expect(await screen.findAllByTestId('journal-graph-relation')).toHaveLength(12);
    await fireEvent.click(screen.getByTestId('journal-graph-relations-all'));
    expect(screen.getAllByTestId('journal-graph-relation')).toHaveLength(15);
    expect(screen.queryByTestId('journal-graph-relations-all')).toBeNull();
  });

  it('ignores an answer for a page the viewer has left', async () => {
    let finishFirst!: (value: JournalGraphAssetResponseDto) => void;
    vi.mocked(getJournalGraphAsset)
      .mockReturnValueOnce(new Promise((resolve) => (finishFirst = resolve)))
      .mockResolvedValueOnce({
        entities: [{ ...town, nameOnPage: 'Springfield', kind: null, note: null, pageCount: 5, unsure: false }],
        relations: [],
      });
    const { rerender } = renderPanel(assetFactory.build({ id: 'asset-1' }));
    await rerender({ asset: assetFactory.build({ id: 'asset-2' }) });
    await waitFor(() => expect(screen.getByTestId('entity-chip')).toHaveTextContent('Springfield'));
    finishFirst(pageGraph());
    await Promise.resolve();
    expect(screen.getAllByTestId('entity-chip')).toHaveLength(1);
    expect(getJournalGraphAsset).toHaveBeenNthCalledWith(2, { id: 'asset-2' });
  });

  it('asks nothing and shows nothing when the user has no graph', async () => {
    journalGraph.available = false;
    renderPanel();
    await Promise.resolve();
    expect(getJournalGraphAsset).not.toHaveBeenCalled();
    expect(screen.queryByTestId('journal-graph-panel')).toBeNull();
  });

  it('shows nothing for a page that names nothing or when the request fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(getJournalGraphAsset).mockResolvedValueOnce({ entities: [], relations: [] });
    const first = renderPanel();
    await waitFor(() => expect(getJournalGraphAsset).toHaveBeenCalledOnce());
    expect(screen.queryByTestId('journal-graph-panel')).toBeNull();
    first.unmount();
    vi.mocked(getJournalGraphAsset).mockRejectedValueOnce(new Error('graph down'));
    renderPanel(assetFactory.build({ id: 'asset-2' }));
    await waitFor(() => expect(log).toHaveBeenCalledOnce());
    expect(screen.queryByTestId('journal-graph-panel')).toBeNull();
    log.mockRestore();
  });
});
