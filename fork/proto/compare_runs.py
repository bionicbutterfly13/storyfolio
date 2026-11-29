#!/usr/bin/env python3
"""Paired comparison of two eval run files (from run_offline.py or the harness's run command).

Standard library only. Only the related queries are compared, and metrics are recomputed from
`returned` and `relevant_ranks`. Prints ids, categories and numbers only; never query text.
"""
import argparse
import json
import math
import os
import random
import sys

import export_pages
import measure
import vectors
from measure import effective_cap, first_rank, query_metrics, related, relevant

METRICS = ('recall_at_10', 'precision_at_5', 'mrr', 'recall_at_100', 'first_relevant_rank')
SHOWN = {'recall_at_100': 'recall_at_100_known'}
LOWER_IS_BETTER = ('first_relevant_rank',)
TABLE_CATEGORIES = ('known-item', 'late-page', 'multi-entry')
RESAMPLES = 10000
SEED = 12345
POOLING_NOTE = ('note: novel = in one run\'s top 10 but nowhere in the other run\'s list; pages without a '
                'judgment count as not relevant, so a run that finds new pages can score lower (pooling bias)')
NEGATIVES_NOTE = 'note: explicit negatives cannot be separated without --queries'
LABELS_NOTE = ('note: only_in_this_run = in one run\'s top 10 but nowhere in the other run\'s list; partial, not '
               'and unjudged all count as not relevant, so a run that finds unjudged pages can score lower')
RECALL_NOTE = ('note: recall_at_100_known is recall of the known relevant pages only')
UNJUDGED_PERCENT = 5


# ---------- checks ----------
def differ_status(differ):
    return ('MISMATCH', 'ids=%s' % ','.join(differ)) if differ else ('ok', '')


def check_ids(ra, rb):
    only_a, only_b = sorted(set(ra) - set(rb)), sorted(set(rb) - set(ra))
    if not only_a and not only_b:
        return 'ok', 'n=%d' % len(ra)
    return 'MISMATCH', 'only_a=%s only_b=%s' % (','.join(only_a) or '-', ','.join(only_b) or '-')


def check_caps(caps_a, caps_b, ids):
    return differ_status([q for q in ids if caps_a[q] != caps_b[q]])


def who(names):
    return 'A and B have' if len(names) == 2 else '%s has' % names[0]


def check_hash(a, b, key):
    x, y = measure.stored(a, key), measure.stored(b, key)
    if x is None or y is None:
        return 'unverified', '(%s no %s)' % (who([n for n, v in (('A', x), ('B', y)) if v is None]), key)
    return ('ok', '') if x == y else ('MISMATCH', '')


def query_store_sha(result):
    return (((result.get('offline') or {}).get('stores') or {}).get('query') or {}).get('data_sha256')


def no_query_store(name, result):
    if measure.stored(result, 'method') == 'lexical':
        return '%s is lexical-only (no query store)' % name
    return '%s has no query store data_sha256' % name


def check_query_vectors(a, b):
    """Both runs used the same query vectors (data_sha256 of the query store)."""
    x, y = query_store_sha(a), query_store_sha(b)
    if x is None or y is None:
        why = [no_query_store(n, r) for n, r, v in (('A', a, x), ('B', b, y)) if v is None]
        return 'unverified', '(%s)' % '; '.join(why)
    return ('ok', '') if x == y else ('MISMATCH', '')


def check_file_hash(a, b, key, value):
    """Each run's stored hash equals the --queries file's; a run without it leaves the check unverified."""
    got = [(n, measure.stored(r, key)) for n, r in (('A', a), ('B', b))]
    bad = [n for n, v in got if v is not None and v != value]
    if bad:
        return 'MISMATCH', 'runs=%s' % ','.join(bad)
    missing = [n for n, v in got if v is None]
    return ('unverified', '(%s no %s)' % (who(missing), key)) if missing else ('ok', '')


def check_relevant(ra, rb, ids):
    """Every query's relevant-id set (keys of relevant_ranks) is the same in both runs."""
    return differ_status([q for q in ids if relevant(ra[q]) != relevant(rb[q])])


def check_file(ra, rb, ids, judged):
    """Every query's relevant-id set in both runs is the --queries file's, and the file has no other query."""
    differ = [q for q in ids if q not in judged or not relevant(ra[q]) == relevant(rb[q]) == judged[q][0]]
    return differ_status(sorted(differ + [q for q in judged if q not in ra and q not in rb]))


def run_checks(a, b, ra, rb, caps_a, caps_b, ids, qf=None):
    checks = [('query_ids',) + check_ids(ra, rb),
              ('cap',) + check_caps(caps_a, caps_b, ids),
              ('relevant_ids',) + check_relevant(ra, rb, ids),
              ('judgments',) + check_hash(a, b, 'judgments_sha256'),
              ('candidates',) + check_hash(a, b, 'candidates_sha256'),
              ('queries',) + check_hash(a, b, 'queries_sha256'),
              ('query_vectors',) + check_query_vectors(a, b)]
    if qf is not None:
        checks += [('queries_file',) + check_file(ra, rb, ids, qf.judgments),
                   ('queries_file_sha256',) + check_file_hash(a, b, 'queries_sha256', qf.sha256),
                   ('queries_file_judgments',) + check_file_hash(a, b, 'judgments_sha256', qf.judgments_sha256)]
    return checks


def identical(ra, rb, ids):
    """Queries whose ordered returned lists are equal in full and in the top 10, those that differ in
    full, and how many of those differ in length."""
    full = [q for q in ids if ra[q]['returned'] == rb[q]['returned']]
    top10 = [q for q in ids if ra[q]['returned'][:10] == rb[q]['returned'][:10]]
    same = set(full)
    differ = [q for q in ids if q not in same]
    lengths = sum(len(ra[q]['returned']) != len(rb[q]['returned']) for q in differ)
    return full, top10, differ, lengths


# ---------- metrics ----------
def pair_rows(ra, rb, caps_a, caps_b, ids):
    """(query id, category, metrics A, metrics B) for the queries with relevant ids in both runs."""
    rows = []
    for q in ids:
        deep = measure.depth_allowed(ra[q], caps_a[q]) and measure.depth_allowed(rb[q], caps_b[q])
        ma, mb = query_metrics(ra[q], deep), query_metrics(rb[q], deep)
        if ma is not None and mb is not None:
            rows.append((q, ra[q].get('category', ''), ma, mb))
    return rows


def pairs(rows, metric):
    out = [(ma.get(metric), mb.get(metric)) for _, _, ma, mb in rows]
    return [(x, y) for x, y in out if x is not None and y is not None]


def sign(x, y, metric):
    """+1 when B is better, -1 when worse, 0 when the same."""
    d = (x - y) if metric in LOWER_IS_BETTER else (y - x)
    return (d > 0) - (d < 0)


def summary(rows, metric):
    ps = pairs(rows, metric)
    n = len(ps)
    signs = [sign(x, y, metric) for x, y in ps]
    out = {'n': n, 'mean_a': math.fsum(x for x, _ in ps) / n if n else None,
           'mean_b': math.fsum(y for _, y in ps) / n if n else None,
           'diff': math.fsum(y - x for x, y in ps) / n if n else None,
           'better': signs.count(1), 'same': signs.count(0), 'worse': signs.count(-1)}
    if metric == 'first_relevant_rank':
        found = [(ma[metric] is not None, mb[metric] is not None) for _, _, ma, mb in rows]
        out.update(found_only_a=found.count((True, False)), found_only_b=found.count((False, True)),
                   found_neither=found.count((False, False)))
    return out


def bootstrap_ci(diffs, resamples=RESAMPLES, seed=SEED):
    """95% percentile interval of the mean of diffs over resampled queries; None when empty."""
    if not diffs:
        return None
    rng, n = random.Random(seed), len(diffs)
    means = sorted(math.fsum(rng.choices(diffs, k=n)) / n for _ in range(resamples))
    return means[int(0.025 * resamples)], means[math.ceil(0.975 * resamples) - 1]


def sign_test(better, worse):
    """Exact two-sided binomial p-value of better vs worse (ties already dropped)."""
    n = better + worse
    if n == 0:
        return 1.0
    tail = sum(math.comb(n, i) for i in range(min(better, worse) + 1))
    return min(1.0, 2 * tail / 2 ** n)


def only_in_x(rx, ry, q):
    other = set(ry[q]['returned'])
    return [pid for pid in rx[q]['returned'][:10] if pid not in other]


def novel_at_10(rx, ry, ids):
    """Without --queries: top-10 ids of run x that are nowhere in run y's list for the query, as
    (novel, known relevant in either run, not known relevant)."""
    novel = known = 0
    for q in ids:
        rel = relevant(rx[q]) | relevant(ry[q])
        found = only_in_x(rx, ry, q)
        novel += len(found)
        known += sum(pid in rel for pid in found)
    return novel, known, novel - known


def labels_at_10(r, qs, labels):
    """Label counts of run r's top-10 slots over queries qs, from the --queries file's labels."""
    return measure.add_counts(measure.label_counts(r[q]['returned'][:10], labels.get(q, {})) for q in qs)


def only_in_this_run(rx, ry, ids, labels):
    """Label counts of run x's top-10 pages that are nowhere in run y's list for the query."""
    return measure.add_counts(measure.label_counts(only_in_x(rx, ry, q), labels.get(q, {})) for q in ids)


def false_hits_at_10(rec, neg):
    return sum(pid in neg for pid in rec['returned'][:10])


def unjudged(ra, rb, ids, labels):
    """Per query, the pages of both top 10s in the unjudged state (neither relevant, partial nor not),
    sorted by page id (the order says nothing about run or rank); queries with none are left out."""
    out = []
    for q in ids:
        found = sorted(set(ra[q]['returned'][:10] + rb[q]['returned'][:10]) - set(labels.get(q, {})))
        if found:
            out.append({'query_id': q, 'page_ids': found})
    return out


def write_unjudged(path, items):
    """Mode 600, atomic; refused through a symbolic link or inside a git work tree."""
    export_pages.refuse_unsafe_outputs([path])
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    vectors.write_atomic(path, (json.dumps(items, indent=2) + '\n').encode('utf-8'))


# ---------- output ----------
def num(x, fmt='%.4f'):
    return '-' if x is None else fmt % x


def summary_line(group, s, rows=None, metric=None):
    line = '  %-20s n=%d mean_a=%s mean_b=%s diff=%s better=%d same=%d worse=%d' % (
        group, s['n'], num(s['mean_a']), num(s['mean_b']), num(s['diff'], '%+.4f'),
        s['better'], s['same'], s['worse'])
    if 'found_only_a' in s:
        line += ' found_only_a=%d found_only_b=%d found_neither=%d' % (
            s['found_only_a'], s['found_only_b'], s['found_neither'])
    if rows is not None:
        ci = bootstrap_ci([y - x for x, y in pairs(rows, metric)])
        line += ' ci95=[%s,%s] sign_p=%.4f' % (num(ci and ci[0], '%+.4f'), num(ci and ci[1], '%+.4f'),
                                               sign_test(s['better'], s['worse']))
    return line


def metric_lines(rows):
    cats = sorted({c for _, c, _, _ in rows})
    lines = []
    for metric in METRICS:
        lines.append('metric %s%s' % (SHOWN.get(metric, metric), ' (lower is better; n = queries found by both)'
                                      if metric in LOWER_IS_BETTER else ''))
        lines += [RECALL_NOTE] if metric == 'recall_at_100' else []
        lines.append(summary_line('overall', summary(rows, metric), rows, metric))
        for c in cats:
            lines.append(summary_line(c, summary([r for r in rows if r[1] == c], metric)))
    return lines


def table_lines(ra, rb, ids):
    lines = ['first relevant rank by query (%s)' % ', '.join(TABLE_CATEGORIES)]
    picked = [q for q in ids if any(t in ra[q].get('category', '') for t in TABLE_CATEGORIES)]
    for q in sorted(picked, key=lambda q: (ra[q].get('category', ''), q)):
        lines.append('  %-28s %-18s a=%s b=%s' % (q, ra[q].get('category', ''),
                                                 num(first_rank(ra[q]), '%d'), num(first_rank(rb[q]), '%d')))
    return lines


def novel_lines(ra, rb, ids):
    lines = []
    for name, x, y in (('A', ra, rb), ('B', rb, ra)):
        novel, known, rest = novel_at_10(x, y, ids)
        lines.append('novel_at_10 %s: %d known_relevant=%d not_known_relevant=%d' % (name, novel, known, rest))
    return lines + [NEGATIVES_NOTE, POOLING_NOTE]


def category_groups(ra, ids):
    cats = sorted({ra[q].get('category', '') for q in ids})
    return [('overall', ids)] + [(c, [q for q in ids if ra[q].get('category', '') == c]) for c in cats]


def label_lines(ra, rb, ids, qf):
    """Top-10 label counts per run (every related query), only_in_this_run, and the unjudged warnings."""
    lines = ['labels_at_10 (top-10 slots by label from the --queries file; every related query)']
    for group, qs in category_groups(ra, ids):
        a, b = (measure.counts_text(labels_at_10(r, qs, qf.labels)) for r in (ra, rb))
        lines.append('  %-20s n=%d a: %s b: %s' % (group, len(qs), a, b))
    for name, x, y in (('A', ra, rb), ('B', rb, ra)):
        counts = only_in_this_run(x, y, ids, qf.labels)
        lines.append('only_in_this_run %s: %d %s' % (name, sum(counts.values()), measure.counts_text(counts)))
    return lines + unjudged_warnings(ra, rb, ids, qf) + [LABELS_NOTE]


def unjudged_warnings(ra, rb, ids, qf):
    """A warning per run with more than UNJUDGED_PERCENT unjudged top-10 slots (queries with relevant ids)."""
    answered = [q for q in ids if qf.judgments.get(q, (set(), set()))[0]]
    lines = []
    for name, r in (('A', ra), ('B', rb)):
        counts = labels_at_10(r, answered, qf.labels)
        total = sum(counts.values())
        if counts['unjudged'] * 100 > total * UNJUDGED_PERCENT:
            lines.append('warning: run %s has %.1f%% unjudged top-10 slots (queries with relevant ids); '
                         'its precision is a lower bound' % (name, 100 * counts['unjudged'] / total))
    return lines


def identical_lines(ra, rb, ids, expect):
    full, top10, differ, lengths = identical(ra, rb, ids)
    lines = ['identical returned lists: full=%d top10=%d of %d' % (len(full), len(top10), len(ids))]
    if expect:
        lines.append('differing queries: %d ids=%s different_length=%d'
                     % (len(differ), ','.join(differ) or '-', lengths))
    return lines, differ


def false_hit_lines(ra, rb, ids, judged):
    lines = ['false_hits_at_10 (top-10 pages the --queries file marks irrelevant; every related query)']
    for group, qs in category_groups(ra, ids):
        neg = {q: judged.get(q, (set(), set()))[1] for q in qs}
        lines.append('  %-20s n=%d a=%d b=%d' % (group, len(qs), sum(false_hits_at_10(ra[q], neg[q]) for q in qs),
                                                 sum(false_hits_at_10(rb[q], neg[q]) for q in qs)))
    return lines


def compare(a, b, allow_mismatch=False, qf=None, expect_identical=False, emit=None):
    """Return (lines, errors): errors are the reasons to exit non-zero (none means success).
    qf is the --queries file (measure.QueriesFile) or None; emit needs it."""
    ra, rb = related(a), related(b)
    ids = sorted(set(ra) & set(rb))
    caps_a = {q: effective_cap(ra[q], a) for q in ids}
    caps_b = {q: effective_cap(rb[q], b) for q in ids}
    checks = run_checks(a, b, ra, rb, caps_a, caps_b, ids, qf)
    lines = [('check %s: %s %s' % c).rstrip() for c in checks]
    last = 'unverified checks: %d' % sum(status == 'unverified' for _, status, _ in checks)
    if any(status == 'MISMATCH' for _, status, _ in checks) and not allow_mismatch:
        return lines + [last], ['the runs do not match; pass --allow-mismatch to compare anyway']
    same, differ = identical_lines(ra, rb, ids, expect_identical)
    rows = pair_rows(ra, rb, caps_a, caps_b, ids)
    lines += same + metric_lines(rows) + table_lines(ra, rb, ids)
    if qf is not None:
        lines += false_hit_lines(ra, rb, ids, qf.judgments) + label_lines(ra, rb, ids, qf)
    else:
        lines += novel_lines(ra, rb, ids)
    if emit:
        items = unjudged(ra, rb, ids, qf.labels)
        write_unjudged(emit, items)
        lines.append('unjudged written: queries=%d pairs=%d' % (len(items), sum(len(i['page_ids']) for i in items)))
    errors = ['%d related queries returned different lists' % len(differ)] if expect_identical and differ else []
    return lines + [last], errors


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument('a', help='run file A (the baseline)')
    p.add_argument('b', help='run file B')
    p.add_argument('--allow-mismatch', action='store_true', help='compare even when a check fails')
    p.add_argument('--expect-identical', action='store_true',
                   help='exit non-zero unless every related query returned the same ordered list in both runs')
    p.add_argument('--queries', metavar='QUERIES.json', help='the queries file the runs were made from')
    p.add_argument('--emit-unjudged', metavar='OUT.json',
                   help='with --queries: write the top-10 page ids per query in the unjudged state '
                        '(mode 600, outside any git work tree)')
    args = p.parse_args(argv)
    if args.emit_unjudged and not args.queries:
        p.error('--emit-unjudged needs --queries (partial and not pages are never sent for judging again)')
    if args.emit_unjudged:
        export_pages.refuse_unsafe_outputs([args.emit_unjudged])
    qf = measure.load_judgments(args.queries) if args.queries else None
    lines, errors = compare(measure.load_run(args.a), measure.load_run(args.b), args.allow_mismatch, qf,
                            args.expect_identical, args.emit_unjudged)
    print('\n'.join(lines))
    for e in errors:
        print('error: %s' % e, file=sys.stderr)
    if errors:
        sys.exit(1)


if __name__ == '__main__':
    main()
