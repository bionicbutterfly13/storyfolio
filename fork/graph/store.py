#!/usr/bin/env python3
"""The journal graph: entities, their relations and topic facts, each tied to the units (pages) it was read from.

Standard library only. The store is one SQLite file in the private data folder: it is created mode 600, never
inside a git work tree and never through a symbolic link. Query functions only read.

A unit (one page, or the pages of an entry read together) is the unit of reading: ingesting a unit again first
removes every fact that unit gave, so a re-read replaces it. A fact keeps the units it came from as its
evidence; an entity's other names and its kind come only from its mentions, so a withdrawn name disappears with
the reading that gave it. Entities and relations left without evidence are removed, except the author, who is
always there. Entity ids are never reused.
"""
import collections
import os
import pathlib
import sqlite3
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'proto'))
from export_pages import refuse_unsafe_outputs  # noqa: E402  (the proto's guard: symlink, git work tree)

SCHEMA_VERSION = '1'
AUTHOR = 1
STATUS_RANK = {'kept': 0, 'unsure': 1, 'set-aside': 2}
MAX_PRUNE_SHARE = 0.02      # prune refuses when more read pages than this share are gone, unless allowed

SCHEMA = """
create table meta (key text primary key, value text not null);
create table entity (id integer primary key autoincrement, type text not null, name text not null);
create table redirect (old_id integer primary key, new_id integer not null);
create table unit (id text primary key, reader text not null, ruleset text, read_at text not null);
create table unit_page (unit_id text not null references unit(id), page_id text not null unique,
                        text_sha256 text not null, date text not null, ord integer not null);
create table mention (unit_id text not null references unit(id), entity_id integer not null references entity(id),
                      ref text not null, name text not null, kind text, note text, status text not null,
                      reason text, created integer not null, maybe text not null);
create table maybe_same (a integer not null references entity(id), b integer not null references entity(id),
                         unit_id text not null references unit(id), status text not null,
                         primary key (a, b, unit_id));
create table relation (id integer primary key autoincrement, src integer not null references entity(id),
                       dst integer not null references entity(id), type text not null, start text, end text);
create table evidence (relation_id integer not null references relation(id), unit_id text not null references unit(id),
                       when_text text, status text not null, reason text);
create table topic_fact (unit_id text not null references unit(id), topic text not null, role text,
                         status text not null, reason text, ruleset text not null);
create index mention_entity on mention(entity_id);
create index mention_unit on mention(unit_id);
create index evidence_relation on evidence(relation_id);
create index evidence_unit on evidence(unit_id);
create index relation_src on relation(src);
create index relation_dst on relation(dst);
create index topic_name on topic_fact(topic)
"""


# ---------- open ----------
def open_store(path, create=False):
    """A connection to the store at `path`: read-only, or read-write with `create` (made when missing)."""
    if not create:
        if not os.path.isfile(path):
            raise SystemExit('no graph store at that path (make one with: graph.py init)')
        db = sqlite3.connect(pathlib.Path(path).resolve().as_uri() + '?mode=ro', uri=True, isolation_level=None)
        db.row_factory = sqlite3.Row
        _check_version(db)
        return db
    refuse_unsafe_outputs([path])
    new = not os.path.exists(path)
    if new:
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600))
    os.chmod(path, 0o600)
    db = sqlite3.connect(path, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('pragma foreign_keys = on')
    if new:
        with _write(db):
            for stmt in SCHEMA.split(';'):
                db.execute(stmt)
            db.execute("insert into meta values ('schema_version', ?)", (SCHEMA_VERSION,))
            db.execute("insert into entity (id, type, name) values (?, 'person', 'the author')", (AUTHOR,))
    _check_version(db)
    return db


def _check_version(db):
    row = db.execute("select value from meta where key = 'schema_version'").fetchone()
    if row is None or row[0] != SCHEMA_VERSION:
        raise SystemExit('the graph store has schema version %s, this code needs %s'
                         % (row[0] if row else 'none', SCHEMA_VERSION))


class _write:
    """One write transaction, taken before any read that decides what to write."""

    def __init__(self, db):
        self.db = db

    def __enter__(self):
        self.db.execute('begin immediate')

    def __exit__(self, kind, value, tb):
        self.db.execute('commit' if kind is None else 'rollback')
        return False


# ---------- write ----------
def _resolve(db, eid):
    """The entity an id stands for now, following merges."""
    seen = set()
    while eid not in seen:
        seen.add(eid)
        row = db.execute('select new_id from redirect where old_id = ?', (eid,)).fetchone()
        if row is None:
            return eid
        eid = row[0]
    raise ValueError('redirect loop at entity %d' % eid)


def _entity_row(db, eid):
    return db.execute('select * from entity where id = ?', (eid,)).fetchone()


def _drop_unit(db, unit):
    for table in ('evidence', 'mention', 'maybe_same', 'topic_fact', 'unit_page'):
        db.execute('delete from %s where unit_id = ?' % table, (unit,))
    db.execute('delete from unit where id = ?', (unit,))


def _cleanup(db):
    db.execute('delete from relation where id not in (select relation_id from evidence)')
    gone = [r[0] for r in db.execute(
        'select id from entity where id <> ? and id not in (select entity_id from mention) '
        'and id not in (select src from relation) and id not in (select dst from relation)', (AUTHOR,))]
    for eid in gone:
        db.execute('delete from maybe_same where a = ? or b = ?', (eid, eid))
        db.execute('delete from redirect where new_id = ?', (eid,))
        db.execute('delete from entity where id = ?', (eid,))
    # an entity keeps its name while some mention still carries it; else it takes its most frequent name
    for e in db.execute('select id, name from entity where id <> ?', (AUTHOR,)).fetchall():
        names = collections.Counter(r[0] for r in db.execute('select name from mention where entity_id = ?',
                                                             (e['id'],)))
        if names and e['name'] not in names:
            best = sorted(names.items(), key=lambda x: (-x[1], x[0]))[0][0]
            db.execute('update entity set name = ? where id = ?', (best, e['id']))


def _maybe_key(maybe):
    return ','.join(str(m) for m in sorted(maybe))


def _find_or_add_relation(db, src, dst, typ, start, end):
    row = db.execute('select id from relation where src = ? and dst = ? and type = ? and start is ? and end is ?',
                     (src, dst, typ, start, end)).fetchone()
    if row:
        return row[0]
    return db.execute('insert into relation (src, dst, type, start, end) values (?, ?, ?, ?, ?)',
                      (src, dst, typ, start, end)).lastrowid


def ingest(db, rec, now):
    """Store a parsed record. `now` maps each live page id to (text sha256, date). The record's pages must be live
    and unchanged (text and date) since they were read; a page belongs to one unit only. All or nothing."""
    with _write(db):
        for i, (pid, digest, date) in enumerate(rec.pages, 1):
            if pid not in now:
                raise ValueError('page %d of the unit is not a live page' % i)
            if now[pid][0] != digest:
                raise ValueError('page %d of the unit changed since it was read (read it again)' % i)
            if now[pid][1] != date:
                raise ValueError('page %d of the unit has a new date since it was read (read it again)' % i)
            row = db.execute('select unit_id from unit_page where page_id = ?', (pid,)).fetchone()
            if row and row[0] != rec.unit:
                raise ValueError('page %d of the unit is already read in another unit' % i)
        # a re-read of this unit keeps the ids its own new entities had (same ref, type and name)
        prior = {r['ref']: r for r in db.execute(
            'select m.ref, m.entity_id, m.name, m.created, m.maybe, e.type from mention m '
            'join entity e on e.id = m.entity_id where m.unit_id = ?', (rec.unit,))}
        _drop_unit(db, rec.unit)
        db.execute('insert into unit values (?, ?, ?, ?)',
                   (rec.unit, rec.reader, rec.ruleset, time.strftime('%Y-%m-%dT%H:%M:%S')))
        for i, (pid, digest, date) in enumerate(rec.pages):
            db.execute('insert into unit_page values (?, ?, ?, ?, ?)', (rec.unit, pid, digest, date, i))
        ids = {'author': AUTHOR}
        for n, e in enumerate(rec.entities, 1):
            if e.match is not None:
                eid = _resolve(db, e.match)
                row = _entity_row(db, eid)
                if row is None:
                    raise ValueError('entity %d: match names no entity %d' % (n, e.match))
                if row['type'] != e.type:
                    raise ValueError('entity %d: match %d is of type %s, the record says %s'
                                     % (n, e.match, row['type'], e.type))
            else:
                # the same reading again keeps the entity this unit created; a withdrawn match or a changed
                # maybe list is a new reading and gets a new entity
                old = prior.get(e.ref)
                eid = None
                if (old and old['created'] and old['maybe'] == _maybe_key(e.maybe) and old['type'] == e.type
                        and old['name'].casefold() == e.name.casefold()):
                    eid = _resolve(db, old['entity_id'])
                    if _entity_row(db, eid) is None:
                        eid = None
                if eid is None:
                    eid = db.execute('insert into entity (type, name) values (?, ?)', (e.type, e.name)).lastrowid
            ids[e.ref] = eid
            db.execute('insert into mention values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                       (rec.unit, eid, e.ref, e.name, e.kind, e.note, e.status, e.reason, int(e.match is None),
                        _maybe_key(e.maybe)))
        for n, e in enumerate(rec.entities, 1):
            for other in e.maybe:
                oid = _resolve(db, other)
                row = _entity_row(db, oid)
                if row is None:
                    raise ValueError('entity %d: maybe names no entity %d' % (n, other))
                if row['type'] != e.type:
                    raise ValueError('entity %d: maybe %d is of another type' % (n, other))
                a, b = sorted((ids[e.ref], oid))
                if a != b:
                    db.execute('insert or ignore into maybe_same values (?, ?, ?, ?)', (a, b, rec.unit, e.status))
        for n, r in enumerate(rec.relations, 1):
            if ids[r.src] == ids[r.dst]:
                raise ValueError('relation %d links an entity to itself (its two refs are one entity)' % n)
            rid = _find_or_add_relation(db, ids[r.src], ids[r.dst], r.type, r.start, r.end)
            db.execute('insert into evidence values (?, ?, ?, ?, ?)', (rid, rec.unit, r.when, r.status, r.reason))
        for t in rec.topics:
            db.execute('insert into topic_fact values (?, ?, ?, ?, ?, ?)',
                       (rec.unit, t.topic, t.role, t.status, t.reason, rec.ruleset))
        _cleanup(db)


def stale(db, now):
    """Pages to read: `unread` (live, never read), `changed` (text differs), `redated` (same text, new date),
    `gone` (read, no longer live), and `units`, the stored units that cite a changed, redated or gone page."""
    stored = {r['page_id']: r for r in db.execute('select * from unit_page')}
    out = {'unread': sorted(set(now) - set(stored)), 'changed': [], 'redated': [], 'gone': []}
    units = set()
    for pid, row in stored.items():
        if pid not in now:
            out['gone'].append(pid)
        elif now[pid][0] != row['text_sha256']:
            out['changed'].append(pid)
        elif now[pid][1] != row['date']:
            out['redated'].append(pid)
        else:
            continue
        units.add(row['unit_id'])
    for k in ('changed', 'redated', 'gone'):
        out[k].sort()
    out['units'] = sorted(units)
    return out


def unit(db, unit_id):
    """A stored unit: its pages in reading order (with the fingerprint and date they were read with), reader and
    rule set; None when there is no such unit."""
    u = db.execute('select * from unit where id = ?', (unit_id,)).fetchone()
    if u is None:
        return None
    pages = [{'id': r['page_id'], 'text_sha256': r['text_sha256'], 'date': r['date']}
             for r in db.execute('select * from unit_page where unit_id = ? order by ord', (unit_id,))]
    return {'unit': unit_id, 'reader': u['reader'], 'ruleset': u['ruleset'], 'read_at': u['read_at'], 'pages': pages}


def prune(db, now, confirm_gone, allow_large=False):
    """Remove every unit that cites a page no longer live; returns their ids. `confirm_gone` must equal the number
    of read pages that are gone, so an incomplete page copy cannot erase the graph."""
    with _write(db):
        rows = db.execute('select unit_id, page_id from unit_page').fetchall()
        gone = [r for r in rows if r['page_id'] not in now]
        hit = {r['unit_id'] for r in gone}
        lost = sum(1 for r in rows if r['unit_id'] in hit)        # pages whose readings the prune removes
        if lost > MAX_PRUNE_SHARE * len(rows) and not allow_large:
            raise ValueError('%d gone pages would remove the readings of %d of %d read pages: that looks like an '
                             'incomplete copy; export it again (or allow a large prune)' % (len(gone), lost, len(rows)))
        if len(gone) != confirm_gone:
            raise ValueError('%d read pages are gone from the page copy, not %d: check the copy is complete, then '
                             'confirm the real number' % (len(gone), confirm_gone))
        units = sorted({r['unit_id'] for r in gone})
        for u in units:
            _drop_unit(db, u)
        _cleanup(db)
    return units


def merge(db, keep, drop):
    """Make `drop` part of `keep`: its mentions and relations move over (its names become other names of `keep`),
    and a later record that names `drop` is sent to `keep`. Relations between the two are removed."""
    with _write(db):
        keep, drop = _resolve(db, keep), _resolve(db, drop)
        if drop == AUTHOR:
            raise ValueError('the author cannot be merged into another entity')
        a, b = _entity_row(db, keep), _entity_row(db, drop)
        if a is None or b is None:
            raise ValueError('no entity %d' % (keep if a is None else drop))
        if keep == drop:
            raise ValueError('an entity cannot be merged with itself')
        if a['type'] != b['type']:
            raise ValueError('cannot merge a %s with a %s (different type)' % (a['type'], b['type']))
        db.execute('update mention set entity_id = ? where entity_id = ?', (keep, drop))
        for r in db.execute('select * from relation where src = ? or dst = ?', (drop, drop)).fetchall():
            src = keep if r['src'] == drop else r['src']
            dst = keep if r['dst'] == drop else r['dst']
            rid = _find_or_add_relation(db, src, dst, r['type'], r['start'], r['end']) if src != dst else None
            if rid is None:
                db.execute('delete from evidence where relation_id = ?', (r['id'],))
            else:
                db.execute('update evidence set relation_id = ? where relation_id = ?', (rid, r['id']))
            if rid != r['id']:
                db.execute('delete from relation where id = ?', (r['id'],))
        for r in db.execute('select * from maybe_same where a = ? or b = ?', (drop, drop)).fetchall():
            db.execute('delete from maybe_same where a = ? and b = ? and unit_id = ?', (r['a'], r['b'], r['unit_id']))
            x, y = sorted((keep if r['a'] == drop else r['a'], keep if r['b'] == drop else r['b']))
            if x != y:
                db.execute('insert or ignore into maybe_same values (?, ?, ?, ?)', (x, y, r['unit_id'], r['status']))
        db.execute('update redirect set new_id = ? where new_id = ?', (keep, drop))
        db.execute('insert or replace into redirect values (?, ?)', (drop, keep))
        db.execute('delete from entity where id = ?', (drop,))
        _cleanup(db)


# ---------- read ----------
def _visible(status, include_set_aside):
    return include_set_aside or status != 'set-aside'


def _best(statuses):
    return min(statuses, key=STATUS_RANK.get)


def _unit_dates(db):
    return {r[0]: r[1] for r in db.execute('select unit_id, min(date) from unit_page group by unit_id')}


def _unit_pages(db):
    pages = collections.defaultdict(list)
    for r in db.execute('select unit_id, page_id from unit_page order by unit_id, ord'):
        pages[r[0]].append(r[1])
    return pages


def _mentions(db, eid, include_set_aside):
    rows = db.execute('select m.*, p.page_id, p.date from mention m join unit_page p on p.unit_id = m.unit_id '
                      'where m.entity_id = ? order by p.date, p.page_id', (eid,)).fetchall()
    return [r for r in rows if _visible(r['status'], include_set_aside)]


def _kind(ms):
    kinds = collections.Counter(k for _, k in {(m['unit_id'], m['kind']) for m in ms if m['kind']})
    return sorted(kinds.items(), key=lambda x: (-x[1], x[0]))[0][0] if kinds else None


def _display_name(db, eid, include_set_aside):
    """The entity's name, unless that name comes only from set-aside readings and those are hidden: then its most
    frequent visible name."""
    e = _entity_row(db, eid)
    if include_set_aside or eid == AUTHOR:
        return e['name']
    names = collections.Counter(r['name'] for r in db.execute(
        'select distinct unit_id, name from mention where entity_id = ? and status <> ?', (eid, 'set-aside')))
    if not names:
        return 'entity %d' % eid          # every name it has comes from a set-aside reading
    if e['name'] in names:
        return e['name']
    return sorted(names.items(), key=lambda x: (-x[1], x[0]))[0][0]


def _shown(db, eid, include_set_aside):
    """An entity is shown when it has a visible mention or relation (the author always)."""
    if include_set_aside or eid == AUTHOR:
        return True
    if db.execute('select 1 from mention where entity_id = ? and status <> ? limit 1', (eid, 'set-aside')).fetchone():
        return True
    return db.execute('select 1 from relation r join evidence v on v.relation_id = r.id where (r.src = ? or r.dst = ?) '
                      'and v.status <> ? limit 1', (eid, eid, 'set-aside')).fetchone() is not None


def _relations(db, eid, include_set_aside):
    names = {}
    out = []
    pages = _unit_pages(db)
    for r in db.execute('select * from relation where src = ? or dst = ?', (eid, eid)).fetchall():
        ev = [e for e in db.execute('select * from evidence where relation_id = ?', (r['id'],))
              if _visible(e['status'], include_set_aside)]
        if not ev:
            continue
        other = r['dst'] if r['src'] == eid else r['src']
        if other not in names:
            names[other] = _display_name(db, other, include_set_aside)
        out.append({'id': r['id'], 'type': r['type'], 'direction': 'out' if r['src'] == eid else 'in',
                    'other': other, 'other_name': names[other], 'start': r['start'], 'end': r['end'],
                    'when': sorted({e['when_text'] for e in ev if e['when_text']}),
                    'status': _best(e['status'] for e in ev),
                    'reasons': sorted({e['reason'] for e in ev if e['reason']}),
                    'units': sorted({e['unit_id'] for e in ev}),
                    'pages': sorted({p for e in ev for p in pages[e['unit_id']]})})
    out.sort(key=lambda x: (x['start'] or '', x['type'], x['other_name']))
    return out


def _names(db, eid, include_set_aside=True):
    return {r['name'] for r in db.execute('select name, status from mention where entity_id = ?', (eid,))
            if _visible(r['status'], include_set_aside)}


def entities(db, type=None, name=None, include_set_aside=False):
    """Entities (optionally of one type, or with a name containing `name`) with their mention count and the first
    and last date they are mentioned. An entity known only from set-aside facts is left out unless asked."""
    out = []
    for e in db.execute('select * from entity order by type, name, id').fetchall():
        if type and e['type'] != type:
            continue
        ms = _mentions(db, e['id'], include_set_aside)
        if e['id'] != AUTHOR and not ms and not _relations(db, e['id'], include_set_aside):
            continue
        if name:
            names = {_display_name(db, e['id'], include_set_aside)} | {m['name'] for m in ms}
            if not any(name.casefold() in n.casefold() for n in names):
                continue
        dates = [m['date'] for m in ms]
        out.append({'id': e['id'], 'type': e['type'], 'kind': _kind(ms),
                    'name': _display_name(db, e['id'], include_set_aside),
                    'mentions': len({m['unit_id'] for m in ms}),
                    'first': min(dates) if dates else None, 'last': max(dates) if dates else None})
    return out


def find(db, name, include_set_aside=False):
    """Shown entities whose name, or a name a reading gave them, is `name` (ignoring case)."""
    key = name.casefold()
    hits = {r['id'] for r in db.execute('select id from entity') if
            _display_name(db, r['id'], include_set_aside).casefold() == key}
    hits |= {r['entity_id'] for r in db.execute('select entity_id, name, status from mention')
             if r['name'].casefold() == key and _visible(r['status'], include_set_aside)}
    return [{'id': i, 'type': _entity_row(db, i)['type'], 'name': _display_name(db, i, include_set_aside)}
            for i in sorted(hits) if _shown(db, i, include_set_aside)]


def _page_list(ms):
    """One row per page (an entity named twice on a page counts once, with its best status)."""
    best = {}
    for m in ms:
        cur = best.get(m['page_id'])
        if cur is None or STATUS_RANK[m['status']] < STATUS_RANK[cur['status']]:
            best[m['page_id']] = m
    rows = sorted(best.values(), key=lambda m: (m['date'], m['page_id']))
    return [{'page': m['page_id'], 'date': m['date'], 'unit': m['unit_id'], 'as_written': m['name'],
             'status': m['status'], 'reason': m['reason']} for m in rows]


def entity(db, eid, include_set_aside=False):
    """Everything known about one entity, or None (also for one known only from set-aside facts)."""
    e = _entity_row(db, eid)
    if e is None or not _shown(db, eid, include_set_aside):
        return None
    ms = _mentions(db, eid, include_set_aside)
    dates = [m['date'] for m in ms]
    maybe = set()
    for r in db.execute('select a, b, status from maybe_same where a = ? or b = ?', (eid, eid)):
        other = r['b'] if r['a'] == eid else r['a']
        if _visible(r['status'], include_set_aside) and _shown(db, other, include_set_aside):
            maybe.add(other)
    name = _display_name(db, eid, include_set_aside)
    return {
        'id': eid, 'type': e['type'], 'kind': _kind(ms), 'name': name,
        'aliases': sorted({m['name'] for m in ms} - {name}),
        'notes': sorted({m['note'] for m in ms if m['note']}),
        'first': min(dates) if dates else None, 'last': max(dates) if dates else None,
        'pages': _page_list(ms),
        'relations': _relations(db, eid, include_set_aside),
        'maybe_same': [{'id': i, 'name': _display_name(db, i, include_set_aside)} for i in sorted(maybe)],
    }


def timeline(db, eid, include_set_aside=False):
    """Dated events of an entity in order: relation starts and ends (dates from the text) and the units it is
    mentioned in (dates of their pages)."""
    items = []
    for r in _relations(db, eid, include_set_aside):
        for key in ('start', 'end'):
            if r[key]:
                items.append({'date': r[key], 'kind': 'relation-' + key, 'type': r['type'], 'direction': r['direction'],
                              'other': r['other'], 'other_name': r['other_name'], 'status': r['status'],
                              'pages': r['pages']})
    best = {}
    for m in _mentions(db, eid, include_set_aside):
        cur = best.get(m['unit_id'])
        if cur is None or STATUS_RANK[m['status']] < STATUS_RANK[cur['status']]:
            best[m['unit_id']] = m
    pages = _unit_pages(db)
    dates = _unit_dates(db)
    for u, m in best.items():
        items.append({'date': dates[u], 'kind': 'mention', 'unit': u, 'pages': pages[u], 'as_written': m['name'],
                      'status': m['status']})
    items.sort(key=lambda x: (x['date'], x['kind']))
    return items


def path(db, a, b, max_hops=6, include_set_aside=False):
    """The shortest chain of relations from entity a to entity b (either direction), or None."""
    if a == b:
        return []
    prev = {a: None}
    frontier = [a]
    for _ in range(max_hops):
        nxt = []
        for node in frontier:
            for r in _relations(db, node, include_set_aside):
                if r['other'] in prev:
                    continue
                prev[r['other']] = (node, r)
                if r['other'] == b:
                    steps = []
                    cur = b
                    while prev[cur] is not None:
                        here, rel = prev[cur]
                        src, dst = (here, cur) if rel['direction'] == 'out' else (cur, here)
                        steps.append({'from': src, 'from_name': _display_name(db, src, include_set_aside),
                                      'type': rel['type'], 'to': dst,
                                      'to_name': _display_name(db, dst, include_set_aside), 'start': rel['start'],
                                      'end': rel['end'], 'status': rel['status'], 'pages': rel['pages']})
                        cur = here
                    return steps[::-1]
                nxt.append(r['other'])
        frontier = nxt
    return None


def related(db, eid, include_set_aside=False):
    """Entities mentioned in the same units as this one, by how many units they share."""
    units = {m['unit_id'] for m in _mentions(db, eid, include_set_aside)}
    shared = collections.defaultdict(set)
    for u in units:
        for r in db.execute('select entity_id, status from mention where unit_id = ?', (u,)):
            if r['entity_id'] != eid and _visible(r['status'], include_set_aside):
                shared[r['entity_id']].add(u)
    rows = [(len(us), i, _entity_row(db, i)['type'], _display_name(db, i, include_set_aside))
            for i, us in shared.items()]
    rows.sort(key=lambda x: (-x[0], x[3], x[1]))
    return [{'id': i, 'type': t, 'name': n, 'shared_units': c} for c, i, t, n in rows]


def roster(db, type=None):
    """The entities a reader may match against: id, type, kind, name, other names, notes and how many units
    mention each. Set-aside readings are left out."""
    out = []
    for e in db.execute('select * from entity order by type, name, id').fetchall():
        if type and e['type'] != type:
            continue
        ms = [m for m in db.execute('select * from mention where entity_id = ?', (e['id'],)).fetchall()
              if m['status'] != 'set-aside']
        if e['id'] != AUTHOR and not ms:
            continue
        name = _display_name(db, e['id'], False)
        out.append({'id': e['id'], 'type': e['type'], 'kind': _kind(ms), 'name': name,
                    'aliases': sorted({m['name'] for m in ms} - {name}),
                    'notes': sorted({m['note'] for m in ms if m['note']}),
                    'mentions': len({m['unit_id'] for m in ms})})
    return out


def topic(db, name, include_unsure=True, include_set_aside=False):
    """The units judged under a topic, in date order, with role, status and pages."""
    pages = _unit_pages(db)
    dates = _unit_dates(db)
    out = []
    for t in db.execute('select * from topic_fact where topic = ?', (name,)):
        if t['status'] == 'unsure' and not include_unsure:
            continue
        if not _visible(t['status'], include_set_aside):
            continue
        out.append({'unit': t['unit_id'], 'date': dates[t['unit_id']], 'role': t['role'], 'status': t['status'],
                    'reason': t['reason'], 'ruleset': t['ruleset'], 'pages': pages[t['unit_id']]})
    out.sort(key=lambda x: (x['date'], x['unit']))
    return out


def topics(db, include_set_aside=False):
    """Each topic with how many units carry it, by their best status there."""
    best = {}
    for r in db.execute('select topic, unit_id, status from topic_fact'):
        if not _visible(r['status'], include_set_aside):
            continue
        key = (r['topic'], r['unit_id'])
        if key not in best or STATUS_RANK[r['status']] < STATUS_RANK[best[key]]:
            best[key] = r['status']
    out = collections.defaultdict(collections.Counter)
    for (t, _), status in best.items():
        out[t][status] += 1
    return {k: dict(v) for k, v in sorted(out.items())}
