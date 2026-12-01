#!/usr/bin/env python3
"""Embed passages or queries with the local embedding server into a vector store. Resumable.

Standard library only. Texts are private: only counts and numbers are printed.
Progress goes to stderr every 20 batches; --out must be outside any git work tree.
One run at a time per --out: the run holds an exclusive lock on <out>.lock.
"""
import argparse
import errno
import fcntl
import hashlib
import json
import os
import sys
import time

import tei
import vectors
from export_pages import refuse_unsafe_outputs


# ---------- input ----------
def parse_passages(raw):
    """Passage ids and texts from the bytes of a JSONL file (lines end at '\\n' only)."""
    ids, texts = [], []
    try:
        lines = raw.decode('utf-8').split('\n')
    except UnicodeDecodeError:
        raise ValueError('input is not valid UTF-8') from None
    for n, line in enumerate(lines, 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
            ids.append('%s#%s' % (obj['page_id'], obj['i']))
            texts.append(obj['text'])
        except (json.JSONDecodeError, KeyError, TypeError):
            raise ValueError('line %d: not a passage record' % n) from None
    return ids, texts


def parse_queries(raw):
    try:
        obj = json.loads(raw.decode('utf-8'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ValueError('queries file is not valid JSON') from None
    items = obj.get('queries') if isinstance(obj, dict) else obj
    if not isinstance(items, list):
        raise ValueError('queries file has no list of queries')
    ids, texts = [], []
    for n, item in enumerate(items, 1):
        if not isinstance(item, dict):
            raise ValueError('query %d: not an object' % n)
        if item.get('mode') != 'related':
            continue
        if 'id' not in item or 'query' not in item:
            raise ValueError('query %d: missing id or query' % n)
        ids.append(str(item['id']))
        texts.append(item['query'])
    return ids, texts


def check_rows(ids, texts):
    if not ids:
        raise ValueError('no rows to embed')
    seen = set()
    for n, (i, t) in enumerate(zip(ids, texts), 1):
        if not isinstance(t, str) or not t.strip():
            raise ValueError('row %d: empty or non-string text' % n)
        if i in seen:
            raise ValueError('row %d: duplicate id %s' % (n, i))
        seen.add(i)


# ---------- state ----------
def same_source(meta, sha, model_id, prefix, kind):
    extra = meta.get('extra', {})
    return (meta.get('source_sha256') == sha and meta.get('model_id') == model_id
            and extra.get('prefix') == prefix and extra.get('kind') == kind)


def is_up_to_date(out, count, sha, model_id, prefix, kind):
    try:
        meta, _ = vectors.load_store(out)
    except (OSError, ValueError, KeyError, json.JSONDecodeError):
        return False
    return meta['count'] == count and same_source(meta, sha, model_id, prefix, kind)


def read_part_meta(part_json):
    try:
        with open(part_json, encoding='utf-8') as f:
            return json.load(f)
    except (OSError, json.JSONDecodeError):
        return None


def resume_rows(part_data, part_json, sha, model_id, prefix, kind, total):
    """Rows already embedded in a matching part file; truncates a partial trailing row."""
    pm = read_part_meta(part_json)
    if not pm or not os.path.exists(part_data) or not same_source(
            {'source_sha256': pm.get('source_sha256'), 'model_id': pm.get('model_id'),
             'extra': {'prefix': pm.get('prefix'), 'kind': pm.get('kind')}}, sha, model_id, prefix, kind):
        return 0, None
    dim = pm.get('dim')
    if not isinstance(dim, int) or dim <= 0:
        return 0, None
    size = os.path.getsize(part_data)
    done = size // (dim * 4)
    if done > total:
        return 0, None
    if size != done * dim * 4:
        truncate_nofollow(part_data, done * dim * 4)
    return done, dim


def open_nofollow(path, flags):
    """os.open with O_NOFOLLOW, mode 600 when created; a symbolic link is refused, and so is a path the output
    guard refuses."""
    try:
        refuse_unsafe_outputs([path])
    except SystemExit as e:                 # this helper reports refusals as ValueError, as it always did
        raise ValueError(str(e)) from None
    try:
        fd = os.open(path, flags | os.O_NOFOLLOW, 0o600)
    except OSError as e:
        if e.errno == errno.ELOOP:
            raise ValueError('refusing to write %s: it is a symbolic link' % path) from None
        raise
    return fd


def truncate_nofollow(path, size):
    fd = open_nofollow(path, os.O_WRONLY)
    try:
        os.ftruncate(fd, size)
    finally:
        os.close(fd)


def open_append(path, truncate):
    fd = open_nofollow(path, os.O_WRONLY | os.O_CREAT | (os.O_TRUNC if truncate else os.O_APPEND))
    os.fchmod(fd, 0o600)
    return os.fdopen(fd, 'ab')


def output_paths(out):
    return vectors.store_paths(out) + [out + '.f32.part', out + '.part.json', out + '.lock']


def take_lock(path):
    """Exclusive non-blocking lock on path, held until the returned descriptor is closed."""
    fd = open_nofollow(path, os.O_WRONLY | os.O_CREAT)
    try:
        os.fchmod(fd, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise ValueError('another embed_texts.py run holds %s; wait for it to finish' % path) from None
    return fd


def remove_parts(*paths):
    for path in paths:
        if os.path.lexists(path):
            os.unlink(path)


def progress(done, total, started_rows, started):
    secs = max(time.monotonic() - started, 1e-9)
    rate = (done - started_rows) / secs
    eta = (total - done) / rate / 60 if rate > 0 else 0.0
    print('progress: %d/%d rows, %.1f rows/s, eta %.1f min' % (done, total, rate, eta), file=sys.stderr)


# ---------- run ----------
def run(args):
    """Guard every output path, then embed while holding <out>.lock.

    The lock file is never deleted: deleting it would let a run that had already opened it
    hold a lock on a file nobody else can see.
    """
    refuse_unsafe_outputs(output_paths(args.out))
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    lock = take_lock(args.out + '.lock')
    try:
        embed(args)
    finally:
        os.close(lock)


def embed(args):
    with open(args.input, 'rb') as f:
        raw = f.read()
    ids, texts = (parse_passages if args.kind == 'passages' else parse_queries)(raw)
    check_rows(ids, texts)
    total = len(ids)
    sha = hashlib.sha256(raw).hexdigest()
    server = tei.info(args.container)
    model_id = server.get('model_id')
    batch = max(1, min(args.batch, int(server.get('max_client_batch_size') or args.batch)))
    if is_up_to_date(args.out, total, sha, model_id, args.prefix, args.kind):
        print('up to date: %d rows' % total)
        return
    part_data, part_json = args.out + '.f32.part', args.out + '.part.json'
    done, dim = resume_rows(part_data, part_json, sha, model_id, args.prefix, args.kind, total)
    start_rows, started, n_batches = done, time.monotonic(), 0
    with open_append(part_data, truncate=(dim is None)) as f:
        while done < total:
            chunk = [args.prefix + t for t in texts[done:done + batch]]
            rows = tei.embed_batch(chunk, container=args.container)
            if dim is None:
                dim = len(rows[0])
                vectors.write_atomic(part_json, (json.dumps({
                    'source_sha256': sha, 'dim': dim, 'model_id': model_id,
                    'prefix': args.prefix, 'kind': args.kind}) + '\n').encode('utf-8'))
            if len(rows[0]) != dim:
                raise RuntimeError('embedding dimension changed mid-run')
            f.write(vectors.to_le_bytes(vectors.pack(rows)))
            f.flush()
            os.fsync(f.fileno())
            done += len(rows)
            n_batches += 1
            if n_batches % 20 == 0:
                progress(done, total, start_rows, started)
    progress(done, total, start_rows, started)
    if tei.info(args.container).get('model_id') != model_id:
        raise RuntimeError('the embedding server\'s model changed during the run; nothing published, '
                           'part files kept (a rerun starts over with the new model)')
    with open(part_data, 'rb') as f:
        raw = f.read()
    if not vectors.data_finite(vectors.from_le_bytes(raw)):
        remove_parts(part_data, part_json)
        raise RuntimeError('the part file has non-finite values; part files deleted, run again')
    # Meta first, then the data: a crash in between leaves a sha mismatch that load_store refuses,
    # and the finished part file is still there, so a rerun publishes without embedding again.
    data_sha = hashlib.sha256(raw).hexdigest()
    vectors.write_meta(args.out, vectors.make_meta(
        ids, dim, model_id, sha, {'prefix': args.prefix, 'kind': args.kind}, data_sha))
    refuse_unsafe_outputs([args.out + '.f32'])
    os.replace(part_data, args.out + '.f32')
    os.unlink(part_json)
    print('rows: %d' % total)
    print('dim: %d' % dim)
    print('model_id: %s' % model_id)
    print('seconds: %.1f' % (time.monotonic() - started))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--kind', required=True, choices=('passages', 'queries'))
    ap.add_argument('--input', required=True)
    ap.add_argument('--out', required=True, help='store prefix (outside any git work tree)')
    ap.add_argument('--prefix', default='', help='string prepended to every text before embedding')
    ap.add_argument('--batch', type=int, default=32)
    ap.add_argument('--container', default=tei.CONTAINER)
    args = ap.parse_args(argv)
    try:
        run(args)
    except KeyboardInterrupt:
        print('interrupted; part files kept for resume', file=sys.stderr)
        sys.exit(130)
    except (ValueError, RuntimeError, OSError) as e:
        raise SystemExit('error: %s' % e if not isinstance(e, OSError) else 'error: %s' % type(e).__name__)


if __name__ == '__main__':
    main()
