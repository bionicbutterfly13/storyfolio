#!/usr/bin/env python3
"""Client for the local Text Embeddings Inference server, reached through `docker exec curl`.

Standard library only. Texts are private: errors carry counts and exit codes, never text.
"""
import json
import math
import os
import subprocess
import time

import vectors

CONTAINER = os.environ.get('TEI_CONTAINER', 'text-embeddings')
RERANK_CONTAINER = os.environ.get('TEI_RERANK_CONTAINER', 'text-reranker')
PORT = 80


def _curl(container, args, stdin=None, timeout=180):
    cmd = ['docker', 'exec']
    if stdin is not None:
        cmd.append('-i')
    cmd += [container, 'curl', '-sS', '--fail-with-body', '-m', str(timeout)] + args
    try:
        r = subprocess.run(cmd, input=stdin, capture_output=True, text=True, encoding='utf-8')
    except OSError:
        return -1, ''
    return r.returncode, r.stdout


def info(container=CONTAINER, port=PORT):
    code, out = _curl(container, ['http://127.0.0.1:%d/info' % port], timeout=30)
    if code != 0:
        raise RuntimeError('embedding server info failed (curl exit code %d)' % code)
    try:
        obj = json.loads(out)
    except json.JSONDecodeError:
        raise RuntimeError('embedding server info is not valid JSON') from None
    if not isinstance(obj, dict):
        raise RuntimeError('embedding server info is not an object')
    return obj


def _valid(obj, n):
    """Return the vectors if obj is n same-length, non-empty lists of finite float32 values of unit length
    (vectors.unit_length, the tolerance load_store uses); else None."""
    if not isinstance(obj, list) or len(obj) != n:
        return None
    dim = None
    for v in obj:
        if not isinstance(v, list) or not v:
            return None
        if dim is None:
            dim = len(v)
        if len(v) != dim:
            return None
        if not all(vectors.f32_finite(x) for x in v) or not vectors.unit_length(v):
            return None
    return obj


def _post(container, port, path, body, check, timeout, retries, sleep):
    """POST body to path, retrying with backoff until check(parsed JSON) is not None.
    Returns (checked value or None, last curl exit code)."""
    url = 'http://127.0.0.1:%d%s' % (port, path)
    cmd_args = ['-X', 'POST', url, '-H', 'Content-Type: application/json', '--data-binary', '@-']
    code = 0
    for attempt in range(retries + 1):
        if attempt:
            sleep(2 ** attempt)
        code, out = _curl(container, cmd_args, stdin=body, timeout=timeout)
        if code == 0:
            try:
                got = check(json.loads(out))
            except json.JSONDecodeError:
                got = None
            if got is not None:
                return got, code
    return None, code


def embed_batch(texts, container=CONTAINER, port=PORT, timeout=180, retries=3, sleep=time.sleep):
    if not texts:
        return []
    body = json.dumps({'inputs': list(texts), 'truncate': True, 'normalize': True})
    vecs, code = _post(container, port, '/embed', body, lambda obj: _valid(obj, len(texts)), timeout, retries, sleep)
    if vecs is None:
        raise RuntimeError('embedding failed after %d attempts (last curl exit code %d)' % (retries + 1, code))
    return vecs


def _finite(x):
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return False
    try:
        return math.isfinite(float(x))
    except OverflowError:
        return False


def _valid_rerank(obj, n):
    """Scores in input order if obj holds one {index, score} per text, every index once, finite scores; else None."""
    if not isinstance(obj, list) or len(obj) != n:
        return None
    scores = [None] * n
    for item in obj:
        if not isinstance(item, dict):
            return None
        i, s = item.get('index'), item.get('score')
        if isinstance(i, bool) or not isinstance(i, int) or not 0 <= i < n or scores[i] is not None:
            return None
        if not _finite(s):
            return None
        scores[i] = float(s)
    return scores


def rerank_batch(query, texts, container=RERANK_CONTAINER, port=PORT, timeout=180, retries=3, sleep=time.sleep):
    """Reranker scores of (query, text) pairs, in input order. Callers keep a batch within max_client_batch_size."""
    if not texts:
        return []
    body = json.dumps({'query': query, 'texts': list(texts), 'truncate': True})
    scores, code = _post(container, port, '/rerank', body, lambda obj: _valid_rerank(obj, len(texts)),
                         timeout, retries, sleep)
    if scores is None:
        raise RuntimeError('rerank failed after %d attempts (last curl exit code %d)' % (retries + 1, code))
    return scores
