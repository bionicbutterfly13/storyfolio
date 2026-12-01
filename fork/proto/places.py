#!/usr/bin/env python3
"""Join place names into places and build a timeline of where the author lived.

Standard library only; no files.

A joiner groups the distinct place names of the mentions (mentions.distinct_places, numbered from 1), one group
per line:

  <numbers> | <name of the place> | <level> | <name of the group it lies in, or ->

parse_groups() checks those lines. timeline() turns dated mentions, each naming a group, into stays: runs of
evidence that the author lived in one place. others() lists what is not a stay.

Command lines. The mentions are passes of batches.py (format mentions) whose items are segments
"<span id>|<page id>"; a mention takes the date of its page from the page order (entries.py export-order):

  places.py list --mentions <pass> [--mentions <pass> ...] --order <page-order.jsonl>
      The numbered distinct places, for the joiner: number | place | in | level | mentions | years | relations.
      It prints place names (the joiner's own list: never copy it anywhere).
  places.py groups --mentions ... --order O --out <data dir>/groups.json [--replace]  < group lines
      Check the joiner's group lines (parse_groups) and save them with the places they were made for.
  places.py table --mentions ... --order O --groups groups.json --out <data dir>/places.md [--link-format URL]
      Write the tables (towns and homes once each and run by run, temporary stays, towns only planned or
      weighed, towns only looked back on) to a private file, mode 600; prints counts only. --link-format
      (with %s for the page id) links each date to its page.
"""
import argparse
import datetime
import hashlib
import json
import re
import sys

import entries
import export_pages
import mentions

RESIDENCE = ('lives', 'moved-in', 'address')      # evidence that the author lives there on the day of the entry
WORKUP = ('plans', 'considers')
PAST = ('lived', 'moved-out')                    # the author lived there before the day of the entry
ORDER = {level: n for n, level in enumerate(mentions.LEVELS)}   # city, area, home, room: outer to inner
DAY = re.compile(r'\d{4}-\d{2}-\d{2}')


def parse_groups(text, count):
    """{'names': {name: {'level', 'parent', 'ids'}}, 'of': {number: name}} for place numbers 1..count.
    Raises ValueError listing every problem found."""
    names, of, errors = {}, {}, []
    for raw in text.splitlines():
        if not raw.strip():
            continue
        fields = [f.strip() for f in raw.split('|')]
        if len(fields) != 4:
            errors.append('a group has four fields separated by |: numbers | name | level | parent or -')
            continue
        numbers, name, level, parent = fields
        try:
            ids = [int(x) for x in numbers.split()]
        except ValueError:
            errors.append('group %r: %r is not a number' % (name, numbers))
            continue
        if not name or name == '-' or not ids:
            errors.append('a group needs at least one number and a name (- is not a name)')
            continue
        for i in ids:                              # numbers are checked first, so every problem is reported
            if not 1 <= i <= count:
                errors.append('number %d is outside 1..%d' % (i, count))
            elif i in of:
                errors.append('number %d is in two groups' % i)
            else:
                of[i] = name
        if level not in mentions.LEVELS:
            errors.append('group %r: level must be one of: %s' % (name, ' '.join(mentions.LEVELS)))
            continue
        if name in names:
            errors.append('the name %s is used twice' % name)
            continue
        names[name] = {'level': level, 'parent': None if parent in ('', '-') else parent, 'ids': ids}
    for name, g in names.items():
        parent = g['parent']
        if parent is None:
            continue
        if parent not in names:
            errors.append('group %r: unknown parent %r' % (name, parent))
        elif ORDER[names[parent]['level']] > ORDER[g['level']] or parent == name:
            errors.append('group %r: its parent %r is not a larger place' % (name, parent))
    missing = [i for i in range(1, count + 1) if i not in of]
    if missing:
        errors.append('missing: %s' % ' '.join(map(str, missing)))
    for name in names:                             # a chain of parents must end
        seen, cur = set(), name
        while cur is not None and cur in names:
            if cur in seen:
                errors.append('group %r: its parents form a circle' % name)
                break
            seen.add(cur)
            cur = names[cur]['parent']
    if errors:
        raise ValueError('\n'.join(errors))
    return {'names': names, 'of': of}


def at_level(name, groups, level):
    """The place of that level which a place is, or lies in; None when its parents name none."""
    while name is not None:
        g = groups['names'][name]
        if g['level'] == level:
            return name
        name = g['parent']
    return None


def city_of(name, groups):
    """The town (level city) a place is, or lies in; None when its parents name none."""
    return at_level(name, groups, 'city')


def _day(text):
    if isinstance(text, str) and DAY.fullmatch(text):
        try:
            datetime.date.fromisoformat(text)
            return text
        except ValueError:
            pass
    raise ValueError('%r is not a date (YYYY-MM-DD)' % (text,))


def _when(m):
    """The order of mentions: by date, then by the page's place in the page order (`pos`), then by the first line
    of the mention's segment on the page (`line`), as all_mentions gives them, so the pages of one day and the
    segments of one page follow each other as they were written, whatever order the passes come in. Segments that
    start on the same line follow their ids (`seg`), the mentions of one segment their place in the reader's answer
    (`n`), and the page id breaks what is left (mentions that carry no pos), so the order never depends on the
    order of the passes. The one order of mentions: sorting, stays and the move-outs given to stays all use it."""
    return _day(m['date']), m.get('pos', -1), m.get('line', 0), m.get('seg', ''), m.get('n', 0), m['page']


def stays(evidence):
    """Runs of consecutive evidence of the same place, in date order. Each item of `evidence` has date, place,
    page and unsure (and pos, see _when); each stay has place, first, last, mentions, unsure (how many) and pages."""
    rows = []
    for e in sorted(evidence, key=_when):
        if rows and rows[-1]['place'] == e['place']:
            row = rows[-1]
        else:
            row = {'place': e['place'], 'first': e['date'], 'last': e['date'], 'mentions': 0, 'unsure': 0, 'pages': []}
            rows.append(row)
        row['last'] = e['date']
        row['mentions'] += 1
        row['unsure'] += 1 if e['unsure'] else 0
        if e['page'] not in row['pages']:
            row['pages'].append(e['page'])
    return rows


def _placed(items, groups, level):
    """The mentions that lie in a place of that level, renamed to it; `own` says the mention named that place
    itself and not a smaller place inside it. Every date is checked."""
    out = []
    for m in items:
        _day(m['date'])
        if m['place'] not in groups['names']:
            raise ValueError('a mention names an unknown place group: %r' % (m['place'],))
        place = at_level(m['place'], groups, level)       # a room counts for its home, a home for its town
        if place is not None:
            out.append(dict(m, place=place, own=groups['names'][m['place']]['level'] == level))
    return out


def timeline(items, groups, level):
    """The stays at one level ('city' or 'home'), in date order.

    A stay is a run of evidence (lives, moved-in, address) of one place with no other place in between; a
    reported move out of the place itself ends it, so coming back starts a new stay. Each stay has place, first,
    last, mentions, unsure, pages, and
      moved_in     dates of reported moves in: a mention naming the place itself, or the first evidence of the
                   stay (a move between two homes of one town is not a move into the town);
      moved_out    dates of reported moves out, each given to the latest stay of that place that began at or
                   before the mention (in the order of _when, not by the day alone): a mention naming the place
                   itself, or one naming a smaller place inside it and coming at or after the stay's last evidence;
      workup_from  the first plan or thought of living there since the stay before began."""
    if level not in ('city', 'home'):
        raise ValueError('level must be city or home')
    placed = sorted(_placed(list(items), groups, level), key=_when)
    rows, closed, inner_out = [], False, []
    for m in placed:
        if m['relation'] in RESIDENCE:
            if not rows or rows[-1]['place'] != m['place'] or closed:
                rows.append({'place': m['place'], 'first': m['date'], 'last': m['date'], 'mentions': 0, 'unsure': 0,
                             'pages': [], 'moved_in': [], 'moved_out': [], '_first': _when(m)})
                closed = False
            row = rows[-1]
            row['last'] = m['date']
            row['_last'] = _when(m)
            row['mentions'] += 1
            row['unsure'] += 1 if m['unsure'] else 0
            if m['page'] not in row['pages']:
                row['pages'].append(m['page'])
            if m['relation'] == 'moved-in' and (m['own'] or row['mentions'] == 1) and m['date'] not in row['moved_in']:
                row['moved_in'].append(m['date'])
        elif m['relation'] == 'moved-out':
            if m['own']:
                if rows and rows[-1]['place'] == m['place']:
                    closed = True
                _give_out(rows, m, None)
            else:
                inner_out.append(m)
    for m in inner_out:                                # known only now: is it after the stay's last evidence?
        _give_out(rows, m, 'after the last evidence')
    for n, row in enumerate(rows):
        since = rows[n - 1]['first'] if n else ''
        workup = [m['date'] for m in placed if m['place'] == row['place'] and m['relation'] in WORKUP
                  and since <= m['date'] < row['first']]
        row['workup_from'] = min(workup) if workup else None
        row['moved_out'].sort()
    for row in rows:
        del row['_first'], row['_last']
    return rows


def _give_out(rows, m, only):
    """Give the date of a move-out mention to the latest stay of its place that began at or before the mention, in
    the order of _when; with `only`, when the mention comes at or after the stay's last evidence."""
    at = _when(m)
    for row in reversed(rows):
        if row['place'] == m['place'] and row['_first'] <= at:
            if (only is None or at >= row['_last']) and m['date'] not in row['moved_out']:
                row['moved_out'].append(m['date'])
            return


def others(items, groups):
    """What is not a stay: 'stays' (temporary stays, in date order), 'never_lived' (towns only planned or
    weighed, with no sign the author ever lived there) and 'recalled' (towns the author looks back on or left,
    with no evidence of living there at the time of writing). Each town row has place, first, last, mentions."""
    items = list(items)
    placed = _placed(items, groups, 'city')
    stayed = {m['place'] for m in placed if m['relation'] in RESIDENCE}
    past = {m['place'] for m in placed if m['relation'] in PAST}

    def towns(relations, skip):
        found = {}
        for m in placed:
            if m['relation'] in relations and m['place'] not in skip:
                row = found.setdefault(m['place'], {'place': m['place'], 'first': m['date'], 'last': m['date'],
                                                    'mentions': 0})
                row['first'], row['last'] = min(row['first'], m['date']), max(row['last'], m['date'])
                row['mentions'] += 1
        return sorted(found.values(), key=lambda r: (r['first'], r['place']))
    temporary = sorted((m for m in items if m['relation'] == 'stays'), key=_when)
    return {'stays': temporary, 'never_lived': towns(WORKUP, stayed | past), 'recalled': towns(PAST, stayed)}


# ---------- mentions of passes ----------
MONTHS = ('January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
          'November', 'December')


def all_mentions(passes, order_rows):
    """Every mention of the passes ([(batches doc, {segment: [mention, ...]}), ...]), with seg, page (of the pass's
    item), date (the day of the page's time), pos (the page's place in the page order, entries.sort_order of
    `order_rows` [(page id, time)]), line (the first line of the segment on its page) and n (the mention's place in
    the reader's answer for its segment). A segment may be answered in one pass only."""
    ordered = entries.sort_order(order_rows)
    ts_of, pos = dict(ordered), {p: n for n, (p, _) in enumerate(ordered)}
    rows, seen = [], set()
    for doc, got in passes:
        for seg, found in got.items():
            page = doc['items'][seg]['page']
            if seg in seen:
                raise ValueError('a segment is answered in two passes')
            if page not in ts_of:
                raise ValueError('the page of a segment is not in the page order')
            seen.add(seg)
            line = doc['items'][seg].get('from', 1)
            rows += [dict(m, seg=seg, page=page, date=ts_of[page][:10], pos=pos[page], line=line, n=n)
                     for n, m in enumerate(found)]
    return rows


def numbered_places(rows):
    """The distinct named places of the mentions, numbered from 1 (mentions.distinct_places)."""
    return list(enumerate(mentions.distinct_places(rows), 1))


def places_sha256(numbered):
    return hashlib.sha256(json.dumps([list(p['key']) for _, p in numbered]).encode('utf-8')).hexdigest()


def joined(rows, groups, numbered):
    """(mentions renamed to their group, count of mentions that name no place)."""
    name_of = {p['key']: groups['of'][n] for n, p in numbered}
    items, unnamed = [], 0
    for m in rows:
        if m.get('place') is None:
            unnamed += 1
            continue
        key = (mentions.place_key(m['place']), mentions.place_key(m.get('in')), m['level'])
        items.append(dict(m, place=name_of[key]))
    return items, unnamed


def day_text(text):
    d = datetime.date.fromisoformat(text)
    return '%s %d, %d' % (MONTHS[d.month - 1], d.day, d.year)


def table_lines(items, groups, unnamed, link=None):
    """The places tables as Markdown lines. `link` (with %s for a page id) links a date to its page."""
    def dated(date, page):
        return '[%s](%s)' % (day_text(date), link % page) if link else day_text(date)

    def days(dates):
        return '; '.join(day_text(d) for d in dates)

    out = ['# Places lived', '',
           'A row is a run of pages that say the author lives in that place, with no other place in between. First '
           'and last evidence are the first and last such page, not the day of a move.', '']
    for level, title in (('city', 'Towns'), ('home', 'Homes')):
        once = {}
        for r in timeline(items, groups, level):
            b = once.setdefault(r['place'], {'first': r['first'], 'a': r['pages'][0], 'last': r['last'],
                                             'z': r['pages'][-1], 'mentions': 0, 'runs': 0})
            if r['last'] >= b['last']:
                b['last'], b['z'] = r['last'], r['pages'][-1]
            b['mentions'] += r['mentions']
            b['runs'] += 1
        out += ['## %s, each once' % title, '', '| Place | First evidence | Last evidence | Mentions | Runs |',
                '|---|---|---|---|---|']
        out += ['| %s | %s | %s | %d | %d |' % (p, dated(b['first'], b['a']), dated(b['last'], b['z']), b['mentions'],
                                                 b['runs']) for p, b in sorted(once.items(), key=lambda kv: kv[1]['first'])]
        out.append('')
    for level, title in (('city', 'Towns'), ('home', 'Homes')):
        town = level == 'home'
        out += ['## %s, run by run' % title, '',
                '| Place |%s First evidence | Last evidence | Mentions | Unsure | Moved in | Moved out | Planned or '
                'weighed from |' % (' Town |' if town else ''), '|---|%s---|---|---|---|---|---|---|' % ('---|' if town else '')]
        for r in timeline(items, groups, level):
            out.append('| %s |%s %s | %s | %d | %d | %s | %s | %s |' % (
                r['place'], ' %s |' % (city_of(r['place'], groups) or '') if town else '',
                dated(r['first'], r['pages'][0]), dated(r['last'], r['pages'][-1]), r['mentions'], r['unsure'],
                days(r['moved_in']), days(r['moved_out']), day_text(r['workup_from']) if r['workup_from'] else ''))
        out.append('')
    other = others(items, groups)
    out += ['## Temporary stays', '', '| Date | Place | Time in the text | Unsure |', '|---|---|---|---|']
    out += ['| %s | %s | %s | %s |' % (dated(m['date'], m['page']), m['place'], m.get('when') or '',
                                       'yes' if m['unsure'] else '') for m in other['stays']]
    for key, title in (('never_lived', 'Towns only planned or weighed'),
                       ('recalled', 'Towns only looked back on or left')):
        out += ['', '## %s' % title, '', '| Place | First mention | Last mention | Mentions |', '|---|---|---|---|']
        out += ['| %s | %s | %s | %d |' % (r['place'], day_text(r['first']), day_text(r['last']), r['mentions'])
                for r in other[key]]
    out += ['', '%d mentions name no place; homes whose town is not given are missing from the towns.' % unnamed, '']
    return out


# ---------- commands ----------
def _rows(args):
    import batches                      # imported here: the functions above need no files
    sets = []
    for path in args.mentions:
        doc, got = batches.load_pass(path)
        if doc['format']['kind'] != 'mentions':
            raise ValueError('a pass of mentions is needed')
        sets.append((doc, got))
    rows = all_mentions(sets, entries.load_order(args.order)[0])
    return rows, numbered_places(rows)


def _guard(args):
    import batches
    batches.distinct_passes(args.mentions)
    batches.guard_outputs([args.out], [args.order, getattr(args, 'groups', None)], passes=args.mentions)


def cmd_list(args):
    try:
        rows, numbered = _rows(args)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    by = {}
    for m in rows:
        if m.get('place') is not None:
            by.setdefault((mentions.place_key(m['place']), mentions.place_key(m.get('in')), m['level']), []).append(m)
    print('%d places. number | place | in | level | mentions | years | relations' % len(numbered))
    for n, p in numbered:
        ms = by[p['key']]
        rel = {}
        for m in ms:
            rel[m['relation']] = rel.get(m['relation'], 0) + 1
        print('%d | %s | %s | %s | %d | %s-%s | %s' % (
            n, p['place'], p['in'] or '-', p['level'], p['count'], min(m['date'] for m in ms)[:4],
            max(m['date'] for m in ms)[:4], ' '.join('%s:%d' % kv for kv in sorted(rel.items(), key=lambda kv: -kv[1]))))


def cmd_groups(args):
    _guard(args)
    try:
        rows, numbered = _rows(args)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    text = sys.stdin.read()
    try:
        groups = parse_groups(text, len(numbered))
    except ValueError as e:
        raise SystemExit('NOT SAVED:\n  ' + '\n  '.join(str(e).splitlines()))
    import rules
    saved = json.dumps({'places': len(numbered), 'places_sha256': places_sha256(numbered), 'lines': text},
                       ensure_ascii=False)
    if args.replace:
        export_pages.write_atomic(args.out, [saved])
    else:
        try:
            rules.write_new(args.out, saved)      # never replaces groups another joiner saved meanwhile
        except FileExistsError:
            raise SystemExit('NOT SAVED: the groups are saved already (add --replace to overwrite them)')
    levels = {}
    for g in groups['names'].values():
        levels[g['level']] = levels.get(g['level'], 0) + 1
    print('saved: places %d, groups %d (%s), with a parent %d' % (
        len(numbered), len(groups['names']), ', '.join('%s %d' % kv for kv in sorted(levels.items())),
        sum(1 for g in groups['names'].values() if g['parent'])))


def cmd_table(args):
    import rules
    _guard(args)
    if args.link_format and args.link_format.count('%s') != 1:
        raise SystemExit('--link-format holds %s once, for the page id')
    try:
        rows, numbered = _rows(args)
        saved = rules.read_json(args.groups)
        if saved.get('places') != len(numbered) or saved.get('places_sha256') != places_sha256(numbered):
            raise ValueError('the groups were made for other places than the mentions name now: join again')
        groups = parse_groups(saved['lines'], len(numbered))
        items, unnamed = joined(rows, groups, numbered)
        lines = table_lines(items, groups, unnamed, args.link_format)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    export_pages.write_atomic(args.out, lines)
    towns, homes, other = timeline(items, groups, 'city'), timeline(items, groups, 'home'), others(items, groups)
    print('mentions %d, named %d, unnamed %d, groups %d' % (len(rows), len(items), unnamed, len(groups['names'])))
    print('town rows %d (towns %d), home rows %d (homes %d), temporary stays %d, only planned %d, only looked back on %d'
          % (len(towns), len({r['place'] for r in towns}), len(homes), len({r['place'] for r in homes}),
             len(other['stays']), len(other['never_lived']), len(other['recalled'])))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    for name, func, help_text in (('list', cmd_list, 'the numbered places, for the joiner (prints names)'),
                                  ('groups', cmd_groups, "check and save the joiner's groups (standard input)"),
                                  ('table', cmd_table, 'write the places tables to a private file')):
        sp = sub.add_parser(name, help=help_text)
        sp.add_argument('--mentions', action='append', required=True, help='a pass of mentions; repeatable')
        sp.add_argument('--order', required=True)
        if name == 'groups':
            sp.add_argument('--out', required=True)
            sp.add_argument('--replace', action='store_true')
        if name == 'table':
            sp.add_argument('--groups', required=True)
            sp.add_argument('--out', required=True)
            sp.add_argument('--link-format', help='a link to a page, with %%s for its id')
        sp.set_defaults(func=func)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
