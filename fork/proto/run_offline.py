#!/usr/bin/env python3
"""Rank pages for the 'related' eval queries from stored vectors and score the ranking offline.

Standard library only. Writes a result file the eval harness's compare command accepts.
Query and page text are private: this prints ids, ranks, counts and scores only.
"""
import argparse
import datetime
import json
import os
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'eval'))

import search_eval as ev  # noqa: E402
import rank  # noqa: E402
import vectors  # noqa: E402

METHODS = ('page', 'passage', 'blend')
RECALL_DEPTH = 100


def parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--queries', required=True)
    p.add_argument('--query-vectors', required=True)
    p.add_argument('--out-dir', required=True)
    p.add_argument('--label', required=True)
    p.add_argument('--method', required=True, choices=METHODS)
    p.add_argument('--page-store')
    p.add_argument('--passage-store')
    p.add_argument('--agg', default='max', choices=sorted(rank.AGGS))
    p.add_argument('--alpha', type=float, default=0.5)
    p.add_argument('--pool')
    p.add_argument('--cap', type=int, default=100)
    args = p.parse_args(argv)
    if args.method in ('page', 'blend') and not args.page_store:
        p.error('--method %s needs --page-store' % args.method)
    if args.method in ('passage', 'blend') and not args.passage_store:
        p.error('--method %s needs --passage-store' % args.method)
    return args


def load_pool(path):
    pool = set()
    with open(path, encoding='utf-8') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                pool.add(str(json.loads(line)['id']))
            except (ValueError, KeyError, TypeError):
                raise SystemExit('pool line %d: need a JSON object with an id' % n) from None
    return pool


def load_stores(args):
    stores = {'query': vectors.load_store(args.query_vectors)}
    if args.method in ('page', 'blend'):
        stores['page'] = vectors.load_store(args.page_store)
    if args.method in ('passage', 'blend'):
        stores['passage'] = vectors.load_store(args.passage_store)
    base = stores['query'][0]
    for name, (meta, _) in stores.items():
        if (meta['model_id'], meta['dim']) != (base['model_id'], base['dim']):
            raise SystemExit('%s store differs from the query store in model_id or dim' % name)
    return stores


def score_query(vec, args, stores):
    if args.method == 'page':
        return rank.page_scores(vec, stores['page']), None
    best = rank.passage_page_scores(vec, stores['passage'], args.agg)
    passage = {pid: s for pid, (s, _) in best.items()}
    if args.method == 'blend':
        passage = rank.blend(passage, rank.page_scores(vec, stores['page']), args.alpha)
    return passage, {pid: i for pid, (_, i) in best.items()}


def run_one(q, vec, cap, args, stores, pool):
    t = time.perf_counter()
    scores, best = score_query(vec, args, stores)
    top = rank.ranked(scores, pool, cap)
    ms = round((time.perf_counter() - t) * 1000, 1)
    ids = [pid for pid, _ in top]
    ranks = {r: (ids.index(r) + 1 if r in ids else None) for r in q['relevant']}
    rec = {'id': q['id'], 'mode': q['mode'], 'category': q['category'], 'returned': ids,
           'cold_ms': ms, 'warm_ms': ms, 'capped': len(ids) >= cap}
    rec.update(ev.compute_metrics(q, ids))
    rec['relevant_ranks'] = ranks
    rec['scores'] = [round(s, 4) for _, s in top]
    if q['relevant']:
        rec['recall_at_100'] = len(set(q['relevant']) & set(ids[:RECALL_DEPTH])) / len(q['relevant'])
    found = [r for r in ranks.values() if r is not None]
    rec['first_relevant_rank'] = min(found) if found else None
    if best is not None:
        rec['best_passages'] = [best[pid] for pid in ids]
    return rec


def extra_aggregate(records):
    def agg(rs):
        recalls = [r['recall_at_100'] for r in rs if 'recall_at_100' in r]
        judged = [r for r in rs if 'recall_at_100' in r]
        return {'queries': len(rs),
                'recall_at_100': round(sum(recalls) / len(recalls), 4) if recalls else None,
                'first_relevant_le_10': sum(1 for r in judged if (r['first_relevant_rank'] or 11) <= 10),
                'first_relevant_none': sum(1 for r in judged if r['first_relevant_rank'] is None)}
    cats = sorted({r['category'] for r in records})
    return {'overall': agg(records), 'by_category': {c: agg([r for r in records if r['category'] == c]) for c in cats}}


def image_tag(args):
    tag = 'offline:' + args.method
    if args.method != 'page':
        tag += ':' + args.agg
    if args.method == 'blend':
        tag += ':a%g' % args.alpha
    return tag


def write_result(out_dir, name, result):
    path = os.path.join(out_dir, name)
    ev.refuse_in_git_worktree(path)
    os.makedirs(out_dir, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=out_dir, prefix='.run-', suffix='.tmp')
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w') as f:
            json.dump(result, f, indent=2)
            f.write('\n')
        os.replace(tmp, path)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    return path


def head_text(result):
    lines = []
    for line in ev.summary_text(result).split('\n'):
        if line.startswith('latency ms'):
            break
        lines.append(line)
    return '\n'.join(lines)


def main(argv=None):
    args = parse_args(argv)
    queries = [q for q in ev.load_queries(args.queries) if q['mode'] == 'related']
    stores = load_stores(args)
    qmeta, qdata = stores['query']
    qrow = {qid: i for i, qid in enumerate(qmeta['ids'])}
    for q in queries:
        if q['id'] not in qrow:
            raise SystemExit('query %s has no vector in the query store' % q['id'])
    info = {n: {'count': m['count'], 'source_sha256': m['source_sha256']} for n, (m, _) in stores.items()}
    if 'passage' in stores:
        stores['passage'] = rank.prepare_passages(stores['passage'])
    pool = load_pool(args.pool) if args.pool else None
    records = []
    for q in queries:
        i = qrow[q['id']]
        vec = qdata[i * qmeta['dim']:(i + 1) * qmeta['dim']]
        records.append(run_one(q, vec, q.get('cap') or args.cap, args, stores, pool))
    now = datetime.datetime.now().astimezone()
    extra = extra_aggregate(records)
    result = {'timestamp': now.isoformat(timespec='seconds'), 'base_url': 'offline',
              'server': {'image_tag': image_tag(args), 'version': None, 'embedding_model': qmeta['model_id']},
              'cap': args.cap, 'queries': records, 'aggregate': ev.aggregate(records),
              'latency': ev.latency_summary(records),
              'offline': {'method': args.method, 'agg': None if args.method == 'page' else args.agg,
                          'alpha': args.alpha if args.method == 'blend' else None,
                          'pool_size': len(pool) if pool is not None else None,
                          'stores': info,
                          'extra_aggregate': extra}}
    name = now.strftime('run-%Y%m%d-%H%M%S') + '-' + args.label + '.json'
    path = write_result(args.out_dir, name, result)
    print(head_text(result))
    print('extra: ' + json.dumps(extra))
    print('wrote', path)


if __name__ == '__main__':
    main()
