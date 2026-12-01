#!/usr/bin/env python3
"""What has to be read again after a new export of the pages.

Standard library only; no files, no text kept: page ids and span ids.

Judging (entry starts, topic labels) is done once per page and kept. After pages are added, edited or re-dated,
pages_to_read() names the pages whose earlier judgment no longer stands, runs() cuts them into stretches of
pages that follow each other, and carried_spans() names the entry spans whose labels can be kept.

Command lines (print numbers only; outputs must be outside any git work tree). The orders are page-order.jsonl
files (entries.py export-order), the pages pages.jsonl files, of the old and the new export:

  changes.py to-read --old-order O --new-order O --old-pages P --new-pages P --out <data dir>/read.json
      {"ids": the pages to read again, in the new order, "new", "changed", "after", "gone"}; the ids file is
      what batches.py page-items --ids --runs reads.
  changes.py carry --old-order O --new-order O --old-pages P --new-pages P --old-spans S --new-spans S
          --old-labels <final.json> --rules <topic-rules.json> --out <data dir>/carried.json
      {"rules_version", "read": segment ids}: the segments of the spans carried_spans() keeps whose every
      segment the old labels list as read, under the rule set's version (else nothing is carried). It is what
      batches.py span-items --skip and labels.py merge --carried read.
"""
import argparse
import sys

import entries
import export_pages
import rules as rules_mod


def _check_order(order, what):
    if isinstance(order, (str, bytes)):
        raise ValueError('%s: a list of page ids is needed, not one text' % what)
    order = list(order)
    if not all(isinstance(p, str) and p for p in order):
        raise ValueError('%s: a page id must be text' % what)
    if len(set(order)) != len(order):
        raise ValueError('%s: a page appears twice' % what)
    return order


def _check_text(order, text, what):
    for p in order:
        if p not in text:
            raise ValueError('%s: an ordered page has no text' % what)
        if not isinstance(text[p], str):
            raise ValueError('%s: the text of a page is not text' % what)


def pages_to_read(old_order, new_order, old_text, new_text):
    """Pages of the new export to read again, each list in the new order:
      new      pages the old export does not hold
      changed  pages whose text differs
      after    other pages whose page before is new, is changed, or is another page than it was (where an entry
               starts at the top of a page depends on the page before it)
      gone     pages only the old export holds (in the old order)
      read     new, changed and after together, each page once.
    The orders are lists of page ids; the texts map every ordered page id to its text."""
    old_order, new_order = _check_order(old_order, 'old order'), _check_order(new_order, 'new order')
    _check_text(old_order, old_text, 'old export')
    _check_text(new_order, new_text, 'new export')
    before_old = {p: (old_order[i - 1] if i else None) for i, p in enumerate(old_order)}
    new, changed, after = [], [], []
    touched = set()
    for p in new_order:
        if p not in before_old:
            new.append(p)
            touched.add(p)
        elif old_text[p] != new_text[p]:
            changed.append(p)
            touched.add(p)
    for i, p in enumerate(new_order):
        if p in touched:
            continue
        before = new_order[i - 1] if i else None
        if before != before_old[p] or before in touched:
            after.append(p)
    held = set(new_order)
    read = set(new) | set(changed) | set(after)
    return {'new': new, 'changed': changed, 'after': after, 'gone': [p for p in old_order if p not in held],
            'read': [p for p in new_order if p in read]}


def runs(pages, order):
    """The pages as stretches that follow each other in `order`, in that order."""
    order = _check_order(order, 'order')
    pages = _check_order(pages, 'pages')
    pos = {p: i for i, p in enumerate(order)}
    unknown = [p for p in pages if p not in pos]
    if unknown:
        raise ValueError('%d pages are not in the order' % len(unknown))
    out = []
    for p in sorted(pages, key=pos.get):
        if out and pos[out[-1][-1]] + 1 == pos[p]:
            out[-1].append(p)
        else:
            out.append([p])
    return out


def _line(x):
    return isinstance(x, int) and not isinstance(x, bool)


def _by_id(spans, what):
    out = {}
    for s in spans:
        parts = s.get('parts') if isinstance(s, dict) else None
        if (not isinstance(s, dict) or not isinstance(s.get('id'), str) or not isinstance(s.get('kind'), str)
                or not isinstance(parts, list) or not parts):
            raise ValueError('%s: a span needs an id, a kind and at least one part' % what)
        for p in parts:
            if (not isinstance(p, dict) or not isinstance(p.get('page'), str) or not _line(p.get('from'))
                    or not _line(p.get('to')) or not 1 <= p['from'] <= p['to']):
                raise ValueError('%s: span %s: a part needs a page and lines from..to, whole numbers from 1'
                                 % (what, s['id']))
        if s['id'] in out:
            raise ValueError('%s: the span %s appears twice' % (what, s['id']))
        out[s['id']] = s
    return out


def carried_spans(old_spans, new_spans, read):
    """Ids of the new spans whose earlier labels still stand, in the order of `new_spans`: the old spans hold a
    span with the same id, kind and parts, and none of its pages is in `read`. Spans are those of entries.py
    spans: {'id', 'kind', 'parts': [{'page', 'from', 'to'}]}."""
    old = _by_id(old_spans, 'old spans')
    new_spans = list(new_spans)
    _by_id(new_spans, 'new spans')
    read = set(read)

    def shape(s):
        return s['kind'], [(p['page'], p['from'], p['to']) for p in s['parts']]
    return [s['id'] for s in new_spans
            if s['id'] in old and shape(old[s['id']]) == shape(s) and not any(p['page'] in read for p in s['parts'])]


# ---------- commands ----------
def _exports(args):
    import batches                       # imported here: the pure functions above need no files
    old_order, new_order = (batches.load_order_ids(x)[0] for x in (args.old_order, args.new_order))
    old_text, new_text = (batches.load_texts(x)[0] for x in (args.old_pages, args.new_pages))
    return pages_to_read(old_order, new_order, old_text, new_text)


def _inputs(args):
    return [args.old_order, args.new_order, args.old_pages, args.new_pages] + [
        getattr(args, k, None) for k in ('old_spans', 'new_spans', 'old_labels', 'rules')]


def _counts(got):
    return 'new %d, changed %d, after %d, gone %d, read %d' % tuple(
        len(got[k]) for k in ('new', 'changed', 'after', 'gone', 'read'))


def cmd_to_read(args):
    import batches
    export_pages.refuse_unsafe_outputs([args.out])
    entries.refuse_output_is_input(args.out, _inputs(args))
    try:
        got = _exports(args)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    batches.write_json(args.out, {'ids': got['read'], 'new': got['new'], 'changed': got['changed'],
                                  'after': got['after'], 'gone': got['gone']})
    print(_counts(got))


def cmd_carry(args):
    import batches
    export_pages.refuse_unsafe_outputs([args.out])
    entries.refuse_output_is_input(args.out, _inputs(args))
    try:
        got = _exports(args)
        old_spans, new_spans = (batches.read_spans(x) for x in (args.old_spans, args.new_spans))
        old = rules_mod.read_json(args.old_labels)
        version = rules_mod.load(args.rules)['version']
        if old.get('rules_version') != version:
            raise ValueError('the old labels were made under another rule version: nothing can be carried')
        if not isinstance(old.get('read'), list):
            raise ValueError('the old labels list the segments read under "read"')
        have = set(old['read'])
        by_id = {s['id']: s for s in new_spans}
        ids = [i for i in carried_spans(old_spans, new_spans, got['read'])
               if all('%s|%s' % (i, p['page']) in have for p in by_id[i]['parts'])]
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    segs = ['%s|%s' % (i, p['page']) for i in ids for p in by_id[i]['parts']]
    batches.write_json(args.out, {'rules_version': version, 'read': segs})
    total = sum(len(s['parts']) for s in new_spans)
    print('pages: %s' % _counts(got))
    print('spans %d, carried %d, to read %d' % (len(new_spans), len(ids), len(new_spans) - len(ids)))
    print('segments %d, carried %d, to read %d' % (total, len(segs), total - len(segs)))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    for name, func, help_text in (('to-read', cmd_to_read, 'the pages to read again after a new export'),
                                  ('carry', cmd_carry, 'the segments whose labels still stand')):
        sp = sub.add_parser(name, help=help_text)
        for opt in ('--old-order', '--new-order', '--old-pages', '--new-pages'):
            sp.add_argument(opt, required=True)
        if name == 'carry':
            for opt in ('--old-spans', '--new-spans', '--old-labels', '--rules'):
                sp.add_argument(opt, required=True)
        sp.add_argument('--out', required=True)
        sp.set_defaults(func=func)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
