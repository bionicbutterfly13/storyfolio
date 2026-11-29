#!/usr/bin/env python3
"""Export the stored page description vectors (one per page) from Immich's Postgres.

Standard library only. Read-only: two SELECTs through `docker exec ... psql`.
Prints counts only; --out must be outside any git work tree.
"""
import argparse
import hashlib
import subprocess

import vectors
import export_pages
from export_pages import refuse_in_git_worktree

SQL = """select ds."assetId" || '|' || ds.embedding::text
from description_search ds join asset a on a.id = ds."assetId"
where a."deletedAt" is null
order by ds."assetId" """
MODEL_SQL = "select value->>'modelId' from system_metadata where key = 'description-embedding-model'"


def psql(container, db, user, sql):
    cmd = ['docker', 'exec', container, 'psql', '-U', user, '-d', db, '-At', '-c', sql]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8')
    except OSError as e:
        raise SystemExit('could not run docker: %s' % e)
    if r.returncode != 0:
        raise SystemExit('psql failed (exit %d, %d bytes of stderr not shown)' % (r.returncode, len(r.stderr or '')))
    return r.stdout


def parse_rows(stdout):
    """Return (ids, rows). Errors name the line number only."""
    ids, rows, dim = [], [], None
    for n, line in enumerate(export_pages.split_lines(stdout), 1):
        if not line.strip():
            continue
        asset_id, sep, vec = line.partition('|')
        vec = vec.strip()
        if not sep or not asset_id or not (vec.startswith('[') and vec.endswith(']')):
            raise ValueError('line %d: not <id>|[...]' % n)
        try:
            values = [float(x) for x in vec[1:-1].split(',')]
        except ValueError:
            raise ValueError('line %d: non-numeric vector value' % n) from None
        if not all(vectors.f32_finite(x) for x in values):
            raise ValueError('line %d: non-finite vector value' % n)
        if dim is None:
            dim = len(values)
        if len(values) != dim:
            raise ValueError('line %d: dimension %d, expected %d' % (n, len(values), dim))
        ids.append(asset_id)
        rows.append(values)
    if not rows:
        raise ValueError('query returned zero rows')
    return ids, rows


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--out', required=True, help='store prefix (outside any git work tree)')
    ap.add_argument('--container', default='immich_postgres')
    ap.add_argument('--db', default='immich')
    ap.add_argument('--user', default='postgres')
    args = ap.parse_args(argv)
    refuse_in_git_worktree(args.out)
    stdout = psql(args.container, args.db, args.user, SQL)
    model_id = psql(args.container, args.db, args.user, MODEL_SQL).strip()
    if not model_id:
        raise SystemExit('description embedding model id not found')
    try:
        ids, rows = parse_rows(stdout)
    except ValueError as e:
        raise SystemExit(str(e))
    sha = hashlib.sha256(stdout.encode('utf-8')).hexdigest()
    vectors.write_store(args.out, ids, rows, model_id, sha)
    print('rows: %d' % len(ids))
    print('dim: %d' % len(rows[0]))


if __name__ == '__main__':
    main()
