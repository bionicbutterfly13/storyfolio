#!/usr/bin/env python3
"""A standing rule set for labelling journal text by topic, built from topic rules.

Standard library only. Prints numbers only; outputs must be outside any git work tree.

  rules.py build --rulings <data dir>/rulings.json --topics <data dir>/topics.json --version <new version>
          --out <data dir>/topic-rules.json [--replace]
      --topics says where each ruled row goes: under a role of its topic, or "not-counted", "entry" (decided
      from the whole entry) or "owner" (checked by hand). The build stops when a ruled row is not placed,
      a placed row was never ruled, or a role is defined and not used, so no ruling is lost or invented.
      date_rulings in --rulings go under their topic as rules by date.
  rules.py check --rules <data dir>/topic-rules.json [--rulings <data dir>/rulings.json --topics <data dir>/topics.json]
      Validate the rule set. With both sources, also fail unless the file is exactly what they build.
  rules.py render --rules <data dir>/topic-rules.json [--names <data dir>/names.json]
      Print the rule set for a judge (render), with a line per topic on how its person is written ({topic id:
      line}). The only command that prints rule text: it is the judge's own reading, never copy it anywhere.

A label is written <topic>.<role> (t01.planned), with ? after it when the judge cannot tell. A new batch of pages
is labelled with the same rule set; when the rulings change, build a new version.

Rules by date are not shown to the judges (render leaves them out): apply_dates() applies them to the judged
labels afterwards, from the date of the page, so a judge cannot lean on them.
"""
import argparse
import datetime
import json
import os
import re
import sys
import tempfile

import entries
import export_pages

KINDS = ('counts', 'sub-element')
EFFECTS = ('another-person',)
NOT, ENTRY, OWNER = 'not-counted', 'entry', 'owner'
CODE = re.compile(r'[a-z][a-z-]*')
TOPIC = re.compile(r't\d\d[A-Z]?')
DAY = re.compile(r'\d{4}-\d{2}-\d{2}')
STAMP = re.compile(r'\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}(\.\d{1,6})?)?')
ROW = re.compile(r'[1-9]\d*')
TOPIC_KEYS = ('title', 'rule', 'roles', 'not_counted', 'by_entry', 'by_owner', 'by_date')


# ---------- reading ----------
def _no_repeated_keys(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            raise ValueError('the key %r is given twice' % key)
        out[key] = value
    return out


def read_json(path):
    """A JSON object from a file. Raises ValueError when it cannot be read or gives a key twice."""
    try:
        with open(path, encoding='utf-8') as f:
            obj = json.load(f, object_pairs_hook=_no_repeated_keys)
    except OSError as e:
        raise ValueError('%s: %s' % (path, e.strerror))
    except ValueError as e:
        raise ValueError('%s: %s' % (path, e))
    if not isinstance(obj, dict):
        raise ValueError('%s: not a JSON object' % path)
    return obj


def is_day(text):
    if not isinstance(text, str) or not DAY.fullmatch(text):
        return False
    try:
        datetime.date.fromisoformat(text)
    except ValueError:
        return False
    return True


def page_day(stamp):
    """The day of a page's date: 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM:SS[.fraction]'. Raises ValueError."""
    if isinstance(stamp, str) and STAMP.fullmatch(stamp):
        try:
            datetime.datetime.fromisoformat(stamp)
            return stamp[:10]
        except ValueError:
            pass
    raise ValueError('page date %r is not an ISO date' % (stamp,))


def is_text(x):
    return isinstance(x, str) and bool(x.strip())


def is_row(x):
    return isinstance(x, int) and not isinstance(x, bool) and x >= 1


def same_rule_set(a, b):
    """True when two rule sets are the same JSON. Python calls 1, 1.0 and True equal; JSON does not."""
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


# ---------- the rule set ----------
def check(rules):
    """Raise ValueError unless the rule set is complete and consistent."""
    if not isinstance(rules, dict):
        raise ValueError('rule set: not a JSON object')
    for key in ('version', 'decided_by', 'principles', 'topics'):
        if key not in rules:
            raise ValueError('rule set: missing %r' % key)
    if not is_text(rules['version']):
        raise ValueError('rule set: the version must be text')
    if not isinstance(rules['principles'], list) or not all(is_text(p) for p in rules['principles']):
        raise ValueError('rule set: the principles must be a list of text')
    if not isinstance(rules['topics'], list) or not all(isinstance(t, dict) for t in rules['topics']):
        raise ValueError('rule set: the topics must be a list of objects')
    seen = set()
    for t in rules['topics']:
        tid = t.get('id', '')
        if not isinstance(tid, str) or not TOPIC.fullmatch(tid) or tid in seen:
            raise ValueError('rule set: bad or repeated topic id %r' % (tid,))
        for key in TOPIC_KEYS:
            if key not in t:
                raise ValueError('%s: missing %r' % (tid, key))
        if not is_text(t['title']) or not is_text(t['rule']):
            raise ValueError('%s: title and rule must be text' % tid)
        for key in ('not_counted', 'by_entry', 'by_owner'):
            if not isinstance(t[key], list) or not all(is_text(x) for x in t[key]):
                raise ValueError('%s: %s must be a list of text' % (tid, key))
        for key in ('roles', 'by_date'):
            if not isinstance(t[key], list) or not all(isinstance(x, dict) for x in t[key]):
                raise ValueError('%s: %s must be a list of objects' % (tid, key))
        codes = [r.get('code') for r in t['roles']]
        if not codes or codes[0] != 'plain':
            raise ValueError('%s: the first role must be "plain"' % tid)
        if len(codes) != len(set(codes)):
            raise ValueError('%s: a role code appears twice' % tid)
        for r in t['roles']:
            if (not isinstance(r.get('code'), str) or not CODE.fullmatch(r['code']) or r.get('kind') not in KINDS
                    or not is_text(r.get('means'))):
                raise ValueError('%s: bad role %r' % (tid, r.get('code')))
            if 'rulings' in r and (not isinstance(r['rulings'], list) or not all(is_row(x) for x in r['rulings'])):
                raise ValueError('%s: the rulings of role %s must be row numbers' % (tid, r['code']))
        if t.get('needs') is not None and t['needs'] not in seen:
            raise ValueError('%s: needs a topic that comes before it' % tid)
        for d in t['by_date']:
            if not is_day(d.get('before')) or d.get('effect') not in EFFECTS or not is_text(d.get('means')):
                raise ValueError('%s: bad rule by date' % tid)
        seen.add(tid)


def load(path):
    rules = read_json(path)
    check(rules)
    return rules


def topic_ids(rules):
    return [t['id'] for t in rules['topics']]


def roles(rules):
    """{topic id: {role code: kind}}"""
    return {t['id']: {r['code']: r['kind'] for r in t['roles']} for t in rules['topics']}


def counts(rules):
    topics = rules['topics']
    return {'topics': len(topics), 'roles': sum(len(t['roles']) for t in topics),
            'sub_elements': sum(1 for t in topics for r in t['roles'] if r['kind'] == 'sub-element'),
            'not_counted': sum(len(t['not_counted']) for t in topics),
            'by_entry': sum(len(t['by_entry']) for t in topics),
            'by_owner': sum(len(t['by_owner']) for t in topics),
            'by_date': sum(len(t['by_date']) for t in topics)}


# ---------- labels ----------
def parse_label(token, rules_roles):
    """'t01.planned?' -> ('t01', 'planned', True). Raises ValueError with a message a judge can act on; it names
    the known topic and its roles, never the rejected text, which may be private."""
    unsure = token.endswith('?')
    body = token[:-1] if unsure else token
    topic, dot, role = body.partition('.')
    if topic not in rules_roles:
        raise ValueError('unknown topic (topics: %s)' % ' '.join(rules_roles))
    if not dot:
        raise ValueError('a %s label has no role: write %s.plain or another role of that topic' % (topic, topic))
    if role not in rules_roles[topic]:
        raise ValueError('unknown role of %s (its roles: %s)' % (topic, ' '.join(rules_roles[topic])))
    return topic, role, unsure


def apply_dates(labels, page_date, rules):
    """Apply the rules by date to the labels of one part of a page.

    `labels` maps topic id to anything; `page_date` is the date of the page: 'YYYY-MM-DD', or that followed by
    'THH:MM:SS' and an optional fraction. Returns (kept, set_aside): set_aside maps each removed topic to the effect that removed it. A rule
    removes its topic on pages dated before its day; a topic that needs a removed topic goes with it."""
    day = page_day(page_date)
    effect = {}
    for t in rules['topics']:
        hit = next((d['effect'] for d in t['by_date'] if day < d['before']), None)
        effect[t['id']] = hit or effect.get(t.get('needs'))
    aside = {tid: effect[tid] for tid in labels if effect.get(tid)}
    return {k: v for k, v in labels.items() if k not in aside}, aside


# ---------- text for a judge ----------
def render(rules, names=None):
    """The rule set as text for a judge. `names` may map a topic id to a line about how a person is written.
    Rules by date are left out on purpose."""
    out = ['RULE SET version %s' % rules['version'], '', 'PRINCIPLES']
    out += ['- ' + p for p in rules['principles']]
    for t in rules['topics']:
        out += ['', '%s  %s' % (t['id'], t['title']), '  Rule: ' + t['rule']]
        if names and names.get(t['id']):
            out.append('  ' + names[t['id']])
        if t.get('needs'):
            out.append('  Only together with a %s label on the same part.' % t['needs'])
        out.append('  Roles:')
        for r in t['roles']:
            out.append('    %s.%s%s  %s' % (t['id'], r['code'], '  [sub-element]' if r['kind'] == 'sub-element' else '',
                                             r['means']))
        for x in t['not_counted']:
            out.append('  Does not count: ' + x)
        for x in t['by_entry']:
            out.append('  Decide from the whole entry; add ? when you cannot tell: ' + x)
        for x in t['by_owner']:
            out.append('  Checked by hand: label it with ? : ' + x)
    return '\n'.join(out)


def summary(rules):
    """One line per topic with its role codes, as a reminder at the top of every part."""
    return '\n'.join('%s  %s: %s' % (t['id'], t['title'], ' '.join(r['code'] for r in t['roles']))
                     for t in rules['topics'])


# ---------- build ----------
def build(rulings, topics, version):
    """The rule set that `rulings` (the topic rules) and `topics` (where each ruled row goes) make.
    Raises ValueError when a ruling would be lost or invented."""
    for key in ('decided_by', 'ruled', 'source', 'plain', 'principles', 'topics'):
        if key not in topics:
            raise ValueError('topics: missing %r' % key)
    if not isinstance(topics['topics'], list) or not all(isinstance(t, dict) for t in topics['topics']):
        raise ValueError('topics: the topics must be a list of objects')
    for t in topics['topics']:
        tid = t.get('id')
        if any(key not in t for key in ('id', 'title', 'rule', 'needs', 'place', 'roles')):
            raise ValueError('topics: %r needs id, title, rule, needs, place and roles' % (tid,))
        if not isinstance(t['place'], dict) or not all(isinstance(v, str) for v in t['place'].values()):
            raise ValueError('topics: the place of %r must map row numbers to text' % (tid,))
        if not isinstance(t['roles'], dict) or not all(
                isinstance(r, dict) and 'kind' in r and 'label' in r for r in t['roles'].values()):
            raise ValueError('topics: every role of %r needs a kind and a label' % (tid,))
    table = [t['id'] for t in topics['topics']]
    ruled_topics = {k for k, v in rulings.items() if isinstance(v, dict) and 'rows' in v}
    if ruled_topics != set(table) or len(table) != len(set(table)):
        raise ValueError('the topics ruled and the topics in the table differ: %s'
                         % ' '.join(sorted(ruled_topics ^ set(table))))
    by_date = {}
    dated = rulings.get('date_rulings', [])
    if not isinstance(dated, list) or not all(isinstance(d, dict) for d in dated):
        raise ValueError('date_rulings must be a list of objects')
    for d in dated:
        if d.get('topic') not in table:
            raise ValueError('a ruling by date names an unknown topic: %r' % d.get('topic'))
        if any(key not in d for key in ('before', 'effect', 'ruled', 'description', 'owner_words_in_short')):
            raise ValueError('a ruling by date needs before, effect, ruled, description and owner_words_in_short')
        by_date.setdefault(d['topic'], []).append({
            'before': d['before'], 'effect': d['effect'], 'ruled': d['ruled'],
            'means': 'on pages dated before %s: %s (in short: %s)' % (d['before'], d['description'],
                                                                 d['owner_words_in_short'])})
    out = []
    for t in topics['topics']:
        tid = t['id']
        rows = rulings[tid]['rows']
        if not isinstance(rows, list) or not all(isinstance(x, dict) for x in rows):
            raise ValueError('%s: the ruled rows must be a list of objects' % tid)
        if rulings[tid].get('complete') is not True:
            raise ValueError('%s: the rulings are not marked complete' % tid)
        for x in rows:
            if not is_row(x.get('row')) or not is_text(x.get('description')) or not is_text(
                    x.get('owner_words_in_short')):
                raise ValueError('%s: a ruled row needs a row number from 1, a description and the words in short'
                                 % tid)
        ruled = {x['row']: x for x in rows}
        if not all(ROW.fullmatch(k) for k in t['place']):
            raise ValueError('%s: a placed row is not a plain row number' % tid)
        place = {int(k): v for k, v in t['place'].items()}
        if len(ruled) != len(rows) or set(ruled) != set(place):
            raise ValueError('%s: the rows placed are not the rows ruled' % tid)
        if 'plain' in t['roles'] or 'plain' in place.values():
            raise ValueError('%s: plain is added by the build; it cannot be defined or have rows placed under it'
                             % tid)
        used = {v for v in place.values() if v not in (NOT, ENTRY, OWNER)}
        if used != set(t['roles']):
            raise ValueError('%s: roles used and roles defined differ: %s'
                             % (tid, ' '.join(sorted(used ^ set(t['roles'])))))
        role_list = [{'code': 'plain', 'kind': 'counts', 'means': topics['plain']}]
        for code, role in t['roles'].items():
            covered = sorted(r for r, v in place.items() if v == code)
            role_list.append({'code': code, 'kind': role['kind'],
                              'means': '%s. Covers: %s' % (role['label'],
                                                           '; or '.join(ruled[r]['description'] for r in covered)),
                              'rulings': covered})

        def listed(what):
            return ['%s%s' % (ruled[r]['description'], '' if what == NOT else ' (%s)' % ruled[r]['owner_words_in_short'])
                    for r in sorted(place) if place[r] == what]
        out.append({'id': tid, 'title': t['title'], 'rule': t['rule'], 'needs': t['needs'], 'roles': role_list,
                    'not_counted': listed(NOT), 'by_entry': listed(ENTRY), 'by_owner': listed(OWNER),
                    'by_date': by_date.get(tid, [])})
    rules = {'version': version, 'decided_by': topics['decided_by'], 'ruled': topics['ruled'],
             'source': topics['source'], 'principles': topics['principles'], 'topics': out}
    check(rules)
    return rules


# ---------- commands ----------
def print_counts(rules):
    print('version %s' % rules['version'])
    for key, n in counts(rules).items():
        print('%s: %d' % (key, n))


def write_new(out, text, own_pass=None):
    """Write a file that must not exist yet. Raises FileExistsError, and leaves the file alone, if it does
    by the time of writing."""
    target = export_pages.safe_target(out, own_pass)
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(target), prefix='.rules-', suffix='.tmp')
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, 'w', encoding='utf-8') as f:
            f.write(text + '\n')
        os.link(tmp, target)  # unlike a rename, a link never replaces an existing file
    finally:
        os.unlink(tmp)


def cmd_build(args):
    export_pages.refuse_unsafe_outputs([args.out])
    entries.refuse_output_is_input(args.out, [args.rulings, args.topics])
    try:
        if os.path.exists(args.out):
            if not args.replace:
                raise ValueError('%s exists: pass --replace with a new version' % args.out)
            if read_json(args.out).get('version') == args.version:
                raise ValueError('%s already has version %s: a changed rule set needs a new version'
                                 % (args.out, args.version))
        rules = build(read_json(args.rulings), read_json(args.topics), args.version)
    except ValueError as e:
        raise SystemExit(str(e))
    text = json.dumps(rules, indent=1, ensure_ascii=False)
    if args.replace:
        export_pages.write_atomic(args.out, [text])
    else:
        try:
            write_new(args.out, text)
        except FileExistsError:
            raise SystemExit('%s exists: pass --replace with a new version' % args.out)
    print_counts(rules)


def cmd_check(args):
    if bool(args.rulings) != bool(args.topics):
        raise SystemExit('give both --rulings and --topics, or neither')
    try:
        rules = load(args.rules)
        if args.rulings and not same_rule_set(
                build(read_json(args.rulings), read_json(args.topics), rules['version']), rules):
            raise ValueError('%s is not what the rulings and the topics build' % args.rules)
    except ValueError as e:
        raise SystemExit(str(e))
    print_counts(rules)


def cmd_render(args):
    try:
        rules = load(args.rules)
        names = read_json(args.names) if args.names else None
        if names is not None and not all(isinstance(v, str) for v in names.values()):
            raise ValueError('the names file maps a topic id to a line of text')
    except ValueError as e:
        raise SystemExit(str(e))
    print(render(rules, names))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    bu = sub.add_parser('build', help='build the rule set from the rulings')
    bu.add_argument('--rulings', required=True, help='JSON: per topic the ruled rows, and date_rulings')
    bu.add_argument('--topics', required=True, help='JSON: the topics, their roles and where each ruled row goes')
    bu.add_argument('--version', required=True, help='version of the rule set to write')
    bu.add_argument('--out', required=True, help='JSON output path (outside any git work tree)')
    bu.add_argument('--replace', action='store_true', help='replace an existing rule set of another version')
    bu.set_defaults(func=cmd_build)
    ch = sub.add_parser('check', help='validate a rule set')
    ch.add_argument('--rules', required=True, help='the rule set to check')
    ch.add_argument('--rulings', help='with --topics: also fail unless the rule set is what they build')
    ch.add_argument('--topics')
    ch.set_defaults(func=cmd_check)
    re_ = sub.add_parser('render', help='print the rule set for a judge')
    re_.add_argument('--rules', required=True)
    re_.add_argument('--names', help='JSON: {topic id: how its person is written}')
    re_.set_defaults(func=cmd_render)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
