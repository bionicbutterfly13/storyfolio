// fork: tests for the info-panel tag input (comma entry, autocomplete, add-only)
import {
  bulkTagAssets,
  deleteTag,
  getAllTags,
  untagAssets,
  updateAsset,
  updateAssetMetadata,
  updateAssets,
  upsertTags,
  type TagResponseDto,
} from '@immich/sdk';
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import TagInput from '$lib/components/asset-viewer/TagInput.svelte';
import { eventManager } from '$lib/managers/event-manager.svelte';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  return {
    ...sdk,
    getAllTags: vi.fn(),
    upsertTags: vi.fn(),
    bulkTagAssets: vi.fn(),
    untagAssets: vi.fn(),
    updateAsset: vi.fn(),
    updateAssets: vi.fn(),
    updateAssetMetadata: vi.fn(),
    deleteTag: vi.fn(),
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

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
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
    // tags list refreshed before planning a creation and again after creating
    expect(getAllTags).toHaveBeenCalledTimes(3);
    expect(input).toHaveFocus();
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
    expect(deleteTag).not.toHaveBeenCalled();
    expect(updateAsset).not.toHaveBeenCalled();
    expect(updateAssets).not.toHaveBeenCalled();
    expect(updateAssetMetadata).not.toHaveBeenCalled();
  });

  it('clears an unsaved draft when the asset changes', async () => {
    const { user, input, rerender } = await setup();
    await user.click(input);
    await user.keyboard('draft');
    await rerender({ assetId: 'asset-2', assetTags: [] });

    expect(input).toHaveValue('');
    expect(getAllTags).toHaveBeenCalledTimes(1);
  });

  // --- review fixes ---

  it('[1] tags land on the asset typed on even if the viewer moves on while saving', async () => {
    const pending = deferred<TagResponseDto[]>();
    vi.mocked(upsertTags).mockReturnValue(pending.promise as never);
    const { user, input, rerender } = await setup();
    await user.click(input);
    await user.keyboard('brand new{Enter}');
    await waitFor(() => expect(upsertTags).toHaveBeenCalledTimes(1));

    await rerender({ assetId: 'asset-2', assetTags: [] });
    await user.keyboard('other');
    pending.resolve([makeTag('new-brand new', 'brand new')]);

    await waitFor(() => expect(bulkTagAssets).toHaveBeenCalledTimes(1));
    expect(bulkTagAssets).toHaveBeenCalledWith({
      tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['new-brand new'] },
    });
    // the draft typed on the new asset is left alone
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(input).toHaveValue('other');
  });

  it('[3] reuses an existing tag case-insensitively even when the tag list arrives after Enter', async () => {
    const pending = deferred<TagResponseDto[]>();
    vi.mocked(getAllTags).mockReturnValue(pending.promise as never);
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('Travel{Enter}');
    pending.resolve(allTags);

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-travel'] },
      }),
    );
    expect(upsertTags).not.toHaveBeenCalled();
  });

  it('[3] refreshes the tag list when assets are tagged elsewhere', async () => {
    await setup();
    eventManager.emit('AssetsTag', ['someone-else']);
    await waitFor(() => expect(getAllTags).toHaveBeenCalledTimes(2));
  });

  it('[4] does not steal focus back after a save when the user moved elsewhere', async () => {
    const pending = deferred<{ count: number }>();
    vi.mocked(bulkTagAssets).mockReturnValue(pending.promise as never);
    const other = document.createElement('button');
    document.body.append(other);
    try {
      const { user, input } = await setup();
      await user.click(input);
      await user.keyboard('family{Enter}');
      await waitFor(() => expect(bulkTagAssets).toHaveBeenCalledTimes(1));
      other.focus();
      pending.resolve({ count: 1 });

      await waitFor(() => expect(input).toHaveValue(''));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(other).toHaveFocus();
    } finally {
      other.remove();
    }
  });

  it('[6] Enter with a highlighted index that went out of range commits the typed text', async () => {
    const { user, input, rerender } = await setup();
    await user.click(input);
    await user.keyboard('bea{ArrowUp}');
    expect(screen.getAllByRole('option')[3]).toHaveAttribute('aria-selected', 'true');

    // two suggestions become chips: the list shrinks under the highlight
    await rerender({ assetId: 'asset-1', assetTags: [allTags[1], allTags[2]] });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    await user.keyboard('{Enter}');

    await waitFor(() => expect(upsertTags).toHaveBeenCalledWith({ tagUpsertDto: { tags: ['bea'] } }));
  });

  it('[7] comma accepts the highlighted suggestion like Enter', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('bea{ArrowDown},');

    await waitFor(() =>
      expect(bulkTagAssets).toHaveBeenCalledWith({
        tagBulkAssetsDto: { assetIds: ['asset-1'], tagIds: ['t-beach'] },
      }),
    );
    expect(upsertTags).not.toHaveBeenCalled();
  });

  it('[7] ignores Enter and comma while an IME composition is in progress', async () => {
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('family');
    await fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    await fireEvent.keyDown(input, { key: ',', isComposing: true });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(bulkTagAssets).not.toHaveBeenCalled();
    expect(input).toHaveValue('family');
  });

  it('[8] keeps keystrokes typed while saving and removes only the committed text', async () => {
    const pending = deferred<{ count: number }>();
    vi.mocked(bulkTagAssets).mockReturnValue(pending.promise as never);
    const { user, input } = await setup();
    await user.click(input);
    await user.keyboard('family{Enter}');
    await waitFor(() => expect(bulkTagAssets).toHaveBeenCalledTimes(1));
    await user.keyboard('be');
    expect(input).not.toHaveAttribute('readonly');
    pending.resolve({ count: 1 });

    await waitFor(() => expect(input).toHaveValue('be'));
    expect(bulkTagAssets).toHaveBeenCalledTimes(1);
  });

  it('[10] Escape with the dropdown closed leaves the input (without reaching viewer shortcuts)', async () => {
    const { user, input } = await setup();
    const onDocumentKey = vi.fn();
    document.addEventListener('keydown', onDocumentKey);
    try {
      await user.click(input);
      await user.keyboard('bea{Escape}');
      expect(input).toHaveFocus(); // first Esc only closes the dropdown
      await user.keyboard('{Escape}');
      expect(input).not.toHaveFocus();
      expect(onDocumentKey).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', onDocumentKey);
    }
  });

  it('[11] listbox ids are unique per instance without relying on Math.random', () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      render(TagInput, { props: { assetId: 'asset-1', assetTags: [] } });
      render(TagInput, { props: { assetId: 'asset-2', assetTags: [] } });
      const ids = screen.getAllByRole('combobox').map((combobox) => combobox.getAttribute('aria-controls'));
      expect(new Set(ids).size).toBe(2);
      for (const id of ids) {
        expect(document.querySelector(`#${CSS.escape(id!)}`)).toHaveAttribute('role', 'listbox');
      }
    } finally {
      random.mockRestore();
    }
  });
});
