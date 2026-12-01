#!/usr/bin/env python3
"""Vector store on disk: <prefix>.f32 (raw little-endian float32, row-major) + <prefix>.json (meta).

Standard library only. Files are mode 600 and never written inside a git work tree.
"""
import array
import hashlib
import json
import math
import os
import struct
import sys
import tempfile

import export_pages
from export_pages import refuse_unsafe_outputs

NORM_TOLERANCE = 1e-3


def f32_finite(x):
    """True when x is a number whose float32 value is finite (rejects 1e300, huge ints, inf, nan)."""
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return False
    try:
        return math.isfinite(struct.unpack('<f', struct.pack('<f', x))[0])
    except (OverflowError, struct.error):
        return False


def pack(rows):
    data = array.array('f')
    for r in rows:
        if not all(f32_finite(x) for x in r):
            raise ValueError('vector value is not a finite float32')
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


UNSEALED = ('store %s has no data_sha256 (it was made before checksums); '
            'run `python3 vectors.py seal <prefix>` once')
MISMATCH = ('store %s is inconsistent: its data does not match data_sha256 '
            '(an interrupted publish or a changed file); rebuild the store')


def store_paths(prefix):
    return [prefix + '.f32', prefix + '.json']


def refuse_store_outputs(prefix):
    refuse_unsafe_outputs(store_paths(prefix))


def data_finite(data):
    """True when every value is finite (one exact sum: nan, inf or overflow make it fail)."""
    try:
        return math.isfinite(math.fsum(data))
    except (ValueError, OverflowError):
        return False


def l2_norm(v):
    return math.sqrt(math.fsum(x * x for x in v))


def unit_length(v):
    """True when the L2 norm of v is 1 within NORM_TOLERANCE (shared by load_store and the embed client)."""
    return abs(l2_norm(v) - 1) <= NORM_TOLERANCE


def check_values(data, count, dim, prefix):
    """Refuse non-finite data, and rows that are not unit length (ranking uses dot products as cosine)."""
    if not data_finite(data):
        raise ValueError('store %s has non-finite values; rebuild the store' % prefix)
    for i in range(count):  # every row: a sample would let a bad row in the middle through
        if not unit_length(row(data, dim, i)):
            raise ValueError('store %s row %d has L2 norm %.6f, not 1; vectors must be normalized'
                             % (prefix, i, l2_norm(row(data, dim, i))))


def write_atomic(path, raw):
    path = export_pages.safe_target(path)             # the checked, resolved path; its folder takes the temporary
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix='.vec-', suffix='.tmp')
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


def make_meta(ids, dim, model_id, source_sha256, extra=None, data_sha256=None):
    meta = {'count': len(ids), 'dim': dim, 'model_id': model_id, 'ids': list(ids),
            'source_sha256': source_sha256, 'extra': dict(extra or {})}
    if data_sha256 is not None:
        meta['data_sha256'] = data_sha256
    return meta


def write_meta(prefix, meta):
    write_atomic(prefix + '.json', (json.dumps(meta) + '\n').encode('utf-8'))


def write_store(prefix, ids, rows, model_id, source_sha256, extra=None):
    refuse_store_outputs(prefix)
    if not rows or len(rows) != len(ids):
        raise ValueError('ids and rows must be the same non-zero length')
    dim = len(rows[0])
    if dim == 0 or any(len(r) != dim for r in rows):
        raise ValueError('rows must all have the same non-zero dimension')
    os.makedirs(os.path.dirname(os.path.abspath(prefix)), exist_ok=True)
    raw = to_le_bytes(pack(rows))
    write_atomic(prefix + '.f32', raw)
    write_meta(prefix, make_meta(ids, dim, model_id, source_sha256, extra, hashlib.sha256(raw).hexdigest()))


def load_store(prefix):
    with open(prefix + '.json', encoding='utf-8') as f:
        meta = json.load(f)
    count, dim = meta['count'], meta['dim']
    if len(meta['ids']) != count:
        raise ValueError('meta ids length does not match count')
    with open(prefix + '.f32', 'rb') as f:
        raw = f.read()
    if len(raw) != count * dim * 4:
        raise ValueError('vector file size %d does not match count %d x dim %d' % (len(raw), count, dim))
    digest = meta.get('data_sha256')
    if digest is None:
        raise ValueError(UNSEALED % prefix)
    if digest != hashlib.sha256(raw).hexdigest():
        raise ValueError(MISMATCH % prefix)
    data = from_le_bytes(raw)
    check_values(data, count, dim, prefix)
    return meta, data


def row(data, dim, i):
    return data[i * dim:(i + 1) * dim]


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def seal(prefix):
    """Record data_sha256 in the meta of a legacy store made before checksums (size and values checked)."""
    refuse_store_outputs(prefix)
    with open(prefix + '.json', encoding='utf-8') as f:
        meta = json.load(f)
    if 'data_sha256' in meta:
        raise ValueError('store %s already has data_sha256; seal is only for legacy stores without one '
                         '(a store that fails its check must be rebuilt)' % prefix)
    with open(prefix + '.f32', 'rb') as f:
        raw = f.read()
    if len(raw) != meta['count'] * meta['dim'] * 4:
        raise ValueError('vector file size %d does not match count %d x dim %d'
                         % (len(raw), meta['count'], meta['dim']))
    if not data_finite(from_le_bytes(raw)):
        raise ValueError('store %s has non-finite values; rebuild the store' % prefix)
    meta['data_sha256'] = hashlib.sha256(raw).hexdigest()
    write_meta(prefix, meta)


def main(argv):
    if len(argv) != 3 or argv[1] != 'seal':
        raise SystemExit('usage: vectors.py seal PREFIX')
    try:
        seal(argv[2])
    except (OSError, ValueError, KeyError, json.JSONDecodeError) as e:
        raise SystemExit('error: %s' % (e if isinstance(e, ValueError) else type(e).__name__))
    print('sealed: %s' % argv[2])


if __name__ == '__main__':
    main(sys.argv)
