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

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'eval'))

import export_pages  # noqa: E402
import search_eval as ev  # noqa: E402
import vectors  # noqa: E402

DEPTH = 100
METRICS = ('recall_at_10', 'precision_at_5', 'mrr', 'recall_at_100', 'first_relevant_rank')
LOWER_IS_BETTER = ('first_relevant_rank',)
TABLE_CATEGORIES = ('known-item', 'late-page', 'multi-entry')
RESAMPLES = 10000
SEED = 12345
POOLING_NOTE = ('note: novel = in one run\'s top 10 but nowhere in the other run\'s list; pages without a '
                'judgment count as not relevant, so a run that finds new pages can score lower (pooling bias)')
NEGATIVES_NOTE = 'note: explicit negatives cannot be separated without --queries'


# ---------- input ----------
def load(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise SystemExit('error: cannot read a run file (%s)' % type(e).__name__)


def load_judgments(path):
    """Related queries of the --queries file, read by the harness: id -> (relevant ids, irrelevant ids)."""
    try:
        items = ev.load_queries(path)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        raise SystemExit('error: cannot read the queries file (%s)' % type(e).__name__)
    return {str(q['id']): ({str(r) for r in q['relevant']}, {str(r) for r in q['irrelevant']})
            for q in items if q['mode'] == 'related'}


def related(result):
    return {str(r['id']): r for r in result['queries'] if r.get('mode') == 'related'}


def effective_cap(rec, result):
    if rec.get('cap') is not None:
        return rec['cap']
    if rec.get('capped'):
        return len(rec['returned'])
    return result.get('cap')


def relevant(rec):
    return set(rec.get('relevant_ranks') or {})


def judgments_of(q, ra, rb, judged):
    """(known relevant ids, explicit irrelevant ids) of query q; irrelevant is empty without --queries."""
    rel, neg = (judged or {}).get(q, (set(), set()))
    return relevant(ra[q]) | relevant(rb[q]) | rel, neg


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


def check_hash(a, b, key):
    x, y = (a.get('offline') or {}).get(key), (b.get('offline') or {}).get(key)
    if x is None or y is None:
        who = 'A and B have' if x is None and y is None else 'A has' if x is None else 'B has'
        return 'unverified', '(%s no %s)' % (who, key)
    return ('ok', '') if x == y else ('MISMATCH', '')


def check_relevant(ra, rb, ids):
    """Every query's relevant-id set (keys of relevant_ranks) is the same in both runs."""
    return differ_status([q for q in ids if relevant(ra[q]) != relevant(rb[q])])


def check_file(ra, rb, ids, judged):
    """Every query's relevant-id set in both runs is the --queries file's, and the file has no other query."""
    differ = [q for q in ids if q not in judged or not relevant(ra[q]) == relevant(rb[q]) == judged[q][0]]
    return differ_status(sorted(differ + [q for q in judged if q not in ra and q not in rb]))


def run_checks(a, b, ra, rb, caps_a, caps_b, ids, judged=None):
    checks = [('query_ids',) + check_ids(ra, rb),
              ('cap',) + check_caps(caps_a, caps_b, ids),
              ('relevant_ids',) + check_relevant(ra, rb, ids),
              ('judgments',) + check_hash(a, b, 'judgments_sha256'),
              ('candidates',) + check_hash(a, b, 'candidates_sha256'),
              ('queries',) + check_hash(a, b, 'queries_sha256')]
    if judged is not None:
        checks.append(('queries_file',) + check_file(ra, rb, ids, judged))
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
def first_rank(rec):
    rel = relevant(rec)
    return next((i for i, pid in enumerate(rec['returned'], 1) if pid in rel), None)


def depth_allowed(rec, cap):
    """recall at 100 is only meaningful when the cap is at least 100 or the list was not cut."""
    return (cap is not None and cap >= DEPTH) or not rec.get('capped', True)


def query_metrics(rec, with_depth):
    """Metrics of one query from returned and relevant_ranks; None for a query without relevant ids."""
    rel, ids = relevant(rec), rec['returned']
    if not rel:
        return None
    first = first_rank(rec)
    m = {'recall_at_10': len(rel & set(ids[:10])) / len(rel), 'precision_at_5': len(rel & set(ids[:5])) / 5,
         'mrr': 1 / first if first else 0.0, 'first_relevant_rank': first}
    if with_depth:
        m['recall_at_100'] = len(rel & set(ids[:DEPTH])) / len(rel)
    return m


def pair_rows(ra, rb, caps_a, caps_b, ids):
    """(query id, category, metrics A, metrics B) for the queries with relevant ids in both runs."""
    rows = []
    for q in ids:
        deep = depth_allowed(ra[q], caps_a[q]) and depth_allowed(rb[q], caps_b[q])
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


def novel_at_10(rx, ry, ids, judged=None):
    """Top-10 ids of run x that are nowhere in run y's list for the query:
    (novel, known relevant, explicit irrelevant, unjudged). Without judged (no --queries) explicit
    irrelevant is None and the last count holds every novel id not known relevant."""
    novel = known = negative = 0
    for q in ids:
        other = set(ry[q]['returned'])
        rel, neg = judgments_of(q, rx, ry, judged)
        for pid in rx[q]['returned'][:10]:
            if pid not in other:
                novel += 1
                known += pid in rel
                negative += pid not in rel and pid in neg
    return novel, known, negative if judged is not None else None, novel - known - negative


def false_hits_at_10(rec, neg):
    return sum(pid in neg for pid in rec['returned'][:10])


def unjudged(ra, rb, ids, judged=None):
    """Per query, the union of both top 10s that is neither known relevant nor explicitly irrelevant,
    sorted by page id (the order says nothing about run or rank); queries with none are left out."""
    out = []
    for q in ids:
        rel, neg = judgments_of(q, ra, rb, judged)
        found = sorted(set(ra[q]['returned'][:10] + rb[q]['returned'][:10]) - rel - neg)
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
        lines.append('metric %s%s' % (metric, ' (lower is better; n = queries found by both)'
                                      if metric in LOWER_IS_BETTER else ''))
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


def novel_lines(ra, rb, ids, judged=None):
    lines = []
    for name, x, y in (('A', ra, rb), ('B', rb, ra)):
        novel, known, negative, rest = novel_at_10(x, y, ids, judged)
        if judged is None:
            lines.append('novel_at_10 %s: %d known_relevant=%d not_known_relevant=%d' % (name, novel, known, rest))
        else:
            lines.append('novel_at_10 %s: %d known_relevant=%d explicit_irrelevant=%d unjudged=%d'
                         % (name, novel, known, negative, rest))
    return lines + ([NEGATIVES_NOTE] if judged is None else []) + [POOLING_NOTE]


def identical_lines(ra, rb, ids, expect):
    full, top10, differ, lengths = identical(ra, rb, ids)
    lines = ['identical returned lists: full=%d top10=%d of %d' % (len(full), len(top10), len(ids))]
    if expect:
        lines.append('differing queries: %d ids=%s different_length=%d'
                     % (len(differ), ','.join(differ) or '-', lengths))
    return lines, differ


def false_hit_lines(ra, rb, ids, judged):
    lines = ['false_hits_at_10 (top-10 pages the --queries file marks irrelevant; every related query)']
    cats = sorted({ra[q].get('category', '') for q in ids})
    groups = [('overall', ids)] + [(c, [q for q in ids if ra[q].get('category', '') == c]) for c in cats]
    for group, qs in groups:
        neg = {q: judgments_of(q, ra, rb, judged)[1] for q in qs}
        lines.append('  %-20s n=%d a=%d b=%d' % (group, len(qs), sum(false_hits_at_10(ra[q], neg[q]) for q in qs),
                                                 sum(false_hits_at_10(rb[q], neg[q]) for q in qs)))
    return lines


def compare(a, b, allow_mismatch=False, judged=None, expect_identical=False, emit=None):
    """Return (lines, errors): errors are the reasons to exit non-zero (none means success)."""
    ra, rb = related(a), related(b)
    ids = sorted(set(ra) & set(rb))
    caps_a = {q: effective_cap(ra[q], a) for q in ids}
    caps_b = {q: effective_cap(rb[q], b) for q in ids}
    checks = run_checks(a, b, ra, rb, caps_a, caps_b, ids, judged)
    lines = [('check %s: %s %s' % c).rstrip() for c in checks]
    last = 'unverified checks: %d' % sum(status == 'unverified' for _, status, _ in checks)
    if any(status == 'MISMATCH' for _, status, _ in checks) and not allow_mismatch:
        return lines + [last], ['the runs do not match; pass --allow-mismatch to compare anyway']
    same, differ = identical_lines(ra, rb, ids, expect_identical)
    rows = pair_rows(ra, rb, caps_a, caps_b, ids)
    lines += same + metric_lines(rows) + table_lines(ra, rb, ids)
    lines += (false_hit_lines(ra, rb, ids, judged) if judged is not None else []) + novel_lines(ra, rb, ids, judged)
    if emit:
        items = unjudged(ra, rb, ids, judged)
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
                   help='write the unjudged top-10 page ids per query (mode 600, outside any git work tree)')
    args = p.parse_args(argv)
    if args.emit_unjudged:
        export_pages.refuse_unsafe_outputs([args.emit_unjudged])
    judged = load_judgments(args.queries) if args.queries else None
    lines, errors = compare(load(args.a), load(args.b), args.allow_mismatch, judged, args.expect_identical,
                            args.emit_unjudged)
    print('\n'.join(lines))
    for e in errors:
        print('error: %s' % e, file=sys.stderr)
    if errors:
        sys.exit(1)


if __name__ == '__main__':
    main()
