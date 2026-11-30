#!/usr/bin/env python3
"""Group journal pages into entries by the page order stored in Immich.

Standard library only. Prints numbers only; outputs must be outside any git work tree.

  entries.py export-order --out <data dir>/page-order.jsonl
      One read-only SELECT through `docker exec ... psql`: id and local time of every page that has text.
  entries.py group --order <data dir>/page-order.jsonl --out <data dir>/entries.json
          [--max-gap-seconds 600] [--pages <data dir>/pages.jsonl]
      Pages sorted by (time, id). A page starts a new entry when it is more than --max-gap-seconds after the
      page before it. An entry's id is the id of its first page.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import statistics
import subprocess
import sys

import export_pages

SQL = """select a.id || '|' || to_char(a."localDateTime" at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS')
from asset a join asset_exif e on e."assetId" = a.id
where a."deletedAt" is null and coalesce(e.description, '') <> ''
order by a.id"""
TS_FORMAT = '%Y-%m-%dT%H:%M:%S.%f'
DEFAULT_MAX_GAP = 600
SIZE_BUCKETS = ((1, 1, '1'), (2, 3, '2-3'), (4, 9, '4-9'), (10, None, '10+'))


# ---------- page order ----------
def parse_ts(text):
    return datetime.datetime.strptime(text, TS_FORMAT)


def parse_order_rows(stdout):
    """Return [(id, ts text)] from psql output. Errors name the line number only."""
    rows, seen = [], set()
    for n, line in enumerate(export_pages.split_lines(stdout), 1):
        if not line.strip():
            continue
        page_id, sep, ts = line.partition('|')
        page_id, ts = page_id.strip(), ts.strip()
        if not sep or not page_id:
            raise ValueError('line %d: not <id>|<time>' % n)
        try:
            parse_ts(ts)
        except ValueError:
            raise ValueError('line %d: time is not YYYY-MM-DDTHH:MM:SS.mmm' % n) from None
        if page_id in seen:
            raise ValueError('line %d: duplicate id' % n)
        seen.add(page_id)
        rows.append((page_id, ts))
    if not rows:
        raise ValueError('query returned zero rows')
    return rows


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


def load_order(path):
    """Return ([(id, ts text)], sha256 of the file)."""
    with open(path, 'rb') as f:
        data = f.read()
    rows, seen = [], set()
    for n, line in enumerate(export_pages.split_lines(data.decode('utf-8')), 1):
        if not line.strip():
            continue
        where = 'line %d' % n
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            raise ValueError('%s: invalid JSON' % where) from None
        if not isinstance(obj, dict) or not isinstance(obj.get('id'), str) or not isinstance(obj.get('ts'), str):
            raise ValueError('%s: needs string keys id and ts' % where)
        if not obj['id'].strip():
            raise ValueError('%s: empty id' % where)
        try:
            parse_ts(obj['ts'])
        except ValueError:
            raise ValueError('%s: ts is not YYYY-MM-DDTHH:MM:SS.mmm' % where) from None
        if obj['id'] in seen:
            raise ValueError('%s: duplicate id' % where)
        seen.add(obj['id'])
        rows.append((obj['id'], obj['ts']))
    if not rows:
        raise ValueError('no rows')
    return rows, hashlib.sha256(data).hexdigest()


def load_page_ids(path):
    """Ids of a pages.jsonl. Reads the id only, so a page whose text the page loader would refuse still counts."""
    ids = set()
    with open(path, encoding='utf-8', newline='\n') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            where = 'line %d' % n
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                raise ValueError('%s: invalid JSON' % where) from None
            if not isinstance(obj, dict) or not isinstance(obj.get('id'), str) or not obj['id'].strip():
                raise ValueError('%s: needs a non-empty string id' % where)
            if obj['id'] in ids:
                raise ValueError('%s: duplicate id' % where)
            ids.add(obj['id'])
    return ids


# ---------- grouping ----------
def sort_order(rows):
    return sorted(rows, key=lambda r: (parse_ts(r[1]), r[0]))


def gaps(ordered):
    """Seconds between each page and the page before it (one fewer than the pages)."""
    times = [parse_ts(ts) for _, ts in ordered]
    return [(b - a).total_seconds() for a, b in zip(times, times[1:])]


def group(rows, max_gap=DEFAULT_MAX_GAP):
    """Return entries [{'id', 'start', 'pages'}] in time order. A gap above max_gap starts a new entry."""
    if not math.isfinite(max_gap) or max_gap < 0:
        raise ValueError('max gap must be a finite number of seconds, zero or more')
    ordered = sort_order(rows)
    entries = []
    for (page_id, ts), gap in zip(ordered, [None] + gaps(ordered)):
        if gap is None or gap > max_gap:
            entries.append({'id': page_id, 'start': ts, 'pages': []})
        entries[-1]['pages'].append(page_id)
    return entries


def size_counts(entries):
    out = {}
    for low, high, name in SIZE_BUCKETS:
        out[name] = sum(1 for e in entries if len(e['pages']) >= low and (high is None or len(e['pages']) <= high))
    return out


def near_threshold(rows, max_gap):
    """How many gaps sit close to the cut: (half..cut] stay joined, (cut..double] split. Shows how sharp it is."""
    g = gaps(sort_order(rows))
    return (sum(1 for s in g if max_gap / 2 < s <= max_gap), sum(1 for s in g if max_gap < s <= max_gap * 2))


def refuse_output_is_input(out, inputs):
    target = os.path.realpath(out)
    for path in inputs:
        if path and os.path.realpath(path) == target:
            raise SystemExit('refusing to write %s: it is also an input' % out)


# ---------- commands ----------
def cmd_export(args):
    export_pages.refuse_unsafe_outputs([args.out])
    try:
        rows = parse_order_rows(run_query(args.container, args.db, args.user))
    except ValueError as e:
        raise SystemExit(str(e))
    export_pages.write_atomic(args.out, [json.dumps({'id': i, 'ts': ts}) for i, ts in rows])
    print('pages: %d' % len(rows))
    print('distinct times: %d' % len({ts for _, ts in rows}))


def cmd_group(args):
    export_pages.refuse_unsafe_outputs([args.out])
    refuse_output_is_input(args.out, [args.order, args.pages])
    try:
        rows, order_sha = load_order(args.order)
        entries = group(rows, args.max_gap_seconds)
    except ValueError as e:
        raise SystemExit(str(e))
    result = {'version': 1, 'max_gap_seconds': args.max_gap_seconds, 'order_sha256': order_sha,
              'pages': len(rows), 'entries': entries}
    if args.pages:
        try:
            known = load_page_ids(args.pages)
        except ValueError as e:
            raise SystemExit(str(e))
        ordered_ids = {i for i, _ in rows}
        result['not_in_pages'] = sorted(ordered_ids - known)
        result['pages_without_order'] = sorted(known - ordered_ids)
    export_pages.write_atomic(args.out, [json.dumps(result)])
    sizes = [len(e['pages']) for e in entries]
    low, high = near_threshold(rows, args.max_gap_seconds)
    print('pages: %d' % len(rows))
    print('entries: %d' % len(entries))
    print('pages per entry: median %g, max %d' % (statistics.median(sizes), max(sizes)))
    print('entries by size: %s' % ', '.join('%s: %d' % kv for kv in size_counts(entries).items()))
    print('gaps near the cut of %gs: %d at or under it (above half of it), %d over it (up to double)'
          % (args.max_gap_seconds, low, high))
    if args.pages:
        print('order pages not in --pages: %d' % len(result['not_in_pages']))
        print('--pages pages without order: %d' % len(result['pages_without_order']))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    ex = sub.add_parser('export-order', help='export id and local time of every page with text')
    ex.add_argument('--out', required=True, help='JSONL output path (outside any git work tree)')
    ex.add_argument('--container', default='immich_postgres')
    ex.add_argument('--db', default='immich')
    ex.add_argument('--user', default='postgres')
    ex.set_defaults(func=cmd_export)
    gr = sub.add_parser('group', help='group the ordered pages into entries')
    gr.add_argument('--order', required=True, help='page-order.jsonl from export-order')
    gr.add_argument('--out', required=True, help='JSON output path (outside any git work tree)')
    gr.add_argument('--max-gap-seconds', type=float, default=DEFAULT_MAX_GAP)
    gr.add_argument('--pages', help='pages.jsonl to reconcile with (reports pages on one side only)')
    gr.set_defaults(func=cmd_group)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
