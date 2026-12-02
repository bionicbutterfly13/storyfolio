import unittest

import enrich
import records

SHA = 'a' * 64


def rec(entities=(), relations=()):
    return {'unit': 'p1', 'pages': [{'id': 'p1', 'text_sha256': SHA, 'date': '2020-01-01'}], 'reader': 'r1',
            'entities': list(entities), 'relations': list(relations)}


def mention(place, relation='lives', **k):
    return dict({'place': place, 'relation': relation, 'in': None, 'level': 'home', 'when': None, 'with': None,
                 'unsure': False}, **k)


class Topics(unittest.TestCase):
    def test_topics_and_ruleset_are_added_and_the_record_stays_valid(self):
        r = enrich.add_topics(rec(), [{'topic': 't02', 'role': 'plain', 'unsure': False},
                                      {'topic': 't05', 'role': None, 'unsure': True}], '2026-11-30.4')
        got = records.parse_record(r)
        self.assertEqual([(t.topic, t.role, t.status) for t in got.topics],
                         [('t02', 'plain', 'kept'), ('t05', None, 'unsure')])
        self.assertEqual(got.ruleset, '2026-11-30.4')

    def test_the_same_judgment_twice_is_kept_once(self):
        t = {'topic': 't02', 'role': 'plain', 'unsure': False}
        self.assertEqual(len(enrich.add_topics(rec(), [t, dict(t)], 'v1')['topics']), 1)

    def test_set_aside_keeps_its_reason(self):
        r = enrich.add_topics(rec(), [{'topic': 't09', 'role': 'plain', 'unsure': False, 'set_aside': 'rule 4'}], 'v1')
        self.assertEqual(records.parse_record(r).topics[0].status, 'set-aside')

    def test_no_topics_leaves_the_record_alone(self):
        self.assertNotIn('topics', enrich.add_topics(rec(), [], 'v1'))

    def test_the_input_record_is_not_changed(self):
        a = rec()
        enrich.add_topics(a, [{'topic': 't02', 'role': None, 'unsure': False}], 'v1')
        self.assertNotIn('topics', a)


class Places(unittest.TestCase):
    def test_a_new_place_becomes_an_entity_and_a_relation_of_the_author(self):
        r = enrich.add_place_mentions(rec(), [mention('the blue house', 'lives', when='since May')])
        got = records.parse_record(r)
        self.assertEqual([(e.type, e.name, e.kind) for e in got.entities], [('place', 'the blue house', 'home')])
        self.assertEqual([(x.src, x.dst, x.type, x.when) for x in got.relations],
                         [('author', got.entities[0].ref, 'lives-in', 'since May')])

    def test_the_readers_own_entity_of_the_same_name_is_reused(self):
        base = rec([{'ref': 'house', 'type': 'place', 'name': 'The Blue House'}])
        r = enrich.add_place_mentions(base, [mention('the blue house', 'moved-in')])
        self.assertEqual(len(r['entities']), 1)
        self.assertEqual([(x['to'], x['type']) for x in r['relations']], [('house', 'moved-to')])

    def test_a_relation_the_reader_already_recorded_is_not_doubled(self):
        base = rec([{'ref': 'house', 'type': 'place', 'name': 'the blue house'}],
                   [{'from': 'author', 'to': 'house', 'type': 'Lives In'}])
        self.assertEqual(len(enrich.add_place_mentions(base, [mention('the blue house', 'lives')])['relations']), 1)

    def test_added_places_of_two_pages_never_share_a_ref(self):
        a = enrich.add_place_mentions(rec(), [mention('the blue house')])
        other = rec()
        other['unit'] = 'p2'
        b = enrich.add_place_mentions(other, [mention('Shelbyville', level='city')])
        self.assertNotEqual(a['entities'][0]['ref'], b['entities'][0]['ref'])
        self.assertLessEqual(len(a['entities'][0]['ref']), 60)

    def test_the_larger_place_is_linked(self):
        r = enrich.add_place_mentions(rec(), [mention('the blue house', 'lives', **{'in': 'Springfield'})])
        got = records.parse_record(r)
        self.assertEqual(sorted((e.name, e.kind) for e in got.entities),
                         [('Springfield', 'town'), ('the blue house', 'home')])
        self.assertIn('located-in', [x.type for x in got.relations])

    def test_relations_without_a_link_and_unnamed_places(self):
        r = enrich.add_place_mentions(rec(), [mention('the flat', 'detail'), mention('unnamed', 'plans'),
                                              mention('Shelbyville', 'plans', level='city', unsure=True)])
        got = records.parse_record(r)
        self.assertEqual([(e.name, e.kind) for e in got.entities], [('the flat', 'home'), ('Shelbyville', 'town')])
        self.assertEqual([(x.type, x.status) for x in got.relations], [('plans-moved-to', 'unsure')])

    def test_every_relation_code_of_the_mentions_format_is_handled(self):
        import sys, os
        sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'proto'))
        import mentions
        self.assertEqual(set(enrich.PLACE_RELATIONS), set(mentions.RELATIONS))


class Fictional(unittest.TestCase):
    def test_a_note_that_calls_a_person_fictional_sets_the_kind(self):
        r = enrich.mark_fictional(rec([{'ref': 'a', 'type': 'person', 'name': 'Ann', 'note': 'Fictional character in the story'},
                                       {'ref': 'b', 'type': 'person', 'name': 'Bo', 'note': 'a made-up person'},
                                       {'ref': 'c', 'type': 'person', 'name': 'Cy', 'note': 'character in the play'}]))
        self.assertEqual([e.get('kind') for e in r['entities']], ['fictional', 'fictional', 'fictional'])

    def test_real_people_things_and_other_words_are_left_alone(self):
        ents = [{'ref': 'a', 'type': 'person', 'name': 'Ann', 'note': 'writes fiction; a friend'},
                {'ref': 'b', 'type': 'thing', 'name': 'The Story', 'note': 'fictional story the author wrote'},
                {'ref': 'c', 'type': 'person', 'name': 'Cy', 'note': 'a real character, says the author'},
                {'ref': 'd', 'type': 'person', 'name': 'Di'}]
        r = enrich.mark_fictional(rec(ents))
        self.assertEqual([e.get('kind') for e in r['entities']], [None, None, None, None])

    def test_a_character_in_link_sets_the_kind_and_an_existing_kind_is_replaced(self):
        r = enrich.mark_fictional(rec([{'ref': 'a', 'type': 'person', 'name': 'Ann', 'kind': 'hero'},
                                       {'ref': 's', 'type': 'thing', 'name': 'The Story'}],
                                      [{'from': 'a', 'to': 's', 'type': 'Character In'},
                                       {'from': 'a', 'to': 's', 'type': 'appears-in'}]))
        self.assertEqual(r['entities'][0]['kind'], 'fictional')


class PronounNames(unittest.TestCase):
    def batch(self):
        return [rec([{'ref': 'a', 'type': 'person', 'name': 'Ann'}, {'ref': 'b', 'type': 'person', 'name': 'he'}]),
                rec([{'ref': 'a', 'type': 'person', 'name': 'She'}, {'ref': 'b', 'type': 'person', 'name': 'him'}]),
                rec([{'ref': 'a', 'type': 'person', 'name': 'Ann E.'}, {'ref': 'a2', 'type': 'person', 'name': 'her'}]),
                rec([{'ref': 'a', 'type': 'person', 'name': 'Ann'}])]

    def test_a_pronoun_takes_the_name_the_same_ref_has_most_often_in_the_batch(self):
        out = enrich.resolve_pronoun_names(self.batch())
        self.assertEqual([e['name'] for e in out[1]['entities']], ['Ann', 'him'])

    def test_a_ref_known_only_by_pronouns_keeps_them_and_is_counted(self):
        out = enrich.resolve_pronoun_names(self.batch())
        self.assertEqual(out[0]['entities'][1]['name'], 'he')
        self.assertEqual(enrich.pronoun_only_refs(self.batch()), ['a2', 'b'])

    def test_the_input_is_not_changed(self):
        b = self.batch()
        enrich.resolve_pronoun_names(b)
        self.assertEqual(b[1]['entities'][0]['name'], 'She')


class NoteMaybeRefs(unittest.TestCase):
    def ent(self, ref, note=None):
        e = {'ref': ref, 'type': 'person', 'name': ref.title()}
        if note:
            e['note'] = note
        return e

    def test_a_note_naming_an_earlier_ref_becomes_maybe_refs(self):
        out = enrich.note_maybe_refs([rec([self.ent('ann')]),
                                      rec([self.ent('a2', 'a friend; possibly the same as ref ann')])])
        self.assertEqual(out[1]['entities'][0]['maybe_refs'], ['ann'])
        self.assertNotIn('maybe_refs', out[0]['entities'][0])

    def test_a_note_naming_a_later_ref_is_recorded_where_that_ref_first_appears(self):
        out = enrich.note_maybe_refs([rec([self.ent('a2', 'May be the same as ref: ann.')]),
                                      rec([self.ent('ann')]), rec([self.ent('ann')])])
        self.assertNotIn('maybe_refs', out[0]['entities'][0])
        self.assertEqual(out[1]['entities'][0]['maybe_refs'], ['a2'])
        self.assertNotIn('maybe_refs', out[2]['entities'][0])

    def test_both_notes_naming_each_other_give_one_link(self):
        out = enrich.note_maybe_refs([rec([self.ent('ann', 'possibly the same as ref a2'),
                                           self.ent('a2', 'possibly the same as ref ann')])])
        self.assertEqual([e.get('maybe_refs') for e in out[0]['entities']], [None, ['ann']])

    def test_unknown_refs_itself_and_other_wording_are_ignored(self):
        out = enrich.note_maybe_refs([rec([self.ent('ann', 'possibly the same as ref nobody'),
                                           self.ent('bo', 'possibly the same as ref bo'),
                                           self.ent('cy', 'the same age as ann')])])
        self.assertTrue(all('maybe_refs' not in e for e in out[0]['entities']))

    def test_a_ref_of_another_type_is_not_linked(self):
        place = {'ref': 'town', 'type': 'place', 'name': 'Town'}
        out = enrich.note_maybe_refs([rec([place, self.ent('ann', 'possibly the same as ref town')])])
        self.assertNotIn('maybe_refs', out[0]['entities'][1])

    def test_a_quoted_ref_with_trailing_punctuation(self):
        out = enrich.note_maybe_refs([rec([self.ent('ann-lee'), self.ent('al', 'Possibly the same as ref "ann-lee").')])])
        self.assertEqual(out[0]['entities'][1]['maybe_refs'], ['ann-lee'])


if __name__ == '__main__':
    unittest.main()
