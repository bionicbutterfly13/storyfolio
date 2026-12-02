// fork: all text
import { BadRequestException, Injectable } from '@nestjs/common';
import { StorageCore } from 'src/cores/storage.core.js';
import { AllTextSearchDto } from 'src/dtos/all-text-search.dto.js';
import { mapAsset } from 'src/dtos/asset-response.dto.js';
import { AuthDto } from 'src/dtos/auth.dto.js';
import { SearchResponseDto } from 'src/dtos/search.dto.js';
import { AssetOrder, AssetVisibility, Permission } from 'src/enum.js';
import { BaseService } from 'src/services/base.service.js';
import { requireElevatedPermission } from 'src/utils/access.js';
import { ALL_TEXT_MAX_TERMS, countAllTextTerms, parseAllTextQuery } from 'src/utils/all-text-search.js';
import { getMyPartnerIds } from 'src/utils/asset.util.js';
import { ENTRY_DATE_MIN_CONFIDENCE, parseDateQuery } from 'src/utils/entry-dates.js'; // fork: entry dates
import { journalFilterFor } from 'src/utils/journal-filter.js'; // fork: journal filter

// Unset only in tests; the server sets it at bootstrap. fork: journal graph - exported for its search.
export const getMediaLocation = () => {
  try {
    return StorageCore.getMediaLocation();
  } catch {
    return '';
  }
};

@Injectable()
export class AllTextSearchService extends BaseService {
  async search(auth: AuthDto, dto: AllTextSearchDto): Promise<SearchResponseDto> {
    const query = parseAllTextQuery(dto.query);
    if (countAllTextTerms(query) > ALL_TEXT_MAX_TERMS) {
      throw new BadRequestException(`Too many search terms (at most ${ALL_TEXT_MAX_TERMS})`);
    }

    if (dto.visibility === AssetVisibility.Locked) {
      requireElevatedPermission(auth);
    }

    // Same scoping as metadata search: own + partner assets, or albums the caller can read.
    let userIds: string[] | undefined;
    if (dto.albumIds && dto.albumIds.length > 0) {
      await this.requireAccess({ auth, ids: dto.albumIds, permission: Permission.AlbumRead });
    } else if (auth.sharedLink) {
      throw new BadRequestException('Shared link access is only allowed in combination with an albumIds filter');
    } else {
      userIds = await this.getUserIdsToSearch(auth, dto.visibility);
    }

    const page = dto.page ?? 1;
    const size = dto.size;
    // fork: album search - an album-scoped search with no visibility shows what the album grid shows
    const albumDefaultVisibility = !!dto.albumIds?.length && dto.visibility === undefined;
    const { hasNextPage, items } =
      query.length === 0
        ? { hasNextPage: false, items: [] }
        : await this.searchRepository.searchAllText(
            { page, size },
            {
              ...dto,
              journal: journalFilterFor(auth, dto.journal, dto), // fork: journal filter
              entryDate: parseDateQuery(dto.query) ?? undefined, // fork: entry dates
              entryDateMinConfidence: ENTRY_DATE_MIN_CONFIDENCE, // fork: entry dates
              pageTextOnly: dto.pageTextOnly, // fork: album search
              wordForms: dto.wordForms, // fork: search expand
              partialWords: dto.partialWords, // fork: search groups
              albumDefaultVisibility, // fork: album search
              query,
              userIds,
              viewingUserId: auth.user.id,
              mediaLocation: getMediaLocation(),
              visibility:
                dto.visibility ??
                (albumDefaultVisibility || auth.session?.hasElevatedPermission ? undefined : 'not-locked'),
              // Oldest first by default, so the viewer's next arrow moves forward in time.
              orderDirection: dto.order ?? AssetOrder.Asc,
            },
          );

    return {
      albums: { total: 0, count: 0, items: [], facets: [] },
      assets: {
        total: items.length,
        count: items.length,
        items: items.map((asset) => mapAsset(asset, { auth })),
        facets: [],
        nextPage: hasNextPage ? (page + 1).toString() : null,
        nextCursor: null,
      },
    };
  }

  private async getUserIdsToSearch(auth: AuthDto, visibility?: AssetVisibility): Promise<string[]> {
    // Locked assets are personal; never include partner IDs.
    if (visibility === AssetVisibility.Locked) {
      return [auth.user.id];
    }
    const partnerIds = await getMyPartnerIds({
      userId: auth.user.id,
      repository: this.partnerRepository,
      timelineEnabled: true,
    });
    return [auth.user.id, ...partnerIds];
  }
}
