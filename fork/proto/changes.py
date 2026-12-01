#!/usr/bin/env python3
"""What has to be read again after a new export of the pages.

Standard library only; no files, no text kept: page ids and span ids.

Judging (entry starts, topic labels) is done once per page and kept. After pages are added, edited or re-dated,
pages_to_read() names the pages whose earlier judgment no longer stands, runs() cuts them into stretches of
pages that follow each other, and carried_spans() names the entry spans whose labels can be kept.
"""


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
