import unittest

import labels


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


if __name__ == '__main__':
    unittest.main()
