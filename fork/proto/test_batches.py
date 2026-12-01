import builtins
import contextlib
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

import batches

# Made-up pages: p1..p6 in stored order, one minute apart; p4 is dated earlier than the others.
TEXTS = {
    'p1': 'Monday\nWe walked to the lake.\nIt rained.',
    'p2': 'and we came home wet.\n\nTuesday\nA quiet day.',
    'p3': 'Wednesday\nBaked bread with Ann.',
    'p4': 'Thursday\nThe car would not start.',
    'p5': 'Friday\nA letter came.\nLater\nWe read it twice.',
    'p6': 'Saturday\nRain again.',
}
DATES = {'p1': '2001-03-05', 'p2': '2001-03-05', 'p3': '2001-03-07', 'p4': '2000-12-01', 'p5': '2001-03-09',
         'p6': '2001-03-10'}
CHOICE = ['--format', 'choice', '--choices', 'C,S,G', '--flags', 'm']


def write(path, obj):
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f)
    return path


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


@contextlib.contextmanager
def replaced_on_second_open(path, new_bytes):
    """The file at `path` is replaced, as a later export replaces it, just before anything opens it a second time
    (through open(), whatever helper calls it). Yields how many times it was opened."""
    real_open = builtins.open
    target = os.path.realpath(path)
    count = [0]

    def watched(file, *a, **kw):
        if isinstance(file, (str, os.PathLike)) and os.path.realpath(file) == target:
            count[0] += 1
            if count[0] == 2:
                with real_open(target, 'wb') as f:
                    f.write(new_bytes)
        return real_open(file, *a, **kw)
    with mock.patch('builtins.open', side_effect=watched):
        yield count


def make_pass(folder, items, spec, given, prefix='A', pages_sha256='made-up-pages', order_sha256=None, headings=None):
    """A pass of one batch with one part holding `items`, answered with `given` ({item id: value}), built on the
    pages whose sha256 is `pages_sha256`."""
    full = [dict({'group': i['id'], 'answer': True}, **i) for i in items]
    doc = {'version': 1, 'prefix': prefix, 'format': spec,
           'show': {'before_chars': 0, 'before_page': False, 'after_chars': 0, 'line_numbers': False},
           'pages_sha256': pages_sha256, 'order_sha256': order_sha256, 'items_sha256': None,
           'items': {i['id']: i for i in full}, 'headings': headings or {}, 'batches': {prefix + '01': [[i['id'] for i in full]]}}
    os.makedirs(os.path.join(folder, 'answers'), exist_ok=True)
    write(os.path.join(folder, 'batches.json'), doc)
    if given is not None:
        write(os.path.join(folder, 'answers', prefix + '01-01.json'),
              {'batch': prefix + '01', 'part': 1, 'answers': given})
    return folder


def run(argv, stdin=None):
    out = io.StringIO()
    with redirect_stdout(out), mock.patch('sys.stdin', io.StringIO(stdin or '')):
        batches.main(argv)
    return out.getvalue()


class Fixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = self.tmp.name
        self.pages = os.path.join(d, 'pages.jsonl')
        with open(self.pages, 'w', encoding='utf-8') as f:
            for p, t in TEXTS.items():
                f.write(json.dumps({'id': p, 'date': DATES[p], 'visibility': 'timeline', 'text': t, 'clean': t}) + '\n')
        self.order = os.path.join(d, 'page-order.jsonl')
        with open(self.order, 'w', encoding='utf-8') as f:
            for n, p in enumerate(TEXTS):
                f.write(json.dumps({'id': p, 'ts': '2001-03-05T10:%02d:00.000' % n}) + '\n')
        self.pass_a = os.path.join(d, 'pass-a')

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def items(self, ids=None, **extra):
        return write(self.path('items.json'), {'items': [dict({'id': p, 'page': p}, **extra)
                                                         for p in (ids or list(TEXTS))]})

    def build(self, *more, items=None, pass_dir=None):
        return run(['build', '--items', items or self.items(), '--pages', self.pages, '--order', self.order,
                    '--pass', pass_dir or self.pass_a, '--prefix', 'A'] + list(more or CHOICE))


class GuardOutputs(Fixture):
    def test_outputs_inside_a_pass_equal_to_an_input_or_to_each_other_are_refused(self):
        make_pass(self.pass_a, [{'id': 'p1', 'page': 'p1'}], {'kind': 'starts'}, {'p1': []})
        stored = os.path.join(self.pass_a, 'answers', 'A01-01.json')
        out = self.path('out.json')
        for outs, inputs in (([stored], ()), ([os.path.join(self.pass_a, 'new.json')], ()), ([self.pages], [self.pages]),
                             ([out, os.path.join(self.tmp.name, '.', 'out.json')], ())):
            with self.assertRaises(SystemExit, msg=str(outs)):
                batches.guard_outputs(outs, inputs, passes=[self.pass_a])
        batches.guard_outputs([out, self.path('other.json')], [self.pages], passes=[self.pass_a])

    def test_outputs_that_differ_only_in_case_are_one_file(self):
        with self.assertRaises(SystemExit) as cm:
            batches.guard_outputs([self.path('Judging.json'), self.path('judging.json')])
        self.assertIn('same file', str(cm.exception))

    def test_a_pass_folder_with_glob_characters_is_read_literally(self):
        outside = self.path('external.json')
        write(outside, {'keep': True})
        odd = self.path('reader[1]')
        make_pass(odd, [{'id': 'p1', 'page': 'p1'}], {'kind': 'starts'}, None)
        os.symlink(outside, os.path.join(odd, 'answers', 'A01-01.json'))
        with self.assertRaises(SystemExit):
            batches.guard_outputs([outside], passes=[odd])

    def test_stored_answers_of_any_spelling_are_inputs(self):
        outside = self.path('external.json')
        write(outside, {'keep': True})
        make_pass(self.pass_a, [{'id': 'p1', 'page': 'p1'}], {'kind': 'starts'}, None)
        os.symlink(outside, os.path.join(self.pass_a, 'answers', 'A01-01.JSON'))
        with self.assertRaises(SystemExit):
            batches.guard_outputs([outside], passes=[self.pass_a])

    def test_no_output_inside_any_pass_whether_given_or_not(self):
        make_pass(self.pass_a, [{'id': 'p1', 'page': 'p1'}], {'kind': 'starts'}, {'p1': []})
        for out in (os.path.join(self.pass_a, 'batches.json'), os.path.join(self.pass_a, 'answers', 'new.json')):
            with self.assertRaises(SystemExit, msg=out):
                batches.guard_outputs([out])
        batches.guard_outputs([os.path.join(self.pass_a, 'report.json')])          # not the pass's own file
        with self.assertRaises(SystemExit):                                         # but never beside a pass it reads
            batches.guard_outputs([os.path.join(self.pass_a, 'report.json')], passes=[self.pass_a])
        batches.guard_outputs([os.path.join(self.pass_a, 'answers', 'A01-01.json')], own_pass=self.pass_a)

    def test_texts_and_their_hash_come_from_one_read(self):
        with open(self.pages, 'rb') as f:
            first = f.read()
        later = first + json.dumps({'id': 'p9', 'date': '2002-01-01', 'visibility': 'timeline', 'text': 'Late.',
                                    'clean': 'Late.'}).encode() + b'\n'
        with replaced_on_second_open(self.pages, later) as opened:
            texts, _, sha = batches.load_texts(self.pages)
        import hashlib
        self.assertEqual(opened[0], 1)
        self.assertEqual(sha, hashlib.sha256(first).hexdigest())
        self.assertNotIn('p9', texts)


class Cut(unittest.TestCase):
    def test_greedy_parts(self):
        groups = [[('a', 5, True)], [('b', 5, True)], [('c', 5, True)], [('d', 12, True)]]
        self.assertEqual(batches.cut(groups, 10), [['a', 'b'], ['c'], ['d']])

    def test_first_part_smaller(self):
        groups = [[(x, 5, True)] for x in 'abcd']
        self.assertEqual(batches.cut(groups, 10, first_part_chars=5), [['a'], ['b', 'c'], ['d']])

    def test_a_group_stays_whole_when_it_fits_else_starts_a_part(self):
        groups = [[('a', 4, True)], [('b', 4, True), ('c', 4, True)], [('d', 2, True)]]
        self.assertEqual(batches.cut(groups, 10), [['a'], ['b', 'c', 'd']])

    def test_a_long_group_is_cut_only_before_an_answer_item(self):
        groups = [[('x', 4, False), ('y', 4, False), ('a', 4, True), ('z', 4, False), ('b', 4, True)]]
        parts = batches.cut(groups, 10)
        self.assertEqual(parts, [['x', 'y', 'a', 'z'], ['b']])   # every part holds an item to answer

    def test_a_unit_is_an_item_to_answer_with_the_context_after_it(self):
        groups = [[('a1', 4, True), ('a2', 4, True), ('c', 4, False)]]
        self.assertEqual(batches.cut(groups, 8), [['a1'], ['a2', 'c']])

    def test_a_group_that_fits_a_part_is_never_cut(self):
        """Measured item by item, [p1, p2] shows the start of p3 after it and passes the cap; the whole group,
        where p3 follows, fits."""
        sizes = {('x',): 6, ('x', 'p1', 'p2', 'p3'): 16, ('p1',): 4, ('p1', 'p2'): 11, ('p1', 'p2', 'p3'): 10}
        groups = [[('x', 0, True)], [('p1', 0, True), ('p2', 0, True), ('p3', 0, True)]]
        parts = batches.cut(groups, 10, measure=lambda ids: sizes[tuple(ids)])
        self.assertEqual(parts, [['x'], ['p1', 'p2', 'p3']])

    def test_each_group_its_own_part(self):
        groups = [[('a', 1, True)], [('b', 1, True), ('c', 1, True)]]
        self.assertEqual(batches.cut(groups, 10, starts_part=True), [['a'], ['b', 'c']])

    def test_pack(self):
        parts = [['a'], ['b'], ['c'], ['d'], ['e']]
        self.assertEqual(batches.pack(parts, {}, 2), [[['a'], ['b']], [['c'], ['d']], [['e']]])
        self.assertEqual(batches.pack(parts, {}, 2, first_batch_parts=1), [[['a']], [['b'], ['c']], [['d'], ['e']]])

    def test_pack_keeps_a_cut_group_in_one_batch(self):
        parts = [['a'], ['b1'], ['b2'], ['c']]
        group = {'a': 'A', 'b1': 'B', 'b2': 'B', 'c': 'C'}
        self.assertEqual(batches.pack(parts, group, 2, one_batch=True), [[['a']], [['b1'], ['b2']], [['c']]])
        self.assertEqual(batches.pack(parts, group, 2), [[['a'], ['b1']], [['b2'], ['c']]])


class ExactContext(unittest.TestCase):
    """--max-chars counts what view prints for the items of a part: headings, item headers, line numbers, the text
    and the context around it, with the line breaks."""
    TEXTS = {'q1': 'aaaa', 'q2': 'bbbb', 'q3': 'cccc', 'q4': 'dddd'}
    ORDER = ['q1', 'q2', 'q3', 'q4']
    SHOW = {'before_chars': 1, 'before_page': False, 'after_chars': 0, 'line_numbers': False}

    def items(self):
        return [{'id': p, 'page': p, 'group': p, 'answer': True} for p in self.ORDER]

    def size(self, ids):
        items = {i['id']: i for i in self.items()}
        return batches.part_chars([items[i] for i in ids], self.TEXTS, self.ORDER, self.SHOW)

    def test_parts_are_cut_on_what_view_shows(self):
        cap = self.size(['q1', 'q2'])
        self.assertLess(self.size(['q3']), cap)
        self.assertGreater(self.size(['q3', 'q4']), self.size(['q1', 'q2']))   # q3 opens a part: the page before
        got = batches.make_batches(self.items(), self.TEXTS, self.ORDER, self.SHOW, 'A', max_chars=cap)
        parts = [p for b in got.values() for p in b]
        self.assertEqual(parts, [['q1', 'q2'], ['q3'], ['q4']])
        self.assertTrue(all(self.size(p) <= cap for p in parts))

    def test_the_first_part_is_counted_against_its_own_cap(self):
        first = self.size(['q1', 'q2'])
        cap = max(self.size([p]) for p in self.ORDER)
        self.assertGreater(first, cap)
        got = batches.make_batches(self.items(), self.TEXTS, self.ORDER, self.SHOW, 'A', max_chars=cap,
                                   first_part_chars=first)
        self.assertEqual([p for b in got.values() for p in b][0], ['q1', 'q2'])
        items = {i['id']: i for i in self.items()}
        self.assertEqual(batches.over_limit(got, items, self.TEXTS, self.ORDER, self.SHOW, cap,
                                            first_part_chars=first)[0], 0)

    def test_parts_over_the_limit_are_counted(self):
        got = batches.make_batches(self.items(), self.TEXTS, self.ORDER, self.SHOW, 'A', max_chars=10)
        items = {i['id']: i for i in self.items()}
        over = batches.over_limit(got, items, self.TEXTS, self.ORDER, self.SHOW, 10)
        self.assertEqual(over, (4, max(self.size([p]) for p in self.ORDER), None))   # a header alone passes 10

    def test_negative_context_is_refused(self):
        for key in ('before_chars', 'after_chars'):
            with self.assertRaises(ValueError):
                batches.make_batches(self.items(), self.TEXTS, self.ORDER, dict(self.SHOW, **{key: -1}), 'A')

    def test_a_bad_prefix_is_refused(self):
        for prefix in ('../x', 'a/b', '', '1A', 'A.'):
            with self.assertRaises(ValueError, msg=prefix):
                batches.make_batches(self.items(), self.TEXTS, self.ORDER, self.SHOW, prefix)



class Shuffle(unittest.TestCase):
    TEXTS = {p: 'text of %s' % p for p in ('a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'c1', 'c2')}

    def items(self):
        return [{'id': p, 'page': p, 'group': p[0], 'answer': True} for p in self.TEXTS]

    def order_of(self, **kw):
        show = dict(ExactContext.SHOW, before_chars=0)
        got = batches.make_batches(self.items(), self.TEXTS, None, show, 'A', max_chars=1000, **kw)
        return [i for b in got.values() for p in b for i in p]

    def test_the_seed_fixes_the_order_and_moves_items(self):
        plain = self.order_of()
        self.assertEqual(plain, list(self.TEXTS))
        once, again = self.order_of(seed='s1'), self.order_of(seed='s1')
        self.assertEqual(once, again)
        self.assertNotEqual(once, plain)
        self.assertEqual([i[0] for i in once], [i[0] for i in plain])      # groups keep their place
        self.assertNotEqual(self.order_of(seed='s1'), self.order_of(seed='s2'))

    def test_shuffle_groups(self):
        got = [i[0] for i in self.order_of(seed='s1', shuffle_groups=True)]
        runs = [g for k, g in enumerate(got) if not k or got[k - 1] != g]
        self.assertEqual(sorted(runs), ['a', 'b', 'c'])                      # each group still together
        orders = {tuple(dict.fromkeys(i[0] for i in self.order_of(seed=s, shuffle_groups=True)))
                  for s in ('s1', 's2', 's3', 's4', 's5')}
        self.assertGreater(len(orders), 1)


class PageItems(unittest.TestCase):
    ORDER = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']

    def test_stored_order_and_date_order(self):
        got = batches.page_items(['p3', 'p1', 'p4'], order=self.ORDER)
        self.assertEqual([i['id'] for i in got], ['p1', 'p3', 'p4'])
        got = batches.page_items(['p3', 'p1', 'p4'], dates=DATES, sort='date')
        self.assertEqual([i['id'] for i in got], ['p4', 'p1', 'p3'])

    def test_runs_become_groups(self):
        got = batches.page_items(['p2', 'p3', 'p5'], order=self.ORDER, runs=True)
        self.assertEqual([i['group'] for i in got], ['p2', 'p2', 'p5'])

    def test_refusals(self):
        with self.assertRaises(ValueError):
            batches.page_items(['p9'], order=self.ORDER)
        with self.assertRaises(ValueError):
            batches.page_items(['p1'], dates=DATES, sort='date', runs=True)

    def test_draw_is_fixed_by_the_seed_and_skips_what_is_chosen(self):
        a = batches.draw(self.ORDER, 3, 'seed-1', exclude={'p1'})
        self.assertEqual(a, batches.draw(self.ORDER, 3, 'seed-1', exclude={'p1'}))
        self.assertNotIn('p1', a)
        self.assertEqual(len(set(a)), 3)
        with self.assertRaises(ValueError):
            batches.draw(self.ORDER, 6, 'seed-1', exclude={'p1'})


SPANS = [{'id': 'p1:1', 'kind': 'd', 'parts': [{'page': 'p1', 'from': 1, 'to': 3}, {'page': 'p2', 'from': 1, 'to': 2}]},
         {'id': 'p2:3', 'kind': 'd', 'parts': [{'page': 'p2', 'from': 3, 'to': 4}]},
         {'id': 'p3:1', 'kind': 'n', 'parts': [{'page': 'p3', 'from': 1, 'to': 2}]}]


class SpanItems(unittest.TestCase):
    def test_segments(self):
        got = batches.span_items(SPANS)
        self.assertEqual([i['id'] for i in got], ['p1:1|p1', 'p1:1|p2', 'p2:3|p2', 'p3:1|p3'])
        self.assertEqual(got[1], {'id': 'p1:1|p2', 'page': 'p2', 'from': 1, 'to': 2, 'group': 'p1:1',
                                  'note': 'segment 2 of 2'})

    def test_skip_spans_already_read_and_only(self):
        got = batches.span_items(SPANS, skip={'p1:1|p1', 'p1:1|p2', 'p2:3|p2'})
        self.assertEqual([i['id'] for i in got], ['p3:1|p3'])
        got = batches.span_items(SPANS, skip={'p1:1|p1'})          # a span half read is read again whole
        self.assertEqual(len(got), 4)
        got = batches.span_items(SPANS, only={'p2:3'})
        self.assertEqual([i['id'] for i in got], ['p2:3|p2'])
        with self.assertRaises(ValueError):
            batches.span_items(SPANS, only={'nope'})

    def test_headings(self):
        self.assertIn('2 segments', batches.span_headings(SPANS)['p1:1'])

    def test_topic_items_of_a_long_entry_show_the_first_segment_and_neighbours_only(self):
        span = {'id': 'r:1', 'kind': 'd', 'parts': [{'page': 'r%d' % n, 'from': 1, 'to': 1} for n in range(1, 6)]}
        labels = {'r:1|r4': {'t02': {'role': 'plain', 'roles': ['plain'], 'unsure': False}}}
        sizes = {'r:1|r%d' % n: 10 for n in range(1, 6)}
        got = batches.topic_items([span], labels, 't02', sizes, whole_chars=49)
        self.assertEqual([(i['id'], i.get('answer', True)) for i in got],
                         [('r:1|r1', False), ('r:1|r3', False), ('r:1|r4', True), ('r:1|r5', False)])
        got = batches.topic_items([span], labels, 't02', sizes, whole_chars=50)      # small enough: whole
        self.assertEqual(len(got), 5)

    def test_topic_items_whole_entry_or_context_around_labelled_segments(self):
        labels = {'p1:1|p2': {'t02': {'role': 'plain', 'roles': ['plain'], 'unsure': True}},
                  'p3:1|p3': {'t01': {'role': 'plain', 'roles': ['plain'], 'unsure': False}}}
        sizes = {'p1:1|p1': 30, 'p1:1|p2': 20, 'p2:3|p2': 10, 'p3:1|p3': 10}
        got = batches.topic_items(SPANS, labels, 't02', sizes, whole_chars=100)
        self.assertEqual([(i['id'], i.get('answer', True)) for i in got], [('p1:1|p1', False), ('p1:1|p2', True)])
        self.assertIn('earlier readers: plain, unsure', got[1]['note'])
        got = batches.topic_items(SPANS, labels, 't02', sizes, whole_chars=100, answered={'p1:1|p2'})
        self.assertEqual(got, [])
        with self.assertRaises(ValueError):
            batches.topic_items(SPANS, {'p9:1|p9': {}}, 't02', sizes, whole_chars=100)


class ItemsCommands(Fixture):
    def test_page_items_command(self):
        ids = write(self.path('ids.json'), {'ids': ['p2', 'p3']})
        allp = write(self.path('all.json'), {'ids': list(TEXTS)})
        out = self.path('items.json')
        text = run(['page-items', '--pages', self.pages, '--order', self.order, '--ids', ids, '--sample', allp, '2',
                    '--seed', 's', '--out', out])
        got = load(out)['items']
        self.assertEqual(len(got), 4)
        self.assertTrue({'p2', 'p3'} <= {i['id'] for i in got})
        self.assertIn('items: 4', text)
        for word in ('lake', 'bread', 'letter'):
            self.assertNotIn(word, text)

    def test_page_items_refuses_unsafe_or_input_output(self):
        with self.assertRaises(SystemExit):
            run(['page-items', '--pages', self.pages, '--order', self.order, '--out', self.pages])
        os.mkdir(self.path('.git'))
        with self.assertRaises(SystemExit) as cm:
            run(['page-items', '--pages', self.pages, '--order', self.order, '--out', self.path('i.json')])
        self.assertIn('git work tree', str(cm.exception))

    def test_span_items_command_and_rules_version_of_skip(self):
        spans = write(self.path('spans.json'), {'spans': SPANS})
        rules = write(self.path('rules.json'), {'version': 'v1'})
        read = write(self.path('final.json'), {'rules_version': 'v1', 'read': ['p3:1|p3']})
        out = self.path('items.json')
        with mock.patch('rules.load', lambda p: load(p)):
            run(['span-items', '--spans', spans, '--skip', read, '--rules', rules, '--out', out])
            self.assertEqual(len(load(out)['items']), 3)
            write(read, {'rules_version': 'v0', 'read': []})
            with self.assertRaises(SystemExit):
                run(['span-items', '--spans', spans, '--skip', read, '--rules', rules, '--out', self.path('x.json')])


class Build(Fixture):
    def test_build_writes_batches_and_prints_counts_only(self):
        text = self.build('--max-chars', '60', '--batch-parts', '2', *CHOICE)
        doc = load(os.path.join(self.pass_a, 'batches.json'))
        names = sorted(doc['batches'])
        self.assertEqual(names[0], 'A01')
        flat = [i for n in names for part in doc['batches'][n] for i in part]
        self.assertEqual(flat, list(TEXTS))
        self.assertEqual(doc['format']['kind'], 'choice')
        self.assertIn('items: 6', text)
        self.assertNotIn('lake', text)

    def test_refuses_to_rebuild_and_unsafe_places(self):
        self.build()
        with self.assertRaises(SystemExit) as cm:
            self.build()
        self.assertIn('exists', str(cm.exception))
        os.mkdir(self.path('.git'))
        with self.assertRaises(SystemExit) as cm:
            self.build(pass_dir=self.path('pass-b'))
        self.assertIn('git work tree', str(cm.exception))

    def test_refuses_bad_items(self):
        bad = [
            {'items': [{'id': 'x', 'page': 'p9'}]},                                  # unknown page
            {'items': [{'id': 'x', 'page': 'p1'}, {'id': 'x', 'page': 'p2'}]},       # id twice
            {'items': [{'id': 'a', 'page': 'p1', 'group': 'g'}, {'id': 'b', 'page': 'p2', 'group': 'h'},
                       {'id': 'c', 'page': 'p3', 'group': 'g'}]},                    # a group is not together
            {'items': [{'id': 'a', 'page': 'p1', 'answer': False}]},                 # nothing to answer
            {'items': [{'id': 'a', 'page': 'p1', 'from': 2, 'to': 9}]},              # lines outside the page
        ]
        for n, doc in enumerate(bad):
            with self.assertRaises(SystemExit, msg=str(n)):
                self.build(items=write(self.path('bad.json'), doc), pass_dir=self.path('p%d' % n))

    def test_a_class_is_a_code_not_text(self):
        items = write(self.path('cls.json'), {'items': [{'id': 'p1', 'page': 'p1', 'class': 'two words'}]})
        with self.assertRaises(SystemExit):
            self.build(items=items)
        items = write(self.path('cls.json'), {'items': [{'id': 'p1', 'page': 'p1', 'class': 'one-sure'}]})
        self.build(items=items)

    def test_max_chars_counts_what_view_prints_for_the_items(self):
        items = write(self.path('rich.json'), {
            'items': [dict({'id': p, 'page': p, 'group': 'g1' if p < 'p4' else 'g2', 'note': 'a note on %s' % p})
                      for p in TEXTS],
            'headings': {'g1': 'a long heading for the first group of pages', 'g2': 'another heading'}})
        text = self.build('--max-chars', '500', '--before-chars', '12', '--after-chars', '7', '--line-numbers', *CHOICE,
                          items=items)
        doc = load(os.path.join(self.pass_a, 'batches.json'))
        texts, dates, _ = batches.load_texts(self.pages)
        order = batches.load_order_ids(self.order)[0]
        for name, parts in doc['batches'].items():
            for k, part in enumerate(parts, 1):
                shown = run(['view', '--pass', self.pass_a, '--pages', self.pages, '--order', self.order,
                             name, str(k)]).rstrip('\n').split('\n')
                first = next(n for n, line in enumerate(shown) if line.startswith('BATCH ')) + 1
                body = shown[first:len(shown) - 2]           # the blank line and the END line close the part
                measured = batches.part_chars([doc['items'][i] for i in part], texts, order, doc['show'],
                                              dates, doc['headings'])
                self.assertEqual(len('\n'.join(body)), measured, (name, k))
                self.assertLessEqual(measured, 500)
        self.assertGreater(sum(len(p) for p in doc['batches'].values()), 1)
        self.assertIn('parts over --max-chars: 0', text)

    def test_build_reports_the_first_part_against_its_own_cap(self):
        text = self.build('--max-chars', '1000', '--first-part-chars', '50', *CHOICE)   # p1 shows more than 50
        self.assertIn('first part over --first-part-chars: 1', text)
        self.assertIn('other parts over --max-chars: 0', text)

    def test_build_reports_parts_over_the_limit(self):
        text = self.build('--max-chars', '20', *CHOICE)     # with its header, every page is over 20 characters
        self.assertIn('parts: 6', text)
        self.assertIn('parts over --max-chars: 6', text)

    def test_a_batch_name_that_leaves_the_pass_is_refused(self):
        self.build()
        path = os.path.join(self.pass_a, 'batches.json')
        doc = load(path)
        doc['batches']['../other/A01'] = doc['batches'].pop('A01')
        write(path, doc)
        with self.assertRaises(ValueError):
            batches.load_doc(self.pass_a)
        with self.assertRaises(SystemExit):
            run(['put', '--pass', self.pass_a, '--pages', self.pages, '../other/A01', '1', '--replace'],
                stdin='1: C')

    def test_starts_need_whole_pages_and_context_needs_an_order(self):
        items = write(self.path('seg.json'), {'items': [{'id': 'a', 'page': 'p1', 'from': 1, 'to': 2}]})
        with self.assertRaises(SystemExit):
            self.build('--format', 'starts', items=items)
        with self.assertRaises(SystemExit):
            run(['build', '--items', self.items(), '--pages', self.pages, '--pass', self.pass_a, '--prefix', 'A',
                 '--before-chars', '10'] + CHOICE)

    def test_bad_format_options(self):
        with self.assertRaises(SystemExit):
            self.build('--format', 'choice')
        with self.assertRaises(SystemExit):
            self.build('--format', 'labels')

    def test_shuffle_is_fixed_by_the_seed(self):
        self.build('--shuffle-seed', 'x', *CHOICE)
        self.build('--shuffle-seed', 'x', *CHOICE, pass_dir=self.path('again'))
        a = load(os.path.join(self.pass_a, 'batches.json'))['batches']
        b = load(self.path('again/batches.json'))['batches']
        self.assertEqual(a, b)


class ViewPutStatus(Fixture):
    def setUp(self):
        super().setUp()
        self.instructions = self.path('readme.txt')
        with open(self.instructions, 'w') as f:
            f.write('Answer each page.')
        self.build('--max-chars', '300', '--before-chars', '8', '--line-numbers', *CHOICE)
        self.doc = load(os.path.join(self.pass_a, 'batches.json'))

    def view(self, *args):
        return run(['view', '--pass', self.pass_a, '--pages', self.pages, '--order', self.order,
                    '--instructions', self.instructions] + list(args))

    def put(self, batch, part, text, *more):
        return run(['put', '--pass', self.pass_a, '--pages', self.pages, batch, str(part)] + list(more), stdin=text)

    def test_view_shows_numbered_items_and_context_once_per_run(self):
        part = self.doc['batches']['A01'][1]
        text = self.view('A01', '2')
        self.assertIn('Answer each page.', text)
        self.assertIn('[1]', text)
        self.assertIn('2| ', text)                             # line numbers
        self.assertEqual(text.count('the page before'), 1)     # context only before the first page of the run
        self.assertIn('items to answer: %d' % len(part), text)
        self.assertIn('[%d]' % len(part), text)

    def test_view_of_the_first_page_says_so(self):
        self.assertIn('first page', self.view('A01', '1'))

    def test_info_and_refusals(self):
        self.assertIn('parts', self.view('A01', '--info'))
        for args in (('A99', '1'), ('A01', '99'), ('A01', 'x')):
            with self.assertRaises(SystemExit):
                self.view(*args)

    def test_view_refuses_a_changed_pages_file(self):
        with open(self.pages, 'a', encoding='utf-8') as f:
            f.write(json.dumps({'id': 'p7', 'date': '2001-04-01', 'visibility': 'timeline', 'text': 'New.',
                                'clean': 'New.'}) + '\n')
        with self.assertRaises(SystemExit) as cm:
            self.view('A01', '1')
        self.assertIn('changed', str(cm.exception))

    def answer_all(self, batch, part):
        n = len(self.doc['batches'][batch][part - 1])
        return '\n'.join('%d: C' % k for k in range(1, n + 1))

    def test_put_stores_answers_and_status_counts(self):
        out = self.put('A01', 1, self.answer_all('A01', 1))
        self.assertIn('saved A01 part 1', out)
        saved = load(os.path.join(self.pass_a, 'answers', 'A01-01.json'))
        self.assertEqual(sorted(saved['answers']), sorted(self.doc['batches']['A01'][0]))
        status = run(['status', '--pass', self.pass_a])
        total = sum(len(v) for v in self.doc['batches'].values())
        self.assertIn('TOTAL parts done 1/%d' % total, status)

    def test_put_refusals(self):
        k = next(n for n, p in enumerate(self.doc['batches']['A01'], 1) if len(p) > 1)
        with self.assertRaises(SystemExit) as cm:
            self.put('A01', k, '1: C')
        self.assertIn('NOT SAVED', str(cm.exception))
        with self.assertRaises(SystemExit):
            self.put('A99', 1, '1: C')
        with self.assertRaises(SystemExit):
            self.put('A01', 9, '1: C')
        self.put('A01', 1, self.answer_all('A01', 1))
        with self.assertRaises(SystemExit) as cm:
            self.put('A01', 1, self.answer_all('A01', 1))
        self.assertIn('--replace', str(cm.exception))
        self.put('A01', 1, self.answer_all('A01', 1), '--replace')

    def test_put_never_overwrites_answers_stored_while_it_checks(self):
        """Another put stores part 1 after this one looked: without --replace this one must not overwrite it."""
        path = os.path.join(self.pass_a, 'answers', 'A01-01.json')
        real_makedirs = os.makedirs

        def other_writer_in_between(name, *a, **kw):     # put makes the folder after its check, before it writes
            real_makedirs(name, *a, **kw)
            if os.path.realpath(name) == os.path.realpath(os.path.dirname(path)) and not os.path.exists(path):
                write(path, {'batch': 'A01', 'part': 1, 'answers': 'the other reader'})
        with mock.patch('os.makedirs', side_effect=other_writer_in_between):
            with self.assertRaises(SystemExit) as cm:
                self.put('A01', 1, self.answer_all('A01', 1))
        self.assertIn('already answered', str(cm.exception))
        self.assertEqual(load(path)['answers'], 'the other reader')

    def test_put_never_writes_through_a_link_into_another_pass(self):
        other = self.path('pass-b')
        make_pass(other, [{'id': 'p1', 'page': 'p1'}], {'kind': 'choice', 'choices': ['C'], 'flags': []},
                  {'p1': {'answer': 'C', 'unsure': False, 'flags': []}})
        os.rename(os.path.join(other, 'answers', 'A01-01.json'), os.path.join(other, 'answers', 'keep.json'))
        os.rmdir(os.path.join(self.pass_a, 'answers')) if os.path.isdir(os.path.join(self.pass_a, 'answers')) else None
        os.symlink(os.path.join(other, 'answers'), os.path.join(self.pass_a, 'answers'))
        with self.assertRaises(SystemExit):
            self.put('A01', 1, self.answer_all('A01', 1), '--replace')
        self.assertEqual(sorted(os.listdir(os.path.join(other, 'answers'))), ['keep.json'])

    def test_load_pass(self):
        with self.assertRaises(ValueError):
            batches.load_pass(self.pass_a)
        doc, got = batches.load_pass(self.pass_a, partial=True)
        self.assertEqual(got, {})
        for name, parts in doc['batches'].items():
            for k in range(1, len(parts) + 1):
                self.put(name, k, self.answer_all(name, k))
        doc, got = batches.load_pass(self.pass_a)
        self.assertEqual(sorted(got), sorted(TEXTS))

    def test_load_pass_refuses_answers_for_the_wrong_items(self):
        self.put('A01', 1, self.answer_all('A01', 1))
        path = os.path.join(self.pass_a, 'answers', 'A01-01.json')
        saved = load(path)
        saved['answers']['p6'] = saved['answers'].pop(next(iter(saved['answers'])))
        write(path, saved)
        with self.assertRaises(ValueError):
            batches.load_pass(self.pass_a, partial=True)


class StartsAndTypes(Fixture):
    def test_starts_are_checked_against_the_page(self):
        self.build('--format', 'starts', '--max-chars', '1000')
        n = len(self.doc_items())
        lines = ['%d: -' % k for k in range(1, n + 1)]
        lines[1] = '2: 3d'                                     # line 3 of p2 is 'Tuesday'
        run(['put', '--pass', self.pass_a, '--pages', self.pages, 'A01', '1'], stdin='\n'.join(lines))
        lines[1] = '2: 2d'                                     # blank line
        with self.assertRaises(SystemExit) as cm:
            run(['put', '--pass', self.pass_a, '--pages', self.pages, 'A01', '1', '--replace'], stdin='\n'.join(lines))
        self.assertIn('blank', str(cm.exception))

    def doc_items(self):
        return load(os.path.join(self.pass_a, 'batches.json'))['batches']['A01'][0]

    def test_types_file_adds_answers(self):
        self.build('--format', 'choice', '--choices', 'Y,N,Z', '--with-types', '--max-chars', '1000')
        types = write(self.path('types.json'), {'types': {'a': 'a plan that was dropped before it began'}})
        n = len(self.doc_items())
        text = '\n'.join('%d: a' % k for k in range(1, n + 1))
        with self.assertRaises(SystemExit):
            run(['put', '--pass', self.pass_a, '--pages', self.pages, 'A01', '1'], stdin=text)
        run(['put', '--pass', self.pass_a, '--pages', self.pages, '--types', types, 'A01', '1'], stdin=text)
        shown = run(['view', '--pass', self.pass_a, '--pages', self.pages, '--order', self.order, '--types', types,
                     'A01', '1'])
        self.assertIn('a plan that was dropped', shown)


class CompareAndTally(Fixture):
    def two_passes(self, b_answers):
        self.build('--max-chars', '1000', *CHOICE)
        self.build('--max-chars', '1000', *CHOICE, pass_dir=self.path('pass-b'))
        run(['put', '--pass', self.pass_a, '--pages', self.pages, 'A01', '1'],
            stdin='\n'.join('%d: C' % k for k in range(1, 7)))
        run(['put', '--pass', self.path('pass-b'), '--pages', self.pages, 'A01', '1'], stdin=b_answers)

    def test_compare_writes_what_both_readers_answered_alike(self):
        self.two_passes('1: C\n2: C m\n3: S\n4: C\n5: C\n6: G')
        out = self.path('confirmed.json')
        text = run(['compare', '--a', self.pass_a, '--b', self.path('pass-b'), '--out', out])
        self.assertIn('items 6, same answer 4', text)
        got = load(out)
        self.assertEqual(sorted(got['confirmed']), ['p1', 'p2', 'p4', 'p5'])
        self.assertEqual(got['confirmed']['p2'], {'answer': 'C', 'flags': []})   # a flag only one gave is dropped
        self.assertEqual(sorted(got['ids']), ['p3', 'p6'])                       # where they differ
        with self.assertRaises(SystemExit):
            run(['compare', '--a', self.pass_a, '--b', self.path('pass-b'), '--out',
                 os.path.join(self.pass_a, 'batches.json')])

    def test_compare_never_writes_over_a_file_of_a_pass_it_reads(self):
        self.two_passes('1: C\n2: C\n3: S\n4: C\n5: C\n6: G')
        stored = os.path.join(self.pass_a, 'answers', 'A01-01.json')
        before = load(stored)
        for out in (stored, os.path.join(self.pass_a, 'report.json'),
                    os.path.join(self.path('pass-b'), 'answers', '..', 'answers', 'A01-01.json')):
            with self.assertRaises(SystemExit, msg=out):
                run(['compare', '--a', self.pass_a, '--b', self.path('pass-b'), '--out', out])
        self.assertEqual(load(stored), before)

    def test_compare_refuses_one_pass_given_twice(self):
        self.two_passes('1: C\n2: C\n3: S\n4: C\n5: C\n6: G')
        with self.assertRaises(SystemExit):
            run(['compare', '--a', self.pass_a, '--b', os.path.join(self.pass_a, '.')])

    def test_compare_ids_count_only_the_chosen_items(self):
        spec = {'kind': 'choice', 'choices': ['C', 'S'], 'flags': [], 'unsure': False}
        c = {'answer': 'C', 'unsure': False, 'flags': []}
        make_pass(self.path('a'), [{'id': 'p1', 'page': 'p1'}, {'id': 'p2', 'page': 'p2'}], spec, {'p1': c, 'p2': c})
        make_pass(self.path('b'), [{'id': 'p1', 'page': 'p1'}], spec, {'p1': c})
        ids = write(self.path('ids.json'), {'ids': ['p1']})
        text = run(['compare', '--a', self.path('a'), '--b', self.path('b'), '--ids', ids])
        self.assertIn('answered by one pass only: 0', text)
        self.assertIn('answered by one pass only: 1', run(['compare', '--a', self.path('a'), '--b', self.path('b')]))

    def test_tally_counts_answers_by_class(self):
        self.build('--max-chars', '1000', *CHOICE)
        run(['put', '--pass', self.pass_a, '--pages', self.pages, 'A01', '1'],
            stdin='1: C\n2: S\n3: S\n4: G\n5: C\n6: C')
        self.assertIn('all: C 3, G 1, S 2', run(['tally', '--pass', self.pass_a]))
        items = write(self.path('classed.json'), {'items': [
            {'id': p, 'page': p, 'class': 'one-sure' if p < 'p4' else 'unsure-only'} for p in TEXTS]})
        self.build('--max-chars', '1000', *CHOICE, items=items, pass_dir=self.path('pass-c'))
        run(['put', '--pass', self.path('pass-c'), '--pages', self.pages, 'A01', '1'],
            stdin='1: C\n2: S\n3: S\n4: G\n5: C\n6: C')
        text = run(['tally', '--pass', self.path('pass-c')])
        self.assertIn('one-sure: C 1, S 2', text)
        self.assertIn('unsure-only: C 2, G 1', text)


if __name__ == '__main__':
    unittest.main()
