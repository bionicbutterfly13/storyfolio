#!/usr/bin/env python3
"""What a reader records for one unit of the journal: the entities it names and the relations between them.

Standard library only; no files. A unit is one page or several pages read together (an entry that runs over a
page break). One record per unit, as a JSON object:

  {"unit": "<optional; default: the first page id>",
   "pages": [{"id": "<asset id>", "text_sha256": "<sha256 of the page text as stored, UTF-8>",
              "date": "<the page date the reader saw, YYYY-MM-DD>"}, ...],
   "reader": "<who read it, e.g. the model id>",
   "ruleset": "<topic rule set version; needed when topics are given>",
   "entities": [{"ref": "a", "type": "person", "name": "<as written>", "kind": "<optional subtype>",
                 "match": <id of an entity already in the store> | "maybe": [<ids it may be>],
                 "note": "<optional short description>", "unsure": false, "set_aside": "<optional reason>"}],
   "relations": [{"from": "a", "to": "b", "type": "lives-in", "start": "2019-05", "end": null,
                  "when": "<optional time in the text's words>", "unsure": false, "set_aside": "<reason>"}],
   "topics": [{"topic": "moves", "role": "plain", "unsure": false, "set_aside": "<reason>"}]}

`ref` names an entity inside the record only. The ref "author" is reserved: it is the journal's author, who is
always in the store. Without `match` an entity is new, even when its name is already known: names alone never
merge two entities. `maybe` lists entities it may be the same as, when the reader cannot tell: it stays a separate
entity, linked to those as unresolved. Dates are partial ISO dates (YYYY, YYYY-MM or YYYY-MM-DD) from the text.
A fact's status is "set-aside" when `set_aside` gives a reason (a rule removed it), else "unsure" or "kept".
"""
import calendar
import dataclasses
import re

TYPES = ('person', 'place', 'event', 'group', 'thing')
AUTHOR_REF = 'author'
MAX_FIELD = 200
MAX_SHORT = 60
SHA = re.compile(r'^[0-9a-f]{64}$')
DATE = re.compile(r'^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$')

RECORD_KEYS = {'unit', 'pages', 'reader', 'ruleset', 'entities', 'relations', 'topics'}
PAGE_KEYS = {'id', 'text_sha256', 'date'}
ENTITY_KEYS = {'ref', 'type', 'name', 'kind', 'match', 'maybe', 'note', 'unsure', 'set_aside'}
RELATION_KEYS = {'from', 'to', 'type', 'start', 'end', 'when', 'unsure', 'set_aside'}
TOPIC_KEYS = {'topic', 'role', 'unsure', 'set_aside'}


@dataclasses.dataclass(frozen=True)
class Entity:
    ref: str
    type: str
    name: str
    kind: str = None
    match: int = None
    maybe: tuple = ()
    note: str = None
    status: str = 'kept'
    reason: str = None


@dataclasses.dataclass(frozen=True)
class Relation:
    src: str
    dst: str
    type: str
    start: str = None
    end: str = None
    when: str = None
    status: str = 'kept'
    reason: str = None


@dataclasses.dataclass(frozen=True)
class Topic:
    topic: str
    role: str = None
    status: str = 'kept'
    reason: str = None


@dataclasses.dataclass(frozen=True)
class Record:
    unit: str
    pages: tuple          # ((page id, text sha256, date), ...)
    reader: str
    ruleset: str
    entities: tuple
    relations: tuple
    topics: tuple


def valid_date(s):
    m = DATE.match(s) if isinstance(s, str) else None
    if not m:
        return False
    year, month, day = m.groups()
    if month is None:
        return True
    if not 1 <= int(month) <= 12:
        return False
    return day is None or 1 <= int(day) <= calendar.monthrange(int(year), int(month))[1]


def date_low(s):
    """The first day a partial date can mean."""
    year, month, day = DATE.match(s).groups()
    return '%s-%s-%s' % (year, month or '01', day or '01')


def date_high(s):
    """The last day a partial date can mean."""
    year, month, day = DATE.match(s).groups()
    month = month or '12'
    return '%s-%s-%s' % (year, month, day or '%02d' % calendar.monthrange(int(year), int(month))[1])


def relation_type(s):
    """Lower case words joined by '-' ('Lives In' -> 'lives-in'); None when no word is left."""
    words = re.findall(r'[^\W_]+', s.casefold()) if isinstance(s, str) else []
    return '-'.join(words) or None


def _text(obj, key, where, errors, required=False, limit=MAX_FIELD):
    v = obj.get(key)
    if v is None:
        if required:
            errors.append('%s: missing %s' % (where, key))
        return None
    if not isinstance(v, str):
        errors.append('%s: %s must be text' % (where, key))
        return None
    v = v.strip()
    if not v:
        if required:
            errors.append('%s: empty %s' % (where, key))
        return None
    if len(v) > limit:
        errors.append('%s: %s is longer than %d characters' % (where, key, limit))
    return v


def _flag(obj, key, where, errors):
    v = obj.get(key, False)
    if not isinstance(v, bool):
        errors.append('%s: %s must be true or false' % (where, key))
        return False
    return v


def _status(obj, where, errors):
    unsure = _flag(obj, 'unsure', where, errors)
    reason = _text(obj, 'set_aside', where, errors)
    if reason:
        return 'set-aside', reason
    return ('unsure' if unsure else 'kept'), None


MAX_ID = 2 ** 63 - 1


def _id(v):
    return isinstance(v, int) and not isinstance(v, bool) and 0 < v <= MAX_ID


def _keys(obj, allowed, where, errors):
    if not isinstance(obj, dict):
        errors.append('%s: not an object' % where)
        return False
    extra = sorted(set(obj) - allowed)
    if extra:
        errors.append('%s: %d unknown key(s)' % (where, len(extra)))   # keys are not echoed: they may hold text
    return True


def _list(obj, key, errors, required=True):
    v = obj.get(key, [] if not required else None)
    if v is None or not isinstance(v, list):
        errors.append('record: %s must be a list' % key)
        return []
    return v


def _entity(e, i, refs, errors):
    where = 'entity %d' % (i + 1)
    if not _keys(e, ENTITY_KEYS, where, errors):
        return None
    ref = _text(e, 'ref', where, errors, required=True, limit=MAX_SHORT)
    if ref is not None and not isinstance(e.get('ref'), str):
        ref = None
    if ref == AUTHOR_REF:
        errors.append('%s: the ref "author" is reserved for the journal\'s author' % where)
    elif ref in refs:
        errors.append('%s: duplicate ref (an earlier entity has the same ref)' % where)
    typ = e.get('type')
    if typ not in TYPES:
        errors.append('%s: unknown type (use one of: %s)' % (where, ' '.join(TYPES)))
    name = _text(e, 'name', where, errors, required=True)
    kind = _text(e, 'kind', where, errors, limit=MAX_SHORT)
    match, maybe = e.get('match'), e.get('maybe')
    if match is not None and not _id(match):
        errors.append('%s: match must be an entity id (a whole number from 1)' % where)
    maybe_ok = isinstance(maybe, list) and bool(maybe) and all(_id(m) for m in maybe)
    if maybe is not None and not maybe_ok:
        errors.append('%s: maybe must be a list of entity ids' % where)
    if match is not None and maybe is not None:
        errors.append('%s: give match and maybe not both' % where)
    note = _text(e, 'note', where, errors)
    status, reason = _status(e, where, errors)
    if ref:
        refs.add(ref)
    return Entity(ref=ref, type=typ, name=name, kind=kind, match=match if _id(match) else None,
                  maybe=tuple(dict.fromkeys(maybe)) if maybe_ok else (), note=note,
                  status=status, reason=reason)


def _relation(r, i, refs, errors):
    where = 'relation %d' % (i + 1)
    if not _keys(r, RELATION_KEYS, where, errors):
        return None
    src, dst = r.get('from'), r.get('to')
    for side, ref in (('from', src), ('to', dst)):
        if not isinstance(ref, str) or (ref != AUTHOR_REF and ref not in refs):
            errors.append('%s: %s names an unknown ref' % (where, side))
    if isinstance(src, str) and src == dst:
        errors.append('%s: a relation of an entity to itself' % where)
    typ = relation_type(r.get('type'))
    if typ is None or len(typ) > MAX_SHORT:
        errors.append('%s: type must be a short phrase (up to %d characters)' % (where, MAX_SHORT))
    dates = {}
    for key in ('start', 'end'):
        v = r.get(key)
        if v is not None and not valid_date(v):
            errors.append('%s: %s must be YYYY, YYYY-MM or YYYY-MM-DD' % (where, key))
            v = None
        dates[key] = v
    if dates['start'] and dates['end'] and date_high(dates['end']) < date_low(dates['start']):
        errors.append('%s: end before start' % where)
    when = _text(r, 'when', where, errors)
    status, reason = _status(r, where, errors)
    return Relation(src=src, dst=dst, type=typ, start=dates['start'], end=dates['end'], when=when,
                    status=status, reason=reason)


def _topic(t, i, errors):
    where = 'topic %d' % (i + 1)
    if not _keys(t, TOPIC_KEYS, where, errors):
        return None
    name = _text(t, 'topic', where, errors, required=True, limit=MAX_SHORT)
    role = _text(t, 'role', where, errors, limit=MAX_SHORT)
    status, reason = _status(t, where, errors)
    return Topic(topic=name, role=role, status=status, reason=reason)


def parse_record(obj):
    """A Record from a reader's JSON object. Raises ValueError listing every problem found."""
    errors = []
    if not _keys(obj, RECORD_KEYS, 'record', errors):
        raise ValueError('; '.join(errors))
    pages, seen = [], set()
    raw_pages = _list(obj, 'pages', errors)
    if not raw_pages and isinstance(obj.get('pages'), list):
        errors.append('record: a unit has at least one page')
    for i, p in enumerate(raw_pages):
        where = 'page %d' % (i + 1)
        if not _keys(p, PAGE_KEYS, where, errors):
            continue
        pid = _text(p, 'id', where, errors, required=True, limit=MAX_SHORT)
        digest = p.get('text_sha256')
        if not isinstance(digest, str) or not SHA.match(digest):
            errors.append('%s: text_sha256 must be 64 lower-case hex digits' % where)
        date = p.get('date')
        if not (isinstance(date, str) and len(date) == 10 and valid_date(date)):
            errors.append('%s: date must be the page date the reader saw, YYYY-MM-DD' % where)
        if pid in seen:
            errors.append('%s: the same page is given twice' % where)
        seen.add(pid)
        pages.append((pid, digest, date))
    unit = _text(obj, 'unit', 'record', errors, limit=MAX_SHORT) or (pages[0][0] if pages else None)
    reader = _text(obj, 'reader', 'record', errors, required=True, limit=MAX_SHORT)
    ruleset = _text(obj, 'ruleset', 'record', errors, limit=MAX_SHORT)
    refs = set()
    entities = [_entity(e, i, refs, errors) for i, e in enumerate(_list(obj, 'entities', errors))]
    relations = [_relation(r, i, refs, errors) for i, r in enumerate(_list(obj, 'relations', errors))]
    topics = [_topic(t, i, errors) for i, t in enumerate(_list(obj, 'topics', errors, required=False))]
    if topics and not ruleset:
        errors.append('record: topics need the ruleset version they were judged with')
    if errors:
        raise ValueError('; '.join(errors))
    return Record(unit=unit, pages=tuple(pages), reader=reader, ruleset=ruleset, entities=tuple(entities),
                  relations=tuple(relations), topics=tuple(topics))
