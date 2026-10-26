import { AssetUploadClassification, type AssetUploadClassifyResponseDto } from '@immich/sdk';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { init, register, waitLocale } from 'svelte-i18n';
import { getAnimateMock } from '$lib/__mocks__/animate.mock';
import { getVisualViewportMock } from '$lib/__mocks__/visual-viewport.mock';
import { FilteredUploadReviewChoice, type FilteredUploadReviewItem } from '$lib/utils/filtered-upload';
import FilteredUploadReviewModal from './FilteredUploadReviewModal.svelte';

const classify = (overrides: Partial<AssetUploadClassifyResponseDto> = {}): AssetUploadClassifyResponseDto => ({
  classification: AssetUploadClassification.Edited,
  assetId: 'match',
  canReplace: true,
  candidate: { width: 4000, height: 3000, fileSize: 2_000_000 },
  match: { width: 2000, height: 1500, fileSize: 1_000_000 },
  checksum: 'checksum',
  isOriginalLike: false,
  livePhotoMotionMissing: false,
  reason: 'test',
  ...overrides,
});

const item = (id: string, overrides: Partial<AssetUploadClassifyResponseDto> = {}): FilteredUploadReviewItem => ({
  id,
  file: new File(['x'], `${id}.jpg`, { type: 'image/jpeg' }),
  result: classify(overrides),
});

describe('FilteredUploadReviewModal', () => {
  const createObjectURL = vi.fn((file: File) => `blob:${file.name}`);
  const revokeObjectURL = vi.fn();

  beforeAll(async () => {
    await init({ fallbackLocale: 'en-US' });
    register('en-US', () => import('$i18n/en.json'));
    await waitLocale('en-US');
  });

  beforeEach(() => {
    vi.stubGlobal('visualViewport', getVisualViewportMock());
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    Element.prototype.animate = getAnimateMock();
    createObjectURL.mockClear();
    revokeObjectURL.mockClear();
  });

  afterAll(async () => {
    await waitFor(() => {
      expect(document.body.style.pointerEvents).not.toBe('none');
    });
  });

  const getItem = (name: string) =>
    screen.getAllByTestId('filtered-upload-review-item').find((element) => element.textContent?.includes(name))!;

  it('shows library thumbnail, local preview and sizes for each item', async () => {
    render(FilteredUploadReviewModal, { items: [item('edit'), item('other')], onClose: vi.fn() });

    expect(await screen.findByText('Review uploads')).toBeInTheDocument();
    expect(screen.getAllByTestId('filtered-upload-review-item')).toHaveLength(2);

    const edit = within(getItem('edit.jpg'));
    expect(edit.getByAltText('In library').getAttribute('src')).toContain('/assets/match/thumbnail');
    expect(edit.getByAltText('Uploaded file')).toHaveAttribute('src', 'blob:edit.jpg');
    expect(edit.getByText(/2000 × 1500/)).toBeInTheDocument();
    expect(edit.getByText(/4000 × 3000/)).toBeInTheDocument();
  });

  it('offers replace only when the match can be replaced', async () => {
    render(FilteredUploadReviewModal, {
      items: [item('mine'), item('locked', { canReplace: false })],
      onClose: vi.fn(),
    });
    await screen.findByText('Review uploads');

    const mine = within(getItem('mine.jpg'));
    expect(mine.getByRole('radio', { name: 'Keep both' })).toBeInTheDocument();
    expect(mine.getByRole('radio', { name: 'Replace' })).toBeInTheDocument();
    expect(mine.getByRole('radio', { name: 'Cancel' })).toBeInTheDocument();

    const locked = within(getItem('locked.jpg'));
    expect(locked.getByRole('radio', { name: 'Keep both' })).toBeInTheDocument();
    expect(locked.queryByRole('radio', { name: 'Replace' })).not.toBeInTheDocument();
    expect(locked.getByRole('radio', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('shows a placeholder instead of the library thumbnail when the match requires unlock', async () => {
    render(FilteredUploadReviewModal, { items: [item('secret', { requiresUnlock: true })], onClose: vi.fn() });
    await screen.findByText('Review uploads');

    const secret = within(getItem('secret.jpg'));
    expect(secret.getByTestId('filtered-upload-locked-placeholder')).toBeInTheDocument();
    expect(secret.queryByAltText('In library')).not.toBeInTheDocument();
    expect(document.body.querySelector('img[src*="/assets/match/thumbnail"]')).toBeNull();
  });

  it('enables apply once every item has a choice and returns the decisions', async () => {
    const onClose = vi.fn();
    const items = [item('a'), item('b'), item('c')];
    render(FilteredUploadReviewModal, { items, onClose });
    await screen.findByText('Review uploads');

    const apply = screen.getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();

    await fireEvent.click(within(getItem('a.jpg')).getByRole('radio', { name: 'Keep both' }));
    await fireEvent.click(within(getItem('b.jpg')).getByRole('radio', { name: 'Replace' }));
    expect(apply).toBeDisabled();
    await fireEvent.click(within(getItem('c.jpg')).getByRole('radio', { name: 'Cancel' }));
    expect(within(getItem('c.jpg')).getByRole('radio', { name: 'Cancel' })).toHaveAttribute('aria-checked', 'true');
    expect(apply).toBeEnabled();

    await fireEvent.click(apply);

    expect(onClose).toHaveBeenCalledWith([
      { item: items[0], choice: FilteredUploadReviewChoice.KeepBoth },
      { item: items[1], choice: FilteredUploadReviewChoice.Replace },
      { item: items[2], choice: FilteredUploadReviewChoice.Cancel },
    ]);
  });
});
