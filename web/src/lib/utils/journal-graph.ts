// fork: journal graph - the people, places, events, groups and things the journal pages name, and how they relate
// (server: journal-graph endpoints, feature flag `journalGraph`). Requests and plain-word helpers shared by the
// search's connected group, the "On this page" section of the viewer and the entity view.
import {
  AssetOrder,
  getJournalGraphEntity,
  isHttpError,
  JournalFilter,
  type JournalGraphConnectionDto,
  type JournalGraphEntityResponseDto,
  type JournalGraphPageEntityDto,
  type JournalGraphPageRelationDto,
  type JournalGraphSearchEntityDto,
  searchJournalGraph,
} from '@immich/sdk';
import { DateTime } from 'luxon';
import type { MessageFormatter } from 'svelte-i18n';
import type { SearchPage } from '$lib/utils/expanding-search';
import { handleError } from '$lib/utils/handle-error';

/** Entity types in display order (the server lists a page's entities in this order too). */
export const ENTITY_TYPES = ['person', 'place', 'event', 'group', 'thing'] as const;
export type EntityType = (typeof ENTITY_TYPES)[number];

export const isEntityType = (type: string): type is EntityType => (ENTITY_TYPES as readonly string[]).includes(type);

/** How many entity chips the search shows before "+N more". */
export const QUERY_ENTITIES_SHOWN = 8;
/** How many relations "On this page" lists before "Show all". */
export const RELATIONS_SHOWN = 12;
/** How many other names the entity view lists before "+N more". */
export const ALIASES_SHOWN = 6;
/** How many connections the entity view lists before "Show all". */
export const CONNECTIONS_SHOWN = 20;

/** An entity the viewer reaches only through a relation may carry the placeholder name "entity <number>". */
export const isPlaceholderName = (name: string) => /^entity \d+$/i.test(name.trim());

/** The name to show: a placeholder name is "Unnamed person" (place, event, group, thing). */
export const entityLabel = ({ name, type }: { name: string; type: string }, translate: MessageFormatter) =>
  isPlaceholderName(name) ? translate('journal_graph_unnamed', { values: { type } }) : name;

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

/**
 * The link types of a connection in plain words, seen from the entity of the view: "knows → Bob Sample" when it is
 * the source, "Bob Sample → knows" when the other one is.
 */
export const connectionTypeTexts = (
  { entity, types }: Pick<JournalGraphConnectionDto, 'entity' | 'types'>,
  name = entity.name,
) =>
  types.map(({ type, outgoing }) =>
    outgoing ? `${relationLabel(type)} → ${name}` : `${name} → ${relationLabel(type)}`,
  );

/** The page count of an entity with its first and last page dates written out (one date when they are the same). */
export const entityPageSummary = (
  { pageCount, firstDate, lastDate }: Pick<JournalGraphEntityResponseDto, 'pageCount' | 'firstDate' | 'lastDate'>,
  locale?: string,
) => {
  const first = firstDate ? formatPartialDate(firstDate, locale) : undefined;
  const last = lastDate && lastDate !== firstDate ? formatPartialDate(lastDate, locale) : undefined;
  return { count: pageCount, first: first ?? last, last: first ? last : undefined };
};

/** An entity id from the URL: a whole number (the server decides which exist), or undefined. */
export const parseEntityId = (value: string | null | undefined) =>
  value && /^-?\d{1,15}$/.test(value) ? Number(value) : undefined;

const isNotFound = (error: unknown) => isHttpError(error) && (error.status === 404 || error.status === 400);

const fetchEntity = async (id: number, errorMessage: string) => {
  try {
    return await getJournalGraphEntity({ id });
  } catch (error) {
    // an entity none of the user's pages names is "not found"; anything else is shown, and the view stays empty
    if (!isNotFound(error)) {
      handleError(error, errorMessage);
    }
    return undefined;
  }
};

export type EntityViewData = {
  entity?: JournalGraphEntityResponseDto;
  /** the other entity of `?with=`: the pages are those of both */
  withEntity?: JournalGraphEntityResponseDto;
  /** `?with=` names an entity that is not there (or could not be loaded): the pair is not found */
  withMissing?: boolean;
};

/**
 * The entity of the entity view and the one of `?with=`. Nothing is asked when the user has no graph; an unknown or
 * malformed id gives no entity (the view shows its not-found state), an unknown or malformed `?with=` marks the pair
 * as not found.
 */
export const loadEntityView = async (
  { entityId, withId, enabled }: { entityId: string; withId: string | null; enabled: boolean },
  errorMessage: string,
): Promise<EntityViewData> => {
  const id = parseEntityId(entityId);
  if (!enabled || id === undefined) {
    return {};
  }
  // an empty or malformed `?with=` is a missing pair too, never the first entity's whole list
  const wantsOther = withId !== null;
  const otherId = parseEntityId(withId);
  const [entity, withEntity] = await Promise.all([
    fetchEntity(id, errorMessage),
    otherId === undefined || otherId === id ? undefined : fetchEntity(otherId, errorMessage),
  ]);
  if (!entity) {
    return {};
  }
  // never the first entity's whole list in place of the pages of both
  if (wantsOther && otherId !== id && !withEntity) {
    return { entity, withMissing: true };
  }
  return { entity, withEntity };
};

export type ConnectedOptions = {
  /** only the pages of this album (the album search) */
  albumId?: string;
  /** page date order of the list (a new order starts a new search, so the group starts over) */
  order?: AssetOrder;
  /** the entities the query names, with the first page */
  onEntities?: (entities: JournalGraphSearchEntityDto[]) => void;
};

/** Search fields that are not filters: the text, the result page and the request for the page text. */
const NOT_FILTERS: ReadonlySet<string> = new Set(['allText', 'withExif', 'page', 'size']);

/** The longest query the graph search takes (the text search takes up to 1,000 characters). */
export const GRAPH_QUERY_MAX_LENGTH = 200;

/**
 * The graph request takes no filter but the album: its group runs only for a search narrowed by nothing but its text
 * (and the album, in the album search). With any other filter (favorites, archive, dates, people, camera, place, media
 * type, the journal filter and the messages toggle) the group is absent, so no page outside the filter shows. A query
 * longer than the graph takes (GRAPH_QUERY_MAX_LENGTH, trimmed) has no group either.
 */
export const connectedFitsSearch = (terms: Record<string, unknown>, journal: JournalFilter | undefined) =>
  (journal === undefined || journal === JournalFilter.All) &&
  (typeof terms.allText === 'string' ? terms.allText.trim().length : 0) <= GRAPH_QUERY_MAX_LENGTH &&
  Object.entries(terms).every(([key, value]) => value === undefined || NOT_FILTERS.has(key));

/**
 * One page of the connected group: the pages that involve an entity the query names, by date in the list's order. A
 * page an earlier group listed stays there (ExpandingSearch keeps each page in the first group that found it).
 */
export const connectedFetcher =
  (query: string, { albumId, order = AssetOrder.Asc, onEntities }: ConnectedOptions = {}) =>
  async (page: number): Promise<SearchPage> => {
    const { entities, assets } = await searchJournalGraph({
      journalGraphSearchDto: {
        query,
        page,
        withExif: true,
        order,
        ...(albumId && { albumId }),
      },
    });
    if (page === 1) {
      onEntities?.(entities);
    }
    return { items: assets.items, nextPage: assets.nextPage };
  };
