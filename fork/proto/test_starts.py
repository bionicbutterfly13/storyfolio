import unittest

import starts


class Settle(unittest.TestCase):
    def test_two_reads_with_the_same_lines_are_kept_dated_when_either_says_dated(self):
        got, open_pages = starts.settle({'p': [[[1, 'n'], [9, 'd']], [[1, 'd'], [9, 'd']]]})
        self.assertEqual(got, {'p': [[1, 'd'], [9, 'd']]})
        self.assertEqual(open_pages, [])

    def test_two_reads_with_other_lines_need_a_third(self):
        got, open_pages = starts.settle({'p': [[[1, 'd']], [[2, 'd']]], 'q': [[], []]})
        self.assertEqual(got, {'q': []})
        self.assertEqual(open_pages, ['p'])

    def test_three_reads_keep_what_two_mark_within_one_line(self):
        reads = [[[1, 'd'], [20, 'n']], [[2, 'd']], [[2, 'n'], [30, 'n']]]
        got, open_pages = starts.settle({'p': reads})
        self.assertEqual(got, {'p': [[2, 'd']]})          # line 2 has two votes, dated by two of three
        self.assertEqual(open_pages, [])

    def test_vote_ties_take_the_lower_line_and_half_dated_is_dated(self):
        self.assertEqual(starts.vote([[[5, 'd']], [[6, 'n']], []]), [[5, 'd']])
        self.assertEqual(starts.vote([[[5, 'n']], [[5, 'n']], [[6, 'n']]]), [[5, 'n']])
        self.assertEqual(starts.vote([[], [], [[3, 'd']]]), [])

    def test_one_reader_cannot_vote_twice_for_one_start(self):
        self.assertEqual(starts.vote([[[5, 'd'], [6, 'd']], [], []]), [])

    def test_refusals(self):
        for bad in ([[[1, 'd']]], [[[1, 'd']]] * 4, [[[1, 'x']], [[1, 'd']]], [[[0, 'd']], [[1, 'd']]],
                    [[[2, 'd'], [1, 'd']], []], [[[1.5, 'd']], []], [[[True, 'd']], []]):
            with self.assertRaises(ValueError, msg=bad):
                starts.settle({'p': bad})


class Breaks(unittest.TestCase):
    def test_a_break_needs_both_readers(self):
        a = {'p': 'G', 'q': 'G', 'r': 'C', 's': 'S'}
        b = {'p': 'G', 'q': 'C', 'r': 'G', 's': 'S'}
        self.assertEqual(starts.breaks(a, b, ['s', 'r', 'q', 'p']), ['p'])

    def test_both_readers_must_have_read_the_same_pages(self):
        with self.assertRaises(ValueError):
            starts.breaks({'p': 'G'}, {'q': 'G'}, ['p', 'q'])
        with self.assertRaises(ValueError):
            starts.breaks({'p': 'G'}, {'p': 'G'}, ['q'])


class Update(unittest.TestCase):
    def test_pages_read_again_replace_the_old_marks_and_breaks(self):
        order = ['a', 'n', 'b', 'c']
        old_starts = {'a': [[1, 'd']], 'b': [[1, 'd']], 'c': [], 'gone': [[1, 'n']]}
        new_starts = {'n': [[3, 'n']], 'b': []}
        got = starts.update(old_starts, ['b', 'c', 'gone'], new_starts, ['n'], order)
        self.assertEqual(got['starts'], {'a': [[1, 'd']], 'n': [[3, 'n']], 'b': [], 'c': []})
        self.assertEqual(got['breaks'], ['n', 'c'])        # b was read again and is no break now; c is kept

    def test_every_ordered_page_needs_marks(self):
        with self.assertRaises(ValueError):
            starts.update({'a': []}, [], {}, [], ['a', 'b'])
        with self.assertRaises(ValueError):                # a new break that was not read again
            starts.update({'a': []}, [], {}, ['a'], ['a'])


if __name__ == '__main__':
    unittest.main()
