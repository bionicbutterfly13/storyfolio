#!/usr/bin/env python3
"""Group journal pages into entries by the page order stored in Immich.

Standard library only. Prints numbers only; outputs must be outside any git work tree.

  entries.py export-order --out <data dir>/page-order.jsonl
      One read-only SELECT through `docker exec ... psql`: id and local time of every page that has text.
  entries.py group --order <data dir>/page-order.jsonl --out <data dir>/entries.json
          [--max-gap-seconds 600] [--pages <data dir>/pages.jsonl]
      Pages sorted by (time, id). A page starts a new entry when it is more than --max-gap-seconds after the
      page before it. An entry's id is the id of its first page.
  entries.py spans --order <data dir>/page-order.jsonl --pages <data dir>/pages.jsonl
          --starts <data dir>/starts.json --out <data dir>/spans.json [--breaks <data dir>/breaks.json]
      Entries as spans of lines. --starts gives, per page, the lines on which an entry starts; a span runs
      from a start to the line before the next start, across page breaks.
  entries.py transitions --entries <data dir>/entries.json --pass <pass> --expect inside=C,boundary=S
          [--partial] [--out <data dir>/differ.json]
      Check the grouping against readers: a pass of batches.py (format choice) answered, per page, how it
      follows the page before. Each step from one page to the next is inside an entry or at a boundary;
      --expect gives the answer each should get. Counts answers by kind and writes the pages that differ
      ({"ids", "disagreements", "flagged"}).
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


# ---------- spans ----------
KINDS = ('d', 'n')  # start with a written date / without one


def page_lines(text):
    """The lines of a page as the start marks count them: split on '\\n' only, numbered from 1."""
    return text.split('\n')


def load_page_lines(path):
    """{page id: number of lines} of a pages.jsonl."""
    out = {}
    with open(path, encoding='utf-8', newline='\n') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            where = 'line %d' % n
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                raise ValueError('%s: invalid JSON' % where) from None
            if not isinstance(obj, dict) or not isinstance(obj.get('id'), str) or not isinstance(obj.get('text'), str):
                raise ValueError('%s: needs string keys id and text' % where)
            if obj['id'] in out:
                raise ValueError('%s: duplicate id' % where)
            out[obj['id']] = len(page_lines(obj['text']))
    return out


def load_starts(path):
    """{page id: [(line, kind)]} from {"starts": {page id: [[line, kind], ...]}}; lines rise within a page."""
    def no_duplicate_keys(pairs):
        keys = [k for k, _ in pairs]
        if len(keys) != len(set(keys)):
            raise ValueError('starts file: a key appears twice')
        return dict(pairs)

    with open(path, encoding='utf-8') as f:
        try:
            obj = json.load(f, object_pairs_hook=no_duplicate_keys)
        except json.JSONDecodeError:
            raise ValueError('starts file: invalid JSON') from None
    if not isinstance(obj, dict) or not isinstance(obj.get('starts'), dict):
        raise ValueError('starts file: needs an object under "starts"')
    out = {}
    for n, (page, marks) in enumerate(obj['starts'].items(), 1):
        where = 'starts entry %d' % n
        if not isinstance(marks, list):
            raise ValueError('%s: marks must be a list' % where)
        clean, last = [], 0
        for m in marks:
            if (not isinstance(m, list) or len(m) != 2 or isinstance(m[0], bool) or not isinstance(m[0], int)
                    or m[1] not in KINDS):
                raise ValueError('%s: a mark is [line number, "d" or "n"]' % where)
            if m[0] <= last:
                raise ValueError('%s: line numbers must be positive and rise' % where)
            last = m[0]
            clean.append((m[0], m[1]))
        out[page] = clean
    return out


def load_breaks(path):
    """Page ids that do not follow on from the page before them: {"breaks": [page id, ...]}."""
    with open(path, encoding='utf-8') as f:
        try:
            obj = json.load(f)
        except json.JSONDecodeError:
            raise ValueError('breaks file: invalid JSON') from None
    if (not isinstance(obj, dict) or not isinstance(obj.get('breaks'), list)
            or not all(isinstance(x, str) for x in obj['breaks'])):
        raise ValueError('breaks file: needs a list of page ids under "breaks"')
    return set(obj['breaks'])


def build_spans(ordered_ids, line_counts, starts, breaks=()):
    """Cut the pages, in order, into spans of lines.

    A span opens at every start mark and runs to the line before the next span opens, across page breaks.
    Lines before the first mark belong to the span that is open from the pages before. Where nothing is open
    (the first page, or a page in `breaks`, which does not follow on from the page before it) and the page
    does not start with a mark on line 1, a span of kind "open" (first page) or "orphan" (after a break)
    opens on line 1: its real start is not on these pages.
    Returns [{'id', 'kind', 'parts': [{'page', 'from', 'to'}]}]; 'from' and 'to' are 1-based and inclusive,
    and every line of every page lies in exactly one part.
    """
    breaks = set(breaks)
    for name, ids in (('starts', starts), ('line counts', line_counts)):
        missing = [i for i in ordered_ids if i not in ids]
        if missing:
            raise ValueError('%d ordered page(s) missing from the %s' % (len(missing), name))
    known = set(ordered_ids)
    unknown = [b for b in breaks if b not in known]
    if unknown:
        raise ValueError('%d break page(s) are not among the ordered pages' % len(unknown))
    spans, current = [], None

    def open_span(page, line, kind):
        spans.append({'id': '%s:%d' % (page, line), 'kind': kind, 'parts': []})
        return spans[-1]

    for index, page in enumerate(ordered_ids):
        count = line_counts[page]
        marks = starts[page]
        if marks and marks[-1][0] > count:
            raise ValueError('a start mark lies beyond the last line of its page (ordered page %d)' % (index + 1))
        if index == 0 or page in breaks:
            current = None
        cursor = 1
        if current is None and (not marks or marks[0][0] != 1):
            current = open_span(page, 1, 'open' if index == 0 else 'orphan')
        for line, kind in marks:
            if line > cursor:
                current['parts'].append({'page': page, 'from': cursor, 'to': line - 1})
            current = open_span(page, line, kind)
            cursor = line
        current['parts'].append({'page': page, 'from': cursor, 'to': count})
    return spans


def span_text(span, texts):
    """The text of a span: its lines joined with newlines. `texts` maps page id to page text."""
    lines = []
    for part in span['parts']:
        if part['page'] not in texts:
            raise ValueError('span %s: no text for one of its pages' % span['id'])
        page = page_lines(texts[part['page']])
        if not 1 <= part['from'] <= part['to'] <= len(page):
            raise ValueError('span %s: a part lies outside its page (the text is not the text the spans were cut on)'
                             % span['id'])
        lines.extend(page[part['from'] - 1:part['to']])
    return '\n'.join(lines)


def refuse_output_is_input(out, inputs):
    target = os.path.realpath(out)
    for path in inputs:
        if not path:
            continue
        same = os.path.realpath(path) == target
        if not same and os.path.exists(out) and os.path.exists(path):
            same = os.path.samefile(out, path)  # another spelling of the same file, or a hard link
        if same:
            raise SystemExit('refusing to write %s: it is also an input' % out)


# ---------- checking the grouping ----------
GROUPINGS = ('inside', 'boundary')


def transitions(entry_list, got, expect):
    """(table, disagreements, flagged) for the answers `got` ({page: {'answer', 'flags'}}) about how a page
    follows the page before it, against the grouping `entry_list` ([{'id', 'pages'}] in order). The step to a
    page is 'inside' when it shares an entry with the page before, else 'boundary'; `expect` maps both to the
    answer they should get. The first page has no step. flagged lists the pages answered with any flag."""
    if set(expect) != set(GROUPINGS):
        raise ValueError('expect gives the answer for inside and for boundary')
    order = [p for e in entry_list for p in e['pages']]
    entry_of = {p: e['id'] for e in entry_list for p in e['pages']}
    if len(entry_of) != len(order):
        raise ValueError('a page is in two entries')
    unknown = [p for p in got if p not in entry_of]
    if unknown:
        raise ValueError('%d answered pages are not in the entries' % len(unknown))
    table, differ = {}, []
    for before, page in zip(order, order[1:]):
        if page not in got:
            continue
        kind = 'inside' if entry_of[before] == entry_of[page] else 'boundary'
        answer = got[page]['answer']
        table.setdefault(kind, {})
        table[kind][answer] = table[kind].get(answer, 0) + 1
        if answer != expect[kind]:
            differ.append({'page': page, 'before': before, 'grouping': kind, 'answer': answer})
    return table, differ, [p for p in order if p in got and got[p].get('flags')]


# ---------- commands ----------
def cmd_transitions(args):
    import batches                      # imported here: batches and rules import this module
    import rules
    batches.guard_outputs([args.out], [args.entries], passes=[args.pass_dir])
    try:
        expect = dict(x.split('=', 1) for x in args.expect.split(','))
        doc, got = batches.load_pass(args.pass_dir, args.partial)
        if doc['format']['kind'] != 'choice':
            raise ValueError('a pass of choice answers is needed')
        batches.whole_pages(doc, got)
        grouped = rules.read_json(args.entries)
        entry_list = grouped.get('entries')
        if not isinstance(entry_list, list):
            raise ValueError('the entries file holds a list under "entries"')
        if doc.get('order_sha256') is None or doc['order_sha256'] != grouped.get('order_sha256'):
            raise ValueError('the pass was not read in the page order the entries were grouped from: a reader '
                             'judged how a page follows the page before it in that order')
        table, differ, flagged = transitions(entry_list, got, expect)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    codes = sorted({c for row in table.values() for c in row})
    print('answered %d; grouping  %s' % (len(got), '  '.join(codes)))
    for kind in GROUPINGS:
        row = table.get(kind, {})
        print('%s  %s  (total %d)' % (kind, '  '.join(str(row.get(c, 0)) for c in codes), sum(row.values())))
    print('flagged %d, differ %d' % (len(flagged), len(differ)))
    if args.out:
        batches.write_json(args.out, {'ids': [d['page'] for d in differ], 'disagreements': differ,
                                      'flagged': flagged})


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


def cmd_spans(args):
    export_pages.refuse_unsafe_outputs([args.out])
    refuse_output_is_input(args.out, [args.order, args.pages, args.starts, args.breaks])
    try:
        rows, order_sha = load_order(args.order)
        ordered = [i for i, _ in sort_order(rows)]
        counts = load_page_lines(args.pages)
        starts = load_starts(args.starts)
        breaks = load_breaks(args.breaks) if args.breaks else set()
        spans = build_spans(ordered, counts, starts, breaks)
    except ValueError as e:
        raise SystemExit(str(e))
    export_pages.write_atomic(args.out, [json.dumps({'version': 1, 'order_sha256': order_sha, 'pages': len(ordered),
                                                     'breaks': len(breaks), 'spans': spans})])
    pages_per = [len({p['page'] for p in s['parts']}) for s in spans]
    lines_per = [sum(p['to'] - p['from'] + 1 for p in s['parts']) for s in spans]
    kinds = {}
    for s in spans:
        kinds[s['kind']] = kinds.get(s['kind'], 0) + 1
    print('pages: %d' % len(ordered))
    print('spans: %d (%s)' % (len(spans), ', '.join('%s: %d' % kv for kv in sorted(kinds.items()))))
    print('pages per span: median %g, max %d; spans over more than one page: %d'
          % (statistics.median(pages_per), max(pages_per), sum(1 for n in pages_per if n > 1)))
    print('lines per span: median %g, max %d' % (statistics.median(lines_per), max(lines_per)))
    on_page = spans_on_page(spans)
    print('pages holding lines of more than one span: %d' % sum(1 for p in ordered if len(on_page[p]) > 1))


def spans_on_page(spans):
    out = {}
    for s in spans:
        for part in s['parts']:
            out.setdefault(part['page'], []).append(s['id'])
    return out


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
    sp = sub.add_parser('spans', help='cut the ordered pages into entry spans at the marked start lines')
    sp.add_argument('--order', required=True, help='page-order.jsonl from export-order')
    sp.add_argument('--pages', required=True, help='pages.jsonl holding the text the start lines were counted on')
    sp.add_argument('--starts', required=True, help='JSON: {"starts": {page id: [[line, "d"|"n"], ...]}}')
    sp.add_argument('--breaks', help='JSON: {"breaks": [page id, ...]}, pages that do not follow the page before')
    sp.add_argument('--out', required=True, help='JSON output path (outside any git work tree)')
    sp.set_defaults(func=cmd_spans)
    tr = sub.add_parser('transitions', help='check the grouping against how readers say pages follow on')
    tr.add_argument('--entries', required=True, help='entries.json from group')
    tr.add_argument('--pass', dest='pass_dir', required=True, help='a pass of batches.py, format choice')
    tr.add_argument('--expect', required=True, help='the answer each step should get: inside=C,boundary=S')
    tr.add_argument('--partial', action='store_true')
    tr.add_argument('--out', help='JSON: the pages whose answer differs from the grouping')
    tr.set_defaults(func=cmd_transitions)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
