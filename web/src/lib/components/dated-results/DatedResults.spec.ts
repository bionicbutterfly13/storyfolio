// fork: search results view
import '@testing-library/jest-dom';
import { fireEvent, screen, waitFor, within } from '@testing-library/svelte';
import { renderWithTooltips } from '$tests/helpers';
import { assetFactory } from '@test-data/factories/asset-factory';
import DatedResults from './DatedResults.svelte';

const page = (id: string, localDateTime: string, description: string) =>
  assetFactory.build({
    id,
    localDateTime,
    fileCreatedAt: localDateTime,
    originalFileName: `${id}.jpg`,
    exifInfo: { description },
  });

// server order deliberately not date order
const assets = [
  page('p3', '2020-05-01T10:00:00.000Z', 'Rex again. And Rex.'),
  page('p1', '2019-01-02T08:00:00.000Z', 'Lunch with Rex today.'),
  page('xray', '2019-01-02T09:00:00.000Z', 'Had a chest X-rex.'),
];

const renderResults = (terms = ['rex']) =>
  renderWithTooltips(DatedResults, { assets, terms, queryKey: 'rex', onOpen: vi.fn() });

describe('DatedResults', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  it('groups by journal date with headers, oldest first', () => {
    renderResults();
    const groups = screen.getAllByTestId('date-group');
    expect(groups.map((group) => group.dataset.day)).toEqual(['2019-01-02', '2020-05-01']);
    expect(screen.getAllByTestId('date-header')).toHaveLength(2);
    expect(screen.getAllByTestId('dated-result').map((row) => row.dataset.assetId)).toEqual(['p1', 'xray', 'p3']);
  });

  // 8 pages under 7 date headers read as a missing page; a day with several pages says how many
  it('shows the page count on a date header holding more than one page', () => {
    renderResults();
    const counts = screen.getAllByTestId('date-page-count');
    expect(counts).toHaveLength(1);
    expect(counts[0].closest<HTMLElement>('[data-testid="date-group"]')?.dataset.day).toBe('2019-01-02');
    expect(counts[0]).toHaveTextContent('date_group_page_count');
  });

  it('shows each page image with its full page text beside it', () => {
    renderResults();
    const row = screen.getAllByTestId('dated-result')[0];
    expect(within(row).getByRole('img')).toBeInTheDocument();
    expect(within(row).getByTestId('mention-text')).toHaveTextContent('Lunch with Rex today.');
  });

  it('counts mentions across results and per page, without the X-rex page', () => {
    renderResults();
    expect(screen.getByTestId('mention-count')).toHaveTextContent('mention_count');
    expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(3);
    expect(screen.getAllByTestId('page-mention-count')).toHaveLength(3);
  });

  it('starts on mention 1; one next highlights the 2nd; previous goes back; n and Shift+N do the same', async () => {
    renderResults();
    const current = () => document.querySelector<HTMLElement>('mark[aria-current="true"]')?.dataset.mention;
    expect(screen.getByTestId('mention-position')).toHaveTextContent('mention_position');
    await waitFor(() => expect(current()).toBe('0'));

    await fireEvent.click(screen.getByTestId('mention-next'));
    await waitFor(() => expect(current()).toBe('1'));
    // the second mention is the first "Rex" on the 2020 page (the X-rex page has none)
    expect(
      document.querySelector<HTMLElement>('mark[aria-current="true"]')?.closest<HTMLElement>('[data-asset-id]')?.dataset
        .assetId,
    ).toBe('p3');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId('mention-previous'));
    await waitFor(() => expect(current()).toBe('0'));
    await fireEvent.click(screen.getByTestId('mention-previous'));
    await waitFor(() => expect(current()).toBe('2'));

    await fireEvent.keyDown(document, { key: 'n' });
    await waitFor(() => expect(current()).toBe('0'));
    await fireEvent.keyDown(document, { key: 'n' });
    await waitFor(() => expect(current()).toBe('1'));
    await fireEvent.keyDown(document, { key: 'N', shiftKey: true });
    await waitFor(() => expect(current()).toBe('0'));
  });

  it('ignores n while typing in a field and while keys are off (viewer open)', async () => {
    const { rerender } = renderResults();
    const current = () => document.querySelector<HTMLElement>('mark[aria-current="true"]')?.dataset.mention;
    const input = document.createElement('input');
    document.body.append(input);
    await fireEvent.keyDown(input, { key: 'n' });
    expect(current()).toBe('0');
    input.remove();
    await rerender({
      componentProps: { assets, terms: ['rex'], queryKey: 'rex', onOpen: vi.fn(), keys: false },
    } as never);
    await fireEvent.keyDown(document, { key: 'n' });
    expect(current()).toBe('0');
  });

  it('keeps the current mention when more results load', async () => {
    const { rerender } = renderResults();
    const current = () => document.querySelector<HTMLElement>('mark[aria-current="true"]')?.dataset.mention;
    await fireEvent.click(screen.getByTestId('mention-next'));
    await waitFor(() => expect(current()).toBe('1'));
    const more = [...assets, page('p4', '2021-01-01T10:00:00.000Z', 'Rex once more.')];
    await rerender({ componentProps: { assets: more, terms: ['rex'], queryKey: 'rex', onOpen: vi.fn() } } as never);
    await waitFor(() => expect(document.querySelectorAll('mark[data-mention]')).toHaveLength(4));
    expect(current()).toBe('1');
  });

  it('builds the narrative summary on demand, in date order, from page text only', async () => {
    renderResults();
    expect(screen.queryByTestId('summary-panel')).toBeNull();
    await fireEvent.click(screen.getByTestId('summary-button'));
    const lines = await screen.findAllByTestId('summary-line');
    expect(lines.map((line) => line.textContent)).toEqual([
      expect.stringContaining('Lunch with Rex today.'),
      expect.stringContaining('Rex again.'),
    ]);
  });

  it('has no counter without a term', () => {
    renderResults([]);
    expect(screen.queryByTestId('mention-bar')).toBeNull();
    expect(screen.getAllByTestId('date-header')).toHaveLength(2);
  });

  // fork: search groups, meaning highlight - synthetic text only
  describe('result groups', () => {
    const exact = page('w1', '2019-01-01T08:00:00.000Z', 'The carol forest was quiet.');
    const partial = page('c1', '2018-06-01T08:00:00.000Z', 'Drove through Carolina and South Carolina.');
    const related = page('r1', '2017-03-01T08:00:00.000Z', 'An untouched wood, nobody had walked there. The end.');
    const sections: Record<string, 'word' | 'partial' | 'related'> = { w1: 'word', c1: 'partial', r1: 'related' };
    const renderGroups = (props: Record<string, unknown> = {}) =>
      renderWithTooltips(DatedResults, {
        assets: [related, partial, exact],
        terms: ['carol'],
        queryKey: 'carol',
        onOpen: vi.fn(),
        sectionOf: (asset: { id: string }) => sections[asset.id],
        ...props,
      });
    const rowOf = (id: string) =>
      document.querySelector<HTMLElement>(`[data-testid="dated-result"][data-asset-id="${CSS.escape(id)}"]`)!;

    afterEach(() => vi.unstubAllGlobals());

    it('lists exact word, then contains the word, then the meaning search under a red line that names it', () => {
      renderGroups();
      expect(screen.getAllByTestId('result-section-header').map((header) => header.dataset.section)).toEqual([
        'word',
        'partial',
        'related',
      ]);
      expect(screen.getByTestId('partial-divider')).toHaveClass('h-1', 'bg-blue-500');
      // fork: meaning search - a red line with the words "Meaning search"
      const meaning = screen.getByTestId('related-divider');
      // no translations are loaded here: the key of the label "Meaning search" (album-search.spec checks the words)
      expect(meaning).toHaveTextContent('search_section_related');
      const lines = [...meaning.querySelectorAll('hr')];
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        expect(line).toHaveClass('h-1', 'bg-red-500');
      }
      expect(screen.queryByTestId('show-related')).toBeNull();
      // document order: word header, partial divider, partial header, related divider, related header
      const order = [
        ...document.querySelectorAll('[data-testid="result-section-header"], [data-testid$="-divider"]'),
      ].map((element) => (element as HTMLElement).dataset.section ?? (element as HTMLElement).dataset.testid);
      expect(order).toEqual(['word', 'partial-divider', 'partial', 'related-divider', 'related']);
    });

    it('has no divider above the contains group when it comes first', () => {
      renderGroups({ assets: [partial] });
      expect(screen.queryByTestId('partial-divider')).toBeNull();
    });

    it('marks the term inside longer words only in the contains group', () => {
      renderGroups();
      const marks = (id: string) =>
        [...rowOf(id).querySelectorAll('mark[data-mention]')].map((mark) => mark.textContent);
      expect(marks('w1')).toEqual(['carol']);
      expect(marks('c1')).toEqual(['Carolina', 'Carolina']);
      expect(marks('r1')).toEqual([]);
    });

    it('marks the passage of a related page that carries the meaning', () => {
      const text = related.exifInfo!.description!;
      const passageOf = vi.fn((asset: { id: string }) =>
        asset.id === 'r1' ? { start: 0, end: text.indexOf(' The end.') } : { start: 0, end: 5 },
      );
      renderGroups({ passageOf });
      const passage = rowOf('r1').querySelectorAll('mark[data-passage]');
      expect([...passage].map((mark) => mark.textContent).join('')).toBe('An untouched wood, nobody had walked there.');
      // pages that hold a search word show no passage
      expect(rowOf('w1').querySelector('mark[data-passage]')).toBeNull();
      expect(rowOf('c1').querySelector('mark[data-passage]')).toBeNull();
    });

    it('asks for the passage of each related page as it comes into view', () => {
      const observed: Element[] = [];
      let callback: IntersectionObserverCallback | undefined;
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(cb: IntersectionObserverCallback) {
            callback = cb;
          }
          observe(element: Element) {
            observed.push(element);
          }
          unobserve() {}
          disconnect() {}
        },
      );
      const onPassageWanted = vi.fn();
      renderGroups({ onPassageWanted });
      const relatedRows = observed.filter((element) => (element as HTMLElement).dataset.assetId === 'r1');
      expect(relatedRows).toHaveLength(1);
      expect(onPassageWanted).not.toHaveBeenCalled();
      callback?.(
        [{ target: relatedRows[0], isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
      expect(onPassageWanted).toHaveBeenCalledWith(expect.objectContaining({ id: 'r1' }));
      expect(onPassageWanted).toHaveBeenCalledTimes(1);
    });

    // a page found by a tag (none of the search words in its text) shows its closest part too
    describe('a page whose text holds none of the search words', () => {
      const tagged = page('t1', '2019-02-01T08:00:00.000Z', 'A walk in the old wood. Rain later.');
      const empty = page('e1', '2019-03-01T08:00:00.000Z', '');
      const all: typeof sections = { ...sections, t1: 'word', e1: 'word' };
      const renderTagged = (props: Record<string, unknown> = {}) =>
        renderGroups({
          assets: [related, partial, exact, tagged, empty],
          sectionOf: (asset: { id: string }) => all[asset.id],
          ...props,
        });

      it('marks its passage, and none on a page that holds a search word', () => {
        const text = tagged.exifInfo!.description!;
        const passageOf = vi.fn(() => ({ start: 0, end: text.indexOf(' Rain later.') }));
        renderTagged({ passageOf });
        expect([...rowOf('t1').querySelectorAll('mark[data-passage]')].map((mark) => mark.textContent).join('')).toBe(
          'A walk in the old wood.',
        );
        expect(rowOf('w1').querySelector('mark[data-passage]')).toBeNull();
        expect(rowOf('c1').querySelector('mark[data-passage]')).toBeNull();
      });

      it('asks for its passage, not for a page without text or with a search word', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        const onPassageWanted = vi.fn();
        renderTagged({ onPassageWanted });
        expect(onPassageWanted.mock.calls.map(([asset]) => asset.id)).toEqual(['t1', 'r1']);
      });
    });

    it('asks for every related passage at once without IntersectionObserver', () => {
      vi.stubGlobal('IntersectionObserver', undefined);
      const onPassageWanted = vi.fn();
      renderGroups({ onPassageWanted });
      expect(onPassageWanted.mock.calls.map(([asset]) => asset.id)).toEqual(['r1']);
    });

    // fork: journal graph - pages that involve a person, place, event, group or thing the query names
    describe('connected group', () => {
      const connected = page('g1', '2016-01-01T08:00:00.000Z', 'Lunch with Ann at the diner.');
      const withConnected: Record<string, string> = { ...sections, g1: 'connected' };
      const entity = (id: number, name: string) => ({
        id,
        name,
        type: 'person',
        kind: null,
        note: null,
        pageCount: id,
      });
      const renderConnected = (props: Record<string, unknown> = {}) =>
        renderGroups({
          assets: [related, partial, exact, connected],
          sectionOf: (asset: { id: string }) => withConnected[asset.id],
          ...props,
        });

      it('comes after the contains group and before the meaning search, under a blue line and its heading', () => {
        renderConnected();
        const order = [
          ...document.querySelectorAll('[data-testid="result-section-header"], [data-testid$="-divider"]'),
        ].map((element) => (element as HTMLElement).dataset.section ?? (element as HTMLElement).dataset.testid);
        expect(order).toEqual([
          'word',
          'partial-divider',
          'partial',
          'connected-divider',
          'connected',
          'related-divider',
          'related',
        ]);
        expect(screen.getByTestId('connected-divider')).toHaveClass('h-1', 'bg-blue-500');
        expect(
          screen.getAllByTestId('result-section-header').find((header) => header.dataset.section === 'connected'),
        ).toHaveTextContent('search_section_connected');
      });

      it('shows the entities the query names under its heading, 8 at most, then "+N more"', async () => {
        const entities = Array.from({ length: 10 }, (_, index) => entity(index + 1, `Person ${index + 1}`));
        renderConnected({ connectedEntities: entities });
        const row = screen.getByTestId('query-entities');
        const header = screen
          .getAllByTestId('result-section-header')
          .find((element) => element.dataset.section === 'connected')!;
        // directly under the heading, before the first date group of the connected pages
        expect(header.nextElementSibling).toBe(row);
        const chips = within(row).getAllByTestId('entity-chip');
        expect(chips).toHaveLength(8);
        expect(chips[0]).toHaveAttribute('href', '/journal-graph/1');
        expect(chips[0]).toHaveTextContent('Person 1');
        expect(within(chips[0]).getByTestId('entity-type')).toHaveTextContent('journal_graph_type_person');
        expect(within(chips[0]).getByTestId('entity-page-count')).toHaveTextContent('date_group_page_count');
        const more = within(row).getByTestId('query-entities-more');
        expect(more).toHaveTextContent('journal_graph_more');
        await fireEvent.click(more);
        expect(within(row).getAllByTestId('entity-chip')).toHaveLength(10);
      });

      it('keeps the heading and the chips when every connected page was listed above', () => {
        renderGroups({ connectedEntities: [entity(3, 'Ann Example')] });
        expect(screen.getAllByTestId('result-section-header').map((header) => header.dataset.section)).toContain(
          'connected',
        );
        expect(screen.getByTestId('entity-chip')).toHaveTextContent('Ann Example');
      });

      it('marks the search words on its pages and asks for no passage', () => {
        vi.stubGlobal('IntersectionObserver', undefined);
        const onPassageWanted = vi.fn();
        renderConnected({ onPassageWanted, passageOf: () => ({ start: 0, end: 5 }) });
        expect(onPassageWanted.mock.calls.map(([asset]) => asset.id)).toEqual(['r1']);
        expect(rowOf('g1').querySelector('mark[data-passage]')).toBeNull();
      });

      it('offers to try again when the graph request failed', async () => {
        const onRetryConnected = vi.fn();
        renderGroups({ onRetryConnected });
        expect(screen.getByTestId('connected-failed')).toHaveTextContent('journal_graph_connected_failed');
        await fireEvent.click(screen.getByTestId('connected-retry'));
        expect(onRetryConnected).toHaveBeenCalledOnce();
      });

      it('shows nothing of it without connected pages or entities', () => {
        renderGroups();
        expect(screen.queryByTestId('query-entities')).toBeNull();
        expect(screen.queryByTestId('connected-divider')).toBeNull();
        expect(screen.queryByTestId('connected-failed')).toBeNull();
      });
    });
  });
});
