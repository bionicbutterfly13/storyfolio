import json
import os
import subprocess
import tempfile
import unittest

import search_eval as se


def q(**kw):
    base = {'id': 'x', 'query': 'foo', 'mode': 'exact', 'options': {}, 'relevant': [], 'irrelevant': [],
            'category': 'c', 'note': ''}
    base.update(kw)
    return base


class Metrics(unittest.TestCase):
    def test_exact(self):
        m = se.compute_metrics(q(relevant=['a', 'b'], irrelevant=['z']), ['a', 'z', 'c'])
        self.assertEqual(m, {'total': 3, 'false_hits': 1, 'recall': 0.5})

    def test_exact_no_answer(self):
        m = se.compute_metrics(q(), ['a'])
        self.assertEqual(m, {'total': 1, 'false_hits': 0})

    def test_related_values(self):
        ids = ['n1', 'a', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'b']
        m = se.compute_metrics(q(mode='related', relevant=['a', 'b']), ids)
        self.assertEqual(m['recall_at_10'], 0.5)
        self.assertEqual(m['precision_at_5'], 0.2)
        self.assertEqual(m['mrr'], 0.5)

    def test_related_no_answer(self):
        m = se.compute_metrics(q(mode='related'), ['a'] * 30)
        self.assertEqual(m['top10_count'], 10)
        self.assertNotIn('mrr', m)

    def test_related_false_hits_at_10(self):
        ids = ['z1'] + ['n%d' % i for i in range(9)] + ['z2']
        m = se.compute_metrics(q(mode='related', relevant=['a'], irrelevant=['z1', 'z2']), ids)
        self.assertEqual(m['false_hits'], 2)
        self.assertEqual(m['false_hits_at_10'], 1)

    def test_percentile(self):
        self.assertEqual(se.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 50), 5)
        self.assertEqual(se.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95), 10)
        self.assertIsNone(se.percentile([], 50))

    def test_aggregate(self):
        recs = [{'category': 'a', 'mode': 'exact', 'recall': 1.0, 'false_hits': 0, 'total': 2},
                {'category': 'a', 'mode': 'exact', 'recall': 0.0, 'false_hits': 1, 'total': 3}]
        a = se.aggregate(recs)
        self.assertEqual(a['overall']['recall'], 0.5)
        self.assertEqual(a['by_category']['a']['false_hits'], 1)
        self.assertEqual(a['overall']['total'], 5)

    def test_aggregate_by_mode(self):
        recs = [{'category': 'a', 'mode': 'exact', 'recall': 1.0, 'false_hits': 0, 'total': 2},
                {'category': 'b', 'mode': 'related', 'recall_at_10': 0.5, 'false_hits_at_10': 2, 'total': 100}]
        a = se.aggregate(recs)
        self.assertEqual(set(a['by_mode']), {'exact', 'related'})
        self.assertEqual(a['by_mode']['exact']['recall'], 1.0)
        self.assertNotIn('recall_at_10', a['by_mode']['exact'])
        self.assertEqual(a['by_mode']['related']['false_hits_at_10'], 2)


class PerQueryCap(unittest.TestCase):
    def test_cap_is_loaded_and_limits_results(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'q.json')
            with open(p, 'w') as f:
                json.dump({'queries': [q(id='a', mode='related', cap=5), q(id='b')]}, f)
            qs = se.load_queries(p)
        self.assertEqual(qs[0]['cap'], 5)
        self.assertIsNone(qs[1]['cap'])
        page = {'assets': {'items': [{'id': str(i)} for i in range(100)], 'nextPage': '2'}}
        self.assertEqual(len(se.fetch_all(lambda path, body: page, qs[0], qs[0]['cap'])), 5)


class Requests(unittest.TestCase):
    def test_exact_body(self):
        path, body = se.build_request(q(options={'albumIds': ['u']}), 2, 250)
        self.assertEqual(path, '/api/search/all-text')
        self.assertEqual(body, {'query': 'foo', 'size': 250, 'page': 2, 'albumIds': ['u'], 'withExif': False})

    def test_page_text_only(self):
        _, body = se.build_request(q(mode='exact-page-text'), 1, 10)
        self.assertTrue(body['pageTextOnly'])

    def test_related_path(self):
        path, _ = se.build_request(q(mode='related'), 1, 10)
        self.assertEqual(path, '/api/search/description-semantic')

    def test_paging_and_cap(self):
        pages = {1: (['a', 'b'], '2'), 2: (['c', 'd'], '3'), 3: (['e'], None)}
        calls = []

        def post(path, body):
            calls.append(body['page'])
            items, nxt = pages[body['page']]
            return {'assets': {'items': [{'id': i} for i in items], 'nextPage': nxt}}
        self.assertEqual(se.fetch_all(post, q(), 100), ['a', 'b', 'c', 'd', 'e'])
        calls.clear()
        self.assertEqual(se.fetch_all(post, q(), 3), ['a', 'b', 'c'])
        self.assertEqual(calls, [1, 2])

    def test_run_query_timing(self):
        ticks = iter([0, 0.9, 1, 1.1, 2, 2.3])
        post = lambda p, b: {'assets': {'items': [{'id': 'a'}], 'nextPage': None}}
        r = se.run_query(post, q(relevant=['a']), 10, clock=lambda: next(ticks))
        self.assertEqual(r['cold_ms'], 900.0)
        self.assertEqual(r['warm_ms'], 200.0)  # median of 100, 300
        self.assertEqual(r['recall'], 1.0)

    def test_client_refuses_other_endpoints(self):
        c = se.Client('http://localhost:1', 'k')
        with self.assertRaises(RuntimeError):
            c.post('/api/assets', {})
        with self.assertRaises(RuntimeError):
            c.get('/api/albums')


class Guard(unittest.TestCase):
    def test_refuses_inside_repo(self):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(['git', 'init', '-q', d], check=True)
            os.makedirs(os.path.join(d, 'sub'))
            with self.assertRaises(SystemExit):
                se.write_template(os.path.join(d, 'sub', 'queries.json'))
            self.assertFalse(os.path.exists(os.path.join(d, 'sub', 'queries.json')))

    def test_writes_outside_repo(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'new', 'queries.json')
            se.write_template(p)
            self.assertEqual(len(se.load_queries(p)), 9)
            with self.assertRaises(SystemExit):
                se.write_template(p)  # exists, no force


class Compare(unittest.TestCase):
    def mk(self, recs):
        return {'timestamp': 't', 'server': {}, 'queries': recs, 'latency': {},
                'aggregate': {'overall': {}, 'by_category': {}}}

    def test_regressions_first(self):
        a = self.mk([{'id': 'p', 'recall': 0.5, 'total': 5}, {'id': 'r', 'false_hits': 2},
                     {'id': 'm', 'mode': 'related', 'mrr': 1.0, 'relevant_ranks': {'abcdefghij': 2}}])
        b = self.mk([{'id': 'p', 'recall': 1.0, 'total': 6}, {'id': 'r', 'false_hits': 3},
                     {'id': 'm', 'mode': 'related', 'mrr': 0.5, 'relevant_ranks': {'abcdefghij': 4}}])
        rows = se.compare_results(a, b)
        sevs = [r[0] for r in rows]
        self.assertTrue(all(s < 0 for s in sevs[:3]))
        self.assertEqual({r[1] for r in rows[:3]}, {'r', 'm'})
        self.assertIn((1.0 - 0.5, 'p', 'recall', 0.5, 1.0), rows)
        self.assertIn('REGRESSION', se.format_compare(a, b))

    def test_identical(self):
        a = self.mk([{'id': 'p', 'recall': 1.0}])
        self.assertEqual(se.compare_results(a, a), [])


if __name__ == '__main__':
    unittest.main()
