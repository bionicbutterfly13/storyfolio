// fork: journal filter - the services only forward `journal` where it may apply: never for shared links (album and
// asset shares), the trash or the locked folder; All / absent forwards nothing.
import { JournalFilter } from 'src/dtos/journal-filter.dto.js';
import { AssetVisibility } from 'src/enum.js';
import { AllTextSearchService } from 'src/services/all-text-search.service.js';
import { SearchService } from 'src/services/search.service.js';
import { SequenceNeighbourService } from 'src/services/sequence-neighbour.service.js';
import { TimelineService } from 'src/services/timeline.service.js';
import { authStub } from 'test/fixtures/auth.stub.js';
import { newTestService } from 'test/utils.js';

const albumId = 'album-id';

const setupTimeline = () => {
  const { sut, mocks } = newTestService(TimelineService);
  mocks.asset.getTimeBuckets.mockResolvedValue([]);
  mocks.asset.getTimeBucket.mockResolvedValue({ assets: '{}' });
  mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set([albumId]));
  mocks.access.album.checkOwnerAccess.mockResolvedValue(new Set([albumId]));
  return { sut, mocks };
};
const journalOf = (call: unknown[] | undefined) => (call?.[0] as { journal?: string }).journal;

const setupSearch = () => {
  const { sut, mocks } = newTestService(SearchService);
  mocks.partner.getAll.mockResolvedValue([]);
  mocks.search.searchMetadata.mockResolvedValue({ hasNextPage: false, items: [] });
  mocks.search.searchMetadataV3.mockResolvedValue({ hasNextPage: false, items: [] });
  mocks.search.searchSmart.mockResolvedValue({ hasNextPage: false, items: [] });
  mocks.search.searchSmartV3.mockResolvedValue({ hasNextPage: false, items: [] });
  mocks.machineLearning.encodeText.mockResolvedValue('[1, 2, 3]');
  mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set([albumId]));
  return { sut, mocks };
};

describe('journal filter (services)', () => {
  describe(TimelineService.name, () => {
    it('forwards Journals only / Photos only for the signed-in user', async () => {
      const { sut, mocks } = setupTimeline();
      await sut.getTimeBuckets(authStub.admin, { journal: JournalFilter.Only });
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[0])).toBe(JournalFilter.Only);
      await sut.getTimeBucket(authStub.admin, { timeBucket: '2024-01-01', journal: JournalFilter.Exclude });
      expect(mocks.asset.getTimeBucket.mock.calls[0][1].journal).toBe(JournalFilter.Exclude);
    });

    it('CRITICAL: All and an absent parameter forward nothing', async () => {
      const { sut, mocks } = setupTimeline();
      await sut.getTimeBuckets(authStub.admin, {});
      await sut.getTimeBuckets(authStub.admin, { journal: JournalFilter.All });
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[0])).toBeUndefined();
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[1])).toBeUndefined();
    });

    it('ignores the filter for a shared link', async () => {
      const { sut, mocks } = setupTimeline();
      await sut.getTimeBuckets(authStub.adminSharedLink, { albumId, journal: JournalFilter.Only });
      await sut.getTimeBucket(authStub.adminSharedLink, {
        albumId,
        timeBucket: '2024-01-01',
        journal: JournalFilter.Only,
      });
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[0])).toBeUndefined();
      expect(mocks.asset.getTimeBucket.mock.calls[0][1].journal).toBeUndefined();
    });

    it('CRITICAL: never filters the trash or the locked folder', async () => {
      const { sut, mocks } = setupTimeline();
      await sut.getTimeBuckets(authStub.admin, { isTrashed: true, journal: JournalFilter.Only });
      await sut.getTimeBuckets(authStub.adminWithElevatedPermission, {
        visibility: AssetVisibility.Locked,
        journal: JournalFilter.Exclude,
      });
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[0])).toBeUndefined();
      expect(journalOf(mocks.asset.getTimeBuckets.mock.calls[1])).toBeUndefined();
    });
  });

  describe(SearchService.name, () => {
    it('metadata search forwards the filter, but not for a shared link', async () => {
      const { sut, mocks } = setupSearch();
      await sut.searchMetadata(authStub.admin, { size: 100, journal: JournalFilter.Only });
      expect(mocks.search.searchMetadata.mock.calls[0][1].journal).toBe(JournalFilter.Only);

      await sut.searchMetadata(authStub.adminSharedLink, {
        size: 100,
        albumIds: [albumId],
        journal: JournalFilter.Only,
      });
      expect(mocks.search.searchMetadata.mock.calls[1][1].journal).toBeUndefined();
    });

    it('smart search forwards the filter, but not for a shared link', async () => {
      const { sut, mocks } = setupSearch();
      await sut.searchSmart(authStub.admin, { size: 100, query: 'x', journal: JournalFilter.Exclude });
      expect(mocks.search.searchSmart.mock.calls[0][1].journal).toBe(JournalFilter.Exclude);

      await sut.searchSmart(authStub.adminSharedLink, { size: 100, query: 'x', journal: JournalFilter.Exclude });
      expect(mocks.search.searchSmart.mock.calls[1][1].journal).toBeUndefined();
    });

    it('the structured (V3) search shape applies the filter too', async () => {
      const { sut, mocks } = setupSearch();
      await sut.searchMetadata(authStub.admin, { size: 100, filter: {}, journal: JournalFilter.Only });
      expect(mocks.search.searchMetadataV3.mock.calls[0][1].journal).toBe(JournalFilter.Only);

      await sut.searchSmart(authStub.admin, { size: 100, filter: {}, query: 'x', journal: JournalFilter.Exclude });
      expect(mocks.search.searchSmartV3.mock.calls[0][1].journal).toBe(JournalFilter.Exclude);

      await sut.searchMetadata(authStub.adminSharedLink, {
        size: 100,
        filter: { albumIds: { any: [albumId] } },
        journal: JournalFilter.Only,
      });
      expect(mocks.search.searchMetadataV3.mock.calls[1][1].journal).toBeUndefined();
    });
  });

  describe(AllTextSearchService.name, () => {
    it('forwards the filter, but not for a shared link', async () => {
      const { sut, mocks } = newTestService(AllTextSearchService);
      mocks.partner.getAll.mockResolvedValue([]);
      mocks.search.searchAllText.mockResolvedValue({ hasNextPage: false, items: [] });
      mocks.access.album.checkSharedLinkAccess.mockResolvedValue(new Set([albumId]));

      await sut.search(authStub.admin, { query: 'word', journal: JournalFilter.Only } as never);
      expect(mocks.search.searchAllText.mock.calls[0][1].journal).toBe(JournalFilter.Only);

      await sut.search(authStub.adminSharedLink, { query: 'word', albumIds: [albumId], journal: 'only' } as never);
      expect(mocks.search.searchAllText.mock.calls[1][1].journal).toBeUndefined();
    });
  });

  describe(SequenceNeighbourService.name, () => {
    it('ignores the filter for a shared link', async () => {
      const { sut, mocks } = newTestService(SequenceNeighbourService);
      mocks.partner.getAll.mockResolvedValue([]);
      mocks.asset.getSequenceNeighbour.mockResolvedValue(undefined);
      mocks.access.asset.checkSharedLinkAccess.mockResolvedValue(new Set(['asset-id']));
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set(['asset-id']));

      await sut.getNeighbours(authStub.admin, 'asset-id', JournalFilter.Only);
      expect(mocks.asset.getSequenceNeighbour.mock.calls[0][0].journal).toBe(JournalFilter.Only);
      await sut.getNeighbours(authStub.adminSharedLink as never, 'asset-id', JournalFilter.Only);
      expect(mocks.asset.getSequenceNeighbour.mock.calls[2][0].journal).toBeUndefined();
    });
  });
});
