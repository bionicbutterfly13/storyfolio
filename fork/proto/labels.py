#!/usr/bin/env python3
"""Merge the labels several readers gave one segment into the label that is kept.

Standard library only; no files, no text: topic ids, role codes and counts.

A reader's labels for a segment are {topic id: (role code, unsure)}. merge_segment() settles the labels of the
main readers (two, or three where a third read was made). add_extra() takes readers of another kind (for
example another model): they never settle or change a label, they can only put one back as unsure for review.

agree() compares two readers label by label. merge_labels() settles every segment of a set of spans: merge_segment
over two passes (and a third where one was made), add_extra, then the rules by date (rules.apply_dates); segments
carried from an earlier round keep their labels.

Command lines (print topic ids and numbers only; outputs must be outside any git work tree). The passes are those
of batches.py, answer format labels:

  labels.py agree --a <pass> --b <pass> [--rules R] [--partial] [--out agree.json]
          [--items-out items.json --select one-pass|not-agreed [--topic T] [--whole-groups]]
      Per topic: how often the two passes agree, in the states of STATES, and Cohen's kappa of "gave the label"
      (any, and sure only). --items-out writes the items of pass A where a label is given by one pass only
      (one-pass) or not agreed (not-agreed), for one topic or any; --whole-groups takes every item of their
      groups (a whole entry). With --topic each item gets the class one-sure (a pass gave it without ?) or
      unsure-only.
  labels.py merge --spans S --rules R --order <page-order.jsonl> --a <pass> --b <pass> [--c <pass>]
          [--extra <pass> ...] [--carried carried.json --old <final.json>] --out <final.json>
      The merged labels of every segment of the spans: {"rules_version", "segments", "read", "labels",
      "set_aside", "extra_readers", "carried"}, the labels file answer_key.py reads.
"""
import argparse
import collections
import re
import sys

import answers
import entries
import rules as rules_mod

READERS = (2, 3)
ROLE = re.compile(r'[a-z][a-z-]*')   # the role codes of rules.py


def _check(passes, topics, no_role=False):
    known = set(topics)
    for labels in passes:
        for topic, vote in labels.items():
            if topic not in known:
                raise ValueError('a reader labelled an unknown topic: %r' % (topic,))
            if (not isinstance(vote, (tuple, list)) or len(vote) != 2 or not isinstance(vote[1], bool)
                    or not (no_role and vote[0] is None or isinstance(vote[0], str) and ROLE.fullmatch(vote[0]))):
                raise ValueError('topic %s: a vote must be (role code, unsure)' % topic)


def _entry(votes, readers):
    count = {}
    for role, _unsure in votes:
        count[role] = count.get(role, 0) + 1
    top = max(count, key=lambda r: (count[r], r))
    return {'role': top if count[top] >= 2 else None, 'roles': sorted(count),
            'unsure': sum(1 for _role, unsure in votes if unsure) * 2 >= len(votes),
            'votes': len(votes), 'of': readers}


def merge_segment(passes, topics):
    """(kept, dropped) for one segment read by two or three readers.

    A label is kept when at least two readers give it. Its role is the one at least two of them chose (None when
    no role has two votes; all roles are listed); it is unsure when at least half of its votes are unsure.
    dropped maps a topic only one reader gave to 'dropped' (three readers) or 'one of two, no third read'."""
    if len(passes) not in READERS:
        raise ValueError('a segment is merged from two or three readers, not %d' % len(passes))
    topics = list(topics)
    _check(passes, topics)
    kept, dropped = {}, {}
    for topic in topics:
        votes = [p[topic] for p in passes if topic in p]
        if len(votes) >= 2:
            kept[topic] = _entry(votes, len(passes))
        elif votes:
            dropped[topic] = 'dropped' if len(passes) == 3 else 'one of two, no third read'
    return kept, dropped


def add_extra(kept, extra, topics, needs=None):
    """(labels, added): `kept` plus the topics every extra reader gives and `kept` lacks, each added as unsure
    with 'source': 'extra'. Needs at least two extra readers; a kept label is never changed. `needs` maps a
    topic to the topic that must be kept or added with it: without that topic the label is not added, whatever
    the order of `topics`."""
    topics = list(topics)
    _check(extra, topics)
    unknown = [t for t in kept if t not in topics]
    if unknown:
        raise ValueError('a kept label has an unknown topic: %r' % (unknown[0],))
    out = {t: dict(e) for t, e in kept.items()}
    if len(extra) < 2:
        return out, []
    needs = needs or {}
    new = {t for t in topics if t not in out and all(t in p for p in extra)}
    while True:                                # drop what needs a topic that is neither kept nor being added
        lacking = {t for t in new if needs.get(t) is not None and needs[t] not in out and needs[t] not in new}
        if not lacking:
            break
        new -= lacking
    added = [t for t in topics if t in new]
    for topic in added:
        entry = _entry([p[topic] for p in extra], len(extra))
        entry.update(unsure=True, source='extra')
        out[topic] = entry
    return out, added


# ---------- agreement ----------
STATES = ('agreed', 'role-split', 'unsure', 'one-only', 'one-unsure')


def state(x, y):
    """The state of one topic on one item, from the two readers' (role, unsure), None for no label. A label by
    code has the role None, so two sure labels by code agree."""
    if x and y:
        if x[1] or y[1]:
            return 'unsure'
        return 'agreed' if x[0] == y[0] else 'role-split'
    return 'one-unsure' if (x or y)[1] else 'one-only'


def agree(a, b, topics):
    """{'topics': {topic: {'a', 'b', 'counts', 'kappa_any', 'kappa_sure'}}, 'states': {item: {topic: {'state',
    'A', 'B'}}}} for two readers' labels of the same items ({item: {topic: (role or None, unsure)}})."""
    if set(a) != set(b):
        raise ValueError('the two readers did not read the same items')
    topics = list(topics)
    _check([a[i] for i in a] + [b[i] for i in b], topics, no_role=True)    # labels by code have no role
    items = list(a)
    out, states = {}, {}
    for t in topics:
        counts = dict.fromkeys(STATES, 0)
        for i in items:
            x, y = a[i].get(t), b[i].get(t)
            if x or y:
                st = state(x, y)
                counts[st] += 1
                states.setdefault(i, {})[t] = {'state': st, 'A': x and list(x), 'B': y and list(y)}
        out[t] = {'a': sum(1 for i in items if t in a[i]), 'b': sum(1 for i in items if t in b[i]), 'counts': counts,
                  'kappa_any': answers.kappa([(t in a[i], t in b[i]) for i in items]),
                  'kappa_sure': answers.kappa([(t in a[i] and not a[i][t][1], t in b[i] and not b[i][t][1])
                                               for i in items])}
    return {'topics': out, 'states': states}


# ---------- merging every segment ----------
def _kept_state(e):
    return 'kept unsure' if e['unsure'] else ('kept' if e['role'] else 'kept, role open')


def undated(kept, set_aside):
    """Every label readers settled on a segment, before the rules by date: the labels kept and those set aside
    (without the reason). A page's date can be corrected, so the rules by date are never carried as a past
    decision: merge_labels applies them again, from the current date, to carried labels as to fresh ones."""
    if set(kept) & set(set_aside):
        raise ValueError('a label is both kept and set aside')
    return dict(kept, **{t: {k: v for k, v in e.items() if k != 'why'} for t, e in set_aside.items()})


def merge_labels(segments, a, b, third, extra, rule_set, dates, carried=(), old=None):
    """(labels, set_aside, stats) for every segment. a, b: {segment: {topic: (role, unsure)}} of the two main
    readers; third: the same for the segments read a third time; extra: a list of such readings by readers of
    another kind (used on the segments all of them read); dates: segment -> date of its page. Segments in
    `carried` keep the labels readers settled in `old` (an earlier merge under the same rule version), kept or set
    aside; the rules by date are applied to every segment from `dates`, so a corrected page date counts. stats
    counts, per topic, what happened to its labels."""
    topics = rules_mod.topic_ids(rule_set)
    needs = {t['id']: t['needs'] for t in rule_set['topics'] if t.get('needs')}
    carried = set(carried)
    if carried and (old is None or old.get('rules_version') != rule_set['version']):
        raise ValueError('carried labels must come from a merge under the same rule version')
    segments = list(segments)
    missing = [s for s in segments if s not in carried and (s not in a or s not in b)]
    stray = [s for s in list(third) + [x for e in extra for x in e] if s not in segments]
    if missing or stray:
        raise ValueError('segments without both main reads: %d; reads of unknown segments: %d'
                         % (len(missing), len(stray)))
    final, aside = {}, {}
    stats = {t: collections.Counter() for t in topics}
    for s in segments:
        if s in carried:
            settled = undated(old['labels'].get(s, {}), old.get('set_aside', {}).get(s, {}))
            for t in settled:
                stats[t]['carried'] += 1
        else:
            settled, dropped = merge_segment([a[s], b[s]] + ([third[s]] if s in third else []), topics)
            for t, why in dropped.items():
                stats[t][why] += 1
            if extra and all(s in e for e in extra):
                settled, added = add_extra(settled, [e[s] for e in extra], topics, needs)
                for t in added:
                    stats[t]['added by extra readers'] += 1
        kept, gone = rules_mod.apply_dates(settled, dates[s], rule_set)     # always from the current page date
        if gone:
            aside[s] = {t: dict(settled[t], why=why) for t, why in gone.items()}
        for t in gone:
            stats[t]['set aside by date'] += 1
        if s not in carried:
            for t, e in kept.items():
                stats[t][_kept_state(e)] += 1
        if kept:
            final[s] = kept
    return final, aside, stats


# ---------- commands ----------
def _labels_pass(path, partial=False):
    import batches                      # imported here: the pure functions above need no files
    doc, got = batches.load_pass(path, partial)
    if doc['format']['kind'] != 'labels':
        raise ValueError('a pass of labels is needed')
    return doc, {i: {t: tuple(v) for t, v in labels.items()} for i, labels in got.items()}


def _topics(spec, rules_path):
    if 'codes' in spec:
        return spec['codes']
    if not rules_path:
        raise ValueError('these passes are labelled by a rule set: give --rules')
    rule_set = rules_mod.load(rules_path)
    if rule_set['version'] != spec['rules_version']:
        raise ValueError('the rule set has another version than the passes')
    return rules_mod.topic_ids(rule_set)


def _num(k):
    return 'n/a' if k is None else '%.2f' % k


def cmd_agree(args):
    import batches
    if bool(args.items_out) != bool(args.select):
        raise SystemExit('give --items-out and --select together')
    batches.distinct_passes([args.a, args.b])
    batches.guard_outputs([args.out, args.items_out], [args.rules], passes=[args.a, args.b])
    try:
        doc_a, a = _labels_pass(args.a, args.partial)
        doc_b, b = _labels_pass(args.b, args.partial)
        if doc_a['format'] != doc_b['format']:
            raise ValueError('the two passes have other answer formats')
        batches.same_pages([doc_a, doc_b])
        batches.same_lines([doc_a, doc_b], {i: batches.shown(doc_a['items'][i]) for i in doc_a['items']})
        if not args.partial and set(a) != set(b):
            raise ValueError('the two passes did not read the same items')
        both = [i for i in a if i in b]
        topics = _topics(doc_a['format'], args.rules)
        if args.topic and args.topic not in topics:
            raise ValueError('unknown topic %r' % args.topic)
        got = agree({i: a[i] for i in both}, {i: b[i] for i in both}, topics)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    print('items compared %d' % len(both))
    print('topic  A  B  %s  kappa_any kappa_sure' % '  '.join(STATES))
    for t in topics:
        r = got['topics'][t]
        print('%s  %d  %d  %s  %s %s' % (t, r['a'], r['b'], '  '.join(str(r['counts'][x]) for x in STATES),
                                         _num(r['kappa_any']), _num(r['kappa_sure'])))
    print('items with a label in either pass: %d' % len(got['states']))
    if args.out:
        batches.write_json(args.out, {'items': len(both), 'topics': got['topics'], 'states': got['states']})
    if args.items_out:
        wanted = ('one-only', 'one-unsure') if args.select == 'one-pass' else STATES[1:]
        chosen = {i: st for i, ts in got['states'].items() for t, st in ts.items()
                  if (not args.topic or t == args.topic) and st['state'] in wanted}
        items = doc_a['items']
        if args.whole_groups:
            groups = {items[i]['group'] for i in chosen}
            ids = [i for i in items if items[i]['group'] in groups]
        else:
            ids = [i for i in items if i in chosen]
        out = []
        for i in ids:
            item = dict(items[i])
            if args.topic and i in chosen:
                st = chosen[i]
                item['class'] = 'one-sure' if any(x and not x[1] for x in (st['A'], st['B'])) else 'unsure-only'
            out.append(item)
        if not out:
            raise SystemExit('no item is selected: no items written')
        heads = {g: h for g, h in doc_a.get('headings', {}).items() if g in {x['group'] for x in out}}
        batches.write_json(args.items_out, {'items': out, 'headings': heads})
        print('items for a further read: %d (to answer %d)' % (len(out), sum(1 for x in out if x['answer'])))


def cmd_merge(args):
    import batches
    if bool(args.carried) != bool(args.old):
        raise SystemExit('give --carried and --old together')
    passes = [args.a, args.b] + ([args.c] if args.c else []) + list(args.extra or [])
    batches.distinct_passes(passes)
    batches.guard_outputs([args.out], [args.spans, args.rules, args.order, args.carried, args.old], passes=passes)
    try:
        rule_set = rules_mod.load(args.rules)
        spans = batches.read_spans(args.spans)
        parts = {batches.seg_id(s, p): p for s in spans for p in s['parts']}
        segments = list(parts)
        loaded, docs = [], []
        for path in passes:
            doc, got = _labels_pass(path)
            if doc['format'].get('rules_version') != rule_set['version']:
                raise ValueError('a pass was labelled under another rule version than --rules')
            loaded.append(got)
            docs.append(doc)
        batches.same_pages(docs)
        batches.same_lines(docs, {s: batches.shown(p) for s, p in parts.items()})
        a, b = loaded[0], loaded[1]
        third = loaded[2] if args.c else {}
        extra = loaded[3:] if args.c else loaded[2:]
        rows = dict(entries.load_order(args.order)[0])
        dates = {}
        for s in segments:
            page = parts[s]['page']
            if page not in rows:
                raise ValueError('a page of the spans is not in the page order')
            dates[s] = rows[page]
        carried, old = set(), None
        if args.carried:
            done = rules_mod.read_json(args.carried)
            if done.get('rules_version') != rule_set['version']:
                raise ValueError('the carried segments were read under another rule version')
            carried, old = set(done.get('read', [])), rules_mod.read_json(args.old)
            if carried - set(old.get('read', [])):
                raise ValueError('a carried segment is not among the segments the old labels list as read')
        final, aside, stats = merge_labels(segments, a, b, third, extra, rule_set, dates, carried, old)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    batches.write_json(args.out, {'rules_version': rule_set['version'], 'segments': len(segments), 'read': segments,
                                  'extra_readers': len(extra), 'carried': len(carried), 'labels': final,
                                  'set_aside': aside})
    cols = ('carried', 'kept', 'kept, role open', 'kept unsure', 'dropped', 'one of two, no third read',
            'set aside by date', 'added by extra readers')
    print('segments %d, carried %d, read a third time %d, extra readers %d' % (
        len(segments), len(carried), len(third), len(extra)))
    print('topic  ' + '  '.join(cols))
    for t, st in stats.items():
        print('%s  %s' % (t, '  '.join(str(st[c]) for c in cols)))
    print('labels kept %d (unsure %d) on %d segments; set aside %d' % (
        sum(len(v) for v in final.values()), sum(e['unsure'] for v in final.values() for e in v.values()),
        len(final), sum(len(v) for v in aside.values())))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    ag = sub.add_parser('agree', help='how often two passes agree, per topic')
    ag.add_argument('--a', required=True)
    ag.add_argument('--b', required=True)
    ag.add_argument('--rules', help='the rule set, for passes labelled by one')
    ag.add_argument('--partial', action='store_true', help='compare the items both passes answered so far')
    ag.add_argument('--out')
    ag.add_argument('--items-out')
    ag.add_argument('--select', choices=('one-pass', 'not-agreed'))
    ag.add_argument('--topic')
    ag.add_argument('--whole-groups', action='store_true')
    ag.set_defaults(func=cmd_agree)
    me = sub.add_parser('merge', help='the merged labels of every segment')
    me.add_argument('--spans', required=True)
    me.add_argument('--rules', required=True)
    me.add_argument('--order', required=True)
    me.add_argument('--a', required=True)
    me.add_argument('--b', required=True)
    me.add_argument('--c', help='the third read')
    me.add_argument('--extra', action='append', help='a pass by a reader of another kind; repeatable')
    me.add_argument('--carried', help='carried.json (changes.py carry)')
    me.add_argument('--old', help='the earlier merged labels the carried segments keep')
    me.add_argument('--out', required=True)
    me.set_defaults(func=cmd_merge)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
