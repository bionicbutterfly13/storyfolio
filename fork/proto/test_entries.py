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


def lines(n, tag):
    return '\n'.join('%s line %d' % (tag, k) for k in range(1, n + 1))


class Spans(unittest.TestCase):
    COUNTS = {'a': 5, 'b': 4, 'c': 3, 'd': 6}
    ORDER = ['a', 'b', 'c', 'd']

    def build(self, starts, breaks=()):
        return en.build_spans(self.ORDER, self.COUNTS, starts, breaks)

    def parts(self, spans):
        return [(s['id'], s['kind'], [(p['page'], p['from'], p['to']) for p in s['parts']]) for s in spans]

    def assert_covers_every_line_once(self, spans):
        seen = {}
        for s in spans:
            for p in s['parts']:
                self.assertLessEqual(p['from'], p['to'])
                for k in range(p['from'], p['to'] + 1):
                    self.assertNotIn((p['page'], k), seen)
                    seen[(p['page'], k)] = s['id']
        self.assertEqual(set(seen), {(page, k) for page, n in self.COUNTS.items() for k in range(1, n + 1)})

    def test_span_runs_across_page_breaks_to_the_line_before_the_next_start(self):
        spans = self.build({'a': [(1, 'd')], 'b': [(3, 'd')], 'c': [], 'd': [(2, 'n'), (5, 'd')]})
        self.assertEqual(self.parts(spans), [
            ('a:1', 'd', [('a', 1, 5), ('b', 1, 2)]),
            ('b:3', 'd', [('b', 3, 4), ('c', 1, 3), ('d', 1, 1)]),
            ('d:2', 'n', [('d', 2, 4)]),
            ('d:5', 'd', [('d', 5, 6)]),
        ])
        self.assert_covers_every_line_once(spans)

    def test_first_page_without_a_top_start_opens_an_open_span(self):
        spans = self.build({'a': [(3, 'd')], 'b': [], 'c': [], 'd': []})
        self.assertEqual(self.parts(spans)[0], ('a:1', 'open', [('a', 1, 2)]))
        self.assertEqual(self.parts(spans)[1], ('a:3', 'd', [('a', 3, 5), ('b', 1, 4), ('c', 1, 3), ('d', 1, 6)]))
        self.assert_covers_every_line_once(spans)

    def test_no_marks_at_all_is_one_open_span(self):
        spans = self.build({i: [] for i in self.ORDER})
        self.assertEqual(len(spans), 1)
        self.assertEqual(spans[0]['kind'], 'open')
        self.assert_covers_every_line_once(spans)

    def test_break_closes_the_span_and_opens_an_orphan(self):
        spans = self.build({'a': [(1, 'd')], 'b': [], 'c': [(2, 'd')], 'd': []}, breaks={'b', 'c'})
        self.assertEqual(self.parts(spans), [
            ('a:1', 'd', [('a', 1, 5)]),
            ('b:1', 'orphan', [('b', 1, 4)]),
            ('c:1', 'orphan', [('c', 1, 1)]),
            ('c:2', 'd', [('c', 2, 3), ('d', 1, 6)]),
        ])
        self.assert_covers_every_line_once(spans)

    def test_break_on_a_page_that_starts_with_a_mark_needs_no_orphan(self):
        spans = self.build({'a': [(1, 'd')], 'b': [(1, 'n')], 'c': [], 'd': []}, breaks={'b'})
        self.assertEqual([s['id'] for s in spans], ['a:1', 'b:1'])
        self.assertEqual([s['kind'] for s in spans], ['d', 'n'])

    def test_break_on_the_first_page_changes_nothing(self):
        self.assertEqual(self.build({i: [] for i in self.ORDER}, breaks={'a'}),
                         self.build({i: [] for i in self.ORDER}))

    def test_refuses_missing_pages_marks_beyond_the_page_and_unknown_breaks(self):
        full = {i: [] for i in self.ORDER}
        with self.assertRaises(ValueError) as cm:
            self.build({'a': []})
        self.assertIn('3 ordered page(s) missing from the starts', str(cm.exception))
        with self.assertRaises(ValueError):
            en.build_spans(self.ORDER, {'a': 5}, full)
        with self.assertRaises(ValueError) as cm:
            self.build(dict(full, b=[(5, 'd')]))
        self.assertIn('beyond the last line', str(cm.exception))
        with self.assertRaises(ValueError):
            self.build(full, breaks={'zzz'})
        with self.assertRaises(ValueError) as cm:  # known to the page file, but not an ordered page
            en.build_spans(['a', 'b'], self.COUNTS, full, {'d'})
        self.assertIn('not among the ordered pages', str(cm.exception))

    def test_span_text_refuses_text_the_spans_do_not_fit(self):
        span = {'id': 'a:1', 'kind': 'd', 'parts': [{'page': 'a', 'from': 1, 'to': 5}]}
        self.assertEqual(en.span_text(span, {'a': lines(5, 'a')}), lines(5, 'a'))
        for texts in ({'a': lines(4, 'a')}, {'b': lines(5, 'b')}):
            with self.assertRaises(ValueError):
                en.span_text(span, texts)
        for part in ({'page': 'a', 'from': 0, 'to': 2}, {'page': 'a', 'from': 4, 'to': 3}, {'page': 'a', 'from': 6, 'to': 7}):
            with self.assertRaises(ValueError):
                en.span_text({'id': 'x', 'kind': 'd', 'parts': [part]}, {'a': lines(5, 'a')})

    def test_span_text_joins_the_lines_of_its_parts(self):
        texts = {i: lines(n, i) for i, n in self.COUNTS.items()}
        spans = self.build({'a': [(1, 'd')], 'b': [(3, 'd')], 'c': [], 'd': []})
        self.assertEqual(en.span_text(spans[0], texts),
                         '\n'.join(['a line %d' % k for k in range(1, 6)] + ['b line 1', 'b line 2']))
        whole = '\n'.join(en.span_text(s, texts) for s in spans)
        self.assertEqual(whole, '\n'.join(texts[i] for i in self.ORDER))

    def test_page_lines_split_on_newline_only(self):
        self.assertEqual(en.page_lines('one\u2028still one\rsame\n\nthree'), ['one\u2028still one\rsame', '', 'three'])


class SpanFiles(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = self.tmp.name
        self.order, self.pages = os.path.join(d, 'page-order.jsonl'), os.path.join(d, 'pages.jsonl')
        self.starts, self.breaks, self.out = (os.path.join(d, n) for n in ('starts.json', 'breaks.json', 'spans.json'))
        with open(self.order, 'w', encoding='utf-8') as f:
            for i, t in (('b', ts(1)), ('a', ts(0)), ('c', ts(30))):
                f.write(json.dumps({'id': i, 'ts': t}) + '\n')
        with open(self.pages, 'w', encoding='utf-8') as f:
            for i, n in (('a', 3), ('b', 2), ('c', 4)):
                f.write(json.dumps({'id': i, 'text': lines(n, 'secret-' + i)}) + '\n')
        self.write(self.starts, {'starts': {'a': [[1, 'd']], 'b': [], 'c': [[2, 'n']]}})

    def write(self, path, obj):
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(obj, f)

    def run_spans(self, *extra):
        with mock.patch('sys.stdout') as so:
            en.main(['spans', '--order', self.order, '--pages', self.pages, '--starts', self.starts,
                     '--out', self.out] + list(extra))
        return printed(so)

    def test_command_writes_spans_and_prints_counts_only(self):
        text = self.run_spans()
        self.assertIn('pages: 3', text)
        self.assertIn('spans: 2 (d: 1, n: 1)', text)
        self.assertIn('spans over more than one page: 1', text)
        self.assertIn('pages holding lines of more than one span: 1', text)
        self.assertNotIn('secret', text)
        got = read_json(self.out)
        self.assertEqual(got['version'], 1)
        self.assertEqual(got['pages'], 3)
        self.assertEqual(got['breaks'], 0)
        self.assertEqual(got['order_sha256'], hashlib.sha256(read_bytes(self.order)).hexdigest())
        self.assertEqual([s['id'] for s in got['spans']], ['a:1', 'c:2'])
        self.assertEqual(got['spans'][0]['parts'], [{'page': 'a', 'from': 1, 'to': 3}, {'page': 'b', 'from': 1, 'to': 2},
                                                    {'page': 'c', 'from': 1, 'to': 1}])
        self.assertNotIn('secret', json.dumps(got))
        self.assertEqual(stat.S_IMODE(os.stat(self.out).st_mode), 0o600)

    def test_breaks_file(self):
        self.write(self.breaks, {'breaks': ['c']})
        text = self.run_spans('--breaks', self.breaks)
        self.assertIn('spans: 3 (d: 1, n: 1, orphan: 1)', text)
        got = read_json(self.out)
        self.assertEqual(got['breaks'], 1)
        self.assertEqual([s['id'] for s in got['spans']], ['a:1', 'c:1', 'c:2'])

    def test_bad_starts_files(self):
        for bad in ({'nope': {}}, {'starts': []}, {'starts': {'a': 'x'}}, {'starts': {'a': [[1]]}},
                    {'starts': {'a': [[1, 'x']]}}, {'starts': {'a': [['1', 'd']]}}, {'starts': {'a': [[True, 'd']]}},
                    {'starts': {'a': [[0, 'd']]}}, {'starts': {'a': [[2, 'd'], [2, 'n']]}},
                    {'starts': {'a': [[1, 'd']], 'b': []}}, {'starts': {'a': [[9, 'd']], 'b': [], 'c': []}}):
            self.write(self.starts, bad)
            with self.assertRaises(SystemExit):
                self.run_spans()
            self.assertFalse(os.path.exists(self.out))
        for raw in ('not json', '{"starts": {"a": [[1, "d"]], "b": [], "c": [], "a": []}}',
                    '{"starts": {"a": [], "b": [], "c": []}, "starts": {"a": [], "b": [], "c": []}}'):
            with open(self.starts, 'w') as f:
                f.write(raw)
            with self.assertRaises(SystemExit):
                self.run_spans()
            self.assertFalse(os.path.exists(self.out))

    def test_bad_breaks_and_pages_files(self):
        for bad in ({'breaks': 'c'}, {'breaks': [1]}, {'x': []}, {'breaks': ['unknown']}):
            self.write(self.breaks, bad)
            with self.assertRaises(SystemExit):
                self.run_spans('--breaks', self.breaks)
        with open(self.pages, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'id': 'a', 'text': 'x'}) + '\n' + json.dumps({'id': 'a', 'text': 'y'}) + '\n')
        with self.assertRaises(SystemExit):
            self.run_spans()
        with open(self.pages, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'id': 'a'}) + '\n')
        with self.assertRaises(SystemExit):
            self.run_spans()

    def test_refuses_output_that_is_an_input_or_inside_a_git_worktree(self):
        before = read_bytes(self.starts)
        for out in (self.starts, self.pages, self.order):
            with self.assertRaises(SystemExit) as cm:
                en.main(['spans', '--order', self.order, '--pages', self.pages, '--starts', self.starts, '--out', out])
            self.assertIn('also an input', str(cm.exception))
        self.assertEqual(read_bytes(self.starts), before)
        link = os.path.join(self.tmp.name, 'other-name.json')
        os.link(self.starts, link)  # the same file under another name, as a differently cased path would be
        with self.assertRaises(SystemExit) as cm:
            en.main(['spans', '--order', self.order, '--pages', self.pages, '--starts', self.starts, '--out', link])
        self.assertIn('also an input', str(cm.exception))
        self.assertEqual(read_bytes(self.starts), before)
        os.mkdir(os.path.join(self.tmp.name, '.git'))
        with self.assertRaises(SystemExit) as cm:
            self.run_spans()
        self.assertIn('git work tree', str(cm.exception))



class Transitions(unittest.TestCase):
    ENTRIES = [{'id': 'a', 'pages': ['a', 'b']}, {'id': 'c', 'pages': ['c', 'd']}]

    @staticmethod
    def ans(code, *flags):
        return {'answer': code, 'unsure': False, 'flags': list(flags)}

    def test_answers_against_the_grouping(self):
        got = {'a': self.ans('S'), 'b': self.ans('C'), 'c': self.ans('C', 'm'), 'd': self.ans('G')}
        table, differ, flagged = en.transitions(self.ENTRIES, got, {'inside': 'C', 'boundary': 'S'})
        self.assertEqual(table, {'inside': {'C': 1, 'G': 1}, 'boundary': {'C': 1}})
        self.assertEqual([d['page'] for d in differ], ['c', 'd'])     # the first page has no page before it
        self.assertEqual(differ[0], {'page': 'c', 'before': 'b', 'grouping': 'boundary', 'answer': 'C'})
        self.assertEqual(flagged, ['c'])

    def test_refusals(self):
        with self.assertRaises(ValueError):
            en.transitions(self.ENTRIES, {'x': self.ans('C')}, {'inside': 'C', 'boundary': 'S'})
        with self.assertRaises(ValueError):
            en.transitions(self.ENTRIES, {}, {'inside': 'C'})

    def test_command(self):
        import io
        from contextlib import redirect_stdout
        from test_batches import load, make_pass, write
        with tempfile.TemporaryDirectory() as d:
            ents = write(os.path.join(d, 'entries.json'), {'entries': self.ENTRIES, 'order_sha256': 'order-1'})
            spec = {'kind': 'choice', 'choices': ['C', 'S', 'G'], 'flags': ['m'], 'unsure': False}
            make_pass(os.path.join(d, 'T'), [{'id': p, 'page': p} for p in 'abcd'], spec,
                      {'a': self.ans('S'), 'b': self.ans('C'), 'c': self.ans('S'), 'd': self.ans('S')},
                      order_sha256='order-1')
            out = io.StringIO()
            with redirect_stdout(out):
                en.main(['transitions', '--entries', ents, '--pass', os.path.join(d, 'T'), '--expect',
                         'inside=C,boundary=S', '--out', os.path.join(d, 'differ.json')])
            self.assertEqual(load(os.path.join(d, 'differ.json'))['ids'], ['d'])
            self.assertIn('differ 1', out.getvalue())
            with self.assertRaises(SystemExit):
                en.main(['transitions', '--entries', ents, '--pass', os.path.join(d, 'T'), '--expect', 'inside',
                         '--out', os.path.join(d, 'x.json')])
            with self.assertRaises(SystemExit) as cm:               # never over a stored part of the pass it reads
                en.main(['transitions', '--entries', ents, '--pass', os.path.join(d, 'T'), '--expect',
                         'inside=C,boundary=S', '--out', os.path.join(d, 'T', 'answers', 'A01-01.json')])
            self.assertIn('T', str(cm.exception))
            self.assertEqual(load(os.path.join(d, 'T', 'answers', 'A01-01.json'))['part'], 1)

    def test_command_refuses_a_transition_read_on_part_of_a_page(self):
        import io
        from contextlib import redirect_stdout
        from test_batches import make_pass, write
        with tempfile.TemporaryDirectory() as d:
            ents = write(os.path.join(d, 'entries.json'), {'entries': self.ENTRIES, 'order_sha256': 'order-1'})
            spec = {'kind': 'choice', 'choices': ['C', 'S'], 'flags': [], 'unsure': False}
            items = [dict({'id': p, 'page': p}, **({'from': 1, 'to': 1} if p == 'c' else {})) for p in 'abcd']
            make_pass(os.path.join(d, 'T'), items, spec, {p: self.ans('C') for p in 'abcd'}, order_sha256='order-1')
            with self.assertRaises(SystemExit) as cm, redirect_stdout(io.StringIO()):
                en.main(['transitions', '--entries', ents, '--pass', os.path.join(d, 'T'), '--expect',
                         'inside=C,boundary=S'])
            self.assertIn('whole page', str(cm.exception))

    def test_command_refuses_a_pass_read_in_another_page_order(self):
        import io
        from contextlib import redirect_stdout
        from test_batches import make_pass, write
        with tempfile.TemporaryDirectory() as d:
            ents = write(os.path.join(d, 'entries.json'), {'entries': self.ENTRIES, 'order_sha256': 'order-2'})
            spec = {'kind': 'choice', 'choices': ['C', 'S'], 'flags': [], 'unsure': False}
            make_pass(os.path.join(d, 'T'), [{'id': p, 'page': p} for p in 'abcd'], spec,
                      {p: self.ans('C') for p in 'abcd'}, order_sha256='order-1')
            with self.assertRaises(SystemExit) as cm, redirect_stdout(io.StringIO()):
                en.main(['transitions', '--entries', ents, '--pass', os.path.join(d, 'T'), '--expect',
                         'inside=C,boundary=S'])
            self.assertIn('order', str(cm.exception))


if __name__ == '__main__':
    unittest.main()
