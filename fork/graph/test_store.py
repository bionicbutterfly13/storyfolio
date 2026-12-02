import os
import shutil
import tempfile
import unittest

import json

import records
import store


def json_dump(x):
    return json.dumps(x, ensure_ascii=False)


def sha(c):
    return c * 64


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, 'graph.sqlite')
        self.db = store.open_store(self.path, create=True)
        # live pages: id -> (text sha256, date)
        self.now = {'p1': (sha('a'), '2020-01-01'), 'p2': (sha('b'), '2021-03-04'), 'p3': (sha('c'), '2019-01-01')}

    def tearDown(self):
        self.db.close()
        shutil.rmtree(self.dir)

    def ingest(self, pages, entities=(), relations=(), topics=(), **extra):
        rec = {'pages': [{'id': p, 'text_sha256': self.now[p][0], 'date': self.now[p][1]} for p in pages],
               'reader': 'r1',
               'entities': list(entities), 'relations': list(relations)}
        if topics:
            rec['topics'] = list(topics)
            rec.setdefault('ruleset', 'v1')
        rec.update(extra)
        store.ingest(self.db, records.parse_record(rec), self.now)

    def id_of(self, name):
        (e,) = store.find(self.db, name, include_set_aside=True)
        return e['id']

    def test_author_exists_from_the_start(self):
        self.assertEqual(store.entity(self.db, store.AUTHOR)['name'], 'the author')

    def test_new_entities_and_relation(self):
        self.ingest(['p1'], [{'ref': 'b', 'type': 'place', 'name': 'Springfield', 'kind': 'town'}],
                    [{'from': 'author', 'to': 'b', 'type': 'lived-in', 'start': '2019'}])
        sp = self.id_of('Springfield')
        info = store.entity(self.db, sp)
        self.assertEqual((info['type'], info['kind']), ('place', 'town'))
        (rel,) = info['relations']
        self.assertEqual((rel['type'], rel['direction'], rel['other_name'], rel['start'], rel['pages'], rel['status']),
                         ('lived-in', 'in', 'the author', '2019', ['p1'], 'kept'))

    def test_page_changed_since_reading_refused(self):
        def one(pid, digest, date):
            return records.parse_record({'pages': [{'id': pid, 'text_sha256': digest, 'date': date}],
                                         'reader': 'r1', 'entities': [], 'relations': []})
        with self.assertRaisesRegex(ValueError, 'changed since'):
            store.ingest(self.db, one('p1', sha('f'), '2020-01-01'), self.now)
        with self.assertRaisesRegex(ValueError, 'not a live page'):
            store.ingest(self.db, one('p9', sha('f'), '2020-01-01'), self.now)
        with self.assertRaisesRegex(ValueError, 'new date'):
            store.ingest(self.db, one('p1', sha('a'), '1999-01-01'), self.now)

    def test_match_links_to_existing_entity_and_adds_alias(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann Lee'}])
        ann = self.id_of('Ann Lee')
        self.ingest(['p2'], [{'ref': 'x', 'type': 'person', 'name': 'Annie', 'match': ann}])
        info = store.entity(self.db, ann)
        self.assertEqual(info['aliases'], ['Annie'])
        self.assertEqual([p['page'] for p in info['pages']], ['p1', 'p2'])
        self.assertEqual((info['first'], info['last']), ('2020-01-01', '2021-03-04'))
        self.assertEqual(self.id_of('Annie'), ann)           # find looks at aliases too

    def test_match_to_missing_entity_refused_and_nothing_written(self):
        with self.assertRaisesRegex(ValueError, 'no entity 99'):
            self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': 99}])
        self.assertEqual([e['id'] for e in store.entities(self.db)], [store.AUTHOR])
        self.assertEqual(store.stale(self.db, self.now)['unread'], ['p1', 'p2', 'p3'])

    def test_match_of_other_type_refused(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'place', 'name': 'Rome'}])
        with self.assertRaisesRegex(ValueError, 'type'):
            self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Rome', 'match': self.id_of('Rome')}])

    def test_same_name_without_match_stays_separate(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Sam'}])
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Sam'}])
        self.assertEqual(len(store.find(self.db, 'Sam')), 2)

    def test_maybe_same_is_recorded_not_merged(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Jo'}])
        jo = self.id_of('Jo')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Joe', 'maybe': [jo]}])
        joe = self.id_of('Joe')
        self.assertNotEqual(jo, joe)
        self.assertEqual([m['id'] for m in store.entity(self.db, joe)['maybe_same']], [jo])
        self.assertEqual([m['id'] for m in store.entity(self.db, jo)['maybe_same']], [joe])

    def test_fact_over_several_pages_cites_them_all_and_falls_when_one_changes(self):
        self.ingest(['p1', 'p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}],
                    [{'from': 'author', 'to': 'a', 'type': 'married-to', 'start': '2015'}])
        ann = self.id_of('Ann')
        (rel,) = store.entity(self.db, ann)['relations']
        self.assertEqual(rel['pages'], ['p1', 'p2'])
        self.now['p2'] = (sha('x'), '2021-03-04')
        st = store.stale(self.db, self.now)
        self.assertEqual((st['changed'], st['units']), (['p2'], ['p1']))

    def test_redated_page_makes_its_unit_stale(self):
        self.ingest(['p1'], [])
        self.now['p1'] = (sha('a'), '1999-01-01')
        st = store.stale(self.db, self.now)
        self.assertEqual((st['redated'], st['units']), (['p1'], ['p1']))

    def test_page_read_twice_in_different_units_refused(self):
        self.ingest(['p1', 'p2'], [])
        with self.assertRaisesRegex(ValueError, 'already read in another unit'):
            self.ingest(['p2'], [], unit='other')

    def test_same_relation_from_two_units_has_both_pages(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'}],
                    [{'from': 'a', 'to': 'b', 'type': 'sibling-of'}])
        ann, bo = self.id_of('Ann'), self.id_of('Bo')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann},
                             {'ref': 'b', 'type': 'person', 'name': 'Bo', 'match': bo}],
                    [{'from': 'a', 'to': 'b', 'type': 'sibling-of', 'unsure': True}])
        (rel,) = store.entity(self.db, ann)['relations']
        self.assertEqual((rel['pages'], rel['status']), (['p1', 'p2'], 'kept'))  # one unit states it without doubt

    def test_set_aside_facts_hidden_unless_asked(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'set_aside': 'date rule'}],
                    [{'from': 'author', 'to': 'a', 'type': 'knows', 'set_aside': 'date rule'}])
        ann = self.id_of('Ann')
        self.assertIsNone(store.entity(self.db, ann))         # known only from set-aside facts
        full = store.entity(self.db, ann, include_set_aside=True)
        self.assertEqual([r['status'] for r in full['relations']], ['set-aside'])
        self.assertEqual(full['pages'][0]['reason'], 'date rule')

    def test_reingest_replaces_only_that_units_facts(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'}],
                    [{'from': 'a', 'to': 'b', 'type': 'knows'}])
        ann = self.id_of('Ann')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann}])
        self.now['p1'] = (sha('d'), '2020-01-01')            # p1 edited: Bo is gone from it
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann}])
        self.assertEqual(store.find(self.db, 'Bo'), [])      # Bo had no other unit
        info = store.entity(self.db, ann)
        self.assertEqual(info['relations'], [])
        self.assertEqual([p['page'] for p in info['pages']], ['p1', 'p2'])
        self.assertEqual(store.stale(self.db, self.now)['changed'], [])

    def test_entity_kept_alive_by_another_unit_survives(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])
        ann = self.id_of('Ann')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann}])
        self.ingest(['p1'], [])
        self.assertEqual(store.entity(self.db, ann)['name'], 'Ann')

    def test_stale_and_prune(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])
        self.ingest(['p2'], [])
        now = {'p2': (sha('x'), '2021-03-04'), 'p3': (sha('c'), '2019-01-01')}
        st = store.stale(self.db, now)
        self.assertEqual((st['unread'], st['changed'], st['gone'], st['units']), (['p3'], ['p2'], ['p1'], ['p1', 'p2']))
        with self.assertRaisesRegex(ValueError, 'incomplete copy'):
            store.prune(self.db, {}, confirm_gone=2)          # an empty copy would erase everything
        with self.assertRaisesRegex(ValueError, 'not 2'):
            store.prune(self.db, now, confirm_gone=2, allow_large=True)
        self.assertEqual(store.prune(self.db, now, confirm_gone=1, allow_large=True), ['p1'])
        self.assertEqual(store.find(self.db, 'Ann'), [])

    def test_merge_and_redirect(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Annie'},
                             {'ref': 'c', 'type': 'place', 'name': 'Rome'}],
                    [{'from': 'b', 'to': 'c', 'type': 'visits'}])
        ann, annie = self.id_of('Ann'), self.id_of('Annie')
        store.merge(self.db, ann, annie)
        info = store.entity(self.db, ann)
        self.assertIn('Annie', info['aliases'])
        self.assertEqual([r['other_name'] for r in info['relations']], ['Rome'])
        self.assertIsNone(store.entity(self.db, annie))
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Annie', 'match': annie}])
        self.assertEqual(len(store.entity(self.db, ann)['pages']), 2)
        with self.assertRaisesRegex(ValueError, 'type'):
            store.merge(self.db, ann, self.id_of('Rome'))
        with self.assertRaisesRegex(ValueError, 'author'):
            store.merge(self.db, ann, store.AUTHOR)

    def test_path(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'},
                             {'ref': 'c', 'type': 'person', 'name': 'Cy'}, {'ref': 'd', 'type': 'person', 'name': 'Di'}],
                    [{'from': 'a', 'to': 'b', 'type': 'knows'}, {'from': 'c', 'to': 'b', 'type': 'works-with'}])
        steps = store.path(self.db, self.id_of('Ann'), self.id_of('Cy'))
        self.assertEqual([(s['from_name'], s['type'], s['to_name']) for s in steps],
                         [('Ann', 'knows', 'Bo'), ('Cy', 'works-with', 'Bo')])
        self.assertIsNone(store.path(self.db, self.id_of('Ann'), self.id_of('Di')))

    def test_timeline_sorted_by_date(self):
        self.ingest(['p2'], [{'ref': 'b', 'type': 'place', 'name': 'Rome'}],
                    [{'from': 'author', 'to': 'b', 'type': 'lived-in', 'start': '2018-06', 'end': '2019-02'}])
        rome = self.id_of('Rome')
        self.ingest(['p3'], [{'ref': 'b', 'type': 'place', 'name': 'Rome', 'match': rome}])
        got = [(t['date'], t['kind']) for t in store.timeline(self.db, rome)]
        self.assertEqual(got, [('2018-06', 'relation-start'), ('2019-01-01', 'mention'), ('2019-02', 'relation-end'),
                               ('2021-03-04', 'mention')])

    def test_related_counts_shared_units(self):
        for p in ('p1', 'p2'):
            ents = [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'}]
            if p == 'p2':
                ents[0]['match'], ents[1]['match'] = self.id_of('Ann'), self.id_of('Bo')
            self.ingest([p], ents)
        self.assertEqual([(r['name'], r['shared_units']) for r in store.related(self.db, self.id_of('Ann'))],
                         [('Bo', 2)])

    def test_roster_lists_aliases_and_notes(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'note': 'sister'}])
        ann = self.id_of('Ann')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Annie', 'match': ann}])
        row = [r for r in store.roster(self.db) if r['id'] == ann][0]
        self.assertEqual((row['name'], row['aliases'], row['notes'], row['mentions']), ('Ann', ['Annie'], ['sister'], 2))

    def test_topic_facts(self):
        self.ingest(['p1', 'p2'], topics=[{'topic': 'moves', 'role': 'plain'}], ruleset='v3')
        self.ingest(['p3'], topics=[{'topic': 'moves', 'role': 'planned', 'unsure': True}], ruleset='v3')
        got = [(t['unit'], t['role'], t['status'], t['pages'], t['ruleset']) for t in store.topic(self.db, 'moves')]
        self.assertEqual(got, [('p3', 'planned', 'unsure', ['p3'], 'v3'), ('p1', 'plain', 'kept', ['p1', 'p2'], 'v3')])
        self.assertEqual([t['unit'] for t in store.topic(self.db, 'moves', include_unsure=False)], ['p1'])

    def test_ids_are_never_reused(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'}])
        ann, bo = self.id_of('Ann'), self.id_of('Bo')
        store.merge(self.db, ann, bo)
        self.ingest(['p2'], [{'ref': 'c', 'type': 'person', 'name': 'Cy'}])
        self.assertNotIn(self.id_of('Cy'), (ann, bo))
        self.ingest(['p2'], [])                              # Cy's only reading withdrawn
        self.ingest(['p3'], [{'ref': 'd', 'type': 'person', 'name': 'Di'}])
        self.assertGreater(self.id_of('Di'), bo + 1)

    def test_withdrawn_name_disappears(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'kind': 'friend'}])
        ann = self.id_of('Ann')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Wrong Name', 'kind': 'nurse', 'match': ann}])
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann}])
        self.assertEqual(store.find(self.db, 'Wrong Name', include_set_aside=True), [])
        info = store.entity(self.db, ann)
        self.assertEqual((info['aliases'], info['kind']), ([], 'friend'))
        self.ingest(['p1'], [])                              # the reading that gave the name 'Ann' is withdrawn
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Annie', 'match': ann}])
        self.assertEqual(store.entity(self.db, ann)['name'], 'Annie')

    def test_rereading_a_unit_keeps_its_own_entities(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])
        ann = self.id_of('Ann')
        self.ingest(['p2'], [{'ref': 'x', 'type': 'person', 'name': 'Ann', 'match': ann}])
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])   # replay without match
        self.assertEqual([e['id'] for e in store.find(self.db, 'Ann')], [ann])

    def test_two_refs_that_are_one_entity_cannot_relate(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}])
        ann = self.id_of('Ann')
        with self.assertRaisesRegex(ValueError, 'itself'):
            self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'match': ann},
                                 {'ref': 'b', 'type': 'person', 'name': 'Annie', 'match': ann}],
                        [{'from': 'a', 'to': 'b', 'type': 'knows'}])

    def test_maybe_of_another_type_refused(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'place', 'name': 'Jo'}])
        with self.assertRaisesRegex(ValueError, 'another type'):
            self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Jo', 'maybe': [self.id_of('Jo')]}])

    def test_unit_lookup(self):
        self.ingest(['p1', 'p2'], [], unit='entry-1')
        got = store.unit(self.db, 'entry-1')
        self.assertEqual([p['id'] for p in got['pages']], ['p1', 'p2'])
        self.assertIsNone(store.unit(self.db, 'nope'))

    def test_related_counts_a_unit_once(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'Bo'},
                             {'ref': 'c', 'type': 'person', 'name': 'Bob', 'unsure': True}])
        bo, bob = self.id_of('Bo'), self.id_of('Bob')
        store.merge(self.db, bo, bob)
        self.assertEqual([r['shared_units'] for r in store.related(self.db, self.id_of('Ann'))], [1])

    def test_entities_hide_set_aside_only(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'set_aside': 'rule'}])
        self.assertEqual([e['name'] for e in store.entities(self.db, type='person')], ['the author'])
        self.assertIn('Ann', [e['name'] for e in store.entities(self.db, include_set_aside=True)])
        self.assertNotIn('Ann', [r['name'] for r in store.roster(self.db)])

    def test_set_aside_name_does_not_leak(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Hidden Name', 'set_aside': 'rule'}])
        eid = self.id_of('Hidden Name')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Shown', 'match': eid}])
        self.ingest(['p3'], [{'ref': 'a', 'type': 'person', 'name': 'Other', 'maybe': [eid], 'set_aside': 'rule'}],
                    topics=[{'topic': 'secret-topic', 'role': 'plain', 'set_aside': 'rule'}])
        visible = json_dump(store.roster(self.db)) + json_dump(store.entities(self.db)) + \
            json_dump(store.entity(self.db, eid)) + json_dump(store.topics(self.db))
        for hidden in ('Hidden Name', 'Other', 'secret-topic'):
            self.assertNotIn(hidden, visible)
        self.assertEqual(store.find(self.db, 'Hidden Name'), [])
        self.assertEqual(store.entity(self.db, eid)['name'], 'Shown')
        self.assertEqual(store.entity(self.db, eid, include_set_aside=True)['name'], 'Hidden Name')

    def test_replay_with_maybe_withdraws_identity(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Jo'}])
        jo = self.id_of('Jo')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Jo', 'match': jo}])
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Jo', 'maybe': [jo]}])
        ids = [e['id'] for e in store.find(self.db, 'Jo')]
        self.assertEqual(len(ids), 2)
        other = [i for i in ids if i != jo][0]
        self.assertEqual([m['id'] for m in store.entity(self.db, other)['maybe_same']], [jo])

    def test_replay_rules(self):
        # an identical replay with maybe keeps its entity, also after another unit matched it
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Jo'}])
        jo = self.id_of('Jo')
        rec = [{'ref': 'b', 'type': 'person', 'name': 'Joe', 'maybe': [jo]}]
        self.ingest(['p2'], rec)
        joe = self.id_of('Joe')
        self.ingest(['p3'], [{'ref': 'x', 'type': 'person', 'name': 'Joe', 'match': joe}])
        self.ingest(['p2'], rec)
        self.assertEqual(self.id_of('Joe'), joe)
        # removing a match (no maybe) is a new reading: a new entity
        self.ingest(['p3'], [{'ref': 'x', 'type': 'person', 'name': 'Joe'}])
        self.assertEqual(len(store.find(self.db, 'Joe')), 2)

    def test_set_aside_only_entity_is_hidden_by_id(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Hidden', 'set_aside': 'rule'},
                             {'ref': 'b', 'type': 'person', 'name': 'Bo'}],
                    [{'from': 'b', 'to': 'a', 'type': 'knows'}])
        hidden, bo = self.id_of('Hidden'), self.id_of('Bo')
        shown = store.entity(self.db, hidden)                  # shown through a kept relation, name withheld
        self.assertEqual(shown['name'], 'entity %d' % hidden)
        self.assertNotIn('Hidden', json_dump(store.entity(self.db, bo)))
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Zed', 'set_aside': 'rule'}])
        self.assertIsNone(store.entity(self.db, self.id_of('Zed')))

    def test_set_aside_maybe_is_hidden(self):
        self.ingest(['p1'], [{'ref': 'a', 'type': 'person', 'name': 'Jo'}])
        jo = self.id_of('Jo')
        self.ingest(['p2'], [{'ref': 'a', 'type': 'person', 'name': 'Joe', 'maybe': [jo], 'set_aside': 'rule'}])
        joe = self.id_of('Joe')
        self.ingest(['p3'], [{'ref': 'a', 'type': 'person', 'name': 'Joe', 'match': joe}])
        self.assertEqual(store.entity(self.db, jo)['maybe_same'], [])

    def test_prune_limit_counts_pages_losing_readings(self):
        many = {('q%03d' % i): (sha('a'), '2020-01-01') for i in range(100)}
        self.now.update(many)
        self.ingest(sorted(many), [])                          # one unit of 100 pages
        now = dict(self.now)
        del now['q000']                                        # one page gone takes the whole unit's reading
        with self.assertRaisesRegex(ValueError, 'incomplete copy'):
            store.prune(self.db, now, confirm_gone=1)

    def test_huge_id_is_a_record_error(self):
        with self.assertRaisesRegex(ValueError, 'match'):
            records.parse_record({'pages': [{'id': 'p1', 'text_sha256': sha('a'), 'date': '2020-01-01'}],
                                  'reader': 'r', 'relations': [],
                                  'entities': [{'ref': 'a', 'type': 'person', 'name': 'A', 'match': 2 ** 63}]})

    def test_read_only_open_cannot_write(self):
        ro = store.open_store(self.path)
        try:
            rec = records.parse_record({'pages': [{'id': 'p1', 'text_sha256': sha('a'), 'date': '2020-01-01'}],
                                        'reader': 'r1', 'entities': [], 'relations': []})
            with self.assertRaises(Exception):
                store.ingest(ro, rec, self.now)
        finally:
            ro.close()

    def test_missing_store_not_created_without_create(self):
        with self.assertRaisesRegex(SystemExit, 'no graph store'):
            store.open_store(os.path.join(self.dir, 'none.sqlite'))


class Guards(unittest.TestCase):
    def test_store_inside_git_work_tree_refused(self):
        here = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'refused.sqlite')
        with self.assertRaisesRegex(SystemExit, 'git work tree'):
            store.open_store(here, create=True)
        self.assertFalse(os.path.exists(here))

    def test_symlink_refused(self):
        d = tempfile.mkdtemp()
        try:
            target = os.path.join(d, 'real.sqlite')
            store.open_store(target, create=True).close()
            link = os.path.join(d, 'link.sqlite')
            os.symlink(target, link)
            with self.assertRaisesRegex(SystemExit, 'symbolic link'):
                store.open_store(link, create=True)
        finally:
            shutil.rmtree(d)

    def test_new_store_is_private(self):
        d = tempfile.mkdtemp()
        try:
            p = os.path.join(d, 'g.sqlite')
            store.open_store(p, create=True).close()
            self.assertEqual(os.stat(p).st_mode & 0o777, 0o600)
        finally:
            shutil.rmtree(d)


if __name__ == '__main__':
    unittest.main()
