#!/usr/bin/env python3
"""Judging queries that ask for one event (or have no answer) on a pool of pages several runs return.

Standard library only. Prints query ids and numbers only; outputs must be outside any git work tree.

For such a query the relevant pages are few, so they are found by pooling: per query, the first --depth pages
of every pooling run (run_offline.py run files). Readers then answer, per (query, page) pair, whether the page
answers the query: a pass of batches.py with format choice (for example y, p, n, with ? allowed), the items being
"<query id>|<page id>" grouped by query. Two passes read every pair (give them other --shuffle-seed values and
--shuffle-groups so position tells nothing), a third reads the pairs where they differ.

  pooled.py pool --queries Q --kinds single-event,no-answer --depth 20 [--allow-short] --out pool.json RUN.json ...
  pooled.py items --pool pool.json --queries Q --out items.json
      The pairs as items; each query's heading is its wording (and the search wording when it differs).
  pooled.py merge --pool pool.json --a <pass> --b <pass> [--c <pass>] [--partial] [--items-out third.json]
          [--out final.json]
      A pair is settled when two readers give the same answer and not both add ?; anything else is "unsure"
      (settle). --items-out writes the pairs where A and B differ, for a third reader; --out needs every pair
      read by A and B, and by C where they differ: {"labels": {query: {page: answer or "unsure"}}, "votes"}.
  pooled.py key --queries Q --kinds K --cap N [--final final.json] [--wording original|simplified]
          [--yes y --part p --no n] --out key.json
      A queries file run_offline.py reads: relevant = yes, judged_partial = part or unsure, judged_not = no.
      Without --final every label set is empty (the file the pooling runs are made from).
  pooled.py confirm --final final.json --queries Q --kind single-event --pages P --order O
          [--link-format URL] --out confirm.json
      Per query of that kind, the pages settled yes, unsure and part, in stored order, with date and link, to confirm by hand.

Top-10 results per kind of query of runs scored with the key: summarize_runs.py --by-category.
"""
import argparse
import sys

import answer_key
import rules as rules_mod

UNSURE = 'unsure'


def pool(runs, query_ids, depth, allow_short=False):
    """({query id: sorted page ids}, short): the union of the first `depth` pages each run returned per query.
    Every run must hold every query; a list shorter than depth is refused unless allow_short (a word ranking
    returns only pages holding a query word); short counts them."""
    if isinstance(depth, bool) or not isinstance(depth, int) or depth < 1:
        raise ValueError('the depth is a whole number from 1')
    got = {q: set() for q in query_ids}
    short = 0
    for n, run in enumerate(runs, 1):
        records = run.get('queries', [])
        returned = {str(r['id']): r['returned'] for r in records}
        if len(returned) != len(records):
            raise ValueError('run %d holds a query twice' % n)
        missing = [q for q in query_ids if q not in returned]
        if missing:
            raise ValueError('run %d lacks %d of the queries' % (n, len(missing)))
        for q in query_ids:
            if len(returned[q]) < depth:
                if not allow_short:
                    raise ValueError('run %d returned fewer than %d pages for a query' % (n, depth))
                short += 1
            got[q] |= set(returned[q][:depth])
    return {q: sorted(v) for q, v in got.items()}, short


def settle(votes):
    """The answer two readers give alike, unless both add ?; else 'unsure'. votes: [{'answer', 'unsure'}, ...]."""
    if len(votes) not in (2, 3):
        raise ValueError('a pair is settled from two or three answers')
    for answer in dict.fromkeys(v['answer'] for v in votes):
        same = [v for v in votes if v['answer'] == answer]
        if len(same) >= 2:
            return UNSURE if all(v['unsure'] for v in same) else answer
    return UNSURE


def _queries(doc, kinds=None):
    """The queries of a queries file, of `kinds` when given."""
    items = doc.get('queries') if isinstance(doc, dict) else None
    if not isinstance(items, list) or not all(isinstance(q, dict) and isinstance(q.get('id'), str) for q in items):
        raise ValueError('the queries file holds {"queries": [{"id", "kind", "original", "simplified"}]}')
    return [q for q in items if kinds is None or q.get('kind') in kinds]


def key(queries, kinds, wording, cap, labels, yes='y', part='p', no='n'):
    """A queries file for the queries of `kinds` with the settled `labels` ({query: {page: answer}})."""
    if wording not in answer_key.WORDINGS:
        raise ValueError('wording must be one of %s' % ', '.join(answer_key.WORDINGS))
    chosen = _queries(queries, kinds)
    unknown = set(labels) - {q['id'] for q in chosen}
    if unknown:
        raise ValueError('%d labelled queries are not among the queries of those kinds' % len(unknown))
    out = []
    for q in chosen:
        if not isinstance(q.get(wording), str) or not q[wording].strip():
            raise ValueError('query %s has no %s wording' % (q['id'], wording))
        lab = labels.get(q['id'], {})
        bad = {a for a in lab.values() if a not in (yes, part, no, UNSURE)}
        if bad:
            raise ValueError('query %s: answers other than %s, %s, %s or unsure' % (q['id'], yes, part, no))

        def pick(*states):
            return sorted(p for p, a in lab.items() if a in states)
        out.append({'id': q['id'], 'query': q[wording], 'mode': 'related', 'category': q['kind'], 'cap': cap,
                    'relevant': pick(yes), 'irrelevant': [], 'judged_partial': pick(part, UNSURE),
                    'judged_not': pick(no)})
    return {'queries': out}


# ---------- commands ----------
def _write(out, obj, inputs):
    import batches                      # imported here: the pure functions above need no files
    batches.guard_outputs([out], inputs)
    batches.write_json(out, obj, inputs)


def _kinds(text):
    kinds = tuple(k for k in text.split(',') if k)
    if not kinds:
        raise SystemExit('give at least one kind')
    return kinds


def cmd_pool(args):
    import batches
    batches.guard_outputs([args.out], [args.queries] + args.runs)
    try:
        ids = [q['id'] for q in _queries(rules_mod.read_json(args.queries), _kinds(args.kinds))]
        if not ids:
            raise ValueError('no query of those kinds')
        got, short = pool([rules_mod.read_json(p) for p in args.runs], ids, args.depth, args.allow_short)
    except (ValueError, KeyError, TypeError) as e:
        raise SystemExit('error: %s' % e)
    _write(args.out, {'depth': args.depth, 'runs': len(args.runs), 'pool': got}, [args.queries] + args.runs)
    sizes = [len(v) for v in got.values()]
    for q in ids:
        print('%s pages %d' % (q, len(got[q])))
    print('runs %d, short lists %d' % (len(args.runs), short))
    print('pairs %d, per query min %d max %d, distinct pages %d' % (sum(sizes), min(sizes), max(sizes),
                                                                  len(set().union(*got.values()))))


def _pool(path):
    doc = rules_mod.read_json(path)
    got = doc.get('pool')
    if not isinstance(got, dict) or not all(isinstance(v, list) for v in got.values()):
        raise ValueError('a pool file holds {"pool": {query id: [page id, ...]}}')
    return got


def cmd_items(args):
    try:
        got = _pool(args.pool)
        by_id = {q['id']: q for q in _queries(rules_mod.read_json(args.queries))}
        unknown = [q for q in got if q not in by_id]
        if unknown:
            raise ValueError('%d pooled queries are not in the queries file' % len(unknown))
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    items, headings = [], {}
    for q, pages in got.items():
        items += [{'id': '%s|%s' % (q, p), 'page': p, 'group': q} for p in pages]
        headings[q] = heading(by_id[q])
    _write(args.out, {'items': items, 'headings': headings}, [args.pool, args.queries])
    print('items %d, queries %d' % (len(items), len(got)))


def heading(query):
    """What the readers of a query are shown above its pages: its id and wording (and the search wording when it
    differs). merge records it, and key and confirm compare it with the queries file."""
    text, typed = query.get('original', ''), query.get('simplified')
    return 'query %s: %s%s' % (query['id'], text, ' (search wording: %s)' % typed if typed and typed != text else '')


def _labels(path, queries):
    """The settled labels of a final file (pooled.py merge --out). Refuses a file without them, and labels settled
    under another wording of a query than the queries file gives now (the readers answered another question)."""
    final = rules_mod.read_json(path)
    labels, asked = final.get('labels'), final.get('headings')
    if not isinstance(labels, dict) or not all(isinstance(v, dict) for v in labels.values()):
        raise ValueError('the --final file holds no settled labels ({"labels": {query: {page: answer}}})')
    by_id = {q['id']: q for q in _queries(queries)}
    if not isinstance(asked, dict) or any(q not in by_id or asked.get(q) != heading(by_id[q]) for q in labels):
        raise ValueError('labels were settled on another wording of a query than the queries file gives: judge it again')
    return labels


def _choice(path, partial):
    import batches
    doc, got = batches.load_pass(path, partial)
    if doc['format']['kind'] != 'choice':
        raise ValueError('a pass of choice answers is needed')
    return doc, got


def cmd_merge(args):
    import batches
    passes = [args.a, args.b] + ([args.c] if args.c else [])
    batches.distinct_passes(passes)
    batches.guard_outputs([args.items_out, args.out], [args.pool], passes=passes)
    inputs = [args.pool]
    try:
        got = _pool(args.pool)
        pairs = ['%s|%s' % (q, p) for q in got for p in got[q]]
        doc_a, a = _choice(args.a, args.partial)
        doc_b, b = _choice(args.b, args.partial)
        docs = [doc_a, doc_b]
        c = {}
        if args.c:
            doc_c, c = _choice(args.c, args.partial)
            docs.append(doc_c)
        batches.same_pages(docs)
        batches.same_lines(docs, {'%s|%s' % (q, p): (p, None, None) for q in got for p in got[q]})   # whole pages
        batches.same_headings(docs, {'%s|%s' % (q, p): q for q in got for p in got[q]})           # one question
        stray = [x for x in list(a) + list(b) + list(c) if x not in set(pairs)]
        if stray:
            raise ValueError('%d answers are for pairs not in the pool' % len(stray))
        both = [x for x in pairs if x in a and x in b]
        differ = [x for x in both if a[x]['answer'] != b[x]['answer']]
        if set(c) - set(differ):
            raise ValueError('the third reader answered pairs where A and B do not differ')
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    print('pairs %d, read by A %d, by B %d, by both %d' % (len(pairs), len(a), len(b), len(both)))
    print('same answer %d, differ %d; third reader read %d of them' % (len(both) - len(differ), len(differ),
                                                                       sum(1 for x in differ if x in c)))
    labels, votes, counts = {}, {}, {}
    for x in both:
        q, _, p = x.partition('|')
        v = [a[x], b[x]] + ([c[x]] if x in c else [])
        state = settle(v)
        labels.setdefault(q, {})[p] = state
        votes.setdefault(q, {})[p] = [[y['answer'], y['unsure']] for y in v]
        counts[state] = counts.get(state, 0) + 1
    print('settled: %s' % ', '.join('%s %d' % kv for kv in sorted(counts.items())))
    if args.items_out:
        if not differ:
            raise SystemExit('A and B differ on no pair: no items written')
        items = [dict(doc_a['items'][x]) for x in doc_a['items'] if x in set(differ)]
        heads = {g: h for g, h in doc_a.get('headings', {}).items() if g in {i['group'] for i in items}}
        _write(args.items_out, {'items': items, 'headings': heads}, inputs)
        print('items for a third reader: %d' % len(items))
    if args.out:
        if len(both) != len(pairs) or any(x not in c for x in differ):
            raise SystemExit('not written: a pair is not read by A and B, or by C where they differ')
        _write(args.out, {'labels': labels, 'votes': votes, 'counts': counts,
                          'headings': {q: doc_a.get('headings', {}).get(q) for q in labels}}, inputs)


def cmd_key(args):
    try:
        queries = rules_mod.read_json(args.queries)
        labels = _labels(args.final, queries) if args.final else {}
        got = key(queries, _kinds(args.kinds), args.wording, args.cap, labels, args.yes, args.part, args.no)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    _write(args.out, dict({'_readme': 'PRIVATE. Never commit. Answer key built by pooled.py key.'}, **got),
           [args.queries, args.final])
    qs = got['queries']
    print('queries %d, relevant %d, partial %d, not %d' % (len(qs), sum(len(q['relevant']) for q in qs),
                                                          sum(len(q['judged_partial']) for q in qs),
                                                          sum(len(q['judged_not']) for q in qs)))


def cmd_confirm(args):
    import batches
    if args.link_format and args.link_format.count('%s') != 1:
        raise SystemExit('--link-format holds %s once, for the page id')
    try:
        queries = rules_mod.read_json(args.queries)
        labels = _labels(args.final, queries)
        chosen = _queries(queries, (args.kind,))
        dates = batches.load_texts(args.pages)[1]
        pos = {p: n for n, p in enumerate(batches.load_order_ids(args.order)[0])}
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    out = []
    for q in chosen:
        lab = labels.get(q['id'], {})

        def pick(state):
            return [dict({'page': p, 'date': dates.get(p)}, **({'link': args.link_format % p} if args.link_format else {}))
                    for p in sorted((p for p, s in lab.items() if s == state), key=lambda p: (pos.get(p, len(pos)), p))]
        out.append({'id': q['id'], 'yes': pick(args.yes), 'unsure': pick(UNSURE), 'part': pick(args.part)})
        print('%s yes %d, unsure %d, part %d' % (q['id'], len(out[-1]['yes']), len(out[-1]['unsure']),
                                                 len(out[-1]['part'])))
    _write(args.out, {'_readme': 'PRIVATE. Never commit. Pages to confirm.', 'questions': out},
           [args.final, args.queries, args.pages, args.order])
    print('queries with a yes page: %d of %d' % (sum(1 for x in out if x['yes']), len(out)))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    po = sub.add_parser('pool', help='pool the pages of several runs per query')
    po.add_argument('--queries', required=True)
    po.add_argument('--kinds', required=True)
    po.add_argument('--depth', type=int, default=20)
    po.add_argument('--allow-short', action='store_true', help='allow runs that return fewer pages than --depth')
    po.add_argument('--out', required=True)
    po.add_argument('runs', nargs='+', metavar='RUN.json')
    po.set_defaults(func=cmd_pool)
    it = sub.add_parser('items', help='the pooled pairs as items for batches.py build')
    it.add_argument('--pool', required=True)
    it.add_argument('--queries', required=True)
    it.add_argument('--out', required=True)
    it.set_defaults(func=cmd_items)
    me = sub.add_parser('merge', help='settle the answers of two or three readers')
    me.add_argument('--pool', required=True)
    me.add_argument('--a', required=True)
    me.add_argument('--b', required=True)
    me.add_argument('--c')
    me.add_argument('--partial', action='store_true')
    me.add_argument('--items-out')
    me.add_argument('--out')
    me.set_defaults(func=cmd_merge)
    ke = sub.add_parser('key', help='a queries file with the settled labels')
    ke.add_argument('--queries', required=True)
    ke.add_argument('--kinds', required=True)
    ke.add_argument('--cap', type=int, required=True, help='the size of the candidate pool the runs rank')
    ke.add_argument('--final')
    ke.add_argument('--wording', default='original', choices=answer_key.WORDINGS)
    ke.add_argument('--out', required=True)
    co = sub.add_parser('confirm', help='the pages settled per query, to confirm by hand')
    co.add_argument('--final', required=True)
    co.add_argument('--queries', required=True)
    co.add_argument('--kind', required=True)
    co.add_argument('--pages', required=True)
    co.add_argument('--order', required=True)
    co.add_argument('--link-format')
    co.add_argument('--out', required=True)
    for sp in (ke, co):
        sp.add_argument('--yes', default='y')
        sp.add_argument('--part', default='p')
        if sp is ke:
            sp.add_argument('--no', default='n')
    ke.set_defaults(func=cmd_key)
    co.set_defaults(func=cmd_confirm)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
