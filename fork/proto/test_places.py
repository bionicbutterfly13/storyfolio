import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

import places
from test_batches import load, make_pass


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


def mention(relation, place, level='city', inside=None, unsure=False):
    return {'relation': relation, 'unsure': unsure, 'place': place, 'in': inside, 'level': level, 'when': None,
            'with': None}


class Commands(unittest.TestCase):
    """list, groups and table on a made-up pass of mentions: segments on pages p1..p3."""
    ORDER = {'p1': '2001-02-03T10:00:00.000', 'p2': '2002-06-01T10:00:00.000', 'p3': '2003-01-09T10:00:00.000'}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.order = self.path('order.jsonl')
        with open(self.order, 'w') as f:
            for p, t in self.ORDER.items():
                f.write(json.dumps({'id': p, 'ts': t}) + '\n')
        given = {'s:1|p1': [mention('lives', 'Springfield'), mention('lives', 'the Blue House', 'home', 'Springfield')],
                 's:1|p2': [mention('plans', 'Shelbyville'), mention('detail', None, None)],
                 's:2|p3': [mention('moved-in', 'Shelbyville')]}
        make_pass(self.path('M'), [{'id': k, 'page': k.split('|')[1]} for k in given], {'kind': 'mentions'}, given)
        self.common = ['--mentions', self.path('M'), '--order', self.order]

    def path(self, name):
        return os.path.join(self.tmp.name, name)

    def run_cmd(self, argv, stdin=''):
        out = io.StringIO()
        with redirect_stdout(out), mock.patch('sys.stdin', io.StringIO(stdin)):
            places.main(argv)
        return out.getvalue()

    def test_list_numbers_the_places_for_the_joiner(self):
        text = self.run_cmd(['list'] + self.common)
        self.assertIn('3 places', text)
        self.assertIn('Springfield', text)                    # the joiner's own list: names are shown

    def test_groups_then_table(self):
        stored = load(os.path.join(self.path('M'), 'answers', 'A01-01.json'))['answers']
        doc = load(os.path.join(self.path('M'), 'batches.json'))
        numbered = places.numbered_places(places.all_mentions([(doc, stored)], list(self.ORDER.items())))
        order = [p['place'] for _, p in numbered]
        lines = ''.join('%d | %s | %s | %s\n' % (n, {'Springfield': 'Springfield', 'the Blue House': 'Blue House',
                                                     'Shelbyville': 'Shelbyville'}[name],
                                                 'home' if 'Blue' in name else 'city',
                                                 'Springfield' if 'Blue' in name else '-')
                        for n, name in enumerate(order, 1))
        out = self.run_cmd(['groups'] + self.common + ['--out', self.path('groups.json')], stdin=lines)
        self.assertIn('groups 3', out)
        with self.assertRaises(SystemExit):                    # saved once unless --replace
            self.run_cmd(['groups'] + self.common + ['--out', self.path('groups.json')], stdin=lines)
        with self.assertRaises(SystemExit) as cm:              # every place in exactly one group
            self.run_cmd(['groups'] + self.common + ['--out', self.path('g2.json')], stdin='1 | A | city | -\n')
        self.assertIn('NOT SAVED', str(cm.exception))
        text = self.run_cmd(['table'] + self.common + ['--groups', self.path('groups.json'), '--out',
                                                       self.path('table.md'), '--link-format', 'https://example.org/%s'])
        self.assertNotIn('Springfield', text)                  # counts only on the screen
        self.assertIn('town rows 2', text)
        with open(self.path('table.md'), encoding='utf-8') as f:
            table = f.read()
        self.assertIn('[February 3, 2001](https://example.org/p1)', table)
        self.assertIn('| Shelbyville |', table)
        self.assertIn('June 1, 2002', table)                   # planned from

    def test_mentions_of_one_day_follow_the_page_order_not_the_page_ids(self):
        rows = [('a', '2001-01-01T08:00:00.000'), ('c', '2001-01-01T09:00:00.000'), ('b', '2001-01-01T20:00:00.000')]
        doc = {'items': {'s:%s|%s' % (p, p): {'page': p} for p, _ in rows}}
        got = {'s:a|a': [mention('lives', 'Xtown')], 's:c|c': [mention('lives', 'Xtown')],
               's:b|b': [mention('lives', 'Ytown')]}
        found = places.all_mentions([(doc, got)], rows)
        numbered = places.numbered_places(found)
        groups = places.parse_groups(''.join('%d | %s | city | -\n' % (n, p['place']) for n, p in numbered), 2)
        items, _ = places.joined(found, groups, numbered)
        self.assertEqual([r['place'] for r in places.timeline(items, groups, 'city')], ['Xtown', 'Ytown'])
        self.assertEqual([r['place'] for r in places.stays(items)], ['Xtown', 'Ytown'])

    def test_segments_of_one_page_follow_their_lines_whatever_the_pass_order(self):
        rows = [('q', '2001-01-01T08:00:00.000'), ('p', '2001-01-05T08:00:00.000')]
        doc = {'items': {'s:0|q': {'page': 'q', 'from': 1, 'to': 2}, 's:1|p': {'page': 'p', 'from': 1, 'to': 2},
                         's:2|p': {'page': 'p', 'from': 3, 'to': 5}}}
        first = (doc, {'s:0|q': [mention('lives', 'Xtown')], 's:1|p': [mention('moved-out', 'Xtown')]})
        later = (doc, {'s:2|p': [mention('lives', 'Xtown')]})        # the author came back, lower on the page
        for passes in ([first, later], [later, first]):
            found = places.all_mentions(passes, rows)
            numbered = places.numbered_places(found)
            groups = places.parse_groups('1 | Xtown | city | -\n', 1)
            items, _ = places.joined(found, groups, numbered)
            self.assertEqual(len(places.timeline(items, groups, 'city')), 2)

    def test_segments_on_one_line_of_a_page_have_one_order_whatever_the_pass_order(self):
        rows = [('q', '2001-01-01T08:00:00.000'), ('p', '2001-01-05T08:00:00.000')]
        doc = {'items': {'s:0|q': {'page': 'q'}, 'a:1|p': {'page': 'p'}, 'b:1|p': {'page': 'p', 'from': 1, 'to': 2}}}
        first = (doc, {'s:0|q': [mention('lives', 'Xtown')], 'a:1|p': [mention('moved-out', 'Xtown')]})
        other = (doc, {'b:1|p': [mention('lives', 'Xtown')]})
        got = []
        for passes in ([first, other], [other, first]):
            found = places.all_mentions(passes, rows)
            numbered = places.numbered_places(found)
            groups = places.parse_groups('1 | Xtown | city | -\n', 1)
            items, _ = places.joined(found, groups, numbered)
            got.append(places.timeline(items, groups, 'city'))
        self.assertEqual(got[0], got[1])

    def test_a_move_out_of_a_home_goes_to_the_stay_it_ends_not_a_later_return(self):
        groups = places.parse_groups('1 | Xtown | city | -\n2 | Xhome | home | Xtown\n3 | Ytown | city | -\n', 3)
        day = '2001-01-05'

        def m(relation, place, line):
            return dict(mention(relation, place), date=day, page='p', pos=0, line=line, seg='s:%d|p' % line)
        items = [m('lives', 'Xhome', 1), m('moved-out', 'Xhome', 3), m('lives', 'Ytown', 5), m('lives', 'Xtown', 7)]
        towns = places.timeline(items, groups, 'city')
        self.assertEqual([(r['place'], r['moved_out']) for r in towns],
                         [('Xtown', [day]), ('Ytown', []), ('Xtown', [])])

    def test_mentions_of_one_segment_follow_the_answer_also_for_move_outs(self):
        rows = [('p', '2001-01-05T08:00:00.000')]
        doc = {'items': {'s:1|p': {'page': 'p'}}}
        answer = [mention('lives', 'Xhome', 'home', 'Xtown'), mention('moved-out', 'Xhome', 'home', 'Xtown'),
                  mention('lives', 'Ytown'), mention('lives', 'Xtown')]
        found = places.all_mentions([(doc, {'s:1|p': answer})], rows)
        self.assertEqual([m['n'] for m in found], [0, 1, 2, 3])
        numbered = places.numbered_places(found)
        names = {('xhome', 'xtown', 'home'): 'Xhome', ('xtown', None, 'city'): 'Xtown', ('ytown', None, 'city'): 'Ytown'}
        lines = ''.join('%d | %s | %s | %s\n' % (n, names[p['key']], p['level'], 'Xtown' if p['level'] == 'home' else '-')
                        for n, p in numbered)
        groups = places.parse_groups(lines, len(numbered))
        items, _ = places.joined(found, groups, numbered)
        self.assertEqual([(r['place'], r['moved_out']) for r in places.timeline(items, groups, 'city')],
                         [('Xtown', ['2001-01-05']), ('Ytown', []), ('Xtown', [])])

    def test_groups_never_replace_groups_saved_meanwhile(self):
        out = self.path('groups.json')
        with open(out, 'w') as f:
            f.write('saved by the other joiner')
        real = os.path.exists
        with mock.patch('os.path.exists', side_effect=lambda p: False if p == out else real(p)):
            with self.assertRaises(SystemExit) as cm:      # its check saw no file: the write must still not replace
                self.run_cmd(['groups'] + self.common + ['--out', out], stdin='1 | A | city | -\n2 | B | city | -\n'
                                                                              '3 | C | city | -\n')
        self.assertIn('NOT SAVED', str(cm.exception))
        with open(out) as f:
            self.assertEqual(f.read(), 'saved by the other joiner')

    def test_table_never_writes_into_a_pass_it_reads(self):
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['table'] + self.common + ['--groups', self.order,
                                                    '--out', os.path.join(self.path('M'), 'places.md')])
        self.assertIn('inside a pass', str(cm.exception))

    def test_table_refuses_groups_made_for_other_places(self):
        with open(self.path('groups.json'), 'w') as f:
            json.dump({'places': 2, 'places_sha256': 'x', 'lines': ''}, f)
        with self.assertRaises(SystemExit) as cm:
            self.run_cmd(['table'] + self.common + ['--groups', self.path('groups.json'), '--out', self.path('t.md')])
        self.assertIn('join again', str(cm.exception))
        with self.assertRaises(SystemExit):
            self.run_cmd(['table'] + self.common + ['--groups', self.path('groups.json'), '--out', self.order])


if __name__ == '__main__':
    unittest.main()
