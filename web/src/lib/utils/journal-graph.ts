// fork: journal graph - the people, places, events, groups and things the journal pages name, and how they relate
// (server: journal-graph endpoints, feature flag `journalGraph`). Requests and plain-word helpers shared by the
// search's connected group, the "On this page" section of the viewer and the entity view.
import {
  JournalFilter,
  type JournalGraphPageEntityDto,
  type JournalGraphPageRelationDto,
  type JournalGraphSearchEntityDto,
  searchJournalGraph,
} from '@immich/sdk';
import { DateTime } from 'luxon';
import type { SearchPage } from '$lib/utils/expanding-search';

/** Entity types in display order (the server lists a page's entities in this order too). */
export const ENTITY_TYPES = ['person', 'place', 'event', 'group', 'thing'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const isEntityType = (type: string): type is EntityType => (ENTITY_TYPES as readonly string[]).includes(type);

/** How many entity chips the search shows before "+N more". */
export const QUERY_ENTITIES_SHOWN = 8;
/** How many relations "On this page" lists before "Show all". */
export const RELATIONS_SHOWN = 12;

/** The first `limit` items unless all are wanted, and how many are left out. */
export const capList = <T>(items: readonly T[], limit: number, showAll = false) => {
  const shown = showAll ? [...items] : items.slice(0, limit);
  return { shown, hidden: items.length - shown.length };
};

export type EntityGroup = { type: EntityType; entities: JournalGraphPageEntityDto[] };

/** A page's entities under People, Places, Events, Groups, Things; only the groups that hold one. */
export const groupEntitiesByType = (entities: JournalGraphPageEntityDto[]): EntityGroup[] =>
  ENTITY_TYPES.map((type) => ({ type, entities: entities.filter((entity) => entity.type === type) })).filter(
    ({ entities }) => entities.length > 0,
  );

/** A relation type in plain words: "works-for" is "works for". */
export const relationLabel = (type: string) => type.replaceAll(/[-_]+/g, ' ').trim();

/** A partial ISO date (YYYY, YYYY-MM or YYYY-MM-DD) written out: "1991", "July 1991", "July 9, 1991". */
export const formatPartialDate = (value: string, locale?: string) => {
  const date = DateTime.fromISO(value, { zone: 'UTC' });
  if (!date.isValid) {
    return value;
  }
  const options = { locale: locale === 'default' ? undefined : locale };
  if (/^\d{4}$/.test(value)) {
    return date.toLocaleString({ year: 'numeric' }, options);
  }
  if (/^\d{4}-\d{2}$/.test(value)) {
    return date.toLocaleString({ year: 'numeric', month: 'long' }, options);
  }
  return date.toLocaleString({ year: 'numeric', month: 'long', day: 'numeric' }, options);
};

/** When a relation held: its dates when the graph has them, else the words the page uses, else nothing. */
export const relationWhen = (
  { start, end, whenText }: Pick<JournalGraphPageRelationDto, 'start' | 'end' | 'whenText'>,
  locale?: string,
) => {
  if (start && end && end !== start) {
    return `${formatPartialDate(start, locale)} – ${formatPartialDate(end, locale)}`;
  }
  const date = start ?? end;
  if (date) {
    return formatPartialDate(date, locale);
  }
  return whenText?.trim() || undefined;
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
