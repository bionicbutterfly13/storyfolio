import io
import os
import tempfile
import unittest
from contextlib import redirect_stdout

import borderline
from test_batches import load, make_pass, write

NAMES = {'A.B.': ['Ann', 'Annie B.'], 'aunt': ['Auntie Jo', 'Jo']}


class Add(unittest.TestCase):
    def test_letters_in_order(self):
        types, letter = borderline.add({}, 'a plan that was dropped before it began', set())
        self.assertEqual((letter, types), ('a', {'a': 'a plan that was dropped before it began'}))
        types, letter = borderline.add(types, '  a dream   about the topic, told as a dream ', set())
        self.assertEqual(letter, 'b')
        self.assertEqual(types['b'], 'a dream about the topic, told as a dream')

    def test_refusals(self):
        blocked = borderline.name_words(NAMES, allow={'aunt'})
        self.assertEqual(blocked, {'ann', 'annie', 'auntie', 'jo'})   # one-letter words and allowed words are not names
        for bad in ('Too short', 'has a digit 2 in it, which is not allowed', 'a talk with annie about the move',
                    'x' * 161):
            with self.assertRaises(ValueError, msg=bad):
                borderline.add({}, bad, blocked)
        types = {'a': 'a plan that was dropped before it began'}
        with self.assertRaises(ValueError):
            borderline.add(types, 'a plan that was dropped before it began', blocked)
        full = {c: 'a type of borderline case number %s' % ('x' * n) for n, c in enumerate('ab', 1)}
        with self.assertRaises(ValueError):
            borderline.add(full, 'one more kind of borderline case', blocked, max_types=2)


class LoadTypes(unittest.TestCase):
    def test_a_code_is_one_letter(self):
        with tempfile.TemporaryDirectory() as d:
            path = write(os.path.join(d, 'types.json'), {'types': {'ab': 'a type with a two-letter code'}})
            with self.assertRaises(ValueError):
                borderline.load_types(path)
            write(path, {'types': {'a': 'a type with a one-letter code'}})
            self.assertEqual(list(borderline.load_types(path)), ['a'])


class Commands(unittest.TestCase):
    def test_add_and_list(self):
        with tempfile.TemporaryDirectory() as d:
            names = write(os.path.join(d, 'names.json'), NAMES)
            types = os.path.join(d, 'types.json')
            out = io.StringIO()
            with redirect_stdout(out):
                borderline.main(['add', '--types', types, '--names', names, '--allow', 'aunt',
                                 'the aunt is only mentioned in passing'])
                borderline.main(['list', '--types', types])
            self.assertEqual(load(types), {'types': {'a': 'the aunt is only mentioned in passing'}})
            self.assertIn('added type a', out.getvalue())
            with self.assertRaises(SystemExit) as cm:
                borderline.main(['add', '--types', types, '--names', names, 'a short talk with ann on the phone'])
            self.assertIn('NOT ADDED', str(cm.exception))
            self.assertNotIn('ann', str(cm.exception))
            with self.assertRaises(SystemExit):
                borderline.main(['add', '--types', names, '--names', names, 'a description long enough'])
            make_pass(os.path.join(d, 'P'), [{'id': 'p1', 'page': 'p1'}], {'kind': 'starts'}, None)
            with self.assertRaises(SystemExit):
                borderline.main(['add', '--types', os.path.join(d, 'P', 'answers', 'types.json'), '--names', names,
                                 'a description long enough'])
            os.mkdir(os.path.join(d, '.git'))
            with self.assertRaises(SystemExit):
                borderline.main(['add', '--types', os.path.join(d, 't2.json'), '--names', names,
                                 'a description long enough'])


if __name__ == '__main__':
    unittest.main()
