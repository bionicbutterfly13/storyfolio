import contextlib
import io
import json
import os
import tempfile
import unittest

import measure
import summarize_runs as sr

SECRET = 'SECRET-WORDS'
# Query ids that must never reach the summary.
QIDS = ('QID-known', 'QID-theme', 'QID-late', 'QID-none')


def rec(qid, returned, rel, category, cap=100):
    return {'id': qid, 'mode': 'related', 'category': category, 'returned': list(returned), 'cap': cap,
            'capped': len(returned) >= cap, 'cold_ms': 1.0, 'warm_ms': 1.0, 'note': SECRET,
            'relevant_ranks': {x: (returned.index(x) + 1 if x in returned else None) for x in rel}}


RECORDS = [rec('QID-known', ['x1', 'r1', 'x2'], ['r1'], 'known-item'),
           rec('QID-theme', ['r2', 'x3'], ['r2', 'r3'], 'theme-a'),
           rec('QID-late', ['x4', 'x5'], ['r4'], 'late-page'),
           rec('QID-none', ['x6'], [], 'no-answer')]


class Summary(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.queries = self.write_queries()

    def write_queries(self, irrelevant=('x1',)):
        rel = {'QID-known': ['r1'], 'QID-theme': ['r2', 'r3'], 'QID-late': ['r4'], 'QID-none': []}
        items = [{'id': q, 'query': SECRET, 'mode': 'related', 'relevant': rel[q], 'irrelevant': []} for q in QIDS]
        items[0].update(irrelevant=list(irrelevant), judged_partial=['x2'])
        path = os.path.join(self.tmp.name, 'queries.json')
        with open(path, 'w') as f:
            json.dump({'queries': items}, f)
        items, sha, _ = measure.read_queries(path)
        self.hashes = {'queries_sha256': sha, 'judgments_sha256': measure.judgments_sha256(items),
                       'candidates_sha256': 'c1'}
        return path

    def write_run(self, label, records=RECORDS, **offline):
        path = os.path.join(self.tmp.name, 'run-20261129-120000-%s.json' % label)
        result = {'timestamp': SECRET, 'server': {'image_tag': 'offline:page'}, 'cap': 100,
                  'queries': records, 'offline': dict(self.hashes, **offline)}
        with open(path, 'w') as f:
            json.dump(result, f)
        return path

    def go(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        code = 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                sr.main(list(argv) + ['--queries', self.queries])
            except SystemExit as e:
                code = e.code
        for secret in (SECRET,) + QIDS:
            self.assertNotIn(secret, out.getvalue() + err.getvalue())
        self.err = err.getvalue()
        return code, out.getvalue()

    def test_one_row_per_run_hand_computed(self):
        code, out = self.go(self.write_run('alpha'), self.write_run('beta'))
        self.assertEqual(code, 0)
        lines = out.rstrip('\n').split('\n')
        self.assertEqual(lines[0], 'specific: categories containing known-item, late-page, multi-entry; '
                                   'theme: other queries with relevant ids')
        self.assertEqual(lines[1].split(), list(sr.COLUMNS))
        # specific: known (first relevant at 2) and late (none); theme: the theme query (first at 1).
        # judged top-10 slots: specific x1 not, r1 relevant, x2 partial, x4 x5 unjudged -> 3 of 5;
        # theme r2 relevant, x3 unjudged -> 1 of 2
        want = ['alpha', 'offline:page', '4', '2', '1', '1', '1', '0.2500', '1', '0.2000', '0.5000', '1.0000',
                '0.5000', '1', '60.0%', '50.0%']
        self.assertEqual(lines[2].split(), want)
        self.assertEqual(lines[3].split(), ['beta'] + want[1:])
        self.assertTrue(lines[4].startswith('note: judged10'))
        self.assertEqual(len(lines), 5)

    def test_specific_categories_option(self):
        code, out = self.go(self.write_run('alpha'), '--specific-categories', 'theme')
        self.assertEqual(code, 0)
        row = out.split('\n')[2].split()
        self.assertEqual(row[3:8], ['1', '1', '1', '0', '1.0000'])  # the theme query is now the specific group
        self.assertEqual(row[8:14], ['2', '0.1000', '0.5000', '0.2500', '0.5000', '2'])  # known and late

    def test_refuses_runs_that_do_not_share_hashes(self):
        a = self.write_run('alpha')
        for key, why in (('candidates_sha256', 'differs from run 1'), ('judgments_sha256', 'differs from the --queries'),
                         ('queries_sha256', 'differs from the --queries')):
            code, out = self.go(a, self.write_run('beta', **{key: 'other'}))
            self.assertEqual(code, 1)
            self.assertEqual(out, '')
            self.assertIn('run 2 (beta): %s %s' % (key, why), self.err)
            self.assertIn('--allow-mismatch', self.err)
            code, out = self.go(a, self.write_run('beta', **{key: 'other'}), '--allow-mismatch')
            self.assertEqual(code, 0)
            self.assertIn('mismatch (allowed): run 2 (beta): %s' % key, out)
            self.assertEqual(len([ln for ln in out.split('\n') if ln.startswith(('alpha', 'beta'))]), 2)

    def test_irrelevant_sets_are_part_of_the_judgments_check(self):
        a = self.write_run('alpha')
        self.write_queries(irrelevant=('x1', 'x9'))  # the runs were made before this judgment
        code, _ = self.go(a)
        self.assertEqual(code, 1)
        self.assertIn('run 1 (alpha): judgments_sha256 differs', self.err)

    def test_a_run_without_hashes_is_refused(self):
        path = os.path.join(self.tmp.name, 'run-20261129-120000.json')  # harness file, no label, no offline block
        with open(path, 'w') as f:
            json.dump({'server': {'image_tag': 'img'}, 'cap': 500, 'queries': RECORDS}, f)
        code, _ = self.go(path)
        self.assertEqual(code, 1)
        self.assertIn('run 1 (run-20261129-120000) has no judgments_sha256', self.err)

    def test_recall_at_100_known_uses_the_shared_depth_rule(self):
        small = [rec('QID-theme', ['r2', 'x3'], ['r2', 'r3'], 'theme-a', cap=2)]  # capped at 2
        code, out = self.go(self.write_run('cut', small))
        self.assertEqual(out.split('\n')[2].split()[12:14], ['-', '0'])
        whole = [dict(small[0], complete=True)]  # every candidate returned
        code, out = self.go(self.write_run('whole', whole))
        self.assertEqual(out.split('\n')[2].split()[12:14], ['0.5000', '1'])

    def test_by_category_hand_computed(self):
        code, out = self.go(self.write_run('alpha'), '--by-category')
        self.assertEqual(code, 0)
        lines = out.rstrip('\n').split('\n')
        self.assertEqual(lines[0].split(), list(sr.CATEGORY_COLUMNS))
        # known-item: first relevant at 2; top 10 x1 not, r1 relevant, x2 partial. late-page: none found.
        # no-answer: no relevant page, so every top-10 slot counts against it. theme-a: first at 1.
        self.assertEqual([ln.split() for ln in lines[1:5]], [
            ['alpha', 'known-item', '1', '1', '1', '1', '0.5000', '1', '1', '1', '0'],
            ['alpha', 'late-page', '1', '1', '0', '0', '0.0000', '0', '0', '0', '2'],
            ['alpha', 'no-answer', '1', '0', '0', '0', '-', '0', '0', '0', '1'],
            ['alpha', 'theme-a', '1', '1', '1', '1', '1.0000', '1', '0', '0', '1']])
        self.assertTrue(lines[5].startswith('note: '))

    def test_run_label(self):
        self.assertEqual(sr.run_label('/x/run-20261129-120000-rrf-all.json'), 'rrf-all')
        self.assertEqual(sr.run_label('other.json'), 'other')

    def test_needs_queries(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as cm:
            sr.main([self.write_run('alpha')])
        self.assertEqual(cm.exception.code, 2)


if __name__ == '__main__':
    unittest.main()
