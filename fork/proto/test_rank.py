import array
import contextlib
import io
import json
import os
import stat
import sys
import tempfile
import types
import unittest
from unittest import mock

try:
    import vectors
except ImportError:
    vectors = types.ModuleType('vectors')
    vectors.load_store = None
    sys.modules['vectors'] = vectors

import rank
import run_offline

Q = [1.0, 0.0, 0.0, 0.0]
PAGE_ROWS = {'p-a': [1, 0, 0, 0], 'p-b': [0.6, 0.8, 0, 0], 'p-c': [0, 1, 0, 0]}
PASSAGE_ROWS = [('p-a#0', [0, 1, 0, 0]), ('p-a#1', [1, 0, 0, 0]), ('p-a#2', [0.6, 0.8, 0, 0]),
                ('p-b#0', [0.8, 0.6, 0, 0]), ('p-c#0', [0, 0, 1, 0]), ('p-c#1', [0, 0, 0, 1])]
SECRET = 'SECRET-QUERY-TEXT'


def store(rows, model='m1', sha='sha-x'):
    ids = [i for i, _ in rows]
    data = array.array('f')
    for _, v in rows:
        data.extend(v)
    meta = {'count': len(ids), 'dim': 4, 'model_id': model, 'ids': ids, 'source_sha256': sha, 'extra': {}}
    return meta, data


def page_store(model='m1'):
    return store(list(PAGE_ROWS.items()), model, 'sha-pages')


def passage_store(model='m1'):
    return store(PASSAGE_ROWS, model, 'sha-passages')


def query_store(model='m1'):
    return store([('r1', Q), ('r2', [0, 1, 0, 0]), ('r3', [0, 0, 1, 0]), ('r4', [1, 0, 0, 0])], model, 'sha-q')


class Primitives(unittest.TestCase):
    def test_dot(self):
        self.assertEqual(rank.dot([1, 2, 3, 4], [4, 3, 2, 1]), 20)

    def test_page_scores(self):
        got = rank.page_scores(Q, page_store())
        self.assertEqual(set(got), {'p-a', 'p-b', 'p-c'})
        self.assertAlmostEqual(got['p-a'], 1.0)
        self.assertAlmostEqual(got['p-b'], 0.6, places=6)
        self.assertAlmostEqual(got['p-c'], 0.0)

    def test_passage_max(self):
        got = rank.passage_page_scores(Q, passage_store(), 'max')
        self.assertEqual({p: i for p, (_, i) in got.items()}, {'p-a': 1, 'p-b': 0, 'p-c': 0})
        self.assertAlmostEqual(got['p-a'][0], 1.0)
        self.assertAlmostEqual(got['p-b'][0], 0.8, places=6)
        self.assertAlmostEqual(got['p-c'][0], 0.0)

    def test_passage_top2_and_top3(self):
        top2 = rank.passage_page_scores(Q, passage_store(), 'top2')
        self.assertAlmostEqual(top2['p-a'][0], 0.8, places=6)
        self.assertEqual(top2['p-a'][1], 1)
        self.assertAlmostEqual(top2['p-b'][0], 0.8, places=6)
        top3 = rank.passage_page_scores(Q, passage_store(), 'top3')
        self.assertAlmostEqual(top3['p-a'][0], 1.6 / 3, places=6)
        self.assertEqual(top3['p-a'][1], 1)
        self.assertAlmostEqual(top3['p-b'][0], 0.8, places=6)
        self.assertAlmostEqual(top3['p-c'][0], 0.0)

    def test_prepared_store_and_bad_inputs(self):
        prepared = rank.prepare_passages(passage_store())
        self.assertIs(rank.prepare_passages(prepared), prepared)
        self.assertEqual(prepared.pages[:3], ['p-a'] * 3)
        self.assertEqual(prepared.index, [0, 1, 2, 0, 0, 1])
        self.assertEqual(rank.passage_page_scores(Q, prepared)['p-a'][1], 1)
        with self.assertRaises(ValueError):
            rank.passage_page_scores(Q, passage_store(), 'top9')
        with self.assertRaises(ValueError):
            rank.prepare_passages(store([('nohash', [1, 0, 0, 0])]))

    def test_page_id_with_hash_parses_from_the_right(self):
        got = rank.passage_page_scores(Q, store([('a#b#3', [1, 0, 0, 0])]))
        self.assertEqual(got, {'a#b': (1.0, 3)})

    def test_blend(self):
        got = rank.blend({'x': 1.0, 'y': 0.5}, {'x': 0.0, 'z': 0.25}, 0.75)
        self.assertEqual(got, {'x': 0.75, 'y': 0.5, 'z': 0.25})

    def test_ranked(self):
        scores = {'b': 0.5, 'a': 0.5, 'c': 0.9, 'd': 0.1}
        self.assertEqual(rank.ranked(scores), [('c', 0.9), ('a', 0.5), ('b', 0.5), ('d', 0.1)])
        self.assertEqual(rank.ranked(scores, cap=2), [('c', 0.9), ('a', 0.5)])
        self.assertEqual(rank.ranked(scores, pool={'b', 'd', 'zz'}), [('b', 0.5), ('d', 0.1)])
        self.assertEqual(rank.ranked(scores, pool={'b', 'd'}, cap=1), [('b', 0.5)])


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.stores = {'Q': query_store(), 'P': page_store(), 'G': passage_store()}

    def write_queries(self, extra=None):
        items = [
            {'id': 'r1', 'query': SECRET, 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-b']},
            {'id': 'r2', 'query': SECRET, 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-a', 'p-zz']},
            {'id': 'r3', 'query': SECRET, 'mode': 'related', 'category': 'no-answer'},
            {'id': 'e1', 'query': SECRET, 'mode': 'exact', 'category': 'cat-x', 'relevant': ['p-a']},
        ] + (extra or [])
        path = os.path.join(self.dir, 'queries.json')
        with open(path, 'w') as f:
            json.dump({'queries': items}, f)
        return path

    def run_cli(self, *extra, queries=None):
        argv = ['--queries', queries or self.write_queries(), '--query-vectors', 'Q',
                '--out-dir', os.path.join(self.dir, 'out'), '--label', 'lab'] + list(extra)
        out = io.StringIO()
        with mock.patch.object(run_offline.vectors, 'load_store', lambda prefix: self.stores[prefix]), \
                contextlib.redirect_stdout(out):
            run_offline.main(argv)
        path = out.getvalue().strip().split('\n')[-1].split(' ', 1)[1]
        with open(path) as f:
            return out.getvalue(), json.load(f), path

    def test_page_method(self):
        text, res, path = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertRegex(os.path.basename(path), r'^run-\d{8}-\d{6}-lab\.json$')
        self.assertEqual([r['id'] for r in res['queries']], ['r1', 'r2', 'r3'])
        self.assertEqual(res['base_url'], 'offline')
        self.assertEqual(res['server'], {'image_tag': 'offline:page', 'version': None, 'embedding_model': 'm1'})
        self.assertEqual(res['cap'], 100)
        self.assertEqual(res['offline']['method'], 'page')
        self.assertEqual(res['offline']['stores'], {'query': {'count': 4, 'source_sha256': 'sha-q'},
                                                    'page': {'count': 3, 'source_sha256': 'sha-pages'}})
        r1, r2, r3 = res['queries']
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r1['scores'], [1.0, 0.6, 0.0])
        self.assertEqual(r1['relevant_ranks'], {'p-b': 2})
        self.assertEqual((r1['recall_at_10'], r1['precision_at_5'], r1['mrr']), (1.0, 0.2, 0.5))
        self.assertEqual((r1['recall_at_100'], r1['first_relevant_rank']), (1.0, 2))
        self.assertFalse(r1['capped'])
        self.assertEqual(r1['cold_ms'], r1['warm_ms'])
        self.assertNotIn('best_passages', r1)
        self.assertEqual(r2['returned'], ['p-c', 'p-b', 'p-a'])
        self.assertEqual(r2['relevant_ranks'], {'p-a': 3, 'p-zz': None})
        self.assertEqual((r2['recall_at_10'], r2['recall_at_100'], r2['first_relevant_rank']), (0.5, 0.5, 3))
        self.assertAlmostEqual(r2['mrr'], 1 / 3)
        self.assertEqual(r3['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r3['top10_count'], 3)
        self.assertEqual(r3['relevant_ranks'], {})
        self.assertNotIn('recall_at_100', r3)
        self.assertIsNone(r3['first_relevant_rank'])
        self.assertEqual(res['aggregate']['overall']['queries'], 3)
        extra = res['offline']['extra_aggregate']
        self.assertEqual(extra['overall'], {'queries': 3, 'recall_at_100': 0.75,
                                            'first_relevant_le_10': 2, 'first_relevant_none': 0})
        self.assertEqual(extra['by_category']['no-answer']['recall_at_100'], None)
        self.assertEqual(extra['by_category']['cat-x']['queries'], 2)

    def test_output_has_no_query_text(self):
        text, res, path = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertNotIn(SECRET, text)
        with open(path) as f:
            self.assertNotIn(SECRET, f.read())
        self.assertIn('overall:', text)
        self.assertIn('extra:', text)
        self.assertIn('no-answer', text)
        self.assertNotIn('latency', text)
        self.assertTrue(text.strip().endswith(path))

    def test_passage_method(self):
        _, res, _ = self.run_cli('--method', 'passage', '--passage-store', 'G', '--agg', 'top2')
        self.assertEqual(res['server']['image_tag'], 'offline:passage:top2')
        self.assertEqual(res['offline']['agg'], 'top2')
        self.assertEqual(sorted(res['offline']['stores']), ['passage', 'query'])
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r1['scores'], [0.8, 0.8, 0.0])
        self.assertEqual(r1['best_passages'], [1, 0, 0])
        self.assertEqual(r1['relevant_ranks'], {'p-b': 2})

    def test_blend_method(self):
        _, res, _ = self.run_cli('--method', 'blend', '--page-store', 'P', '--passage-store', 'G',
                                 '--alpha', '0.25')
        self.assertEqual(res['server']['image_tag'], 'offline:blend:max:a0.25')
        self.assertEqual(res['offline']['alpha'], 0.25)
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r1['scores'], [1.0, 0.65, 0.0])
        self.assertEqual(r1['best_passages'], [1, 0, 0])

    def test_pool_and_cap(self):
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-b"}\n\n{"id": "p-c", "x": 1}\n')
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--pool', pool)
        self.assertEqual(res['offline']['pool_size'], 2)
        self.assertEqual(res['queries'][0]['returned'], ['p-b', 'p-c'])
        queries = self.write_queries([{'id': 'r4', 'query': SECRET, 'mode': 'related', 'cap': 1,
                                       'relevant': ['p-c']}])
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '2', queries=queries)
        self.assertEqual(res['cap'], 2)
        self.assertEqual(len(res['queries'][0]['returned']), 2)
        self.assertTrue(res['queries'][0]['capped'])
        r4 = res['queries'][3]
        self.assertEqual((r4['returned'], r4['relevant_ranks'], r4['first_relevant_rank']), (['p-a'], {'p-c': None}, None))

    def test_errors(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P',
                         queries=self.write_queries([{'id': 'r9', 'query': 'q', 'mode': 'related'}]))
        self.assertIn('r9', str(cm.exception))
        self.stores['P'] = page_store('other-model')
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIn('model_id', str(cm.exception))
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_cli('--method', 'blend', '--page-store', 'P')

    def test_refuses_inside_git_worktree(self):
        os.mkdir(os.path.join(self.dir, '.git'))
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIn('git work tree', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def test_compare_accepts_outputs(self):
        _, a, pa = self.run_cli('--method', 'page', '--page-store', 'P')
        _, b, pb = self.run_cli('--method', 'passage', '--passage-store', 'G')
        self.assertIsInstance(run_offline.ev.compare_results(a, b), list)
        self.assertIn('overall B', run_offline.ev.format_compare(a, b))


if __name__ == '__main__':
    unittest.main()
