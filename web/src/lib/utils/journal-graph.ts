// fork: journal graph - the people, places, events, groups and things the journal pages name, and how they relate
// (server: journal-graph endpoints, feature flag `journalGraph`). Requests and plain-word helpers shared by the
// search's connected group, the "On this page" section of the viewer and the entity view.
import { JournalFilter, type JournalGraphSearchEntityDto, searchJournalGraph } from '@immich/sdk';
import type { SearchPage } from '$lib/utils/expanding-search';

/** Entity types in display order (the server lists a page's entities in this order too). */
export const ENTITY_TYPES = ['person', 'place', 'event', 'group', 'thing'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const isEntityType = (type: string): type is EntityType => (ENTITY_TYPES as readonly string[]).includes(type);

/** How many entity chips the search shows before "+N more". */
export const QUERY_ENTITIES_SHOWN = 8;

/** The first `limit` items unless all are wanted, and how many are left out. */
export const capList = <T>(items: readonly T[], limit: number, showAll = false) => {
  const shown = showAll ? [...items] : items.slice(0, limit);
  return { shown, hidden: items.length - shown.length };
};

export type ConnectedOptions = {
  /** only the pages of this album (the album search) */
  albumId?: string;
  /** the entities the query names, with the first page */
  onEntities?: (entities: JournalGraphSearchEntityDto[]) => void;
};

/**
 * The graph is built from journal pages: "Photos only" (the journal filter) leaves no room for its group. The graph
 * request has no journal filter of its own, so the other settings show its pages as they are.
 */
export const graphFitsJournalFilter = (journal: JournalFilter | undefined) =>
  journal !== JournalFilter.Exclude && journal !== JournalFilter.ExcludeNoMessages;

/**
 * One page of the connected group: the pages that involve an entity the query names, by date. The pages the
 * whole-word search finds for the same query are left out by the server (they are listed in the first group).
 */
export const connectedFetcher =
  (query: string, { albumId, onEntities }: ConnectedOptions = {}) =>
  async (page: number): Promise<SearchPage> => {
    const { entities, assets } = await searchJournalGraph({
      journalGraphSearchDto: {
        query,
        page,
        withExif: true,
        excludeWholeWordMatches: true,
        ...(albumId && { albumId }),
      },
    });
    if (page === 1) {
      onEntities?.(entities);
    }
    return { items: assets.items, nextPage: assets.nextPage };
  };
