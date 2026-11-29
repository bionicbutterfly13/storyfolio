import json
import math
import os
import tempfile
import unittest

import lexical


class Tokenize(unittest.TestCase):
    def test_case_and_accents(self):
        self.assertEqual(lexical.tokenize('Café NAÏVE Ångström'), ['cafe', 'naive', 'angstrom'])

    def test_compatibility_forms(self):
        self.assertEqual(lexical.tokenize('ﬁsh'), ['fish'])

    def test_barrier_splits(self):
        self.assertEqual(lexical.tokenize('alpha\x02beta'), ['alpha', 'beta'])

    def test_apostrophes_split_and_single_letters_drop(self):
        self.assertEqual(lexical.tokenize("don't a b2 I x-ray 42"), ['don', 'b2', 'ray', '42'])

    def test_punctuation_and_empty(self):
        self.assertEqual(lexical.tokenize('...  ,;! \n'), [])
        self.assertEqual(lexical.tokenize(''), [])

    def test_non_latin_text_is_kept(self):
        self.assertEqual(lexical.tokenize('日本語 日 本 Привет МИР'), ['日本語', '日', '本', 'привет', 'мир'])
        self.assertEqual(lexical.tokenize('x 7 ab'), ['ab'])

    def test_vowel_signs_and_viramas_stay_inside_words(self):
        self.assertEqual(lexical.tokenize('हिन्दी भाषा'), ['हिन्दी', 'भाषा'])
        self.assertEqual(lexical.tokenize('ที่นี่'), ['ที่นี่'])
        self.assertEqual(lexical.tokenize('café x_y'), ['cafe'])
        got = lexical.Bm25([('d', 'हिन्दी भाषा'), ('e', 'other words')]).scores('हिन्दी')
        self.assertEqual(set(got), {'d'})

    def test_casefold_matches_sharp_s(self):
        self.assertEqual(lexical.tokenize('Straße'), lexical.tokenize('STRASSE'))
        self.assertEqual(lexical.tokenize('Straße'), ['strasse'])

    def test_stopwords(self):
        self.assertIn('the', lexical.STOPWORDS)
        self.assertIn('what', lexical.STOPWORDS)
        self.assertNotIn('apple', lexical.STOPWORDS)
        self.assertTrue(100 <= len(lexical.STOPWORDS) <= 150)


DOCS = [('d1', 'apple banana apple'), ('d2', 'banana cherry'), ('d3', 'cherry date the end')]


class Bm25(unittest.TestCase):
    def test_single_document_value(self):
        got = lexical.Bm25([('x', 'aa bb')]).scores('aa')
        self.assertEqual(list(got), ['x'])
        self.assertAlmostEqual(got['x'], math.log(4 / 3))

    def test_hand_computed_value(self):
        idx = lexical.Bm25(DOCS)
        avg = (3 + 2 + 4) / 3
        idf = math.log(1 + (3 - 1 + 0.5) / (1 + 0.5))
        expected = idf * 2 * 2.2 / (2 + 1.2 * (0.25 + 0.75 * 3 / avg))
        self.assertAlmostEqual(idx.scores('apple')['d1'], expected)

    def test_only_matching_documents_appear_and_order(self):
        idx = lexical.Bm25(DOCS)
        self.assertEqual(set(idx.scores('apple')), {'d1'})
        got = idx.scores('apple banana')
        self.assertEqual(set(got), {'d1', 'd2'})
        self.assertGreater(got['d1'], got['d2'])

    def test_rarer_term_scores_higher(self):
        idx = lexical.Bm25([('a', 'rare common'), ('b', 'other common'), ('c', 'more common')])
        self.assertGreater(idx.scores('rare')['a'], idx.scores('common')['a'])

    def test_length_normalization(self):
        idx = lexical.Bm25([('short', 'zebra stripes'), ('long', 'zebra stripes and many more words in here')])
        got = idx.scores('zebra')
        self.assertGreater(got['short'], got['long'])

    def test_term_frequency_helps_but_saturates(self):
        idx = lexical.Bm25([('one', 'zebra x1 x2 x3'), ('two', 'zebra zebra x1 x2'), ('six', 'zebra zebra zebra zebra x1 x2')])
        got = idx.scores('zebra')
        self.assertGreater(got['two'], got['one'])
        self.assertLess(got['six'], got['one'] * 2)

    def test_repeated_query_term_counts_once(self):
        idx = lexical.Bm25(DOCS)
        self.assertEqual(idx.scores('apple apple Apple'), idx.scores('apple'))

    def test_stopwords_only_for_queries(self):
        idx = lexical.Bm25(DOCS)
        self.assertEqual(idx.scores('the apple'), idx.scores('apple'))
        self.assertEqual(idx.scores('the'), {})
        self.assertEqual(set(idx.scores('the', stop=False)), {'d3'})

    def test_empty_and_unknown_queries(self):
        idx = lexical.Bm25(DOCS)
        self.assertEqual(idx.scores(''), {})
        self.assertEqual(idx.scores('of the and'), {})
        self.assertEqual(idx.scores('unknownterm'), {})
        self.assertEqual(idx.scores('unknownterm apple'), idx.scores('apple'))

    def test_empty_corpus_and_empty_documents(self):
        self.assertEqual(lexical.Bm25([]).scores('apple'), {})
        self.assertEqual(lexical.Bm25([('e', ''), ('f', 'a')]).scores('apple'), {})

    def test_duplicate_ids_rejected(self):
        with self.assertRaises(ValueError):
            lexical.Bm25([('a', 'x1'), ('a', 'x2')])

    def test_parameters(self):
        flat = lexical.Bm25([('s', 'zebra'), ('l', 'zebra ' + 'pad ' * 20)], b=0.0).scores('zebra')
        self.assertAlmostEqual(flat['s'], flat['l'])


class Loaders(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name, lines):
        path = os.path.join(self.tmp.name, name)
        with open(path, 'w') as f:
            f.write('\n'.join(json.dumps(x) if not isinstance(x, str) else x for x in lines) + '\n')
        return path

    def test_page_docs_use_clean_text_sorted_by_id(self):
        rows = [{'id': 'b', 'date': 'd', 'visibility': 'v', 'text': 'raw b', 'clean': 'clean b'},
                {'id': 'a', 'date': 'd', 'visibility': 'v', 'text': 'raw a', 'clean': 'clean a'}]
        self.assertEqual(lexical.load_page_docs(self.write('p.jsonl', rows)), [('a', 'clean a'), ('b', 'clean b')])

    def test_passage_docs(self):
        rows = [{'page_id': 'a#x', 'i': 0, 'text': 't0'}, '', {'page_id': 'a#x', 'i': 1, 'text': 't1'}]
        self.assertEqual(lexical.load_passage_docs(self.write('g.jsonl', rows)),
                         [('a#x#0', 't0'), ('a#x#1', 't1')])

    def test_lone_carriage_return_is_not_a_line_break(self):
        path = os.path.join(self.tmp.name, 'cr.jsonl')
        row = json.dumps({'page_id': 'a', 'i': 0, 'text': 't'})
        with open(path, 'w', newline='') as f:
            f.write(row + '\r' + row + '\n')
        with self.assertRaises(ValueError):
            lexical.load_passage_docs(path)

    def test_passage_docs_bad_line(self):
        with self.assertRaises(ValueError) as cm:
            lexical.load_passage_docs(self.write('g.jsonl', [{'page_id': 'a', 'i': 0}]))
        self.assertIn('line 1', str(cm.exception))


class PassageToPage(unittest.TestCase):
    def test_max_and_best_index(self):
        got = lexical.page_scores_from_passages({'p-a#0': 1.0, 'p-a#1': 3.0, 'p-a#2': 2.0, 'p-b#4': 0.5})
        self.assertEqual(got, {'p-a': (3.0, 1), 'p-b': (0.5, 4)})

    def test_splits_on_last_hash_and_ties_take_lowest_index(self):
        got = lexical.page_scores_from_passages({'a#b#2': 1.0, 'a#b#1': 1.0})
        self.assertEqual(got, {'a#b': (1.0, 1)})

    def test_bad_id_and_empty(self):
        self.assertEqual(lexical.page_scores_from_passages({}), {})
        with self.assertRaises(ValueError):
            lexical.page_scores_from_passages({'nohash': 1.0})

    def test_end_to_end_with_index(self):
        idx = lexical.Bm25([('p-a#0', 'zebra stripes'), ('p-a#1', 'quartz'), ('p-b#0', 'quartz quartz crystal')])
        got = lexical.page_scores_from_passages(idx.scores('quartz'))
        self.assertEqual({p: i for p, (_, i) in got.items()}, {'p-a': 1, 'p-b': 0})


if __name__ == '__main__':
    unittest.main()
