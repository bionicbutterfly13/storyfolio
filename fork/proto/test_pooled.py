import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import pooled
from test_batches import load, make_pass, write

QUERIES = {'queries': [
    {'id': 'e1', 'kind': 'single-event', 'original': 'when did the author first bake bread', 'simplified': 'bake bread'},
    {'id': 'e2', 'kind': 'no-answer', 'original': 'a trip to the moon', 'simplified': 'a trip to the moon'},
    {'id': 't01', 'kind': 'find-all', 'original': 'every rainy day', 'simplified': 'rain'}]}
KINDS = ('single-event', 'no-answer')
YPN = {'kind': 'choice', 'choices': ['y', 'p', 'n'], 'flags': [], 'unsure': True}


def run_file(ranked):
    return {'queries': [{'id': q, 'mode': 'related', 'returned': ids} for q, ids in ranked.items()]}


def ans(code, unsure=False):
    return {'answer': code, 'unsure': unsure, 'flags': []}


class Pool(unittest.TestCase):
    def test_union_of_the_top_of_every_run(self):
        runs = [run_file({'e1': ['a', 'b', 'c'], 'e2': ['d', 'e', 'f']}),
                run_file({'e1': ['c', 'g', 'a'], 'e2': ['d', 'h', 'i']})]
        got, short = pooled.pool(runs, ['e1', 'e2'], 2)
        self.assertEqual(got, {'e1': ['a', 'b', 'c', 'g'], 'e2': ['d', 'e', 'h']})
        self.assertEqual(short, 0)

    def test_a_query_twice_in_a_run_is_refused(self):
        run = run_file({'e1': ['a']})
        run['queries'].append({'id': 'e1', 'mode': 'related', 'returned': ['b']})
        with self.assertRaises(ValueError):
            pooled.pool([run], ['e1'], 1)

    def test_short_lists_and_other_queries(self):
        runs = [run_file({'e1': ['a'], 'e2': ['d', 'e']})]
        with self.assertRaises(ValueError):
            pooled.pool(runs, ['e1', 'e2'], 2)
        self.assertEqual(pooled.pool(runs, ['e1', 'e2'], 2, allow_short=True)[1], 1)
        with self.assertRaises(ValueError):
            pooled.pool([run_file({'e1': ['a', 'b']})], ['e1', 'e2'], 2)


class Settle(unittest.TestCase):
    def test_two_alike_settle_unless_both_unsure(self):
        self.assertEqual(pooled.settle([ans('y'), ans('y', True)]), 'y')
        self.assertEqual(pooled.settle([ans('y', True), ans('y', True)]), 'unsure')
        self.assertEqual(pooled.settle([ans('y'), ans('n')]), 'unsure')
        self.assertEqual(pooled.settle([ans('y'), ans('n'), ans('n')]), 'n')
        self.assertEqual(pooled.settle([ans('y'), ans('n'), ans('p')]), 'unsure')


class Key(unittest.TestCase):
    def test_states(self):
        labels = {'e1': {'a': 'y', 'b': 'p', 'c': 'unsure', 'd': 'n'}}
        got = pooled.key(QUERIES, KINDS, 'simplified', 100, labels)
        e1 = got['queries'][0]
        self.assertEqual((e1['query'], e1['category'], e1['cap'], e1['mode']), ('bake bread', 'single-event', 100,
                                                                               'related'))
        self.assertEqual((e1['relevant'], e1['judged_partial'], e1['judged_not']), (['a'], ['b', 'c'], ['d']))
        self.assertEqual(got['queries'][1]['relevant'], [])
        self.assertEqual(len(got['queries']), 2)
        with self.assertRaises(ValueError):
            pooled.key(QUERIES, KINDS, 'other', 100, labels)
        with self.assertRaises(ValueError):
            pooled.key(QUERIES, KINDS, 'original', 100, {'zz': {}})


class Commands(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.queries = write(self.path('queries.json'), QUERIES)

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def run_cmd(self, argv):
        out = io.StringIO()
        with redirect_stdout(out):
            pooled.main(argv)
        return out.getvalue()

    def test_pool_and_items(self):
        r1 = write(self.path('run-1.json'), run_file({'e1': ['a', 'b'], 'e2': ['c', 'd'], 't01': ['x']}))
        r2 = write(self.path('run-2.json'), run_file({'e1': ['b', 'e'], 'e2': ['c', 'f'], 't01': ['y']}))
        text = self.run_cmd(['pool', '--queries', self.queries, '--kinds', ','.join(KINDS), '--depth', '2',
                             '--out', self.path('pool.json'), r1, r2])
        self.assertEqual(load(self.path('pool.json'))['pool'], {'e1': ['a', 'b', 'e'], 'e2': ['c', 'd', 'f']})
        self.assertIn('pairs 6', text)
        self.assertNotIn('bread', text)
        self.run_cmd(['items', '--pool', self.path('pool.json'), '--queries', self.queries,
                      '--out', self.path('items.json')])
        got = load(self.path('items.json'))
        self.assertEqual(got['items'][0], {'id': 'e1|a', 'page': 'a', 'group': 'e1'})
        self.assertIn('first bake bread', got['headings']['e1'])
        self.assertIn('(search wording: bake bread)', got['headings']['e1'])
        self.assertNotIn('search wording', got['headings']['e2'])
        with self.assertRaises(SystemExit):
            self.run_cmd(['pool', '--queries', self.queries, '--kinds', ','.join(KINDS), '--depth', '2',
                          '--out', r1, r1, r2])

    def passes(self, b, c=None):
        write(self.path('pool.json'), {'pool': {'e1': ['a', 'b'], 'e2': ['c']}})
        items = [{'id': 'e1|a', 'page': 'a', 'group': 'e1'}, {'id': 'e1|b', 'page': 'b', 'group': 'e1'},
                 {'id': 'e2|c', 'page': 'c', 'group': 'e2'}]
        make_pass(self.path('A'), items, YPN, {'e1|a': ans('y'), 'e1|b': ans('n'), 'e2|c': ans('n')})
        make_pass(self.path('B'), items, YPN, b)
        if c is not None:
            make_pass(self.path('C'), [i for i in items if i['id'] in c], YPN, c)

    def test_merge_writes_the_pairs_that_differ_then_the_final_labels(self):
        self.passes({'e1|a': ans('y'), 'e1|b': ans('p'), 'e2|c': ans('n', True)})
        common = ['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B')]
        text = self.run_cmd(common + ['--items-out', self.path('third.json')])
        self.assertIn('same answer 2, differ 1', text)
        self.assertEqual([i['id'] for i in load(self.path('third.json'))['items']], ['e1|b'])
        with self.assertRaises(SystemExit):                  # a pair that differs has no third read
            self.run_cmd(common + ['--out', self.path('final.json')])
        self.passes({'e1|a': ans('y'), 'e1|b': ans('p'), 'e2|c': ans('n', True)}, c={'e1|b': ans('n')})
        self.run_cmd(common + ['--c', self.path('C'), '--out', self.path('final.json')])
        got = load(self.path('final.json'))
        self.assertEqual(got['labels'], {'e1': {'a': 'y', 'b': 'n'}, 'e2': {'c': 'n'}})
        self.assertEqual(got['votes']['e1']['b'], [['n', False], ['p', False], ['n', False]])

    def test_a_third_read_only_of_pairs_where_a_and_b_differ(self):
        self.passes({'e1|a': ans('y'), 'e1|b': ans('p'), 'e2|c': ans('n', True)},
                    c={'e1|b': ans('n'), 'e2|c': ans('y')})            # A and B gave n on e2|c
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                          '--c', self.path('C'), '--out', self.path('final.json')])
        self.assertIn('differ', str(cm.exception))

    def test_merge_refuses_a_pair_shown_with_another_page(self):
        write(self.path('pool.json'), {'pool': {'e1': ['a']}})
        shown_b = [{'id': 'e1|a', 'page': 'b', 'group': 'e1'}]
        make_pass(self.path('A'), shown_b, YPN, {'e1|a': ans('y')})
        make_pass(self.path('B'), shown_b, YPN, {'e1|a': ans('y')})
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                          '--out', self.path('final.json')])
        self.assertIn('lines', str(cm.exception))
        whole = [{'id': 'e1|a', 'page': 'a', 'group': 'e1'}]
        lines = [{'id': 'e1|a', 'page': 'a', 'from': 1, 'to': 1, 'group': 'e1'}]    # a part of the page only
        make_pass(self.path('A'), lines, YPN, {'e1|a': ans('y')})
        make_pass(self.path('B'), whole, YPN, {'e1|a': ans('y')})
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                          '--out', self.path('final.json')])
        self.assertIn('lines', str(cm.exception))
        make_pass(self.path('A'), whole, YPN, {'e1|a': ans('y')})
        self.run_cmd(['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                      '--out', self.path('final.json')])

    def test_merge_refuses_passes_that_asked_another_question(self):
        write(self.path('pool.json'), {'pool': {'e1': ['a']}})
        whole = [{'id': 'e1|a', 'page': 'a', 'group': 'e1'}]
        make_pass(self.path('A'), whole, YPN, {'e1|a': ans('y')}, headings={'e1': 'query e1: the question in May'})
        make_pass(self.path('B'), whole, YPN, {'e1|a': ans('n')}, headings={'e1': 'query e1: the question in June'})
        argv = ['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                '--items-out', self.path('third.json')]
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv)
        self.assertIn('question', str(cm.exception))
        make_pass(self.path('B'), [{'id': 'e1|a', 'page': 'a', 'group': 'e2'}], YPN, {'e1|a': ans('n')},
                  headings={'e1': 'query e1: the question in May'})
        with self.assertRaises(SystemExit):                       # a pair shown under another query
            self.run_cmd(argv)

    def test_merge_refuses_one_pass_twice_and_one_file_for_both_outputs(self):
        self.passes({'e1|a': ans('y'), 'e1|b': ans('p'), 'e2|c': ans('n')})
        base = ['merge', '--pool', self.path('pool.json'), '--a', self.path('A')]
        with self.assertRaises(SystemExit):
            self.run_cmd(base + ['--b', os.path.join(self.path('A'), '')])
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(base + ['--b', self.path('B'), '--items-out', self.path('x.json'),
                                 '--out', os.path.join(self.tmp.name, '.', 'x.json')])
        self.assertIn('same file', str(cm.exception))

    def test_a_final_file_without_labels_is_refused(self):
        write(self.path('pool.json'), {'pool': {'e1': ['a']}})
        for cmd in (['key', '--kinds', ','.join(KINDS), '--cap', '5', '--out', self.path('k.json')],
                    ['confirm', '--kind', 'single-event', '--pages', self.path('p'), '--order', self.path('o'),
                     '--out', self.path('c.json')]):
            with self.assertRaises(SystemExit) as cm:
                self.run_cmd(cmd[:1] + ['--queries', self.queries, '--final', self.path('pool.json')] + cmd[1:])
            self.assertIn('labels', str(cm.exception))

    def test_no_writer_lands_in_a_pass(self):
        make_pass(self.path('P'), [{'id': 'e1|a', 'page': 'a'}], YPN, None)
        final = write(self.path('final.json'), {'labels': {'e1': {'a': 'y'}},
                                                'headings': {'e1': pooled.heading(QUERIES['queries'][0])}})
        for out in (os.path.join(self.path('P'), 'batches.json'), os.path.join(self.path('P'), 'answers', 'k.json')):
            with self.assertRaises(SystemExit, msg=out) as cm:
                self.run_cmd(['key', '--queries', self.queries, '--kinds', ','.join(KINDS), '--cap', '5',
                              '--final', final, '--out', out])
            self.assertIn('pass', str(cm.exception))
        write(self.path('pool.json'), {'pool': {'e1': ['a']}})
        with self.assertRaises(SystemExit):
            self.run_cmd(['items', '--pool', self.path('pool.json'), '--queries', self.queries,
                          '--out', os.path.join(self.path('P'), 'answers', 'items.json')])

    def test_key_refuses_labels_settled_on_another_wording(self):
        final = write(self.path('final.json'), {'labels': {'e1': {'a': 'y'}},
                                                'headings': {'e1': 'query e1: the question in May'}})
        for cmd in (['key', '--kinds', ','.join(KINDS), '--cap', '5', '--out', self.path('k.json')],
                    ['confirm', '--kind', 'single-event', '--pages', self.path('p'), '--order', self.path('o'),
                     '--out', self.path('c.json')]):
            with self.assertRaises(SystemExit) as cm:
                self.run_cmd(cmd[:1] + ['--queries', self.queries, '--final', final] + cmd[1:])
            self.assertIn('wording', str(cm.exception))

    def test_merge_records_the_question_the_readers_saw(self):
        write(self.path('pool.json'), {'pool': {'e1': ['a']}})
        whole = [{'id': 'e1|a', 'page': 'a', 'group': 'e1'}]
        heads = {'e1': pooled.heading(QUERIES['queries'][0])}
        make_pass(self.path('A'), whole, YPN, {'e1|a': ans('y')}, headings=heads)
        make_pass(self.path('B'), whole, YPN, {'e1|a': ans('y')}, headings=heads)
        self.run_cmd(['merge', '--pool', self.path('pool.json'), '--a', self.path('A'), '--b', self.path('B'),
                      '--out', self.path('final.json')])
        self.assertEqual(load(self.path('final.json'))['headings'], heads)
        self.run_cmd(['key', '--queries', self.queries, '--kinds', ','.join(KINDS), '--cap', '5',
                      '--final', self.path('final.json'), '--out', self.path('k.json')])
        self.assertEqual(load(self.path('k.json'))['queries'][0]['relevant'], ['a'])

    def test_key_and_confirm_commands(self):
        final = write(self.path('final.json'), {'labels': {'e1': {'a': 'y', 'b': 'unsure'}, 'e2': {'c': 'n'}},
                                                'headings': {q['id']: pooled.heading(q) for q in QUERIES['queries']}})
        text = self.run_cmd(['key', '--queries', self.queries, '--kinds', ','.join(KINDS), '--cap', '50',
                             '--final', final, '--out', self.path('key.json')])
        self.assertIn('queries 2, relevant 1, partial 1, not 1', text)
        empty = self.run_cmd(['key', '--queries', self.queries, '--kinds', ','.join(KINDS), '--cap', '50',
                              '--out', self.path('key0.json')])
        self.assertIn('relevant 0', empty)
        pages = self.path('pages.jsonl')
        with open(pages, 'w') as f:
            for p, d in (('a', '2001-01-02'), ('b', '2001-01-01'), ('c', '2001-01-03')):
                f.write(json.dumps({'id': p, 'date': d, 'visibility': 'timeline', 'text': 'x', 'clean': 'x'}) + '\n')
        order = self.path('order.jsonl')
        with open(order, 'w') as f:
            for n, p in enumerate('bac'):
                f.write(json.dumps({'id': p, 'ts': '2001-01-0%dT10:00:00.000' % (n + 1)}) + '\n')
        self.run_cmd(['confirm', '--final', final, '--queries', self.queries, '--kind', 'single-event',
                      '--pages', pages, '--order', order, '--link-format', 'https://example.org/p/%s',
                      '--out', self.path('confirm.json')])
        got = load(self.path('confirm.json'))['questions'][0]
        self.assertEqual(got['id'], 'e1')
        self.assertEqual(got['yes'], [{'page': 'a', 'date': '2001-01-02', 'link': 'https://example.org/p/a'}])
        self.assertEqual([x['page'] for x in got['unsure']], ['b'])


if __name__ == '__main__':
    unittest.main()
