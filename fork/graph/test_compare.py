import unittest

import compare


def ent(ref, name, type='person', **k):
    return dict({'ref': ref, 'type': type, 'name': name}, **k)


def rel(a, b, type, **k):
    return dict({'from': a, 'to': b, 'type': type}, **k)


def rec(unit, entities, relations=()):
    return {'unit': unit, 'entities': list(entities), 'relations': list(relations)}


class NormName(unittest.TestCase):
    def test_case_punctuation_and_leading_words(self):
        self.assertEqual(compare.norm_name('  My  Aunt  ANN-Marie. '), 'aunt ann marie')
        self.assertEqual(compare.norm_name('the Blue House'), 'blue house')

    def test_empty_stays_empty(self):
        self.assertEqual(compare.norm_name('...'), '')


class MatchEntities(unittest.TestCase):
    def test_same_name_same_type(self):
        m = compare.match_entities([ent('a', 'Ann Example')], [ent('x', 'ann example')])
        self.assertEqual(m, {'a': ('x', False)})

    def test_shorter_name_inside_longer(self):
        m = compare.match_entities([ent('a', 'Ann')], [ent('x', 'Ann Example')])
        self.assertEqual(m, {'a': ('x', False)})

    def test_no_match_inside_a_longer_word(self):
        self.assertEqual(compare.match_entities([ent('a', 'Ann')], [ent('x', 'Joanne')]), {})

    def test_two_letter_token_alone_does_not_match_a_longer_name(self):
        self.assertEqual(compare.match_entities([ent('a', 'Al')], [ent('x', 'Al Example')]), {})

    def test_other_type_matches_only_on_equal_name_and_is_flagged(self):
        m = compare.match_entities([ent('a', 'Springfield', 'place')], [ent('x', 'Springfield', 'group')])
        self.assertEqual(m, {'a': ('x', True)})
        self.assertEqual(compare.match_entities([ent('a', 'Spring', 'place')], [ent('x', 'Spring Field', 'group')]), {})

    def test_each_entity_is_used_once_and_the_best_match_wins(self):
        m = compare.match_entities([ent('a', 'Ann'), ent('b', 'Ann Example')],
                                   [ent('x', 'Ann Example'), ent('y', 'Ann')])
        self.assertEqual(m, {'a': ('y', False), 'b': ('x', False)})


class ComparePage(unittest.TestCase):
    def setUp(self):
        self.a = rec('p1', [ent('ann', 'Ann'), ent('town', 'Springfield', 'place'), ent('bo', 'Bo')],
                     [rel('author', 'ann', 'friend-of'), rel('ann', 'town', 'lives-in'), rel('author', 'bo', 'met')])
        self.b = rec('p1', [ent('p1', 'Ann Example'), ent('p2', 'Springfield', 'place'), ent('p3', 'Cy')],
                     [rel('p1', 'author', 'Friend Of'), rel('p1', 'p2', 'moved-to'), rel('author', 'p3', 'met')])

    def test_entities(self):
        c = compare.compare_page(self.a, self.b)
        self.assertEqual([(e['ref'], e['confirmed']) for e in c['entities']],
                         [('ann', True), ('town', True), ('bo', False)])
        self.assertEqual(c['other_only_entities'], ['p3'])

    def test_relations_pair_in_either_direction_and_type(self):
        c = compare.compare_page(self.a, self.b)
        self.assertEqual([(r['pair'], r['type']) for r in c['relations']],
                         [(True, True), (True, False), (False, False)])
        self.assertEqual(c['other_only_relations'], [2])

    def test_summary_counts(self):
        s = compare.summarize([compare.compare_page(self.a, self.b)])
        self.assertEqual(s, {'pages': 1, 'entities': 3, 'entities_confirmed': 2, 'entities_other_type': 0,
                             'relations': 3, 'relations_pair_confirmed': 2, 'relations_type_same': 1,
                             'other_only_entities': 1, 'other_only_relations': 1})

    def test_pages_in_one_set_only_are_counted_apart(self):
        got = compare.compare_sets({'p1': self.a, 'p2': self.a}, {'p1': self.b, 'p3': self.b})
        self.assertEqual((len(got['pages']), got['only_first'], got['only_second']), (1, ['p2'], ['p3']))


if __name__ == '__main__':
    unittest.main()
