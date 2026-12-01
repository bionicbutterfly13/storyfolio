#!/usr/bin/env python3
"""What a reader writes for one part of a batch, and how two readers' answers compare.

Standard library only; no files, and no text of the answers in an error: numbers, codes and counts.

A reader answers the numbered items of a part, one line per item, every number once:

  <number>: <answer>

The answer format of a batch (its spec) is one of:
  choice    one code of a fixed list, then any flags: "3: S m". {"kind": "choice", "choices": [...], "flags": [...],
            "unsure": true|false, "types": true|false}. With "unsure", ? may follow the code ("3: p?"). With
            "types", the codes of a types file of borderline cases (borderline.py) are also allowed.
            Value: {"answer": code, "unsure": bool, "flags": [flag, ...]}.
  labels    "-" for none, or labels separated by spaces or commas, each with ? after it when the reader cannot tell.
            {"kind": "labels", "codes": [...], "needs": {code: code}}: a label is a code ("t01?").
            {"kind": "labels", "rules_version": v}: a label is <topic>.<role> of that rule set (rules.parse_label);
            a topic that needs another topic (needs) only stands together with it.
            Value: {topic: [role or null, unsure]}.
  starts    "-" for no start, or the lines on which an entry starts, each with its kind: "7d 22n" (starts.KINDS).
            Lines are those of the whole page, rise, and may not be blank. Value: [[line, kind], ...].
  mentions  the lines of mentions.py, checked by mentions.parse_lines. Value: [mention, ...].
"""
import re

import mentions
import rules as rules_mod
import starts as starts_mod

FORMATS = ('choice', 'labels', 'starts', 'mentions')
LINE = re.compile(r'^\s*(\d+)\s*:\s*(.*?)\s*$')
MARK = re.compile(r'^(\d+)([a-z])$')
CODE = re.compile(r'[A-Za-z][A-Za-z0-9_-]*')


def _codes(values, what, errors):
    if not isinstance(values, list) or not values and what == 'choices':
        errors.append('%s must be a list%s' % (what, ' of at least one code' if what == 'choices' else ''))
        return []
    for v in values:
        if not isinstance(v, str) or not CODE.fullmatch(v):
            errors.append('%s: %r is not a code (a letter, then letters, digits, _ or -)' % (what, v))
    seen = [v for v in values if isinstance(v, str)]
    if len(set(seen)) != len(seen):
        errors.append('%s: a code appears twice' % what)
    return seen


def check_spec(spec):
    """The spec itself when it is a valid answer format; raises ValueError listing every problem."""
    if not isinstance(spec, dict) or spec.get('kind') not in FORMATS:
        raise ValueError('the answer format must be one of: %s' % ', '.join(FORMATS))
    errors = []
    kind = spec['kind']
    if kind == 'choice':
        choices = _codes(spec.get('choices'), 'choices', errors)
        flags = _codes(spec.get('flags', []), 'flags', errors)
        if set(choices) & set(flags):
            errors.append('a code is both a choice and a flag')
        for key in ('unsure', 'types'):
            if not isinstance(spec.get(key, False), bool):
                errors.append('%s must be true or false' % key)
    elif kind == 'labels':
        if ('codes' in spec) == ('rules_version' in spec):
            errors.append('a labels format takes either codes or a rules_version')
        elif 'codes' in spec:
            codes = _codes(spec['codes'], 'codes', errors)
            needs = spec.get('needs', {})
            if not isinstance(needs, dict) or any(k not in codes or v not in codes or k == v for k, v in needs.items()):
                errors.append('needs must map a code to another code of the list')
        elif not isinstance(spec['rules_version'], str) or not spec['rules_version']:
            errors.append('rules_version must be text')
    if errors:
        raise ValueError('\n'.join(errors))
    return spec


def numbered(text, count):
    """({number: body}, problems) for the lines of a reader: every number 1..count once."""
    out, errors = {}, []
    for raw in text.splitlines():
        if not raw.strip():
            continue
        m = LINE.match(raw)
        if not m:
            errors.append('unreadable line (write "N: answer")')
            continue
        n = int(m.group(1))
        if not 1 <= n <= count:
            errors.append('number %d is outside 1..%d' % (n, count))
        elif n in out:
            errors.append('number %d appears twice' % n)
        else:
            out[n] = m.group(2)
    missing = [n for n in range(1, count + 1) if n not in out]
    if missing:
        errors.append('missing numbers: %s' % ' '.join(map(str, missing)))
    return out, errors


def _choice(n, body, spec, choices, errors):
    tokens = body.split()
    if not tokens:
        errors.append('%d: no answer' % n)
        return None
    code, unsure = tokens[0], False
    if code.endswith('?'):
        code, unsure = code[:-1], True
        if not spec.get('unsure'):
            errors.append('%d: this format cannot take ? after the answer' % n)
    bad = len(errors)
    if code not in choices:
        errors.append('%d: unknown answer (use one of: %s)' % (n, ' '.join(choices)))
    flags = []
    for f in tokens[1:]:
        if f not in spec.get('flags', []):
            errors.append('%d: unknown flag (flags: %s)' % (n, ' '.join(spec.get('flags', [])) or 'none'))
        elif f in flags:
            errors.append('%d: flag %s twice' % (n, f))
        else:
            flags.append(f)
    return None if len(errors) > bad else {'answer': code, 'unsure': unsure, 'flags': sorted(flags)}


def _labels(n, body, topics, needs, by_rules, errors):
    if body == '-':
        return {}
    tokens = body.replace(',', ' ').split()
    if not tokens:
        errors.append('%d: empty answer, write "-" for none' % n)
        return None
    bad = len(errors)
    out = {}
    for token in tokens:
        if not by_rules:
            unsure = token.endswith('?')
            topic, role = (token[:-1] if unsure else token), None
            if topic not in topics:
                errors.append('%d: unknown code (codes: %s)' % (n, ' '.join(topics)))
                continue
        else:
            try:
                topic, role, unsure = rules_mod.parse_label(token, topics)
            except ValueError as e:
                errors.append('%d: %s' % (n, e))
                continue
        if topic in out:
            errors.append('%d: %s twice (give its one best label)' % (n, topic))
        else:
            out[topic] = [role, unsure]
    for topic, need in needs.items():
        if topic in out and need not in out:
            errors.append('%d: %s needs %s' % (n, topic, need))
    return None if len(errors) > bad else out


def _starts(n, body, lines, errors):
    if body == '-':
        return []
    tokens = body.replace(',', ' ').split()
    if not tokens:
        errors.append('%d: empty answer, write "-" for no start' % n)
        return None
    bad = len(errors)
    marks = []
    for token in tokens:
        m = MARK.match(token)
        if not m or m.group(2) not in starts_mod.KINDS:
            errors.append('%d: unreadable mark (a line number, then %s)' % (n, ' or '.join(starts_mod.KINDS)))
            continue
        k = int(m.group(1))
        if not 1 <= k <= len(lines):
            errors.append('%d: line %d is outside 1..%d' % (n, k, len(lines)))
        elif not lines[k - 1].strip():
            errors.append('%d: line %d is blank' % (n, k))
        elif marks and k <= marks[-1][0]:
            errors.append('%d: line numbers must rise' % n)
        else:
            marks.append([k, m.group(2)])
    return None if len(errors) > bad else marks


def parse(text, spec, count, lines=None, rule_set=None, more=()):
    """{number: value} for the answers of a part with `count` numbered items; raises ValueError listing every
    problem. `lines`: for starts, the lines of each item's page, in item order. `rule_set`: for labels by rules,
    the rule set (its version must be the spec's). `more`: for a choice with types, the type codes."""
    check_spec(spec)
    kind = spec['kind']
    if kind == 'mentions':
        return mentions.parse_lines(text, count)
    if kind == 'starts' and (lines is None or len(lines) != count):
        raise ValueError('starts are checked against the lines of every page of the part')
    topics, needs = None, {}
    if kind == 'labels':
        if 'codes' in spec:
            topics, needs = dict.fromkeys(spec['codes']), dict(spec.get('needs', {}))
        else:
            if rule_set is None or rule_set.get('version') != spec['rules_version']:
                raise ValueError('the labels need the rule set of version %s' % spec['rules_version'])
            topics = rules_mod.roles(rule_set)
            needs = {t['id']: t['needs'] for t in rule_set['topics'] if t.get('needs')}
    choices = list(spec.get('choices', []))
    if kind == 'choice':
        clash = [c for c in more if c in choices]
        if clash:
            raise ValueError('a type code is also a fixed answer: %s' % ' '.join(clash))
        choices += list(more) if spec.get('types') else []
    bodies, errors = numbered(text, count)
    out = {}
    for n in sorted(bodies):
        body = bodies[n]
        if kind == 'choice':
            value = _choice(n, body, spec, choices, errors)
        elif kind == 'labels':
            value = _labels(n, body, topics, needs, 'rules_version' in spec, errors)
        else:
            value = _starts(n, body, lines[n - 1], errors)
        if value is not None:
            out[n] = value
    if errors:
        raise ValueError('\n'.join(errors))
    return out


def filled(value):
    """True when an answer says something: a choice, or at least one label, start or mention."""
    return bool(value)


def kappa(pairs):
    """Cohen's kappa of two readers' answers [(a, b), ...] over any categories; None when it is undefined (no
    pairs, or both readers always gave one and the same answer)."""
    pairs = list(pairs)
    n = len(pairs)
    if not n:
        return None
    po = sum(1 for a, b in pairs if a == b) / n
    cats = {x for p in pairs for x in p}
    pe = sum((sum(1 for a, _ in pairs if a == c) / n) * (sum(1 for _, b in pairs if b == c) / n) for c in cats)
    return None if pe == 1 else (po - pe) / (1 - pe)
