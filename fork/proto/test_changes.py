import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import changes
from test_batches import load, write


class PagesToRead(unittest.TestCase):
    def test_new_changed_and_pages_after_them(self):
        old_order = ['a', 'b', 'c', 'd', 'e']
        new_order = ['a', 'n1', 'n2', 'b', 'c', 'd', 'e']
        old_text = {'a': '1', 'b': '2', 'c': '3', 'd': '4', 'e': '5'}
        new_text = dict(old_text, n1='x', n2='y', d='4 changed')
        got = changes.pages_to_read(old_order, new_order, old_text, new_text)
        self.assertEqual(got['new'], ['n1', 'n2'])
        self.assertEqual(got['changed'], ['d'])
        self.assertEqual(got['after'], ['b', 'e'])        # b follows a new page, e follows a changed page
        self.assertEqual(got['gone'], [])
        self.assertEqual(got['read'], ['n1', 'n2', 'b', 'd', 'e'])   # in the new order, each page once

    def test_a_page_that_moved_and_the_page_that_followed_it(self):
        old_order = ['a', 'b', 'c', 'd']
        new_order = ['a', 'c', 'b', 'd']                  # b moved behind c
        text = {p: p for p in new_order}
        got = changes.pages_to_read(old_order, new_order, text, text)
        self.assertEqual(got['new'], [])
        self.assertEqual(got['after'], ['c', 'b', 'd'])   # each has another page before it than it had
        self.assertEqual(got['read'], ['c', 'b', 'd'])

    def test_a_removed_page_and_a_new_first_page(self):
        old_order = ['a', 'b', 'c']
        new_order = ['n', 'a', 'c']
        text = {'a': 'a', 'b': 'b', 'c': 'c', 'n': 'n'}
        got = changes.pages_to_read(old_order, new_order, text, {p: text[p] for p in new_order})
        self.assertEqual(got['gone'], ['b'])
        self.assertEqual(got['new'], ['n'])
        self.assertEqual(got['after'], ['a', 'c'])        # a was first and now follows n; c followed b
        self.assertEqual(got['read'], ['n', 'a', 'c'])

    def test_nothing_changed(self):
        order, text = ['a', 'b'], {'a': '1', 'b': '2'}
        got = changes.pages_to_read(order, order, text, text)
        self.assertEqual(got, {'new': [], 'changed': [], 'after': [], 'gone': [], 'read': []})

    def test_refusals(self):
        with self.assertRaises(ValueError):               # a page twice
            changes.pages_to_read(['a'], ['a', 'a'], {'a': '1'}, {'a': '1'})
        with self.assertRaises(ValueError):               # an ordered page without text
            changes.pages_to_read(['a'], ['a', 'b'], {'a': '1'}, {'a': '1'})
        with self.assertRaises(ValueError):
            changes.pages_to_read(['a', 'b'], ['a'], {'a': '1'}, {'a': '1'})
        with self.assertRaises(ValueError):               # text that is not text
            changes.pages_to_read(['a'], ['a'], {'a': '1'}, {'a': 1})
        with self.assertRaises(ValueError):               # an order is a list of ids, not one string
            changes.pages_to_read('ab', 'ab', {'a': 'a', 'b': 'b'}, {'a': 'a', 'b': 'b'})


class Runs(unittest.TestCase):
    def test_runs_of_pages_that_follow_each_other(self):
        order = ['a', 'b', 'c', 'd', 'e', 'f']
        self.assertEqual(changes.runs(['b', 'c', 'e'], order), [['b', 'c'], ['e']])
        self.assertEqual(changes.runs(['e', 'b', 'c'], order), [['b', 'c'], ['e']])   # given in any order
        self.assertEqual(changes.runs([], order), [])
        self.assertEqual(changes.runs(order, order), [order])

    def test_refusals(self):
        with self.assertRaises(ValueError):
            changes.runs(['x'], ['a'])
        with self.assertRaises(ValueError):
            changes.runs(['a', 'a'], ['a'])
        with self.assertRaises(ValueError):
            changes.runs('ab', ['a', 'b'])


def span(sid, *parts):
    return {'id': sid, 'kind': 'd', 'parts': [{'page': p, 'from': f, 'to': t} for p, f, t in parts]}


class CarriedSpans(unittest.TestCase):
    def test_a_span_is_carried_when_it_is_the_same_and_none_of_its_pages_is_read_again(self):
        old = [span('a:1', ('a', 1, 9), ('b', 1, 3)), span('b:4', ('b', 4, 8)), span('c:1', ('c', 1, 5)),
               span('d:1', ('d', 1, 5))]
        new = [span('a:1', ('a', 1, 9), ('b', 1, 3)), span('b:4', ('b', 4, 8), ('n', 1, 2)), span('c:1', ('c', 1, 5)),
               span('d:1', ('d', 1, 5)), span('n:3', ('n', 3, 7))]
        self.assertEqual(changes.carried_spans(old, new, read=['n', 'c']), ['a:1', 'd:1'])

    def test_same_id_with_another_kind_is_not_carried(self):
        old = [span('a:1', ('a', 1, 9))]
        new = [dict(span('a:1', ('a', 1, 9)), kind='orphan')]
        self.assertEqual(changes.carried_spans(old, new, read=[]), [])

    def test_a_page_read_again_anywhere_in_the_span_drops_it(self):
        same = [span('a:1', ('a', 1, 2), ('b', 1, 2))]
        self.assertEqual(changes.carried_spans(same, same, read=['b']), [])
        self.assertEqual(changes.carried_spans(same, same, read=[]), ['a:1'])

    def test_another_end_line_in_a_later_part_drops_it(self):
        old = [span('a:1', ('a', 1, 2), ('b', 1, 2))]
        new = [span('a:1', ('a', 1, 2), ('b', 1, 3))]
        self.assertEqual(changes.carried_spans(old, new, read=[]), [])

    def test_spans_given_as_iterators(self):
        s = span('a:1', ('a', 1, 2))
        self.assertEqual(changes.carried_spans(iter([s]), iter([s]), iter([])), ['a:1'])

    def test_refusals(self):
        with self.assertRaises(ValueError):
            changes.carried_spans([span('a:1', ('a', 1, 2)), span('a:1', ('a', 1, 2))], [], read=[])
        good = span('a:1', ('a', 1, 2))
        for bad in (span('a:1', ('a', True, 2)), span('a:1', ('a', 1, 2.0)), span('a:1', ('a', 2, 1)),
                    span('a:1', ('a', 0, 1)), span('a:1'), {'id': 'a:1', 'kind': 'd'}, span('a:1', (1, 1, 2))):
            with self.assertRaises(ValueError, msg=bad):
                changes.carried_spans([good], [bad], read=[])
            with self.assertRaises(ValueError, msg=bad):
                changes.carried_spans([bad], [good], read=[])



class Commands(unittest.TestCase):
    """to-read and carry on two made-up exports: page n is new, page c changed."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        old = {'a': 'Monday\nRain.', 'b': 'More rain.', 'c': 'Tuesday\nSun.', 'd': 'Wind.'}
        new = dict(old, c='Tuesday\nSun and wind.', n='A new page.')
        self.files = {}
        for name, texts, order in (('old', old, 'abcd'), ('new', new, 'abcnd')):
            self.files[name + '-pages'] = self.pages(name, texts)
            self.files[name + '-order'] = self.order(name, order)
        self.old_spans = [self.span('a', 'b'), self.span('c', 'd')]
        self.new_spans = [self.span('a', 'b'), self.span('c', 'n', 'd')]

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def pages(self, name, texts):
        path = self.path(name + '-pages.jsonl')
        with open(path, 'w', encoding='utf-8') as f:
            for p, t in texts.items():
                f.write(json.dumps({'id': p, 'date': '2001-01-01', 'visibility': 'timeline', 'text': t,
                                    'clean': t}) + '\n')
        return path

    def order(self, name, ids):
        path = self.path(name + '-order.jsonl')
        with open(path, 'w', encoding='utf-8') as f:
            for n, p in enumerate(ids):
                f.write(json.dumps({'id': p, 'ts': '2001-01-01T10:0%d:00.000' % n}) + '\n')
        return path

    @staticmethod
    def span(*pages):
        return {'id': pages[0] + ':1', 'kind': 'd', 'parts': [{'page': p, 'from': 1, 'to': 1} for p in pages]}

    def run_cmd(self, argv):
        out = io.StringIO()
        with redirect_stdout(out):
            changes.main(argv)
        return out.getvalue()

    def common(self):
        f = self.files
        return ['--old-order', f['old-order'], '--new-order', f['new-order'], '--old-pages', f['old-pages'],
                '--new-pages', f['new-pages']]

    def test_to_read(self):
        text = self.run_cmd(['to-read'] + self.common() + ['--out', self.path('read.json')])
        got = load(self.path('read.json'))
        self.assertEqual(got['ids'], ['c', 'n', 'd'])
        self.assertEqual(got['new'], ['n'])
        self.assertIn('new 1, changed 1, after 1, gone 0, read 3', text)
        with self.assertRaises(SystemExit):
            self.run_cmd(['to-read'] + self.common() + ['--out', self.files['new-order']])

    def carry(self, old_labels, version='v1'):
        spans_old = write(self.path('spans-old.json'), {'spans': self.old_spans})
        spans_new = write(self.path('spans-new.json'), {'spans': self.new_spans})
        labels = write(self.path('final.json'), old_labels)
        rules = write(self.path('rules.json'), {'version': version})
        return self.run_cmd(['carry'] + self.common() + ['--old-spans', spans_old, '--new-spans', spans_new,
                                                         '--old-labels', labels, '--rules', rules,
                                                         '--out', self.path('carried.json')])

    def test_carry_keeps_spans_untouched_and_read_before(self):
        from unittest import mock
        with mock.patch('rules.load', lambda p: load(p)):
            text = self.carry({'rules_version': 'v1', 'read': ['a:1|a', 'a:1|b', 'c:1|c', 'c:1|d'], 'labels': {}})
            self.assertEqual(load(self.path('carried.json')), {'rules_version': 'v1', 'read': ['a:1|a', 'a:1|b']})
            self.assertIn('spans 2, carried 1', text)
            self.carry({'rules_version': 'v1', 'read': ['a:1|a'], 'labels': {}})     # a span read only in part
            self.assertEqual(load(self.path('carried.json'))['read'], [])
            with self.assertRaises(SystemExit):
                self.carry({'rules_version': 'v0', 'read': [], 'labels': {}})

    def test_carry_names_segments_with_the_one_shared_encoder(self):
        from unittest import mock
        with mock.patch('rules.load', lambda p: load(p)), \
                mock.patch('batches.seg_id', lambda span, part: '%s#%s' % (span['id'], part['page'])):
            self.carry({'rules_version': 'v1', 'read': ['a:1#a', 'a:1#b'], 'labels': {}})
        self.assertEqual(load(self.path('carried.json'))['read'], ['a:1#a', 'a:1#b'])

    def test_to_read_never_writes_over_an_input(self):
        with self.assertRaises(SystemExit):
            self.run_cmd(['to-read'] + self.common() + ['--out', os.path.join(self.tmp.name, '.', 'new-pages.jsonl')])


if __name__ == '__main__':
    unittest.main()
