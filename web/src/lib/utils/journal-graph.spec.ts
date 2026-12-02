// fork: journal graph - plain-word helpers of the graph (made-up names only)
import { getJournalGraphEntity, type JournalGraphEntityResponseDto, type JournalGraphPageEntityDto } from '@immich/sdk';
import type { MessageFormatter } from 'svelte-i18n';
import { handleError } from '$lib/utils/handle-error';
import {
  capList,
  connectionTypeTexts,
  entityLabel,
  entityPageSummary,
  formatPartialDate,
  groupEntitiesByType,
  loadEntityView,
  parseEntityId,
  relationLabel,
  relationWhen,
} from '$lib/utils/journal-graph';

vi.mock('@immich/sdk', async () => {
  const sdk = await vi.importActual<typeof import('@immich/sdk')>('@immich/sdk');
  // the SDK's HttpError comes from a package the web tests cannot import; the test errors carry its name
  return {
    ...sdk,
    getJournalGraphEntity: vi.fn(),
    isHttpError: (error: unknown) => (error as { name?: string } | undefined)?.name === 'HttpError',
  };
});
vi.mock('$lib/utils/handle-error', () => ({ handleError: vi.fn() }));

const entity = (id: number, type: string, name: string): JournalGraphPageEntityDto => ({
  id,
  type,
  name,
  nameOnPage: name,
  kind: null,
  note: null,
  pageCount: 1,
  unsure: false,
});

describe('groupEntitiesByType', () => {
  it('lists People, Places, Events, Groups, Things in that order, only the groups that hold one', () => {
    const groups = groupEntitiesByType([
      entity(1, 'thing', 'Red Bicycle'),
      entity(2, 'person', 'Ann Example'),
      entity(3, 'place', 'Springfield'),
      entity(4, 'person', 'Bob Sample'),
    ]);
    expect(groups.map(({ type, entities }) => [type, entities.map(({ name }) => name)])).toEqual([
      ['person', ['Ann Example', 'Bob Sample']],
      ['place', ['Springfield']],
      ['thing', ['Red Bicycle']],
    ]);
  });

  it('leaves out a type it does not know', () => {
    expect(groupEntitiesByType([entity(1, 'mood', 'Calm')])).toEqual([]);
  });
});

describe('capList', () => {
  it('shows the first ones and counts the rest, or all of them', () => {
    expect(capList([1, 2, 3, 4], 3)).toEqual({ shown: [1, 2, 3], hidden: 1 });
    expect(capList([1, 2, 3, 4], 3, true)).toEqual({ shown: [1, 2, 3, 4], hidden: 0 });
    expect(capList([1], 3)).toEqual({ shown: [1], hidden: 0 });
  });
});

describe('relationLabel', () => {
  it('writes a relation type with spaces', () => {
    expect(relationLabel('works-for')).toBe('works for');
    expect(relationLabel('lives_in')).toBe('lives in');
    expect(relationLabel('knows')).toBe('knows');
  });
});

describe('formatPartialDate', () => {
  it('writes a year, a month or a day out in full', () => {
    expect(formatPartialDate('1991', 'en-US')).toBe('1991');
    expect(formatPartialDate('1991-07', 'en-US')).toBe('July 1991');
    expect(formatPartialDate('1991-07-09', 'en-US')).toBe('July 9, 1991');
  });

  it('keeps what it cannot read', () => {
    expect(formatPartialDate('summer', 'en-US')).toBe('summer');
  });
});

describe('relationWhen', () => {
  it('gives the dates when there are some, else the words of the page', () => {
    expect(relationWhen({ start: '1991-07-09', end: null, whenText: 'that summer' }, 'en-US')).toBe('July 9, 1991');
    expect(relationWhen({ start: '1990', end: '1992-03', whenText: null }, 'en-US')).toBe('1990 – March 1992');
    expect(relationWhen({ start: '1990', end: '1990', whenText: null }, 'en-US')).toBe('1990');
    expect(relationWhen({ start: null, end: '1993', whenText: null }, 'en-US')).toBe('1993');
    expect(relationWhen({ start: null, end: null, whenText: ' that summer ' }, 'en-US')).toBe('that summer');
    expect(relationWhen({ start: null, end: null, whenText: null }, 'en-US')).toBeUndefined();
  });
});

// fork: journal graph - the entity view
describe('connectionTypeTexts', () => {
  it('writes each link type from the side of the entity of the view', () => {
    expect(
      connectionTypeTexts({
        entity: { id: 2, name: 'Bob Sample', type: 'person', kind: null },
        types: [
          { type: 'works-for', outgoing: true },
          { type: 'knows', outgoing: false },
        ],
      }),
    ).toEqual(['works for → Bob Sample', 'Bob Sample → knows']);
  });
});

describe('entityPageSummary', () => {
  it('gives the page count with the first and last page dates, one date when they are the same', () => {
    expect(entityPageSummary({ pageCount: 12, firstDate: '1990-01-02', lastDate: '1994-07-26' }, 'en-US')).toEqual({
      count: 12,
      first: 'January 2, 1990',
      last: 'July 26, 1994',
    });
    expect(entityPageSummary({ pageCount: 1, firstDate: '1991-07-09', lastDate: '1991-07-09' }, 'en-US')).toEqual({
      count: 1,
      first: 'July 9, 1991',
      last: undefined,
    });
    expect(entityPageSummary({ pageCount: 3, firstDate: null, lastDate: null }, 'en-US')).toEqual({
      count: 3,
      first: undefined,
      last: undefined,
    });
  });
});

// an entity the viewer reaches only through a relation may carry the placeholder name "entity <number>"
describe('entityLabel', () => {
  const t = ((id: string, options?: { values?: Record<string, unknown> }) =>
    `${id}:${String(options?.values?.type)}`) as unknown as MessageFormatter;
  it('calls a placeholder name unnamed, with its type, and keeps a real name', () => {
    expect(entityLabel({ name: 'entity 42', type: 'person' }, t)).toBe('journal_graph_unnamed:person');
    expect(entityLabel({ name: 'Entity 7', type: 'place' }, t)).toBe('journal_graph_unnamed:place');
    expect(entityLabel({ name: 'Ann Example', type: 'person' }, t)).toBe('Ann Example');
    expect(entityLabel({ name: 'entity of the lake', type: 'thing' }, t)).toBe('entity of the lake');
  });
});

describe('parseEntityId', () => {
  // the server decides which ids exist; the web only needs a whole number
  it('reads any whole number', () => {
    expect(parseEntityId('42')).toBe(42);
    expect(parseEntityId('0')).toBe(0);
    expect(parseEntityId('-1')).toBe(-1);
    expect(parseEntityId('4x')).toBeUndefined();
    expect(parseEntityId('')).toBeUndefined();
    expect(parseEntityId(null)).toBeUndefined();
  });
});

describe('loadEntityView', () => {
  const ann = { id: 1, name: 'Ann Example' } as JournalGraphEntityResponseDto;
  const bob = { id: 2, name: 'Bob Sample' } as JournalGraphEntityResponseDto;
  const notFound = { name: 'HttpError', status: 404, data: { message: 'Entity not found' } };

  beforeEach(() => vi.clearAllMocks());

  it('asks for the entity and the one it is shown with', async () => {
    vi.mocked(getJournalGraphEntity).mockImplementation(({ id }) => Promise.resolve(id === 1 ? ann : bob));
    expect(await loadEntityView({ entityId: '1', withId: '2', enabled: true }, 'failed')).toEqual({
      entity: ann,
      withEntity: bob,
    });
    expect(vi.mocked(getJournalGraphEntity).mock.calls.map(([{ id }]) => id)).toEqual([1, 2]);
  });

  it('asks nothing when the user has no graph or with a malformed id', async () => {
    expect(await loadEntityView({ entityId: '1', withId: null, enabled: false }, 'failed')).toEqual({});
    expect(await loadEntityView({ entityId: 'abc', withId: null, enabled: true }, 'failed')).toEqual({});
    expect(getJournalGraphEntity).not.toHaveBeenCalled();
  });

  it('gives no entity for one that does not exist, without an error message', async () => {
    vi.mocked(getJournalGraphEntity).mockRejectedValue(notFound);
    expect(await loadEntityView({ entityId: '9', withId: null, enabled: true }, 'failed')).toEqual({});
    expect(handleError).not.toHaveBeenCalled();
  });

  it('shows any other failure and gives no entity', async () => {
    const error = new Error('server down');
    vi.mocked(getJournalGraphEntity).mockRejectedValue(error);
    expect(await loadEntityView({ entityId: '9', withId: null, enabled: true }, 'failed')).toEqual({});
    expect(handleError).toHaveBeenCalledWith(error, 'failed');
  });

  // never the unfiltered list of the first entity in place of the pages of both
  it.each([
    ['does not exist', '2', () => Promise.reject({ name: 'HttpError', status: 404, data: {} })],
    ['cannot be loaded', '2', () => Promise.reject(new Error('server down'))],
    ['is no number', 'abc', () => Promise.resolve(bob)],
    ['is empty', '', () => Promise.resolve(bob)],
  ])('marks the pair as not found when the "with" entity %s', async (_, withId, other) => {
    vi.mocked(getJournalGraphEntity).mockImplementation(({ id }) => (id === 1 ? Promise.resolve(ann) : other()));
    expect(await loadEntityView({ entityId: '1', withId, enabled: true }, 'failed')).toEqual({
      entity: ann,
      withMissing: true,
    });
  });

  it('ignores a "with" entity that is the same one', async () => {
    vi.mocked(getJournalGraphEntity).mockResolvedValue(ann);
    expect(await loadEntityView({ entityId: '1', withId: '1', enabled: true }, 'failed')).toEqual({
      entity: ann,
      withEntity: undefined,
    });
    expect(getJournalGraphEntity).toHaveBeenCalledOnce();
  });
});
