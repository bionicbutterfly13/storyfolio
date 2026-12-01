import unittest

import answers

CHOICE = {'kind': 'choice', 'choices': ['C', 'S', 'G'], 'flags': ['m'], 'unsure': False}
YPN = {'kind': 'choice', 'choices': ['y', 'p', 'n'], 'flags': [], 'unsure': True}
CODES = {'kind': 'labels', 'codes': ['t01', 't02', 't02L'], 'needs': {'t02L': 't02'}}


def rule_set():
    """A made-up rule set with the shape rules.py builds (only what parse needs)."""
    return {'version': 'v1', 'topics': [
        {'id': 't01', 'roles': [{'code': 'plain', 'kind': 'counts'}, {'code': 'planned', 'kind': 'counts'}]},
        {'id': 't02', 'roles': [{'code': 'plain', 'kind': 'counts'}]},
        {'id': 't02L', 'needs': 't02', 'roles': [{'code': 'plain', 'kind': 'counts'}]}]}


class CheckSpec(unittest.TestCase):
    def test_good_specs(self):
        for spec in (CHOICE, YPN, CODES, {'kind': 'labels', 'rules_version': 'v1'}, {'kind': 'starts'},
                     {'kind': 'mentions'}, dict(CHOICE, types=True)):
            self.assertEqual(answers.check_spec(spec), spec)

    def test_bad_specs_list_every_problem(self):
        with self.assertRaises(ValueError) as cm:
            answers.check_spec({'kind': 'choice', 'choices': ['C', 'C', 'two words'], 'flags': ['C']})
        text = str(cm.exception)
        self.assertIn('twice', text)
        self.assertIn('not a code', text)
        self.assertIn('both a choice and a flag', text)
        with self.assertRaises(ValueError):
            answers.check_spec({'kind': 'other'})
        with self.assertRaises(ValueError):
            answers.check_spec({'kind': 'labels'})
        with self.assertRaises(ValueError):
            answers.check_spec({'kind': 'labels', 'codes': ['a'], 'needs': {'a': 'b'}})
        with self.assertRaises(ValueError):
            answers.check_spec({'kind': 'labels', 'codes': ['a.b']})


class Choice(unittest.TestCase):
    def test_answers_flags_and_unsure(self):
        got = answers.parse('1: C\n2: S m\n\n3:G', CHOICE, 3)
        self.assertEqual(got[1], {'answer': 'C', 'unsure': False, 'flags': []})
        self.assertEqual(got[2], {'answer': 'S', 'unsure': False, 'flags': ['m']})
        self.assertEqual(got[3]['answer'], 'G')
        self.assertEqual(answers.parse('1: p?', YPN, 1)[1], {'answer': 'p', 'unsure': True, 'flags': []})

    def test_more_choices_come_from_a_types_file(self):
        spec = dict(CHOICE, types=True)
        self.assertEqual(answers.parse('1: b', spec, 1, more=['a', 'b'])[1]['answer'], 'b')
        with self.assertRaises(ValueError):
            answers.parse('1: b', spec, 1)

    def test_every_problem_is_reported(self):
        with self.assertRaises(ValueError) as cm:
            answers.parse('1: X\n2: C?\n2: C\n5: C\nnonsense\n3: S m m', CHOICE, 4)
        text = str(cm.exception)
        for part in ('unknown answer', 'cannot take ?', 'appears twice', 'outside 1..4', 'unreadable line',
                     'flag m twice', 'missing numbers: 4'):
            self.assertIn(part, text)

    def test_errors_never_echo_a_whole_line(self):
        with self.assertRaises(ValueError) as cm:
            answers.parse('a private sentence', CHOICE, 1)
        self.assertNotIn('private', str(cm.exception))


class Labels(unittest.TestCase):
    def test_codes(self):
        got = answers.parse('1: -\n2: t01 t02?\n3: t02, t02L', CODES, 3)
        self.assertEqual(got[1], {})
        self.assertEqual(got[2], {'t01': [None, False], 't02': [None, True]})
        self.assertEqual(got[3], {'t02': [None, False], 't02L': [None, False]})

    def test_codes_problems(self):
        with self.assertRaises(ValueError) as cm:
            answers.parse('1: t77\n2: t01 t01\n3: t02L\n4:', CODES, 4)
        text = str(cm.exception)
        for part in ('unknown code', 't01 twice', 't02L needs t02', 'write "-"'):
            self.assertIn(part, text)

    def test_rules(self):
        spec = {'kind': 'labels', 'rules_version': 'v1'}
        got = answers.parse('1: t01.planned? t02.plain\n2: -', spec, 2, rule_set=rule_set())
        self.assertEqual(got[1], {'t01': ['planned', True], 't02': ['plain', False]})
        with self.assertRaises(ValueError) as cm:
            answers.parse('1: t01.gone\n2: t02L.plain', spec, 2, rule_set=rule_set())
        self.assertIn('unknown role', str(cm.exception))
        self.assertIn('t02L needs t02', str(cm.exception))

    def test_a_rejected_label_is_not_repeated(self):
        spec = {'kind': 'labels', 'rules_version': 'v1'}
        with self.assertRaises(ValueError) as cm:
            answers.parse('1: pasted-secret\n2: t01.secret-role', spec, 2, rule_set=rule_set())
        self.assertIn('1: unknown topic', str(cm.exception))
        self.assertNotIn('secret', str(cm.exception))

    def test_rules_of_another_version_or_none_are_refused(self):
        spec = {'kind': 'labels', 'rules_version': 'v2'}
        with self.assertRaises(ValueError):
            answers.parse('1: -', spec, 1, rule_set=rule_set())
        with self.assertRaises(ValueError):
            answers.parse('1: -', spec, 1)


class Starts(unittest.TestCase):
    LINES = [['Monday', 'text', '', 'Later', 'more'], ['one line']]

    def test_marks(self):
        got = answers.parse('1: 1d 4n\n2: -', {'kind': 'starts'}, 2, lines=self.LINES)
        self.assertEqual(got, {1: [[1, 'd'], [4, 'n']], 2: []})

    def test_problems(self):
        with self.assertRaises(ValueError) as cm:
            answers.parse('1: 3d 9n 4x 2n 1d\n2: 1q', {'kind': 'starts'}, 2, lines=self.LINES)
        text = str(cm.exception)
        for part in ('line 3 is blank', 'line 9 is outside 1..5', 'unreadable mark', 'must rise'):
            self.assertIn(part, text)

    def test_needs_the_lines(self):
        with self.assertRaises(ValueError):
            answers.parse('1: -', {'kind': 'starts'}, 1)


class Mentions(unittest.TestCase):
    def test_delegates_to_mentions(self):
        got = answers.parse('1: -\n2: lives | the blue house | Springfield | home | - | -', {'kind': 'mentions'}, 2)
        self.assertEqual(got[1], [])
        self.assertEqual(got[2][0]['relation'], 'lives')
        with self.assertRaises(ValueError):
            answers.parse('1: lives | x', {'kind': 'mentions'}, 1)


class Filled(unittest.TestCase):
    def test_filled(self):
        self.assertTrue(answers.filled({'answer': 'C'}))
        self.assertFalse(answers.filled({}))
        self.assertFalse(answers.filled([]))
        self.assertTrue(answers.filled([[1, 'd']]))


class Kappa(unittest.TestCase):
    def test_binary_and_many_categories(self):
        self.assertAlmostEqual(answers.kappa([(True, True), (False, False)]), 1.0)
        self.assertAlmostEqual(answers.kappa([(True, False), (False, True)]), -1.0)
        self.assertAlmostEqual(answers.kappa([('C', 'C'), ('S', 'S'), ('C', 'S'), ('G', 'G')]), 0.6363636, 6)

    def test_undefined(self):
        self.assertIsNone(answers.kappa([]))
        self.assertIsNone(answers.kappa([(False, False), (False, False)]))


if __name__ == '__main__':
    unittest.main()
