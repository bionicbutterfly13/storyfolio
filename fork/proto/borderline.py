#!/usr/bin/env python3
"""Types of borderline case for one topic, which readers sort disputed items into.

Standard library only. When two readers disagree on a topic, a further pass (batches.py, format choice with
--with-types) asks a reader to sort each disputed item into one of the fixed answers of the pass or a type of borderline case. The reader adds a type when the first item of a new kind comes up; the types
become the rows to rule on.

A types file is {"types": {letter: description}}, letters a, b, c, ... in the order the types were added. A
description is general and neutral, so it can be shown and reported: lower-case letters, spaces and , ; ( ) / ' -
only, 15 to 160 characters, and no word of a name in the names file (how the people of the topics are written:
{"<key>": ["<written form>", ...]}; a word of the keys or forms with two letters or more, unless --allow lists it).

  borderline.py add --types <data dir>/types.json --names <data dir>/names.json [--allow w,w] [--max-types 12] "..."
      Add a type; prints the letter it got. Refuses a description that breaks the rules above, a type that
      exists, or a full list.
  borderline.py list --types <data dir>/types.json
      Print the types (their descriptions are neutral by the rules above).
"""
import argparse
import json
import os
import re
import sys

import export_pages
import rules as rules_mod

LETTERS = 'abcdefghijklmnopqrstuvwxyz'
MAX_TYPES = 12
DESCRIPTION = re.compile(r"[a-z ,;()/'-]{15,160}")
WORD = re.compile(r'[a-z]+')


def name_words(names, allow=()):
    """The words of the names file ({key: [written form, ...]}) a description may not hold."""
    words = set()
    for key, forms in names.items():
        for text in [key] + list(forms):
            words |= {w for w in WORD.findall(str(text).lower()) if len(w) >= 2}
    return words - set(allow)


def add(types, description, blocked, max_types=MAX_TYPES):
    """(types with the new one, its letter). Raises ValueError without repeating the description."""
    text = ' '.join(description.split())
    if not DESCRIPTION.fullmatch(text):
        raise ValueError("use only lower-case letters, spaces and , ; ( ) / ' -, 15 to 160 characters")
    if set(WORD.findall(text)) & set(blocked):
        raise ValueError('a description may not hold a name: write "the person" or the role instead')
    if text in types.values():
        raise ValueError('that type exists as %s' % next(k for k, v in types.items() if v == text))
    if len(types) >= min(max_types, len(LETTERS)):
        raise ValueError('the list is full: use the closest type or the fixed answer for rare cases')
    letter = LETTERS[len(types)]
    if letter in types:
        raise ValueError('the types file is not in the order it was made: letter %s is taken' % letter)
    return dict(types, **{letter: text}), letter


def load_types(path):
    if not os.path.exists(path):
        return {}
    doc = rules_mod.read_json(path)
    types = doc.get('types')
    if not isinstance(types, dict) or not all(len(k) == 1 and k in LETTERS and isinstance(v, str)
                                              for k, v in types.items()):
        raise ValueError('a types file holds {"types": {letter: description}}')
    return types


def cmd_add(args):
    import batches                      # the one output guard; imported here as batches reads types files
    batches.guard_outputs([args.types], [args.names])
    try:
        types = load_types(args.types)
        blocked = name_words(rules_mod.read_json(args.names), [w for w in (args.allow or '').split(',') if w])
        types, letter = add(types, args.description, blocked, args.max_types)
    except ValueError as e:
        raise SystemExit('NOT ADDED: %s' % e)
    export_pages.write_atomic(args.types, [json.dumps({'types': types})])
    print('added type %s; types %d' % (letter, len(types)))


def cmd_list(args):
    try:
        types = load_types(args.types)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    for k in sorted(types):
        print('  %s  %s' % (k, types[k]))
    print('types %d' % len(types))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    ad = sub.add_parser('add', help='add a type of borderline case')
    ad.add_argument('--types', required=True)
    ad.add_argument('--names', required=True, help='JSON: {key: [written form, ...]} of the people of the topics')
    ad.add_argument('--allow', help='words of the names file a description may hold, comma-separated')
    ad.add_argument('--max-types', type=int, default=MAX_TYPES)
    ad.add_argument('description')
    ad.set_defaults(func=cmd_add)
    li = sub.add_parser('list', help='print the types')
    li.add_argument('--types', required=True)
    li.set_defaults(func=cmd_list)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
