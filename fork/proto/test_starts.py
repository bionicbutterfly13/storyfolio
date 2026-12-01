import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import starts
from batches import sha256_file
from test_batches import load, make_pass, replaced_on_second_open, write

STARTS = {'kind': 'starts'}
TRANS = {'kind': 'choice', 'choices': ['C', 'S', 'G'], 'flags': [], 'unsure': False}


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



class Commands(unittest.TestCase):
    """settle and update on made-up passes: pages a, b, c in stored order."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.items = [{'id': p, 'page': p} for p in 'abc']

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def run_cmd(self, argv):
        out = io.StringIO()
        with redirect_stdout(out):
            starts.main(argv)
        return out.getvalue()

    def passes(self, c=False):
        make_pass(self.path('A'), self.items, STARTS, {'a': [[1, 'd']], 'b': [], 'c': [[2, 'n']]})
        make_pass(self.path('B'), self.items, STARTS, {'a': [[1, 'n']], 'b': [], 'c': [[3, 'n']]})
        if c:
            make_pass(self.path('C'), [{'id': 'c', 'page': 'c'}], STARTS, {'c': [[3, 'd']]})

    def test_settle_two_reads_and_the_pages_left_open(self):
        self.passes()
        text = self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'), '--out', self.path('s.json'),
                             '--items-out', self.path('open.json')])
        got = load(self.path('s.json'))
        self.assertEqual(got['starts'], {'a': [[1, 'd']], 'b': []})
        self.assertEqual(got['open'], ['c'])
        self.assertEqual(load(self.path('open.json'))['items'], [{'id': 'c', 'page': 'c'}])
        self.assertIn('pages 3, same lines 2, differ 1', text)

    def test_settle_with_the_third_read(self):
        self.passes(c=True)
        self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'), '--c', self.path('C'),
                      '--out', self.path('s.json')])
        got = load(self.path('s.json'))
        self.assertEqual(got['starts']['c'], [[3, 'n']])     # line 3; the mark one line off is its reader's vote; one of three dated
        self.assertEqual(got['open'], [])

    def test_settle_refusals(self):
        self.passes()
        make_pass(self.path('C'), [{'id': 'b', 'page': 'b'}], STARTS, {'b': []})
        with self.assertRaises(SystemExit):                    # the third read must be the open pages
            self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'), '--c', self.path('C'),
                          '--out', self.path('s.json')])
        make_pass(self.path('B2'), self.items, STARTS, None)
        with self.assertRaises(SystemExit):                    # a pass not answered
            self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B2'), '--out', self.path('s.json')])
        with self.assertRaises(SystemExit):
            self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'),
                          '--out', os.path.join(self.path('A'), 'batches.json')])

    def fixture_update(self):
        pages = self.path('pages.jsonl')
        with open(pages, 'w', encoding='utf-8') as f:
            for p, t in (('a', 'Monday\nRain.'), ('b', 'more rain\n\nLater'), ('c', 'x\nTuesday\nSun.')):
                f.write(json.dumps({'id': p, 'date': '2001-01-01', 'visibility': 'timeline', 'text': t,
                                    'clean': t}) + '\n')
        order = self.path('order.jsonl')
        with open(order, 'w', encoding='utf-8') as f:
            for n, p in enumerate('abc'):
                f.write(json.dumps({'id': p, 'ts': '2001-01-01T10:0%d:00.000' % n}) + '\n')
        return pages, order

    def update_inputs(self, sha=None, order_sha=None):
        pages, order = self.fixture_update()
        sha = sha or sha256_file(pages)
        order_sha = order_sha or sha256_file(order)
        write(self.path('old-s.json'), {'starts': {'a': [[1, 'd']], 'b': [[1, 'n']], 'c': []}})
        write(self.path('old-b.json'), {'breaks': ['b']})
        for name, b_answer in (('TA', 'C'), ('TB', 'G')):
            make_pass(self.path(name), [{'id': p, 'page': p} for p in 'bc'], TRANS,
                      {'b': {'answer': b_answer, 'unsure': False, 'flags': []},
                       'c': {'answer': 'G', 'unsure': False, 'flags': []}}, pages_sha256=sha, order_sha256=order_sha)
        argv = ['update', '--settled', self.path('s.json'), '--trans-a', self.path('TA'), '--trans-b', self.path('TB'),
                '--old-starts', self.path('old-s.json'), '--old-breaks', self.path('old-b.json'), '--order', order,
                '--pages', pages, '--starts-out', self.path('starts.json'), '--breaks-out', self.path('breaks.json')]
        return pages, sha, argv

    def test_update_refuses_starts_settled_on_other_pages_or_on_a_blank_line(self):
        pages, sha, argv = self.update_inputs()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': 'other'})
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv)
        self.assertIn('pages', str(cm.exception))
        write(self.path('s.json'), {'starts': {'b': [[2, 'd']], 'c': []}, 'open': [], 'pages_sha256': sha})
        with self.assertRaises(SystemExit) as cm:              # line 2 of page b is blank
            self.run_cmd(argv)
        self.assertIn('blank', str(cm.exception))
        write(self.path('s.json'), {'starts': {'b': [[3, 'd']], 'c': []}, 'open': [], 'pages_sha256': sha})
        self.run_cmd(argv)

    def test_update_refuses_transitions_read_in_another_page_order(self):
        pages, sha, argv = self.update_inputs(order_sha='an order before a correction')
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': sha})
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv)
        self.assertIn('order', str(cm.exception))
        pages, sha, argv = self.update_inputs()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': sha,
                                    'order_sha256': 'an order before a correction'})
        with self.assertRaises(SystemExit):                     # starts marked with context of another order
            self.run_cmd(argv)

    def test_update_reads_the_order_once_for_its_hash_and_its_pages(self):
        pages, sha, argv = self.update_inputs()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': sha})
        order = argv[argv.index('--order') + 1]
        with open(order, 'rb') as f:
            later = f.read() + json.dumps({'id': 'z', 'ts': '2001-01-01T11:00:00.000'}).encode() + b'\n'
        with replaced_on_second_open(order, later):          # an export replaces the order meanwhile
            self.run_cmd(argv)
        self.assertEqual(sorted(load(self.path('starts.json'))['starts']), ['a', 'b', 'c'])

    def test_update_refuses_a_transition_read_on_part_of_a_page(self):
        pages, sha, argv = self.update_inputs()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': sha})
        for name in ('TA', 'TB'):
            doc = load(os.path.join(self.path(name), 'batches.json'))
            doc['items']['b'].update({'from': 1, 'to': 1})          # only line 1 of page b was shown
            write(os.path.join(self.path(name), 'batches.json'), doc)
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv)
        self.assertIn('whole page', str(cm.exception))

    def test_update_refuses_two_outputs_that_are_one_file(self):
        pages, sha, argv = self.update_inputs()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [], 'pages_sha256': sha})
        same = os.path.join(self.tmp.name, '.', 'starts.json')
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv[:-1] + [same])
        self.assertIn('same file', str(cm.exception))

    def test_settle_refuses_passes_of_other_pages_and_one_pass_twice(self):
        make_pass(self.path('A'), self.items, STARTS, {'a': [], 'b': [], 'c': []}, pages_sha256='one')
        make_pass(self.path('B'), self.items, STARTS, {'a': [], 'b': [], 'c': []}, pages_sha256='two')
        with self.assertRaises(SystemExit):
            self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'), '--out', self.path('s.json')])
        with self.assertRaises(SystemExit):
            self.run_cmd(['settle', '--a', self.path('A'), '--b', os.path.join(self.path('A'), ''),
                          '--out', self.path('s.json')])
        make_pass(self.path('B'), self.items, STARTS, {'a': [], 'b': [], 'c': []}, pages_sha256='one')
        with self.assertRaises(SystemExit):                      # never into a pass it reads
            self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'),
                          '--out', os.path.join(self.path('A'), 'answers', 'A01-01.json')])
        self.run_cmd(['settle', '--a', self.path('A'), '--b', self.path('B'), '--out', self.path('s.json')])
        self.assertEqual(load(self.path('s.json'))['pages_sha256'], 'one')

    def test_update_takes_breaks_both_transition_readers_give_and_keeps_old_pages(self):
        pages, order = self.fixture_update()
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[2, 'd']]}, 'open': [],
                                    'pages_sha256': sha256_file(pages)})
        write(self.path('old-s.json'), {'starts': {'a': [[1, 'd']], 'b': [[1, 'n']], 'c': []}})
        write(self.path('old-b.json'), {'breaks': ['b']})
        make_pass(self.path('TA'), [{'id': p, 'page': p} for p in 'bc'], TRANS,
                  {'b': {'answer': 'C', 'unsure': False, 'flags': []}, 'c': {'answer': 'G', 'unsure': False, 'flags': []}},
                  pages_sha256=sha256_file(pages), order_sha256=sha256_file(order))
        make_pass(self.path('TB'), [{'id': p, 'page': p} for p in 'bc'], TRANS,
                  {'b': {'answer': 'G', 'unsure': False, 'flags': []}, 'c': {'answer': 'G', 'unsure': False, 'flags': []}},
                  pages_sha256=sha256_file(pages), order_sha256=sha256_file(order))
        argv = ['update', '--settled', self.path('s.json'), '--trans-a', self.path('TA'), '--trans-b', self.path('TB'),
                '--old-starts', self.path('old-s.json'), '--old-breaks', self.path('old-b.json'), '--order', order,
                '--pages', pages, '--starts-out', self.path('starts.json'), '--breaks-out', self.path('breaks.json')]
        text = self.run_cmd(argv)
        self.assertEqual(load(self.path('starts.json'))['starts'], {'a': [[1, 'd']], 'b': [], 'c': [[2, 'd']]})
        self.assertEqual(load(self.path('breaks.json'))['breaks'], ['c'])   # b was read again: its old break goes
        self.assertIn('breaks 1', text)
        write(self.path('s.json'), {'starts': {'b': [], 'c': [[9, 'd']]}, 'open': [], 'pages_sha256': sha256_file(pages)})
        with self.assertRaises(SystemExit) as cm:                           # a mark outside its page
            self.run_cmd(argv)
        self.assertIn('outside', str(cm.exception))
        write(self.path('s.json'), {'starts': {'b': []}, 'open': ['c'], 'pages_sha256': sha256_file(pages)})
        with self.assertRaises(SystemExit):                                 # pages still open
            self.run_cmd(argv)


if __name__ == '__main__':
    unittest.main()
