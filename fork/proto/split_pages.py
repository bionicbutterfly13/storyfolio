#!/usr/bin/env python3
"""Split exported journal pages into passages and write them to a private JSONL file.

Standard library only. Page text is private: only numbers are printed, and --out must be
outside any git work tree.
"""
import argparse
import json
import math
import statistics

import export_pages
import pages as pg
import passages as ps


def percentile(sorted_values, q):
    return sorted_values[max(math.ceil(q * len(sorted_values)) - 1, 0)]


def words_of(text):
    return [text[s:e] for s, e in ps.js_words(text)]


def covers(clean, found):
    """True when the passages' words, joined in order, equal the words of the spaced clean text."""
    joined = [w for p in found for w in words_of(p.text)]
    return joined == words_of(clean.replace(ps.BARRIER, ' '))


def split_all(pages, config):
    rows, per_page, failed = [], [], 0
    for page in pages:
        found = ps.split_passages(page.clean, config)
        if not covers(page.clean, found):
            failed += 1
        per_page.append(len(found))
        for i, p in enumerate(found):
            rows.append({'page_id': page.id, 'i': i, 'start': p.start, 'end': p.end, 'text': p.text})
    return rows, per_page, failed


def report(pages, rows, per_page, config):
    lengths = sorted(len(words_of(r['text'])) for r in rows) if rows else [0]
    return [
        ('pages', len(pages)),
        ('passages', len(rows)),
        ('pages_without_passages', sum(1 for n in per_page if n == 0)),
        ('words', sum(len(words_of(p.clean)) for p in pages)),
        ('passage_words_min', lengths[0]),
        ('passage_words_median', statistics.median(lengths)),
        ('passage_words_p90', percentile(lengths, 0.9)),
        ('passage_words_max', lengths[-1]),
        ('passages_per_page_median', statistics.median(per_page) if per_page else 0),
        ('passages_per_page_max', max(per_page) if per_page else 0),
        ('config', json.dumps(config.__dict__, sort_keys=True)),
    ]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--pages', required=True, help='pages JSONL from export_pages.py')
    ap.add_argument('--out', required=True, help='passages JSONL output path (outside any git work tree)')
    ap.add_argument('--min-words', type=int, default=25)
    ap.add_argument('--max-words', type=int, default=40)
    args = ap.parse_args(argv)
    export_pages.refuse_unsafe_outputs([args.out])
    try:
        config = ps.config_for(args.min_words, args.max_words)
        pages = pg.load_pages(args.pages)
    except (OSError, ValueError) as e:
        raise SystemExit('error: %s' % e)
    rows, per_page, failed = split_all(pages, config)
    if failed:
        raise SystemExit('%d pages failed the word coverage check; nothing written' % failed)
    export_pages.write_atomic(args.out, [json.dumps(r, ensure_ascii=False) for r in rows])
    for key, value in report(pages, rows, per_page, config):
        print('%s: %s' % (key, value))


if __name__ == '__main__':
    main()
