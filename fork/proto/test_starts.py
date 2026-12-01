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

    def test_the_order_of_the_readers_does_not_matter(self):
        a, b, c = [[5, 'n'], [6, 'n']], [[5, 'n']], [[6, 'n']]
        for reads in ([a, b, c], [b, c, a], [c, a, b], [c, b, a], [a, c, b], [b, a, c]):
            self.assertEqual(starts.vote(reads), [[5, 'n'], [6, 'n']], msg=reads)
        a, b, c = [[5, 'd']], [[6, 'n']], [[9, 'n'], [10, 'n']]
        for reads in ([a, b, c], [c, b, a], [b, c, a]):
            self.assertEqual(starts.vote(reads), [[5, 'd']], msg=reads)

    def test_a_line_two_readers_mark_exactly_wins_over_a_neighbour(self):
        self.assertEqual(starts.vote([[[5, 'n']], [[6, 'n']], [[6, 'n']]]), [[6, 'n']])
        # the third reader, one line off, still counts for the date
        self.assertEqual(starts.vote([[[5, 'd']], [[5, 'n']], [[6, 'n']]]), [[5, 'n']])
        self.assertEqual(starts.vote([[[5, 'd']], [[5, 'n']], [[7, 'n']]]), [[5, 'd']])

    def test_three_marks_in_a_row_settle_on_the_middle_line(self):
        # every mark is within one line of line 6; line 5 and line 7 are two lines apart
        for reads in ([[[5, 'd']], [[6, 'n']], [[7, 'n']]], [[[7, 'n']], [[5, 'd']], [[6, 'n']]]):
            self.assertEqual(starts.vote(reads), [[6, 'n']], msg=reads)

    def test_a_mark_two_lines_away_does_not_count(self):
        self.assertEqual(starts.vote([[[5, 'd']], [[6, 'n']], [[8, 'n']]]), [[5, 'd']])
        self.assertEqual(starts.vote([[[5, 'd']], [[7, 'd']], []]), [])

    def test_a_reader_with_two_marks_near_one_start_keeps_the_second_for_the_next(self):
        # a marks 5 and 6; b marks 5; c marks 7: starts at 5 (a, b) and at 6 (a with c, one line off)
        self.assertEqual(starts.vote([[[5, 'n'], [6, 'n']], [[5, 'n']], [[7, 'n']]]), [[5, 'n'], [6, 'n']])

    def test_vote_checks_its_reads(self):
        for bad in ([[[0, 'x']], [[0, 'x']], []], [[[1, 'n']]] * 4, [[[1, 'n']]] * 2, [{}, [], []], ['', [], []],
                    [None, [], []]):
            with self.assertRaises(ValueError, msg=bad):
                starts.vote(bad)

    def test_refusals(self):
        for bad in ([[[1, 'd']]], [[[1, 'd']]] * 4, [[[1, 'x']], [[1, 'd']]], [[[0, 'd']], [[1, 'd']]],
                    [[[2, 'd'], [1, 'd']], []], [[[1.5, 'd']], []], [[[True, 'd']], []], [{}, []], ['', []], [None, []],
                    {0: [], 1: []}):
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

    def test_an_answer_must_be_a_code(self):
        for bad in (['G'], None, '', 1):
            with self.assertRaises(ValueError, msg=bad):
                starts.breaks({'p': bad}, {'p': 'G'}, ['p'])
        with self.assertRaises(ValueError):                # the order is a list of ids, each once
            starts.breaks({'p': 'G'}, {'p': 'G'}, ['p', 'p'])
        with self.assertRaises(ValueError):
            starts.breaks({'p': 'G'}, {'p': 'G'}, 'p')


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
        with self.assertRaises(ValueError):                # a page twice in the order
            starts.update({'a': []}, ['a'], {}, [], ['a', 'a'])
        with self.assertRaises(ValueError):                # the order is a list, not one string
            starts.update({'a': [], 'b': []}, [], {}, [], 'ab')
        with self.assertRaises(ValueError):                # marks that are not a list
            starts.update({'a': {}}, [], {}, [], ['a'])


if __name__ == '__main__':
    unittest.main()
