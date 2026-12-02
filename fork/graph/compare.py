#!/usr/bin/env python3
"""Compare two readers' records of the same pages: how much of the first reading the second one confirms.

Standard library only. Prints counts only; the items the other reader did not confirm go to --out (private).

  python3 compare.py FIRST.jsonl [...] --against SECOND.jsonl [...] [--out <private dir>/leftovers.json]

Per page (records are matched by `unit`):
- An entity of the first reading is confirmed when the second reading has an entity of the same type whose name
  is the same after normalizing, or one name's words all occur in the other's (a single word must have three
  letters or more). An equal name under another type is confirmed too, and counted apart.
- A relation is confirmed as a pair when the second reading links the same two (matched) entities, in either
  direction; its type agrees when the normalized type phrases are equal.
What the second reading holds and the first does not is listed as "other only": the first reader may have missed it.
"""
import argparse
import json
import os
import re
import sys

import records

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'proto'))
from export_pages import refuse_unsafe_outputs  # noqa: E402

LEADING = ('my', 'the', 'a', 'an', 'our')
MIN_SINGLE = 3


def norm_name(s):
    """Lower case words without punctuation; leading 'my', 'the', 'a' dropped."""
    words = re.findall(r'[^\W_]+', (s or '').casefold())
    while words and words[0] in LEADING and len(words) > 1:
        words = words[1:]
    return ' '.join(words)


def _score(a, b):
    """3 equal names and type, 2 one name's words inside the other's (same type), 1 equal names under another
    type, 0 no match."""
    na, nb = norm_name(a['name']), norm_name(b['name'])
    if not na or not nb:
        return 0
    same_type = a.get('type') == b.get('type')
    if na == nb:
        return 3 if same_type else 1
    if not same_type:
        return 0
    ta, tb = na.split(), nb.split()
    short, long_ = (ta, tb) if len(ta) <= len(tb) else (tb, ta)
    if set(short) <= set(long_) and (len(short) > 1 or len(short[0]) >= MIN_SINGLE):
        return 2
    return 0


def match_entities(first, second):
    """{ref of the first reading: (ref of the second reading, other type?)}; each entity is used once, the best
    matches first, ties in the order given."""
    pairs = sorted(((-_score(a, b), i, j) for i, a in enumerate(first) for j, b in enumerate(second)
                    if _score(a, b)))
    out, used_a, used_b = {}, set(), set()
    for neg, i, j in pairs:
        if i in used_a or j in used_b:
            continue
        used_a.add(i)
        used_b.add(j)
        out[first[i]['ref']] = (second[j]['ref'], neg == -1)
    return out


def compare_page(a, b):
    m = match_entities(a['entities'], b['entities'])
    to_b = {records.AUTHOR_REF: records.AUTHOR_REF}
    to_b.update({ref: other for ref, (other, _) in m.items()})
    ents = [{'ref': e['ref'], 'confirmed': e['ref'] in m, 'other': m.get(e['ref'], (None, False))[0],
             'other_type': m.get(e['ref'], (None, False))[1]} for e in a['entities']]
    b_pairs = {}
    for n, r in enumerate(b['relations']):
        b_pairs.setdefault(frozenset((r['from'], r['to'])), []).append(n)
    hit, rels = set(), []
    for r in a['relations']:
        key = frozenset((to_b.get(r['from']), to_b.get(r['to'])))
        found = b_pairs.get(key, []) if None not in key else []
        same = [n for n in found if records.relation_type(b['relations'][n]['type']) == records.relation_type(r['type'])]
        hit.update(found)
        rels.append({'pair': bool(found), 'type': bool(same)})
    matched_b = {other for other, _ in m.values()}
    return {'unit': a.get('unit'), 'entities': ents, 'relations': rels,
            'other_only_entities': [e['ref'] for e in b['entities'] if e['ref'] not in matched_b],
            'other_only_relations': [n for n in range(len(b['relations'])) if n not in hit]}


def summarize(pages):
    return {'pages': len(pages),
            'entities': sum(len(p['entities']) for p in pages),
            'entities_confirmed': sum(e['confirmed'] for p in pages for e in p['entities']),
            'entities_other_type': sum(e['other_type'] for p in pages for e in p['entities']),
            'relations': sum(len(p['relations']) for p in pages),
            'relations_pair_confirmed': sum(r['pair'] for p in pages for r in p['relations']),
            'relations_type_same': sum(r['type'] for p in pages for r in p['relations']),
            'other_only_entities': sum(len(p['other_only_entities']) for p in pages),
            'other_only_relations': sum(len(p['other_only_relations']) for p in pages)}


def compare_sets(first, second):
    """`first` and `second` map unit -> record. Pages read by one reader only are named, not compared."""
    both = [u for u in first if u in second]
    return {'pages': [compare_page(first[u], second[u]) for u in both],
            'only_first': [u for u in first if u not in second],
            'only_second': [u for u in second if u not in first]}


def load(paths):
    out = {}
    for path in paths:
        with open(path, encoding='utf-8') as f:
            for line in f:
                if line.strip():
                    r = json.loads(line)
                    out[r.get('unit') or r['pages'][0]['id']] = r
    return out


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('first', nargs='+')
    ap.add_argument('--against', nargs='+', required=True)
    ap.add_argument('--out')
    a = ap.parse_args(argv)
    first, second = load(a.first), load(a.against)
    got = compare_sets({u: r for u, r in first.items() if u in second}, second)
    s = summarize(got['pages'])
    s['second_pages_without_first'] = len(got['only_second'])
    print(json.dumps(s, indent=1))
    if a.out:
        refuse_unsafe_outputs([a.out])
        left = [{'unit': p['unit'],
                 'first_unconfirmed_entities': [e['ref'] for e in p['entities'] if not e['confirmed']],
                 'first_unconfirmed_relations': [n for n, r in enumerate(p['relations']) if not r['pair']],
                 'second_only_entities': p['other_only_entities'],
                 'second_only_relations': p['other_only_relations']} for p in got['pages']]
        fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            json.dump(left, f, indent=1)


if __name__ == '__main__':
    main()
