#!/usr/bin/env python3
"""Shared measurement helpers of run_offline.py, compare_runs.py and summarize_runs.py.

Standard library only. Label states, per-query metrics, run files and the queries file; ids and numbers only.
"""
import collections
import hashlib
import json
import os
import statistics
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'eval'))

import search_eval as ev  # noqa: E402
import vectors  # noqa: E402

RECALL_DEPTH = 100
STATES = ('relevant', 'partial', 'not', 'unjudged')
LABEL_KEYS = ('judged_partial', 'judged_not')
QueriesFile = collections.namedtuple('QueriesFile', 'judgments labels sha256 judgments_sha256')


# ---------- queries file ----------
def sha256_text(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def judgments_sha256(queries):
    rows = sorted(([str(q['id']), sorted({str(r) for r in q['relevant']}),
                    sorted({str(r) for r in q['irrelevant']})] for q in queries), key=lambda r: r[0])
    return sha256_text(json.dumps(rows, separators=(',', ':')))


def judged_keys(raw):
    """Query id -> (judged_partial ids, judged_not ids) of the related queries, from the file's bytes."""
    try:
        data = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, ValueError):
        raise SystemExit('the --queries file is not valid UTF-8 JSON') from None
    items = data.get('queries') if isinstance(data, dict) else data
    out = {}
    for n, item in enumerate(items if isinstance(items, list) else [], 1):
        if not isinstance(item, dict) or item.get('mode') != 'related':
            continue
        sets = []
        for key in LABEL_KEYS:
            ids = item.get(key) or []
            if not isinstance(ids, list):
                raise SystemExit('the --queries file: query %d: %s must be a list of page ids' % (n, key))
            sets.append({str(x) for x in ids})
        out[str(item.get('id'))] = tuple(sets)
    return out


def labels_of(q, partial=(), negative=()):
    """Page id -> state for one query: relevant, partial, or not (judged_not or irrelevant); others unjudged."""
    rel, partial = {str(r) for r in q['relevant']}, set(partial)
    neg = {str(r) for r in q['irrelevant']} | set(negative)
    if rel & partial or rel & neg or partial & neg:
        raise ValueError('a page is in more than one of relevant, judged_partial and judged_not/irrelevant')
    return {**dict.fromkeys(neg, 'not'), **dict.fromkeys(partial, 'partial'), **dict.fromkeys(rel, 'relevant')}


def read_queries(path):
    """(related queries as the harness reads them, the file's sha256, query id -> page labels).
    The bytes are read once for the sha256 and the judged_* keys the harness drops, and hashed again
    after the harness read, so all three describe one file."""
    with open(path, 'rb') as f:
        raw = f.read()
    sha = hashlib.sha256(raw).hexdigest()
    extra = judged_keys(raw)
    queries = [q for q in ev.load_queries(path) if q['mode'] == 'related']
    if vectors.sha256_file(path) != sha:
        raise SystemExit('the --queries file changed while it was read; run again')
    labels = {}
    for n, q in enumerate(queries, 1):
        try:
            labels[str(q['id'])] = labels_of(q, *extra.get(str(q['id']), ((), ())))
        except ValueError as e:
            raise SystemExit('the --queries file: related query %d: %s' % (n, e)) from None
    return queries, sha, labels


def load_judgments(path):
    """The --queries file as a QueriesFile: id -> (relevant ids, irrelevant ids), id -> page labels,
    its sha256 and its judgments_sha256 (computed as run_offline.py records it)."""
    try:
        items, sha, labels = read_queries(path)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        raise SystemExit('error: cannot read the queries file (%s)' % type(e).__name__)
    judgments = {str(q['id']): ({str(r) for r in q['relevant']}, {str(r) for r in q['irrelevant']})
                 for q in items}
    return QueriesFile(judgments, labels, sha, judgments_sha256(items))


# ---------- labels ----------
def label_counts(ids, labels):
    out = dict.fromkeys(STATES, 0)
    for pid in ids:
        out[labels.get(pid, 'unjudged')] += 1
    return out


def add_counts(many):
    out = dict.fromkeys(STATES, 0)
    for counts in many:
        for s in STATES:
            out[s] += counts[s]
    return out


def judged_share(counts):
    """Share of slots that are judged (not unjudged); None when there are no slots."""
    total = sum(counts.values())
    return (total - counts['unjudged']) / total if total else None


def counts_text(counts):
    return ' '.join('%s=%d' % (s, counts[s]) for s in STATES)


# ---------- run files ----------
def load_run(path):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise SystemExit('error: cannot read a run file (%s)' % type(e).__name__)


def related(result):
    return {str(r['id']): r for r in result['queries'] if r.get('mode') == 'related'}


def stored(result, key):
    return (result.get('offline') or {}).get(key)


def effective_cap(rec, result):
    if rec.get('cap') is not None:
        return rec['cap']
    if rec.get('capped'):
        return len(rec['returned'])
    return result.get('cap')


# ---------- metrics ----------
def relevant(rec):
    return set(rec.get('relevant_ranks') or {})


def first_rank(rec):
    rel = relevant(rec)
    return next((i for i, pid in enumerate(rec['returned'], 1) if pid in rel), None)


def depth_ok(cap, capped, complete=None):
    """recall at 100 is only meaningful when the cap is at least 100 or the ranking was not cut: complete
    (every scored candidate returned) when the run records it, else not capped."""
    if cap is not None and cap >= RECALL_DEPTH:
        return True
    return complete if complete is not None else not capped


def depth_allowed(rec, cap):
    return depth_ok(cap, rec.get('capped', True), rec.get('complete'))


def query_metrics(rec, with_depth):
    """Metrics of one query from returned and relevant_ranks; None for a query without relevant ids."""
    rel, ids = relevant(rec), rec['returned']
    if not rel:
        return None
    first = first_rank(rec)
    m = {'recall_at_10': len(rel & set(ids[:10])) / len(rel), 'precision_at_5': len(rel & set(ids[:5])) / 5,
         'mrr': 1 / first if first else 0.0, 'first_relevant_rank': first}
    if with_depth:
        m['recall_at_100'] = len(rel & set(ids[:RECALL_DEPTH])) / len(rel)
    return m


def spread(values):
    values = list(values)
    if not values:
        return None
    return {'min': min(values), 'median': statistics.median(values), 'max': max(values)}
