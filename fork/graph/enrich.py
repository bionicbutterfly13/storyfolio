#!/usr/bin/env python3
"""Add facts that were recorded before the graph read to a page's record: topic judgments (labels) and the
mentions of where the author lived (fork/proto/mentions.py).

Standard library only; no files. The record is not changed in place.
- A place mention uses the reader's own place entity of that page when the names are the same after normalizing
  (one page, one written name: the same place); otherwise it adds a place entity.
- A relation the reader already recorded between the same two entities with the same type is not added again.
"""
import collections
import copy
import re

import compare
import records

# mentions.RELATIONS code -> relation type from the author to the place (None: the place is recorded, no link)
PLACE_RELATIONS = {'lives': 'lives-in', 'moved-in': 'moved-to', 'moved-out': 'moved-from',
                   'plans': 'plans-moved-to', 'considers': 'considers-living-in', 'stays': 'stayed-at',
                   'lived': 'lived-in', 'household': None, 'detail': None, 'address': None}
LEVEL_KIND = {'city': 'town', 'area': 'area', 'home': 'home', 'room': 'room'}
UNNAMED = 'unnamed'
REF = 'pm-%s-%d'        # with the page's unit id: inside a batch a ref is one entity, and these are not
PRONOUNS = frozenset('he she him her his hers they them their we us it i me you someone somebody'.split())
MAYBE_NOTE = re.compile(r"(?:possibly|may ?be|perhaps|probably)\s+(?:the\s+)?same\s+as\s+ref:?\s*[\"'`(<]*([A-Za-z0-9][A-Za-z0-9_-]*)", re.I)
FICTIONAL = 'fictional'
FICTION_NOTE = re.compile(r"\b(fictional|made[- ]up|invented)\b|\bcharacter (in|of|from)\b", re.I)
FICTION_LINKS = ('character-in', 'appears-in', 'character-of')


def add_topics(record, topics, ruleset):
    """`topics`: [{'topic', 'role', 'unsure', 'set_aside'?}]; the same judgment given twice is kept once."""
    out = copy.deepcopy(record)
    seen, kept = set(), []
    for t in topics:
        key = (t['topic'], t.get('role'), bool(t.get('unsure')), t.get('set_aside'))
        if key in seen:
            continue
        seen.add(key)
        item = {'topic': t['topic'], 'unsure': bool(t.get('unsure'))}
        if t.get('role'):
            item['role'] = t['role']
        if t.get('set_aside'):
            item['set_aside'] = t['set_aside'][:records.MAX_FIELD]
        kept.append(item)
    if kept:
        out['topics'] = out.get('topics', []) + kept
        out['ruleset'] = ruleset
    return out


def _place_ref(out, name, kind):
    want = compare.norm_name(name)
    for e in out['entities']:
        if e['type'] == 'place' and compare.norm_name(e['name']) == want:
            return e['ref']
    refs = {e['ref'] for e in out['entities']}
    unit = re.sub(r'[^A-Za-z0-9]', '', str(out.get('unit') or out['pages'][0]['id']))[:40]
    n = 1
    while REF % (unit, n) in refs:
        n += 1
    e = {'ref': REF % (unit, n), 'type': 'place', 'name': name[:records.MAX_FIELD]}
    if kind:
        e['kind'] = kind
    out['entities'].append(e)
    return e['ref']


def _link(out, src, dst, typ, when=None, unsure=False):
    for r in out['relations']:
        if (r['from'], r['to']) == (src, dst) and records.relation_type(r['type']) == typ:
            return
    r = {'from': src, 'to': dst, 'type': typ}
    if when:
        r['when'] = when[:records.MAX_FIELD]
    if unsure:
        r['unsure'] = True
    out['relations'].append(r)


def add_place_mentions(record, mentions):
    """`mentions`: the dicts of mentions.parse_lines (place, in, level, relation, when, with, unsure)."""
    out = copy.deepcopy(record)
    for m in mentions:
        name = (m.get('place') or '').strip()
        if not name or name.casefold() == UNNAMED:
            continue
        ref = _place_ref(out, name, LEVEL_KIND.get(m.get('level')))
        typ = PLACE_RELATIONS[m['relation']]
        if typ:
            _link(out, records.AUTHOR_REF, ref, typ, m.get('when'), bool(m.get('unsure')))
        parent = (m.get('in') or '').strip()
        if parent and compare.norm_name(parent) != compare.norm_name(name):
            _link(out, ref, _place_ref(out, parent, 'town'), 'located-in')
    return out


def mark_fictional(record):
    """A person the reader's note calls fictional (or made up, or a character in a work), or who is linked to a
    work as a character, gets the kind 'fictional', so a story's characters can be told from real people."""
    out = copy.deepcopy(record)
    linked = {r['from'] for r in out['relations'] if records.relation_type(r['type']) in FICTION_LINKS}
    for e in out['entities']:
        if e['type'] == 'person' and (e['ref'] in linked or FICTION_NOTE.search(e.get('note') or '')):
            e['kind'] = FICTIONAL
    return out


def _is_pronoun(name):
    return compare.norm_name(name) in PRONOUNS


def _real_names(batch):
    names = collections.defaultdict(collections.Counter)
    for r in batch:
        for e in r['entities']:
            if not _is_pronoun(e['name']):
                names[e['ref']][e['name']] += 1
    return names


def resolve_pronoun_names(batch):
    """`batch`: the records of one reader's batch, where a ref is one entity. A mention whose written name is only
    a pronoun takes the name that ref carries most often elsewhere in the batch (ties: the first seen)."""
    names = _real_names(batch)
    out = copy.deepcopy(batch)
    for r in out:
        for e in r['entities']:
            if _is_pronoun(e['name']) and names.get(e['ref']):
                e['name'] = names[e['ref']].most_common(1)[0][0]
    return out


def pronoun_only_refs(batch):
    """The refs of a batch that no page ever names (pronouns only), sorted."""
    names = _real_names(batch)
    return sorted({e['ref'] for r in batch for e in r['entities']} - set(names))


def note_maybe_refs(batch):
    """`batch`: the records of one reader's batch, in order. A note saying an entity is "possibly the same as ref
    X" becomes `maybe_refs` on the one of the two that first appears later (at its first appearance), naming the
    other: the two stay apart and are linked as possibly the same. Refs the batch does not hold, and refs of
    another type, are ignored."""
    first, types = {}, {}
    for n, r in enumerate(batch):
        for k, e in enumerate(r['entities']):
            first.setdefault(e['ref'], (n, k))
            types.setdefault(e['ref'], e['type'])
    pairs = set()
    for r in batch:
        for e in r['entities']:
            for other in MAYBE_NOTE.findall(e.get('note') or ''):
                if other in first and other != e['ref'] and types[other] == types[e['ref']]:
                    pairs.add(tuple(sorted((e['ref'], other), key=lambda ref: first[ref])))
    out = copy.deepcopy(batch)
    for earlier, later in sorted(pairs, key=lambda p: (first[p[1]], first[p[0]])):
        n, k = first[later]
        refs = out[n]['entities'][k].setdefault('maybe_refs', [])
        if earlier not in refs:
            refs.append(earlier)
    return out
