#!/usr/bin/env python3
"""Joining entities across readers' batches: which entities a joiner should look at together, how a joiner
answers, and the merge pairs that follow.

Standard library only; no files. Names alone never merge two entities: the keys here only decide which entities
are SHOWN together to a joiner, who decides from names, notes, dates and companions.
"""
import collections
import re

import compare

KIN = {'mother': 'mom mommy mama mum mummy ma mother', 'father': 'dad daddy papa pa pop father',
       'husband': 'husband hubby', 'wife': 'wife', 'grandmother': 'grandma grandmother granny nana gran',
       'grandfather': 'grandpa grandfather granddad grandad', 'sister': 'sister sis', 'brother': 'brother bro',
       'son': 'son', 'daughter': 'daughter', 'aunt': 'aunt auntie aunty', 'uncle': 'uncle',
       'boyfriend': 'boyfriend bf', 'girlfriend': 'girlfriend gf', 'therapist': 'therapist counselor counsellor',
       'boss': 'boss supervisor manager'}
KIN_OF = {w: k for k, words in KIN.items() for w in words.split()}
MIN_WORD = 3
MAX_BLOCK = 60
LINE = re.compile(r'^\s*(same|maybe|author)\s*:\s*([\d\s,]+)$', re.I)


def name_keys(names):
    """The keys under which an entity with these written names is shown beside others."""
    keys = set()
    for raw in names:
        letters = re.findall(r'[^\W_]+', (raw or '').casefold())
        if len(letters) >= 2 and all(len(w) == 1 for w in letters):      # initials written apart: A.E., A E
            keys.add('init:' + ''.join(letters))
            continue
        words = compare.norm_name(raw).split()
        if not words:
            continue
        found = False
        for w in words:
            if w in KIN_OF:
                keys.add('kin:' + KIN_OF[w])
                found = True
            elif len(w) >= MIN_WORD:
                keys.add(w)
                found = True
        if len(words) >= 2:
            keys.add('init:' + ''.join(w[0] for w in words))
            found = True
        elif re.fullmatch(r'[A-Z]{2,3}', raw.strip().strip('.')):          # initials written together: AE
            keys.add('init:' + words[0])
            found = True
        if not found:
            keys.add('name:' + ' '.join(words))
    return keys


def _names(e):
    return [n['name'] for n in e.get('names') or []] or [e.get('name', '')]


def blocks(roster, max_block=MAX_BLOCK):
    """{key: [entity ids]}: entities of one type that share a key, two or more. A key shared by more than
    `max_block` entities is left out; entities with an equal whole name still meet under that name."""
    by = collections.defaultdict(set)
    whole = collections.defaultdict(set)
    for e in roster:
        for k in name_keys(_names(e)):
            by[(e['type'], k)].add(e['id'])
        for n in _names(e):
            norm = compare.norm_name(n)
            if norm:
                whole[(e['type'], 'name:' + norm)].add(e['id'])
    out = {}
    for (typ, k), ids in by.items():
        if 2 <= len(ids) <= max_block:
            out['%s|%s' % (typ, k)] = sorted(ids)
        elif len(ids) > max_block:
            for (t2, k2), ids2 in whole.items():
                if t2 == typ and 2 <= len(ids2) <= max_block and ids2 <= ids:
                    out['%s|%s' % (t2, k2)] = sorted(ids2)
    seen, unique = set(), {}
    for k in sorted(out):                       # the same set of entities under two keys is shown once
        t = (k.split('|')[0], tuple(out[k]))
        if t not in seen:
            seen.add(t)
            unique[k] = out[k]
    return unique


def chunks(blocks_, max_lines=120):
    """Blocks packed into chunks of at most `max_lines` distinct entities; a block is never split, so a block
    larger than the limit is a chunk of its own. Blocks follow their key order, so one type stays together."""
    out, cur, ids = [], [], set()
    for k in sorted(blocks_):
        b = list(blocks_[k])
        if len(b) > max_lines:
            out.append([b])
            continue
        if cur and len(ids | set(b)) > max_lines:
            out.append(cur)
            cur, ids = [], set()
        cur.append(b)
        ids |= set(b)
    if cur:
        out.append(cur)
    return out


def _joined(groups):
    """Groups that share a member become one group; each sorted, the list sorted."""
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for g in groups:
        for x in g[1:]:
            parent[find(x)] = find(g[0])
    out = collections.defaultdict(list)
    for x in sorted(parent):
        out[find(x)].append(x)
    return sorted(g for g in out.values() if len(g) > 1)


def parse_answer(text, known):
    """A joiner's answer for one chunk: lines 'same: 1 2 3' (one entity), 'maybe: 4 5' (possibly one, keep
    apart), 'author: 9' (the entity is the journal's author), or 'none'. `known`: the ids shown. Raises
    ValueError naming the lines at fault (never their content)."""
    same, maybe, author, errors = [], [], [], []
    for n, line in enumerate(text.splitlines(), 1):
        if not line.strip() or line.strip().lower() == 'none':
            continue
        m = LINE.match(line)
        if not m:
            errors.append('line %d: use "same: ids", "maybe: ids", "author: ids" or "none"' % n)
            continue
        ids = [int(x) for x in re.findall(r'\d+', m.group(2))]
        if any(i not in known for i in ids):
            errors.append('line %d: an id that was not shown' % n)
            continue
        kind = m.group(1).lower()
        if kind == 'author':
            author += ids
        elif len(set(ids)) < 2:
            errors.append('line %d: needs two or more different ids' % n)
        elif kind == 'same':
            same.append(ids)
        else:
            maybe.append(sorted(set(ids)))
    if errors:
        raise ValueError('; '.join(errors))
    return {'same': _joined(same), 'maybe': sorted(maybe), 'author': sorted(set(author))}


def confirmed(proposed, checked):
    """The parts of the proposed groups that a second judge also holds together: within each proposed group,
    the members the checker's groups connect."""
    out = []
    for g in proposed:
        inside = [[x for x in c if x in g] for c in checked]
        out += _joined([c for c in inside if len(c) > 1])
    return sorted(out)


def merge_pairs(groups, pages):
    """[{'keep': id, 'drop': id}] for the groups (joined where they overlap): the entity on most pages is kept,
    ties to the lowest id."""
    out = []
    for g in _joined(groups):
        keep = sorted(g, key=lambda i: (-pages.get(i, 0), i))[0]
        out += [{'keep': keep, 'drop': i} for i in g if i != keep]
    return out


CHECK = re.compile(r'^\s*(\d+)\s*:\s*(ok|no|same\b.*)$', re.I)


def parse_check(text, groups):
    """A second judge's answer on proposed groups, numbered from 1: 'N: ok' (all one entity), 'N: no' (none are
    the same), or 'N: same 1 2 | 3 4' (these parts are each one entity; ids left out stay apart). Returns the
    groups the judge holds together. Raises ValueError naming the lines or groups at fault."""
    out, seen, errors = {}, set(), []
    for n, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        m = CHECK.match(line)
        if not m or not 1 <= int(m.group(1)) <= len(groups):
            errors.append('line %d: use "N: ok", "N: no" or "N: same ids | ids" with a group number shown' % n)
            continue
        g = int(m.group(1))
        word = m.group(2).strip().lower()
        if g in seen:
            errors.append('line %d: group answered twice' % n)
            continue
        seen.add(g)
        if word == 'ok':
            out[g] = [sorted(groups[g - 1])]
        elif word == 'no':
            out[g] = []
        else:
            parts = [[int(x) for x in re.findall(r'\d+', part)] for part in word[4:].split('|')]
            flat = [i for part in parts for i in part]
            if any(i not in groups[g - 1] for i in flat):
                errors.append('line %d: an id that is not in that group' % n)
            elif len(flat) != len(set(flat)):
                errors.append('line %d: an id in two parts' % n)
            else:
                out[g] = [sorted(part) for part in parts if len(part) > 1]
    missing = [g for g in range(1, len(groups) + 1) if g not in seen]
    if missing:
        errors.append('no answer for group %s' % ', group '.join(map(str, missing)))
    if errors:
        raise ValueError('; '.join(errors))
    return [part for g in sorted(out) for part in out[g]]
