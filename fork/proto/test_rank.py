import array
import contextlib
import hashlib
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

import compare_runs
import lexical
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
    meta = {'count': len(ids), 'dim': 4, 'model_id': model, 'ids': ids, 'source_sha256': sha, 'extra': {},
            'data_sha256': 'data-' + sha}
    return meta, data


def page_store(model='m1'):
    return store(list(PAGE_ROWS.items()), model, 'sha-pages')


def passage_store(model='m1'):
    return store(PASSAGE_ROWS, model, 'sha-passages')


def query_store(model='m1'):
    return store([('r1', Q), ('r2', [0, 1, 0, 0]), ('r3', [0, 0, 1, 0]), ('r4', [1, 0, 0, 0])], model, 'sha-q')


def seal_queries(stores, path):
    """Make the query store look embedded from this queries file; returns the file's sha256."""
    with open(path, 'rb') as f:
        sha = hashlib.sha256(f.read()).hexdigest()
    stores['Q'][0]['source_sha256'] = sha
    return sha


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

    def test_zero_padded_top2z_and_top3z(self):
        top2z = rank.passage_page_scores(Q, passage_store(), 'top2z')
        self.assertAlmostEqual(top2z['p-a'][0], 0.8, places=6)   # (1 + 0.6) / 2, as top2
        self.assertAlmostEqual(top2z['p-b'][0], 0.4, places=6)   # one passage: 0.8 / 2, top2 keeps 0.8
        self.assertEqual(top2z['p-b'][1], 0)
        top3z = rank.passage_page_scores(Q, passage_store(), 'top3z')
        self.assertAlmostEqual(top3z['p-a'][0], 1.6 / 3, places=6)
        self.assertAlmostEqual(top3z['p-b'][0], 0.8 / 3, places=6)
        self.assertAlmostEqual(top3z['p-c'][0], 0.0)
        one = store([('x#0', [1, 0, 0, 0]), ('y#0', [1, 0, 0, 0]), ('y#1', [0, 1, 0, 0]), ('y#2', [0, 0, 1, 0])])
        self.assertAlmostEqual(rank.passage_page_scores(Q, one, 'top3')['x'][0], 1.0)
        self.assertAlmostEqual(rank.passage_page_scores(Q, one, 'top3')['y'][0], 1 / 3)
        self.assertAlmostEqual(rank.passage_page_scores(Q, one, 'top3z')['x'][0], 1 / 3)
        self.assertAlmostEqual(rank.passage_page_scores(Q, one, 'top3z')['y'][0], 1 / 3)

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

    def write_queries(self, extra=None, fields=None):
        items = [
            {'id': 'r1', 'query': SECRET, 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-b']},
            {'id': 'r2', 'query': SECRET, 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-a', 'p-zz']},
            {'id': 'r3', 'query': SECRET, 'mode': 'related', 'category': 'no-answer'},
            {'id': 'e1', 'query': SECRET, 'mode': 'exact', 'category': 'cat-x', 'relevant': ['p-a']},
        ] + (extra or [])
        for item in items:
            item.update((fields or {}).get(item['id'], {}))
        path = os.path.join(self.dir, 'queries.json')
        with open(path, 'w') as f:
            json.dump({'queries': items}, f)
        self.sha = seal_queries(self.stores, path)
        return path

    def run_cli(self, *extra, queries=None, out_dir=None):
        argv = ['--queries', queries or self.write_queries(), '--query-vectors', 'Q',
                '--out-dir', out_dir or os.path.join(self.dir, 'out'), '--label', 'lab'] + list(extra)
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
        self.assertEqual(res['offline']['stores'], {
            'query': {'count': 4, 'source_sha256': self.sha, 'data_sha256': 'data-sha-q', 'extra': {}},
            'page': {'count': 3, 'source_sha256': 'sha-pages', 'data_sha256': 'data-sha-pages', 'extra': {}}})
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
        self.assertEqual(extra['overall'], {'queries': 3, 'judged': 2, 'recall_at_100': 0.75,
                                            'recall_at_100_queries': 2,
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
        self.assertIn('re-embed', str(cm.exception))
        self.stores['P'] = page_store('other-model')
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIn('model_id', str(cm.exception))
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_cli('--method', 'blend', '--page-store', 'P')

    def test_stale_query_store_is_refused(self):
        path = self.write_queries()
        with open(path, 'a') as f:
            f.write(' ')  # the file changed after the queries were embedded
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', queries=path)
        self.assertIn('re-embed', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def test_query_prefix_is_recorded(self):
        self.stores['Q'][0]['extra'] = {'prefix': 'Q: ', 'kind': 'queries'}
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(res['offline']['query_prefix'], 'Q: ')

    def test_cap_must_be_at_least_one_and_is_recorded(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '0')
        for bad in (0, -1, 1.5, True):
            queries = self.write_queries([{'id': 'r4', 'query': SECRET, 'mode': 'related', 'cap': bad}])
            with self.assertRaises(SystemExit) as cm:
                self.run_cli('--method', 'page', '--page-store', 'P', queries=queries)
            self.assertIn('r4', str(cm.exception))
        queries = self.write_queries([{'id': 'r4', 'query': SECRET, 'mode': 'related', 'cap': 1}])
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '2', queries=queries)
        self.assertEqual([r['cap'] for r in res['queries']], [2, 2, 2, 1])

    def test_recall_counts_duplicate_relevant_ids_once(self):
        queries = self.write_queries([{'id': 'r4', 'query': SECRET, 'mode': 'related',
                                       'relevant': ['p-a', 'p-a']}])
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', queries=queries)
        self.assertEqual(res['queries'][3]['recall_at_100'], 1.0)

    def test_alpha_must_be_finite_and_in_unit_range(self):
        for bad in ('1.5', '-0.1', 'nan', 'inf'):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                self.run_cli('--method', 'blend', '--page-store', 'P', '--passage-store', 'G', '--alpha', bad)
        for ok in ('0', '1'):
            self.run_cli('--method', 'blend', '--page-store', 'P', '--passage-store', 'G', '--alpha', ok)

    def test_refuses_inside_git_worktree(self):
        os.mkdir(os.path.join(self.dir, '.git'))
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIn('git work tree', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def test_refuses_through_a_symlink_into_a_git_worktree(self):
        repo = os.path.join(self.dir, 'repo')
        os.makedirs(os.path.join(repo, '.git'))
        os.makedirs(os.path.join(repo, 'sub'))
        os.symlink(os.path.join(repo, 'sub'), os.path.join(self.dir, 'link'))
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', out_dir=os.path.join(self.dir, 'link', 'out'))
        self.assertIn('git work tree', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(repo, 'sub', 'out')))

    def test_result_file_that_is_a_symlink_is_refused(self):
        out = os.path.join(self.dir, 'out')
        os.makedirs(out)
        target = os.path.join(self.dir, 'target.json')
        with open(target, 'w') as f:
            f.write('keep')
        os.symlink(target, os.path.join(out, 'run-x.json'))
        with self.assertRaises(SystemExit) as cm:
            run_offline.write_result(out, 'run-x.json', {'a': 1})
        self.assertIn('symbolic link', str(cm.exception))
        with open(target) as f:
            self.assertEqual(f.read(), 'keep')

    def test_pool_file_lone_carriage_return_is_not_a_line_break(self):
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w', newline='') as f:
            f.write('{"id": "p-b"}\r{"id": "p-c"}\n')
        with self.assertRaises(SystemExit):
            run_offline.load_pool(pool)

    def test_queries_file_is_hashed_around_the_harness_read(self):
        path = self.write_queries()
        with open(path) as f:
            changed = f.read().replace('cat-x', 'cat-y')
        self.stores['Q'][0]['source_sha256'] = hashlib.sha256(changed.encode()).hexdigest()
        real = run_offline.ev.load_queries

        def read_then_change(p):
            out = real(p)
            with open(p, 'w') as f:
                f.write(changed)
            return out
        with mock.patch.object(run_offline.ev, 'load_queries', read_then_change), \
                self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', queries=path)
        self.assertIn('changed while it was read', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def test_queries_sha256_is_recorded(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(res['offline']['queries_sha256'], self.sha)

    def test_recall_at_100_needs_a_cap_of_100_or_a_complete_ranking(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '2')
        r1, r2, _ = res['queries']
        self.assertTrue(r1['capped'])
        self.assertNotIn('recall_at_100', r1)
        self.assertNotIn('recall_at_100', r2)
        extra = res['offline']['extra_aggregate']['overall']
        self.assertEqual((extra['judged'], extra['recall_at_100_queries'], extra['recall_at_100']), (2, 0, None))
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '50')  # all 3 returned
        self.assertEqual([r.get('recall_at_100') for r in res['queries']], [1.0, 0.5, None])
        self.assertEqual(res['offline']['extra_aggregate']['overall']['recall_at_100_queries'], 2)
        queries = self.write_queries([{'id': 'r4', 'query': SECRET, 'mode': 'related', 'cap': 1,
                                       'relevant': ['p-a']}])
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', queries=queries)
        self.assertNotIn('recall_at_100', res['queries'][3])
        self.assertIn('recall_at_100', res['queries'][0])
        self.assertEqual(res['offline']['extra_aggregate']['overall']['recall_at_100_queries'], 2)

    def test_non_finite_score_is_refused_and_nothing_written(self):
        self.stores['P'] = store([('p-a', [float('nan'), 0, 0, 0]), ('p-b', [1, 0, 0, 0])], 'm1', 'sha-pages')
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIn('non-finite', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def two_page_passages(self):
        """A passage store that covers p-a and p-b only."""
        g2 = store([('p-a#0', [1, 0, 0, 0]), ('p-a#1', [0, 1, 0, 0]), ('p-b#0', [0, 1, 0, 0])], 'm1', 'sha-g2')
        g2[0]['extra'] = {'kind': 'passages', 'prefix': ''}
        self.stores['G2'] = g2

    def test_common_pool_restricts_candidates_to_every_source(self):
        self.two_page_passages()
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--common-pool', '--also-store', 'G2')
        self.assertEqual(res['queries'][0]['returned'], ['p-a', 'p-b'])
        off = res['offline']
        self.assertTrue(off['common_pool'])
        self.assertEqual(off['candidate_count'], 2)
        self.assertEqual(off['stores']['also-1'], {'count': 3, 'source_sha256': 'sha-g2',
                                                   'data_sha256': 'data-sha-g2',
                                                   'extra': {'kind': 'passages', 'prefix': ''}})
        self.assertEqual(res['queries'][0]['relevant_ranks'], {'p-b': 2})
        _, passage, _ = self.run_cli('--method', 'passage', '--passage-store', 'G2', '--common-pool',
                                     '--also-store', 'P')
        self.assertEqual(passage['offline']['candidates_sha256'], off['candidates_sha256'])
        _, uncommon, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(uncommon['offline']['candidate_count'], 3)
        self.assertFalse(uncommon['offline']['common_pool'])

    def test_common_pool_with_also_pages_and_pool(self):
        pages_path = os.path.join(self.dir, 'pages.jsonl')
        with open(pages_path, 'w') as f:
            for pid in ('p-b', 'p-c'):
                f.write(json.dumps({'id': pid, 'date': 'd', 'visibility': 'v', 'text': 'tx', 'clean': 'tx'}) + '\n')
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--common-pool', '--also-pages', pages_path)
        self.assertEqual(res['queries'][0]['returned'], ['p-b', 'p-c'])
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-a"}\n{"id": "p-b"}\n')
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--common-pool', '--also-pages', pages_path,
                                 '--pool', pool)
        self.assertEqual(res['queries'][0]['returned'], ['p-b'])
        self.assertEqual((res['offline']['candidate_count'], res['offline']['pool_size']), (1, 2))

    def test_also_options_need_common_pool_and_a_non_query_store(self):
        with contextlib.redirect_stderr(io.StringIO()) as err, self.assertRaises(SystemExit):
            self.run_cli('--method', 'page', '--page-store', 'P', '--also-store', 'G')
        self.assertIn('--common-pool', err.getvalue())
        self.stores['Q'][0]['extra'] = {'kind': 'queries', 'prefix': ''}
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', '--common-pool', '--also-store', 'Q')
        self.assertIn('query store', str(cm.exception))

    def test_run_identity_is_recorded(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        off = res['offline']
        self.assertEqual(off['candidate_count'], 3)
        self.assertEqual(off['candidates_sha256'], hashlib.sha256(b'p-a\np-b\np-c').hexdigest())
        rows = [['r1', ['p-b'], []], ['r2', ['p-a', 'p-zz'], []], ['r3', [], []]]
        self.assertEqual(off['judgments_sha256'],
                         hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest())
        self.assertEqual(off['missing_relevant'], 1)
        self.assertEqual([r['relevant_not_candidates'] for r in res['queries']], [0, 1, 0])
        self.assertNotIn('passage_counts', res['queries'][0])

    def test_judgments_sha256_ignores_order_and_duplicates_only(self):
        q = {'id': 'a', 'relevant': ['y', 'x', 'x'], 'irrelevant': ['z']}
        same = {'id': 'a', 'relevant': ['x', 'y'], 'irrelevant': ['z', 'z']}
        other = {'id': 'a', 'relevant': ['x', 'y'], 'irrelevant': []}
        b = {'id': 'b', 'relevant': [], 'irrelevant': []}
        self.assertEqual(run_offline.judgments_sha256([q, b]), run_offline.judgments_sha256([b, same]))
        self.assertNotEqual(run_offline.judgments_sha256([q, b]), run_offline.judgments_sha256([other, b]))

    def test_passage_counts_for_passage_methods(self):
        _, res, _ = self.run_cli('--method', 'passage', '--passage-store', 'G')
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r1['passage_counts'], [3, 1, 2])
        _, res, _ = self.run_cli('--method', 'blend', '--page-store', 'P', '--passage-store', 'G')
        self.assertEqual(res['queries'][0]['passage_counts'], [3, 1, 2])

    def labelled_queries(self):
        return self.write_queries(fields={'r1': {'judged_partial': ['p-c']}, 'r2': {'judged_not': ['p-b']},
                                          'r3': {'irrelevant': ['p-a']}})

    def test_label_states_per_query_and_coverage(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', queries=self.labelled_queries())
        r1, r2, r3 = res['queries']
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        self.assertEqual(r1['labels_at_10'], {'relevant': 1, 'partial': 1, 'not': 0, 'unjudged': 1})
        self.assertEqual(r1['labels_at_5'], r1['labels_at_10'])
        self.assertEqual(r2['returned'], ['p-c', 'p-b', 'p-a'])
        self.assertEqual(r2['labels_at_10'], {'relevant': 1, 'partial': 0, 'not': 1, 'unjudged': 1})
        self.assertEqual(r3['labels_at_10'], {'relevant': 0, 'partial': 0, 'not': 1, 'unjudged': 2})
        cov = res['offline']['label_coverage']
        self.assertEqual(cov['overall'], {'queries': 2, 'judged_at_10': 0.6667, 'judged_at_5': 0.6667})
        self.assertEqual(sorted(cov['by_category']), ['cat-x'])  # no-answer queries are left out
        self.assertEqual((r1['recall_at_10'], r1['mrr']), (1.0, 0.5))  # partial scores as not relevant
        _, plain, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(plain['queries'][0]['labels_at_10'], {'relevant': 1, 'partial': 0, 'not': 0, 'unjudged': 2})

    def test_labels_at_5_and_at_10_differ_on_a_long_list(self):
        q = {'id': 'x', 'mode': 'related', 'category': 'c', 'relevant': ['d1'], 'irrelevant': ['d7']}
        scores = {'d%d' % i: 1 - i / 100 for i in range(12)}
        labels = {'d1': 'relevant', 'd3': 'partial', 'd7': 'not'}
        rec = run_offline.run_one(q, None, 100, lambda q, v: (scores, None), set(scores), None, labels)
        self.assertEqual(rec['labels_at_5'], {'relevant': 1, 'partial': 1, 'not': 0, 'unjudged': 3})
        self.assertEqual(rec['labels_at_10'], {'relevant': 1, 'partial': 1, 'not': 1, 'unjudged': 7})

    def test_judged_keys_are_read_from_the_file_and_checked(self):
        bad = self.write_queries(fields={'r1': {'judged_not': 'p-a'}})
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', queries=bad)
        self.assertIn('judged_not must be a list', str(cm.exception))
        overlap = self.write_queries(fields={'r1': {'judged_partial': ['p-b']}})
        with self.assertRaises(SystemExit) as cm:
            self.run_cli('--method', 'page', '--page-store', 'P', queries=overlap)
        self.assertIn('more than one', str(cm.exception))
        self.assertFalse(os.path.exists(os.path.join(self.dir, 'out')))

    def test_judged_keys_change_queries_sha256_but_not_judgments_sha256(self):
        _, plain, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        _, labelled, _ = self.run_cli('--method', 'page', '--page-store', 'P',
                                      queries=self.write_queries(fields={'r1': {'judged_partial': ['p-c']}}))
        self.assertEqual(plain['offline']['judgments_sha256'], labelled['offline']['judgments_sha256'])
        self.assertNotEqual(plain['offline']['queries_sha256'], labelled['offline']['queries_sha256'])

    def test_top_scores_of_no_answer_and_answered_queries(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertEqual(res['offline']['top_scores'], {
            'no_answer': {'queries': 1, 'returned_at_10': 3, 'top_score': {'min': 0.0, 'median': 0.0, 'max': 0.0}},
            'answered': {'queries': 2, 'returned_at_10': 6, 'top_score': {'min': 1.0, 'median': 1.0, 'max': 1.0}}})
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-b"}\n')
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--pool', pool)
        self.assertEqual(res['offline']['top_scores']['answered']['top_score'],
                         {'min': 0.6, 'median': 0.7, 'max': 0.8})

    def test_passage_count_median_of_top_10_and_candidates(self):
        _, res, _ = self.run_cli('--method', 'passage', '--passage-store', 'G', '--cap', '1')
        self.assertEqual([r['passage_counts'] for r in res['queries']], [[3], [3], [2]])
        self.assertEqual(res['offline']['passage_count_median'], {'top_10': 3, 'candidates': 2})
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIsNone(res['offline']['passage_count_median'])

    def test_zero_padded_agg_option(self):
        _, res, _ = self.run_cli('--method', 'passage', '--passage-store', 'G', '--agg', 'top2z')
        self.assertEqual(res['server']['image_tag'], 'offline:passage:top2z')
        self.assertEqual(res['offline']['agg'], 'top2z')
        r1 = res['queries'][0]
        self.assertEqual((r1['returned'], r1['scores']), (['p-a', 'p-b', 'p-c'], [0.8, 0.4, 0.0]))

    def test_complete_ranking_at_a_small_cap_gets_recall_at_100_in_both_tools(self):
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '3')  # 3 candidates
        r1 = res['queries'][0]
        self.assertEqual((r1['capped'], r1['complete'], r1['recall_at_100']), (True, True, 1.0))
        lines, errors = compare_runs.compare(res, res)
        self.assertEqual(errors, [])
        i = lines.index('metric recall_at_100_known')
        self.assertRegex(lines[i + 2], r'^  overall +n=2 ')
        _, cut, _ = self.run_cli('--method', 'page', '--page-store', 'P', '--cap', '2')
        self.assertFalse(cut['queries'][0]['complete'])
        lines, _ = compare_runs.compare(cut, cut)
        self.assertRegex(lines[lines.index('metric recall_at_100_known') + 2], r'^  overall +n=0 ')

    def test_compare_identity_checks_pass_on_offline_outputs(self):
        queries = self.labelled_queries()
        _, a, _ = self.run_cli('--method', 'page', '--page-store', 'P', queries=queries)
        _, b, _ = self.run_cli('--method', 'blend', '--page-store', 'P', '--passage-store', 'G', queries=queries)
        qf = compare_runs.measure.load_judgments(queries)
        lines, errors = compare_runs.compare(a, b, qf=qf)
        self.assertEqual(errors, [])
        for name in ('query_vectors', 'queries_file_sha256', 'queries_file_judgments', 'judgments', 'queries'):
            self.assertIn('check %s: ok' % name, lines)
        self.stores['Q2'] = query_store()
        self.stores['Q2'][0].update(source_sha256=self.sha, data_sha256='other')
        argv_q2 = ['--queries', queries, '--query-vectors', 'Q2', '--out-dir', os.path.join(self.dir, 'out'),
                   '--label', 'q2', '--method', 'page', '--page-store', 'P']
        out = io.StringIO()
        with mock.patch.object(run_offline.vectors, 'load_store', lambda prefix: self.stores[prefix]), \
                contextlib.redirect_stdout(out):
            run_offline.main(argv_q2)
        with open(out.getvalue().strip().split('\n')[-1].split(' ', 1)[1]) as f:
            c = json.load(f)
        lines, errors = compare_runs.compare(a, c, qf=qf)
        self.assertIn('check query_vectors: MISMATCH', lines)
        self.assertTrue(errors)

    def test_compare_accepts_outputs(self):
        _, a, pa = self.run_cli('--method', 'page', '--page-store', 'P')
        _, b, pb = self.run_cli('--method', 'passage', '--passage-store', 'G')
        self.assertIsInstance(run_offline.ev.compare_results(a, b), list)
        self.assertIn('overall B', run_offline.ev.format_compare(a, b))


class Rrf(unittest.TestCase):
    def test_values(self):
        got = rank.rrf([['a', 'b', 'c'], ['b', 'c']])
        self.assertAlmostEqual(got['a'], 1 / 61)
        self.assertAlmostEqual(got['b'], 1 / 62 + 1 / 61)
        self.assertAlmostEqual(got['c'], 1 / 63 + 1 / 62)

    def test_weights(self):
        got = rank.rrf([['a', 'b', 'c'], ['b', 'c']], weights=[2, 0.5])
        self.assertAlmostEqual(got['a'], 2 / 61)
        self.assertAlmostEqual(got['b'], 2 / 62 + 0.5 / 61)
        self.assertAlmostEqual(got['c'], 2 / 63 + 0.5 / 62)

    def test_k(self):
        got = rank.rrf([['a', 'b'], ['b']], k=0)
        self.assertEqual(got, {'a': 1.0, 'b': 1.5})
        self.assertAlmostEqual(rank.rrf([['a']], k=10)['a'], 1 / 11)

    def test_missing_pages_contribute_nothing(self):
        got = rank.rrf([['a'], ['z', 'a']])
        self.assertEqual(set(got), {'a', 'z'})
        self.assertAlmostEqual(got['z'], 1 / 61)

    def test_extreme_weights_and_k_rejected(self):
        for bad in (1e-7, 1e6 * 1.01):
            with self.assertRaises(ValueError):
                rank.rrf([['a'], ['b']], weights=[1, bad])
        with self.assertRaises(ValueError):
            rank.rrf([['a']], k=1e6 + 1)
        got = rank.rrf([['a'], ['b']], k=1e6, weights=[1e-6, 1e6])
        self.assertAlmostEqual(got['b'], 1e6 / (1e6 + 1))

    def test_zero_or_non_finite_weights_and_k_rejected(self):
        for bad in (0, -1, float('inf'), float('nan')):
            with self.assertRaises(ValueError):
                rank.rrf([['a'], ['b']], weights=[1, bad])
        for bad in (-1, float('inf'), float('nan')):
            with self.assertRaises(ValueError):
                rank.rrf([['a']], k=bad)

    def test_blend_alpha_range(self):
        for bad in (-0.1, 1.1, float('nan'), float('inf')):
            with self.assertRaises(ValueError):
                rank.blend({'a': 1.0}, {'a': 1.0}, bad)
        self.assertEqual(rank.blend({'a': 1.0}, {'a': 0.0}, 1), {'a': 1.0})

    def test_empty_and_bad_weights(self):
        self.assertEqual(rank.rrf([]), {})
        self.assertEqual(rank.rrf([[], []]), {})
        with self.assertRaises(ValueError):
            rank.rrf([['a'], ['b']], weights=[1])


PAGES = [('p-a', 'zebra stripes run across the plain'), ('p-b', 'zebra zebra crystal'),
         ('p-c', 'nothing relevant here')]
PASSAGES = [('p-a', 0, 'zebra stripes'), ('p-a', 1, 'quartz'), ('p-b', 0, 'plain words'),
            ('p-b', 1, 'zebra zebra crystal'), ('p-c', 0, 'nothing relevant')]
WORD = 'zebra'


class LexicalCli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = self.tmp.name
        self.stores = {'Q': query_store(), 'P': page_store(), 'G': passage_store()}
        self.pages = self.write_jsonl('pages.jsonl', [
            {'id': i, 'date': 'd', 'visibility': 'v', 'text': t, 'clean': t} for i, t in PAGES])
        self.passages = self.write_jsonl('passages.jsonl', [
            {'page_id': p, 'i': i, 'text': t} for p, i, t in PASSAGES])

    def write_jsonl(self, name, rows):
        path = os.path.join(self.dir, name)
        with open(path, 'w') as f:
            f.write(''.join(json.dumps(r) + '\n' for r in rows))
        return path

    def write_queries(self):
        items = [
            {'id': 'r1', 'query': WORD, 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-b']},
            {'id': 'r2', 'query': 'quartz', 'mode': 'related', 'category': 'cat-x', 'relevant': ['p-a']},
            {'id': 'r3', 'query': 'unknownterm', 'mode': 'related', 'category': 'no-answer'},
            {'id': 'e1', 'query': WORD, 'mode': 'exact', 'category': 'cat-x', 'relevant': ['p-a']},
        ]
        path = os.path.join(self.dir, 'queries.json')
        with open(path, 'w') as f:
            json.dump({'queries': items}, f)
        self.sha = seal_queries(self.stores, path)
        return path

    def run_cli(self, *extra, vectors_arg=True):
        argv = ['--queries', self.write_queries(), '--out-dir', os.path.join(self.dir, 'out'),
                '--label', 'lab'] + (['--query-vectors', 'Q'] if vectors_arg else []) + list(extra)
        out = io.StringIO()
        with mock.patch.object(run_offline.vectors, 'load_store', lambda prefix: self.stores[prefix]), \
                contextlib.redirect_stdout(out):
            run_offline.main(argv)
        path = out.getvalue().strip().split('\n')[-1].split(' ', 1)[1]
        with open(path) as f:
            return out.getvalue(), json.load(f), path

    def fails(self, *extra, **kw):
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(SystemExit):
            self.run_cli(*extra, **kw)
        return err.getvalue()

    def test_lexical_page_needs_no_query_vectors(self):
        text, res, path = self.run_cli('--method', 'lexical', '--pages', self.pages, vectors_arg=False)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        self.assertEqual(res['server'], {'image_tag': 'offline:lexical:page', 'version': None,
                                         'embedding_model': None})
        off = res['offline']
        self.assertEqual((off['method'], off['lexical_unit'], off['parts'], off['rrf_k']),
                         ('lexical', 'page', None, None))
        self.assertEqual(off['stores'], {})
        r1, r2, r3 = res['queries']
        self.assertEqual(r1['returned'], ['p-b', 'p-a'])
        self.assertGreater(r1['scores'][0], r1['scores'][1])
        self.assertEqual(r1['relevant_ranks'], {'p-b': 1})
        self.assertEqual(r2['returned'], [])
        self.assertEqual(r2['relevant_ranks'], {'p-a': None})
        self.assertEqual(r3['returned'], [])
        self.assertNotIn('best_passages', r1)

    def test_lexical_page_scores_are_bm25_rounded(self):
        _, res, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, vectors_arg=False)
        idx = lexical.Bm25(lexical.load_page_docs(self.pages))
        want = idx.scores(WORD)
        r1 = res['queries'][0]
        self.assertEqual(r1['scores'], [round(want[p], 4) for p in r1['returned']])

    def test_lexical_passage_unit(self):
        _, res, _ = self.run_cli('--method', 'lexical', '--lexical-unit', 'passage',
                                 '--passages', self.passages, vectors_arg=False)
        self.assertEqual(res['server']['image_tag'], 'offline:lexical:passage')
        r1, r2, r3 = res['queries']
        self.assertEqual(r1['returned'], ['p-b', 'p-a'])
        self.assertEqual(r1['best_passages'], [1, 0])
        self.assertEqual((r2['returned'], r2['best_passages']), (['p-a'], [1]))
        self.assertEqual((r3['returned'], r3['best_passages']), ([], []))

    def test_lexical_with_pool_and_cap(self):
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-a"}\n')
        _, res, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, '--pool', pool,
                                 vectors_arg=False)
        self.assertEqual(res['queries'][0]['returned'], ['p-a'])
        _, res, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, '--cap', '1',
                                 vectors_arg=False)
        self.assertEqual(res['queries'][0]['returned'], ['p-b'])
        self.assertTrue(res['queries'][0]['capped'])

    def test_bm25_index_holds_candidate_documents_only(self):
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-a"}\n{"id": "p-b"}\n')
        _, res, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, '--pool', pool, vectors_arg=False)
        self.assertEqual(res['offline']['lexical_docs'], 2)
        r1 = res['queries'][0]
        inside = lexical.Bm25([d for d in lexical.load_page_docs(self.pages) if d[0] in ('p-a', 'p-b')])
        everything = lexical.Bm25(lexical.load_page_docs(self.pages))
        self.assertEqual(r1['scores'], [round(inside.scores(WORD)[p], 4) for p in r1['returned']])
        self.assertNotEqual(r1['scores'], [round(everything.scores(WORD)[p], 4) for p in r1['returned']])
        with open(pool, 'w') as f:
            f.write('{"id": "p-b"}\n')
        _, res, _ = self.run_cli('--method', 'lexical', '--lexical-unit', 'passage', '--passages', self.passages,
                                 '--pool', pool, vectors_arg=False)
        self.assertEqual(res['offline']['lexical_docs'], 2)  # p-b#0 and p-b#1
        inside = lexical.Bm25([d for d in lexical.load_passage_docs(self.passages) if d[0].startswith('p-b#')])
        self.assertEqual(res['queries'][0]['scores'], [round(inside.scores(WORD)['p-b#1'], 4)])
        only = self.write_jsonl('only.jsonl', [
            {'id': 'p-a', 'date': 'd', 'visibility': 'v', 'text': 't', 'clean': 't'}])
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--common-pool', '--also-pages', only)
        self.assertEqual(res['offline']['lexical_docs'], 1)
        _, res, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, vectors_arg=False)
        self.assertEqual(res['offline']['lexical_docs'], 3)
        _, res, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        self.assertIsNone(res['offline']['lexical_docs'])

    def test_rrf_two_parts(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages)
        self.assertEqual(res['server']['image_tag'], 'offline:rrf:page+lexical:k60')
        self.assertEqual(res['server']['embedding_model'], 'm1')
        off = res['offline']
        self.assertEqual((off['parts'], off['rrf_k'], off['weights'], off['depth'], off['lexical_unit']),
                         (['page', 'lexical'], 60, [1.0, 1.0], 200, 'page'))
        self.assertEqual(sorted(off['stores']), ['page', 'query'])
        r1, r2, r3 = res['queries']
        # r1: page ranking p-a, p-b, p-c; lexical ranking p-b, p-a: p-a and p-b tie, id order decides
        self.assertEqual(r1['returned'], ['p-a', 'p-b', 'p-c'])
        both = round(1 / 61 + 1 / 62, 4)
        self.assertEqual(r1['scores'], [both, both, round(1 / 63, 4)])
        self.assertNotIn('best_passages', r1)
        # r2: vectors rank p-c, p-b, p-a; the word ranking is empty
        self.assertEqual(r2['returned'], ['p-c', 'p-b', 'p-a'])
        self.assertEqual(r2['scores'], [round(1 / 61, 4), round(1 / 62, 4), round(1 / 63, 4)])

    def test_rrf_weights(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--weights', '1,2')
        self.assertEqual(res['offline']['weights'], [1.0, 2.0])
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-b', 'p-a', 'p-c'])
        self.assertEqual(r1['scores'][:2], [round(1 / 62 + 2 / 61, 4), round(1 / 61 + 2 / 62, 4)])

    def test_rrf_k(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--rrf-k', '10')
        self.assertEqual(res['server']['image_tag'], 'offline:rrf:page+lexical:k10')
        self.assertEqual(res['queries'][0]['scores'][2], round(1 / 13, 4))

    def test_rrf_depth(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--depth', '1')
        self.assertEqual(res['offline']['depth'], 1)
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-a', 'p-b'])
        self.assertEqual(r1['scores'], [round(1 / 61, 4)] * 2)

    def test_rrf_three_parts_with_best_passages(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,passage,lexical', '--page-store', 'P',
                                 '--passage-store', 'G', '--pages', self.pages, '--agg', 'top2')
        self.assertEqual(res['server']['image_tag'], 'offline:rrf:page+passage+lexical:k60')
        self.assertEqual(res['offline']['agg'], 'top2')
        self.assertEqual(sorted(res['offline']['stores']), ['page', 'passage', 'query'])
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'][:2], ['p-a', 'p-b'])
        # best passages come from the passage part (top2 of p-a: index 1 first; p-b: index 0)
        self.assertEqual(r1['best_passages'], [1, 0, 0])
        self.assertAlmostEqual(r1['scores'][0], 1 / 61 + 1 / 61 + 1 / 62, places=4)

    def test_rrf_best_passages_from_passage_unit_lexical(self):
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--lexical-unit', 'passage', '--passages', self.passages,
                                 '--depth', '1')
        self.assertEqual(res['server']['image_tag'], 'offline:rrf:page+lexical:k60')
        self.assertEqual(res['offline']['lexical_unit'], 'passage')
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-a', 'p-b'])
        self.assertEqual(r1['best_passages'], [None, 1])

    def test_rrf_pool_applies_before_fusion(self):
        pool = os.path.join(self.dir, 'pool.jsonl')
        with open(pool, 'w') as f:
            f.write('{"id": "p-b"}\n{"id": "p-c"}\n')
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--pool', pool)
        r1 = res['queries'][0]
        self.assertEqual(r1['returned'], ['p-b', 'p-c'])
        self.assertEqual(r1['scores'], [round(1 / 61 + 1 / 61, 4), round(1 / 62, 4)])

    def test_missing_options_give_clear_errors(self):
        self.assertIn('--pages', self.fails('--method', 'lexical', vectors_arg=False))
        self.assertIn('--passages', self.fails('--method', 'lexical', '--lexical-unit', 'passage',
                                               '--pages', self.pages, vectors_arg=False))
        self.assertIn('--query-vectors', self.fails('--method', 'page', '--page-store', 'P',
                                                    vectors_arg=False))
        self.assertIn('--passage-store', self.fails('--method', 'rrf', '--parts', 'page,passage',
                                                    '--page-store', 'P'))
        self.assertIn('--pages', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                            '--page-store', 'P'))
        self.assertIn('--query-vectors', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                                    '--page-store', 'P', '--pages', self.pages,
                                                    vectors_arg=False))

    def test_bad_parts_and_weights(self):
        self.assertIn('two or more', self.fails('--method', 'rrf', '--parts', 'page', '--page-store', 'P'))
        self.assertIn('two or more', self.fails('--method', 'rrf', '--page-store', 'P'))
        self.assertIn('--parts', self.fails('--method', 'rrf', '--parts', 'page,bogus', '--page-store', 'P'))
        self.assertIn('--parts', self.fails('--method', 'rrf', '--parts', 'page,page', '--page-store', 'P'))
        self.assertIn('--weights', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                              '--page-store', 'P', '--pages', self.pages, '--weights', '1'))
        self.assertIn('--weights', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                              '--page-store', 'P', '--pages', self.pages, '--weights', 'a,b'))
        for bad in ('0,1', '1,0', '-1,1', 'inf,1', 'nan,1'):
            self.assertIn('--weights', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                                  '--page-store', 'P', '--pages', self.pages, '--weights', bad))
        self.assertIn('--depth', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                            '--page-store', 'P', '--pages', self.pages, '--depth', '0'))

    def test_extreme_weights_and_rrf_k_rejected(self):
        for bad in ('1e-7,1', '1,1e7'):
            self.assertIn('--weights', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                                  '--page-store', 'P', '--pages', self.pages, '--weights', bad))
        for bad in ('-1', '1000001'):
            self.assertIn('--rrf-k', self.fails('--method', 'rrf', '--parts', 'page,lexical',
                                                '--page-store', 'P', '--pages', self.pages, '--rrf-k', bad))
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--weights', '1e-6,1e6', '--rrf-k', '1000000')
        self.assertEqual(res['offline']['weights'], [1e-6, 1e6])

    def test_lexical_sources_and_passage_counts(self):
        _, res, _ = self.run_cli('--method', 'lexical', '--lexical-unit', 'passage',
                                 '--passages', self.passages, vectors_arg=False)
        r1 = res['queries'][0]
        self.assertEqual((r1['returned'], r1['passage_counts']), (['p-b', 'p-a'], [2, 2]))
        self.assertEqual(res['offline']['candidate_count'], 3)
        self.assertIsNotNone(res['offline']['queries_sha256'])
        only = self.write_jsonl('only.jsonl', [
            {'id': 'p-a', 'date': 'd', 'visibility': 'v', 'text': 't', 'clean': 't'}])
        _, res, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                                 '--pages', self.pages, '--common-pool', '--also-pages', only)
        self.assertEqual(res['queries'][0]['returned'], ['p-a'])
        self.assertNotIn('passage_counts', res['queries'][0])

    def test_output_has_no_query_or_page_text(self):
        for extra in (('--method', 'lexical', '--pages', self.pages),
                      ('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P', '--pages', self.pages)):
            text, res, path = self.run_cli(*extra)
            with open(path) as f:
                body = f.read()
            for word in (WORD, 'quartz', 'unknownterm', 'stripes', 'crystal'):
                self.assertNotIn(word, text)
                self.assertNotIn(word, body)

    def test_compare_says_a_lexical_run_has_no_query_store(self):
        _, a, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        _, b, _ = self.run_cli('--method', 'lexical', '--pages', self.pages, vectors_arg=False)
        lines, _ = compare_runs.compare(a, b)
        self.assertIn('check query_vectors: unverified (B is lexical-only (no query store))', lines)

    def test_compare_accepts_outputs(self):
        _, a, _ = self.run_cli('--method', 'page', '--page-store', 'P')
        _, b, _ = self.run_cli('--method', 'lexical', '--pages', self.pages)
        _, c, _ = self.run_cli('--method', 'rrf', '--parts', 'page,lexical', '--page-store', 'P',
                               '--pages', self.pages)
        for x, y in ((a, b), (a, c), (b, c)):
            self.assertIsInstance(run_offline.ev.compare_results(x, y), list)
            self.assertIn('overall B', run_offline.ev.format_compare(x, y))


if __name__ == '__main__':
    unittest.main()
