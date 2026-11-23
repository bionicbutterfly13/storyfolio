#!/usr/bin/env python3
"""Search-quality eval harness for the fork's all-text and description-semantic searches.

Standard library only. Read-only: only search POSTs and GET server info are ever sent.
The query set is private and lives outside the repo; results hold ids, ranks, counts, timings only.
"""
import argparse
import datetime
import json
import os
import statistics
import sys
import time
import urllib.error
import urllib.request

DEFAULT_QUERIES = os.environ.get('SEARCH_EVAL_QUERIES', 'queries.json')
DEFAULT_KEY_FILE = os.environ.get('IMMICH_API_KEY_FILE', 'api-key.txt')
DEFAULT_RUNS_DIR = os.environ.get('SEARCH_EVAL_RUNS', 'runs')
MODES = ('exact', 'exact-page-text', 'related')
CATEGORIES = (
    'phrase-line-break', 'initials', 'ambiguous-name', 'ocr-only',
    'late-page', 'multi-entry', 'no-answer',
)
ENDPOINTS = {
    'exact': '/api/search/all-text',
    'exact-page-text': '/api/search/all-text',
    'related': '/api/search/description-semantic',
}
# Safety allowlist: nothing else may ever be requested.
ALLOWED_POST = set(ENDPOINTS.values())
ALLOWED_GET = {'/api/server/about', '/api/system-config'}
RUNS_PER_QUERY = 3


# ---------- guards ----------
def inside_git_worktree(path):
    p = os.path.abspath(path)
    d = p if os.path.isdir(p) else os.path.dirname(p)
    while True:
        if os.path.exists(os.path.join(d, '.git')):
            return True
        parent = os.path.dirname(d)
        if parent == d:
            return False
        d = parent


def refuse_in_git_worktree(path):
    if inside_git_worktree(path):
        raise SystemExit('refusing to write %s: it is inside a git work tree (journal content is private)' % path)


# ---------- query set ----------
def load_queries(path):
    with open(path) as f:
        data = json.load(f)
    items = data['queries'] if isinstance(data, dict) else data
    out = []
    for q in items:
        if q.get('mode') not in MODES:
            raise SystemExit('query %r: mode must be one of %s' % (q.get('id'), MODES))
        out.append({
            'id': q['id'], 'query': q['query'], 'mode': q['mode'],
            'options': q.get('options') or {}, 'relevant': list(q.get('relevant') or []),
            'irrelevant': list(q.get('irrelevant') or []),
            'category': q.get('category', ''), 'note': q.get('note', ''),
            'cap': q.get('cap'),  # optional per-query result cap; overrides --cap
        })
    ids = [q['id'] for q in out]
    if len(set(ids)) != len(ids):
        raise SystemExit('duplicate query ids')
    return out


def template():
    def ex(i, q, mode, cat, note, rel=None, irr=None, opts=None):
        return {
            'id': i, 'query': q, 'mode': mode, 'options': opts or {},
            'relevant': rel or [], 'irrelevant': irr or [], 'category': cat, 'note': note,
        }
    fake = '00000000-0000-4000-8000-0000000000%02d'
    return {
        '_readme': [
            'PRIVATE. Never commit this file. All entries below are FAKE placeholders: replace them.',
            'mode: exact (all-text), exact-page-text (all-text with pageTextOnly), related (description-semantic).',
            'options: extra request fields merged into the body, e.g. {"albumIds": ["<uuid>"]} or {"journal": "only"}.',
            'relevant: asset ids that MUST be returned. irrelevant: asset ids that must NOT be returned.',
            'no-answer: leave relevant empty. For related this measures how much junk comes back in the top 10.',
            'Keys starting with _ are ignored. Remove the placeholder entries when done.',
        ],
        'queries': [
            ex('phrase-line-break-1', 'fake phrase one two', 'exact', 'phrase-line-break',
               'FILL IN: a quoted phrase that wraps across a line break on a page. relevant = that page.',
               [fake % 1]),
            ex('initials-1', 'XY', 'exact', 'initials',
               'FILL IN: initials such as UN; relevant = pages written U.N. or UN; irrelevant = pages with other words.',
               [fake % 2], [fake % 3]),
            ex('ambiguous-name-1', 'fakename', 'exact', 'ambiguous-name',
               'FILL IN: a name shared by several people/places; list the pages that are the right one.',
               [fake % 4], [fake % 5]),
            ex('ocr-only-1', 'faketerm', 'exact', 'ocr-only',
               'FILL IN: page with OCR text but no transcription. Use mode exact (pageTextOnly covers OCR too).',
               [fake % 6]),
            ex('late-page-1', 'fakeword', 'exact-page-text', 'late-page',
               'FILL IN: a match near the end of a long page.', [fake % 7]),
            ex('multi-entry-1', 'fakeword', 'exact-page-text', 'multi-entry',
               'FILL IN: a page with several dated entries; query matches one of them.', [fake % 8]),
            ex('related-1', 'fake concept description', 'related', 'multi-entry',
               'FILL IN: a natural-language topic; relevant = pages about it.', [fake % 9]),
            ex('no-answer-exact-1', 'zzzznothingzzzz', 'exact', 'no-answer',
               'Nothing relevant exists; any result is a false hit.'),
            ex('no-answer-related-1', 'a topic the journals never mention', 'related', 'no-answer',
               'FILL IN: a topic that truly is absent. Counts how many results come back in the top 10.'),
        ],
    }


def write_template(path, force=False):
    refuse_in_git_worktree(path)
    if os.path.exists(path) and not force:
        raise SystemExit('%s exists; pass --force to overwrite' % path)
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, 'w') as f:
        json.dump(template(), f, indent=2)
        f.write('\n')


# ---------- request building ----------
def build_request(q, page, size):
    body = {'query': q['query'], 'size': size, 'page': page}
    body.update(q['options'])
    if q['mode'] == 'exact-page-text':
        body['pageTextOnly'] = True
    # results are ids only; never ask for exif/page text
    body['withExif'] = False
    return ENDPOINTS[q['mode']], body


# ---------- http ----------
class Client:
    def __init__(self, base_url, key):
        self.base = base_url.rstrip('/')
        self._key = key

    def _do(self, method, path, body=None):
        allowed = ALLOWED_POST if method == 'POST' else ALLOWED_GET
        if path not in allowed:
            raise RuntimeError('endpoint not allowed: %s %s' % (method, path))
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method,
                                     headers={'x-api-key': self._key, 'Content-Type': 'application/json'})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            raise RuntimeError('HTTP %s on %s %s' % (e.code, method, path)) from None
        except urllib.error.URLError as e:
            raise RuntimeError('cannot reach %s: %s' % (path, e.reason)) from None

    def post(self, path, body):
        return self._do('POST', path, body)

    def get(self, path):
        return self._do('GET', path)


def fetch_all(post, q, cap):
    """Page through results up to cap. post(path, body)->response dict. Returns ids in order."""
    size = min(250 if q['mode'] != 'related' else 100, cap)
    ids, page = [], 1
    while len(ids) < cap:
        path, body = build_request(q, page, size)
        res = post(path, body)
        assets = res['assets']
        ids.extend(a['id'] for a in assets['items'])
        if not assets.get('nextPage') or not assets['items']:
            break
        page += 1
    return ids[:cap]


def run_query(post, q, cap, clock=time.perf_counter):
    times, ids = [], None
    for _ in range(RUNS_PER_QUERY):
        t = clock()
        got = fetch_all(post, q, cap)
        times.append((clock() - t) * 1000)
        if ids is None:
            ids = got
    rec = {'id': q['id'], 'mode': q['mode'], 'category': q['category'], 'returned': ids,
           'cold_ms': round(times[0], 1), 'warm_ms': round(statistics.median(times[1:]), 1),
           'capped': len(ids) >= cap}
    rec.update(compute_metrics(q, ids))
    if q['mode'] == 'related':
        rec['relevant_ranks'] = {r: (ids.index(r) + 1 if r in ids else None) for r in q['relevant']}
    return rec


# ---------- metrics ----------
def compute_metrics(q, ids):
    rel, irr = set(q['relevant']), set(q['irrelevant'])
    got = set(ids)
    m = {'total': len(ids), 'false_hits': len(irr & got)}
    if q['mode'] == 'related':
        top10, top5 = ids[:10], ids[:5]
        # related always returns a long ranked list, so a false hit only counts if a searcher would see it
        m['false_hits_at_10'] = len(irr & set(top10))
        if rel:
            m['recall_at_10'] = len(rel & set(top10)) / len(rel)
            m['precision_at_5'] = len(rel & set(top5)) / 5
            rr = next((1.0 / (i + 1) for i, a in enumerate(ids) if a in rel), 0.0)
            m['mrr'] = rr
        else:
            m['top10_count'] = len(top10)
    else:
        if rel:
            m['recall'] = len(rel & got) / len(rel)
    return m


def percentile(values, p):
    if not values:
        return None
    s = sorted(values)
    k = max(0, min(len(s) - 1, -(-p * len(s) // 100) - 1))  # nearest rank
    return s[int(k)]


METRIC_KEYS = ('recall', 'recall_at_10', 'precision_at_5', 'mrr', 'false_hits', 'false_hits_at_10', 'total',
               'top10_count')
COUNT_KEYS = ('false_hits', 'false_hits_at_10', 'total', 'top10_count')


def aggregate(records):
    def agg(rs):
        out = {'queries': len(rs)}
        for k in METRIC_KEYS:
            vals = [r[k] for r in rs if k in r]
            if vals:
                out[k] = round(sum(vals) / len(vals), 4) if k not in COUNT_KEYS else sum(vals)
        return out
    cats = sorted({r['category'] for r in records})
    modes = [m for m in MODES if any(r['mode'] == m for r in records)]
    return {'overall': agg(records), 'by_mode': {m: agg([r for r in records if r['mode'] == m]) for m in modes},
            'by_category': {c: agg([r for r in records if r['category'] == c]) for c in cats}}


def latency_summary(records):
    out = {}
    for mode in MODES:
        rs = [r for r in records if r['mode'] == mode]
        if rs:
            warm, cold = [r['warm_ms'] for r in rs], [r['cold_ms'] for r in rs]
            out[mode] = {'n': len(rs), 'warm_p50': percentile(warm, 50), 'warm_p95': percentile(warm, 95),
                         'cold_p50': percentile(cold, 50), 'cold_p95': percentile(cold, 95)}
    return out


def summary_text(result):
    L = ['run %s  image=%s  embedding_model=%s' % (result['timestamp'], result['server'].get('image_tag'),
                                                  result['server'].get('embedding_model'))]
    L.append('note: API returns no distance/score; related results cannot be cut off by relevance (gap).')
    a = result['aggregate']
    L.append('overall: ' + json.dumps(a['overall']))
    for m, v in a.get('by_mode', {}).items():
        L.append('  mode %-13s %s' % (m, json.dumps(v)))
    for c, v in a['by_category'].items():
        L.append('  %-18s %s' % (c, json.dumps(v)))
    L.append('latency ms (warm = median of runs 2-3, cold = run 1):')
    for mode, v in result['latency'].items():
        L.append('  %-16s n=%d warm p50=%s p95=%s | cold p50=%s p95=%s' % (
            mode, v['n'], v['warm_p50'], v['warm_p95'], v['cold_p50'], v['cold_p95']))
    for r in result['queries']:
        L.append('  %-28s %-15s total=%-5s cold=%-8s warm=%s' % (r['id'], r['mode'], r['total'], r['cold_ms'], r['warm_ms']))
    return '\n'.join(L)


# ---------- compare ----------
HIGHER = ('recall', 'recall_at_10', 'precision_at_5', 'mrr')
LOWER = ('false_hits', 'false_hits_at_10', 'top10_count')


def compare_results(a, b):
    """Return list of (severity, query_id, metric, old, new). severity<0 regression, >0 improvement, 0 info."""
    ra = {r['id']: r for r in a['queries']}
    rb = {r['id']: r for r in b['queries']}
    rows = []
    for qid in sorted(set(ra) | set(rb)):
        if qid not in ra or qid not in rb:
            rows.append((0, qid, 'presence', 'present' if qid in ra else 'absent', 'present' if qid in rb else 'absent'))
            continue
        x, y = ra[qid], rb[qid]
        for k in HIGHER + LOWER + ('total',):
            if k in x or k in y:
                o, n = x.get(k), y.get(k)
                if o == n:
                    continue
                if o is None or n is None:
                    rows.append((0, qid, k, o, n))
                    continue
                d = n - o
                if k in HIGHER:
                    sev = d
                elif k in LOWER:
                    sev = -d
                else:
                    sev = 0
                rows.append((sev, qid, k, o, n))
        if x.get('returned') != y.get('returned') and x.get('mode') != 'related':
            pass
        for rid, ro in (x.get('relevant_ranks') or {}).items():
            rn = (y.get('relevant_ranks') or {}).get(rid)
            if ro != rn:
                lost = rn is None or (ro is not None and rn > ro)
                rows.append((-1 if lost else 1, qid, 'rank(%s..)' % rid[:8], ro, rn))
    rows.sort(key=lambda r: (0 if r[0] < 0 else 1 if r[0] == 0 else 2, r[0], r[1]))
    return rows


def format_compare(a, b):
    L = ['A: %s image=%s' % (a['timestamp'], a['server'].get('image_tag')),
         'B: %s image=%s' % (b['timestamp'], b['server'].get('image_tag'))]
    rows = compare_results(a, b)
    if not rows:
        L.append('no metric changes')
    for sev, qid, k, o, n in rows:
        tag = 'REGRESSION' if sev < 0 else 'improved  ' if sev > 0 else 'changed   '
        L.append('%s %-28s %-16s %s -> %s' % (tag, qid, k, o, n))
    L.append('latency warm p50 (ms):')
    for mode in MODES:
        la, lb = a['latency'].get(mode), b['latency'].get(mode)
        if la and lb:
            L.append('  %-16s %s -> %s' % (mode, la['warm_p50'], lb['warm_p50']))
    L.append('overall A: ' + json.dumps(a['aggregate']['overall']))
    L.append('overall B: ' + json.dumps(b['aggregate']['overall']))
    return '\n'.join(L)


# ---------- commands ----------
def server_info(client):
    info = {'image_tag': None, 'version': None, 'embedding_model': None}
    try:
        about = client.get('/api/server/about')
        info['image_tag'] = about.get('buildImage')
        info['version'] = about.get('version')
    except RuntimeError:
        pass
    try:  # needs admin permission; usually unavailable to a search-only key
        cfg = client.get('/api/system-config')
        info['embedding_model'] = (cfg.get('machineLearning', {}).get('textEmbedding') or {}).get('modelName')
    except RuntimeError:
        pass
    return info


def cmd_run(args):
    key = open(args.key_file).read().strip()
    client = Client(args.base_url, key)
    queries = load_queries(args.queries)
    server = server_info(client)
    records = []
    for q in queries:
        try:
            records.append(run_query(client.post, q, q.get('cap') or args.cap))
        except RuntimeError as e:
            raise SystemExit('query %s failed: %s' % (q['id'], e))
        print('done', q['id'], file=sys.stderr)
    now = datetime.datetime.now().astimezone()
    result = {'timestamp': now.isoformat(timespec='seconds'), 'base_url': args.base_url, 'server': server,
              'cap': args.cap, 'queries': records, 'aggregate': aggregate(records), 'latency': latency_summary(records)}
    os.makedirs(args.out_dir, exist_ok=True)
    stem = os.path.join(args.out_dir, now.strftime('run-%Y%m%d-%H%M%S') + (('-' + args.label) if args.label else ''))
    with open(stem + '.json', 'w') as f:
        json.dump(result, f, indent=2)
    text = summary_text(result)
    with open(stem + '.txt', 'w') as f:
        f.write(text + '\n')
    print(text)
    print('wrote', stem + '.json')


def cmd_template(args):
    write_template(args.out, args.force)
    print('wrote', args.out)


def cmd_compare(args):
    with open(args.a) as f:
        a = json.load(f)
    with open(args.b) as f:
        b = json.load(f)
    print(format_compare(a, b))


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest='cmd', required=True)
    t = sub.add_parser('template', help='write a starter queries.json (fake examples)')
    t.add_argument('--out', default=DEFAULT_QUERIES)
    t.add_argument('--force', action='store_true')
    t.set_defaults(fn=cmd_template)
    r = sub.add_parser('run', help='run all queries against a live Immich (read-only)')
    r.add_argument('--queries', default=DEFAULT_QUERIES)
    r.add_argument('--base-url', default='http://localhost:2283')
    r.add_argument('--key-file', default=DEFAULT_KEY_FILE)
    r.add_argument('--out-dir', default=DEFAULT_RUNS_DIR)
    r.add_argument('--cap', type=int, default=500, help='max results fetched per query')
    r.add_argument('--label', default='')
    r.set_defaults(fn=cmd_run)
    c = sub.add_parser('compare', help='compare two result files')
    c.add_argument('a')
    c.add_argument('b')
    c.set_defaults(fn=cmd_compare)
    args = p.parse_args(argv)
    args.fn(args)


if __name__ == '__main__':
    main()
