import unittest

import joining


def ent(id, *names, type='person', pages=1):
    return {'id': id, 'type': type, 'pages': pages, 'names': [{'name': n, 'mentions': 1} for n in names]}


class Keys(unittest.TestCase):
    def test_words_of_three_letters_or_more(self):
        self.assertEqual(joining.name_keys(['Ann Example', 'my Ann']), {'ann', 'example', 'init:ae'})

    def test_kin_words_meet_under_one_key(self):
        self.assertEqual(joining.name_keys(['Mom']), joining.name_keys(['my mother']))
        self.assertIn('kin:father', joining.name_keys(['Dad']))

    def test_initials_meet_the_full_name(self):
        self.assertIn('init:ae', joining.name_keys(['A.E.']))
        self.assertIn('init:ae', joining.name_keys(['AE']))
        self.assertIn('init:ae', joining.name_keys(['Ann Example']))

    def test_a_single_letter_or_a_short_word_keeps_only_its_whole_name(self):
        self.assertEqual(joining.name_keys(['S.']), {'name:s'})
        self.assertEqual(joining.name_keys(['Al']), {'name:al'})


class Blocks(unittest.TestCase):
    def setUp(self):
        self.roster = [ent(1, 'Ann Example'), ent(2, 'Ann'), ent(3, 'Bo'), ent(4, 'Ann', type='place'),
                       ent(5, 'A.E.'), ent(6, 'Cy Other')]

    def test_same_type_and_a_shared_key(self):
        got = joining.blocks(self.roster)
        self.assertEqual(sorted(sorted(b) for b in got.values()), [[1, 2], [1, 5]])

    def test_a_key_shared_by_too_many_is_left_out_unless_the_whole_name_is_equal(self):
        many = [ent(i, 'Ann %d' % i) for i in range(1, 8)] + [ent(8, 'Ann'), ent(9, 'ann')]
        got = joining.blocks(many, max_block=5)
        self.assertEqual(sorted(sorted(b) for b in got.values()), [[8, 9]])


class Chunks(unittest.TestCase):
    def test_blocks_are_packed_whole_and_no_chunk_is_larger_than_the_limit(self):
        b = {'a': [1, 2, 3], 'b': [3, 4], 'c': [5, 6, 7], 'd': [8, 9]}
        got = joining.chunks(b, max_lines=5)
        self.assertTrue(all(len({i for blk in c for i in blk}) <= 5 for c in got))
        self.assertEqual(sorted(sorted(blk) for c in got for blk in c), sorted(sorted(v) for v in b.values()))

    def test_a_block_larger_than_the_limit_gets_its_own_chunk(self):
        got = joining.chunks({'a': list(range(1, 9)), 'b': [20, 21]}, max_lines=5)
        self.assertIn([list(range(1, 9))], got)


class Answers(unittest.TestCase):
    def test_lines(self):
        got = joining.parse_answer('same: 1 2 3\nmaybe: 4 5\nauthor: 9\n\nnone\n', {1, 2, 3, 4, 5, 9})
        self.assertEqual(got, {'same': [[1, 2, 3]], 'maybe': [[4, 5]], 'author': [9]})

    def test_errors_name_the_line_not_its_content(self):
        with self.assertRaises(ValueError) as c:
            joining.parse_answer('same: 1\nsame: 1 77\nmerge 1 2\nsame: 1 2\nsame: 2 3', {1, 2, 3})
        msg = str(c.exception)
        self.assertIn('line 1', msg)
        self.assertIn('line 2', msg)
        self.assertIn('line 3', msg)
        self.assertNotIn('merge', msg)

    def test_groups_that_overlap_are_joined(self):
        got = joining.parse_answer('same: 1 2\nsame: 2 3', {1, 2, 3})
        self.assertEqual(got['same'], [[1, 2, 3]])


class Pairs(unittest.TestCase):
    def test_the_entity_on_most_pages_is_kept_and_groups_join_across_chunks(self):
        pages = {1: 2, 2: 9, 3: 1, 4: 1, 5: 1}
        got = joining.merge_pairs([[1, 2], [2, 3], [4, 5]], pages)
        self.assertEqual(got, [{'keep': 2, 'drop': 1}, {'keep': 2, 'drop': 3}, {'keep': 4, 'drop': 5}])

    def test_a_pair_one_judge_keeps_apart_is_not_merged(self):
        self.assertEqual(joining.confirmed([[1, 2, 3], [4, 5]], [[1, 2], [4, 5]]), [[1, 2], [4, 5]])
        self.assertEqual(joining.confirmed([[1, 2, 3]], [[1, 2], [2, 3]]), [[1, 2, 3]])


class Check(unittest.TestCase):
    groups = [[1, 2, 3], [4, 5], [6, 7, 8, 9]]

    def test_ok_no_and_parts(self):
        got = joining.parse_check('1: ok\n2: no\n3: same 6 7 | 8 9', self.groups)
        self.assertEqual(got, [[1, 2, 3], [6, 7], [8, 9]])

    def test_a_single_id_in_a_part_and_ids_left_out_stay_apart(self):
        self.assertEqual(joining.parse_check('1: same 1 3\n2: ok\n3: same 6 | 7 8', self.groups),
                         [[1, 3], [4, 5], [7, 8]])

    def test_every_group_needs_an_answer_and_ids_must_belong_to_it(self):
        with self.assertRaises(ValueError) as c:
            joining.parse_check('1: ok\n3: same 6 4\n9: ok\nwhat', self.groups)
        msg = str(c.exception)
        for part in ('group 2', 'line 2', 'line 3', 'line 4'):
            self.assertIn(part, msg)

    def test_an_id_in_two_parts_is_refused(self):
        with self.assertRaises(ValueError):
            joining.parse_check('1: same 1 2 | 2 3\n2: ok\n3: ok', self.groups)


if __name__ == '__main__':
    unittest.main()
