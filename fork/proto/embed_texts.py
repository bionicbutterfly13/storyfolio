#!/usr/bin/env python3
"""Embed passages or queries with the local embedding server into a vector store. Resumable.

Standard library only. Texts are private: only counts and numbers are printed.
Progress goes to stderr every 20 batches; --out must be outside any git work tree.
"""
import argparse
import json
import os
import sys
import time

import tei
import vectors
from export_pages import refuse_in_git_worktree


# ---------- input ----------
def load_passages(path):
    ids, texts = [], []
    with open(path, encoding='utf-8') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                ids.append('%s#%s' % (obj['page_id'], obj['i']))
                texts.append(obj['text'])
            except (json.JSONDecodeError, KeyError, TypeError):
                raise ValueError('line %d: not a passage record' % n) from None
    return ids, texts


def load_queries(path):
    with open(path, encoding='utf-8') as f:
        try:
            obj = json.load(f)
        except json.JSONDecodeError:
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
        os.truncate(part_data, done * dim * 4)
    return done, dim


def open_append(path, truncate):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | (os.O_TRUNC if truncate else os.O_APPEND), 0o600)
    os.fchmod(fd, 0o600)
    return os.fdopen(fd, 'ab')


def progress(done, total, started_rows, started):
    secs = max(time.monotonic() - started, 1e-9)
    rate = (done - started_rows) / secs
    eta = (total - done) / rate / 60 if rate > 0 else 0.0
    print('progress: %d/%d rows, %.1f rows/s, eta %.1f min' % (done, total, rate, eta), file=sys.stderr)


# ---------- run ----------
def run(args):
    refuse_in_git_worktree(args.out)
    loader = load_passages if args.kind == 'passages' else load_queries
    ids, texts = loader(args.input)
    check_rows(ids, texts)
    total = len(ids)
    sha = vectors.sha256_file(args.input)
    server = tei.info(args.container)
    model_id = server.get('model_id')
    batch = max(1, min(args.batch, int(server.get('max_client_batch_size') or args.batch)))
    if is_up_to_date(args.out, total, sha, model_id, args.prefix, args.kind):
        print('up to date: %d rows' % total)
        return
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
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
    os.replace(part_data, args.out + '.f32')
    vectors.write_meta(args.out, vectors.make_meta(
        ids, dim, model_id, sha, {'prefix': args.prefix, 'kind': args.kind}))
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
