import hashlib
import json
import os
import stat
import subprocess
import tempfile
import unittest
from unittest import mock

import entries as en


def ts(minute, second=0, day=1, ms=0):
    return '2020-01-%02dT10:%02d:%02d.%03d' % (day, minute, second, ms)


def cp(returncode=0, stdout='', stderr=''):
    return subprocess.CompletedProcess([], returncode, stdout, stderr)


def read_json(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def read_bytes(path):
    with open(path, 'rb') as f:
        return f.read()


def printed(so):
    return ''.join(c.args[0] for c in so.write.call_args_list)


class ParseOrder(unittest.TestCase):
    def test_rows(self):
        rows = en.parse_order_rows('b|%s\r\na|%s\n\n' % (ts(1), ts(0)))
        self.assertEqual(rows, [('b', ts(1)), ('a', ts(0))])

    def test_errors_name_the_line_only(self):
        for bad, word in (('no-separator', 'not <id>'), ('|' + ts(0), 'not <id>'), ('a|2020-01-01', 'time is not'),
                          ('a|secret words', 'time is not')):
            with self.assertRaises(ValueError) as cm:
                en.parse_order_rows('x|%s\n%s\n' % (ts(0), bad))
            self.assertIn('line 2', str(cm.exception))
            self.assertIn(word, str(cm.exception))
            self.assertNotIn('secret', str(cm.exception))

    def test_duplicate_and_empty(self):
        with self.assertRaises(ValueError) as cm:
            en.parse_order_rows('a|%s\na|%s\n' % (ts(0), ts(1)))
        self.assertIn('duplicate', str(cm.exception))
        with self.assertRaises(ValueError) as cm:
            en.parse_order_rows('\n')
        self.assertIn('zero rows', str(cm.exception))


class Group(unittest.TestCase):
    def test_sorted_by_time_then_id(self):
        rows = [('c', ts(2)), ('b', ts(1)), ('a', ts(1)), ('d', ts(0))]
        self.assertEqual([i for i, _ in en.sort_order(rows)], ['d', 'a', 'b', 'c'])

    def test_milliseconds_decide_the_order(self):
        rows = [('a', ts(0, 5, ms=900)), ('b', ts(0, 5, ms=100))]
        self.assertEqual([i for i, _ in en.sort_order(rows)], ['b', 'a'])

    def test_gap_at_the_cut_stays_and_above_it_splits(self):
        rows = [('a', ts(0)), ('b', ts(10)), ('c', ts(20, 1))]  # gaps: 600s, 601s
        got = en.group(rows, 600)
        self.assertEqual([e['pages'] for e in got], [['a', 'b'], ['c']])
        self.assertEqual([e['id'] for e in got], ['a', 'c'])
        self.assertEqual([e['start'] for e in got], [ts(0), ts(20, 1)])

    def test_every_page_in_exactly_one_entry(self):
        rows = [('p%02d' % i, ts(i * 7 % 50, day=1 + i % 3)) for i in range(40)]
        got = en.group(rows, 60)
        flat = [p for e in got for p in e['pages']]
        self.assertEqual(sorted(flat), sorted(i for i, _ in rows))
        self.assertEqual(len(flat), len(set(flat)))
        for e in got:
            self.assertEqual(e['id'], e['pages'][0])

    def test_days_apart_never_join(self):
        rows = [('a', ts(0, day=1)), ('b', ts(0, day=2))]
        self.assertEqual(len(en.group(rows, 3600)), 2)

    def test_zero_gap_and_single_page(self):
        self.assertEqual(en.group([('a', ts(0))], 0), [{'id': 'a', 'start': ts(0), 'pages': ['a']}])
        self.assertEqual([e['pages'] for e in en.group([('b', ts(0)), ('a', ts(0))], 0)], [['a', 'b']])

    def test_negative_and_non_finite_gap_refused(self):
        for bad in (-1, float('nan'), float('inf')):
            with self.assertRaises(ValueError):
                en.group([('a', ts(0))], bad)

    def test_size_counts_and_near_threshold(self):
        got = [{'pages': ['x'] * n} for n in (1, 1, 2, 3, 4, 9, 10, 25)]
        self.assertEqual(en.size_counts(got), {'1': 2, '2-3': 2, '4-9': 2, '10+': 2})
        rows = [('a', ts(0)), ('b', ts(1)), ('c', ts(7)), ('d', ts(22)), ('e', ts(59))]  # gaps 60, 360, 900, 2220
        self.assertEqual(en.near_threshold(rows, 600), (1, 1))


class Files(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.order = os.path.join(self.tmp.name, 'page-order.jsonl')
        self.out = os.path.join(self.tmp.name, 'entries.json')

    def write_order(self, rows):
        with open(self.order, 'w', encoding='utf-8') as f:
            for i, t in rows:
                f.write(json.dumps({'id': i, 'ts': t}) + '\n')

    def test_export_writes_order_and_prints_counts_only(self):
        stdout = 'b|%s\na|%s\n' % (ts(1), ts(0))
        with mock.patch('entries.subprocess.run', return_value=cp(0, stdout)) as run, mock.patch('sys.stdout') as so:
            en.main(['export-order', '--out', self.order])
        self.assertIn('pages: 2', printed(so))
        cmd = run.call_args.args[0]
        self.assertEqual(cmd[:6], ['docker', 'exec', 'immich_postgres', 'psql', '-U', 'postgres'])
        self.assertFalse(run.call_args.kwargs.get('shell'))
        self.assertEqual(stat.S_IMODE(os.stat(self.order).st_mode), 0o600)
        rows, sha = en.load_order(self.order)
        self.assertEqual(rows, [('b', ts(1)), ('a', ts(0))])
        with open(self.order, 'rb') as f:
            self.assertEqual(sha, hashlib.sha256(f.read()).hexdigest())

    def test_export_failure_hides_stderr_and_writes_nothing(self):
        with mock.patch('entries.subprocess.run', return_value=cp(2, '', 'ERROR: secret-words')):
            with self.assertRaises(SystemExit) as cm:
                en.main(['export-order', '--out', self.order])
        self.assertIn('exit 2', str(cm.exception))
        self.assertNotIn('secret', str(cm.exception))
        self.assertFalse(os.path.exists(self.order))
        with mock.patch('entries.subprocess.run', return_value=cp(0, 'a|not a time\n')):
            with self.assertRaises(SystemExit):
                en.main(['export-order', '--out', self.order])
        self.assertFalse(os.path.exists(self.order))

    def test_export_refuses_inside_git_worktree(self):
        os.mkdir(os.path.join(self.tmp.name, '.git'))
        with mock.patch('entries.subprocess.run') as run:
            with self.assertRaises(SystemExit) as cm:
                en.main(['export-order', '--out', self.order])
        self.assertIn('git work tree', str(cm.exception))
        run.assert_not_called()

    def test_load_order_errors(self):
        for bad in ('not json', json.dumps({'id': 'a'}), json.dumps({'id': 1, 'ts': ts(0)}),
                    json.dumps({'id': 'a', 'ts': 'yesterday'}), json.dumps({'id': '  ', 'ts': ts(0)})):
            with open(self.order, 'w', encoding='utf-8') as f:
                f.write(json.dumps({'id': 'x', 'ts': ts(0)}) + '\n' + bad + '\n')
            with self.assertRaises(ValueError) as cm:
                en.load_order(self.order)
            self.assertIn('line 2', str(cm.exception))
        self.write_order([('a', ts(0)), ('a', ts(1))])
        with self.assertRaises(ValueError) as cm:
            en.load_order(self.order)
        self.assertIn('duplicate', str(cm.exception))
        open(self.order, 'w').close()
        with self.assertRaises(ValueError):
            en.load_order(self.order)

    def test_group_command(self):
        self.write_order([('c', ts(30)), ('a', ts(0)), ('b', ts(1))])
        with mock.patch('sys.stdout') as so:
            en.main(['group', '--order', self.order, '--out', self.out, '--max-gap-seconds', '120'])
        text = printed(so)
        self.assertIn('pages: 3', text)
        self.assertIn('entries: 2', text)
        self.assertNotIn('order pages not in', text)
        got = read_json(self.out)
        self.assertEqual(got['version'], 1)
        self.assertEqual(got['max_gap_seconds'], 120)
        self.assertEqual(got['pages'], 3)
        with open(self.order, 'rb') as f:
            self.assertEqual(got['order_sha256'], hashlib.sha256(f.read()).hexdigest())
        self.assertEqual([e['pages'] for e in got['entries']], [['a', 'b'], ['c']])
        self.assertNotIn('not_in_pages', got)
        self.assertEqual(stat.S_IMODE(os.stat(self.out).st_mode), 0o600)

    def test_group_reconciles_with_pages_file(self):
        self.write_order([('a', ts(0)), ('b', ts(1)), ('new', ts(2))])
        pages = os.path.join(self.tmp.name, 'pages.jsonl')
        with open(pages, 'w', encoding='utf-8') as f:
            for i in ('a', 'b', 'gone'):
                f.write(json.dumps({'id': i, 'date': '2020-01-01', 'visibility': 'timeline',
                                    'text': 'alpha beta', 'clean': 'alpha beta'}) + '\n')
        with mock.patch('sys.stdout') as so:
            en.main(['group', '--order', self.order, '--out', self.out, '--pages', pages])
        text = printed(so)
        self.assertIn('order pages not in --pages: 1', text)
        self.assertIn('--pages pages without order: 1', text)
        self.assertNotIn('alpha', text)
        got = read_json(self.out)
        self.assertEqual(got['not_in_pages'], ['new'])
        self.assertEqual(got['pages_without_order'], ['gone'])
        self.assertEqual([e['pages'] for e in got['entries']], [['a', 'b', 'new']])

    def test_group_tolerates_page_text_the_page_loader_refuses(self):
        self.write_order([('a', ts(0)), ('b', ts(1))])
        pages = os.path.join(self.tmp.name, 'pages.jsonl')
        with open(pages, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'id': 'a', 'text': '   '}) + '\n' + json.dumps({'id': 'b'}) + '\n')
        with mock.patch('sys.stdout'):
            en.main(['group', '--order', self.order, '--out', self.out, '--pages', pages])
        got = read_json(self.out)
        self.assertEqual((got['not_in_pages'], got['pages_without_order']), ([], []))
        for bad in ('not json', json.dumps({'id': ''}), json.dumps({'id': 'a'}) + '\n' + json.dumps({'id': 'a'})):
            with open(pages, 'w', encoding='utf-8') as f:
                f.write(bad + '\n')
            with self.assertRaises(SystemExit):
                en.main(['group', '--order', self.order, '--out', self.out, '--pages', pages])

    def test_group_refuses_output_that_is_an_input(self):
        self.write_order([('a', ts(0))])
        before = read_bytes(self.order)
        pages = os.path.join(self.tmp.name, 'pages.jsonl')
        with open(pages, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'id': 'a'}) + '\n')
        for out in (self.order, pages, os.path.join(self.tmp.name, '.', 'page-order.jsonl')):
            with self.assertRaises(SystemExit) as cm:
                en.main(['group', '--order', self.order, '--out', out, '--pages', pages])
            self.assertIn('also an input', str(cm.exception))
        self.assertEqual(read_bytes(self.order), before)

    def test_fractional_cut_is_printed_as_given(self):
        self.write_order([('a', ts(0)), ('b', ts(0, ms=250)), ('c', ts(0, ms=600))])
        with mock.patch('sys.stdout') as so:
            en.main(['group', '--order', self.order, '--out', self.out, '--max-gap-seconds', '0.25'])
        self.assertIn('cut of 0.25s', printed(so))
        self.assertEqual([e['pages'] for e in read_json(self.out)['entries']], [['a', 'b'], ['c']])

    def test_group_refuses_bad_input_and_unsafe_output(self):
        self.write_order([('a', ts(0))])
        for bad in ('-5', 'nan', 'inf'):
            with self.assertRaises(SystemExit):
                en.main(['group', '--order', self.order, '--out', self.out, '--max-gap-seconds', bad])
            self.assertFalse(os.path.exists(self.out))
        os.symlink(os.path.join(self.tmp.name, 'elsewhere.json'), self.out)
        with self.assertRaises(SystemExit) as cm:
            en.main(['group', '--order', self.order, '--out', self.out])
        self.assertIn('symbolic link', str(cm.exception))


if __name__ == '__main__':
    unittest.main()
