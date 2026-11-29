import array
import contextlib
import hashlib
import io
import json
import math
import os
import re
import stat
import subprocess
import tempfile
import unittest
from unittest import mock

import compare_runs
import measure
import rerank
import run_offline
import summarize_runs
import tei

SECRET = 'zzsecretzz'
Q = [1.0, 0.0, 0.0, 0.0]
# Page vectors: the page ranking is p1 > p2 > p3 > p4 > p5 (scores 1, 0.75, 0.5, 0.25, 0).
PAGE_X = {'p1': 1.0, 'p2': 0.75, 'p3': 0.5, 'p4': 0.25, 'p5': 0.0}
# Passages per page and the best one (the only one with a first component); p5 has a single passage.
PASSAGE_COUNT = {'p1': 3, 'p2': 3, 'p3': 3, 'p4': 3, 'p5': 1}
BEST = {'p1': (1, 0.5), 'p2': (0, 1.0), 'p3': (2, 0.75), 'p4': (1, 0.25), 'p5': (0, 0.0)}
# The fake reranker's score of a page's evidence.
RR = {'p1': 0.25, 'p2': 0.5, 'p3': 1.0, 'p4': 0.75, 'p5': 0.125}
QUERY_TEXT = {'r1': 'zzqueryonezz', 'r2': 'zzquerytwozz', 'r3': 'zzquerythreezz'}


def word(page, i):
    return 'zz%ss%dzz' % (page, i)


def passage_rows():
    return [(page, i) for page in sorted(PASSAGE_COUNT) for i in range(PASSAGE_COUNT[page])]


def store(rows, sha):
    ids = [i for i, _ in rows]
    data = array.array('f')
    for _, v in rows:
        data.extend(v)
    return ({'count': len(ids), 'dim': 4, 'model_id': 'm1', 'ids': ids, 'source_sha256': sha, 'extra': {},
             'data_sha256': 'data-' + sha}, data)


def page_store(extra=()):
    return store([(p, [x, 0, 0, 0]) for p, x in sorted(PAGE_X.items())] + list(extra), 'sha-pages')


def passage_store():
    rows = []
    for page, i in passage_rows():
        best, x = BEST[page]
        rows.append(('%s#%d' % (page, i), [x, 0, 0, 0] if i == best else [0, 1, 0, 0]))
    return store(rows, 'sha-passages')


def done(cmd, out='', code=0):
    return subprocess.CompletedProcess(cmd, code, stdout=out, stderr='')


class FakeReranker:
    """Stands in for subprocess.run: answers /info and /rerank (shuffled order), records what was sent."""

    def __init__(self, models=('rr-model',), max_batch=32, scores=None):
        self.models = list(models)
        self.infos = 0
        self.max_batch = max_batch
        self.scores = scores or RR
        self.calls = []

    def __call__(self, cmd, **kw):
        assert isinstance(cmd, list) and not kw.get('shell')
        if cmd[-1].endswith('/info'):
            model = self.models[min(self.infos, len(self.models) - 1)]
            self.infos += 1
            return done(cmd, json.dumps({'model_id': model, 'max_client_batch_size': self.max_batch}))
        assert any(c.endswith('/rerank') for c in cmd)
        body = json.loads(kw['input'])
        assert body['truncate'] is True and len(body['texts']) <= self.max_batch
        self.calls.append((body['query'], body['texts']))
        out = [{'index': i, 'score': self.scores[re.match(r'zz(p\d)s', t).group(1)]}
               for i, t in enumerate(body['texts'])]
        return done(cmd, json.dumps(out[::-1]))

    def texts(self):
        return [t for _, ts in self.calls for t in ts]


# ---------- tei.rerank_batch ----------
class RerankBatch(unittest.TestCase):
    def run_with(self, results, texts=('a', SECRET), **kw):
        calls = []

        def fake(cmd, **k):
            calls.append((cmd, k))
            return results[min(len(calls), len(results)) - 1]
        with mock.patch('subprocess.run', fake):
            return calls, tei.rerank_batch('q ' + SECRET, list(texts), **kw)

    def ok(self, body=None):
        return done([], json.dumps(body or [{'index': 1, 'score': 0.00004}, {'index': 0, 'score': 0.81}]))

    def test_success_in_input_order_and_no_shell(self):
        calls, out = self.run_with([self.ok()])
        self.assertEqual(out, [0.81, 0.00004])
        cmd, kw = calls[0]
        self.assertIsInstance(cmd, list)
        self.assertFalse(kw.get('shell'))
        self.assertEqual(cmd[:4], ['docker', 'exec', '-i', 'text-reranker'])
        self.assertIn('http://127.0.0.1:80/rerank', cmd)
        self.assertEqual(json.loads(kw['input']), {'query': 'q ' + SECRET, 'texts': ['a', SECRET], 'truncate': True})

    def test_invalid_responses_raise_without_text(self):
        bad = [[{'index': 0, 'score': 0.5}],                                          # wrong count
               [{'index': 0, 'score': 0.5}, {'index': 0, 'score': 0.4}],              # duplicate index
               [{'index': 0, 'score': 0.5}, {'score': 0.4}],                          # missing index
               [{'index': 0, 'score': 0.5}, {'index': 2, 'score': 0.4}],              # index out of range
               [{'index': 0, 'score': 0.5}, {'index': True, 'score': 0.4}],           # bool index
               [{'index': 0, 'score': 0.5}, {'index': 1}],                            # missing score
               [{'index': 0, 'score': 0.5}, {'index': 1, 'score': '0.4'}],            # string score
               [{'index': 0, 'score': 0.5}, {'index': 1, 'score': True}],             # bool score
               [{'index': 0, 'score': 0.5}, 0.4],                                     # not an object
               {'index': 0, 'score': 0.5}]                                            # not a list
        for body in bad:
            with self.assertRaises(RuntimeError) as cm:
                self.run_with([done([], json.dumps(body))], sleep=lambda s: None, retries=1)
            self.assertNotIn(SECRET, str(cm.exception))
        for raw in ('[{"index": 0, "score": NaN}, {"index": 1, "score": 0.1}]',
                    '[{"index": 0, "score": Infinity}, {"index": 1, "score": 0.1}]',
                    '[{"index": 0, "score": 1e400}, {"index": 1, "score": 0.1}]',
                    '[{"index": 0, "score": 1' + '0' * 400 + '}, {"index": 1, "score": 0.1}]',
                    'not json'):
            with self.assertRaises(RuntimeError):
                self.run_with([done([], raw)], sleep=lambda s: None, retries=1)

    def test_invalid_response_is_retried_then_success(self):
        sleeps = []
        calls, out = self.run_with([done([], '[{"index": 0, "score": NaN}]'), self.ok()], sleep=sleeps.append)
        self.assertEqual((len(calls), sleeps, out), (2, [2], [0.81, 0.00004]))

    def test_failed_call_retried_then_success(self):
        sleeps = []
        calls, out = self.run_with([done([], SECRET, 22), self.ok()], sleep=sleeps.append)
        self.assertEqual((len(calls), sleeps, out), (2, [2], [0.81, 0.00004]))

    def test_retries_exhausted_message_has_no_text(self):
        sleeps = []
        with self.assertRaises(RuntimeError) as cm:
            self.run_with([done([], SECRET, 22)], sleep=sleeps.append)
        self.assertEqual(sleeps, [2, 4, 8])
        self.assertIn('4 attempts', str(cm.exception))
        self.assertIn('exit code 22', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))

    def test_empty_makes_no_call(self):
        with mock.patch('subprocess.run') as m:
            self.assertEqual(tei.rerank_batch(SECRET, []), [])
        m.assert_not_called()

    def test_integer_scores_become_floats(self):
        _, out = self.run_with([self.ok([{'index': 0, 'score': 1}, {'index': 1, 'score': 0}])])
        self.assertEqual(out, [1.0, 0.0])
        self.assertIsInstance(out[0], float)


# ---------- evidence ----------
class EvidenceText(unittest.TestCase):
    def evidence(self, window):
        ids = ['a#%d' % i for i in range(5)] + ['b#0'] + ['c#0', 'c#1']
        texts = ['a%d' % i for i in range(5)] + ['b0'] + ['c0', 'c1']
        return rerank.Evidence(ids, texts, window)

    def test_windows_at_page_edges(self):
        self.assertEqual(self.evidence(0).text('a', 0), 'a0')
        self.assertEqual(self.evidence(1).text('a', 0), 'a0 a1')
        self.assertEqual(self.evidence(1).text('a', 2), 'a1 a2 a3')
        self.assertEqual(self.evidence(1).text('a', 4), 'a3 a4')
        self.assertEqual(self.evidence(2).text('a', 0), 'a0 a1 a2')
        self.assertEqual(self.evidence(2).text('a', 2), 'a0 a1 a2 a3 a4')
        self.assertEqual(self.evidence(2).text('a', 4), 'a2 a3 a4')

    def test_single_passage_page(self):
        for w in rerank.WINDOWS:
            self.assertEqual(self.evidence(w).text('b', 0), 'b0')

    def test_never_crosses_into_another_page(self):
        self.assertEqual(self.evidence(2).text('c', 0), 'c0 c1')
        self.assertEqual(self.evidence(2).text('c', 1), 'c0 c1')
        self.assertNotIn('b0', self.evidence(2).text('a', 4))

    def test_page_order_is_by_passage_index(self):
        ev = rerank.Evidence(['x#2', 'x#0', 'x#1'], ['two', 'zero', 'one'], 1)
        self.assertEqual(ev.text('x', 0), 'zero one')

    def test_page_id_with_hash_and_bad_inputs(self):
        self.assertEqual(rerank.Evidence(['a#b#0', 'a#b#1'], ['x', 'y'], 1).text('a#b', 1), 'x y')
        with self.assertRaises(ValueError):
            self.evidence(1).text('a', 9)
        with self.assertRaises(ValueError):
            self.evidence(1).text('zz', 0)
        for bad in (3, -1):
            with self.assertRaises(ValueError):
                self.evidence(bad)
        with self.assertRaises(ValueError):
            rerank.Evidence(['nohash'], ['x'])


# ---------- cache ----------
class Cache(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, 'sub', 'cache.jsonl')

    def open(self):
        c = rerank.ScoreCache(self.path)
        self.addCleanup(c.close)
        return c

    def key(self, n):
        return rerank.cache_key('m', 'q%d' % n, SECRET)

    def test_key_is_sha256_of_length_prefixed_model_query_and_text(self):
        raw = SECRET.encode()
        want = hashlib.sha256(b'1:m1:q%d:' % len(raw) + raw).hexdigest()
        self.assertEqual(rerank.cache_key('m', 'q', SECRET), want)
        self.assertNotEqual(rerank.cache_key('m2', 'q', SECRET), want)
        # a newline inside a field cannot move text from one field to the next
        self.assertNotEqual(rerank.cache_key('m', 'a\nb', 'c'), rerank.cache_key('m', 'a', 'b\nc'))

    def test_round_trip_and_mode_600(self):
        c = self.open()
        self.assertEqual(c.scores, {})
        c.add([(self.key(1), 0.5), (self.key(2), 1e-05)])
        c.add([(self.key(3), 1)])
        c.close()
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)
        self.assertEqual(self.open().scores, {self.key(1): 0.5, self.key(2): 1e-05, self.key(3): 1.0})

    def test_existing_file_is_made_mode_600(self):
        os.makedirs(os.path.dirname(self.path))
        with open(self.path, 'w') as f:
            f.write(json.dumps({'k': self.key(1), 's': 0.5}) + '\n')
        os.chmod(self.path, 0o644)
        self.assertEqual(self.open().scores, {self.key(1): 0.5})
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o600)

    def test_truncated_last_line_is_ignored_and_cut(self):
        c = self.open()
        c.add([(self.key(1), 0.5)])
        c.close()
        with open(self.path, 'a') as f:
            f.write('{"k": "%s", "s": 0.' % self.key(2))  # an interrupted write
        c = self.open()
        self.assertEqual(c.scores, {self.key(1): 0.5})
        c.add([(self.key(3), 0.25)])
        c.close()
        self.assertEqual(self.open().scores, {self.key(1): 0.5, self.key(3): 0.25})

    def test_bad_complete_line_is_refused(self):
        os.makedirs(os.path.dirname(self.path))
        for bad in ('not json', '{"k": "short", "s": 0.5}', '{"k": "%s", "s": NaN}' % self.key(1),
                    '{"k": "%s", "s": true}' % self.key(1)):
            with open(self.path, 'w') as f:
                f.write(bad + '\n' + json.dumps({'k': self.key(2), 's': 0.5}) + '\n')
            with self.assertRaises(SystemExit) as cm:
                self.open()
            self.assertIn('line 1', str(cm.exception))

    def test_refused_inside_a_git_work_tree(self):
        os.mkdir(os.path.join(self.tmp.name, '.git'))
        with self.assertRaises(SystemExit) as cm:
            self.open()
        self.assertIn('git work tree', str(cm.exception))
        self.assertFalse(os.path.exists(self.path))

    def test_refused_through_a_symlink(self):
        target = os.path.join(self.tmp.name, 'target.jsonl')
        with open(target, 'w') as f:
            f.write('')
        os.makedirs(os.path.dirname(self.path))
        os.symlink(target, self.path)
        with self.assertRaises(SystemExit) as cm:
            self.open()
        self.assertIn('symbolic link', str(cm.exception))

    def test_one_run_at_a_time(self):
        self.open()
        with self.assertRaises(SystemExit) as cm:
            rerank.ScoreCache(self.path)
        self.assertIn('another run', str(cm.exception))

    def test_rerank_page_scores_batches_and_reuses_the_cache(self):
        c = self.open()
        sent = []

        def call(query, texts):
            sent.append(list(texts))
            return [len(t) / 10 for t in texts]
        texts = ['t1', 'tt2', 'ttt3', 'tt2', 'ttttt5']
        got = rerank.rerank_page_scores('q', ['a', 'b', 'c', 'd', 'e'], texts, 'm', c, 2, call)
        self.assertEqual(got, {'a': 0.2, 'b': 0.3, 'c': 0.4, 'd': 0.3, 'e': 0.6})
        self.assertEqual(sent, [['t1', 'tt2'], ['ttt3', 'ttttt5']])  # the repeated text is sent once
        self.assertEqual((c.scored, c.cached), (4, 1))
        sent.clear()
        again = rerank.rerank_page_scores('q', ['a', 'x'], ['t1', 'new'], 'm', c, 2, call)
        self.assertEqual((again, sent, c.scored, c.cached), ({'a': 0.2, 'x': 0.3}, [['new']], 5, 2))
        self.assertEqual(rerank.rerank_page_scores('q', [], [], 'm', c, 2, call), {})
        c.close()
        with open(self.path) as f:
            lines = [json.loads(line) for line in f]
        self.assertEqual(len(lines), 5)
        self.assertTrue(all(sorted(x) == ['k', 's'] for x in lines))


class Reorder(unittest.TestCase):
    BASE = [('a', 3.0), ('b', 2.0), ('c', 1.0), ('d', 0.5), ('e', 0.1)]
    RR = {'a': 0.125, 'b': 0.875, 'c': 0.5}

    def test_top_rescored_tail_in_base_order(self):
        got = rerank.reorder(self.BASE, self.RR, 3, 1.0)
        self.assertEqual(got, [('b', 0.875, 0.875), ('c', 0.5, 0.5), ('a', 0.125, 0.125), ('d', None, None),
                               ('e', None, None)])

    def test_mix_uses_min_max_base_scores_of_the_rescored_pages(self):
        got = rerank.reorder(self.BASE, self.RR, 3, 0.5)  # base norm a 1, b 0.5, c 0
        self.assertEqual([(p, f) for p, f, _ in got[:3]], [('b', 0.6875), ('a', 0.5625), ('c', 0.25)])
        got = rerank.reorder(self.BASE, self.RR, 3, 0.0)
        self.assertEqual([(p, f) for p, f, _ in got[:3]], [('a', 1.0), ('b', 0.5), ('c', 0.0)])

    def test_equal_base_scores_normalize_to_one_and_ties_keep_base_rank(self):
        base = [('a', 2.0), ('b', 2.0), ('c', 2.0)]
        got = rerank.reorder(base, {'a': 0.5, 'b': 0.5, 'c': 0.75}, 3, 0.5)
        self.assertEqual([(p, f) for p, f, _ in got], [('c', 0.875), ('a', 0.75), ('b', 0.75)])
        self.assertEqual(rerank.min_max([]), [])

    def test_mix_range(self):
        for bad in (-0.1, 1.1, float('nan'), float('inf')):
            with self.assertRaises(ValueError):
                rerank.reorder(self.BASE, self.RR, 3, bad)


# ---------- run_offline --method rerank ----------
class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.stores = {'Q': store([(q, Q) for q in ('r1', 'r2', 'r3')], 'sha-q'), 'P': page_store(),
                       'G': passage_store()}
        self.passages = self.write_passages(passage_rows())
        self.cache = os.path.join(self.dir, 'cache', 'rerank.jsonl')
        self.queries = self.write_queries()

    def write_passages(self, rows, name='passages.jsonl'):
        path = os.path.join(self.dir, name)
        with open(path, 'w') as f:
            for page, i in rows:
                f.write(json.dumps({'page_id': page, 'i': i, 'start': 0, 'end': 1, 'text': word(page, i)}) + '\n')
        return path

    def write_queries(self):
        items = [{'id': 'r1', 'query': QUERY_TEXT['r1'], 'mode': 'related', 'category': 'known-item',
                  'relevant': ['p4']},
                 {'id': 'r2', 'query': QUERY_TEXT['r2'], 'mode': 'related', 'category': 'theme',
                  'relevant': ['p1', 'p3'], 'judged_partial': ['p2']},
                 {'id': 'r3', 'query': QUERY_TEXT['r3'], 'mode': 'related', 'category': 'no-answer'}]
        path = os.path.join(self.dir, 'queries.json')
        with open(path, 'w') as f:
            json.dump({'queries': items}, f)
        with open(path, 'rb') as f:
            self.stores['Q'][0]['source_sha256'] = hashlib.sha256(f.read()).hexdigest()
        return path

    def argv(self, *extra, method='rerank', label='lab'):
        out = ['--queries', self.queries, '--query-vectors', 'Q', '--out-dir', os.path.join(self.dir, 'out'),
               '--label', label, '--method', method]
        if method == 'rerank':
            out += ['--page-store', 'P', '--passage-store', 'G', '--passages', self.passages,
                    '--rerank-cache', self.cache]
        return out + list(extra)

    def run_cli(self, *extra, method='rerank', fake=None, label='lab'):
        self.fake = fake or FakeReranker()
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(run_offline.vectors, 'load_store', lambda prefix: self.stores[prefix]), \
                mock.patch('subprocess.run', self.fake), contextlib.redirect_stdout(out), \
                contextlib.redirect_stderr(err):
            run_offline.main(self.argv(*extra, method=method, label=label))
        self.stdout, self.stderr = out.getvalue(), err.getvalue()
        path = self.stdout.strip().split('\n')[-1].split(' ', 1)[1]
        with open(path) as f:
            return json.load(f), path

    def fails(self, *extra, fake=None):
        with self.assertRaises(SystemExit) as cm:
            self.run_cli(*extra, fake=fake)
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))
        return str(cm.exception.code)

    def usage_error(self, *extra):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit):
            run_offline.parse_args(self.argv(*extra))
        return err.getvalue()

    def test_only_the_top_n_are_reordered_and_the_tail_keeps_base_order(self):
        res, path = self.run_cli('--base', 'page', '--rerank-top', '3')
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        r1 = res['queries'][0]
        # base p1 p2 p3 | p4 p5; reranker p1 0.25, p2 0.5, p3 1.0 (p4 would score 0.75 but is not rescored)
        self.assertEqual(r1['returned'], ['p3', 'p2', 'p1', 'p4', 'p5'])
        self.assertEqual(r1['scores'], [1.0, 0.5, 0.25, None, None])
        self.assertEqual(r1['rerank_scores'], [1.0, 0.5, 0.25, None, None])
        self.assertEqual(r1['best_passages'], [2, 0, 1, 1, 0])
        self.assertEqual(r1['passage_counts'], [3, 3, 3, 3, 1])
        self.assertEqual((r1['relevant_ranks'], r1['first_relevant_rank']), ({'p4': 4}, 4))
        self.assertEqual(res['server']['image_tag'], 'offline:rerank:page:top3:w1')
        self.assertEqual(res['server']['embedding_model'], 'm1')
        off = res['offline']
        self.assertEqual((off['method'], off['base'], off['rerank_top'], off['window'], off['rerank_mix']),
                         ('rerank', ['page'], 3, 1, 1.0))
        self.assertEqual(off['rerank_model_id'], 'rr-model')
        self.assertEqual(off['rerank_cache'], {'pairs_scored': 9, 'pairs_cached': 0})
        self.assertEqual((off['agg'], off['parts'], off['rrf_k'], off['weights'], off['depth']),
                         (None, None, None, None, None))
        self.assertEqual(sorted(off['stores']), ['page', 'passage', 'query'])
        self.assertEqual(off['top_scores']['answered']['top_score'], {'min': 1.0, 'median': 1.0, 'max': 1.0})
        # evidence: the best passage and one neighbour on each side, from the same page only
        self.assertEqual(self.fake.calls[0], (QUERY_TEXT['r1'], [
            'zzp1s0zz zzp1s1zz zzp1s2zz', 'zzp2s0zz zzp2s1zz', 'zzp3s1zz zzp3s2zz']))
        self.assertEqual([q for q, _ in self.fake.calls], [QUERY_TEXT[q] for q in ('r1', 'r2', 'r3')])

    def test_window_option(self):
        self.run_cli('--base', 'page', '--rerank-top', '5', '--window', '0')
        self.assertEqual(self.fake.calls[0][1], ['zzp1s1zz', 'zzp2s0zz', 'zzp3s2zz', 'zzp4s1zz', 'zzp5s0zz'])
        self.cache += '.2'  # the single-passage page's evidence is the same in both runs
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '5', '--window', '2')
        self.assertEqual(self.fake.calls[0][1][4], 'zzp5s0zz')  # single-passage page
        self.assertEqual(self.fake.calls[0][1][2], 'zzp3s0zz zzp3s1zz zzp3s2zz')
        self.assertEqual(res['server']['image_tag'], 'offline:rerank:page:top5:w2')
        self.assertIn('invalid choice', self.usage_error('--base', 'page', '--window', '3'))

    def test_rerank_mix_hand_computed(self):
        # rescored p1 p2 p3: base 1, 0.75, 0.5 -> min-max 1, 0.5, 0; reranker 0.25, 0.5, 1.0
        want = {'1': (['p3', 'p2', 'p1'], [1.0, 0.5, 0.25]),
                '0': (['p1', 'p2', 'p3'], [1.0, 0.5, 0.0]),
                '0.5': (['p1', 'p2', 'p3'], [0.625, 0.5, 0.5]),       # p2 and p3 tie: base rank decides
                '0.75': (['p3', 'p2', 'p1'], [0.75, 0.5, 0.4375])}
        for mix, (ids, scores) in want.items():
            res, _ = self.run_cli('--base', 'page', '--rerank-top', '3', '--rerank-mix', mix)
            r1 = res['queries'][0]
            self.assertEqual(r1['returned'], ids + ['p4', 'p5'], mix)
            self.assertEqual(r1['scores'], scores + [None, None], mix)
            self.assertEqual(r1['rerank_scores'][:3], [RR[p] for p in ids])
            self.assertEqual(res['offline']['rerank_mix'], float(mix))
        self.assertEqual(res['server']['image_tag'], 'offline:rerank:page:top3:w1:m0.75')
        for bad in ('1.5', '-0.1', 'nan', 'inf'):
            self.assertIn('--rerank-mix', self.usage_error('--base', 'page', '--rerank-mix', bad))

    def test_reranker_ties_keep_base_rank(self):
        fake = FakeReranker(scores=dict(RR, p1=0.5, p2=0.5, p3=0.5))
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '4', fake=fake)
        self.assertEqual(res['queries'][0]['returned'], ['p4', 'p1', 'p2', 'p3', 'p5'])
        fake = FakeReranker(scores=dict(RR, p1=0.25, p2=0.5, p3=0.5))
        self.cache += '.2'  # other scores for the same pairs
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '3', fake=fake)
        self.assertEqual(res['queries'][0]['returned'], ['p2', 'p3', 'p1', 'p4', 'p5'])

    def test_rerank_top_beyond_the_cap(self):
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '5', '--cap', '2')
        r1 = res['queries'][0]
        self.assertEqual((r1['returned'], r1['scores'], r1['capped'], r1['complete']),
                         (['p3', 'p4'], [1.0, 0.75], True, False))
        self.assertEqual(len(self.fake.calls[0][1]), 5)

    def test_batches_stay_within_max_client_batch_size(self):
        fake = FakeReranker(max_batch=2)
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '5', fake=fake)
        self.assertEqual([len(ts) for _, ts in fake.calls], [2, 2, 1] * 3)
        self.assertEqual(res['queries'][0]['returned'], ['p3', 'p4', 'p2', 'p1', 'p5'])

    def test_base_with_one_part_is_that_method_s_ranking(self):
        for part, store_args in (('page', ('--page-store', 'P')), ('passage', ('--passage-store', 'G'))):
            plain, _ = self.run_cli(*store_args, method=part)
            res, _ = self.run_cli('--base', part, '--rerank-top', '5', '--rerank-mix', '0')
            for a, b in zip(plain['queries'], res['queries']):
                self.assertEqual(a['returned'], b['returned'], part)
            self.assertEqual(plain['offline']['candidates_sha256'], res['offline']['candidates_sha256'])
        self.assertEqual(plain['queries'][0]['returned'], ['p2', 'p3', 'p1', 'p4', 'p5'])
        res, _ = self.run_cli('--base', 'passage', '--rerank-top', '3', '--agg', 'top2')
        self.assertEqual(res['queries'][0]['returned'], ['p3', 'p2', 'p1', 'p4', 'p5'])
        self.assertEqual(res['offline']['agg'], 'top2')
        self.assertEqual(res['server']['image_tag'], 'offline:rerank:passage:top3:w1')

    def test_base_with_several_parts_is_their_rrf(self):
        extra = ('--page-store', 'P', '--passage-store', 'G', '--weights', '1,2', '--rrf-k', '10', '--depth', '4')
        fusion, _ = self.run_cli('--parts', 'page,passage', *extra, method='rrf')
        res, _ = self.run_cli('--base', 'page,passage', '--rerank-top', '5', '--rerank-mix', '0', *extra[4:])
        for a, b in zip(fusion['queries'], res['queries']):
            self.assertEqual(a['returned'], b['returned'])
        off = res['offline']
        self.assertEqual((off['base'], off['weights'], off['rrf_k'], off['depth'], off['agg']),
                         (['page', 'passage'], [1.0, 2.0], 10, 4, 'max'))
        self.assertEqual(res['server']['image_tag'], 'offline:rerank:page+passage:top5:w1:m0')
        # pages outside both depth-4 lists have no base score and are not returned, as in the rrf run
        self.assertEqual(len(res['queries'][0]['returned']), len(fusion['queries'][0]['returned']))
        res, _ = self.run_cli('--base', 'page,passage', '--rerank-top', '2')
        self.assertEqual(res['queries'][0]['best_passages'][:2], [0, 1])
        self.assertIn('--weights', self.usage_error('--base', 'page,passage', '--weights', '1'))

    def test_option_errors(self):
        self.assertIn('--base', self.usage_error())
        self.assertIn('--base', self.usage_error('--base', 'page,bogus'))
        self.assertIn('--base', self.usage_error('--base', 'page,page'))
        self.assertIn('--rerank-top', self.usage_error('--base', 'page', '--rerank-top', '0'))
        argv = self.argv('--base', 'page')
        for flag in ('--rerank-cache', '--passages', '--passage-store'):
            i = argv.index(flag)
            err = io.StringIO()
            with contextlib.redirect_stderr(err), self.assertRaises(SystemExit):
                run_offline.parse_args(argv[:i] + argv[i + 2:])
            self.assertIn(flag, err.getvalue())

    def test_passages_file_must_match_the_passage_store(self):
        rows = passage_rows()
        for bad in (rows[:-1], rows[1:2] + rows[:1] + rows[2:], rows + [('p9', 0)]):
            self.passages = self.write_passages(bad, 'bad.jsonl')
            fake = FakeReranker()
            msg = self.fails('--base', 'page', fake=fake)
            self.assertIn('does not match the --passage-store', msg)
            self.assertEqual(fake.calls, [])
            self.assertFalse(os.path.exists(self.cache))

    def test_a_top_page_without_passages_is_refused_unless_common_pool(self):
        self.stores['P'] = page_store([('p0', [2.0, 0, 0, 0])])  # ranks first, has no passage
        self.assertIn('no passage', self.fails('--base', 'page'))
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '3', '--common-pool')
        self.assertEqual(res['queries'][0]['returned'], ['p3', 'p2', 'p1', 'p4', 'p5'])

    def test_model_change_during_the_run_writes_nothing(self):
        msg = self.fails('--base', 'page', fake=FakeReranker(models=('m-a', 'm-b')))
        self.assertIn('model changed', msg)

    def test_reranker_failure_is_reported_without_text(self):
        with mock.patch.object(tei, 'rerank_batch', side_effect=RuntimeError('rerank failed after 4 attempts')):
            with self.assertRaises(SystemExit) as cm:
                run_offline.rerank_call('c')(SECRET, [SECRET])
        self.assertIn('4 attempts', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))

    def test_second_run_makes_no_reranker_calls_and_matches(self):
        first, _ = self.run_cli('--base', 'page', '--rerank-top', '4')
        self.assertEqual(len(self.fake.calls), 3)
        second, _ = self.run_cli('--base', 'page', '--rerank-top', '4')
        self.assertEqual(self.fake.calls, [])
        for key in ('returned', 'scores', 'rerank_scores', 'best_passages'):
            self.assertEqual([r[key] for r in first['queries']], [r[key] for r in second['queries']])
        self.assertEqual(first['offline']['rerank_cache'], {'pairs_scored': 12, 'pairs_cached': 0})
        self.assertEqual(second['offline']['rerank_cache'], {'pairs_scored': 0, 'pairs_cached': 12})
        self.assertEqual(stat.S_IMODE(os.stat(self.cache).st_mode), 0o600)
        res, _ = self.run_cli('--base', 'page', '--rerank-top', '5')  # one new pair per query
        self.assertEqual(res['offline']['rerank_cache'], {'pairs_scored': 3, 'pairs_cached': 12})

    def test_progress_goes_to_stderr_as_numbers(self):
        self.run_cli('--base', 'page')
        lines = self.stderr.strip().split('\n')
        self.assertEqual(len(lines), 3)
        for n, line in enumerate(lines, 1):
            self.assertRegex(line, r'^rerank: %d/3 queries, \d+\.\d pairs/s$' % n)

    def test_no_query_or_page_text_anywhere(self):
        res, path = self.run_cli('--base', 'page', '--rerank-top', '5', '--window', '2')
        self.assertTrue(self.fake.calls)
        with open(path) as f:
            body = f.read()
        with open(self.cache) as f:
            cache = f.read()
        words = list(QUERY_TEXT.values()) + [word(p, i) for p, i in passage_rows()] + ['zzp', 'zzq']
        for text in (self.stdout, self.stderr, body, cache):
            for w in words:
                self.assertNotIn(w, text)
        lines = [json.loads(line) for line in cache.strip().split('\n')]
        self.assertEqual(len(lines), 15)
        for line in lines:
            self.assertEqual(sorted(line), ['k', 's'])
            self.assertRegex(line['k'], r'^[0-9a-f]{64}$')

    def test_null_scores_survive_compare_and_summarize(self):
        plain, pa = self.run_cli('--page-store', 'P', method='page', label='plain')
        res, pb = self.run_cli('--base', 'page', '--rerank-top', '2', label='rr')
        self.assertNotEqual(pa, pb)
        self.assertIn(None, res['queries'][0]['scores'])
        run_offline.check_finite_scores(res['queries'])
        qf = measure.load_judgments(self.queries)
        lines, errors = compare_runs.compare(measure.load_run(pa), measure.load_run(pb), qf=qf)
        self.assertEqual(errors, [])
        self.assertIn('check candidates: ok', lines)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            compare_runs.main([pa, pb, '--queries', self.queries])
            summarize_runs.main([pa, pb, '--queries', self.queries])
        rows = [ln.split() for ln in out.getvalue().split('\n') if ln.startswith(('plain ', 'rr '))]
        self.assertEqual([r[1] for r in rows], ['offline:page', 'offline:rerank:page:top2:w1'])
        self.assertIsInstance(run_offline.ev.compare_results(plain, res), list)
        self.assertIn('overall B', run_offline.ev.format_compare(plain, res))

    def test_non_finite_check_and_top_scores_accept_null(self):
        recs = [{'id': 'a', 'scores': [0.5, None], 'rerank_scores': [0.5, None], 'returned': ['x', 'y'],
                 'relevant_ranks': {'x': 1}},
                {'id': 'b', 'scores': [None], 'returned': ['z'], 'relevant_ranks': {}}]
        run_offline.check_finite_scores(recs)
        self.assertEqual(run_offline.top_scores(recs)['answered']['top_score'], {'min': 0.5, 'median': 0.5, 'max': 0.5})
        self.assertIsNone(run_offline.top_scores(recs)['no_answer']['top_score'])
        recs[0]['rerank_scores'][1] = math.inf
        with self.assertRaises(SystemExit):
            run_offline.check_finite_scores(recs)

    def test_existing_methods_unchanged_and_never_call_the_reranker(self):
        runs = {'page': ('--page-store', 'P'), 'passage': ('--passage-store', 'G'),
                'blend': ('--page-store', 'P', '--passage-store', 'G'),
                'rrf': ('--parts', 'page,passage', '--page-store', 'P', '--passage-store', 'G')}
        want = {'page': (['p1', 'p2', 'p3', 'p4', 'p5'], [1.0, 0.75, 0.5, 0.25, 0.0], 'offline:page'),
                'passage': (['p2', 'p3', 'p1', 'p4', 'p5'], [1.0, 0.75, 0.5, 0.25, 0.0], 'offline:passage:max'),
                'blend': (['p2', 'p1', 'p3', 'p4', 'p5'], [0.875, 0.75, 0.625, 0.25, 0.0],
                          'offline:blend:max:a0.5'),
                'rrf': (['p2', 'p1', 'p3', 'p4', 'p5'], [round(x, 4) for x in (
                    1 / 61 + 1 / 62, 1 / 61 + 1 / 63, 1 / 62 + 1 / 63, 2 / 64, 2 / 65)],
                    'offline:rrf:page+passage:k60')}
        with mock.patch.object(tei, 'rerank_batch', side_effect=AssertionError), \
                mock.patch.object(tei, 'info', side_effect=AssertionError):
            for method, extra in runs.items():
                res, _ = self.run_cli(*extra, method=method)
                r1 = res['queries'][0]
                ids, scores, tag = want[method]
                self.assertEqual((r1['returned'], r1['scores']), (ids, scores), method)
                self.assertEqual(res['server']['image_tag'], tag)
                self.assertNotIn('rerank_scores', r1)
                for key in ('base', 'rerank_top', 'window', 'rerank_mix', 'rerank_model_id', 'rerank_cache'):
                    self.assertNotIn(key, res['offline'])
        self.assertFalse(os.path.exists(self.cache))


if __name__ == '__main__':
    unittest.main()
