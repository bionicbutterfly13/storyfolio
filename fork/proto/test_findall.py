import hashlib
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import findall as fa


class Metrics(unittest.TestCase):
    def test_recall_precision_and_depths(self):
        returned = ['a', 'x', 'b', 'y', 'z', 'c']
        m = fa.metrics(returned, {'a', 'b', 'c', 'd'}, partial={'x'}, depths=(2, 4, 10), complete=False)
        self.assertEqual(m['relevant'], 4)
        self.assertEqual(m['recall_at_r'], 0.5)                        # a, b in the top 4
        self.assertEqual(m['recall_at'], {2: 0.25, 4: 0.5, 10: None})  # 10 is past the returned list
        self.assertAlmostEqual(m['average_precision'], (1 / 1 + 2 / 3 + 3 / 6 + 0) / 4)
        self.assertEqual(m['depth_for'], {0.5: 3, 0.8: None, 0.9: None, 1.0: None})
        self.assertEqual(m['partial_in_top_r'], 1)

    def test_a_complete_ranking_knows_recall_past_its_end(self):
        m = fa.metrics(['a', 'b'], {'a', 'b', 'c'}, depths=(5,), complete=True)
        self.assertEqual(m['recall_at'], {5: 2 / 3})
        self.assertEqual(m['depth_for'][1.0], None)

    def test_depth_for_every_fraction(self):
        returned = ['a', 'z', 'b', 'c', 'y', 'd', 'e', 'x', 'f', 'g', 'h', 'i', 'j']
        rel = set('abcdefghij')
        m = fa.metrics(returned, rel, depths=(1,), complete=True)
        self.assertEqual(m['depth_for'], {0.5: 7, 0.8: 11, 0.9: 12, 1.0: 13})

    def test_all_found(self):
        m = fa.metrics(['b', 'a', 'z'], {'a', 'b'}, depths=(1,), complete=True)
        self.assertEqual((m['recall_at_r'], m['average_precision'], m['depth_for'][1.0]), (1.0, 1.0, 2))

    def test_no_relevant_pages_gives_none(self):
        self.assertIsNone(fa.metrics(['a'], set(), depths=(1,), complete=True))

    def test_refusals(self):
        with self.assertRaises(ValueError):
            fa.metrics(['a', 'a'], {'a'}, depths=(1,), complete=True)
        for returned in ('ab', ['a', 1], None):
            with self.assertRaises(ValueError):
                fa.metrics(returned, {'a'}, depths=(1,), complete=True)
        with self.assertRaises(ValueError):
            fa.metrics(['a'], {'a'}, depths=(1,), complete='false')
        for bad in ((), (0,), (5, 5)):
            with self.assertRaises(ValueError):
                fa.metrics(['a'], {'a'}, depths=bad, complete=True)

    def test_mean(self):
        rows = [fa.metrics(['a', 'b'], {'a'}, depths=(1,), complete=True),
                fa.metrics(['b', 'a'], {'a'}, depths=(1,), complete=True)]
        mean = fa.mean_row(rows, depths=(1,))
        self.assertEqual(mean['recall_at_r'], 0.5)
        self.assertEqual(mean['recall_at'], {1: 0.5})
        self.assertEqual(mean['average_precision'], 0.75)
        mean = fa.mean_row([fa.metrics(['a', 'b'], {'a'}, depths=(1, 2), complete=True),
                            fa.metrics(['a'], {'a', 'b'}, depths=(1, 2), complete=False)], depths=(1, 2))
        self.assertEqual(mean['recall_at'][1], 0.75)
        self.assertEqual(mean['recall_at'][2], None)                    # unknown for one query: no mean


def key_file(d):
    key = {'queries': [
        {'id': 'tA', 'query': 'q a', 'mode': 'related', 'category': 'find-all', 'cap': 4,
         'relevant': ['a', 'b'], 'irrelevant': [], 'judged_partial': ['x'], 'judged_not': ['y']},
        {'id': 'tB', 'query': 'q b', 'mode': 'related', 'category': 'find-all-person', 'cap': 4,
         'relevant': ['y'], 'irrelevant': [], 'judged_partial': [], 'judged_not': ['a', 'b', 'x']},
        {'id': 'e1', 'query': 'q e', 'mode': 'related', 'category': 'single-event',
         'relevant': ['a'], 'irrelevant': []}]}
    path = os.path.join(d, 'key.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(key, f)
    with open(path, 'rb') as f:
        return path, hashlib.sha256(f.read()).hexdigest()


def run_file(d, name, sha, order_a, order_b, complete=True):
    run = {'queries': [
        {'id': 'tA', 'mode': 'related', 'category': 'find-all', 'returned': order_a, 'complete': complete},
        {'id': 'tB', 'mode': 'related', 'category': 'find-all-person', 'returned': order_b, 'complete': complete},
        {'id': 'e1', 'mode': 'related', 'category': 'single-event', 'returned': ['a'], 'complete': complete}],
        'offline': {'queries_sha256': sha, 'candidate_count': len(order_a)}}
    path = os.path.join(d, name)
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(run, f)
    return path


class CommandLine(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.key, self.sha = key_file(self.dir.name)

    def run_main(self, *argv):
        buf = io.StringIO()
        with redirect_stdout(buf):
            fa.main(list(argv))
        return buf.getvalue()

    def test_table_per_run_with_find_all_queries_only(self):
        a = run_file(self.dir.name, 'run-1-page.json', self.sha, ['a', 'x', 'b', 'y'], ['y', 'a', 'b', 'x'])
        b = run_file(self.dir.name, 'run-2-rrf.json', self.sha, ['x', 'y', 'a', 'b'], ['a', 'b', 'x', 'y'])
        out = self.run_main(a, b, '--queries', self.key, '--depths', '2,4')
        self.assertIn('run-1-page', out)
        self.assertIn('run-2-rrf', out)
        self.assertIn('tA', out)
        self.assertIn('tB', out)
        self.assertNotIn('e1', out)
        self.assertNotIn('q a', out)
        self.assertIn('mean', out)

    def test_a_run_from_another_key_is_refused_unless_allowed(self):
        a = run_file(self.dir.name, 'run-x.json', 'f' * 64, ['a', 'b', 'x', 'y'], ['y', 'a', 'b', 'x'])
        with self.assertRaises(SystemExit):
            self.run_main(a, '--queries', self.key)
        self.run_main(a, '--queries', self.key, '--allow-mismatch')

    def test_a_run_missing_a_query_is_refused(self):
        a = run_file(self.dir.name, 'run-y.json', self.sha, ['a'], ['y'])
        with open(a, encoding='utf-8') as f:
            run = json.load(f)
        run['queries'] = run['queries'][1:]
        with open(a, 'w', encoding='utf-8') as f:
            json.dump(run, f)
        with self.assertRaises(SystemExit):
            self.run_main(a, '--queries', self.key)

    def rewrite(self, path, change):
        with open(path, encoding='utf-8') as f:
            run = json.load(f)
        change(run)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(run, f)

    def test_the_key_decides_the_category_not_the_run(self):
        a = run_file(self.dir.name, 'run-c.json', self.sha, ['a', 'b'], ['y'])
        self.rewrite(a, lambda r: r['queries'][0].update(category='single-event'))
        self.assertIn('tA', self.run_main(a, '--queries', self.key))

    def test_a_ranking_cut_short_is_not_complete(self):
        a = run_file(self.dir.name, 'run-d.json', self.sha, ['x'], ['y'])
        self.rewrite(a, lambda r: r['offline'].update(candidate_count=4))
        out = self.run_main(a, '--queries', self.key, '--depths', '2')
        row = next(line for line in out.splitlines() if line.startswith('tA '))
        self.assertEqual(row.split()[3], '-')                      # recall at 2 unknown, not 0.000
        self.rewrite(a, lambda r: r['offline'].pop('candidate_count'))
        with self.assertRaises(SystemExit):                        # cannot tell without the count
            self.run_main(a, '--queries', self.key, '--depths', '2')

    def test_bad_records_are_refused(self):
        changes = [lambda r: r['queries'].append(dict(r['queries'][0])),          # a query twice
                   lambda r: r['queries'][0].update(returned='ab'),
                   lambda r: r['queries'][0].update(complete='false')]
        for n, change in enumerate(changes):
            a = run_file(self.dir.name, 'run-e%d.json' % n, self.sha, ['a', 'b'], ['y'])
            self.rewrite(a, change)
            with self.assertRaises(SystemExit, msg=n):
                self.run_main(a, '--queries', self.key)

    def test_a_missing_query_without_sure_pages_is_refused_too(self):
        with open(self.key, encoding='utf-8') as f:
            key = json.load(f)
        key['queries'].append({'id': 'tC', 'query': 'q c', 'mode': 'related', 'category': 'find-all',
                               'relevant': [], 'irrelevant': [], 'judged_partial': ['a']})
        with open(self.key, 'w', encoding='utf-8') as f:
            json.dump(key, f)
        with open(self.key, 'rb') as f:
            sha = hashlib.sha256(f.read()).hexdigest()
        a = run_file(self.dir.name, 'run-f.json', sha, ['a', 'b'], ['y'])
        with self.assertRaises(SystemExit):
            self.run_main(a, '--queries', self.key)

    def test_bad_depths_are_refused(self):
        a = run_file(self.dir.name, 'run-z.json', self.sha, ['a'], ['y'])
        for bad in ('0', 'x', '5,5', ''):
            with self.assertRaises(SystemExit):
                self.run_main(a, '--queries', self.key, '--depths', bad)


if __name__ == '__main__':
    unittest.main()
