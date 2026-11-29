import contextlib
import io
import json
import os
import random
import re
import stat
import tempfile
import unittest
from unittest import mock

import passages as ps
import split_pages as sp

WS = ps.JS_WS
BLOCKS = '\n'.join([' '.join(['one'] * 14)] * 3) + '\n\n' + '\n'.join([' '.join(['two'] * 14)] * 3)


def sentence(word, count):
    return ' '.join([word] * count) + '.'


def wc(text):
    return len(sp.words_of(text))


class Split(unittest.TestCase):
    def test_empty_and_blank(self):
        for t in ('', '   \n ', '\x02', ' \x02 \x02\n', ' 　﻿'):
            self.assertEqual(ps.split_passages(t), [])

    def test_short_page_is_one_passage(self):
        page = 'The river was quiet. We walked home.'
        self.assertEqual(ps.split_passages(page), [ps.Passage(0, len(page), page)])

    def test_grouping_between_min_and_max(self):
        page = ' '.join([sentence('alpha', 12), sentence('beta', 15), sentence('gamma', 10),
                         sentence('delta', 20), sentence('omega', 14)])
        found = ps.split_passages(page)
        self.assertGreater(len(found), 1)
        for p in found:
            self.assertLessEqual(wc(p.text), 40)
            self.assertTrue(page[p.start:p.end].endswith('.'))
        for p in found[:-1]:
            self.assertGreaterEqual(wc(p.text), 25)
        self.assertEqual(' '.join(page[p.start:p.end] for p in found), page)

    def test_long_sentence_is_cut(self):
        found = ps.split_passages(sentence('word', 100))
        self.assertGreaterEqual(len(found), 3)
        self.assertTrue(all(wc(p.text) <= 40 for p in found))
        self.assertEqual(sum(wc(p.text) for p in found), 100)

    def test_blank_line_ends_sentence_single_break_does_not(self):
        # two blocks of three 14-word lines: a block is one 42-word sentence, cut into 21 + 21
        text = BLOCKS
        found = ps.split_passages(text)
        self.assertEqual([wc(p.text) for p in found], [21, 21, 21, 21])
        self.assertEqual([p.text.split()[0] for p in found], ['one', 'one', 'two', 'two'])
        self.assertNotIn('\n', found[1].text)

    def test_fixture_fails_if_every_single_newline_ended_a_sentence(self):
        for wrong in ('\n', 'x^'):  # every newline ends a sentence; no line rule at all
            with mock.patch.object(ps, '_BLANK_LINE', re.compile(wrong)):
                self.assertNotEqual([wc(p.text) for p in ps.split_passages(BLOCKS)], [21, 21, 21, 21])

    def test_blank_line_with_spaces_and_js_whitespace(self):
        text = 'a ' * 25 + '\n   \n' + 'b ' * 25
        found = ps.split_passages(text)
        self.assertEqual([p.text.split()[0] for p in found], ['a', 'b'])

    def test_barrier_separates_words(self):
        found = ps.split_passages('left\x02right and\x02\x02more.')
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].text, 'left right and more.')
        self.assertNotIn('\x02', found[0].text)

    def test_python_only_whitespace_is_not_a_separator(self):
        # U+001F and U+0085 split in Python's str.split() but are not JavaScript whitespace
        found = ps.split_passages('a\x1fb\x85c d')
        self.assertEqual(found[0].text, 'a\x1fb\x85c d')

    def test_closing_quotes_end_sentence(self):
        for end in ('."', '.)', '?\u201d', '!\u2019', '\u2026', '.\u201d)'):
            words = ps._words('one two%s three' % end)
            self.assertEqual([w[2] for w in words], [False, True, False])
        self.assertFalse(ps._words('one two, three')[1][2])

    def test_short_tail_is_merged(self):
        # 30 + 5: the 5-word tail merges into the 30-word passage (35 <= 55)
        found = ps.split_passages(sentence('a', 30) + ' ' + sentence('b', 5))
        self.assertEqual(len(found), 1)
        self.assertEqual(wc(found[0].text), 35)
        # tail of 10 words is not short enough to merge
        found = ps.split_passages(sentence('a', 30) + ' ' + sentence('b', 10))
        self.assertEqual([wc(p.text) for p in found], [30, 10])


class Config(unittest.TestCase):
    def test_default_equals_derived(self):
        self.assertEqual(ps.config_for(25, 40), ps.SplitConfig())

    def test_derived_values(self):
        c = ps.config_for(80, 120)
        self.assertEqual((c.chunk_words, c.merge_extra, c.tail_words), (96, 45, 32))

    def test_rejects_bad_sizes(self):
        for bad in ((0, 40), (-1, 40), (50, 40)):
            with self.assertRaises(ValueError):
                ps.config_for(*bad)

    def test_larger_config_respects_max(self):
        cfg = ps.config_for(80, 120)
        page = ' '.join(sentence('w%d' % i, 30 + i) for i in range(15))
        found = ps.split_passages(page, cfg)
        self.assertGreater(len(found), 1)
        for p in found:
            self.assertLessEqual(wc(p.text), 120 + cfg.merge_extra)
        for p in found[:-1]:
            self.assertGreaterEqual(wc(p.text), 80)


def random_page(rng):
    vocab = ['alpha', 'beta', 'gamma.', 'delta!', 'eps?', 'zeta…', 'eta."', 'theta.)', 'iota', 'kappa']
    seps = [' ', ' ', ' ', '  ', '\n', '\n\n', '\n \n', '\t', ' ', '\x02', ' \x02 ', '　']
    out = [rng.choice(seps) if rng.random() < 0.2 else '']
    for _ in range(rng.choice([0, 1, 5, 30, 80, 200, 400])):
        out.append(rng.choice(vocab) if rng.random() > 0.05 else rng.choice(['x' * 3, 'café', '\U0001f642']))
        out.append(rng.choice(seps))
    return ''.join(out)


class Property(unittest.TestCase):
    def test_random_pages(self):
        rng = random.Random(20240607)
        configs = [ps.SplitConfig(), ps.config_for(80, 120), ps.config_for(10, 15), ps.config_for(1, 1),
                   ps.config_for(5, 60)]
        for n in range(300):
            clean = random_page(rng)
            spaced = clean.replace('\x02', ' ')
            expected = sp.words_of(spaced)
            for cfg in configs:
                found = ps.split_passages(clean, cfg)
                limit = cfg.max_words + cfg.merge_extra
                joined = [w for p in found for w in sp.words_of(p.text)]
                self.assertEqual(joined, expected)
                self.assertTrue(sp.covers(clean, found))
                last_end = 0
                for p in found:
                    self.assertGreaterEqual(p.start, last_end)
                    self.assertLess(p.start, p.end)
                    last_end = p.end
                    self.assertNotIn('\x02', p.text)
                    self.assertEqual(p.text, ' '.join(sp.words_of(spaced[p.start:p.end])))
                    self.assertLessEqual(wc(p.text), limit)
                if not expected:
                    self.assertEqual(found, [])


class Cli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.pages = os.path.join(self.tmp.name, 'pages.jsonl')
        self.out = os.path.join(self.tmp.name, 'passages.jsonl')

    def write_pages(self, cleans):
        with open(self.pages, 'w') as f:
            for i, c in enumerate(cleans):
                f.write(json.dumps({'id': 'p%d' % i, 'date': '2020-01-01', 'visibility': 'timeline',
                                    'text': 'raw ' + c, 'clean': c}) + '\n')

    def run_cli(self, *extra):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            sp.main(['--pages', self.pages, '--out', self.out] + list(extra))
        return buf.getvalue()

    def test_run(self):
        secret = 'zebra'
        self.write_pages([sentence(secret, 30) + ' ' + sentence('yak', 30), '', 'short page here.'])
        printed = self.run_cli()
        self.assertEqual(stat.S_IMODE(os.stat(self.out).st_mode), 0o600)
        with open(self.out) as f:
            rows = [json.loads(line) for line in f]
        self.assertEqual(len(rows), 3)
        for r in rows:
            self.assertEqual(sorted(r), ['end', 'i', 'page_id', 'start', 'text'])
        self.assertEqual([(r['page_id'], r['i']) for r in rows], [('p0', 0), ('p0', 1), ('p2', 0)])
        self.assertIn('pages: 3', printed)
        self.assertIn('passages: 3', printed)
        self.assertIn('pages_without_passages: 1', printed)
        self.assertIn('words: 63', printed)
        self.assertIn('passage_words_max: 30', printed)
        self.assertIn('"max_words": 40', printed)
        self.assertNotIn(secret, printed)
        self.assertNotIn('short', printed)
        self.assertEqual(os.listdir(self.tmp.name).count('passages.jsonl'), 1)

    def test_report_counts_words_the_javascript_way(self):
        rows = [{'text': 'a\x1fb c'}]  # U+001F is not whitespace in JavaScript: 2 words, not 3
        got = dict(sp.report([], rows, [1], ps.SplitConfig()))
        self.assertEqual((got['passage_words_min'], got['passage_words_max']), (2, 2))

    def test_options(self):
        self.write_pages([sentence('a', 100)])
        printed = self.run_cli('--min-words', '80', '--max-words', '120')
        self.assertIn('passages: 1', printed)
        self.assertIn('"min_words": 80', printed)

    def test_bad_options(self):
        self.write_pages(['one two.'])
        with self.assertRaises(SystemExit):
            self.run_cli('--min-words', '50', '--max-words', '10')
        self.assertFalse(os.path.exists(self.out))

    def test_coverage_failure_writes_nothing(self):
        self.write_pages(['one two three.', 'four five.'])
        real = ps.split_passages
        ps.split_passages = lambda clean, config=ps.SplitConfig(): real(clean, config)[:0]
        try:
            with self.assertRaises(SystemExit) as cm:
                self.run_cli()
        finally:
            ps.split_passages = real
        self.assertIn('2 pages failed', str(cm.exception))
        self.assertFalse(os.path.exists(self.out))

    def test_refuses_git_worktree(self):
        self.write_pages(['one two.'])
        os.mkdir(os.path.join(self.tmp.name, 'repo'))
        open(os.path.join(self.tmp.name, 'repo', '.git'), 'w').close()
        self.out = os.path.join(self.tmp.name, 'repo', 'p.jsonl')
        with self.assertRaises(SystemExit):
            self.run_cli()


if __name__ == '__main__':
    unittest.main()
