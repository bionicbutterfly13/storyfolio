#!/usr/bin/env python3
"""Word-based ranking (BM25) over journal pages or passages, offline.

Standard library only. Page text is private: this module returns ids and scores only.
"""
import collections
import itertools
import json
import math
import unicodedata

import pages

BARRIER = '\x02'

STOPWORDS = frozenset((
    'a about above after again all also am an and any are as at be because been before being below '
    'between both but by can could did do does doing down during each few for from further had has '
    'have having he her here hers herself him himself his how if in into is it its itself just me '
    'more most my myself no nor not now of off on once only or other our ours ourselves out over '
    'own same she should so some such than that the their theirs them themselves then there these '
    'they this those through to too under until up very was we were what when where which while '
    'who whom why will with would you your yours yourself yourselves'
).split())


def word_char(c):
    """Letters, digits and marks (vowel signs in scripts such as Devanagari stay inside the word)."""
    return unicodedata.category(c)[0] in 'LNM'


def tokenize(text):
    """casefold, NFKD, drop the Latin combining diacritics U+0300-U+036F, then runs of word characters."""
    text = unicodedata.normalize('NFKD', text.replace(BARRIER, ' ').casefold())
    text = ''.join(c for c in text if not '\u0300' <= c <= '\u036f')
    tokens = [''.join(g) for keep, g in itertools.groupby(text, word_char) if keep]
    return [t for t in tokens if len(t) > 1 or not t.isascii()]


class Bm25:
    """Okapi BM25 over (doc_id, text) pairs, with an inverted index built once."""

    def __init__(self, docs, k1=1.2, b=0.75):
        self.k1 = k1
        self.b = b
        self.ids = []
        self.lengths = []
        self.postings = collections.defaultdict(list)
        seen = set()
        for doc_id, text in docs:
            if doc_id in seen:
                raise ValueError('duplicate doc id %s' % doc_id)
            seen.add(doc_id)
            tokens = tokenize(text)
            for term, tf in collections.Counter(tokens).items():
                self.postings[term].append((len(self.ids), tf))
            self.ids.append(doc_id)
            self.lengths.append(len(tokens))
        total = sum(self.lengths)
        self.avg_len = total / len(self.ids) if total else 1.0

    def idf(self, df):
        n = len(self.ids)
        return math.log(1 + (n - df + 0.5) / (df + 0.5))

    def scores(self, query_text, stop=True):
        terms = dict.fromkeys(tokenize(query_text))
        if stop:
            terms = {t: None for t in terms if t not in STOPWORDS}
        out = {}
        for term in terms:
            postings = self.postings.get(term)
            if not postings:
                continue
            idf = self.idf(len(postings))
            for i, tf in postings:
                norm = self.k1 * (1 - self.b + self.b * self.lengths[i] / self.avg_len)
                out[i] = out.get(i, 0.0) + idf * tf * (self.k1 + 1) / (tf + norm)
        return {self.ids[i]: s for i, s in out.items()}


def load_page_docs(pages_path):
    return [(p.id, p.clean) for p in pages.load_pages(pages_path)]


def load_passage_docs(passages_path):
    docs = []
    with open(passages_path, encoding='utf-8', newline='\n') as f:
        for n, line in enumerate(f, 1):
            if not line.strip():
                continue
            try:
                obj = json.loads(line)
                docs.append(('%s#%d' % (obj['page_id'], obj['i']), obj['text']))
            except (ValueError, KeyError, TypeError):
                raise ValueError('line %d: need page_id, i and text' % n) from None
    return docs


def page_scores_from_passages(scores):
    best = {}
    for sid, score in scores.items():
        page, _, i = sid.rpartition('#')
        if not page or not i.isdigit():
            raise ValueError('bad passage id %r' % sid)
        i = int(i)
        if page not in best or (score, -i) > (best[page][0], -best[page][1]):
            best[page] = (score, i)
    return best
