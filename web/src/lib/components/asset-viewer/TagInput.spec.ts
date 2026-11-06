// fork: tests for the info-panel tag input (comma entry, autocomplete, add-only)
import { bulkTagAssets, getAllTags, untagAssets, updateAsset, upsertTags, type TagResponseDto } from '@immich/sdk';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import TagInput from '$lib/components/asset-viewer/TagInput.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return {
    ...sdk,
    getAllTags: vi.fn(),
    upsertTags: vi.fn(),
    bulkTagAssets: vi.fn(),
    untagAssets: vi.fn(),
    updateAsset: vi.fn(),
  };
});

const makeTag = (id: string, value: string): TagResponseDto => ({
  id,
  value,
  name: value.split('/').at(-1) ?? value,
  createdAt: '2024-01-01T00:00:00.000Z',
  updatedAt: '2024-01-01T00:00:00.000Z',
});

const allTags = [
  makeTag('t-travel', 'travel'),
  makeTag('t-beach', 'Beach'),
  makeTag('t-beaches', 'beaches'),
  makeTag('t-summer-beach', 'summer/beach-day'),
  makeTag('t-family', 'family'),
];

const setup = async (assetTags: TagResponseDto[] = []) => {
  const user = userEvent.setup();
  const result = render(TagInput, { props: { assetId: 'asset-1', assetTags } });
  await waitFor(() => expect(getAllTags).toHaveBeenCalledTimes(1));
  const input = screen.getByRole('combobox') as HTMLInputElement;
  return { user, input, ...result };
};

const options = () => screen.queryAllByRole('option').map((option) => option.textContent?.trim());

describe('TagInput', () => {
  beforeAll(() => {
    Element.prototype.animate = getAnimateMock();
  });

  beforeEach(() => {
    vi.mocked(getAllTags).mockResolvedValue(allTags);
    vi.mocked(upsertTags).mockImplementation(({ tagUpsertDto }) =>
      Promise.resolve(tagUpsertDto.tags.map((value) => makeTag(`new-${value}`, value))),
    );
    vi.mocked(bulkTagAssets).mockResolvedValue({ count: 1 });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('adds every comma-separated term on Enter, reusing existing tags case-insensitively', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.paste('Travel ,  new one,, sunset ');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(bulkTagAssets).toHaveBeenCalledTimes(1));
    expect(upsertTags).toHaveBeenCalledWith({ tagUpsertDto: { tags: ['new one', 'sunset'] } });
    expect(bulkTagAssets).toHaveBeenCalledWith({
      tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-travel', 'new-new one', 'new-sunset'] },
    });
    await waitFor(() => expect(input).toHaveValue(''));
    // tags list refreshed after creating new tags
    await waitFor(() => expect(getAllTags).toHaveBeenCalledTimes(2));
  });

  it('typing a comma commits the term typed so far', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('family,');

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-family'] },
      }),
    );
    expect(upsertTags).not.toHaveBeenCalled();
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('ignores duplicates of chips already on the asset', async () => {
    const { user, input } = await setup([makeTag('t-family', 'family')]);
    await user.click(input);
    await user.keyboard('FAMILY{Enter}');

    await waitFor(() => expect(input).toHaveValue(''));
    expect(upsertTags).not.toHaveBeenCalled();
    expect(bulkTagAssets).not.toHaveBeenCalled();
  });

  it('suggests matching tags (prefix first, then substring) and offers to create when no exact match', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('bea');

    expect(options()).toEqual(['Beach', 'beaches', 'summer/beach-day', 'create_tag_named']);
  });

  it('suggests only the term after the last comma and excludes tags on the asset', async () => {
    const { user, input } = await setup([makeTag('t-beach', 'Beach')]);
    await user.click(input);
    await user.paste('travel, bea');

    expect(options()).toEqual(['beaches', 'summer/beach-day', 'create_tag_named']);
  });

  it('has no create option when the term exactly matches an existing tag', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('beach');

    expect(options()).toEqual(['Beach', 'beaches', 'summer/beach-day']);
  });

  it('Down + Enter accepts the highlighted suggestion', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('bea{ArrowDown}{ArrowDown}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{Enter}');

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-beaches'] },
      }),
    );
  });

  it('Tab accepts the highlighted suggestion', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('day{ArrowDown}{Tab}');

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-summer-beach'] },
      }),
    );
  });

  it('Up wraps to the last option (create)', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('bea{ArrowUp}{Enter}');

    await waitFor(() => expect(upsertTags).toHaveBeenCalledWith({ tagUpsertDto: { tags: ['bea'] } }));
  });

  it('clicking a suggestion accepts it', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('trav');
    await user.click(screen.getByRole('option', { name: 'travel' }));

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-travel'] },
      }),
    );
  });

  it('Escape closes the dropdown without adding anything', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('bea');
    expect(options().length).toBeGreaterThan(0);
    await user.keyboard('{Escape}');

    expect(options()).toEqual([]);
    expect(input).toHaveValue('bea');
    expect(bulkTagAssets).not.toHaveBeenCalled();
  });

  it('Backspace on an empty input never removes tags', async () => {
    const { user, input } = await setup([makeTag('t-family', 'family')]);
    await user.click(input);
    await user.keyboard('{Backspace}{Backspace}{Delete}');

    expect(untagAssets).not.toHaveBeenCalled();
    expect(bulkTagAssets).not.toHaveBeenCalled();
  });

  it('stops key events from reaching viewer shortcuts', async () => {
    const { input } = await setup();
    const onDocumentKey = vi.fn();
    document.addEventListener('keydown', onDocumentKey);
    try {
      for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Escape', 'Delete', 'f', 'i', ' ']) {
        await fireEvent.keyDown(input, { key });
      }
      expect(onDocumentKey).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onDocumentKey);
    }
  });

  it('only adds: never untags or writes asset fields (EXIF/description/date/location)', async () => {
    const { user, input } = await setup([makeTag('t-family', 'family')]);
    await user.click(input);
    await user.paste('travel, brand new');
    await user.keyboard('{Enter}');

    await waitFor(() => expect(bulkTagAssets).toHaveBeenCalledTimes(1));
    expect(vi.mocked(bulkTagAssets).mock.calls[0][0].tagBulkAssetsDto.tagIds).toEqual(['t-travel', 'new-brand new']);
    expect(untagAssets).not.toHaveBeenCalled();
    expect(updateAsset).not.toHaveBeenCalled();
  });

  it('clears an unsaved draft when the asset changes', async () => {
    const { user, input, rerender } = await setup();
    await user.click(input);
    await user.keyboard('draft');
    await rerender({ assetId: 'asset-2', assetTags: [] });

    expect(input).toHaveValue('');
    expect(getAllTags).toHaveBeenCalledTimes(1);
  });
});
