import copy
import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest import mock

import rules


def topics_file():
    """A made-up topic table: one plain topic, one about a named person, one that needs the person topic."""
    return {
        'decided_by': 'owner', 'ruled': '2020-01-02', 'source': 'rulings.json',
        'plain': 'the rule is met directly',
        'principles': ['Judge each part in the light of its whole entry.'],
        'topics': [
            {'id': 't01', 'title': 'A journey', 'rule': 'The page reports a journey.', 'needs': None,
             'place': {'1': 'planned', '2': 'dream', '3': 'not-counted', '4': 'entry', '5': 'owner', '6': 'planned'},
             'roles': {'planned': {'kind': 'counts', 'label': 'planned, not made'},
                       'dream': {'kind': 'sub-element', 'label': 'dreamt'}}},
            {'id': 't02', 'title': 'The named person', 'rule': 'This person is named or clearly meant.',
             'needs': None, 'place': {'1': 'entry'}, 'roles': {}},
            {'id': 't02L', 'title': 'Last contact with the named person', 'rule': 'A vow to end contact.',
             'needs': 't02', 'place': {'1': 'after'},
             'roles': {'after': {'kind': 'counts', 'label': 'repeats an earlier vow'}}},
        ]}


def row(n, description, words='as recommended'):
    return {'row': n, 'description': description, 'owner_words_in_short': words}


def rulings_file():
    return {
        'readme': 'not a topic: has no rows',
        't01': {'complete': True, 'rows': [row(1, 'a journey is planned'), row(2, 'a journey in a dream'),
                                           row(3, 'a commute'), row(4, 'someone else may be travelling'),
                                           row(5, 'the place name is unreadable'),
                                           row(6, 'a journey is booked')]},
        't02': {'complete': True, 'rows': [row(1, 'only the first name appears')]},
        't02L': {'complete': True, 'rows': [row(1, 'the vow is repeated later')]},
        'date_rulings': [{'topic': 't02', 'ruled': '2020-01-03', 'before': '1994-01-01', 'effect': 'another-person',
                          'description': 'an earlier person has the same first name',
                          'owner_words_in_short': 'a different person'}],
    }


def built(version='v1'):
    return rules.build(rulings_file(), topics_file(), version)


class Build(unittest.TestCase):
    def test_every_ruled_row_lands_in_exactly_one_place(self):
        r = built()
        t01 = r['topics'][0]
        self.assertEqual([x['code'] for x in t01['roles']], ['plain', 'planned', 'dream'])
        self.assertEqual(t01['roles'][0], {'code': 'plain', 'kind': 'counts', 'means': 'the rule is met directly'})
        self.assertEqual(t01['roles'][1]['rulings'], [1, 6])
        self.assertEqual(t01['roles'][1]['means'],
                         'planned, not made. Covers: a journey is planned; or a journey is booked')
        self.assertEqual(t01['roles'][2], {'code': 'dream', 'kind': 'sub-element', 'rulings': [2],
                                           'means': 'dreamt. Covers: a journey in a dream'})
        self.assertEqual(t01['not_counted'], ['a commute'])
        self.assertEqual(t01['by_entry'], ['someone else may be travelling (as recommended)'])
        self.assertEqual(t01['by_owner'], ['the place name is unreadable (as recommended)'])
        self.assertEqual(t01['by_date'], [])

    def test_header_and_order(self):
        r = built('v7')
        self.assertEqual(list(r), ['version', 'decided_by', 'ruled', 'source', 'principles', 'topics'])
        self.assertEqual((r['version'], r['decided_by'], r['ruled'], r['source']),
                         ('v7', 'owner', '2020-01-02', 'rulings.json'))
        self.assertEqual(rules.topic_ids(r), ['t01', 't02', 't02L'])
        self.assertEqual(r['topics'][2]['needs'], 't02')

    def test_rulings_by_date_go_under_their_topic(self):
        r = built()
        self.assertEqual(r['topics'][1]['by_date'], [{
            'before': '1994-01-01', 'effect': 'another-person', 'ruled': '2020-01-03',
            'means': 'on pages dated before 1994-01-01: an earlier person has the same first name '
                     '(in short: a different person)'}])
        self.assertEqual(r['topics'][2]['by_date'], [])

    def test_build_stops_when_a_ruling_would_be_lost_or_invented(self):
        def refused(change_rulings=None, change_topics=None):
            rulings, topics = rulings_file(), topics_file()
            if change_rulings:
                change_rulings(rulings)
            if change_topics:
                change_topics(topics)
            with self.assertRaises(ValueError):
                rules.build(rulings, topics, 'v1')
        refused(lambda r: r['t01']['rows'].append(row(7, 'a ruled row nobody placed')))
        refused(change_topics=lambda t: t['topics'][0]['place'].update({'9': 'planned'}))    # placed, never ruled
        refused(lambda r: r['t01'].update(complete=False))
        refused(lambda r: r.pop('t02L'))                                                    # topic not ruled
        refused(lambda r: r.update(t03={'complete': True, 'rows': [row(1, 'x')]}))          # ruled, not in the table
        refused(change_topics=lambda t: t['topics'][0]['place'].update({'1': 'nowhere'}))    # role not defined
        refused(change_topics=lambda t: t['topics'][0]['roles'].update(
            unused={'kind': 'counts', 'label': 'no row uses it'}))
        refused(lambda r: r['date_rulings'][0].update(topic='t77'))
        refused(lambda r: r['date_rulings'][0].update(before='1994'))
        refused(lambda r: r['t01']['rows'].append(row(1, 'the same row number twice')))

    def test_build_refuses_rows_and_flags_that_are_not_what_they_seem(self):
        def refused(change_rulings=None, change_topics=None):
            rulings, topics = rulings_file(), topics_file()
            if change_rulings:
                change_rulings(rulings)
            if change_topics:
                change_topics(topics)
            with self.assertRaises(ValueError):
                rules.build(rulings, topics, 'v1')
        refused(change_topics=lambda t: t['topics'][0]['place'].update({'01': 'owner'}))    # row 1 placed twice
        refused(change_topics=lambda t: t['topics'][0]['place'].update({' 1': 'owner'}))
        refused(lambda r: r['t01'].update(complete='false'))
        refused(lambda r: r['t01'].update(complete=1))
        refused(lambda r: r['t02']['rows'][0].update(row=True))
        refused(lambda r: r['t02']['rows'][0].update(row=1.0))
        refused(lambda r: r['t02']['rows'][0].update(row=0))
        refused(lambda r: r['t02']['rows'][0].update(description=''))
        refused(lambda r: r['t02']['rows'][0].pop('owner_words_in_short'))
        refused(lambda r: r.update(date_rulings={'topic': 't02'}))

    def test_inputs_of_the_wrong_shape_are_refused_not_crashed_on(self):
        def refused(change_rulings=None, change_topics=None):
            rulings, topics = rulings_file(), topics_file()
            if change_rulings:
                change_rulings(rulings)
            if change_topics:
                change_topics(topics)
            with self.assertRaises(ValueError):
                rules.build(rulings, topics, 'v1')
        refused(change_topics=lambda t: t.update(topics={}))
        refused(change_topics=lambda t: t.update(topics=['t01', 't02', 't02L']))
        refused(change_topics=lambda t: t['topics'][0].pop('place'))
        refused(change_topics=lambda t: t['topics'][0].pop('title'))
        refused(change_topics=lambda t: t['topics'][0].update(place=['planned']))
        refused(change_topics=lambda t: t['topics'][0].update(roles=['planned']))
        refused(change_topics=lambda t: t['topics'][0]['roles'].update(planned='counts'))
        refused(change_topics=lambda t: t['topics'][0]['roles']['planned'].pop('label'))
        refused(change_topics=lambda t: t['topics'][0]['place'].update({'1': ['planned']}))
        refused(lambda r: r['t01'].update(rows={'1': 'x'}))
        refused(lambda r: r['t01'].update(rows=['a journey is planned']))
        refused(lambda r: r['date_rulings'][0].pop('description'))
        refused(lambda r: r['date_rulings'][0].pop('ruled'))

    def test_plain_is_added_by_the_build_and_cannot_be_placed_or_defined(self):
        def message(change):
            topics = topics_file()
            change(topics)
            with self.assertRaises(ValueError) as c:
                rules.build(rulings_file(), topics, 'v1')
            return str(c.exception)
        self.assertIn('plain', message(lambda t: t['topics'][0]['place'].update({'1': 'plain'})))
        self.assertIn('plain', message(lambda t: (t['topics'][0]['place'].update({'1': 'plain'}),
                                                  t['topics'][0]['roles'].update(
                                                      plain={'kind': 'counts', 'label': 'x'}))))

    def test_several_rulings_by_date_on_one_topic_all_land(self):
        rulings = rulings_file()
        rulings['date_rulings'].append(dict(rulings['date_rulings'][0], before='1980-06-01'))
        r = rules.build(rulings, topics_file(), 'v1')
        self.assertEqual([d['before'] for d in r['topics'][1]['by_date']], ['1994-01-01', '1980-06-01'])


class Check(unittest.TestCase):
    def test_a_built_rule_set_passes(self):
        self.assertIs(rules.check(built()), None)

    def test_check_refuses_broken_rule_sets(self):
        def broken(change):
            x = built()
            change(x)
            with self.assertRaises(ValueError):
                rules.check(x)
        broken(lambda x: x.pop('version'))
        broken(lambda x: x['topics'].append(copy.deepcopy(x['topics'][0])))
        broken(lambda x: x['topics'][0].update(id='journey'))
        broken(lambda x: x['topics'][0]['roles'].pop(0))                       # the first role must be plain
        broken(lambda x: x['topics'][0]['roles'].append(copy.deepcopy(x['topics'][0]['roles'][1])))
        broken(lambda x: x['topics'][0]['roles'][1].update(kind='maybe'))
        broken(lambda x: x['topics'][0]['roles'][1].update(code='Bad Code'))
        broken(lambda x: x['topics'][0]['roles'][1].update(means=''))
        broken(lambda x: x['topics'][0].pop('by_owner'))
        broken(lambda x: x['topics'][0].pop('by_date'))
        broken(lambda x: x['topics'][0].update(needs='t99'))
        broken(lambda x: x['topics'][0].update(needs='t02'))                   # needs a topic that comes later
        broken(lambda x: x['topics'][1]['by_date'][0].update(before='1994'))
        broken(lambda x: x['topics'][1]['by_date'][0].update(before='1994-02-30'))
        broken(lambda x: x['topics'][1]['by_date'][0].update(effect='other'))
        broken(lambda x: x['topics'][1]['by_date'][0].update(means=''))

    def test_check_refuses_values_of_the_wrong_kind(self):
        def broken(change):
            x = built()
            change(x)
            with self.assertRaises(ValueError):
                rules.check(x)
        broken(lambda x: x['topics'][0].update(rule=None))
        broken(lambda x: x['topics'][0].update(title=''))
        broken(lambda x: x['topics'][0].update(not_counted='a commute'))
        broken(lambda x: x['topics'][0].update(by_entry=[1]))
        broken(lambda x: x['topics'][0].update(by_owner=['']))
        broken(lambda x: x['topics'][0].update(by_date={}))
        broken(lambda x: x['topics'][0].update(roles={}))
        broken(lambda x: x['topics'][0].update(needs=1))
        broken(lambda x: x.update(topics={}))
        broken(lambda x: x.update(topics=['t01']))
        broken(lambda x: x.update(principles='one principle'))
        broken(lambda x: x.update(principles=[None]))
        broken(lambda x: x.update(version=''))
        broken(lambda x: x.update(version=2))
        broken(lambda x: x['topics'][0].update(id='t01\n'))
        broken(lambda x: x['topics'][0]['roles'][1].update(code='planned\n'))
        broken(lambda x: x['topics'][1]['by_date'][0].update(before='1994-01-01\n'))
        broken(lambda x: x['topics'][0]['roles'][1].update(rulings=[True, 6.0]))
        broken(lambda x: x['topics'][0]['roles'][1].update(rulings='16'))
        with self.assertRaises(ValueError):
            rules.check(['not', 'an', 'object'])

    def test_load_reads_and_checks(self):
        with tempfile.TemporaryDirectory() as d:
            good, bad = os.path.join(d, 'good.json'), os.path.join(d, 'bad.json')
            with open(good, 'w', encoding='utf-8') as f:
                json.dump(built(), f)
            broken = built()
            broken.pop('principles')
            with open(bad, 'w', encoding='utf-8') as f:
                json.dump(broken, f)
            self.assertEqual(rules.load(good), built())
            with self.assertRaises(ValueError):
                rules.load(bad)


class Labels(unittest.TestCase):
    def setUp(self):
        self.roles = rules.roles(built())

    def test_roles(self):
        self.assertEqual(self.roles['t01'], {'plain': 'counts', 'planned': 'counts', 'dream': 'sub-element'})
        self.assertEqual(self.roles['t02'], {'plain': 'counts'})

    def test_parse_label(self):
        self.assertEqual(rules.parse_label('t01.planned', self.roles), ('t01', 'planned', False))
        self.assertEqual(rules.parse_label('t02.plain?', self.roles), ('t02', 'plain', True))
        for bad in ('t01', 't01.nope', 't99.plain', 'planned', 't01.', '.plain', '', 't01.planned??'):
            with self.assertRaises(ValueError, msg=bad):
                rules.parse_label(bad, self.roles)

    def test_parse_label_never_repeats_the_rejected_text(self):
        for bad in ('pasted-secret', 't01.pasted-secret', 'pasted-secret.plain?'):
            with self.assertRaises(ValueError) as cm:
                rules.parse_label(bad, self.roles)
            self.assertNotIn('secret', str(cm.exception))


class ApplyDates(unittest.TestCase):
    def setUp(self):
        self.rules = built()
        self.labels = {'t02': 1, 't02L': 2, 't01': 3}

    def test_a_page_before_the_date_loses_the_topic_and_what_needs_it(self):
        kept, aside = rules.apply_dates(self.labels, '1993-12-31T23:59:00.000', self.rules)
        self.assertEqual(kept, {'t01': 3})
        self.assertEqual(aside, {'t02': 'another-person', 't02L': 'another-person'})

    def test_a_page_on_or_after_the_date_keeps_everything(self):
        for day in ('1994-01-01', '1994-01-01T00:00:00.000', '2016-12-21T10:00:00.000'):
            self.assertEqual(rules.apply_dates(self.labels, day, self.rules), (self.labels, {}))

    def test_topics_without_a_rule_by_date_are_left_alone(self):
        self.assertEqual(rules.apply_dates({'t01': 1}, '1989-05-22', self.rules), ({'t01': 1}, {}))
        # the dependent label alone, without the topic it needs, is still set aside before the date
        self.assertEqual(rules.apply_dates({'t02L': 1}, '1989-05-22', self.rules),
                         ({}, {'t02L': 'another-person'}))

    def test_the_input_is_not_changed(self):
        rules.apply_dates(self.labels, '1989-05-22', self.rules)
        self.assertEqual(self.labels, {'t02': 1, 't02L': 2, 't01': 3})

    def test_a_page_date_that_is_not_a_date_is_refused(self):
        for bad in ('', None, '1993', '22 May 1989', '1993-02-30', '1993-13-01T00:00:00', '1993-12-31garbage',
                    '1993-12-31T25:00:00', '1993-12-31T', '1993-12-31 10:00:00', '1993-12-31\n', 19931231):
            with self.assertRaises(ValueError, msg=repr(bad)):
                rules.apply_dates(self.labels, bad, self.rules)

    def test_every_rule_by_date_of_a_topic_is_applied_whatever_their_order(self):
        for at in (0, 1):
            r = built()
            r['topics'][1]['by_date'].insert(at, {'before': '2000-01-01', 'effect': 'another-person', 'ruled': 'x',
                                                  'means': 'a second rule'})
            self.assertEqual(rules.apply_dates({'t02': 1}, '1999-06-01', r), ({}, {'t02': 'another-person'}), at)
            self.assertEqual(rules.apply_dates({'t02': 1}, '1989-06-01', r), ({}, {'t02': 'another-person'}), at)
            self.assertEqual(rules.apply_dates({'t02': 1}, '2000-01-01', r), ({'t02': 1}, {}), at)

    def test_the_earliest_matching_rule_names_the_effect(self):
        r = built()
        r['topics'][1]['by_date'].append({'before': '2000-01-01', 'effect': 'another-person', 'ruled': 'x',
                                         'means': 'a second rule'})
        self.assertEqual(rules.apply_dates({'t02': 1}, '1999-06-01', r), ({}, {'t02': 'another-person'}))
        self.assertEqual(rules.apply_dates({'t02': 1}, '2000-01-01', r), ({'t02': 1}, {}))


class Render(unittest.TestCase):
    def setUp(self):
        self.rules = built()

    def test_render_holds_every_role_and_list_but_not_the_rules_by_date(self):
        text = rules.render(self.rules)
        self.assertIn('RULE SET version v1', text)
        for t in self.rules['topics']:
            for role in t['roles']:
                self.assertIn('%s.%s' % (t['id'], role['code']), text)
        self.assertIn('t01.dream  [sub-element]', text)
        self.assertIn('Does not count: a commute', text)
        self.assertIn('someone else may be travelling', text)
        self.assertIn('the place name is unreadable', text)
        self.assertIn('Only together with a t02 label on the same part.', text)
        self.assertNotIn('1994', text)            # judges are not told the rules by date
        self.assertNotIn('earlier person', text)

    def test_names_lines_are_shown_only_when_given(self):
        self.assertIn('NAMES LINE', rules.render(self.rules, names={'t02': 'NAMES LINE'}))
        self.assertNotIn('NAMES LINE', rules.render(self.rules))

    def test_summary_is_one_line_per_topic(self):
        lines = rules.summary(self.rules).splitlines()
        self.assertEqual(len(lines), 3)
        self.assertEqual(lines[0], 't01  A journey: plain planned dream')

    def test_counts(self):
        self.assertEqual(rules.counts(self.rules), {'topics': 3, 'roles': 6, 'sub_elements': 1, 'not_counted': 1,
                                                    'by_entry': 2, 'by_owner': 1, 'by_date': 1})


class CommandLine(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.rulings, self.topics, self.out = (os.path.join(self.dir.name, n)
                                               for n in ('rulings.json', 'topics.json', 'rules.json'))
        for path, obj in ((self.rulings, rulings_file()), (self.topics, topics_file())):
            with open(path, 'w', encoding='utf-8') as f:
                json.dump(obj, f)

    def run_main(self, *argv):
        buf = io.StringIO()
        with redirect_stdout(buf):
            rules.main(list(argv))
        return buf.getvalue()

    def build(self, version='v1', *more):
        return self.run_main('build', '--rulings', self.rulings, '--topics', self.topics, '--version', version,
                             '--out', self.out, *more)

    def read_out(self):
        with open(self.out, encoding='utf-8') as f:
            return json.load(f)

    def test_build_writes_the_rule_set_and_prints_numbers_only(self):
        printed = self.build()
        self.assertEqual(self.read_out(), built())
        self.assertEqual(os.stat(self.out).st_mode & 0o777, 0o600)
        self.assertIn('version v1', printed)
        self.assertIn('topics: 3', printed)
        self.assertNotIn('journey', printed)

    def test_write_new_through_a_link_then_dot_dot_keeps_its_temporary_file_outside(self):
        repo, data = os.path.join(self.dir.name, 'repo'), os.path.join(self.dir.name, 'data')
        os.makedirs(os.path.join(repo, '.git'))
        os.makedirs(os.path.join(data, 'sub'))
        os.symlink(os.path.join(data, 'sub'), os.path.join(repo, 'link'))
        made = []
        real_mkstemp = rules.tempfile.mkstemp

        def spy(*a, **kw):
            made.append(os.path.realpath(kw['dir']))
            return real_mkstemp(*a, **kw)
        with mock.patch('rules.tempfile.mkstemp', side_effect=spy):
            rules.write_new(os.path.join(repo, 'link', '..', 'rules.json'), '{}')
        self.assertEqual(made, [os.path.realpath(data)])
        self.assertTrue(os.path.exists(os.path.join(data, 'rules.json')))
        self.assertEqual(sorted(os.listdir(repo)), ['.git', 'link'])

    def test_render_prints_the_rule_set_for_a_judge(self):
        self.build()
        names = os.path.join(self.dir.name, 'names.json')
        with open(names, 'w', encoding='utf-8') as f:
            json.dump({'t02': 'NAMES LINE'}, f)
        printed = self.run_main('render', '--rules', self.out, '--names', names)
        self.assertEqual(printed.rstrip('\n'), rules.render(built(), {'t02': 'NAMES LINE'}))
        with open(names, 'w', encoding='utf-8') as f:
            json.dump({'t02': 7}, f)
        with self.assertRaises(SystemExit):
            self.run_main('render', '--rules', self.out, '--names', names)

    def test_build_does_not_replace_a_rule_set_unless_told_to(self):
        self.build()
        with self.assertRaises(SystemExit):
            self.build('v2')
        self.assertEqual(self.read_out()['version'], 'v1')
        self.build('v2', '--replace')
        self.assertEqual(self.read_out()['version'], 'v2')

    def test_replacing_needs_a_new_version(self):
        self.build()
        with self.assertRaises(SystemExit):
            self.build('v1', '--replace')

    def test_build_refuses_to_write_over_an_input(self):
        with self.assertRaises(SystemExit):
            self.run_main('build', '--rulings', self.rulings, '--topics', self.topics, '--version', 'v1',
                          '--out', self.topics, '--replace')
        with open(self.topics, encoding='utf-8') as f:
            self.assertEqual(json.load(f), topics_file())

    def test_build_reports_a_lost_ruling_and_writes_nothing(self):
        broken = rulings_file()
        broken['t01']['rows'].append(row(7, 'nobody placed this'))
        with open(self.rulings, 'w', encoding='utf-8') as f:
            json.dump(broken, f)
        with self.assertRaises(SystemExit):
            self.build()
        self.assertFalse(os.path.exists(self.out))

    def test_a_key_given_twice_in_an_input_is_refused(self):
        text = json.dumps(topics_file()).replace('"1": "planned"', '"1": "planned", "1": "dream"', 1)
        self.assertIn('"1": "dream"', text)
        with open(self.topics, 'w', encoding='utf-8') as f:
            f.write(text)
        with self.assertRaises(SystemExit):
            self.build()
        self.assertFalse(os.path.exists(self.out))

    def test_check_passes_on_what_build_wrote(self):
        self.build()
        printed = self.run_main('check', '--rules', self.out)
        self.assertIn('by_date: 1', printed)
        self.run_main('check', '--rules', self.out, '--rulings', self.rulings, '--topics', self.topics)

    def test_check_fails_when_the_file_is_not_what_the_rulings_build(self):
        self.build()
        changed = rulings_file()
        changed['t01']['rows'][2]['description'] = 'a commute or an errand'
        with open(self.rulings, 'w', encoding='utf-8') as f:
            json.dump(changed, f)
        with self.assertRaises(SystemExit):
            self.run_main('check', '--rules', self.out, '--rulings', self.rulings, '--topics', self.topics)

    def test_same_rule_set_tells_json_types_apart(self):
        a, b = built(), built()
        self.assertTrue(rules.same_rule_set(a, b))
        b['topics'][0]['roles'][1]['rulings'] = [True, 6.0]
        self.assertEqual(a, b)                       # Python calls these equal; JSON does not
        self.assertFalse(rules.same_rule_set(a, b))

    def test_build_without_replace_never_overwrites_a_file_that_appears_meanwhile(self):
        real_build = rules.build

        def build_while_another_writer_finishes(*args):
            with open(self.out, 'w', encoding='utf-8') as f:
                f.write('written by someone else')
            return real_build(*args)
        with mock.patch.object(rules, 'build', build_while_another_writer_finishes):
            with self.assertRaises(SystemExit):
                self.build()
        with open(self.out, encoding='utf-8') as f:
            self.assertEqual(f.read(), 'written by someone else')
        self.assertEqual(sorted(os.listdir(self.dir.name)), ['rules.json', 'rulings.json', 'topics.json'])

    def test_check_needs_both_sources_or_neither(self):
        self.build()
        with self.assertRaises(SystemExit):
            self.run_main('check', '--rules', self.out, '--rulings', self.rulings)

    def test_check_fails_on_a_broken_file(self):
        broken = built()
        broken['topics'][0]['roles'].pop(0)
        with open(self.out, 'w', encoding='utf-8') as f:
            json.dump(broken, f)
        with self.assertRaises(SystemExit):
            self.run_main('check', '--rules', self.out)


if __name__ == '__main__':
    unittest.main()
