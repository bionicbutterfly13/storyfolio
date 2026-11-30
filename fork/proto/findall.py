#!/usr/bin/env python3
"""Find-all scores of run files: how deep a searcher must read to collect every relevant page.

Standard library only. Prints query ids and numbers only.

  findall.py <run.json> [<run.json> ...] --queries <answer-key.json> [--depths 100,250,500,1000]
          [--categories find-all,find-all-person] [--allow-mismatch]

Per query of the given categories: R (relevant pages known), recall at R (R-precision), recall at each depth,
average precision (relevant pages never returned count 0), the depth at which 50%, 80%, 90% and 100% of the
relevant pages are found, and how many partial pages sit in the top R. Recall past the end of a returned list is
known only when the run returned every candidate (as many pages as its candidate_count); otherwise it is left
empty. The answer key decides each query's category. A run must hold every query of those categories exactly
once and be made from the same key file (queries_sha256) unless --allow-mismatch.
"""
import argparse
import os
import sys

import measure

FRACTIONS = (0.5, 0.8, 0.9, 1.0)
DEFAULT_DEPTHS = (100, 250, 500, 1000)
DEFAULT_CATEGORIES = ('find-all', 'find-all-person')


def metrics(returned, relevant, partial=(), depths=DEFAULT_DEPTHS, complete=False):
    """Find-all metrics of one ranking; None when there are no relevant pages."""
    if not isinstance(returned, list) or not all(isinstance(p, str) for p in returned):
        raise ValueError('the returned list must be a list of page ids')
    if not isinstance(complete, bool):
        raise ValueError('complete must be true or false')
    if len(set(returned)) != len(returned):
        raise ValueError('a page is returned twice')
    if not depths or any(not isinstance(d, int) or d < 1 for d in depths) or len(set(depths)) != len(depths):
        raise ValueError('depths must be distinct whole numbers from 1')
    rel = set(relevant)
    if not rel:
        return None
    r = len(rel)
    found, hits_at, precisions, depth_for = 0, [], [], dict.fromkeys(FRACTIONS)
    for rank, pid in enumerate(returned, 1):
        if pid in rel:
            found += 1
            precisions.append(found / rank)
            for f in FRACTIONS:
                if depth_for[f] is None and found >= f * r:
                    depth_for[f] = rank
        hits_at.append(found)

    def recall(depth):
        if depth <= len(returned):
            return hits_at[depth - 1] / r
        return (found / r) if complete else None
    return {'relevant': r, 'recall_at_r': recall(r), 'recall_at': {d: recall(d) for d in depths},
            'average_precision': sum(precisions) / r, 'depth_for': depth_for,
            'partial_in_top_r': len(set(partial) & set(returned[:r]))}


def mean_row(rows, depths):
    def mean(values):
        values = list(values)
        return None if any(v is None for v in values) or not values else sum(values) / len(values)
    return {'recall_at_r': mean(m['recall_at_r'] for m in rows),
            'recall_at': {d: mean(m['recall_at'][d] for m in rows) for d in depths},
            'average_precision': mean(m['average_precision'] for m in rows)}


def fmt(x):
    return '-' if x is None else ('%.3f' % x if isinstance(x, float) else str(x))


def table(label, rows, depths):
    head = ['query', 'R', 'rec@R'] + ['rec@%d' % d for d in depths] + ['AP'] + \
           ['depth %d%%' % int(f * 100) for f in FRACTIONS] + ['partial@R']
    lines = ['run %s' % label, '  '.join(head)]
    for qid, m in rows:
        lines.append('  '.join([qid, str(m['relevant']), fmt(m['recall_at_r'])] +
                               [fmt(m['recall_at'][d]) for d in depths] + [fmt(m['average_precision'])] +
                               [fmt(m['depth_for'][f]) for f in FRACTIONS] + [str(m['partial_in_top_r'])]))
    mean = mean_row([m for _, m in rows], depths)
    lines.append('  '.join(['mean', '', fmt(mean['recall_at_r'])] + [fmt(mean['recall_at'][d]) for d in depths] +
                           [fmt(mean['average_precision'])]))
    return '\n'.join(lines)


def parse_depths(text):
    try:
        depths = tuple(int(x) for x in text.split(','))
    except ValueError:
        raise SystemExit('--depths: whole numbers separated by commas') from None
    if not depths or any(d < 1 for d in depths) or len(set(depths)) != len(depths):
        raise SystemExit('--depths: distinct whole numbers from 1')
    return depths


def run_label(path):
    return os.path.splitext(os.path.basename(path))[0]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('runs', nargs='+')
    ap.add_argument('--queries', required=True, help='the answer key the runs were made from')
    ap.add_argument('--depths', default=','.join(str(d) for d in DEFAULT_DEPTHS))
    ap.add_argument('--categories', default=','.join(DEFAULT_CATEGORIES))
    ap.add_argument('--allow-mismatch', action='store_true')
    args = ap.parse_args(argv)
    depths = parse_depths(args.depths)
    cats = {c for c in args.categories.split(',') if c}
    key = measure.load_judgments(args.queries)
    category = {str(q['id']): q['category'] for q in measure.read_queries(args.queries)[0]}
    asked = sorted(qid for qid in key.labels if category[qid] in cats)
    out = []
    for path in args.runs:
        run = measure.load_run(path)
        if measure.stored(run, 'queries_sha256') != key.sha256 and not args.allow_mismatch:
            raise SystemExit('%s was not made from this answer key (queries_sha256 differs)' % run_label(path))
        ids = [str(r.get('id')) for r in run.get('queries', []) if r.get('mode') == 'related']
        if len(ids) != len(set(ids)):
            raise SystemExit('%s holds a query twice' % run_label(path))
        recs = measure.related(run)
        count = measure.stored(run, 'candidate_count')
        if not isinstance(count, int) or isinstance(count, bool):
            raise SystemExit('%s has no candidate_count: cannot tell whether a ranking is complete'
                             % run_label(path))
        rows = []
        for qid in asked:
            rec = recs.get(qid)
            if rec is None:
                raise SystemExit('%s has no record of query %s' % (run_label(path), qid))
            if not key.judgments[qid][0]:
                continue
            partial = {p for p, s in key.labels[qid].items() if s == 'partial'}
            returned, complete = rec.get('returned'), rec.get('complete')
            try:
                if isinstance(complete, bool) and isinstance(returned, list):
                    complete = complete and len(returned) >= count
                m = metrics(returned, key.judgments[qid][0], partial, depths, complete)
            except ValueError as e:
                raise SystemExit('%s, query %s: %s' % (run_label(path), qid, e))
            rows.append((qid, m))
        if not rows:
            raise SystemExit('no query of the categories %s in %s' % (', '.join(sorted(cats)), run_label(path)))
        out.append(table(run_label(path), rows, depths))
    print('\n\n'.join(out))


if __name__ == '__main__':
    main(sys.argv[1:])
