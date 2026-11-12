// fork: imports view
import type { AssetResponseDto, ImportRunResponseDto, ImportRunSummaryDto } from '@immich/sdk';
import {
  groupCount,
  groupRunsByDay,
  heldWithoutAsset,
  importKindLabelKey,
  parseImportGroup,
  pickImportGroup,
  writtenTime,
} from '$lib/utils/import-runs';
import { journalFilterAppliesTo } from '$lib/utils/journal-filter';

const asset = (id: string) => ({ id }) as AssetResponseDto;

const run = (overrides: Partial<ImportRunResponseDto> = {}): ImportRunResponseDto =>
  ({
    id: 'r',
    kind: 'journal',
    name: 'sample',
    startedAt: '2030-01-02T03:12:53-05:00',
    finishedAt: null,
    status: 'ok',
    counts: { new: 0, updated: 0, held: 0, problems: 0 },
    held: [],
    problems: [],
    notes: [],
    assets: { new: [], updated: [], held: [] },
    missing: 0,
    ...overrides,
  }) as ImportRunResponseDto;

const summary = (id: string, startedAt: string) => ({ id, startedAt }) as ImportRunSummaryDto;

describe('import-runs utils', () => {
  it('opens the group named in the URL, else the first group with assets', () => {
    const r = run({ assets: { new: [], updated: [asset('u')], held: [asset('h')] } });
    expect(pickImportGroup(r, undefined)).toBe('updated');
    expect(pickImportGroup(r, 'held')).toBe('held');
    expect(pickImportGroup(run(), undefined)).toBe('new');
    expect(parseImportGroup('held')).toBe('held');
    expect(parseImportGroup('../x')).toBeUndefined();
    expect(parseImportGroup(null)).toBeUndefined();
  });

  it('counts held entries by name, including pages that have no asset', () => {
    const r = run({
      counts: { new: 3, updated: 2, held: 2, problems: 1 },
      held: [
        { name: 'IMG_5004', assetId: 'a', reason: 'x' },
        { name: 'IMG_5005', assetId: null, reason: 'y' },
      ],
      assets: { new: [], updated: [], held: [asset('a')] },
    });
    expect(groupCount(r, 'new')).toBe(3);
    expect(groupCount(r, 'updated')).toBe(2);
    expect(groupCount(r, 'held')).toBe(2);
    expect(heldWithoutAsset(r).map(({ name }) => name)).toEqual(['IMG_5005']);
  });

  it('groups runs by the day they started, keeping the server order (newest first)', () => {
    const days = groupRunsByDay([
      summary('sun', '2030-01-02T06:09:26-05:00'),
      summary('sampleb', '2030-01-02T04:15:01-05:00'),
      summary('old', '2030-01-01T22:00:00-05:00'),
    ]);
    expect(days.map(({ day, runs }) => [day, runs.map(({ id }) => id)])).toEqual([
      ['2030-01-02', ['sun', 'sampleb']],
      ['2030-01-01', ['old']],
    ]);
  });

  it('reads the time as written in the record and labels message runs as their own kind', () => {
    expect(writtenTime('2030-01-02T03:12:53-05:00')).toBe('03:12');
    expect(writtenTime(null)).toBe('');
    expect(importKindLabelKey('messages')).toBe('imports_kind_messages');
    expect(importKindLabelKey('something-new')).toBe('imports_kind_other');
  });

  it('is not filtered by the All / Journals only / Photos only switch', () => {
    expect(journalFilterAppliesTo('/imports')).toBe(false);
    expect(journalFilterAppliesTo('/imports/20300102T031253-journal-sample')).toBe(false);
    expect(journalFilterAppliesTo('/imports/x/photos/9cb48063-7030-43ee-94fd-bd6a595277f0')).toBe(false);
  });
});
