// fork: journal filter - where the switch applies, and that exactly those timelines opt in.
import { JournalFilter } from '@immich/sdk';
import { readFileSync } from 'node:fs';
import { hasJournalTag, isJournalExcluded, journalFilterAppliesTo, journalMarkFor } from './journal-filter';

const source = (path: string) => readFileSync(`src/${path}`, 'utf8');
const timelineTag = (path: string) => {
  const text = source(path);
  const start = text.search(/<Timeline\s/);
  expect(start, path).toBeGreaterThan(-1);
  // the start tag ends before the first child element / block on its own line
  const rest = text.slice(start + 1);
  const end = rest.search(/\n\s*(<|\{[#/:@])/);
  return text.slice(start, end === -1 ? undefined : start + 1 + end);
};

describe('journal filter routes', () => {
  it.each([
    '/photos',
    '/photos/9f1e0c6e-0000-4000-8000-000000000000',
    '/albums/9f1e0c6e-0000-4000-8000-000000000000',
    '/tags',
    '/people/9f1e0c6e-0000-4000-8000-000000000000',
    '/favorites',
    '/archive/photos/x',
    '/partners/9f1e0c6e-0000-4000-8000-000000000000',
    '/recently-added',
    '/search',
    '/search/photos/x',
    '/folders',
  ])('filters %s', (path) => expect(journalFilterAppliesTo(path)).toBe(true));

  it.each([
    '/trash',
    '/trash/photos/x',
    '/locked',
    '/locked/photos/x',
    '/share/abc',
    '/s/slug',
    '/map',
    '/utilities/geolocation',
    '/albums',
    '/people',
    '/explore',
    '/admin/users',
    '/user-settings',
    '/',
    undefined,
  ])('never filters %s (switch hidden)', (path) => expect(journalFilterAppliesTo(path)).toBe(false));

  const optedIn = [
    'routes/(user)/photos/[[assetId=id]]/+page.svelte',
    'routes/(user)/albums/[albumId=id]/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/tags/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/people/[personId]/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/favorites/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/archive/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/partners/[userId]/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/recently-added/[[photos=photos]]/[[assetId=id]]/+page.svelte',
  ];
  const neverFiltered = [
    'routes/(user)/trash/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/locked/[[photos=photos]]/[[assetId=id]]/+page.svelte',
    'routes/(user)/map/[[photos=photos]]/[[assetId=id]]/MapTimelinePanel.svelte',
    'routes/(user)/utilities/geolocation/+page.svelte',
    'lib/components/album-page/AlbumViewer.svelte',
  ];

  it.each(optedIn)('%s opts its timeline in', (path) => expect(timelineTag(path)).toMatch(/\sjournalFilter\b/));
  it.each(neverFiltered)('CRITICAL: %s does not opt in', (path) =>
    expect(timelineTag(path)).not.toMatch(/journalFilter/),
  );
});

describe('journal filter helpers', () => {
  it('hasJournalTag: exact value, any case; nested tags do not count', () => {
    expect(hasJournalTag([{ value: 'Journal' }])).toBe(true);
    expect(hasJournalTag([{ value: 'JOURNAL' }, { value: 'x' }])).toBe(true);
    expect(hasJournalTag([{ value: 'Journal/old' }])).toBe(false);
    expect(hasJournalTag([])).toBe(false);
  });

  it('isJournalExcluded: Only keeps known journal pages, Exclude drops known ones, All keeps everything', () => {
    for (const isJournal of [true, false, undefined]) {
      expect(isJournalExcluded(undefined, { isJournal })).toBe(false);
      expect(isJournalExcluded(JournalFilter.All, { isJournal })).toBe(false);
      expect(isJournalExcluded(JournalFilter.Only, { isJournal })).toBe(isJournal !== true);
      expect(isJournalExcluded(JournalFilter.Exclude, { isJournal })).toBe(isJournal === true);
    }
  });

  it('journalMarkFor: nothing for All', () => {
    expect(journalMarkFor(undefined)).toEqual({});
    expect(journalMarkFor(JournalFilter.All)).toEqual({});
    expect(journalMarkFor(JournalFilter.Only)).toEqual({ isJournal: true });
    expect(journalMarkFor(JournalFilter.Exclude)).toEqual({ isJournal: false });
  });
});
