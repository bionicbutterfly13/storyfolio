#!/usr/bin/env python3
"""Rank journal pages for a query from stored vectors (offline).

Standard library only. Vectors are L2-normalized, so the dot product is the cosine similarity.
Stores are (meta, data) tuples as returned by vectors.load_store. Scores and ids only, no text.
"""
import heapq
import math

AGGS = {'max': 1, 'top2': 2, 'top3': 3, 'top2z': 2, 'top3z': 3}
ZERO_PAD = ('top2z', 'top3z')  # missing passages count as 0: always divide by 2 or 3
WEIGHT_MIN, WEIGHT_MAX = 1e-6, 1e6
K_MAX = 1e6


def weight_ok(w):
    return isinstance(w, (int, float)) and WEIGHT_MIN <= w <= WEIGHT_MAX  # also false for nan


def k_ok(k):
    return isinstance(k, (int, float)) and 0 <= k <= K_MAX


def dot(a, b):
    return math.sumprod(a, b)


def _row(data, dim, i):
    return data[i * dim:(i + 1) * dim]


def page_scores(query_vec, page_store):
    meta, data = page_store
    dim = meta['dim']
    return {pid: dot(query_vec, _row(data, dim, i)) for i, pid in enumerate(meta['ids'])}


class Passages:
    """A passage store with its ids parsed once: page id and passage index per row."""

    def __init__(self, store):
        self.meta, self.data = store
        self.dim = self.meta['dim']
        self.pages = []
        self.index = []
        for sid in self.meta['ids']:
            page, _, i = sid.rpartition('#')
            if not page or not i.isdigit():
                raise ValueError('bad passage id %r' % sid)
            self.pages.append(page)
            self.index.append(int(i))


def prepare_passages(store):
    return store if isinstance(store, Passages) else Passages(store)


def _aggregate(found, agg):
    found.sort(key=lambda t: (-t[0], t[1]))
    n = AGGS[agg]
    best = found[:n]
    return sum(s for s, _ in best) / (n if agg in ZERO_PAD else len(best)), found[0][1]


def passage_page_scores(query_vec, passage_store, agg='max'):
    if agg not in AGGS:
        raise ValueError('agg must be one of %s, got %r' % (', '.join(AGGS), agg))
    ps = prepare_passages(passage_store)
    by_page = {}
    for row, page in enumerate(ps.pages):
        score = dot(query_vec, _row(ps.data, ps.dim, row))
        by_page.setdefault(page, []).append((score, ps.index[row]))
    return {page: _aggregate(found, agg) for page, found in by_page.items()}


def blend(passage_scores, page_scores, alpha):
    if not (isinstance(alpha, (int, float)) and 0 <= alpha <= 1):  # also false for nan
        raise ValueError('alpha must be a finite number from 0 to 1, got %r' % (alpha,))
    out = {}
    for pid in passage_scores.keys() | page_scores.keys():
        p = passage_scores.get(pid)
        g = page_scores.get(pid)
        if p is None:
            out[pid] = g
        elif g is None:
            out[pid] = p
        else:
            out[pid] = alpha * p + (1 - alpha) * g
    return out


def ranked(scores, pool=None, cap=None):
    items = scores.items() if pool is None else ((k, v) for k, v in scores.items() if k in pool)
    key = lambda kv: (-kv[1], kv[0])
    if cap is None:
        return sorted(items, key=key)
    return heapq.nsmallest(cap, items, key=key)


def rrf(rankings, k=60, weights=None):
    """Reciprocal rank fusion: sum of weight / (k + rank) over the lists that hold the page."""
    weights = [1.0] * len(rankings) if weights is None else weights
    if len(weights) != len(rankings):
        raise ValueError('need one weight per ranking')
    if not all(weight_ok(w) for w in weights):
        raise ValueError('weights must be from %g to %g' % (WEIGHT_MIN, WEIGHT_MAX))
    if not k_ok(k):
        raise ValueError('k must be from 0 to %g' % K_MAX)
    out = {}
    for ids, weight in zip(rankings, weights):
        for rank_, pid in enumerate(ids, 1):
            out[pid] = out.get(pid, 0.0) + weight / (k + rank_)
    return out
