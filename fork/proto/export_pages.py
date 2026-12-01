#!/usr/bin/env python3
"""Export journal page text from Immich's Postgres to a private JSONL file.

Standard library only. Read-only: runs one SELECT through `docker exec ... psql`.
Page text is private: only counts are printed, and --out must be outside any git work tree.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile

SQL = """select row_to_json(t) from (
  select a.id,
         to_char((a."localDateTime" at time zone 'UTC')::date, 'YYYY-MM-DD') as date,
         a.visibility,
         e.description as text,
         f_strip_page_markers(e.description, true) as clean
  from asset a join asset_exif e on e."assetId" = a.id
  where a."deletedAt" is null and coalesce(e.description, '') <> ''
  order by a.id
) t"""
KEYS = ('id', 'date', 'visibility', 'text', 'clean')


# ---------- guards ----------
def inside_git_worktree(path):
    p = os.path.realpath(path)  # resolves symlinks, also in the existing part of a new path
    d = p if os.path.isdir(p) else os.path.dirname(p)
    while True:
        if os.path.exists(os.path.join(d, '.git')):
            return True
        parent = os.path.dirname(d)
        if parent == d:
            return False
        d = parent


def refuse_in_git_worktree(path):
    if inside_git_worktree(path):
        raise SystemExit('refusing to write %s: it is inside a git work tree (journal content is private)' % path)


PASS_MANIFEST = 'batches.json'   # a folder holding it is a pass of batches.py: its manifest and stored answers


def pass_of(path):
    """The pass folder (one holding a batches.json) that a path resolves into, or None."""
    d = os.path.dirname(os.path.realpath(path))
    while True:
        if os.path.isfile(os.path.join(d, PASS_MANIFEST)):
            return d
        parent = os.path.dirname(d)
        if parent == d:
            return None
        d = parent


def refuse_in_pass(path, own_pass=None):
    """Refuse a path inside a pass folder: a pass's manifest and answers are written only by batches.py, and put
    writes only into its own pass (`own_pass`)."""
    home = pass_of(path)
    if home is not None and not (own_pass and os.path.realpath(own_pass) == home):
        raise SystemExit('refusing to write %s: it lies inside a pass folder' % path)


def refuse_unsafe_outputs(paths, own_pass=None):
    """Refuse when any path a command will write is a symbolic link, resolves inside a git work tree, or lies inside
    a pass folder (but `own_pass`). Every writer of the proto calls this or safe_target."""
    for path in paths:
        if os.path.islink(path):
            raise SystemExit('refusing to write %s: it is a symbolic link' % path)
        refuse_in_git_worktree(path)
        refuse_in_pass(path, own_pass)


# ---------- export ----------
def run_query(container, db, user):
    cmd = ['docker', 'exec', container, 'psql', '-U', user, '-d', db, '-At', '-c', SQL]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8')
    except OSError as e:
        raise SystemExit('could not run docker: %s' % e)
    if r.returncode != 0:
        raise SystemExit('psql failed (exit %d, %d characters of stderr not shown)'
                         % (r.returncode, len(r.stderr or '')))
    return r.stdout


def split_lines(text):
    """Lines split on '\\n' only (a trailing '\\r' is dropped), never on U+2028 or U+0085."""
    return [line[:-1] if line.endswith('\r') else line for line in text.split('\n')]


def parse_rows(stdout):
    """Return (validated JSONL lines, total word count). Never echoes line contents."""
    lines, words = [], 0
    for n, line in enumerate(split_lines(stdout), 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            raise SystemExit('output line %d is not valid JSON' % n)
        if not isinstance(obj, dict) or any(k not in obj for k in KEYS):
            raise SystemExit('output line %d does not have the keys %s' % (n, ', '.join(KEYS)))
        lines.append(line)
        words += len(str(obj['text'] or '').split())
    if not lines:
        raise SystemExit('query returned zero rows')
    return lines, words


def safe_target(out, own_pass=None):
    """The path a write to `out` really lands on, after the guards: symbolic links are resolved before any '..',
    as the system resolves them, so the file and its temporary copy go where the guard looked, never by a lexical
    reading of the path."""
    if os.path.islink(out):
        raise SystemExit('refusing to write %s: it is a symbolic link' % out)
    target = os.path.realpath(out)          # resolved once: the path checked is the path written
    refuse_in_git_worktree(target)
    refuse_in_pass(target, own_pass)
    return target


def write_atomic(out, lines, own_pass=None):
    target = safe_target(out, own_pass)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), prefix='.pages-', suffix='.tmp')
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write('\n'.join(lines) + '\n')
        os.replace(tmp, target)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--out', required=True, help='JSONL output path (outside any git work tree)')
    ap.add_argument('--container', default='immich_postgres')
    ap.add_argument('--db', default='immich')
    ap.add_argument('--user', default='postgres')
    args = ap.parse_args(argv)
    refuse_unsafe_outputs([args.out])
    lines, words = parse_rows(run_query(args.container, args.db, args.user))
    write_atomic(args.out, lines)
    print('pages: %d' % len(lines))
    print('words: %d' % words)


if __name__ == '__main__':
    main()
