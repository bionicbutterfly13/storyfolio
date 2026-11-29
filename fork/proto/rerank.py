#!/usr/bin/env python3
"""Cross-encoder rerank of a page ranking: evidence text per page, a private score cache, the reordering.

Standard library only. Query and page text are private: the cache holds hashes and numbers only, and
errors carry ids, counts and codes, never text.
"""
import errno
import fcntl
import hashlib
import json
import math
import os

import embed_texts
import tei
from export_pages import refuse_unsafe_outputs

WINDOWS = (0, 1, 2)


# ---------- passages ----------
def load_passages(path, store_ids):
    """Passage ids and texts of a passages JSONL file that must hold the store's ids in the store's order."""
    with open(path, 'rb') as f:
        raw = f.read()
    try:
        ids, texts = embed_texts.parse_passages(raw)
    except ValueError as e:
        raise SystemExit('the --passages file: %s' % e) from None
    if ids != list(store_ids):
        shorter = min(len(ids), len(store_ids)) + 1
        first = next((n for n, (a, b) in enumerate(zip(ids, store_ids), 1) if a != b), shorter)
        raise SystemExit('the --passages file does not match the --passage-store (%d and %d passages, first '
                         'difference at row %d); use the passages file the store was embedded from'
                         % (len(ids), len(store_ids), first))
    return ids, texts


class Evidence:
    """The reranker's text for a page: its chosen passage and `window` neighbours on each side, from that page
    only, joined in page order with a single space."""

    def __init__(self, ids, texts, window=1):
        if window not in WINDOWS:
            raise ValueError('window must be one of %s' % ', '.join(map(str, WINDOWS)))
        self.window = window
        by_page = {}
        for sid, text in zip(ids, texts):
            page, _, i = sid.rpartition('#')
            if not page or not i.isdigit():
                raise ValueError('bad passage id %r' % sid)
            by_page.setdefault(page, []).append((int(i), text))
        self.pages = {page: sorted(rows) for page, rows in by_page.items()}

    def text(self, page, best_i):
        rows = self.pages.get(page, [])
        pos = next((n for n, (i, _) in enumerate(rows) if i == best_i), None)
        if pos is None:
            raise ValueError('page %s has no passage %r' % (page, best_i))
        return ' '.join(t for _, t in rows[max(0, pos - self.window):pos + self.window + 1])


# ---------- cache ----------
def cache_key(model_id, query, text):
    """sha256 over the three fields, each prefixed with its byte length so no two triples can collide."""
    h = hashlib.sha256()
    for field in (model_id, query, text):
        raw = field.encode('utf-8')
        h.update(b'%d:' % len(raw))
        h.update(raw)
    return h.hexdigest()


def _entry(line):
    """(key, score) of a cache line, or None when it is not one."""
    try:
        obj = json.loads(line)
    except (UnicodeDecodeError, ValueError):
        return None
    if not isinstance(obj, dict) or not isinstance(obj.get('k'), str) or len(obj['k']) != 64:
        return None
    s = obj.get('s')
    if isinstance(s, bool) or not isinstance(s, (int, float)) or not math.isfinite(s):
        return None
    return obj['k'], float(s)


def parse_cache(raw):
    """(key -> score, bytes of complete lines). A last line without its newline (an interrupted write) is
    dropped; any other bad line is refused."""
    end = raw.rfind(b'\n') + 1
    scores = {}
    for n, line in enumerate(raw[:end].split(b'\n')[:-1], 1):
        got = _entry(line)
        if got is None:
            raise SystemExit('the rerank cache line %d is not a cache entry; delete the cache file' % n)
        scores[got[0]] = got[1]
    return scores, end


class ScoreCache:
    """Reranker scores by cache_key in a private JSONL file (mode 600, no symbolic link, outside any git work
    tree), held under an exclusive lock while open. New scores are appended and flushed after every batch."""

    def __init__(self, path):
        refuse_unsafe_outputs([path])
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        try:
            fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
        except OSError as e:
            if e.errno == errno.ELOOP:
                raise SystemExit('refusing to write %s: it is a symbolic link' % path) from None
            raise
        self.f = os.fdopen(fd, 'r+b')
        try:
            os.fchmod(fd, 0o600)
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            self.scores, end = parse_cache(self.f.read())
            self.f.truncate(end)
        except BlockingIOError:
            self.f.close()
            raise SystemExit('another run holds the rerank cache %s; wait for it to finish' % path) from None
        except BaseException:
            self.f.close()
            raise
        self.scored = self.cached = 0

    def add(self, items):
        """Append (key, score) pairs and flush them to disk."""
        self.f.write(b''.join(json.dumps({'k': k, 's': s}).encode('ascii') + b'\n' for k, s in items))
        self.f.flush()
        os.fsync(self.f.fileno())
        self.scores.update(items)

    def close(self):
        self.f.close()


# ---------- scoring ----------
def rerank_page_scores(query, candidates, evidence_texts, model_id, cache, batch, call=tei.rerank_batch):
    """Reranker score per candidate page id (evidence_texts parallel to candidates); pairs already in the cache
    are not sent, the others go to call(query, texts) in batches of at most `batch`."""
    keys = [cache_key(model_id, query, t) for t in evidence_texts]
    todo = {}
    for k, t in zip(keys, evidence_texts):
        if k not in cache.scores:
            todo.setdefault(k, t)
    todo = list(todo.items())
    for n in range(0, len(todo), batch):
        chunk = todo[n:n + batch]
        scores = call(query, [t for _, t in chunk])
        cache.add([(k, s) for (k, _), s in zip(chunk, scores)])
    cache.scored += len(todo)
    cache.cached += len(keys) - len(todo)
    return {pid: cache.scores[k] for pid, k in zip(candidates, keys)}


def min_max(values):
    lo, hi = min(values, default=0.0), max(values, default=0.0)
    return [1.0 if hi == lo else (v - lo) / (hi - lo) for v in values]


def reorder(base, reranked, top, mix):
    """base: (page id, base score) in base order. The first `top` pages are ordered by
    mix * reranker score + (1 - mix) * min-max base score (ties by base rank), then the rest in base order.
    Returns (page id, final score or None, reranker score or None) triples."""
    if not (isinstance(mix, (int, float)) and 0 <= mix <= 1):  # also false for nan
        raise ValueError('mix must be a finite number from 0 to 1, got %r' % (mix,))
    head, tail = base[:top], base[top:]
    norm = min_max([s for _, s in head])
    rows = [(mix * reranked[pid] + (1 - mix) * b, r, pid) for r, ((pid, _), b) in enumerate(zip(head, norm))]
    rows.sort(key=lambda t: (-t[0], t[1]))
    return [(pid, f, reranked[pid]) for f, _, pid in rows] + [(pid, None, None) for pid, _ in tail]
