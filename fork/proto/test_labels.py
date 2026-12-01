import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

import labels
from test_batches import load, make_pass, write


def v(role='plain', unsure=False):
    return (role, unsure)


class MergeSegment(unittest.TestCase):
    def test_two_readers_keep_what_both_give(self):
        kept, dropped = labels.merge_segment([{'t01': v(), 't02': v()}, {'t01': v()}], ['t01', 't02', 't03'])
        self.assertEqual(kept, {'t01': {'role': 'plain', 'roles': ['plain'], 'unsure': False, 'votes': 2, 'of': 2}})
        self.assertEqual(dropped, {'t02': 'one of two, no third read'})

    def test_three_readers_keep_two_of_three(self):
        kept, dropped = labels.merge_segment(
            [{'t01': v(), 't02': v()}, {'t01': v('window')}, {'t01': v('window'), 't03': v()}], ['t01', 't02', 't03'])
        self.assertEqual(kept, {'t01': {'role': 'window', 'roles': ['plain', 'window'], 'unsure': False,
                                        'votes': 3, 'of': 3}})
        self.assertEqual(dropped, {'t02': 'dropped', 't03': 'dropped'})

    def test_the_role_two_readers_chose_wins_wherever_it_sorts(self):
        for win, lose in (('after', 'window'), ('window', 'after')):
            for order in ([win, win, lose], [lose, win, win], [win, lose, win]):
                kept, _ = labels.merge_segment([{'t01': v(r)} for r in order], ['t01'])
                self.assertEqual(kept['t01']['role'], win, order)

    def test_topics_may_be_any_iterable(self):
        kept, _ = labels.merge_segment([{'t01': v()}, {'t01': v()}], iter(['t01']))
        self.assertIn('t01', kept)
        out, added = labels.add_extra({}, [{'t01': v()}, {'t01': v()}], iter(['t01']))
        self.assertEqual(added, ['t01'])

    def test_role_is_open_without_two_votes_for_one_role(self):
        kept, _ = labels.merge_segment([{'t01': v('window')}, {'t01': v('after')}], ['t01'])
        self.assertEqual((kept['t01']['role'], kept['t01']['roles']), (None, ['after', 'window']))
        kept, _ = labels.merge_segment([{'t01': v('a')}, {'t01': v('b')}, {'t01': v('c')}], ['t01'])
        self.assertIsNone(kept['t01']['role'])

    def test_unsure_when_at_least_half_of_the_votes_are_unsure(self):
        def unsure(*flags):
            kept, _ = labels.merge_segment([{'t01': v(unsure=f)} for f in flags], ['t01'])
            return kept['t01']['unsure']
        self.assertTrue(unsure(True, False))
        self.assertFalse(unsure(False, False))
        self.assertFalse(unsure(True, False, False))
        self.assertTrue(unsure(True, True, False))
        # the share is of the votes given, not of the readers: one unsure of two votes, the third reader silent
        kept, _ = labels.merge_segment([{'t01': v(unsure=True)}, {'t01': v()}, {}], ['t01'])
        self.assertTrue(kept['t01']['unsure'])

    def test_a_reader_who_gave_nothing_still_counts_as_a_reader(self):
        kept, dropped = labels.merge_segment([{'t01': v()}, {}, {'t01': v()}], ['t01'])
        self.assertEqual((kept['t01']['votes'], kept['t01']['of']), (2, 3))
        self.assertEqual(labels.merge_segment([{'t01': v()}, {}, {}], ['t01']), ({}, {'t01': 'dropped'}))

    def test_refusals(self):
        for passes in ([], [{'t01': v()}], [{}] * 4):
            with self.assertRaises(ValueError):
                labels.merge_segment(passes, ['t01'])
        with self.assertRaises(ValueError):
            labels.merge_segment([{'t99': v()}, {}], ['t01'])          # a topic outside the rule set
        with self.assertRaises(ValueError):
            labels.merge_segment([{'t01': ('plain', 'no')}, {}], ['t01'])
        for role in ('', 'Bad Role', 'plain\n', 7):
            with self.assertRaises(ValueError, msg=repr(role)):
                labels.merge_segment([{'t01': (role, False)}, {'t01': (role, False)}], ['t01'])


class AddExtra(unittest.TestCase):
    """Extra readers (another model) cannot settle a label; they can only put one back as unsure."""

    def kept(self):
        return {'t01': {'role': 'plain', 'roles': ['plain'], 'unsure': False, 'votes': 2, 'of': 2}}

    def test_a_label_every_extra_reader_gives_is_added_as_unsure(self):
        out, added = labels.add_extra(self.kept(), [{'t02': v('home')}, {'t02': v('home', True)}], ['t01', 't02'])
        self.assertEqual(added, ['t02'])
        self.assertEqual(out['t02'], {'role': 'home', 'roles': ['home'], 'unsure': True, 'votes': 2, 'of': 2,
                                      'source': 'extra'})
        self.assertEqual(out['t01'], self.kept()['t01'])

    def test_an_added_label_is_unsure_even_when_every_extra_reader_is_sure(self):
        out, added = labels.add_extra({}, [{'t02': v('home')}, {'t02': v('home')}], ['t02'])
        self.assertEqual((added, out['t02']['unsure'], out['t02']['source']), (['t02'], True, 'extra'))

    def test_three_extra_readers_who_all_give_it_add_it(self):
        out, added = labels.add_extra({}, [{'t02': v('home')}] * 3, ['t02'])
        self.assertEqual((added, out['t02']['votes'], out['t02']['of']), (['t02'], 3, 3))

    def test_roles_that_differ_leave_the_role_open(self):
        out, _ = labels.add_extra({}, [{'t02': v('home')}, {'t02': v('stay')}], ['t02'])
        self.assertEqual((out['t02']['role'], out['t02']['roles']), (None, ['home', 'stay']))

    def test_one_extra_reader_missing_it_adds_nothing(self):
        self.assertEqual(labels.add_extra(self.kept(), [{'t02': v()}, {}], ['t01', 't02']), (self.kept(), []))
        self.assertEqual(labels.add_extra(self.kept(), [{'t02': v()}, {'t02': v()}, {}], ['t01', 't02']),
                         (self.kept(), []))

    def test_a_kept_label_is_never_changed(self):
        def kept():
            return {'t01': {'role': None, 'roles': ['a', 'b'], 'unsure': True, 'votes': 2, 'of': 2}}
        given = kept()
        out, added = labels.add_extra(given, [{'t01': v('a')}, {'t01': v('a')}], ['t01'])
        self.assertEqual((out, added), (kept(), []))
        self.assertEqual(given, kept())

    def test_fewer_than_two_extra_readers_add_nothing(self):
        self.assertEqual(labels.add_extra(self.kept(), [{'t02': v()}], ['t01', 't02']), (self.kept(), []))
        self.assertEqual(labels.add_extra(self.kept(), [], ['t01', 't02']), (self.kept(), []))

    def test_a_topic_that_needs_another_is_added_only_with_it(self):
        extra = [{'t03': v()}, {'t03': v()}]
        self.assertEqual(labels.add_extra({}, extra, ['t02', 't03'], needs={'t03': 't02'}), ({}, []))
        with_needed = [{'t02': v(), 't03': v()}, {'t02': v(), 't03': v()}]
        out, added = labels.add_extra({}, with_needed, ['t02', 't03'], needs={'t03': 't02'})
        self.assertEqual(added, ['t02', 't03'])
        out, added = labels.add_extra(self.kept(), [{'t03': v()}, {'t03': v()}], ['t01', 't03'], needs={'t03': 't01'})
        self.assertEqual(added, ['t03'])
        # the order of the topics does not matter: the needed topic may come later
        out, added = labels.add_extra({}, with_needed, ['t03', 't02'], needs={'t03': 't02'})
        self.assertEqual(sorted(added), ['t02', 't03'])
        # a kept topic outside the rule set is refused, so it cannot stand in for a needed one
        with self.assertRaises(ValueError):
            labels.add_extra({'t99': self.kept()['t01']}, extra, ['t02', 't03'], needs={'t03': 't99'})

    def test_inputs_are_left_alone_and_bad_ones_refused(self):
        kept, extra = self.kept(), [{'t02': v()}, {'t02': v()}]
        labels.add_extra(kept, extra, ['t01', 't02'])
        self.assertEqual((kept, extra), (self.kept(), [{'t02': v()}, {'t02': v()}]))
        with self.assertRaises(ValueError):
            labels.add_extra(kept, [{'t99': v()}, {'t99': v()}], ['t01', 't02'])



class Agree(unittest.TestCase):
    def test_states_and_kappa(self):
        a = {'s1': {'t01': v()}, 's2': {'t01': v('planned')}, 's3': {'t01': v(unsure=True)}, 's4': {'t01': v()},
             's5': {}, 's6': {'t02': v(unsure=True)}}
        b = {'s1': {'t01': v()}, 's2': {'t01': v()}, 's3': {'t01': v()}, 's4': {}, 's5': {}, 's6': {}}
        got = labels.agree(a, b, ['t01', 't02'])
        self.assertEqual(got['topics']['t01']['counts'],
                         {'agreed': 1, 'role-split': 1, 'unsure': 1, 'one-only': 1, 'one-unsure': 0})
        self.assertEqual(got['states']['s6']['t02']['state'], 'one-unsure')
        self.assertEqual(got['states']['s4']['t01'], {'state': 'one-only', 'A': ['plain', False], 'B': None})
        self.assertNotIn('s5', got['states'])
        self.assertIsNone(got['topics']['t02']['kappa_sure'])
        self.assertAlmostEqual(got['topics']['t01']['kappa_any'], 2 / 3)

    def test_refuses_other_items(self):
        with self.assertRaises(ValueError):
            labels.agree({'s1': {}}, {'s2': {}}, ['t01'])


def rule_set():
    """A made-up rule set with the parts merge reads; t02 means someone else on pages before 1999."""
    role = [{'code': 'plain', 'kind': 'counts'}, {'code': 'planned', 'kind': 'counts'}]
    return {'version': 'v1', 'topics': [
        {'id': 't01', 'roles': role, 'by_date': []},
        {'id': 't02', 'roles': role, 'by_date': [{'before': '1999-01-01', 'effect': 'another-person'}]},
        {'id': 't02L', 'needs': 't02', 'roles': role, 'by_date': []}]}


class MergeLabels(unittest.TestCase):
    DATES = {'x:1|p1': '1998-05-01', 'x:1|p2': '2001-01-01', 'y:1|p3': '2001-01-02'}

    def test_two_and_three_readers_extra_readers_and_rules_by_date(self):
        segs = list(self.DATES)
        a = {'x:1|p1': {'t02': v(), 't02L': v()}, 'x:1|p2': {'t01': v()}, 'y:1|p3': {}}
        b = {'x:1|p1': {'t02': v(), 't02L': v()}, 'x:1|p2': {}, 'y:1|p3': {}}
        c = {'x:1|p2': {'t01': v(unsure=True)}}
        extra = [{'y:1|p3': {'t01': v()}}, {'y:1|p3': {'t01': v()}}]
        final, aside, stats = labels.merge_labels(segs, a, b, c, extra, rule_set(), self.DATES)
        self.assertEqual(sorted(aside['x:1|p1']), ['t02', 't02L'])      # t02L needs t02 and goes with it
        self.assertEqual(aside['x:1|p1']['t02']['why'], 'another-person')
        self.assertNotIn('x:1|p1', final)
        self.assertTrue(final['x:1|p2']['t01']['unsure'])               # one sure, one unsure vote
        self.assertEqual(final['y:1|p3']['t01']['source'], 'extra')
        self.assertEqual(stats['t02']['set aside by date'], 1)
        self.assertEqual(stats['t01']['added by extra readers'], 1)

    def test_carried_segments_keep_their_old_labels(self):
        old = {'rules_version': 'v1', 'labels': {'y:1|p3': {'t01': {'role': 'plain', 'unsure': False}}},
               'set_aside': {}}
        a = {'x:1|p1': {}, 'x:1|p2': {}}
        final, _, stats = labels.merge_labels(list(self.DATES), a, dict(a), {}, [], rule_set(), self.DATES,
                                              carried={'y:1|p3'}, old=old)
        self.assertEqual(final, {'y:1|p3': {'t01': {'role': 'plain', 'unsure': False}}})
        self.assertEqual(stats['t01']['carried'], 1)
        with self.assertRaises(ValueError):                              # made under another rule version
            labels.merge_labels(list(self.DATES), a, dict(a), {}, [], rule_set(), self.DATES,
                                carried={'y:1|p3'}, old=dict(old, rules_version='v0'))

    def test_carried_labels_are_dated_again_from_the_current_dates(self):
        """A page's date was corrected: a label set aside under the old date comes back, and a label kept under
        the old date is set aside, as a fresh merge would decide."""
        e = {'role': 'plain', 'roles': ['plain'], 'unsure': False, 'votes': 2, 'of': 2}
        old = {'rules_version': 'v1',
               'labels': {'x:1|p1': {'t02': dict(e)}},                               # p1 was dated 2001
               'set_aside': {'y:1|p3': {'t02': dict(e, why='another-person')}}}      # p3 was dated 1998
        dates = dict(self.DATES, **{'x:1|p1': '1998-05-01', 'y:1|p3': '2001-01-02'})
        a = {'x:1|p2': {}}
        final, aside, stats = labels.merge_labels(list(dates), a, dict(a), {}, [], rule_set(), dates,
                                                  carried={'x:1|p1', 'y:1|p3'}, old=old)
        self.assertEqual(final['y:1|p3'], {'t02': e})
        self.assertNotIn('y:1|p3', aside)
        self.assertNotIn('x:1|p1', final)
        self.assertEqual(aside['x:1|p1']['t02']['why'], 'another-person')
        self.assertEqual(stats['t02']['set aside by date'], 1)

    def test_missing_reads_are_refused(self):
        with self.assertRaises(ValueError):
            labels.merge_labels(list(self.DATES), {}, {}, {}, [], rule_set(), self.DATES)


class Commands(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def run_cmd(self, argv):
        out = io.StringIO()
        with redirect_stdout(out), mock.patch('rules.load', lambda p: load(p)):
            labels.main(argv)
        return out.getvalue()

    def test_agree_with_codes_and_items_for_a_further_read(self):
        spec = {'kind': 'labels', 'codes': ['t01', 't02'], 'needs': {}}
        items = [{'id': 'p1', 'page': 'p1', 'group': 'g1'}, {'id': 'p2', 'page': 'p2', 'group': 'g1'},
                 {'id': 'p3', 'page': 'p3', 'group': 'g2'}]
        make_pass(self.path('A'), items, spec, {'p1': {'t01': [None, False]}, 'p2': {}, 'p3': {'t02': [None, True]}})
        make_pass(self.path('B'), items, spec, {'p1': {}, 'p2': {}, 'p3': {'t02': [None, True]}})
        text = self.run_cmd(['agree', '--a', self.path('A'), '--b', self.path('B'), '--out', self.path('agree.json'),
                             '--items-out', self.path('again.json'), '--select', 'one-pass', '--whole-groups'])
        self.assertIn('t01', text)
        self.assertEqual(load(self.path('agree.json'))['states']['p1']['t01']['state'], 'one-only')
        self.assertEqual([i['id'] for i in load(self.path('again.json'))['items']], ['p1', 'p2'])
        self.run_cmd(['agree', '--a', self.path('A'), '--b', self.path('B'), '--items-out', self.path('t.json'),
                      '--select', 'not-agreed', '--topic', 't02'])
        self.assertEqual(load(self.path('t.json'))['items'],
                         [{'id': 'p3', 'page': 'p3', 'group': 'g2', 'answer': True, 'class': 'unsure-only'}])

    def test_agree_refuses_unlike_passes(self):
        make_pass(self.path('A'), [{'id': 'p1', 'page': 'p1'}], {'kind': 'labels', 'codes': ['t01']}, {'p1': {}})
        make_pass(self.path('B'), [{'id': 'p1', 'page': 'p1'}], {'kind': 'labels', 'codes': ['t02']}, {'p1': {}})
        with self.assertRaises(SystemExit):
            self.run_cmd(['agree', '--a', self.path('A'), '--b', self.path('B')])
        with self.assertRaises(SystemExit):
            self.run_cmd(['agree', '--a', self.path('A'), '--b', self.path('A'), '--select', 'one-pass'])

    def merge_fixture(self, items=None):
        rules = write(self.path('rules.json'), rule_set())
        spans = write(self.path('spans.json'), {'spans': [
            {'id': 'x:1', 'kind': 'd', 'parts': [{'page': 'p1', 'from': 1, 'to': 1}, {'page': 'p2', 'from': 1, 'to': 1}]}]})
        order = self.path('order.jsonl')
        with open(order, 'w') as f:
            f.write(json.dumps({'id': 'p1', 'ts': '1998-05-01T10:00:00.000'}) + '\n')
            f.write(json.dumps({'id': 'p2', 'ts': '2001-01-01T10:00:00.000'}) + '\n')
        spec = {'kind': 'labels', 'rules_version': 'v1'}
        items = items or [{'id': 'x:1|p1', 'page': 'p1', 'from': 1, 'to': 1}, {'id': 'x:1|p2', 'page': 'p2', 'from': 1, 'to': 1}]
        given = {'x:1|p1': {}, 'x:1|p2': {'t01': ['planned', False]}}
        for name in ('A', 'B', 'X'):
            make_pass(self.path(name), items, spec, given if name != 'X' else {'x:1|p1': {'t02': ['plain', False]},
                                                                              'x:1|p2': {}})
        return ['merge', '--spans', spans, '--rules', rules, '--order', order, '--a', self.path('A'),
                '--b', self.path('B'), '--out', self.path('final.json')]

    def test_merge_refuses_reads_of_other_lines_than_the_spans(self):
        argv = self.merge_fixture([{'id': 'x:1|p1', 'page': 'p1', 'from': 1, 'to': 3},
                                   {'id': 'x:1|p2', 'page': 'p2', 'from': 1, 'to': 1}])
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv)
        self.assertIn('lines', str(cm.exception))

    def test_merge_refuses_one_pass_counted_as_two_readers(self):
        argv = self.merge_fixture()
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(argv + ['--extra', self.path('X'), '--extra', os.path.join(self.path('X'), '')])
        self.assertIn('twice', str(cm.exception))
        with self.assertRaises(SystemExit):
            self.run_cmd(argv[:-4] + ['--b', self.path('A'), '--out', self.path('final.json')])

    def test_merge_refuses_passes_of_other_pages_and_outputs_inside_a_pass(self):
        argv = self.merge_fixture()
        with self.assertRaises(SystemExit):
            self.run_cmd(argv[:-1] + [os.path.join(self.path('A'), 'answers', 'A01-01.json')])
        doc = load(os.path.join(self.path('B'), 'batches.json'))
        write(os.path.join(self.path('B'), 'batches.json'), dict(doc, pages_sha256='another export'))
        with self.assertRaises(SystemExit):
            self.run_cmd(argv)

    def test_agree_refuses_its_two_outputs_as_one_file(self):
        self.merge_fixture()
        out = self.path('agree.json')
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['agree', '--a', self.path('A'), '--b', self.path('B'), '--rules', self.path('rules.json'),
                          '--out', out, '--items-out', os.path.join(self.tmp.name, '.', 'agree.json'),
                          '--select', 'one-pass'])
        self.assertIn('same file', str(cm.exception))

    def test_merge_command(self):
        rules = write(self.path('rules.json'), rule_set())
        spans = write(self.path('spans.json'), {'spans': [
            {'id': 'x:1', 'kind': 'd', 'parts': [{'page': 'p1', 'from': 1, 'to': 1}, {'page': 'p2', 'from': 1, 'to': 1}]}]})
        order = self.path('order.jsonl')
        with open(order, 'w') as f:
            f.write(json.dumps({'id': 'p1', 'ts': '1998-05-01T10:00:00.000'}) + '\n')
            f.write(json.dumps({'id': 'p2', 'ts': '2001-01-01T10:00:00.000'}) + '\n')
        spec = {'kind': 'labels', 'rules_version': 'v1'}
        items = [{'id': 'x:1|p1', 'page': 'p1', 'from': 1, 'to': 1}, {'id': 'x:1|p2', 'page': 'p2', 'from': 1, 'to': 1}]
        given = {'x:1|p1': {'t02': ['plain', False]}, 'x:1|p2': {'t01': ['planned', False]}}
        make_pass(self.path('A'), items, spec, given)
        make_pass(self.path('B'), items, spec, given)
        argv = ['merge', '--spans', spans, '--rules', rules, '--order', order, '--a', self.path('A'),
                '--b', self.path('B'), '--out', self.path('final.json')]
        text = self.run_cmd(argv)
        got = load(self.path('final.json'))
        self.assertEqual(got['read'], ['x:1|p1', 'x:1|p2'])
        self.assertEqual(got['labels']['x:1|p2']['t01']['role'], 'planned')
        self.assertIn('x:1|p1', got['set_aside'])
        self.assertIn('t02', text)
        with self.assertRaises(SystemExit):
            self.run_cmd(argv[:-1] + [rules])
        write(rules, dict(rule_set(), version='v2'))
        with self.assertRaises(SystemExit):
            self.run_cmd(argv)


if __name__ == '__main__':
    unittest.main()
