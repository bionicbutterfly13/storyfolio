#!/usr/bin/env python3
"""Rank pages for the 'related' eval queries from stored vectors and score the ranking offline.

Standard library only. Writes a result file the eval harness's compare command accepts.
Query and page text are private: this prints ids, ranks, counts and scores only.
"""
import argparse
import collections
import datetime
import json
import math
import os
import statistics
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'eval'))

import export_pages  # noqa: E402
import search_eval as ev  # noqa: E402
import lexical  # noqa: E402
import measure  # noqa: E402
import pages  # noqa: E402
import rank  # noqa: E402
import vectors  # noqa: E402
from measure import judgments_sha256, sha256_text  # noqa: E402

METHODS = ('page', 'passage', 'blend', 'lexical', 'rrf')
PARTS = ('page', 'passage', 'lexical')
VECTOR_PARTS = ('page', 'passage')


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
    p.add_argument('--common-pool', action='store_true',
                   help='candidates: page ids in every source of the run and every --also-store/--also-pages')
    p.add_argument('--also-store', action='append', default=[], metavar='PREFIX')
    p.add_argument('--also-pages', action='append', default=[], metavar='PAGES.jsonl')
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
    if not all(rank.weight_ok(w) for w in weights):
        p.error('--weights must each be from %g to %g' % (rank.WEIGHT_MIN, rank.WEIGHT_MAX))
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
    if args.method == 'rrf' and args.depth < 1:
        p.error('--depth must be at least 1')
    if args.method == 'rrf' and not rank.k_ok(args.rrf_k):
        p.error('--rrf-k must be from 0 to %g' % rank.K_MAX)
    if (args.also_store or args.also_pages) and not args.common_pool:
        p.error('--also-store and --also-pages need --common-pool')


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


def store_info(meta):
    return {'count': meta['count'], 'source_sha256': meta['source_sha256'],
            'data_sha256': meta.get('data_sha256'), 'extra': meta.get('extra', {})}


def page_of(sid):
    page, _, i = sid.rpartition('#')
    if not page or not i.isdigit():
        raise ValueError('bad passage id %r' % sid)
    return page


def load_docs(args):
    """The lexical documents, loaded once: (doc id, text) pairs, or None when no part is lexical."""
    if 'lexical' not in parts_of(args):
        return None
    if args.lexical_unit == 'page':
        return lexical.load_page_docs(args.pages)
    return lexical.load_passage_docs(args.passages)


def source_ids(args, stores, docs):
    """Page ids of each loaded source of the run (the query store is not a source)."""
    out = []
    if 'page' in stores:
        out.append(set(stores['page'][0]['ids']))
    if 'passage' in stores:
        out.append(set(stores['passage'].pages))
    if docs is not None:
        out.append({page_of(d) if args.lexical_unit == 'passage' else d for d, _ in docs})
    return out


def also_ids(args):
    """Page ids of each --also-store / --also-pages source, and the stores' info."""
    out, info = [], {}
    for n, prefix in enumerate(args.also_store, 1):
        meta, _ = vectors.load_store(prefix)
        kind = meta.get('extra', {}).get('kind')
        if kind == 'queries':
            raise SystemExit('--also-store %d is a query store, not a page or passage store' % n)
        out.append({page_of(i) for i in meta['ids']} if kind == 'passages' else set(meta['ids']))
        info['also-%d' % n] = store_info(meta)
    for path in args.also_pages:
        out.append({p.id for p in pages.load_pages(path)})
    return out, info


def candidate_ids(args, sources, also, pool):
    """Union of the run's sources, or with --common-pool the ids in all of them and in every --also-*;
    then intersected with --pool."""
    found = set.intersection(*sources, *also) if args.common_pool else set().union(*sources)
    return found & pool if pool is not None else found


def candidate_docs(args, docs, cands):
    """The lexical documents of candidate pages only, so pages outside the candidates leave BM25's
    corpus statistics (document count, document frequency, average length) alone."""
    if docs is None:
        return None
    if args.lexical_unit == 'passage':
        return [(d, text) for d, text in docs if page_of(d) in cands]
    return [(d, text) for d, text in docs if d in cands]


def passage_counts(args, stores, docs):
    if 'passage' in stores:
        return collections.Counter(stores['passage'].pages)
    if docs is not None and args.lexical_unit == 'passage':
        return collections.Counter(page_of(d) for d, _ in docs)
    return None


def page_part(store):
    return lambda q, vec: (rank.page_scores(vec, store), None)


def passage_part(store, agg):
    def part(q, vec):
        best = rank.passage_page_scores(vec, store, agg)
        return {pid: s for pid, (s, _) in best.items()}, {pid: i for pid, (_, i) in best.items()}
    return part


def lexical_part(args, docs):
    index = lexical.Bm25(docs)
    if args.lexical_unit == 'page':
        return lambda q, vec: (index.scores(q['query']), None)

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


def build_scorer(args, stores, pool, docs):
    """One function per run: (query, vector) -> (scores by page id, best passage by page id or None)."""
    parts = {}
    if 'page' in parts_of(args):
        parts['page'] = page_part(stores['page'])
    if 'passage' in parts_of(args):
        parts['passage'] = passage_part(rank.prepare_passages(stores['passage']), args.agg)
    if 'lexical' in parts_of(args):
        parts['lexical'] = lexical_part(args, docs)
    if args.method == 'blend':
        return blend_part(parts['page'], parts['passage'], args.alpha)
    if args.method == 'rrf':
        return rrf_part(parts, args, pool)
    return parts[args.method]


def run_one(q, vec, cap, scorer, cands, counts=None, labels=None):
    """Rank one query over the candidate page ids (a set) and score it; labels: page id -> label state."""
    t = time.perf_counter()
    scores, best = scorer(q, vec)
    top = rank.ranked(scores, cands, cap)
    ms = round((time.perf_counter() - t) * 1000, 1)
    complete = len(top) == sum(1 for pid in scores if pid in cands)
    ids = [pid for pid, _ in top]
    ranks = {r: (ids.index(r) + 1 if r in ids else None) for r in q['relevant']}
    rec = {'id': q['id'], 'mode': q['mode'], 'category': q['category'], 'returned': ids,
           'cold_ms': ms, 'warm_ms': ms, 'capped': len(ids) >= cap, 'cap': cap, 'complete': complete}
    rec.update(ev.compute_metrics(q, ids))
    rec['relevant_ranks'] = ranks
    rec['scores'] = [round(s, 4) for _, s in top]
    relevant = set(q['relevant'])
    if relevant and measure.depth_ok(cap, rec['capped'], complete):  # a smaller cap would cut recall at 100
        rec['recall_at_100'] = len(relevant & set(ids[:measure.RECALL_DEPTH])) / len(relevant)
    labels = measure.labels_of(q) if labels is None else labels
    rec['labels_at_10'] = measure.label_counts(ids[:10], labels)
    rec['labels_at_5'] = measure.label_counts(ids[:5], labels)
    found = [r for r in ranks.values() if r is not None]
    rec['first_relevant_rank'] = min(found) if found else None
    rec['relevant_not_candidates'] = len(relevant - cands)
    if best is not None:
        rec['best_passages'] = [best.get(pid) for pid in ids]
    if counts is not None:
        rec['passage_counts'] = [counts[pid] for pid in ids]
    return rec


def check_finite_scores(records):
    for r in records:
        if not all(math.isfinite(s) for s in r['scores']):
            raise SystemExit('query %s has a non-finite score; nothing written' % r['id'])


def extra_aggregate(records):
    def agg(rs):
        judged = [r for r in rs if r['relevant_ranks']]
        recalls = [r['recall_at_100'] for r in judged if 'recall_at_100' in r]
        return {'queries': len(rs), 'judged': len(judged),
                'recall_at_100': round(sum(recalls) / len(recalls), 4) if recalls else None,
                'recall_at_100_queries': len(recalls),
                'first_relevant_le_10': sum(1 for r in judged if (r['first_relevant_rank'] or 11) <= 10),
                'first_relevant_none': sum(1 for r in judged if r['first_relevant_rank'] is None)}
    cats = sorted({r['category'] for r in records})
    return {'overall': agg(records), 'by_category': {c: agg([r for r in records if r['category'] == c]) for c in cats}}


def label_coverage(records):
    """Share of top-10 and top-5 slots that are judged, over queries with relevant ids."""
    def cov(rs):
        at10, at5 = (measure.judged_share(measure.add_counts(r[k] for r in rs)) for k in ('labels_at_10', 'labels_at_5'))
        return {'queries': len(rs), 'judged_at_10': rounded(at10), 'judged_at_5': rounded(at5)}
    answered = [r for r in records if r['relevant_ranks']]
    cats = sorted({r['category'] for r in answered})
    return {'overall': cov(answered), 'by_category': {c: cov([r for r in answered if r['category'] == c])
                                                      for c in cats}}


def rounded(x):
    return None if x is None else round(x, 4)


def top_scores(records):
    """Results in the top 10 and the best score per query, for no-answer queries next to answered ones."""
    def stats(rs):
        return {'queries': len(rs), 'returned_at_10': sum(min(10, len(r['returned'])) for r in rs),
                'top_score': measure.spread(r['scores'][0] for r in rs if r['scores'])}
    return {'no_answer': stats([r for r in records if not r['relevant_ranks']]),
            'answered': stats([r for r in records if r['relevant_ranks']])}


def passage_count_median(records, counts, cands):
    """Median passage count of the top-10 pages (all queries) and of all candidates: a length-bias indicator."""
    if counts is None:
        return None
    top = [n for r in records for n in r['passage_counts'][:10]]
    return {'top_10': statistics.median(top) if top else None,
            'candidates': statistics.median([counts[p] for p in cands]) if cands else None}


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


def offline_block(args, pool, info, extra, query_prefix=None, identity=None, lexical_docs=None):
    parts = parts_of(args)
    return {'method': args.method, 'lexical_docs': lexical_docs,
            'agg': args.agg if 'passage' in parts else None,
            'alpha': args.alpha if args.method == 'blend' else None,
            'parts': args.parts, 'rrf_k': args.rrf_k if args.method == 'rrf' else None,
            'weights': args.weights, 'depth': args.depth if args.method == 'rrf' else None,
            'lexical_unit': args.lexical_unit if 'lexical' in parts else None,
            'pool_size': len(pool) if pool is not None else None,
            'common_pool': args.common_pool,
            'stores': info, 'query_prefix': query_prefix, **(identity or {}), 'extra_aggregate': extra}


def write_result(out_dir, name, result):
    path = os.path.join(out_dir, name)
    export_pages.refuse_unsafe_outputs([path])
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


def check_query_store(qmeta, sha, queries):
    """The query vectors must come from this queries file and cover every related query."""
    if qmeta.get('source_sha256') != sha:
        raise SystemExit('the query store was not made from this --queries file; re-embed the queries')
    have = set(qmeta['ids'])
    missing = [q['id'] for q in queries if q['id'] not in have]
    if missing:
        raise SystemExit('query %s has no vector in the query store; re-embed the queries' % missing[0])


def identity(queries_sha, queries, cands):
    return {'queries_sha256': queries_sha, 'judgments_sha256': judgments_sha256(queries),
            'candidate_count': len(cands), 'candidates_sha256': sha256_text('\n'.join(sorted(cands))),
            'missing_relevant': sum(len(set(q['relevant']) - cands) for q in queries)}


def main(argv=None):
    args = parse_args(argv)
    queries, queries_sha, labels = measure.read_queries(args.queries)
    stores = load_stores(args)
    qmeta, qdata = stores['query'] if stores else (None, None)
    qrow = {qid: i for i, qid in enumerate(qmeta['ids'])} if qmeta else {}
    if qmeta:
        check_query_store(qmeta, queries_sha, queries)
    caps = {q['id']: effective_cap(q, args.cap) for q in queries}
    info = {n: store_info(m) for n, (m, _) in stores.items()}
    if 'passage' in stores:
        stores['passage'] = rank.prepare_passages(stores['passage'])
    docs = load_docs(args)
    also, also_info = also_ids(args)
    info.update(also_info)
    pool = load_pool(args.pool) if args.pool else None
    cands = candidate_ids(args, source_ids(args, stores, docs), also, pool)
    docs = candidate_docs(args, docs, cands)
    scorer = build_scorer(args, stores, cands, docs)
    counts = passage_counts(args, stores, docs)
    records = []
    for q in queries:
        i = qrow.get(q['id'])
        vec = qdata[i * qmeta['dim']:(i + 1) * qmeta['dim']] if qmeta else None
        records.append(run_one(q, vec, caps[q['id']], scorer, cands, counts, labels[str(q['id'])]))
    check_finite_scores(records)
    now = datetime.datetime.now().astimezone()
    extra = extra_aggregate(records)
    model = qmeta['model_id'] if qmeta else None
    result = {'timestamp': now.isoformat(timespec='seconds'), 'base_url': 'offline',
              'server': {'image_tag': image_tag(args), 'version': None, 'embedding_model': model},
              'cap': args.cap, 'queries': records, 'aggregate': ev.aggregate(records),
              'latency': ev.latency_summary(records),
              'offline': offline_block(args, pool, info, extra, (qmeta or {}).get('extra', {}).get('prefix'),
                                       identity(queries_sha, queries, cands),
                                       len(docs) if docs is not None else None)}
    result['offline'].update(label_coverage=label_coverage(records), top_scores=top_scores(records),
                             passage_count_median=passage_count_median(records, counts, cands))
    name = now.strftime('run-%Y%m%d-%H%M%S') + '-' + args.label + '.json'
    path = write_result(args.out_dir, name, result)
    print(head_text(result))
    print('extra: ' + json.dumps(extra))
    print('wrote', path)


if __name__ == '__main__':
    main()
