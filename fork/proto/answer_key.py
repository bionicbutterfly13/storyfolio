#!/usr/bin/env python3
"""Build an answer key (a queries file the search eval and run_offline.py read) from judged topic labels.

Standard library only. Prints numbers only; the output must be outside any git work tree.

  answer_key.py --queries <data dir>/queries.json --labels <data dir>/final.json --pool <data dir>/pages.jsonl
          --out <data dir>/answer-key.json [--wording original|simplified] [--kinds find-all,find-all-person]

--queries: {"queries": [{"id", "kind", "original", "simplified"}]}; a query's id is the topic id of its labels.
--labels: {"rules_version", "read": [segment id, ...], "labels": {segment id: {topic: {"unsure": bool}}}}, where a
segment id is "<span id>|<page id>" and "read" lists every segment the judges read.
--pool: a JSONL file with an "id" per line, the pages the runs rank (the same candidates).

Per query and page in the pool: relevant when any segment of the page has a sure label for the topic,
judged_partial when it has only unsure labels, judged_not when the page was read and has none (labels set aside
by a rule count as none), otherwise unjudged. "irrelevant" stays empty. The cap is the pool size, so a run ranks
every candidate and recall can be read at any depth.
"""
import argparse
import hashlib
import json
import os
import sys

import entries
import export_pages

WORDINGS = ('original', 'simplified')
DEFAULT_KINDS = ('find-all', 'find-all-person')


def page_of(seg_id):
    span, bar, page = seg_id.rpartition('|')
    if not bar or not span or not page:
        raise ValueError('segment id %r is not "<span id>|<page id>"' % seg_id)
    return page


def build_key(queries, labels, pool, wording='original', kinds=DEFAULT_KINDS):
    """(key, report). Raises ValueError on inputs that would give a wrong key."""
    if wording not in WORDINGS:
        raise ValueError('wording must be one of %s' % ', '.join(WORDINGS))
    if not kinds:
        raise ValueError('no query kinds given')
    if not pool:
        raise ValueError('the pool is empty')
    if not isinstance(labels.get('read'), list) or not isinstance(labels.get('labels'), dict):
        raise ValueError('the labels file needs "read" (a list of every segment read) and "labels"')
    if not all(isinstance(s, str) for s in labels['read']):
        raise ValueError('"read" must list segment ids')
    read = set(labels['read'])
    read_pages = {page_of(s) for s in read}
    sure, unsure = {}, {}
    for s, topics in labels['labels'].items():
        page = page_of(s)
        if s not in read:
            raise ValueError('segment %r is labelled but not listed as read' % s)
        for topic, entry in topics.items():
            if not isinstance(entry, dict) or not isinstance(entry.get('unsure'), bool):
                raise ValueError('segment %r, topic %r: needs "unsure": true or false' % (s, topic))
            (unsure if entry['unsure'] else sure).setdefault(topic, set()).add(page)
    items = queries['queries']
    ids = [q.get('id') for q in items]
    if not all(isinstance(i, str) and i.strip() for i in ids):
        raise ValueError('every query needs an id that is text')
    if len(ids) != len(set(ids)):
        raise ValueError('a query id appears twice')
    if not all(isinstance(q.get('kind'), str) and q['kind'] for q in items):
        raise ValueError('every query needs a kind')
    out, skipped, outside = [], {}, {}
    for q in items:
        if q.get('kind') not in kinds:
            skipped[q.get('kind')] = skipped.get(q.get('kind'), 0) + 1
            continue
        text = q.get(wording)
        if not isinstance(text, str) or not text.strip():
            raise ValueError('query %r has no %s wording' % (q['id'], wording))
        rel = sure.get(q['id'], set())
        part = unsure.get(q['id'], set()) - rel
        outside[q['id']] = {'relevant': len(rel - pool), 'partial': len(part - pool)}
        rel, part = rel & pool, part & pool
        out.append({'id': q['id'], 'query': text, 'mode': 'related', 'category': q['kind'], 'cap': len(pool),
                    'relevant': sorted(rel), 'irrelevant': [], 'judged_partial': sorted(part),
                    'judged_not': sorted((read_pages & pool) - rel - part)})
    asked = {q['id'] for q in items}
    report = {'skipped_queries': skipped, 'outside_pool': outside, 'pool_pages_not_read': len(pool - read_pages),
              'topics_without_query': sorted((set(sure) | set(unsure)) - asked)}
    return {'queries': out}, report


# ---------- files ----------
def read_bytes(path):
    with open(path, 'rb') as f:
        return f.read()


def parse_pool(raw):
    """Page ids of a JSONL pool file, from its bytes (read once, so the recorded sha256 matches)."""
    pool = set()
    for n, line in enumerate(raw.decode('utf-8').split('\n'), 1):
        if not line.strip():
            continue
        try:
            pid = json.loads(line)['id']
        except (ValueError, KeyError, TypeError):
            raise SystemExit('pool line %d: need a JSON object with an id' % n) from None
        if not isinstance(pid, str) or not pid.strip():
            raise SystemExit('pool line %d: the id must be text' % n)
        pool.add(pid)
    return pool


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--queries', required=True)
    ap.add_argument('--labels', required=True)
    ap.add_argument('--pool', required=True)
    ap.add_argument('--out', required=True, help='JSON output path (outside any git work tree)')
    ap.add_argument('--wording', default='original', choices=WORDINGS)
    ap.add_argument('--kinds', default=','.join(DEFAULT_KINDS))
    args = ap.parse_args(argv)
    export_pages.refuse_unsafe_outputs([args.out])
    entries.refuse_output_is_input(args.out, [args.queries, args.labels, args.pool])
    raw_q, raw_l, raw_p = (read_bytes(p) for p in (args.queries, args.labels, args.pool))
    try:
        pool = parse_pool(raw_p)
    except UnicodeDecodeError:
        raise SystemExit('the pool file is not UTF-8') from None
    try:
        labels = json.loads(raw_l.decode('utf-8'))
        key, report = build_key(json.loads(raw_q.decode('utf-8')), labels, pool, args.wording,
                                tuple(k for k in args.kinds.split(',') if k))
    except (ValueError, KeyError, TypeError, AttributeError) as e:
        raise SystemExit('error: %s' % e)
    key = {'_readme': 'PRIVATE. Never commit. Answer key built by answer_key.py; no text but the queries.',
           'source': {'rules_version': labels.get('rules_version'), 'wording': args.wording,
                      'queries_sha256': hashlib.sha256(raw_q).hexdigest(),
                      'labels_sha256': hashlib.sha256(raw_l).hexdigest(),
                      'pool_sha256': hashlib.sha256(raw_p).hexdigest(), 'pool_size': len(pool)},
           **key}
    export_pages.write_atomic(args.out, [json.dumps(key, indent=1, ensure_ascii=False)])
    print('pool pages: %d (never read: %d)' % (len(pool), report['pool_pages_not_read']))
    for q in key['queries']:
        o = report['outside_pool'][q['id']]
        print('%s relevant=%d partial=%d not=%d (outside the pool: relevant=%d partial=%d)' % (
            q['id'], len(q['relevant']), len(q['judged_partial']), len(q['judged_not']), o['relevant'], o['partial']))
    print('queries of other kinds skipped: %s' % (', '.join('%s %d' % kv for kv in sorted(report['skipped_queries'].items()))
                                                  or 'none'))
    print('topics with labels but no query: %d' % len(report['topics_without_query']))


if __name__ == '__main__':
    main(sys.argv[1:])
