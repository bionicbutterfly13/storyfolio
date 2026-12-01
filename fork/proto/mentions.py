#!/usr/bin/env python3
"""Mentions of where the author lived, as a reader records them, one line per mention.

Standard library only; no files. A reader gets numbered segments and answers each with a dash or with mentions:

  1: -
  2: lives | the blue house | Springfield | home | - | with Ann
  2: plans? | Shelbyville | - | city | next spring | -

  <segment>: <relation>[?] | <place> | <in> | <level> | <when> | <with>
relation  what the text says about the place (RELATIONS); ? after it when the reader cannot tell
place     the place as the text names it, as specific as the text is; "unnamed" when no place is named
in        the town or larger place it lies in, when the entry says so; else -
level     city (a town or anything larger), area (a district, a campus), home (one dwelling), room (a space
          inside a home); - for an unnamed place
when      the time the text gives when it is not the day of the entry, in the text's words; else -
with      who lives there with the author, in the text's words; else -
"""
import re

RELATIONS = {
    'lives': 'the author lives there at the time of writing',
    'moved-in': 'the author has moved in, or is moving in',
    'moved-out': 'the author has left, or is leaving',
    'plans': 'a move there is planned or expected and has not happened',
    'considers': 'the author only weighs living there',
    'stays': 'a temporary stay away from home',
    'lived': 'the author lived there in the past and looks back on it',
    'household': 'who lives with the author, or a change in who does',
    'detail': 'a detail of the home or its neighbourhood',
    'address': 'the address stands on a label or an envelope, not in the author\'s words',
}
LEVELS = ('city', 'area', 'home', 'room')
FIELDS = ('place', 'in', 'level', 'when', 'with')
MAX_FIELD = 200
LINE = re.compile(r'^\s*(\d+)\s*:\s*(.*?)\s*$')
EDGES = ' .,;:!?-"\'()[]{}\u2018\u2019\u201c\u201d'


def _mention(n, body, errors):
    fields = [f.strip() for f in body.split('|')]
    if len(fields) != 6:
        errors.append('segment %d: a mention has six fields separated by |, this one has %d' % (n, len(fields)))
        return None
    relation, place, inside, level, when, who = fields
    unsure = relation.endswith('?')
    relation = relation[:-1] if unsure else relation
    before = len(errors)                           # every problem of the line is reported, not only the first
    if relation not in RELATIONS:
        errors.append('segment %d: unknown relation %r (use one of: %s)' % (n, relation, ' '.join(RELATIONS)))
    if any(len(f) > MAX_FIELD for f in fields):
        errors.append('segment %d: a field is longer than %d characters' % (n, MAX_FIELD))
    if place == 'unnamed':
        if level != '-':
            errors.append('segment %d: an unnamed place has no level, write -' % n)
        place, level = None, None
    else:
        if place_key(place) is None or place == '-':
            errors.append('segment %d: no place; write "unnamed" when the text names none' % n)
        if level not in LEVELS:
            errors.append('segment %d: level must be one of: %s' % (n, ' '.join(LEVELS)))
    if len(errors) > before:
        return None

    def opt(x):
        return None if x in ('', '-') else x
    return {'relation': relation, 'unsure': unsure, 'place': place, 'in': opt(inside), 'level': level,
            'when': opt(when), 'with': opt(who)}


def parse_lines(text, segments):
    """{segment number: [mention, ...]} for segments 1..`segments`; an empty list for a dash.
    Raises ValueError listing every problem found."""
    if isinstance(segments, bool) or not isinstance(segments, int) or segments < 1:
        raise ValueError('the number of segments must be a whole number from 1')
    out, dashed, errors = {}, set(), []
    for raw in text.splitlines():
        if not raw.strip():
            continue
        m = LINE.match(raw)
        if not m:
            errors.append('unreadable line (write "N: -" or "N: relation | place | in | level | when | with")')
            continue
        n, body = int(m.group(1)), m.group(2)
        if not 1 <= n <= segments:
            errors.append('segment number %d is outside 1..%d' % (n, segments))
            continue
        if body == '-':
            if n in out:
                errors.append('segment %d: a dash stands alone, once' % n)
            out.setdefault(n, [])
            dashed.add(n)
            continue
        if n in dashed:
            errors.append('segment %d: a dash stands alone, once' % n)
            continue
        mention = _mention(n, body, errors)
        out.setdefault(n, [])
        if mention is not None:
            out[n].append(mention)
    missing = [n for n in range(1, segments + 1) if n not in out]
    if missing:
        errors.append('missing segment numbers: %s' % ' '.join(map(str, missing)))
    if errors:
        raise ValueError('\n'.join(errors))
    return out


def place_key(text):
    """A place name reduced for comparing: lower case, no punctuation, brackets or quotes at the ends, no
    leading "the". None when nothing is left."""
    if not isinstance(text, str):
        return None
    key = re.sub(r'\s+', ' ', text.lower()).strip(EDGES)
    key = re.sub(r'^the ', '', key).strip(EDGES)
    return key or None


def distinct_places(mentions):
    """The distinct named places of some mentions, most mentioned first: key (place, in, level), the first
    spelling seen, and how many mentions."""
    found = {}
    for m in mentions:
        if m.get('place') is None:
            continue
        key = (place_key(m['place']), place_key(m.get('in')), m['level'])
        if key not in found:
            found[key] = {'key': key, 'place': m['place'], 'in': m.get('in'), 'level': m['level'], 'count': 0}
        found[key]['count'] += 1
    return sorted(found.values(), key=lambda p: (-p['count'], str(p['key'])))
