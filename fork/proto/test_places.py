import unittest

import places


def groups_text():
    return ('1 4 | Springfield | city | -\n'
            '2 | Blue House | home | Springfield\n'
            '3 | Attic | room | Blue House\n'
            '5 | Shelbyville | city | -\n'
            '6 | Dorm | home | -\n')


class ParseGroups(unittest.TestCase):
    def test_groups(self):
        g = places.parse_groups(groups_text(), 6)
        self.assertEqual(g['names']['Blue House'], {'level': 'home', 'parent': 'Springfield', 'ids': [2]})
        self.assertEqual(g['names']['Springfield'], {'level': 'city', 'parent': None, 'ids': [1, 4]})
        self.assertEqual(g['of'], {1: 'Springfield', 4: 'Springfield', 2: 'Blue House', 3: 'Attic',
                                   5: 'Shelbyville', 6: 'Dorm'})

    def test_all_problems_are_reported_together(self):
        with self.assertRaises(ValueError) as c:
            places.parse_groups('1 2 | A | city | -\n'
                                '2 | B | home | Nowhere\n'      # 2 twice, unknown parent
                                '9 | C | village | -\n'         # outside, unknown level
                                'x | D | city | -\n'            # not a number
                                '3 | A | city | -\n', 4)        # name twice; 4 missing
        text = str(c.exception)
        for part in ('2 is in two groups', 'unknown parent', 'outside 1..4', 'level', 'not a number',
                     'name A is used twice', 'missing: 4'):
            self.assertIn(part, text)

    def test_refusals(self):
        for bad in ('1 | A | city', '1 |  | city | -', '1 | A | city | A',        # its own parent
                    '1 | A | home | B\n2 | B | home | A',                         # a circle
                    '1 | A | city | B\n2 | B | home | -',                         # a town inside a home
                    ''):
            with self.assertRaises(ValueError, msg=bad):
                places.parse_groups(bad, 2 if '2 |' in bad else 1)

    def test_a_dash_is_not_a_name_and_circles_are_reported_with_other_problems(self):
        with self.assertRaises(ValueError):
            places.parse_groups('1 | - | city | -', 1)
        with self.assertRaises(ValueError) as c:
            places.parse_groups('1 | A | home | B\n2 | B | home | A', 3)
        self.assertIn('circle', str(c.exception))
        self.assertIn('missing: 3', str(c.exception))

    def test_city_of(self):
        g = places.parse_groups(groups_text(), 6)
        self.assertEqual(places.city_of('Attic', g), 'Springfield')
        self.assertEqual(places.city_of('Blue House', g), 'Springfield')
        self.assertEqual(places.city_of('Springfield', g), 'Springfield')
        self.assertIsNone(places.city_of('Dorm', g))


def ev(date, place, relation='lives', page=None, unsure=False):
    return {'date': date, 'place': place, 'relation': relation, 'page': page or 'p-' + date, 'unsure': unsure}


class Stays(unittest.TestCase):
    def test_consecutive_evidence_of_one_place_is_one_stay(self):
        rows = places.stays([ev('1990-03-01', 'A'), ev('1990-01-01', 'A'), ev('1991-01-01', 'B'),
                             ev('1991-06-01', 'B', unsure=True), ev('1992-01-01', 'A')])
        self.assertEqual([(r['place'], r['first'], r['last'], r['mentions']) for r in rows],
                         [('A', '1990-01-01', '1990-03-01', 2), ('B', '1991-01-01', '1991-06-01', 2),
                          ('A', '1992-01-01', '1992-01-01', 1)])
        self.assertEqual(rows[1]['unsure'], 1)
        self.assertEqual(rows[0]['pages'], ['p-1990-01-01', 'p-1990-03-01'])

    def test_pages_are_listed_once_in_order(self):
        rows = places.stays([ev('1990-01-01', 'A', page='x'), ev('1990-01-01', 'A', page='x'),
                             ev('1990-01-02', 'A', page='y')])
        self.assertEqual((rows[0]['mentions'], rows[0]['pages']), (3, ['x', 'y']))

    def test_empty(self):
        self.assertEqual(places.stays([]), [])

    def test_a_bad_date_is_refused(self):
        with self.assertRaises(ValueError):
            places.stays([ev('1990', 'A')])


class Timeline(unittest.TestCase):
    def setUp(self):
        self.groups = places.parse_groups(groups_text(), 6)

    def mentions(self):
        return [
            ev('1989-11-01', 'Springfield', 'considers'),
            ev('1989-12-01', 'Blue House', 'plans'),
            ev('1990-01-05', 'Blue House', 'moved-in'),
            ev('1990-02-01', 'Attic', 'lives'),
            ev('1990-03-01', 'Springfield', 'lives'),
            ev('1990-06-01', 'Shelbyville', 'stays'),          # a stay is not a residence
            ev('1991-01-01', 'Blue House', 'moved-out'),
            ev('1991-01-02', 'Shelbyville', 'moved-in'),
            ev('1991-05-01', 'Dorm', 'lives'),                 # a home with no town: in no city row
            ev('1991-06-01', 'Shelbyville', 'lives'),
        ]

    def test_city_level(self):
        rows = places.timeline(self.mentions(), self.groups, 'city')
        self.assertEqual([(r['place'], r['first'], r['last'], r['mentions']) for r in rows],
                         [('Springfield', '1990-01-05', '1990-03-01', 3), ('Shelbyville', '1991-01-02', '1991-06-01', 2)])
        self.assertEqual(rows[0]['workup_from'], '1989-11-01')     # plans and considers before the stay
        self.assertEqual(rows[0]['moved_in'], ['1990-01-05'])
        self.assertEqual(rows[0]['moved_out'], ['1991-01-01'])
        self.assertEqual(rows[1]['moved_in'], ['1991-01-02'])
        self.assertEqual((rows[1]['workup_from'], rows[1]['moved_out']), (None, []))

    def test_home_level_keeps_only_homes(self):
        rows = places.timeline(self.mentions(), self.groups, 'home')
        self.assertEqual([(r['place'], r['first'], r['last']) for r in rows],
                         [('Blue House', '1990-01-05', '1990-02-01'), ('Dorm', '1991-05-01', '1991-05-01')])
        self.assertEqual(rows[0]['moved_out'], ['1991-01-01'])

    def rows(self, items, level='city'):
        return [(r['place'], r['first'], r['last'], r['moved_in'], r['moved_out'])
                for r in places.timeline(items, self.groups, level)]

    def test_leaving_and_coming_back_makes_two_stays(self):
        got = self.rows([ev('1990-01-01', 'Springfield'), ev('1990-02-01', 'Springfield', 'moved-out'),
                         ev('1990-04-01', 'Springfield', 'moved-in')])
        self.assertEqual(got, [('Springfield', '1990-01-01', '1990-01-01', [], ['1990-02-01']),
                               ('Springfield', '1990-04-01', '1990-04-01', ['1990-04-01'], [])])

    def test_a_move_out_on_the_day_the_next_stay_starts_is_kept(self):
        for order in (('a', 'b'), ('b', 'a')):                    # whichever page comes first
            got = self.rows([ev('1990-01-01', 'Springfield'),
                             ev('1990-02-01', 'Springfield', 'moved-out', page=order[0]),
                             ev('1990-02-01', 'Shelbyville', 'moved-in', page=order[1])])
            self.assertEqual(got, [('Springfield', '1990-01-01', '1990-01-01', [], ['1990-02-01']),
                                   ('Shelbyville', '1990-02-01', '1990-02-01', ['1990-02-01'], [])], order)

    def test_a_move_in_belongs_to_one_stay_only(self):
        got = self.rows([ev('1990-01-01', 'Springfield', 'moved-in', page='a'),
                         ev('1990-01-01', 'Shelbyville', page='b'), ev('1990-01-01', 'Springfield', page='c')])
        self.assertEqual([r[3] for r in got], [['1990-01-01'], [], []])

    def test_moving_between_two_homes_of_one_town_is_no_move_of_town(self):
        groups = places.parse_groups(groups_text() + '7 | Red House | home | Springfield\n', 7)
        items = [ev('1990-01-01', 'Blue House'), ev('1990-06-01', 'Blue House', 'moved-out'),
                 ev('1990-06-02', 'Red House', 'moved-in'), ev('1991-01-01', 'Red House')]
        town = places.timeline(items, groups, 'city')
        self.assertEqual([(r['place'], r['first'], r['last'], r['moved_in'], r['moved_out']) for r in town],
                         [('Springfield', '1990-01-01', '1991-01-01', [], [])])
        home = places.timeline(items, groups, 'home')
        self.assertEqual([(r['place'], r['moved_in'], r['moved_out']) for r in home],
                         [('Blue House', [], ['1990-06-01']), ('Red House', ['1990-06-02'], [])])

    def test_a_move_out_with_no_stay_before_it_is_in_no_row(self):
        self.assertEqual(self.rows([ev('1990-02-01', 'Springfield', 'moved-out')]), [])

    def test_an_address_is_evidence_of_living_there(self):
        self.assertEqual(self.rows([ev('1990-02-01', 'Springfield', 'address')]),
                         [('Springfield', '1990-02-01', '1990-02-01', [], [])])

    def test_workup_counts_from_the_start_of_the_stay_before(self):
        rows = places.timeline([ev('1988-01-01', 'Shelbyville', 'plans'), ev('1989-01-01', 'Springfield'),
                                ev('1989-06-01', 'Shelbyville', 'considers'), ev('1990-01-01', 'Shelbyville')],
                               self.groups, 'city')
        self.assertEqual([r['workup_from'] for r in rows], [None, '1989-06-01'])

    def test_every_date_is_checked(self):
        for relation in ('plans', 'moved-out', 'lives', 'stays', 'lived'):
            with self.assertRaises(ValueError, msg=relation):
                places.timeline([ev('1999-02-29', 'Springfield', relation)], self.groups, 'city')
            with self.assertRaises(ValueError, msg=relation):
                places.others([ev('2000-02-30', 'Springfield', relation)], self.groups)

    def test_refusals(self):
        with self.assertRaises(ValueError):
            places.timeline(self.mentions(), self.groups, 'room')
        with self.assertRaises(ValueError):
            places.timeline([ev('1990-01-01', 'Atlantis')], self.groups, 'city')

    def test_others_lists_what_is_not_a_residence(self):
        got = places.others(self.mentions(), self.groups)
        self.assertEqual([(m['date'], m['place']) for m in got['stays']], [('1990-06-01', 'Shelbyville')])
        self.assertEqual(got['never_lived'], [])
        got = places.others(self.mentions() + [ev('1992-01-01', 'Dorm', 'considers'),
                                               ev('1993-01-01', 'Springfield', 'plans')], self.groups)
        self.assertEqual(got['never_lived'], [])                  # both were lived in at some time
        self.groups = places.parse_groups(groups_text() + '7 | Ogdenville | city | -\n', 7)
        got = places.others(self.mentions() + [ev('1992-01-01', 'Ogdenville', 'considers'),
                                               ev('1992-02-01', 'Ogdenville', 'plans')], self.groups)
        self.assertEqual(got['never_lived'], [{'place': 'Ogdenville', 'first': '1992-01-01', 'last': '1992-02-01',
                                               'mentions': 2}])

    def test_a_town_the_author_looks_back_on_or_left_was_lived_in(self):
        for relation in ('lived', 'moved-out'):
            got = places.others([ev('1992-01-01', 'Shelbyville', 'plans'), ev('1993-01-01', 'Shelbyville', relation)],
                                self.groups)
            self.assertEqual(got['never_lived'], [], relation)
            self.assertEqual(got['recalled'], [{'place': 'Shelbyville', 'first': '1993-01-01', 'last': '1993-01-01',
                                                'mentions': 1}], relation)
        got = places.others([ev('1990-01-01', 'Shelbyville'), ev('1993-01-01', 'Shelbyville', 'lived')], self.groups)
        self.assertEqual(got['recalled'], [])                     # it has a stay row already

    def test_others_takes_any_iterable(self):
        got = places.others(iter([ev('1990-06-01', 'Shelbyville', 'stays')]), self.groups)
        self.assertEqual(len(got['stays']), 1)


if __name__ == '__main__':
    unittest.main()
