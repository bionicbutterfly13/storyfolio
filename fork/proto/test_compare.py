import contextlib
import hashlib
import io
import json
import math
import os
import re
import stat
import tempfile
import unittest

import compare_runs as cr
import measure

SECRET = 'SECRET-WORDS'


def rec(qid, returned, rel, category='cat-x', cap=None, mode='related', offline=True):
    """A query record as run_offline.py (offline=True) or the harness writes it."""
    r = {'id': qid, 'mode': mode, 'category': category, 'returned': list(returned),
         'cold_ms': 1.0, 'warm_ms': 1.0, 'note': SECRET}
    if offline:
        r['cap'] = cap or 100
    r['capped'] = len(returned) >= (cap or 100)
    if mode == 'related':
        r['relevant_ranks'] = {x: (returned.index(x) + 1 if x in returned else None) for x in rel}
        r['recall_at_10'] = 0.123  # stored aggregates are not trusted
    return r


def run(records, cap=100, offline=None):
    out = {'timestamp': SECRET, 'base_url': SECRET, 'server': {'image_tag': SECRET},
           'cap': cap, 'queries': records, 'aggregate': {'overall': {'mrr': 0.999}}}
    if offline is not None:
        out['offline'] = dict(offline, method=SECRET)
    return out


def fill(n, tag):
    return ['%s%d' % (tag, i) for i in range(n)]


# A and B: q1 (cat-x) relevant r1; q2 (cat-x) relevant r2, r3; q3 (late-page) relevant r4; q4 no answer.
A_RECORDS = [rec('q1', ['x1', 'r1', 'x2'], ['r1']),
             rec('q2', ['r2', 'x3'], ['r2', 'r3']),
             rec('q3', ['x4', 'x5'], ['r4'], 'late-page'),
             rec('q4', ['x6'], [], 'no-answer')]
B_RECORDS = [rec('q1', ['r1', 'x3'], ['r1']),
             rec('q2', ['r2', 'r3'], ['r2', 'r3']),
             rec('q3', fill(11, 'y') + ['r4'], ['r4'], 'late-page'),
             rec('q4', ['x6'], [], 'no-answer')]


class Metrics(unittest.TestCase):
    def rows(self, a=None, b=None):
        ra, rb = cr.related(run(a or A_RECORDS)), cr.related(run(b or B_RECORDS))
        ids = sorted(ra)
        caps = {q: 100 for q in ids}
        return cr.pair_rows(ra, rb, caps, caps, ids)

    def test_query_metrics_hand_computed(self):
        m = cr.query_metrics(A_RECORDS[1], True)
        self.assertEqual(m, {'recall_at_10': 0.5, 'precision_at_5': 0.2, 'mrr': 1.0,
                             'first_relevant_rank': 1, 'recall_at_100': 0.5})
        m = cr.query_metrics(B_RECORDS[2], False)
        self.assertEqual(m, {'recall_at_10': 0.0, 'precision_at_5': 0.0, 'mrr': 1 / 12,
                             'first_relevant_rank': 12})
        self.assertIsNone(cr.query_metrics(A_RECORDS[3], True))  # no-answer is skipped

    def test_means_differences_and_counts(self):
        rows = self.rows()
        self.assertEqual([r[0] for r in rows], ['q1', 'q2', 'q3'])
        s = cr.summary(rows, 'recall_at_10')
        self.assertEqual((s['n'], s['better'], s['same'], s['worse']), (3, 1, 2, 0))
        self.assertAlmostEqual(s['mean_a'], 0.5)
        self.assertAlmostEqual(s['mean_b'], 2 / 3)
        self.assertAlmostEqual(s['diff'], 1 / 6)
        s = cr.summary(rows, 'mrr')
        self.assertAlmostEqual(s['diff'], (0.5 + 1 / 12) / 3)
        self.assertEqual((s['better'], s['same'], s['worse']), (2, 1, 0))
        s = cr.summary(rows, 'precision_at_5')
        self.assertAlmostEqual(s['diff'], 0.2 / 3)
        s = cr.summary(rows, 'recall_at_100')
        self.assertEqual(s['n'], 3)
        self.assertAlmostEqual(s['diff'], 0.5)
        s = cr.summary(rows, 'first_relevant_rank')
        self.assertEqual((s['n'], s['mean_a'], s['mean_b'], s['diff']), (2, 1.5, 1.0, -0.5))
        self.assertEqual((s['better'], s['same'], s['worse']), (1, 1, 0))
        self.assertEqual((s['found_only_a'], s['found_only_b'], s['found_neither']), (0, 1, 0))

    def test_worse_is_counted(self):
        s = cr.summary(self.rows(B_RECORDS, A_RECORDS), 'mrr')
        self.assertEqual((s['better'], s['same'], s['worse']), (0, 1, 2))

    def test_sign_test_against_hand_computed_binomial(self):
        self.assertAlmostEqual(cr.sign_test(1, 4), 2 * (1 + 5) / 32)
        self.assertAlmostEqual(cr.sign_test(4, 1), 0.375)
        self.assertAlmostEqual(cr.sign_test(10, 0), 2 / 1024)
        self.assertEqual(cr.sign_test(3, 3), 1.0)
        self.assertEqual(cr.sign_test(0, 0), 1.0)
        self.assertAlmostEqual(cr.sign_test(2, 7), 2 * (1 + 9 + 36) / 512)

    def test_bootstrap_is_deterministic_and_covers_the_mean(self):
        diffs = [0.1, 0.2, 0.3, 0.4, -0.1, 0.5]
        ci = cr.bootstrap_ci(diffs)
        self.assertEqual(ci, cr.bootstrap_ci(list(diffs)))
        mean = sum(diffs) / len(diffs)
        self.assertLess(ci[0], mean)
        self.assertGreater(ci[1], mean)
        self.assertGreaterEqual(ci[0], min(diffs))
        self.assertLessEqual(ci[1], max(diffs))
        self.assertEqual(cr.bootstrap_ci([0.25] * 4), (0.25, 0.25))
        self.assertIsNone(cr.bootstrap_ci([]))
        self.assertEqual((cr.RESAMPLES, cr.SEED), (10000, 12345))

    def test_recall_at_100_omitted_when_a_cap_is_below_100(self):
        a = [rec('q1', fill(50, 'x'), ['r1'], cap=50)]  # cut at 50
        b = [rec('q1', ['r1'], ['r1'])]
        ra, rb = cr.related(run(a)), cr.related(run(b))
        rows = cr.pair_rows(ra, rb, {'q1': 50}, {'q1': 100}, ['q1'])
        self.assertNotIn('recall_at_100', rows[0][2])
        self.assertEqual(cr.summary(rows, 'recall_at_100')['n'], 0)
        self.assertEqual(cr.summary(rows, 'mrr')['n'], 1)
        a = [rec('q1', ['x1', 'r1'], ['r1'], cap=50)]  # cap 50 but the list was not cut
        rows = cr.pair_rows(cr.related(run(a)), rb, {'q1': 50}, {'q1': 100}, ['q1'])
        self.assertEqual(rows[0][2]['recall_at_100'], 1.0)

    def test_novel_at_10(self):
        ra, rb = cr.related(run(A_RECORDS)), cr.related(run(B_RECORDS))
        ids = sorted(ra)
        # A top 10 not in B: q1 x1, x2; q2 x3; q3 x4, x5; q4 none -> 5, none relevant
        self.assertEqual(cr.novel_at_10(ra, rb, ids), (5, 0, 5))
        # B top 10 not in A: q1 x3; q2 r3 (relevant); q3 y0..y9 -> 12, 11 not relevant
        self.assertEqual(cr.novel_at_10(rb, ra, ids), (12, 1, 11))

    def test_recall_at_100_follows_the_complete_flag_like_run_offline(self):
        a = [dict(rec('q1', ['x1', 'r1', 'x2'], ['r1'], cap=3), complete=True)]  # len == cap, nothing cut
        self.assertTrue(a[0]['capped'])
        ra = cr.related(run(a))
        rows = cr.pair_rows(ra, ra, {'q1': 3}, {'q1': 3}, ['q1'])
        self.assertEqual(rows[0][2]['recall_at_100'], 1.0)
        a[0]['complete'] = False
        rows = cr.pair_rows(cr.related(run(a)), cr.related(run(a)), {'q1': 3}, {'q1': 3}, ['q1'])
        self.assertNotIn('recall_at_100', rows[0][2])
        del a[0]['complete']  # a run file without the flag: capped decides, as before
        rows = cr.pair_rows(cr.related(run(a)), cr.related(run(a)), {'q1': 3}, {'q1': 3}, ['q1'])
        self.assertNotIn('recall_at_100', rows[0][2])
        self.assertTrue(measure.depth_ok(3, True, True))
        self.assertFalse(measure.depth_ok(3, True, False))
        self.assertTrue(measure.depth_ok(100, True, False))
        self.assertTrue(measure.depth_ok(3, False))


class CliBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name, result):
        path = os.path.join(self.tmp.name, name)
        with open(path, 'w') as f:
            json.dump(result, f)
        return path

    def go(self, a, b, *extra):
        out, err = io.StringIO(), io.StringIO()
        code = 0
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                cr.main([self.write('a.json', a), self.write('b.json', b)] + list(extra))
            except SystemExit as e:
                code = e.code
        self.assertNotIn(SECRET, out.getvalue() + err.getvalue())
        self.err = err.getvalue()
        return code, out.getvalue()


class Cli(CliBase):
    def test_full_report(self):
        same = {'judgments_sha256': 'j1', 'candidates_sha256': 'c1'}
        code, out = self.go(run(A_RECORDS, offline=same), run(B_RECORDS, offline=same))
        self.assertEqual(code, 0)
        lines = out.split('\n')
        for name in ('query_ids: ok n=4', 'cap: ok', 'relevant_ids: ok', 'judgments: ok', 'candidates: ok'):
            self.assertIn('check ' + name, lines)
        i = lines.index('metric recall_at_10')
        self.assertRegex(lines[i + 1], r'^  overall +n=3 mean_a=0\.5000 mean_b=0\.6667 diff=\+0\.1667 '
                                       r'better=1 same=2 worse=0 ci95=\[[-+]\d\.\d{4},[-+]\d\.\d{4}\] '
                                       r'sign_p=1\.0000$')
        self.assertRegex(lines[i + 2], r'^  cat-x +n=2 ')
        self.assertRegex(lines[i + 3], r'^  late-page +n=1 ')
        self.assertNotIn('ci95', lines[i + 2])
        self.assertIn('  q3                           late-page          a=- b=12', lines)
        self.assertNotIn('q1', [ln.split()[0] for ln in lines if ln.startswith('  q')])
        self.assertIn('novel_at_10 A: 5 known_relevant=0 not_known_relevant=5', lines)
        self.assertIn('novel_at_10 B: 12 known_relevant=1 not_known_relevant=11', lines)
        self.assertIn(cr.NEGATIVES_NOTE, lines)
        self.assertIn(cr.POOLING_NOTE, lines)
        self.assertIn('check query_vectors: unverified (A has no query store data_sha256; '
                      'B has no query store data_sha256)', lines)
        i = lines.index('metric recall_at_100_known')
        self.assertEqual(lines[i + 1], cr.RECALL_NOTE)
        self.assertNotIn('metric recall_at_100', lines)
        self.assertEqual(lines[-2], 'unverified checks: 2')  # queries_sha256 and the query store in neither run

    def test_query_id_mismatch_and_allow(self):
        code, out = self.go(run(A_RECORDS), run(B_RECORDS[:3]))
        self.assertNotEqual(code, 0)
        self.assertIn('check query_ids: MISMATCH only_a=q4 only_b=-', out)
        self.assertNotIn('metric', out)
        code, out = self.go(run(A_RECORDS), run(B_RECORDS[:3]), '--allow-mismatch')
        self.assertEqual(code, 0)
        self.assertIn('metric recall_at_10', out)

    def test_cap_mismatch(self):
        b = [dict(r, cap=50) for r in B_RECORDS]
        code, out = self.go(run(A_RECORDS), run(b))
        self.assertNotEqual(code, 0)
        self.assertIn('check cap: MISMATCH ids=q1,q2,q3,q4', out)
        self.assertEqual(self.go(run(A_RECORDS), run(b), '--allow-mismatch')[0], 0)

    def test_judgments_and_candidates_mismatch(self):
        for key in ('judgments_sha256', 'candidates_sha256', 'queries_sha256'):
            name = key.split('_')[0]
            code, out = self.go(run(A_RECORDS, offline={key: 'x'}), run(B_RECORDS, offline={key: 'y'}))
            self.assertNotEqual(code, 0)
            self.assertIn('check %s: MISMATCH' % name, out)
            code, out = self.go(run(A_RECORDS, offline={key: 'x'}), run(B_RECORDS))
            self.assertEqual(code, 0)
            self.assertIn('check %s: unverified (B has no %s)' % (name, key), out)
            code, _ = self.go(run(A_RECORDS, offline={key: 'x'}), run(B_RECORDS, offline={key: 'y'}),
                              '--allow-mismatch')
            self.assertEqual(code, 0)

    def test_harness_shaped_input(self):
        harness = [rec(r['id'], r['returned'], list(r['relevant_ranks']), r['category'], cap=500, offline=False)
                   for r in B_RECORDS]
        harness += [rec('e1', ['z1'], [], mode='exact', offline=False),
                    rec('e2', ['z2'], [], mode='exact-page-text', offline=False)]
        a = [dict(r, cap=500, capped=False) for r in A_RECORDS]
        code, out = self.go(run(a, cap=500, offline={'judgments_sha256': 'j'}), run(harness, cap=500))
        self.assertEqual(code, 0)
        self.assertIn('check query_ids: ok n=4', out)
        self.assertIn('check cap: ok', out)
        self.assertIn('check judgments: unverified (B has no judgments_sha256)', out)
        self.assertNotIn('e1', out)
        self.assertRegex(out, r'overall +n=3 mean_a=0\.5000 mean_b=0\.6667')
        capped = [rec(r['id'], r['returned'] + fill(500 - len(r['returned']), 'z'), list(r['relevant_ranks']),
                      r['category'], cap=500, offline=False) for r in B_RECORDS]  # cap read from len(returned)
        self.assertIn('check cap: ok', self.go(run(a, cap=500), run(capped, cap=100))[1])

    def test_stdout_has_ids_and_numbers_only(self):
        _, out = self.go(run(A_RECORDS, offline={'judgments_sha256': 'j'}), run(B_RECORDS))
        ids = {t for r in A_RECORDS + B_RECORDS for t in r['returned'] + [r['id'], r['category']]}
        labels = set('''check query_ids cap judgments candidates ok n only_a only_b ids
            metric recall_at_10 precision_at_5 mrr recall_at_100 first_relevant_rank lower is better
            queries found by both overall mean_a mean_b diff same worse found_only_a found_only_b found_neither
            ci95 sign_p first relevant rank by query known-item late-page multi-entry a b novel_at_10 A B
            relevant_ids unverified has no and have judgments_sha256 candidates_sha256 queries_sha256
            identical returned lists full top10 of known_relevant not_known_relevant checks
            query_vectors query store data_sha256 recall_at_100_known'''.split())
        labels |= set(re.findall(r"[a-z_']+", cr.POOLING_NOTE))
        labels |= set(re.findall(r"[a-z_0-9']+", cr.RECALL_NOTE))
        labels |= set(re.split(r"[\s:]+", cr.NEGATIVES_NOTE))
        number = re.compile(r'^[-+]?\d+(\.\d+)?$')
        for token in re.split(r"[\s=,\[\]():;]+", out):
            if token and not number.match(token) and token != '-':
                self.assertTrue(token in ids or token in labels, token)

    def test_unreadable_file(self):
        bad = os.path.join(self.tmp.name, 'bad.json')
        with open(bad, 'w') as f:
            f.write('{' + SECRET)
        with self.assertRaises(SystemExit) as cm:
            cr.main([bad, bad])
        self.assertNotIn(SECRET, str(cm.exception))


def queries_file(path, relevant=None, partial=None, negative=None, irrelevant=None):
    """A harness queries file matching A_RECORDS/B_RECORDS, with explicit negatives and optional judged_partial /
    judged_not; query text is SECRET."""
    rel = {'q1': ['r1'], 'q2': ['r2', 'r3'], 'q3': ['r4'], 'q4': []}
    rel.update(relevant or {})
    irr = {'q1': ['x1', 'x3'], 'q2': [], 'q3': ['y0'], 'q4': ['x6']}
    irr.update(irrelevant or {})
    items = [{'id': q, 'query': SECRET, 'mode': 'related', 'relevant': rel[q], 'irrelevant': irr[q]}
             for q in ('q1', 'q2', 'q3', 'q4')]
    for item in items:
        for key, extra in (('judged_partial', partial), ('judged_not', negative)):
            if extra and item['id'] in extra:
                item[key] = extra[item['id']]
    items.append({'id': 'e1', 'query': SECRET, 'mode': 'exact', 'relevant': ['zz']})
    with open(path, 'w') as f:
        json.dump({'queries': items}, f)
    return path


class Checks(CliBase):
    def test_expect_identical(self):
        code, out = self.go(run(A_RECORDS), run(A_RECORDS), '--expect-identical')
        self.assertEqual(code, 0)
        self.assertIn('identical returned lists: full=4 top10=4 of 4', out)
        self.assertIn('differing queries: 0 ids=- different_length=0', out)
        b = [dict(r) for r in A_RECORDS]
        b[0] = rec('q1', ['x1', 'r1'], ['r1'])                       # shorter
        b[2] = rec('q3', ['x5', 'x4'], ['r4'], 'late-page')          # same ids, other order
        code, out = self.go(run(A_RECORDS), run(b), '--expect-identical')
        self.assertEqual(code, 1)
        self.assertIn('identical returned lists: full=2 top10=2 of 4', out)
        self.assertIn('differing queries: 2 ids=q1,q3 different_length=1', out)
        self.assertIn('2 related queries returned different lists', self.err)
        self.assertIn('metric recall_at_10', out)  # the full report is still printed
        long_a = [rec('q1', fill(10, 'x') + ['a1'], [])]
        long_b = [rec('q1', fill(10, 'x') + ['b1'], [])]
        code, out = self.go(run(long_a), run(long_b), '--expect-identical')
        self.assertEqual(code, 1)
        self.assertIn('identical returned lists: full=0 top10=1 of 1', out)

    def test_identical_count_is_printed_without_the_flag(self):
        code, out = self.go(run(A_RECORDS), run(B_RECORDS))
        self.assertEqual(code, 0)
        self.assertIn('identical returned lists: full=1 top10=1 of 4', out)  # q4 only
        self.assertNotIn('differing queries', out)

    def test_unverified_checks_are_counted_and_do_not_fail(self):
        code, out = self.go(run(A_RECORDS), run(B_RECORDS))
        self.assertEqual(code, 0)
        for key in ('judgments_sha256', 'candidates_sha256', 'queries_sha256'):
            self.assertIn('check %s: unverified (A and B have no %s)' % (key.split('_')[0], key), out)
        self.assertEqual(out.rstrip('\n').split('\n')[-1], 'unverified checks: 4')
        full = {'judgments_sha256': 'j', 'candidates_sha256': 'c', 'queries_sha256': 'q',
                'stores': {'query': {'data_sha256': 'v'}}}
        code, out = self.go(run(A_RECORDS, offline=full), run(B_RECORDS, offline=dict(full, queries_sha256='z')))
        self.assertEqual(code, 1)
        self.assertIn('check queries: MISMATCH', out)
        self.assertEqual(out.rstrip('\n').split('\n')[-1], 'unverified checks: 0')

    def test_relevant_id_sets_must_match(self):
        b = [dict(r) for r in B_RECORDS]
        b[1] = rec('q2', ['r2', 'r3'], ['r2'])
        b[3] = rec('q4', ['x6'], ['x6'], 'no-answer')
        code, out = self.go(run(A_RECORDS), run(b))
        self.assertEqual(code, 1)
        self.assertIn('check relevant_ids: MISMATCH ids=q2,q4', out)
        self.assertNotIn('metric', out)

    def test_queries_file_relevant_sets(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'))
        code, out = self.go(run(A_RECORDS), run(B_RECORDS), '--queries', path)
        self.assertEqual(code, 0)
        self.assertIn('check queries_file: ok', out)
        queries_file(path, {'q2': ['r2']})
        code, out = self.go(run(A_RECORDS), run(B_RECORDS), '--queries', path)
        self.assertEqual(code, 1)
        self.assertIn('check queries_file: MISMATCH ids=q2', out)
        queries_file(path)
        code, out = self.go(run(A_RECORDS[:3]), run(B_RECORDS[:3]), '--queries', path)
        self.assertIn('check queries_file: MISMATCH ids=q4', out)  # in the file, in neither run

    def test_false_hits_at_10_with_queries(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'))
        code, out = self.go(run(A_RECORDS), run(B_RECORDS), '--queries', path)
        lines = out.split('\n')
        i = next(n for n, ln in enumerate(lines) if ln.startswith('false_hits_at_10'))
        # A: q1 x1, q4 x6. B: q1 x3, q3 y0, q4 x6 (q4 has no relevant ids and still counts)
        self.assertEqual(lines[i + 1:i + 5], ['  overall              n=4 a=2 b=3',
                                              '  cat-x                n=2 a=1 b=1',
                                              '  late-page            n=1 a=0 b=1',
                                              '  no-answer            n=1 a=1 b=1'])
        self.assertNotIn('false_hits_at_10', self.go(run(A_RECORDS), run(B_RECORDS))[1])

    def test_label_states_with_queries(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'), partial={'q1': ['x2']},
                            negative={'q3': ['y1']})
        code, out = self.go(run(A_RECORDS), run(B_RECORDS), '--queries', path)
        self.assertEqual(code, 0)
        lines = out.split('\n')
        i = lines.index('labels_at_10 (top-10 slots by label from the --queries file; every related query)')
        # A: q1 x1 not, r1 relevant, x2 partial; q2 r2 relevant, x3 unjudged; q3 x4, x5 unjudged; q4 x6 not.
        # B: q1 r1 relevant, x3 not; q2 r2, r3 relevant; q3 y0, y1 not, y2..y9 unjudged; q4 x6 not.
        self.assertEqual(lines[i + 1:i + 5], [
            '  overall              n=4 a: relevant=2 partial=1 not=2 unjudged=3 b: relevant=3 partial=0 not=4 unjudged=8',
            '  cat-x                n=2 a: relevant=2 partial=1 not=1 unjudged=1 b: relevant=3 partial=0 not=1 unjudged=0',
            '  late-page            n=1 a: relevant=0 partial=0 not=0 unjudged=2 b: relevant=0 partial=0 not=2 unjudged=8',
            '  no-answer            n=1 a: relevant=0 partial=0 not=1 unjudged=0 b: relevant=0 partial=0 not=1 unjudged=0'])
        # only in A: q1 x1, x2; q2 x3; q3 x4, x5. Only in B: q1 x3; q2 r3; q3 y0..y9.
        self.assertIn('only_in_this_run A: 5 relevant=0 partial=1 not=1 unjudged=3', lines)
        self.assertIn('only_in_this_run B: 12 relevant=1 partial=0 not=3 unjudged=8', lines)
        # queries with relevant ids: A 3 of 7 slots unjudged, B 8 of 14
        self.assertIn('warning: run A has 42.9% unjudged top-10 slots (queries with relevant ids); '
                      'its precision is a lower bound', lines)
        self.assertIn('warning: run B has 57.1% unjudged top-10 slots (queries with relevant ids); '
                      'its precision is a lower bound', lines)
        self.assertIn(cr.LABELS_NOTE, lines)
        for gone in ('novel_at_10', 'explicit_irrelevant', cr.POOLING_NOTE, cr.NEGATIVES_NOTE):
            self.assertNotIn(gone, out)

    def test_unjudged_warning_needs_more_than_five_percent(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'))
        qf = measure.load_judgments(path)
        ra = cr.related(run([rec('q1', ['r1'] + fill(9, 'x'), ['r1']), rec('q2', ['r2'] + fill(9, 'x'), ['r2'])]))

        def labels(judged_in_q2):
            return {'q1': dict({'r1': 'relevant'}, **{'x%d' % i: 'not' for i in range(9)}),
                    'q2': dict({'r2': 'relevant'}, **{'x%d' % i: 'not' for i in range(judged_in_q2)})}
        five = qf._replace(labels=labels(8))
        self.assertEqual(cr.unjudged_warnings(ra, ra, ['q1', 'q2'], five), [])  # 1 of 20 unjudged: 5%, no warning
        ten = qf._replace(labels=labels(7))
        self.assertEqual(cr.unjudged_warnings(ra, ra, ['q1', 'q2'], ten), [
            'warning: run %s has 10.0%% unjudged top-10 slots (queries with relevant ids); '
            'its precision is a lower bound' % name for name in 'AB'])

    def test_label_overlap_is_refused(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'), negative={'q1': ['r1']})
        with self.assertRaises(SystemExit) as cm:
            measure.load_judgments(path)
        self.assertIn('more than one', str(cm.exception))
        self.assertNotIn(SECRET, str(cm.exception))

    def test_query_vectors_check(self):
        def with_store(records, sha, method=None):
            r = run(records, offline={'stores': {'query': {'data_sha256': sha}} if sha else {}})
            r['offline']['method'] = method or 'page'
            return r
        code, out = self.go(with_store(A_RECORDS, 'v1'), with_store(B_RECORDS, 'v1'))
        self.assertIn('check query_vectors: ok', out.split('\n'))
        code, out = self.go(with_store(A_RECORDS, 'v1'), with_store(B_RECORDS, 'v2'))
        self.assertEqual(code, 1)
        self.assertIn('check query_vectors: MISMATCH', out)
        code, out = self.go(with_store(A_RECORDS, 'v1'), with_store(B_RECORDS, None, 'lexical'))
        self.assertEqual(code, 0)
        self.assertIn('check query_vectors: unverified (B is lexical-only (no query store))', out)
        code, out = self.go(with_store(A_RECORDS, 'v1'), run(B_RECORDS))
        self.assertIn('check query_vectors: unverified (B has no query store data_sha256)', out)

    def test_queries_file_sha256_and_judgments_must_match_each_run(self):
        path = queries_file(os.path.join(self.tmp.name, 'queries.json'))
        with open(path, 'rb') as f:
            sha = hashlib.sha256(f.read()).hexdigest()
        rows = [['q1', ['r1'], ['x1', 'x3']], ['q2', ['r2', 'r3'], []], ['q3', ['r4'], ['y0']], ['q4', [], ['x6']]]
        judged = hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()
        same = {'queries_sha256': sha, 'judgments_sha256': judged}
        code, out = self.go(run(A_RECORDS, offline=same), run(B_RECORDS, offline=same), '--queries', path)
        self.assertEqual(code, 0)
        self.assertIn('check queries_file_sha256: ok', out.split('\n'))
        self.assertIn('check queries_file_judgments: ok', out.split('\n'))
        code, out = self.go(run(A_RECORDS, offline=same), run(B_RECORDS, offline=dict(same, queries_sha256='z')),
                            '--queries', path)
        self.assertEqual(code, 1)
        self.assertIn('check queries_file_sha256: MISMATCH runs=B', out)
        code, out = self.go(run(A_RECORDS, offline=same), run(B_RECORDS), '--queries', path)
        self.assertEqual(code, 0)
        self.assertIn('check queries_file_sha256: unverified (B has no queries_sha256)', out)
        queries_file(path, irrelevant={'q1': ['x1']})  # only an irrelevant set changes
        code, out = self.go(run(A_RECORDS, offline=same), run(B_RECORDS, offline=same), '--queries', path,
                            '--allow-mismatch')
        self.assertIn('check queries_file_judgments: MISMATCH runs=A,B', out)
        self.assertIn('check queries_file_sha256: MISMATCH runs=A,B', out)

    def emit(self, *extra, name='unjudged.json', queries=True):
        path = os.path.join(self.tmp.name, name)
        if queries:
            extra += ('--queries', queries_file(os.path.join(self.tmp.name, 'queries.json')))
        code, out = self.go(run(A_RECORDS), run(B_RECORDS), '--emit-unjudged', path, *extra)
        return code, out, path

    def test_emit_unjudged_with_queries(self):
        code, out, path = self.emit()
        self.assertEqual(code, 0)
        self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
        with open(path) as f:
            body = f.read()
        self.assertNotIn(SECRET, body)
        self.assertEqual(json.loads(body), [
            {'query_id': 'q1', 'page_ids': ['x2']},
            {'query_id': 'q2', 'page_ids': ['x3']},
            {'query_id': 'q3', 'page_ids': ['x4', 'x5'] + ['y%d' % i for i in range(1, 10)]}])
        self.assertIn('unjudged written: queries=3 pairs=13', out)
        self.assertNotIn(path, out)

    def test_emit_unjudged_skips_partial_and_not(self):
        qpath = queries_file(os.path.join(self.tmp.name, 'q2.json'), partial={'q1': ['x2']}, negative={'q3': ['y1']})
        code, out, path = self.emit('--queries', qpath, queries=False)
        self.assertEqual(code, 0)
        with open(path) as f:
            self.assertEqual(json.load(f), [
                {'query_id': 'q2', 'page_ids': ['x3']},
                {'query_id': 'q3', 'page_ids': ['x4', 'x5'] + ['y%d' % i for i in range(2, 10)]}])
        self.assertIn('unjudged written: queries=2 pairs=11', out)

    def test_emit_unjudged_needs_queries(self):
        code, out, path = self.emit(queries=False)
        self.assertEqual(code, 2)
        self.assertIn('--queries', self.err)
        self.assertFalse(os.path.exists(path))

    def test_emit_unjudged_refuses_a_symlink_or_a_git_work_tree(self):
        target = os.path.join(self.tmp.name, 'target.json')
        with open(target, 'w') as f:
            f.write('keep')
        os.symlink(target, os.path.join(self.tmp.name, 'link.json'))
        code, out, _ = self.emit(name='link.json')
        self.assertIn('symbolic link', str(code))
        with open(target) as f:
            self.assertEqual(f.read(), 'keep')
        os.makedirs(os.path.join(self.tmp.name, 'repo', '.git'))
        code, out, path = self.emit(name=os.path.join('repo', 'unjudged.json'))
        self.assertIn('git work tree', str(code))
        self.assertFalse(os.path.exists(path))
        self.assertEqual(out, '')  # refused before anything is printed


if __name__ == '__main__':
    unittest.main()
