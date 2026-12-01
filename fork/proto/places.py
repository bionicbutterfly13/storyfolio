#!/usr/bin/env python3
"""Join place names into places and build a timeline of where the author lived.

Standard library only; no files.

A joiner groups the distinct place names of the mentions (mentions.distinct_places, numbered from 1), one group
per line:

  <numbers> | <name of the place> | <level> | <name of the group it lies in, or ->

parse_groups() checks those lines. timeline() turns dated mentions, each naming a group, into stays: runs of
evidence that the author lived in one place. others() lists what is not a stay.
"""
import datetime
import re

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


def stays(evidence):
    """Runs of consecutive evidence of the same place, in date order. Each item of `evidence` has date, place,
    page and unsure; each stay has place, first, last, mentions, unsure (how many) and pages."""
    rows = []
    for e in sorted(evidence, key=lambda e: (_day(e['date']), e['page'])):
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
      moved_out    dates of reported moves out, each given to the latest stay of that place that began on or
                   before that day: a mention naming the place itself, or one naming a smaller place inside it
                   and dated on or after the stay's last evidence;
      workup_from  the first plan or thought of living there since the stay before began."""
    if level not in ('city', 'home'):
        raise ValueError('level must be city or home')
    placed = sorted(_placed(list(items), groups, level), key=lambda m: (m['date'], m['page']))
    rows, closed, inner_out = [], False, []
    for m in placed:
        if m['relation'] in RESIDENCE:
            if not rows or rows[-1]['place'] != m['place'] or closed:
                rows.append({'place': m['place'], 'first': m['date'], 'last': m['date'], 'mentions': 0, 'unsure': 0,
                             'pages': [], 'moved_in': [], 'moved_out': []})
                closed = False
            row = rows[-1]
            row['last'] = m['date']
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
                _give_out(rows, m['place'], m['date'], None)
            else:
                inner_out.append(m)
    for m in inner_out:                                # known only now: is it after the stay's last evidence?
        _give_out(rows, m['place'], m['date'], 'after the last evidence')
    for n, row in enumerate(rows):
        since = rows[n - 1]['first'] if n else ''
        workup = [m['date'] for m in placed if m['place'] == row['place'] and m['relation'] in WORKUP
                  and since <= m['date'] < row['first']]
        row['workup_from'] = min(workup) if workup else None
        row['moved_out'].sort()
    return rows


def _give_out(rows, place, date, only):
    """Give a move-out date to the latest stay of that place that began on or before that day."""
    for row in reversed(rows):
        if row['place'] == place and row['first'] <= date:
            if (only is None or date >= row['last']) and date not in row['moved_out']:
                row['moved_out'].append(date)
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
    temporary = sorted((m for m in items if m['relation'] == 'stays'), key=lambda m: (_day(m['date']), m['page']))
    return {'stays': temporary, 'never_lived': towns(WORKUP, stayed | past), 'recalled': towns(PAST, stayed)}
