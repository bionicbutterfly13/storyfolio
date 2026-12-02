#!/usr/bin/env python3
"""Command line for the journal graph: build it from readers' records, and query it (for an outside agent).

Standard library only. Output is JSON. Writing commands (init, ingest, prune, merge) need a store path outside
any git work tree. Query commands open the store read-only. `page`, `context` and `reader-input` print page text,
which is private: they are for the agent that reads the journal; to keep it in a file use `--out` (refused inside
a git work tree, mode 600), never a shell redirect into a repository. Errors name positions, never values.

Pages come from the page copy (`--pages`, the JSONL written by fork/proto/export_pages.py: live pages only).
A page's fingerprint is the sha256 of its text (UTF-8) as stored in Immich.
"""
import argparse
import hashlib
import json
import os
import sqlite3
import stat
import sys
import time

import records
import store

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'proto'))
import lexical  # noqa: E402
import pages as page_copy  # noqa: E402
from export_pages import refuse_unsafe_outputs  # noqa: E402


def fingerprint(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def load_pages(path):
    return {p.id: p for p in page_copy.load_pages(path)}


def live(pages):
    return {pid: (fingerprint(p.text), p.date) for pid, p in pages.items()}


def stdout_file():
    """The path of the regular file stdout is redirected to, '' when it is one whose path is unknown, or None when
    stdout is not a regular file (a terminal or a pipe, as an agent reads it)."""
    try:
        fd = sys.stdout.fileno()
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None
    except (AttributeError, OSError, ValueError):
        return None                       # not a real file (captured in a test)
    try:
        if sys.platform == 'darwin':
            import fcntl
            return fcntl.fcntl(fd, 50, b'\0' * 1024).split(b'\0', 1)[0].decode()   # F_GETPATH
        return os.readlink('/proc/self/fd/%d' % fd)
    except OSError:
        return ''


def emit(obj, out=None, inputs=()):
    """Print JSON, or write it to `out`: a new file (never an existing one, so never an input), mode 600, outside
    any git work tree. Output names entities and may hold page text, so stdout redirected into a file inside a git
    work tree (or to a file whose path cannot be checked) is refused."""
    text = json.dumps(obj, ensure_ascii=False, indent=1) + '\n'
    if out is None:
        target = stdout_file()
        if target == '':
            raise SystemExit('stdout goes to a file whose place cannot be checked: use --out')
        if target:
            refuse_unsafe_outputs([target])
        sys.stdout.write(text)
        return
    if any(os.path.realpath(out) == os.path.realpath(i) for i in inputs if i):
        raise SystemExit('--out may not be one of the inputs')
    refuse_unsafe_outputs([out])
    try:
        fd = os.open(out, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600)
    except FileExistsError:
        raise SystemExit('--out exists already: give a new file') from None
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        f.write(text)


def pick(db, key, out=None, inputs=()):
    """An entity id from an id or a name; exits 2 listing the candidates when a name is ambiguous."""
    if key.isdigit():
        if int(key) > records.MAX_ID:
            raise SystemExit('no entity with that id')
        eid = store._resolve(db, int(key))
        if store._entity_row(db, eid) is None:
            raise SystemExit('no entity with that id')
        return eid
    hits = store.find(db, key)
    if not hits:
        hits = store.entities(db, name=key)
    if len(hits) == 1:
        return hits[0]['id']
    if not hits:
        raise SystemExit('no entity with that name')
    emit({'candidates': hits}, out, inputs)
    sys.exit(2)


# ---------- commands ----------
def cmd_init(a):
    store.open_store(a.store, create=True).close()
    print('store ready')


def cmd_reader_input(a):
    pages = load_pages(a.pages)
    missing = [p for p in a.page if p not in pages]
    if missing:
        raise SystemExit('%d of the pages are not live pages' % len(missing))
    db = store.open_store(a.store)
    emit({'pages': [{'id': p, 'date': pages[p].date, 'text_sha256': fingerprint(pages[p].text),
                     'text': pages[p].text} for p in a.page],
          'roster': store.roster(db, a.type)}, a.out, (a.pages, a.store))


def cmd_ingest(a):
    now = live(load_pages(a.pages))
    db = store.open_store(a.store, create=True)
    stored = failed = 0
    for path in a.records:
        with open(path, encoding='utf-8') as f:
            for n, line in enumerate(f, 1):
                if not line.strip():
                    continue
                where = '%s line %d' % (os.path.basename(path), n)
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    print('%s: invalid JSON' % where, file=sys.stderr)
                    failed += 1
                    continue
                try:
                    store.ingest(db, records.parse_record(obj), now)
                    stored += 1
                except (ValueError, TypeError) as e:
                    print('%s: %s' % (where, e), file=sys.stderr)
                    failed += 1
    print('stored %d, refused %d' % (stored, failed))
    return 1 if failed else 0


def cmd_stale(a):
    db = store.open_store(a.store)
    st = store.stale(db, live(load_pages(a.pages)))
    if not a.list:
        emit({k: len(v) for k, v in st.items()})
        return
    st['unit_pages'] = {u: [p['id'] for p in store.unit(db, u)['pages']] for u in st['units']}
    emit(st)


def cmd_unit(a):
    got = store.unit(store.open_store(a.store), a.unit)
    if got is None:
        raise SystemExit('no such unit')
    emit(got)


def cmd_prune(a):
    db = store.open_store(a.store, create=True)
    try:
        emit({'removed_units': store.prune(db, live(load_pages(a.pages)), a.confirm_gone, a.allow_large)})
    except ValueError as e:
        raise SystemExit(str(e))


def cmd_merge(a):
    db = store.open_store(a.store, create=True)
    for key in (a.keep, a.drop):
        if not key.isdigit() or int(key) > records.MAX_ID or store._entity_row(db, store._resolve(db, int(key))) is None:
            raise SystemExit('merge takes the ids of two existing entities')
    backup = '%s.before-merge-%s' % (a.store, time.strftime('%Y%m%d-%H%M%S'))
    refuse_unsafe_outputs([backup])
    os.close(os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, 'O_NOFOLLOW', 0), 0o600))
    copy = sqlite3.connect(backup)
    db.backup(copy)
    copy.close()
    try:
        store.merge(db, int(a.keep), int(a.drop))
    except ValueError as e:
        raise SystemExit(str(e))
    print('merged %s into %s (copy before the merge: %s)' % (a.drop, a.keep, os.path.basename(backup)))


def cmd_roster(a):
    emit(store.roster(store.open_store(a.store), a.type))


def cmd_entities(a):
    emit(store.entities(store.open_store(a.store), a.type, a.name, a.all))


def cmd_entity(a):
    db = store.open_store(a.store)
    emit(store.entity(db, pick(db, a.entity), a.all))


def cmd_timeline(a):
    db = store.open_store(a.store)
    emit(store.timeline(db, pick(db, a.entity), a.all))


def cmd_related(a):
    db = store.open_store(a.store)
    emit(store.related(db, pick(db, a.entity), a.all))


def cmd_path(a):
    db = store.open_store(a.store)
    emit(store.path(db, pick(db, a.a), pick(db, a.b), a.max_hops, a.all))


def cmd_topic(a):
    emit(store.topic(store.open_store(a.store), a.topic, not a.sure_only, a.all))


def cmd_topics(a):
    emit(store.topics(store.open_store(a.store), a.all))


def cmd_page(a):
    pages = load_pages(a.pages)
    if a.page not in pages:
        raise SystemExit('not a live page')
    p = pages[a.page]
    emit({'id': p.id, 'date': p.date, 'text': p.text}, a.out, (a.pages,))


def cmd_search(a):
    pages = load_pages(a.pages)
    bm = lexical.Bm25([(p.id, p.clean) for p in pages.values()])
    hits = sorted(bm.scores(a.query).items(), key=lambda x: (-x[1], x[0]))[:a.limit]
    emit([{'page': pid, 'date': pages[pid].date, 'score': round(s, 3)} for pid, s in hits])


def cmd_context(a):
    """One entity's facts with the text of the pages behind them (newest last), for writing an answer."""
    db = store.open_store(a.store)
    pages = load_pages(a.pages)
    inputs = (a.pages, a.store)
    db.execute('begin')                   # one snapshot: the facts and the fingerprints they were read with
    try:
        info = store.entity(db, pick(db, a.entity, a.out, inputs), a.all)
        read = {r['page_id']: r for r in db.execute('select page_id, text_sha256, date from unit_page')}
    finally:
        db.execute('commit')
    cited = [p['page'] for p in info['pages']]
    for r in info['relations']:
        cited.extend(r['pages'])
    cited = list(dict.fromkeys(cited))
    gone = [i for i in cited if i not in pages]

    def changed(i):
        r = read.get(i)
        return r is not None and (r['text_sha256'] != fingerprint(pages[i].text) or r['date'] != pages[i].date)
    ids = sorted((i for i in cited if i in pages), key=lambda i: (pages[i].date, i))
    keep = ids[:a.max_pages]
    emit({'entity': info,
          'texts': [{'id': i, 'date': pages[i].date, 'changed_since_read': changed(i), 'text': pages[i].text}
                    for i in keep],
          'texts_left_out': len(ids) - len(keep),
          'cited_pages_changed_since_read': sorted(i for i in ids if changed(i)),
          'cited_pages_gone': len(gone)}, a.out, inputs)


def parser():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    sub = ap.add_subparsers(dest='cmd', required=True)

    def add(name, fn, store_arg=True, pages=False, all_flag=False):
        p = sub.add_parser(name)
        if store_arg:
            p.add_argument('--store', required=True, help='graph store (SQLite file in the private data folder)')
        if pages:
            p.add_argument('--pages', required=True, help='page copy (pages.jsonl)')
        if all_flag:
            p.add_argument('--all', action='store_true', help='include facts set aside by a rule')
        p.set_defaults(fn=fn)
        return p

    add('init', cmd_init)
    p = add('reader-input', cmd_reader_input, pages=True)
    p.add_argument('page', nargs='+')
    p.add_argument('--type', choices=records.TYPES)
    p.add_argument('--out', help='write here (private folder) instead of printing')
    p = add('ingest', cmd_ingest, pages=True)
    p.add_argument('records', nargs='+', help='JSONL files, one record per line')
    p = add('stale', cmd_stale, pages=True)
    p.add_argument('--list', action='store_true', help='list page and unit ids, not only counts')
    p = add('prune', cmd_prune, pages=True)
    p.add_argument('--confirm-gone', type=int, required=True,
                   help='the number of read pages gone from the copy (from stale); guards against a partial copy')
    p.add_argument('--allow-large', action='store_true',
                   help='allow removing more than 2%% of the read pages (only after checking the copy is complete)')
    p = add('unit', cmd_unit)
    p.add_argument('unit')
    p = add('merge', cmd_merge)
    p.add_argument('keep')
    p.add_argument('drop')
    p = add('roster', cmd_roster)
    p.add_argument('--type', choices=records.TYPES)
    p = add('entities', cmd_entities, all_flag=True)
    p.add_argument('--type', choices=records.TYPES)
    p.add_argument('--name', help='part of a name or alias')
    for name, fn in (('entity', cmd_entity), ('timeline', cmd_timeline), ('related', cmd_related)):
        add(name, fn, all_flag=True).add_argument('entity', help='entity id or name')
    p = add('path', cmd_path, all_flag=True)
    p.add_argument('a')
    p.add_argument('b')
    p.add_argument('--max-hops', type=int, default=6)
    p = add('topic', cmd_topic, all_flag=True)
    p.add_argument('topic')
    p.add_argument('--sure-only', action='store_true')
    add('topics', cmd_topics, all_flag=True)
    p = add('page', cmd_page, store_arg=False, pages=True)
    p.add_argument('page')
    p.add_argument('--out', help='write here (private folder) instead of printing')
    p = add('search', cmd_search, store_arg=False, pages=True)
    p.add_argument('query')
    p.add_argument('--limit', type=int, default=20)
    p = add('context', cmd_context, pages=True, all_flag=True)
    p.add_argument('entity')
    p.add_argument('--max-pages', type=int, default=30)
    p.add_argument('--out', help='write here (private folder) instead of printing')
    return ap


def main(argv=None):
    a = parser().parse_args(argv)
    return a.fn(a) or 0


if __name__ == '__main__':
    sys.exit(main())
