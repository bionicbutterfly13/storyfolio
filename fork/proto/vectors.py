#!/usr/bin/env python3
"""Vector store on disk: <prefix>.f32 (raw little-endian float32, row-major) + <prefix>.json (meta).

Standard library only. Files are mode 600 and never written inside a git work tree.
"""
import array
import hashlib
import json
import os
import sys
import tempfile

from export_pages import refuse_in_git_worktree


def pack(rows):
    data = array.array('f')
    for r in rows:
        data.extend(r)
    return data


def to_le_bytes(data):
    if sys.byteorder == 'big':
        data = array.array('f', data)
        data.byteswap()
    return data.tobytes()


def from_le_bytes(raw):
    data = array.array('f')
    data.frombytes(raw)
    if sys.byteorder == 'big':
        data.byteswap()
    return data


def write_atomic(path, raw):
    directory = os.path.dirname(os.path.abspath(path))
    fd, tmp = tempfile.mkstemp(dir=directory, prefix='.vec-', suffix='.tmp')
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'wb') as f:
            f.write(raw)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def make_meta(ids, dim, model_id, source_sha256, extra=None):
    return {'count': len(ids), 'dim': dim, 'model_id': model_id, 'ids': list(ids),
            'source_sha256': source_sha256, 'extra': dict(extra or {})}


def write_meta(prefix, meta):
    write_atomic(prefix + '.json', (json.dumps(meta) + '\n').encode('utf-8'))


def write_store(prefix, ids, rows, model_id, source_sha256, extra=None):
    refuse_in_git_worktree(prefix)
    if not rows or len(rows) != len(ids):
        raise ValueError('ids and rows must be the same non-zero length')
    dim = len(rows[0])
    if dim == 0 or any(len(r) != dim for r in rows):
        raise ValueError('rows must all have the same non-zero dimension')
    os.makedirs(os.path.dirname(os.path.abspath(prefix)), exist_ok=True)
    write_atomic(prefix + '.f32', to_le_bytes(pack(rows)))
    write_meta(prefix, make_meta(ids, dim, model_id, source_sha256, extra))


def load_store(prefix):
    with open(prefix + '.json', encoding='utf-8') as f:
        meta = json.load(f)
    count, dim = meta['count'], meta['dim']
    if len(meta['ids']) != count:
        raise ValueError('meta ids length does not match count')
    size = os.path.getsize(prefix + '.f32')
    if size != count * dim * 4:
        raise ValueError('vector file size %d does not match count %d x dim %d' % (size, count, dim))
    with open(prefix + '.f32', 'rb') as f:
        return meta, from_le_bytes(f.read())


def row(data, dim, i):
    return data[i * dim:(i + 1) * dim]


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()
