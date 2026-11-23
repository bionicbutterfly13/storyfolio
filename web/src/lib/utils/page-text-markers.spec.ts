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
      for (const [index, char] of [...stripped].entries()) {
        // inserted spaces and barriers point at the marker they replace; everything else is the original character
        if (char !== ' ' && char !== '\u0002') {
          expect(text[map[index]]).toBe(char);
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

  it('search keeps struck-through words (the default the server stores)', () => {
    expect(SEARCH_DROPS_STRUCK_TEXT).toBe(false);
  });
});
