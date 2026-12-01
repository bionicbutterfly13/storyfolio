import unittest

import mentions


def parse(text, n=3):
    return mentions.parse_lines(text, n)


class ParseLines(unittest.TestCase):
    def test_one_line_per_mention_and_a_dash_for_none(self):
        got = parse('1: -\n'
                    '2: lives | the blue house | Springfield | home | - | with Ann\n'
                    '2: plans? | Shelbyville | - | city | next spring | -\n'
                    '3: detail | unnamed | - | - | - | -\n')
        self.assertEqual(got[1], [])
        self.assertEqual(got[2], [
            {'relation': 'lives', 'unsure': False, 'place': 'the blue house', 'in': 'Springfield', 'level': 'home',
             'when': None, 'with': 'with Ann'},
            {'relation': 'plans', 'unsure': True, 'place': 'Shelbyville', 'in': None, 'level': 'city',
             'when': 'next spring', 'with': None}])
        self.assertEqual(got[3], [{'relation': 'detail', 'unsure': False, 'place': None, 'in': None, 'level': None,
                                   'when': None, 'with': None}])

    def test_every_relation_and_level_is_accepted(self):
        relations = ('lives', 'moved-in', 'moved-out', 'plans', 'considers', 'stays', 'lived', 'household',
                     'detail', 'address')
        levels = ('city', 'area', 'home', 'room')
        self.assertEqual((tuple(mentions.RELATIONS), mentions.LEVELS), (relations, levels))
        for relation in relations:
            for level in levels:
                got = mentions.parse_lines('1: %s | A | - | %s | - | -' % (relation, level), 1)
                self.assertEqual((got[1][0]['relation'], got[1][0]['level']), (relation, level))

    def test_blank_lines_and_spaces_do_not_matter(self):
        got = mentions.parse_lines('\n 1 :  lives|A|B|home|-|-  \n\n', 1)
        self.assertEqual((got[1][0]['place'], got[1][0]['in']), ('A', 'B'))

    def test_all_problems_are_reported_together(self):
        with self.assertRaises(ValueError) as c:
            parse('1: lives | A | - | home | -\n'              # five fields
                  '2: owns | A | - | home | - | -\n'           # unknown relation
                  'not a line\n'
                  '4: -\n')                                    # number outside, and 3 is missing
        text = str(c.exception)
        for part in ('segment 1', 'segment 2', 'unreadable', 'outside 1..3', 'missing'):
            self.assertIn(part, text)

    def test_an_unknown_relation_is_not_repeated(self):
        with self.assertRaises(ValueError) as c:
            mentions.parse_lines('1: pasted-secret | A | - | home | - | -', 1)
        self.assertIn('segment 1: unknown relation', str(c.exception))
        self.assertNotIn('secret', str(c.exception))

    def test_every_problem_of_one_line_is_reported(self):
        with self.assertRaises(ValueError) as c:
            mentions.parse_lines('1: owns | A | - | village | %s | -' % ('x' * 201), 1)
        for part in ('unknown relation', 'level must be', 'longer than'):
            self.assertIn(part, str(c.exception))

    def test_refusals(self):
        for bad in ('1: -\n1: lives | A | - | home | - | -',       # a dash and a mention
                    '1: -\n1: -',                                  # a dash twice
                    '1: lives | A | - | village | - | -',          # unknown level
                    '1: lives |  | - | home | - | -',              # empty place
                    '1: lives | A | - | - | - | -',                # a named place needs a level
                    '1: lives | unnamed | - | home | - | -',       # an unnamed place has no level
                    '1: lives | - | - | home | - | -',             # write unnamed, not a dash
                    '1: lives | . | - | home | - | -',             # punctuation is not a place
                    '1: lives | !? | - | home | - | -',
                    '1: lives | A | - | home | %s | -' % ('x' * 201),
                    '1: lives?? | A | - | home | - | -',
                    ''):
            with self.assertRaises(ValueError, msg=bad):
                mentions.parse_lines(bad, 1)
        for n in (0, -1, True, '3'):
            with self.assertRaises(ValueError):
                mentions.parse_lines('1: -', n)


class PlaceKey(unittest.TestCase):
    def test_same_place_written_differently_gets_one_key(self):
        keys = {mentions.place_key(x) for x in ('The Blue House', 'the  blue house.', ' blue house', 'Blue House,',
                                                '[Blue House]', '\u201cBlue House\u201d', '{the blue house}',
                                                '\u2018Blue House\u2019')}
        self.assertEqual(keys, {'blue house'})
        self.assertNotEqual(mentions.place_key('Blue House'), mentions.place_key('Blue Houses'))

    def test_nothing_gives_none(self):
        for x in (None, '', '  ', '.'):
            self.assertIsNone(mentions.place_key(x))

    def test_distinct_places(self):
        rows = [{'place': 'The Blue House', 'in': 'Springfield', 'level': 'home'},
                {'place': 'blue house', 'in': 'springfield', 'level': 'home'},
                {'place': 'Springfield', 'in': None, 'level': 'city'},
                {'place': None, 'in': None, 'level': None}]
        got = mentions.distinct_places(rows)
        self.assertEqual(got, [
            {'key': ('blue house', 'springfield', 'home'), 'place': 'The Blue House', 'in': 'Springfield',
             'level': 'home', 'count': 2},
            {'key': ('springfield', None, 'city'), 'place': 'Springfield', 'in': None, 'level': 'city', 'count': 1}])


if __name__ == '__main__':
    unittest.main()
