#!/usr/bin/env python3
"""Merge the labels several readers gave one segment into the label that is kept.

Standard library only; no files, no text: topic ids, role codes and counts.

A reader's labels for a segment are {topic id: (role code, unsure)}. merge_segment() settles the labels of the
main readers (two, or three where a third read was made). add_extra() takes readers of another kind (for
example another model): they never settle or change a label, they can only put one back as unsure for review.
"""

import re

READERS = (2, 3)
ROLE = re.compile(r'[a-z][a-z-]*')   # the role codes of rules.py


def _check(passes, topics):
    known = set(topics)
    for labels in passes:
        for topic, vote in labels.items():
            if topic not in known:
                raise ValueError('a reader labelled an unknown topic: %r' % (topic,))
            if (not isinstance(vote, (tuple, list)) or len(vote) != 2 or not isinstance(vote[0], str)
                    or not ROLE.fullmatch(vote[0]) or not isinstance(vote[1], bool)):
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
