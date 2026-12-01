import unittest

import changes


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


if __name__ == '__main__':
    unittest.main()
