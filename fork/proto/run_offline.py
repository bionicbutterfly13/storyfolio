#!/usr/bin/env python3
"""Rank pages for the 'related' eval queries from stored vectors and score the ranking offline.

Standard library only. Writes a result file the eval harness's compare command accepts.
Query and page text are private: this prints ids, ranks, counts and scores only.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'eval'))

import export_pages  # noqa: E402
import search_eval as ev  # noqa: E402
import lexical  # noqa: E402
import rank  # noqa: E402
import vectors  # noqa: E402

METHODS = ('page', 'passage', 'blend', 'lexical', 'rrf')
PARTS = ('page', 'passage', 'lexical')
VECTOR_PARTS = ('page', 'passage')
RECALL_DEPTH = 100


def parse_args(argv):
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--queries', required=True)
    p.add_argument('--query-vectors')
    p.add_argument('--out-dir', required=True)
    p.add_argument('--label', required=True)
    p.add_argument('--method', required=True, choices=METHODS)
    p.add_argument('--page-store')
    p.add_argument('--passage-store')
    p.add_argument('--agg', default='max', choices=sorted(rank.AGGS))
    p.add_argument('--alpha', type=float, default=0.5)
    p.add_argument('--lexical-unit', default='page', choices=('page', 'passage'))
    p.add_argument('--pages')
    p.add_argument('--passages')
    p.add_argument('--parts')
    p.add_argument('--rrf-k', type=int, default=60)
    p.add_argument('--weights')
    p.add_argument('--depth', type=int, default=200)
    p.add_argument('--pool')
    p.add_argument('--cap', type=int, default=100)
    args = p.parse_args(argv)
    args.parts = parse_parts(p, args)
    args.weights = parse_weights(p, args)
    check_options(p, args)
    return args


def parse_parts(p, args):
    if args.method != 'rrf':
        return None
    parts = [x.strip() for x in (args.parts or '').split(',') if x.strip()]
    if len(parts) < 2:
        p.error('--method rrf needs --parts with two or more of %s' % ', '.join(PARTS))
    bad = [x for x in parts if x not in PARTS]
    if bad or len(set(parts)) != len(parts):
        p.error('--parts must be distinct names from %s' % ', '.join(PARTS))
    return parts


def parse_weights(p, args):
    if args.method != 'rrf':
        return None
    if args.weights is None:
        return [1.0] * len(args.parts)
    try:
        weights = [float(x) for x in args.weights.split(',')]
    except ValueError:
        p.error('--weights must be comma-separated numbers')
    if not all(math.isfinite(w) and w > 0 for w in weights):
        p.error('--weights must be finite and greater than 0')
    if len(weights) != len(args.parts):
        p.error('--weights needs one number per part (%d)' % len(args.parts))
    return weights


def parts_of(args):
    if args.method == 'rrf':
        return args.parts
    return ['page', 'passage'] if args.method == 'blend' else [args.method]


def check_options(p, args):
    if args.cap < 1:
        p.error('--cap must be at least 1')
    if not (math.isfinite(args.alpha) and 0 <= args.alpha <= 1):
        p.error('--alpha must be a finite number from 0 to 1')
    parts = parts_of(args)
    if 'page' in parts and not args.page_store:
        p.error('--method %s needs --page-store' % args.method)
    if 'passage' in parts and not args.passage_store:
        p.error('--method %s needs --passage-store' % args.method)
    if 'lexical' in parts and args.lexical_unit == 'page' and not args.pages:
        p.error('--method %s needs --pages for --lexical-unit page' % args.method)
    if 'lexical' in parts and args.lexical_unit == 'passage' and not args.passages:
        p.error('--method %s needs --passages for --lexical-unit passage' % args.method)
    if set(parts) & set(VECTOR_PARTS) and not args.query_vectors:
        p.error('--method %s needs --query-vectors' % args.method)
    if args.method == 'rrf' and (args.depth < 1 or args.rrf_k < 0 or not math.isfinite(args.rrf_k)):
        p.error('--depth must be at least 1 and --rrf-k at least 0')


def load_pool(path):
    pool = set()
    with open(path, encoding='utf-8', newline='\n') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                pool.add(str(json.loads(line)['id']))
            except (ValueError, KeyError, TypeError):
                raise SystemExit('pool line %d: need a JSON object with an id' % n) from None
    return pool


def load_stores(args):
    if not set(parts_of(args)) & set(VECTOR_PARTS):
        return {}
    stores = {'query': vectors.load_store(args.query_vectors)}
    if 'page' in parts_of(args):
        stores['page'] = vectors.load_store(args.page_store)
    if 'passage' in parts_of(args):
        stores['passage'] = vectors.load_store(args.passage_store)
    base = stores['query'][0]
    for name, (meta, _) in stores.items():
        if (meta['model_id'], meta['dim']) != (base['model_id'], base['dim']):
            raise SystemExit('%s store differs from the query store in model_id or dim' % name)
    return stores


def page_part(store):
    return lambda q, vec: (rank.page_scores(vec, store), None)


def passage_part(store, agg):
    def part(q, vec):
        best = rank.passage_page_scores(vec, store, agg)
        return {pid: s for pid, (s, _) in best.items()}, {pid: i for pid, (_, i) in best.items()}
    return part


def lexical_part(args):
    if args.lexical_unit == 'page':
        index = lexical.Bm25(lexical.load_page_docs(args.pages))
        return lambda q, vec: (index.scores(q['query']), None)
    index = lexical.Bm25(lexical.load_passage_docs(args.passages))

    def part(q, vec):
        best = lexical.page_scores_from_passages(index.scores(q['query']))
        return {pid: s for pid, (s, _) in best.items()}, {pid: i for pid, (_, i) in best.items()}
    return part


def blend_part(page, passage, alpha):
    def part(q, vec):
        scores, best = passage(q, vec)
        return rank.blend(scores, page(q, vec)[0], alpha), best
    return part


def rrf_part(parts, args, pool):
    names = args.parts
    best_name = 'passage' if 'passage' in names else 'lexical' if args.lexical_unit == 'passage' else None

    def part(q, vec):
        lists, best = [], None
        for name in names:
            scores, found = parts[name](q, vec)
            ids = [pid for pid, _ in rank.ranked(scores, pool, args.depth)]
            lists.append(ids)
            if name == best_name:
                best = {pid: found[pid] for pid in ids}
        return rank.rrf(lists, args.rrf_k, args.weights), best
    return part


def build_scorer(args, stores, pool):
    """One function per run: (query, vector) -> (scores by page id, best passage by page id or None)."""
    parts = {}
    if 'page' in parts_of(args):
        parts['page'] = page_part(stores['page'])
    if 'passage' in parts_of(args):
        parts['passage'] = passage_part(rank.prepare_passages(stores['passage']), args.agg)
    if 'lexical' in parts_of(args):
        parts['lexical'] = lexical_part(args)
    if args.method == 'blend':
        return blend_part(parts['page'], parts['passage'], args.alpha)
    if args.method == 'rrf':
        return rrf_part(parts, args, pool)
    return parts[args.method]


def run_one(q, vec, cap, scorer, pool):
    t = time.perf_counter()
    scores, best = scorer(q, vec)
    top = rank.ranked(scores, pool, cap)
    ms = round((time.perf_counter() - t) * 1000, 1)
    ids = [pid for pid, _ in top]
    ranks = {r: (ids.index(r) + 1 if r in ids else None) for r in q['relevant']}
    rec = {'id': q['id'], 'mode': q['mode'], 'category': q['category'], 'returned': ids,
           'cold_ms': ms, 'warm_ms': ms, 'capped': len(ids) >= cap, 'cap': cap}
    rec.update(ev.compute_metrics(q, ids))
    rec['relevant_ranks'] = ranks
    rec['scores'] = [round(s, 4) for _, s in top]
    relevant = set(q['relevant'])
    if relevant:
        rec['recall_at_100'] = len(relevant & set(ids[:RECALL_DEPTH])) / len(relevant)
    found = [r for r in ranks.values() if r is not None]
    rec['first_relevant_rank'] = min(found) if found else None
    if best is not None:
        rec['best_passages'] = [best.get(pid) for pid in ids]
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
    if args.method == 'lexical':
        return tag + ':' + args.lexical_unit
    if args.method == 'rrf':
        return tag + ':' + '+'.join(args.parts) + ':k%d' % args.rrf_k
    if args.method != 'page':
        tag += ':' + args.agg
    if args.method == 'blend':
        tag += ':a%g' % args.alpha
    return tag


def offline_block(args, pool, info, extra, query_prefix=None):
    parts = parts_of(args)
    return {'method': args.method,
            'agg': args.agg if 'passage' in parts else None,
            'alpha': args.alpha if args.method == 'blend' else None,
            'parts': args.parts, 'rrf_k': args.rrf_k if args.method == 'rrf' else None,
            'weights': args.weights, 'depth': args.depth if args.method == 'rrf' else None,
            'lexical_unit': args.lexical_unit if 'lexical' in parts else None,
            'pool_size': len(pool) if pool is not None else None,
            'stores': info, 'query_prefix': query_prefix, 'extra_aggregate': extra}


def write_result(out_dir, name, result):
    path = os.path.join(out_dir, name)
    export_pages.refuse_in_git_worktree(path)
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


def effective_cap(q, default):
    cap = q.get('cap')
    if cap is None:
        return default
    if isinstance(cap, bool) or not isinstance(cap, int) or cap < 1:
        raise SystemExit('query %s: cap must be an integer of at least 1' % q['id'])
    return cap


def check_query_store(qmeta, queries_path, queries):
    """The query vectors must come from this queries file and cover every related query."""
    with open(queries_path, 'rb') as f:
        sha = hashlib.sha256(f.read()).hexdigest()
    if qmeta.get('source_sha256') != sha:
        raise SystemExit('the query store was not made from this --queries file; re-embed the queries')
    have = set(qmeta['ids'])
    missing = [q['id'] for q in queries if q['id'] not in have]
    if missing:
        raise SystemExit('query %s has no vector in the query store; re-embed the queries' % missing[0])


def main(argv=None):
    args = parse_args(argv)
    queries = [q for q in ev.load_queries(args.queries) if q['mode'] == 'related']
    stores = load_stores(args)
    qmeta, qdata = stores['query'] if stores else (None, None)
    qrow = {qid: i for i, qid in enumerate(qmeta['ids'])} if qmeta else {}
    if qmeta:
        check_query_store(qmeta, args.queries, queries)
    caps = {q['id']: effective_cap(q, args.cap) for q in queries}
    info = {n: {'count': m['count'], 'source_sha256': m['source_sha256']} for n, (m, _) in stores.items()}
    pool = load_pool(args.pool) if args.pool else None
    scorer = build_scorer(args, stores, pool)
    records = []
    for q in queries:
        i = qrow.get(q['id'])
        vec = qdata[i * qmeta['dim']:(i + 1) * qmeta['dim']] if qmeta else None
        records.append(run_one(q, vec, caps[q['id']], scorer, pool))
    now = datetime.datetime.now().astimezone()
    extra = extra_aggregate(records)
    model = qmeta['model_id'] if qmeta else None
    result = {'timestamp': now.isoformat(timespec='seconds'), 'base_url': 'offline',
              'server': {'image_tag': image_tag(args), 'version': None, 'embedding_model': model},
              'cap': args.cap, 'queries': records, 'aggregate': ev.aggregate(records),
              'latency': ev.latency_summary(records),
              'offline': offline_block(args, pool, info, extra, (qmeta or {}).get('extra', {}).get('prefix'))}
    name = now.strftime('run-%Y%m%d-%H%M%S') + '-' + args.label + '.json'
    path = write_result(args.out_dir, name, result)
    print(head_text(result))
    print('extra: ' + json.dumps(extra))
    print('wrote', path)


if __name__ == '__main__':
    main()
