// fork: search text - the web copy runs the same shared cases as the server and Postgres
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SEARCH_DROPS_STRUCK_TEXT, stripPageMarkers, stripPageMarkersMapped } from '$lib/utils/page-text-markers';

type MarkerCase = { name: string; text: string; keep: string; drop: string };

const { cases } = JSON.parse(
  readFileSync(join(import.meta.dirname, '../../../../server/test/fixtures/page-text-marker-cases.json'), 'utf8'),
) as { cases: MarkerCase[] };

describe('stripPageMarkers (shared cases)', () => {
  it('has the shared cases', () => {
    expect(cases.length).toBeGreaterThan(100);
  });

  it.each(cases)('$name', ({ text, keep, drop }) => {
    expect(stripPageMarkers(text, { dropStruck: false })).toBe(keep);
    expect(stripPageMarkers(text, { dropStruck: true })).toBe(drop);
  });
});

describe('stripPageMarkersMapped', () => {
  it.each(cases)('maps every kept character back to the same character: $name', ({ text }) => {
    for (const dropStruck of [false, true]) {
      const { text: stripped, map } = stripPageMarkersMapped(text, { dropStruck });
      expect(map).toHaveLength(stripped.length + 1);
      expect(map.at(-1)).toBe(text.length);
      for (let index = 0; index < stripped.length; index++) {
        // inserted spaces and barriers point at the marker they replace; everything else is the original unit
        if (stripped[index] !== ' ' && stripped[index] !== '\u0002') {
          expect(text[map[index]]).toBe(stripped[index]);
        }
      }
    }
  });

  it('keeps the original positions of the words around a removed marker', () => {
    const text = 'he turned [?] on';
    const { text: stripped, map } = stripPageMarkersMapped(text, { dropStruck: false });
    expect(stripped).toBe('he turned on');
    expect(map[stripped.indexOf('on')]).toBe(text.indexOf('on'));
  });

  // the old regex passes were quadratic on long whitespace runs; this runs on the browser main thread
  it.each([
    ['200,000 spaces', ' '.repeat(200_000) + 'x'],
    ['50,000 open brackets', '['.repeat(50_000)],
    ['1 MB without markers', 'lorem ipsum dolor sit amet, consectetur.\n'.repeat(25_000)],
    ['50,000 unclosed tags', '[strike] word '.repeat(50_000)],
    ['50,000 nested spans', '[strike]'.repeat(50_000) + 'x' + '[/strike]'.repeat(50_000)],
    ['200,000 spaces before x [illegible] y', ' '.repeat(200_000) + 'x [illegible] y'],
    ['2,000 barriers each after 1,000 spaces', (' '.repeat(1000) + 'x [illegible] ').repeat(2000)],
    ['20,000 barriers each after 100 spaces', (' '.repeat(100) + 'x [crossed out] ').repeat(20_000)],
  ])('stays linear on %s', (_, page) => {
    const start = performance.now();
    stripPageMarkersMapped(page, { dropStruck: false });
    stripPageMarkersMapped(page, { dropStruck: true });
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('search keeps struck-through words (the default the server stores)', () => {
    expect(SEARCH_DROPS_STRUCK_TEXT).toBe(false);
  });
});
