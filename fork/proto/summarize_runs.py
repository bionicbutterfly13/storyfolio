#!/usr/bin/env python3
"""One table row per run file: specific-query and theme-query metrics and top-10 label coverage.

Standard library only. Metrics come from measure.py, as in compare_runs.py. The output holds labels,
method tags, category names and numbers only (no query ids, no query text), so it is safe to share.
"""
import argparse
import os
import re
import sys

import measure

DEFAULT_SPECIFIC = 'known-item,late-page,multi-entry'
NAME = re.compile(r'^run-\d{8}-\d{6}-(.+)\.json$')
COLUMNS = ('label', 'method', 'queries', 'spec_n', 'spec_le3', 'spec_le10', 'spec_none', 'spec_mrr',
           'theme_n', 'theme_p5', 'theme_r10', 'theme_mrr', 'theme_r100k', 'theme_r100k_n',
           'spec_judged10', 'theme_judged10')


def run_label(path):
    """The trailing label of a run file name (run-YYYYMMDD-HHMMSS-<label>.json), else the name without .json."""
    name = os.path.basename(path)
    m = NAME.match(name)
    return m.group(1) if m else re.sub(r'\.json$', '', name)


def groups(recs, specific):
    """(specific, theme): queries with relevant ids whose category contains one of the substrings, and the rest."""
    spec, theme = [], []
    for q, r in sorted(recs.items()):
        if measure.relevant(r):
            (spec if any(s in r.get('category', '') for s in specific) else theme).append(q)
    return spec, theme


def mean(values):
    values = list(values)
    return sum(values) / len(values) if values else None


def num(x, fmt='%.4f'):
    return '-' if x is None else fmt % x


def coverage(recs, qs, labels):
    counts = measure.add_counts(measure.label_counts(recs[q]['returned'][:10], labels.get(q, {})) for q in qs)
    share = measure.judged_share(counts)
    return '-' if share is None else '%.1f%%' % (100 * share)


def row(path, result, specific, labels):
    recs = measure.related(result)
    spec, theme = groups(recs, specific)
    firsts = [measure.first_rank(recs[q]) for q in spec]
    deep = {q: measure.depth_allowed(recs[q], measure.effective_cap(recs[q], result)) for q in theme}
    m = {q: measure.query_metrics(recs[q], deep.get(q, False)) for q in spec + theme}
    r100 = [m[q]['recall_at_100'] for q in theme if 'recall_at_100' in m[q]]
    return [run_label(path), str(result.get('server', {}).get('image_tag')), str(len(recs)),
            str(len(spec)), str(sum(f is not None and f <= 3 for f in firsts)),
            str(sum(f is not None and f <= 10 for f in firsts)), str(sum(f is None for f in firsts)),
            num(mean(m[q]['mrr'] for q in spec)), str(len(theme)),
            num(mean(m[q]['precision_at_5'] for q in theme)), num(mean(m[q]['recall_at_10'] for q in theme)),
            num(mean(m[q]['mrr'] for q in theme)), num(mean(r100)), str(len(r100)),
            coverage(recs, spec, labels), coverage(recs, theme, labels)]


CATEGORY_COLUMNS = ('label', 'category', 'queries', 'with_relevant', 'le3', 'le10', 'mrr', 'top10_relevant',
                    'top10_partial', 'top10_not', 'top10_unjudged')


def category_rows(path, result, labels):
    """One row per query category: queries, those with relevant ids, how many have one at rank 3 / 10 or better,
    MRR over those with relevant ids, and the top-10 slots by label state. For a category with no relevant
    pages (no-answer) every slot is a result the search should not have given."""
    recs = measure.related(result)
    out = []
    for cat in sorted({r.get('category', '') for r in recs.values()}):
        qs = [q for q, r in sorted(recs.items()) if r.get('category', '') == cat]
        answered = [q for q in qs if measure.relevant(recs[q])]
        firsts = [measure.first_rank(recs[q]) for q in answered]
        slots = measure.add_counts(measure.label_counts(recs[q]['returned'][:10], labels.get(q, {})) for q in qs)
        out.append([run_label(path), cat, str(len(qs)), str(len(answered)),
                    str(sum(f is not None and f <= 3 for f in firsts)), str(sum(f is not None and f <= 10 for f in firsts)),
                    num(mean(1.0 / f if f else 0.0 for f in firsts))] + [str(slots[s]) for s in measure.STATES])
    return out


def mismatches(results, qf):
    """Why the runs and the --queries file do not share judgments, candidates and queries-file hashes."""
    want = {'judgments_sha256': qf.judgments_sha256, 'queries_sha256': qf.sha256,
            'candidates_sha256': measure.stored(results[0][1], 'candidates_sha256')}
    out = []
    for n, (path, result) in enumerate(results, 1):
        for key, value in want.items():
            got = measure.stored(result, key)
            if got is None:
                out.append('run %d (%s) has no %s' % (n, run_label(path), key))
            elif got != value:
                other = 'run 1' if key == 'candidates_sha256' else 'the --queries file'
                out.append('run %d (%s): %s differs from %s' % (n, run_label(path), key, other))
    return out


def table(rows):
    widths = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
    return ['  '.join(c.ljust(w) for c, w in zip(r, widths)).rstrip() for r in rows]


def summarize(paths, qf, specific, allow_mismatch=False, by_category=False):
    """Return (lines, errors); errors are the reasons to exit non-zero."""
    results = [(p, measure.load_run(p)) for p in paths]
    problems = mismatches(results, qf)
    if problems and not allow_mismatch:
        return [], problems + ['the runs do not share judgments, candidates and queries file; '
                               'pass --allow-mismatch to summarize anyway']
    if by_category:
        rows = [r for p, result in results for r in category_rows(p, result, qf.labels)]
        lines = table([list(CATEGORY_COLUMNS)] + rows)
        lines.append('note: le3/le10 count queries with a relevant page at that rank or better; mrr is over the '
                     'queries with relevant ids; top10 counts the first ten results of every query by label')
        return ['mismatch (allowed): %s' % x for x in problems] + lines, []
    lines = ['specific: categories containing %s; theme: other queries with relevant ids' % ', '.join(specific)]
    lines += table([list(COLUMNS)] + [row(p, r, specific, qf.labels) for p, r in results])
    lines.append('note: judged10 = share of top-10 slots labelled relevant, partial or not in the --queries file; '
                 'r100k = recall_at_100_known, recall of the known relevant pages only')
    return ['mismatch (allowed): %s' % x for x in problems] + lines, []


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('runs', nargs='+', metavar='RUN.json')
    p.add_argument('--queries', required=True, metavar='QUERIES.json', help='the queries file the runs were made from')
    p.add_argument('--specific-categories', default=DEFAULT_SPECIFIC,
                   help='comma-separated substrings of category names for the specific group (default %(default)s)')
    p.add_argument('--allow-mismatch', action='store_true', help='summarize even when the hashes differ')
    p.add_argument('--by-category', action='store_true',
                   help='one row per run and query category instead (single-answer and no-answer queries)')
    args = p.parse_args(argv)
    specific = [x.strip() for x in args.specific_categories.split(',') if x.strip()]
    if not specific:
        p.error('--specific-categories needs at least one name')
    lines, errors = summarize(args.runs, measure.load_judgments(args.queries), specific, args.allow_mismatch,
                              args.by_category)
    if lines:
        print('\n'.join(lines))
    for e in errors:
        print('error: %s' % e, file=sys.stderr)
    if errors:
        sys.exit(1)


if __name__ == '__main__':
    main()
