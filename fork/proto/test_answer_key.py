import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import answer_key as ak
import measure


def seg(page, start=None):
    return '%s:1|%s' % (start or page, page)


def labels_doc():
    """Made-up final labels: pages p1..p6, topics tA, tB and tL (tL has no query)."""
    return {
        'rules_version': 'v1',
        'read': [seg('p1'), seg('p2'), seg('p2', 'p1'), seg('p3'), seg('p4'), seg('p5'), seg('p6')],
        'labels': {
            seg('p1'): {'tA': {'unsure': False}, 'tL': {'unsure': False}},
            seg('p2'): {'tA': {'unsure': True}},
            seg('p2', 'p1'): {'tA': {'unsure': False}},   # another span on p2: sure, so p2 is relevant
            seg('p3'): {'tA': {'unsure': True}, 'tB': {'unsure': False}},
            seg('p4'): {'tB': {'unsure': True}},
        },
        'set_aside': {seg('p5'): {'tB': {'unsure': False, 'why': 'another-person'}}},
    }


def queries_doc():
    return {'queries': [
        {'id': 'tA', 'kind': 'find-all', 'original': 'owner words A', 'simplified': 'short A'},
        {'id': 'tB', 'kind': 'find-all-person', 'original': 'owner words B', 'simplified': 'short B'},
        {'id': 'e1', 'kind': 'single-event', 'original': 'an event', 'simplified': 'event'},
    ]}


POOL = {'p1', 'p2', 'p3', 'p4', 'p5', 'p6'}


def build(**kw):
    args = dict(queries=queries_doc(), labels=labels_doc(), pool=POOL, wording='original',
                kinds=('find-all', 'find-all-person'))
    args.update(kw)
    return ak.build_key(**args)


class BuildKey(unittest.TestCase):
    def test_states_per_page(self):
        key, report = build()
        by_id = {q['id']: q for q in key['queries']}
        self.assertEqual(sorted(by_id), ['tA', 'tB'])
        a, b = by_id['tA'], by_id['tB']
        self.assertEqual(a['relevant'], ['p1', 'p2'])            # a sure label anywhere on the page wins
        self.assertEqual(a['judged_partial'], ['p3'])            # unsure only
        self.assertEqual(a['judged_not'], ['p4', 'p5', 'p6'])    # read, no label
        self.assertEqual(b['relevant'], ['p3'])
        self.assertEqual(b['judged_partial'], ['p4'])
        self.assertEqual(b['judged_not'], ['p1', 'p2', 'p5', 'p6'])   # set aside by a rule counts as not
        for q in (a, b):
            self.assertEqual(q['irrelevant'], [])
            self.assertEqual(q['mode'], 'related')
            self.assertEqual(q['cap'], len(POOL))
        self.assertEqual(a['category'], 'find-all')
        self.assertEqual(b['category'], 'find-all-person')
        self.assertEqual(report['skipped_queries'], {'single-event': 1})
        self.assertEqual(report['topics_without_query'], ['tL'])

    def test_wording(self):
        self.assertEqual([q['query'] for q in build()[0]['queries']], ['owner words A', 'owner words B'])
        self.assertEqual([q['query'] for q in build(wording='simplified')[0]['queries']], ['short A', 'short B'])

    def test_pool_limits_every_state_and_reports_what_fell_outside(self):
        key, report = build(pool={'p2', 'p3', 'p6'})
        a = key['queries'][0]
        self.assertEqual((a['relevant'], a['judged_partial'], a['judged_not']), (['p2'], ['p3'], ['p6']))
        self.assertEqual(a['cap'], 3)
        self.assertEqual(report['outside_pool']['tA'], {'relevant': 1, 'partial': 0})

    def test_pool_pages_never_read_stay_unjudged_and_are_counted(self):
        key, report = build(pool=POOL | {'p7'})
        a = key['queries'][0]
        self.assertNotIn('p7', a['relevant'] + a['judged_partial'] + a['judged_not'])
        self.assertEqual(report['pool_pages_not_read'], 1)

    def test_a_key_the_harness_and_the_metric_helpers_read(self):
        key, _ = build()
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, 'key.json')
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(key, f)
            queries, _sha, labels = measure.read_queries(path)
        self.assertEqual([q['id'] for q in queries], ['tA', 'tB'])
        self.assertEqual(labels['tA'], {'p1': 'relevant', 'p2': 'relevant', 'p3': 'partial', 'p4': 'not',
                                        'p5': 'not', 'p6': 'not'})

    def test_refusals(self):
        def refused(**kw):
            with self.assertRaises(ValueError):
                build(**kw)
        no_read = labels_doc()
        no_read.pop('read')
        refused(labels=no_read)
        bad_seg = labels_doc()
        bad_seg['labels']['no-bar'] = {'tA': {'unsure': False}}
        refused(labels=bad_seg)
        not_read = labels_doc()
        not_read['labels'][seg('p9')] = {'tA': {'unsure': False}}     # labelled but not in read
        refused(labels=not_read)
        no_flag = labels_doc()
        no_flag['labels'][seg('p1')]['tA'] = {}
        refused(labels=no_flag)
        refused(wording='other')
        blank = queries_doc()
        blank['queries'][0]['original'] = '  '
        refused(queries=blank)
        twice = queries_doc()
        twice['queries'].append(dict(twice['queries'][0]))
        refused(queries=twice)
        refused(kinds=())
        as_object = labels_doc()
        as_object['read'] = {s: False for s in as_object['read']}
        refused(labels=as_object)
        for bad_id in (1, '', None):
            q = queries_doc()
            q['queries'][0]['id'] = bad_id
            refused(queries=q)
        no_kind = queries_doc()
        no_kind['queries'][2].pop('kind')
        refused(queries=no_kind)
        refused(pool=set())

    def test_inputs_are_not_changed(self):
        labels, queries = labels_doc(), queries_doc()
        build(labels=labels, queries=queries)
        self.assertEqual((labels, queries), (labels_doc(), queries_doc()))


class CommandLine(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        d = self.dir.name
        self.queries, self.labels, self.pages, self.out = (os.path.join(d, n) for n in (
            'queries.json', 'labels.json', 'pages.jsonl', 'key.json'))
        for path, obj in ((self.queries, queries_doc()), (self.labels, labels_doc())):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(obj, f)
        with open(self.pages, 'w', encoding='utf-8') as f:
            f.write(''.join(json.dumps({'id': p, 'text': 'made-up text'}) + '\n' for p in sorted(POOL)))

    def run_main(self, *extra):
        buf = io.StringIO()
        with redirect_stdout(buf):
            ak.main(['--queries', self.queries, '--labels', self.labels, '--pool', self.pages,
                     '--out', self.out, *extra])
        return buf.getvalue()

    def test_writes_the_key_and_prints_numbers_only(self):
        printed = self.run_main()
        with open(self.out, encoding='utf-8') as f:
            key = json.load(f)
        self.assertEqual(key['queries'], build()[0]['queries'])
        self.assertEqual(key['source']['rules_version'], 'v1')
        for k in ('queries_sha256', 'labels_sha256', 'pool_sha256'):
            self.assertEqual(len(key['source'][k]), 64)
        self.assertEqual(os.stat(self.out).st_mode & 0o777, 0o600)
        self.assertIn('tA relevant=2 partial=1 not=3', printed)
        self.assertNotIn('owner words', printed)

    def test_refuses_to_write_over_an_input(self):
        with self.assertRaises(SystemExit):
            ak.main(['--queries', self.queries, '--labels', self.labels, '--pool', self.pages,
                     '--out', self.labels])

    def test_pool_file_must_name_pages(self):
        with open(self.pages, 'w', encoding='utf-8') as f:
            f.write('{"text": "no id"}\n')
        with self.assertRaises(SystemExit):
            self.run_main()


if __name__ == '__main__':
    unittest.main()
