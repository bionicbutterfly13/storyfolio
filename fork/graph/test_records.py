import unittest

import records

SHA = 'a' * 64


def rec(**over):
    r = {
        'pages': [{'id': 'p1', 'text_sha256': SHA, 'date': '2020-01-01'},
                  {'id': 'p2', 'text_sha256': 'b' * 64, 'date': '2020-01-02'}],
        'reader': 'r1',
        'entities': [
            {'ref': 'a', 'type': 'person', 'name': 'Ann'},
            {'ref': 'b', 'type': 'place', 'name': 'Springfield', 'kind': 'town', 'match': 7, 'unsure': True,
             'note': 'home town'},
        ],
        'relations': [{'from': 'a', 'to': 'b', 'type': 'Lives In', 'start': '2019-05', 'end': None}],
    }
    r.update(over)
    return r


class ParseRecord(unittest.TestCase):
    def test_valid_record_is_normalized(self):
        r = records.parse_record(rec())
        self.assertEqual(r.unit, 'p1')                      # a unit is named by its first page by default
        self.assertEqual(r.pages, (('p1', SHA, '2020-01-01'), ('p2', 'b' * 64, '2020-01-02')))
        a, b = r.entities
        self.assertEqual((a.ref, a.type, a.name, a.kind, a.match, a.status, a.note),
                         ('a', 'person', 'Ann', None, None, 'kept', None))
        self.assertEqual((b.kind, b.match, b.status, b.note), ('town', 7, 'unsure', 'home town'))
        (rel,) = r.relations
        self.assertEqual((rel.src, rel.dst, rel.type, rel.start, rel.end, rel.status),
                         ('a', 'b', 'lives-in', '2019-05', None, 'kept'))

    def test_explicit_unit_and_ruleset(self):
        r = records.parse_record(rec(unit='entry-9', ruleset='v3'))
        self.assertEqual((r.unit, r.ruleset), ('entry-9', 'v3'))

    def test_unit_with_nothing_is_valid(self):
        r = records.parse_record(rec(entities=[], relations=[]))
        self.assertEqual((r.entities, r.relations, r.topics), ((), (), ()))

    def test_author_is_a_reserved_ref(self):
        r = records.parse_record(rec(relations=[{'from': 'author', 'to': 'b', 'type': 'lived-in'}]))
        self.assertEqual(r.relations[0].src, 'author')
        with self.assertRaisesRegex(ValueError, 'reserved'):
            records.parse_record(rec(entities=[{'ref': 'author', 'type': 'person', 'name': 'Me'}], relations=[]))

    def test_status(self):
        ents = [{'ref': 'a', 'type': 'person', 'name': 'A', 'set_aside': 'date rule 1'},
                {'ref': 'b', 'type': 'person', 'name': 'B', 'unsure': True, 'set_aside': 'rule 2'}]
        a, b = records.parse_record(rec(entities=ents, relations=[])).entities
        self.assertEqual((a.status, a.reason), ('set-aside', 'date rule 1'))
        self.assertEqual(b.status, 'set-aside')             # set aside wins over unsure

    def test_maybe_same_marks_an_unresolved_match(self):
        ents = [{'ref': 'a', 'type': 'person', 'name': 'Jo', 'maybe': [3, 4]}]
        (a,) = records.parse_record(rec(entities=ents, relations=[])).entities
        self.assertEqual((a.match, a.maybe), (None, (3, 4)))
        with self.assertRaisesRegex(ValueError, 'match and maybe'):
            records.parse_record(rec(entities=[{'ref': 'a', 'type': 'person', 'name': 'Jo', 'match': 3,
                                                'maybe': [4]}], relations=[]))

    def test_topics(self):
        r = records.parse_record(rec(ruleset='v3', topics=[{'topic': 'moves', 'role': 'plain'},
                                                           {'topic': 'health', 'role': None, 'unsure': True}]))
        self.assertEqual([(t.topic, t.role, t.status) for t in r.topics],
                         [('moves', 'plain', 'kept'), ('health', None, 'unsure')])
        with self.assertRaisesRegex(ValueError, 'ruleset'):
            records.parse_record(rec(topics=[{'topic': 'moves', 'role': 'plain'}]))

    def test_every_problem_is_reported(self):
        bad = rec(pages=[{'id': 'p1', 'text_sha256': 'xyz', 'date': '2020'}], entities=[{'ref': 'a', 'type': 'robot', 'name': ''}],
                  relations=[{'from': 'a', 'to': 'zz', 'type': 'knows', 'start': '2019-13'}])
        with self.assertRaises(ValueError) as cm:
            records.parse_record(bad)
        msg = str(cm.exception)
        for part in ('text_sha256', 'date must', 'unknown type', 'empty name', 'unknown ref', 'start'):
            self.assertIn(part, msg)

    def test_pages_required_and_unique(self):
        with self.assertRaisesRegex(ValueError, 'at least one page'):
            records.parse_record(rec(pages=[]))
        with self.assertRaisesRegex(ValueError, 'twice'):
            records.parse_record(rec(pages=[{'id': 'p1', 'text_sha256': SHA, 'date': '2020-01-01'},
                                            {'id': 'p1', 'text_sha256': SHA, 'date': '2020-01-01'}]))

    def test_duplicate_ref_refused(self):
        ents = [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'a', 'type': 'person', 'name': 'Bo'}]
        with self.assertRaisesRegex(ValueError, 'duplicate ref'):
            records.parse_record(rec(entities=ents, relations=[]))

    def test_match_must_be_positive_int(self):
        for m in (0, -1, '7', True, 1.5):
            ents = [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': m}]
            with self.assertRaisesRegex(ValueError, 'match'):
                records.parse_record(rec(entities=ents, relations=[]))

    def test_relation_to_itself_refused(self):
        with self.assertRaisesRegex(ValueError, 'itself'):
            records.parse_record(rec(relations=[{'from': 'a', 'to': 'a', 'type': 'knows'}]))

    def test_end_before_start_refused(self):
        with self.assertRaisesRegex(ValueError, 'end before start'):
            records.parse_record(rec(relations=[{'from': 'a', 'to': 'b', 'type': 'knows', 'start': '2020',
                                                 'end': '2019-12-31'}]))

    def test_unknown_keys_refused(self):
        with self.assertRaisesRegex(ValueError, 'unknown key'):
            records.parse_record(rec(extra=1))
        with self.assertRaisesRegex(ValueError, 'unknown key'):
            records.parse_record(rec(entities=[{'ref': 'a', 'type': 'person', 'name': 'A', 'x': 1}], relations=[]))

    def test_errors_do_not_echo_values(self):
        secret = 'Zelda Quux'
        bad = rec(entities=[{'ref': secret, 'type': 'person', 'name': 'A'}, {'ref': secret, 'type': 'person',
                                                                            'name': 'B', secret: 1}],
                  relations=[{'from': secret + 'x', 'to': [secret], 'type': 'knows'}])
        with self.assertRaises(ValueError) as cm:
            records.parse_record(bad)
        self.assertNotIn('Zelda', str(cm.exception))

    def test_malformed_values_are_errors_not_crashes(self):
        for bad in (rec(relations=[{'from': ['a'], 'to': {'x': 1}, 'type': 'knows'}]),
                    rec(entities=[{'ref': 'a', 'type': 'person', 'name': 'A', 'maybe': [[1]]}], relations=[]),
                    rec(entities=[{'ref': ['a'], 'type': 'person', 'name': 'A'}], relations=[])):
            with self.assertRaises(ValueError):
                records.parse_record(bad)

    def test_field_length_limit(self):
        with self.assertRaisesRegex(ValueError, 'longer than'):
            records.parse_record(rec(entities=[{'ref': 'a', 'type': 'person', 'name': 'x' * 201}], relations=[]))


class Dates(unittest.TestCase):
    def test_partial_dates(self):
        for d in ('2019', '2019-05', '2019-05-31', '2020-02-29'):
            self.assertTrue(records.valid_date(d), d)
        for d in ('19', '2019-5', '2019-02-30', '2019-00', 'May 2019', ''):
            self.assertFalse(records.valid_date(d), d)

    def test_date_bounds(self):
        self.assertEqual(records.date_low('2019'), '2019-01-01')
        self.assertEqual(records.date_high('2019-02'), '2019-02-28')
        self.assertEqual(records.date_high('2020-02'), '2020-02-29')


class RelationType(unittest.TestCase):
    def test_normalized(self):
        self.assertEqual(records.relation_type(' Works  For '), 'works-for')
        self.assertEqual(records.relation_type('sibling_of'), 'sibling-of')
        self.assertIsNone(records.relation_type('!!'))


if __name__ == '__main__':
    unittest.main()
