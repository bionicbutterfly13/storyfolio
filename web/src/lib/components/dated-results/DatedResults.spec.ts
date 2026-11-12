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
});
