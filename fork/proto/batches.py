#!/usr/bin/env python3
"""Judging in batches: items to judge, cut into parts and batches, shown to a reader, answered and stored.

Standard library only. Page text is private: every command prints numbers only, except `view`, which prints the
text of one part on the terminal for the reader who answers it (never copy it anywhere). Outputs must be outside
any git work tree, and an output may not be one of the inputs.

An item is one thing a reader answers: a page, the lines of a page inside an entry span, a page for one question.
An items file is {"items": [item, ...], "headings": {group: text}}, an item being
  {"id", "page", "from", "to", "group", "answer", "note", "class"}
id      what the answer is stored under (a page id, "<span id>|<page id>", "<question id>|<page id>")
page    the page whose text is shown; from, to: only those lines of it (inclusive, from 1)
group   items that belong together (a run of pages, an entry, a question); they stand next to each other, and
        the heading of a group is printed above it. Default: the item is its own group.
answer  false for an item shown only as context (it gets no number); every group holds an item to answer
note    a short line printed with the item; class: a code that `tally` counts by

A pass is one reader's read of the items: a folder holding batches.json (from `build`) and answers/ (from `put`).
Several independent readers each get their own pass of the same items; a pass whose first batch has fewer parts
(--first-batch-parts) puts its batch edges elsewhere.

  page-items   items for pages: all of them, or those listed in ids files, plus a sample drawn with a seed
  span-items   items for the segments of entry spans (entries.py spans), skipping spans already read
  topic-items  the segments of entries that carry a topic label, with the rest of the entry as context
  build        cut the items of a pass into parts and batches, with the answer format and what view shows
  view         print one part for its reader, or how many parts and items a batch has (--info)
  put          check a reader's answers to one part (standard input) and store them
  status       which parts of a pass are answered
  compare      two passes of choice answers: how often they agree, and what both answered alike
  tally        how many items got each choice answer, by item class
"""
import argparse
import hashlib
import json
import os
import random
import re
import sys

import answers
import borderline
import changes
import entries
import export_pages
import mentions
import pages as pages_mod
import rules as rules_mod

ITEM_KEYS = ('id', 'page', 'from', 'to', 'group', 'answer', 'note', 'class')
KIND_TEXT = {'d': 'opens with a written date', 'n': 'opens without a written date',
             'open': 'opens the page order; its real start may lie before it',
             'orphan': 'its real start is not on these pages'}
MAX_CHARS, BATCH_PARTS = 14500, 10
NAME = re.compile(r'[A-Za-z][A-Za-z0-9_-]*')     # a batch prefix, a batch name, an item class


# ---------- items ----------
def page_items(ids, order=None, dates=None, sort='order', runs=False):
    """Items for pages: in stored order (`order`, a list of page ids) or by (date, id) (`dates`: page id ->
    date). With runs, pages that follow each other in the order form one group (changes.runs)."""
    ids = list(dict.fromkeys(ids))
    if sort == 'order':
        if order is None:
            raise ValueError('stored order needs the page order')
        pos = {p: i for i, p in enumerate(order)}
        unknown = [p for p in ids if p not in pos]
        if unknown:
            raise ValueError('%d pages are not in the page order' % len(unknown))
        ids.sort(key=pos.get)
    elif sort == 'date':
        if runs:
            raise ValueError('runs follow the stored order, not the dates')
        unknown = [p for p in ids if p not in dates]
        if unknown:
            raise ValueError('%d pages have no date' % len(unknown))
        ids.sort(key=lambda p: (dates[p] or '', p))
    else:
        raise ValueError('sort is order or date')
    if not runs:
        return [{'id': p, 'page': p} for p in ids]
    return [{'id': p, 'page': p, 'group': run[0]} for run in changes.runs(ids, order) for p in run]


def draw(ids, n, seed, exclude=()):
    """n ids drawn with a fixed seed from `ids` less `exclude`."""
    pool = sorted(set(ids) - set(exclude))
    if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= len(pool):
        raise ValueError('cannot draw %r of %d ids' % (n, len(pool)))
    return random.Random(seed).sample(pool, n)


def _spans(spans):
    changes.carried_spans([], spans, ())          # checks the shape of every span, ids unique
    return spans


def seg_id(span, part):
    return '%s|%s' % (span['id'], part['page'])


def span_items(spans, skip=(), only=None):
    """Items for the segments (the lines of one page inside one span) of the spans, grouped by span. A span all
    of whose segments are in `skip` is left out; with `only` (span ids), only those spans."""
    spans = _spans(spans)
    if only is not None:
        unknown = set(only) - {s['id'] for s in spans}
        if unknown:
            raise ValueError('%d spans to read are not in the spans file' % len(unknown))
    skip = set(skip)
    out = []
    for s in spans:
        if only is not None and s['id'] not in only:
            continue
        if all(seg_id(s, p) in skip for p in s['parts']):
            continue
        n = len(s['parts'])
        out += [{'id': seg_id(s, p), 'page': p['page'], 'from': p['from'], 'to': p['to'], 'group': s['id'],
                 'note': 'segment %d of %d' % (i, n)} for i, p in enumerate(s['parts'], 1)]
    return out


def span_headings(spans):
    return {s['id']: 'entry of %d segment%s, %s' % (len(s['parts']), '' if len(s['parts']) == 1 else 's',
                                                  KIND_TEXT.get(s['kind'], s['kind'])) for s in spans}


def topic_items(spans, labels, topic, sizes, whole_chars, answered=()):
    """Items for the segments that carry a `topic` label in `labels` ({segment id: {topic: merged label}}) and are
    not in `answered`, with the rest of their entry as context: a whole entry when it has at most `whole_chars`
    characters (`sizes`: segment id -> characters), else its first segment and the neighbours of each labelled
    segment."""
    spans = _spans(spans)
    known = {seg_id(s, p) for s in spans for p in s['parts']}
    if set(labels) - known:
        raise ValueError('%d labelled segments are not in the spans file' % len(set(labels) - known))
    answered = set(answered)
    out = []
    for s in spans:
        ids = [seg_id(s, p) for p in s['parts']]
        marked = [i for i, x in enumerate(ids) if topic in labels.get(x, {}) and x not in answered]
        if not marked:
            continue
        if sum(sizes[x] for x in ids) <= whole_chars:
            shown = list(range(len(ids)))
        else:
            shown = sorted({0} | {j for i in marked for j in (i - 1, i, i + 1) if 0 <= j < len(ids)})
        for i in shown:
            p = s['parts'][i]
            item = {'id': ids[i], 'page': p['page'], 'from': p['from'], 'to': p['to'], 'group': s['id'],
                    'note': 'segment %d of %d' % (i + 1, len(ids))}
            if i in marked:
                e = labels[ids[i]][topic]
                role = e.get('role') or '/'.join(e.get('roles') or []) or '-'
                item['note'] += '; earlier readers: %s%s' % (role, ', unsure' if e.get('unsure') else '')
            else:
                item['answer'] = False
            out.append(item)
    return out


def item_text(item, texts):
    lines = entries.page_lines(texts[item['page']])
    if 'from' in item:
        lines = lines[item['from'] - 1:item['to']]
    return '\n'.join(lines)


def check_items(doc, texts):
    """(items, headings) of an items file, defaults filled; raises ValueError listing every problem."""
    if not isinstance(doc, dict) or not isinstance(doc.get('items'), list) or not doc['items']:
        raise ValueError('an items file holds a non-empty list under "items"')
    headings = doc.get('headings', {})
    if not isinstance(headings, dict) or not all(isinstance(v, str) for v in headings.values()):
        raise ValueError('headings map a group to a text')
    errors, out, seen = [], [], set()
    for n, item in enumerate(doc['items'], 1):
        where = 'item %d' % n
        if not isinstance(item, dict) or set(item) - set(ITEM_KEYS):
            errors.append('%s: an item is an object with the keys %s' % (where, ', '.join(ITEM_KEYS)))
            continue
        if not isinstance(item.get('id'), str) or not item['id'] or item['id'] in seen:
            errors.append('%s: needs an id of its own' % where)
            continue
        seen.add(item['id'])
        if item.get('page') not in texts:
            errors.append('%s: its page is not in the pages file' % where)
            continue
        if ('from' in item) != ('to' in item):
            errors.append('%s: give from and to together' % where)
        elif 'from' in item:
            count = len(entries.page_lines(texts[item['page']]))
            if not all(isinstance(item[k], int) and not isinstance(item[k], bool) for k in ('from', 'to')) \
                    or not 1 <= item['from'] <= item['to'] <= count:
                errors.append('%s: its lines are not inside its page' % where)
        for key in ('group', 'note'):
            if key in item and not isinstance(item[key], str):
                errors.append('%s: %s must be text' % (where, key))
        if 'class' in item and not (isinstance(item['class'], str) and NAME.fullmatch(item['class'])):
            errors.append('%s: a class is a code (a letter, then letters, digits, _ or -)' % where)
        if not isinstance(item.get('answer', True), bool):
            errors.append('%s: answer must be true or false' % where)
        out.append(dict(item, group=item.get('group', item['id']), answer=item.get('answer', True)))
    if not errors:
        order = [i['group'] for i in out]
        runs = [g for k, g in enumerate(order) if not k or order[k - 1] != g]
        if len(runs) != len(set(runs)):
            errors.append('the items of a group must stand next to each other')
        lacking = {i['group'] for i in out} - {i['group'] for i in out if i['answer']}
        if lacking:
            errors.append('%d groups hold no item to answer' % len(lacking))
    if errors:
        raise ValueError('\n'.join(errors))
    return out, headings


# ---------- cutting ----------
def cut(groups, max_chars, first_part_chars=None, starts_part=False, measure=None):
    """Parts [[item id, ...], ...] from groups [[(item id, characters, to answer), ...], ...] in order.

    The cut is greedy and never looks ahead. `measure` gives the size of a list of item ids as one part (default:
    the sum of their characters); the cap is max_chars (the first part: first_part_chars).
      1. A group goes whole into the current part when the part with it fits; else, it starts a new part (always,
         with starts_part), and goes into it whole when it fits there.
      2. A group that does not fit a part is cut into units: an item to answer with the context items after it
         (context items before the first item to answer join the first unit). A unit goes into the current part
         when the part with it fits, else it starts a new part.
    So every part holds an item to answer, and a part is over the cap only when one unit alone is."""
    chars = {item: c for group in groups for item, c, _ in group}
    measure = measure or (lambda ids: sum(chars[i] for i in ids))
    parts, cur, cap = [], [], first_part_chars or max_chars

    def close():
        nonlocal cur, cap
        parts.append(cur)
        cur, cap = [], max_chars
    for group in groups:
        ids = [i for i, _, _ in group]
        if cur and (starts_part or measure(cur + ids) > cap):
            close()
        if measure(cur + ids) <= cap:
            cur += ids
            continue
        units = []
        for item, _, to_answer in group:
            if not units or to_answer and any(a for _, a in units[-1]):
                units.append([])
            units[-1].append((item, to_answer))
        for unit in units:
            uids = [i for i, _ in unit]
            if cur and measure(cur + uids) > cap:
                close()
            cur += uids
    if cur:
        parts.append(cur)
    return parts


def pack(parts, group_of, batch_parts, first_batch_parts=None, one_batch=False):
    """Batches [[part, ...], ...] of at most batch_parts parts (the first: first_batch_parts). With one_batch, the
    parts of a group that was cut over several parts go into one batch (a batch is closed early for them)."""
    chains = []
    for part in parts:
        g = group_of.get(part[0])
        if one_batch and chains and g is not None and group_of.get(chains[-1][-1][-1]) == g:
            chains[-1].append(part)
        else:
            chains.append([part])
    out, cur, limit = [], [], first_batch_parts or batch_parts
    for chain in chains:
        if cur and len(cur) + len(chain) > limit:
            out.append(cur)
            cur, limit = [], batch_parts
        cur.extend(chain)
    if cur:
        out.append(cur)
    return out


def part_context(part, texts, order, show):
    """[(before, after), ...]: the context view prints around each item of a part (a list of items). before is
    None (nothing), '' (the item's page is the first of the order) or the text shown of the page before; after is
    None or the text shown of the page after. The page before is shown unless the item before it in the part is
    that page (or the same page); the page after unless the next item in the part is that page."""
    pos = {p: i for i, p in enumerate(order or [])}
    out, prev = [], None
    for idx, item in enumerate(part):
        page, before, after = item['page'], None, None
        i = pos.get(page)
        if order and (show['before_chars'] or show['before_page']) and page != prev:
            if i == 0:
                before = ''
            elif order[i - 1] != prev:
                text = texts[order[i - 1]]
                before = text if show['before_page'] else '...' + text[-show['before_chars']:]
        nxt = part[idx + 1]['page'] if idx + 1 < len(part) else None
        if order and show['after_chars'] and i + 1 < len(order) and order[i + 1] not in (nxt, page):
            after = texts[order[i + 1]][:show['after_chars']] + '...'
        out.append((before, after))
        prev = page
    return out


def part_chars(part, texts, order, show, dates=None, headings=None):
    """What --max-chars counts: the characters view prints for the items of a part (render_items, line breaks
    included), not the reader's instructions nor the lines that open and close the part."""
    return len('\n'.join(render_items(part, texts, dates or {}, order, show, headings or {})))


def over_limit(made, items, texts, order, show, max_chars, dates=None, headings=None, first_part_chars=None):
    """(parts over their cap, characters of the largest part, first part over first_part_chars) of built
    batches: the cap is max_chars, and for the first part first_part_chars when given, as cut uses them. The
    third value is None without first_part_chars."""
    sizes = [part_chars([items[i] for i in p], texts, order, show, dates, headings) for b in made.values() for p in b]
    caps = [first_part_chars or max_chars] + [max_chars] * (len(sizes) - 1)
    first = None if first_part_chars is None else sizes[0] > first_part_chars
    return sum(1 for n, cap in zip(sizes, caps) if n > cap), max(sizes), first


def make_batches(items, texts, order, show, prefix, max_chars=MAX_CHARS, batch_parts=BATCH_PARTS,
                 first_batch_parts=None, first_part_chars=None, starts_part=False, one_batch=False, seed=None,
                 shuffle_groups=False, dates=None, headings=None):
    """{batch name: [[item id, ...], ...]} for checked items; names are <prefix>01, <prefix>02, ... A part is
    measured with part_chars (dates and headings as view prints them)."""
    if not isinstance(prefix, str) or not NAME.fullmatch(prefix):
        raise ValueError('a prefix is a name: a letter, then letters, digits, _ or -')
    for name, v in (('max_chars', max_chars), ('batch_parts', batch_parts), ('first_batch_parts', first_batch_parts),
                    ('first_part_chars', first_part_chars)):
        if v is not None and (isinstance(v, bool) or not isinstance(v, int) or v < 1):
            raise ValueError('%s must be a whole number from 1' % name)
    for name in ('before_chars', 'after_chars'):
        if isinstance(show[name], bool) or not isinstance(show[name], int) or show[name] < 0:
            raise ValueError('%s must be a whole number, zero or more' % name)
    if (show['before_chars'] or show['before_page'] or show['after_chars']) and not order:
        raise ValueError('context from the pages before and after needs the page order')
    pos = {p: i for i, p in enumerate(order or [])}
    if order and any(i['page'] not in pos for i in items):
        raise ValueError('a page of the items is not in the page order')
    groups = []
    for item in items:
        if not groups or groups[-1][0] != item['group']:
            groups.append((item['group'], []))
        groups[-1][1].append(item)
    if seed is not None:
        rng = random.Random(seed)
        if shuffle_groups:
            rng.shuffle(groups)
        for _, members in groups:
            rng.shuffle(members)
    elif shuffle_groups:
        raise ValueError('shuffling the groups needs a seed')
    by_id = {i['id']: i for i in items}
    sized = [[(i['id'], len(item_text(i, texts)), i['answer']) for i in members] for _, members in groups]
    parts = cut(sized, max_chars, first_part_chars, starts_part,
                lambda ids: part_chars([by_id[i] for i in ids], texts, order, show, dates, headings))
    group_of = {i['id']: i['group'] for i in items}
    packed = pack(parts, group_of, batch_parts, first_batch_parts, one_batch)
    return {'%s%02d' % (prefix, n): b for n, b in enumerate(packed, 1)}


# ---------- files ----------
def sha256_file(path):
    with open(path, 'rb') as f:
        return hashlib.sha256(f.read()).hexdigest()


def load_texts(path):
    """({page id: text}, {page id: date}, sha256) of a pages.jsonl, from one read of the file, so the hash is the
    hash of the text returned."""
    with open(path, 'rb') as f:
        data = f.read()
    got = pages_mod.parse_pages(data)
    return {p.id: p.text for p in got}, {p.id: p.date for p in got}, hashlib.sha256(data).hexdigest()


def load_order_ids(path):
    rows, sha = entries.load_order(path)
    return [i for i, _ in entries.sort_order(rows)], sha


def load_ids(path):
    doc = rules_mod.read_json(path)
    ids = doc.get('ids')
    if not isinstance(ids, list) or not all(isinstance(x, str) and x for x in ids):
        raise ValueError('%s: needs a list of ids under "ids"' % os.path.basename(path))
    return ids


def write_json(out, obj, inputs=()):
    export_pages.refuse_unsafe_outputs([out])
    entries.refuse_output_is_input(out, list(inputs))
    export_pages.write_atomic(out, [json.dumps(obj, ensure_ascii=False)])


def pass_files(pass_dir):
    """The files of a pass that a command reading it reads: batches.json and every file of answers/, whatever its
    name or case (listed, not globbed, so a folder name is never read as a pattern)."""
    folder = os.path.join(pass_dir, 'answers')
    stored = sorted(os.listdir(folder)) if os.path.isdir(folder) else []
    return [batches_path(pass_dir)] + [os.path.join(folder, n) for n in stored]


def _same_file(a, b):
    """True when two paths are, or may be, one file: the same resolved path, the same existing file, or names in
    one folder that differ only in case (one file on a case-insensitive volume)."""
    ra, rb = os.path.realpath(a), os.path.realpath(b)
    if ra == rb or os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b):
        return True
    pa, pb = os.path.dirname(ra), os.path.dirname(rb)
    return (os.path.basename(ra).casefold() == os.path.basename(rb).casefold()
            and (pa == pb or os.path.isdir(pa) and os.path.isdir(pb) and os.path.samefile(pa, pb)))


def guard_outputs(outs, inputs=(), passes=(), own_pass=None):
    """The one guard of every command that writes files: each output must be safe to write (not a link, not in a
    git work tree), may not be an input or a file of a pass it reads, may not lie inside any pass folder (but
    `own_pass`, where put stores its answers), and two outputs may not be one file under two spellings."""
    outs = [o for o in outs if o]
    export_pages.refuse_unsafe_outputs(outs, own_pass)        # links, git work trees and every pass folder
    files = [x for x in inputs if x] + [f for p in passes for f in pass_files(p)]
    for n, out in enumerate(outs):
        for f in files:
            if _same_file(out, f):
                raise SystemExit('refusing to write %s: it is also an input' % out)
        if any(os.path.realpath(out).startswith(os.path.realpath(p) + os.sep) for p in passes):
            raise SystemExit('refusing to write %s: it lies inside a pass folder' % out)
        for other in outs[:n]:
            if _same_file(out, other):
                raise SystemExit('refusing to write %s: two outputs are the same file' % out)


def distinct_passes(paths):
    """Refuse one pass given twice: its reader would count as two independent readers."""
    paths = [p for p in paths if p]
    for n, p in enumerate(paths):
        if any(_same_file(p, q) for q in paths[:n]):
            raise SystemExit('the same pass is given twice: %s' % p)


def same_source(docs, key='pages_sha256', what='pages file', needed=True):
    """The sha256 under `key` that all these passes were built from (pages_sha256: the pages file; order_sha256:
    the page order). Raises ValueError when they differ, or, if needed, when one has none: their answers would be
    about other texts, or other neighbours."""
    shas = {d.get(key) for d in docs}
    if len(shas) != 1 or needed and None in shas:
        raise ValueError('the passes were not all built from one %s' % what)
    return shas.pop()


def shown(item):
    """What an item shows: (page, from, to); from and to are None for a whole page."""
    return item['page'], item.get('from'), item.get('to')


def same_lines(docs, want):
    """Refuse a pass whose item shows other text than `want` ({item id: shown(...)}): its answers would be about
    other text under the same id."""
    for doc in docs:
        if any(i in want and shown(item) != want[i] for i, item in doc['items'].items()):
            raise ValueError('a pass showed other lines under an item id than they stand for: build it again')


def whole_pages(doc, got):
    """Refuse a pass whose answered items are not whole pages named by their ids: starts and transitions are
    judgments about whole pages."""
    if any(shown(doc['items'][i]) != (i, None, None) for i in got):
        raise ValueError('every item of the pass must be a whole page, its id the page id')


def same_headings(docs, group_of):
    """Refuse passes that showed an item under another group than `group_of` ({item id: group}) or the same group
    under other headings: a heading is what the reader was asked (a query's wording), so their answers would be
    to other questions."""
    seen = {}
    for doc in docs:
        for i, item in doc['items'].items():
            if i not in group_of:
                continue
            if item['group'] != group_of[i]:
                raise ValueError('a pass showed an item under another question than it stands for')
            heading = doc.get('headings', {}).get(item['group'])
            if seen.setdefault(item['group'], heading) != heading:
                raise ValueError('the passes asked another question under the same id: build them from one items file')


def same_pages(docs):
    return same_source(docs)


def batches_path(pass_dir):
    return os.path.join(pass_dir, 'batches.json')


def answers_path(pass_dir, name, part):
    return os.path.join(pass_dir, 'answers', '%s-%02d.json' % (name, part))


def load_doc(pass_dir):
    doc = rules_mod.read_json(batches_path(pass_dir))
    if doc.get('version') != 1 or not isinstance(doc.get('batches'), dict) or not isinstance(doc.get('items'), dict):
        raise ValueError('%s is not a batches file of this tool' % batches_path(pass_dir))
    if not all(NAME.fullmatch(name) for name in doc['batches']):
        raise ValueError('%s: a batch name is not a name (it could lead outside the pass)' % batches_path(pass_dir))
    answers.check_spec(doc['format'])
    return doc


def to_answer(doc, part):
    return [i for i in part if doc['items'][i]['answer']]


def load_pass(pass_dir, partial=False):
    """(batches doc, {item id: answer}) of a pass. Every stored part must hold exactly the items of its part;
    unless partial, every part must be answered. Raises ValueError."""
    doc = load_doc(pass_dir)
    out, missing = {}, 0
    for name in sorted(doc['batches']):
        for k, part in enumerate(doc['batches'][name], 1):
            path = answers_path(pass_dir, name, k)
            if not os.path.exists(path):
                missing += 1
                continue
            saved = rules_mod.read_json(path)
            if saved.get('batch') != name or saved.get('part') != k or not isinstance(saved.get('answers'), dict) \
                    or sorted(saved['answers']) != sorted(to_answer(doc, part)):
                raise ValueError('%s part %d: the stored answers are not those of its items' % (name, k))
            for item, value in saved['answers'].items():
                if item in out:
                    raise ValueError('an item is answered twice in the pass')
                out[item] = value
    if missing and not partial:
        raise ValueError('%d parts of the pass are not answered' % missing)
    return doc, out


def _part(doc, name, part):
    if name not in doc['batches']:
        raise SystemExit('unknown batch %r' % name)
    parts = doc['batches'][name]
    try:
        k = int(part)
    except (TypeError, ValueError):
        raise SystemExit('the part is a number, 1..%d' % len(parts)) from None
    if not 1 <= k <= len(parts):
        raise SystemExit('part must be 1..%d' % len(parts))
    return k, parts[k - 1]


def _same(doc, key, sha, what):
    if doc.get(key) is not None and doc[key] != sha:
        raise SystemExit('the %s file changed since the batches were built: build them again' % what)


# ---------- view ----------
def render_part(doc, name, k, part, texts, dates, order, header=()):
    """The lines view prints for one part."""
    items, show = doc['items'], doc['show']
    count = len(to_answer(doc, part))
    out = list(header)
    out += ['', 'BATCH %s PART %d of %d: items to answer: %d, numbered 1..%d. Items marked context get no answer.'
            % (name, k, len(doc['batches'][name]), count, count)]
    out += render_items([items[i] for i in part], texts, dates, order, show, doc['headings'])
    out += ['', '===== END OF PART %d (%d items to answer). Answer all %d with put before viewing the next part. ====='
            % (k, count, count)]
    return out


def render_items(part, texts, dates, order, show, headings):
    """The lines view prints for the items of a part (a list of items): group headings, item headers, the text
    (with line numbers when shown) and the context around it. part_chars measures exactly these lines."""
    out, n, group = [], 0, None
    for item, (before, after) in zip(part, part_context(part, texts, order, show)):
        page = item['page']
        if item['group'] != group:
            group = item['group']
            if headings.get(group):
                out += ['', '##### %s #####' % headings[group]]
        if before == '':
            out += ['', '(the first page in the order: nothing comes before it)']
        elif before is not None:
            out += ['', '----- the page before, for context only (give no answer for it) -----', before]
        note = '  ' + item['note'] if item.get('note') else ''
        if item['answer']:
            n += 1
            out += ['', '===== [%d]  date=%s%s =====' % (n, dates.get(page), note)]
        else:
            out += ['', '----- context, give no answer for it  date=%s%s -----' % (dates.get(page), note)]
        first = item.get('from', 1)
        lines = item_text(item, texts).split('\n')
        out += ['%d| %s' % (first + j, line) for j, line in enumerate(lines)] if show['line_numbers'] else lines
        if after is not None:
            out += ['----- the start of the page after, for context only -----', after]
    return out


# ---------- commands ----------
def _fail(e):
    raise SystemExit('error: %s' % e)


def cmd_page_items(args):
    guard_outputs([args.out], [args.pages, args.order] + list(args.ids or []) + [x[0] for x in args.sample or []])
    try:
        texts, dates, _ = load_texts(args.pages)
        order = load_order_ids(args.order)[0] if args.order else None
        listed = [x for path in args.ids or [] for x in load_ids(path)]
        if not args.ids and not args.sample:
            listed = list(order) if args.sort == 'order' and order else sorted(texts)
        chosen, drawn = list(dict.fromkeys(listed)), 0
        if args.sample and args.seed is None:
            raise ValueError('a sample needs --seed')
        for k, (path, n) in enumerate(args.sample or []):
            got = draw(load_ids(path), int(n), '%s|%d' % (args.seed, k), exclude=chosen)
            chosen += got
            drawn += len(got)
        unknown = [p for p in chosen if p not in texts]
        if unknown:
            raise ValueError('%d listed pages are not in the pages file' % len(unknown))
        items = page_items(chosen, order, dates, args.sort, args.runs)
    except ValueError as e:
        _fail(e)
    write_json(args.out, {'items': items})
    print('items: %d (listed %d, drawn %d), groups: %d' % (len(items), len(items) - drawn, drawn,
                                                           len({i.get('group', i['id']) for i in items})))


def read_spans(path):
    doc = rules_mod.read_json(path)
    if not isinstance(doc.get('spans'), list):
        raise ValueError('a spans file holds a list under "spans"')
    return doc['spans']


def cmd_span_items(args):
    guard_outputs([args.out], [args.spans, args.skip, args.only, args.rules])
    try:
        spans = read_spans(args.spans)
        skip = set()
        if args.skip:
            if not args.rules:
                raise ValueError('--skip needs --rules: segments read under another rule version are read again')
            done = rules_mod.read_json(args.skip)
            if done.get('rules_version') != rules_mod.load(args.rules)['version']:
                raise ValueError('the segments in --skip were read under another rule version')
            if not isinstance(done.get('read'), list):
                raise ValueError('--skip needs the list of segments read under "read"')
            skip = set(done['read'])
        items = span_items(spans, skip, set(load_ids(args.only)) if args.only else None)
    except ValueError as e:
        _fail(e)
    if not items:
        raise SystemExit('no segments to read')
    write_json(args.out, {'items': items, 'headings': span_headings(spans)})
    print('items: %d, spans: %d, spans left out: %d' % (len(items), len({i['group'] for i in items}),
                                                       len(spans) - len({i['group'] for i in items})))


def cmd_topic_items(args):
    distinct_passes(args.answered or [])
    guard_outputs([args.out], [args.spans, args.pages, args.labels], passes=args.answered or [])
    try:
        spans = read_spans(args.spans)
        texts = load_texts(args.pages)[0]
        labels = rules_mod.read_json(args.labels).get('labels')
        if not isinstance(labels, dict):
            raise ValueError('the labels file holds the merged labels under "labels"')
        sizes = {seg_id(s, p): len(item_text(dict(p), texts)) for s in spans for p in s['parts']}
        answered = set()
        for path in args.answered or []:
            answered |= set(load_pass(path, partial=True)[1])
        items = topic_items(spans, labels, args.topic, sizes, args.whole_chars, answered)
    except (ValueError, KeyError) as e:
        _fail(e)
    if not items:
        raise SystemExit('no segments to read')
    write_json(args.out, {'items': items, 'headings': span_headings(spans)})
    print('items to answer: %d, context items: %d, entries: %d' % (
        sum(1 for i in items if i.get('answer', True)), sum(1 for i in items if not i.get('answer', True)),
        len({i['group'] for i in items})))


def _spec(args):
    if args.format == 'choice':
        if not args.choices:
            raise ValueError('a choice format needs --choices')
        spec = {'kind': 'choice', 'choices': args.choices.split(','),
                'flags': args.flags.split(',') if args.flags else [], 'unsure': args.unsure, 'types': args.with_types}
    elif args.format == 'labels':
        if bool(args.codes) == bool(args.rules):
            raise ValueError('a labels format needs --codes or --rules')
        if args.codes:
            c = rules_mod.read_json(args.codes)
            spec = {'kind': 'labels', 'codes': c.get('codes'), 'needs': c.get('needs', {})}
        else:
            spec = {'kind': 'labels', 'rules_version': rules_mod.load(args.rules)['version']}
    else:
        spec = {'kind': args.format}
    return answers.check_spec(spec)


def cmd_build(args):
    out = batches_path(args.pass_dir)
    if os.path.exists(out):
        raise SystemExit('%s exists: a pass is built once' % out)
    guard_outputs([out], [args.items, args.pages, args.order, args.codes, args.rules])
    show = {'before_chars': args.before_chars, 'before_page': args.before_page, 'after_chars': args.after_chars,
            'line_numbers': args.line_numbers}
    try:
        if args.before_chars and args.before_page:
            raise ValueError('give --before-chars or --before-page, not both')
        spec = _spec(args)
        texts, dates, pages_sha = load_texts(args.pages)
        order, order_sha = load_order_ids(args.order) if args.order else (None, None)
        items, headings = check_items(rules_mod.read_json(args.items), texts)
        if spec['kind'] == 'starts' and any('from' in i for i in items):
            raise ValueError('entry starts are marked on whole pages: the items may not name lines')
        made = make_batches(items, texts, order, show, args.prefix, args.max_chars, args.batch_parts,
                            args.first_batch_parts, args.first_part_chars, args.group_starts_part,
                            args.group_in_one_batch, args.shuffle_seed, args.shuffle_groups, dates, headings)
    except ValueError as e:
        _fail(e)
    doc = {'version': 1, 'prefix': args.prefix, 'format': spec, 'show': show, 'pages_sha256': pages_sha,
           'order_sha256': order_sha, 'items_sha256': sha256_file(args.items),
           'items': {i['id']: i for i in items}, 'headings': headings, 'batches': made}
    os.makedirs(args.pass_dir, mode=0o700, exist_ok=True)
    try:
        rules_mod.write_new(out, json.dumps(doc, ensure_ascii=False))
    except FileExistsError:
        raise SystemExit('%s exists: a pass is built once' % out)
    parts = [p for b in made.values() for p in b]
    over, largest, first_over = over_limit(made, doc['items'], texts, order, show, args.max_chars, dates, headings,
                                           args.first_part_chars)
    print('items: %d (to answer: %d), groups: %d' % (len(items), sum(i['answer'] for i in items),
                                                    len({i['group'] for i in items})))
    print('batches: %d, parts: %d, parts per batch: %s' % (len(made), len(parts),
                                                          ' '.join(str(len(b)) for b in made.values())))
    if first_over is None:
        print('largest part: %d characters shown, %d items; parts over --max-chars: %d' % (
            largest, max(len(p) for p in parts), over))
    else:
        print('largest part: %d characters shown, %d items; first part over --first-part-chars: %d, other parts over '
              '--max-chars: %d' % (largest, max(len(p) for p in parts), first_over, over - first_over))


def _check_inputs(doc, args, with_order=True):
    texts, dates, sha = load_texts(args.pages)
    _same(doc, 'pages_sha256', sha, 'pages')
    order = None
    if not with_order:
        return texts, dates, order
    if doc.get('order_sha256') is not None and any(doc['show'][k] for k in ('before_chars', 'before_page',
                                                                             'after_chars')):
        if not getattr(args, 'order', None):
            raise SystemExit('this pass shows context: give --order')
        order, sha = load_order_ids(args.order)
        _same(doc, 'order_sha256', sha, 'page order')
    return texts, dates, order


def cmd_view(args):
    try:
        doc = load_doc(args.pass_dir)
    except ValueError as e:
        _fail(e)
    if args.info:
        if args.batch not in doc['batches']:
            raise SystemExit('unknown batch %r' % args.batch)
        b = doc['batches'][args.batch]
        print('batch %s: parts %d, items to answer %d' % (args.batch, len(b), sum(len(to_answer(doc, p)) for p in b)))
        return
    k, part = _part(doc, args.batch, args.part)
    try:
        texts, dates, order = _check_inputs(doc, args)
        header = []
        if args.instructions:
            with open(args.instructions, encoding='utf-8') as f:
                header.append(f.read().rstrip('\n'))
        spec = doc['format']
        if spec['kind'] == 'labels' and 'rules_version' in spec:
            if not args.rules:
                raise ValueError('this pass is labelled by a rule set: give --rules')
            rule_set = rules_mod.load(args.rules)
            if rule_set['version'] != spec['rules_version']:
                raise ValueError('the rule set has another version than the pass')
            header += ['LABELS: <topic>.<role>, with ? after it when you cannot tell. Topics and their roles:',
                       rules_mod.summary(rule_set)]
        if spec['kind'] == 'choice' and spec.get('types'):
            types = borderline.load_types(args.types) if args.types else {}
            header.append('TYPES so far (%d):' % len(types))
            header += ['  %s  %s' % kv for kv in sorted(types.items())] or ['  (none yet)']
        if spec['kind'] == 'mentions' and args.format_help:
            header += [mentions.__doc__.strip(), 'Relations:']
            header += ['  %-10s %s' % kv for kv in mentions.RELATIONS.items()]
    except (OSError, ValueError) as e:
        _fail(e)
    print('\n'.join(render_part(doc, args.batch, k, part, texts, dates, order, header)))


def cmd_put(args):
    try:
        doc = load_doc(args.pass_dir)
    except ValueError as e:
        _fail(e)
    k, part = _part(doc, args.batch, args.part)
    path = answers_path(args.pass_dir, args.batch, k)
    guard_outputs([path], [args.pages, args.rules, args.types], own_pass=args.pass_dir)
    folder = os.path.join(args.pass_dir, 'answers')
    if os.path.exists(folder) and (os.path.islink(folder) or os.path.realpath(folder) !=
                                   os.path.join(os.path.realpath(args.pass_dir), 'answers')):
        raise SystemExit('refusing to write %s: the answers folder of the pass leads elsewhere' % path)
    texts = _check_inputs(doc, args, with_order=False)[0]
    ids = to_answer(doc, part)
    spec = doc['format']
    try:
        rule_set = rules_mod.load(args.rules) if args.rules else None
        more = list(borderline.load_types(args.types)) if args.types else []
        lines = [entries.page_lines(texts[doc['items'][i]['page']]) for i in ids]
        got = answers.parse(sys.stdin.read(), spec, len(ids), lines=lines, rule_set=rule_set, more=more)
    except ValueError as e:
        raise SystemExit('NOT SAVED:\n  ' + '\n  '.join(str(e).splitlines()))
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    text = json.dumps({'batch': args.batch, 'part': k, 'answers': {i: got[n] for n, i in enumerate(ids, 1)}},
                      ensure_ascii=False)
    if args.replace:
        export_pages.write_atomic(path, [text], own_pass=args.pass_dir)
    else:
        try:
            rules_mod.write_new(path, text, own_pass=args.pass_dir)       # never replaces a part stored meanwhile by another put
        except FileExistsError:
            raise SystemExit('NOT SAVED: part %d of %s is already answered (add --replace to overwrite it)'
                             % (k, args.batch))
    parts = doc['batches'][args.batch]
    done = sum(1 for j in range(1, len(parts) + 1) if os.path.exists(answers_path(args.pass_dir, args.batch, j)))
    print('saved %s part %d: items %d, with an answer %d, parts done %d/%d' % (
        args.batch, k, len(ids), sum(1 for v in got.values() if answers.filled(v)), done, len(parts)))


def cmd_status(args):
    try:
        doc = load_doc(args.pass_dir)
    except ValueError as e:
        _fail(e)
    total = done = 0
    for name in args.batch or sorted(doc['batches']):
        if name not in doc['batches']:
            raise SystemExit('unknown batch %r' % name)
        n = len(doc['batches'][name])
        missing = [j for j in range(1, n + 1) if not os.path.exists(answers_path(args.pass_dir, name, j))]
        total += n
        done += n - len(missing)
        print('%s parts done %d/%d%s' % (name, n - len(missing), n,
                                         ' missing ' + ','.join(map(str, missing)) if missing else ''))
    print('TOTAL parts done %d/%d' % (done, total))


def _choice_pass(path, partial):
    doc, got = load_pass(path, partial)
    if doc['format']['kind'] != 'choice':
        raise ValueError('compare and tally take passes of choice answers')
    return doc, got


def cmd_compare(args):
    distinct_passes([args.a, args.b])
    guard_outputs([args.out], [args.ids], passes=[args.a, args.b])
    try:
        doc_a, a = _choice_pass(args.a, args.partial)
        doc_b, b = _choice_pass(args.b, args.partial)
        same_pages([doc_a, doc_b])
        keep = set(load_ids(args.ids)) if args.ids else None
    except ValueError as e:
        _fail(e)
    if keep is not None:
        a, b = ({i: v for i, v in x.items() if i in keep} for x in (a, b))
    both = sorted(i for i in a if i in b and (keep is None or i in keep))
    same = [i for i in both if a[i]['answer'] == b[i]['answer']]
    k = answers.kappa([(a[i]['answer'], b[i]['answer']) for i in both])
    print('items %d, same answer %d (%.0f%%), kappa %s, same flags %d; answered by one pass only: %d' % (
        len(both), len(same), 100.0 * len(same) / max(1, len(both)), 'n/a' if k is None else '%.2f' % k,
        sum(1 for i in both if a[i]['flags'] == b[i]['flags']), len(set(a) ^ set(b))))
    codes = sorted({a[i]['answer'] for i in both})
    for code in codes:
        row = [i for i in both if a[i]['answer'] == code]
        counts = {}
        for i in row:
            counts[b[i]['answer']] = counts.get(b[i]['answer'], 0) + 1
        print('  A %s (%d): B %s' % (code, len(row), ', '.join('%s %d' % kv for kv in sorted(counts.items()))))
    if args.out:
        write_json(args.out, {'confirmed': {i: {'answer': a[i]['answer'],
                                                'flags': sorted(set(a[i]['flags']) & set(b[i]['flags']))}
                                            for i in same},
                              'ids': [i for i in both if i not in set(same)]})
        print('wrote what both answered alike: %d, and where they differ: %d' % (len(same), len(both) - len(same)))


def cmd_tally(args):
    try:
        doc, got = _choice_pass(args.pass_dir, args.partial)
    except ValueError as e:
        _fail(e)
    by = {}
    for item, value in got.items():
        cls = doc['items'][item].get('class', 'all')
        row = by.setdefault(cls, {})
        row[value['answer']] = row.get(value['answer'], 0) + 1
    for cls in sorted(by):
        print('%s: %s' % (cls, ', '.join('%s %d' % kv for kv in sorted(by[cls].items()))))
    print('items %d, unsure %d' % (len(got), sum(1 for v in got.values() if v['unsure'])))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    pi = sub.add_parser('page-items', help='items for pages')
    pi.add_argument('--pages', required=True)
    pi.add_argument('--order', help='page-order.jsonl (entries.py export-order); needed for the stored order')
    pi.add_argument('--sort', choices=('order', 'date'), default='order')
    pi.add_argument('--ids', action='append', help='JSON {"ids": [page id, ...]}; repeatable (their union)')
    pi.add_argument('--sample', nargs=2, action='append', metavar=('IDS', 'N'),
                    help='also draw N pages of that ids file that are not chosen yet; repeatable')
    pi.add_argument('--seed', help='seed of the draw')
    pi.add_argument('--runs', action='store_true', help='pages that follow each other in the order form a group')
    pi.add_argument('--out', required=True)
    pi.set_defaults(func=cmd_page_items)
    si = sub.add_parser('span-items', help='items for the segments of entry spans')
    si.add_argument('--spans', required=True, help='spans.json from entries.py spans')
    si.add_argument('--skip', help='labels file whose "read" segments are left out (spans read whole)')
    si.add_argument('--rules', help='the rule set; --skip is refused when it was read under another version')
    si.add_argument('--only', help='JSON {"ids": [span id, ...]}: only these spans')
    si.add_argument('--out', required=True)
    si.set_defaults(func=cmd_span_items)
    ti = sub.add_parser('topic-items', help='segments that carry a topic label, with their entry as context')
    ti.add_argument('--spans', required=True)
    ti.add_argument('--pages', required=True)
    ti.add_argument('--labels', required=True, help='merged labels (labels.py merge)')
    ti.add_argument('--topic', required=True)
    ti.add_argument('--whole-chars', type=int, default=MAX_CHARS, help='an entry up to this size is shown whole')
    ti.add_argument('--answered', action='append', help='a pass whose answered segments are left out; repeatable')
    ti.add_argument('--out', required=True)
    ti.set_defaults(func=cmd_topic_items)
    bu = sub.add_parser('build', help='cut the items of a pass into parts and batches')
    bu.add_argument('--items', required=True)
    bu.add_argument('--pages', required=True)
    bu.add_argument('--order', help='page-order.jsonl; needed for context from the pages before and after')
    bu.add_argument('--pass', dest='pass_dir', required=True, help='folder of the pass (outside any git work tree)')
    bu.add_argument('--prefix', required=True, help='batch names are <prefix>01, <prefix>02, ...')
    bu.add_argument('--format', required=True, choices=answers.FORMATS)
    bu.add_argument('--choices', help='choice: the answer codes, comma-separated')
    bu.add_argument('--flags', help='choice: flags that may follow the answer, comma-separated')
    bu.add_argument('--unsure', action='store_true', help='choice: ? may follow the answer')
    bu.add_argument('--with-types', action='store_true', help='choice: a types file (borderline.py) adds codes')
    bu.add_argument('--codes', help='labels: JSON {"codes": [...], "needs": {code: code}}')
    bu.add_argument('--rules', help='labels: the rule set (rules.py); labels are <topic>.<role>')
    bu.add_argument('--max-chars', type=int, default=MAX_CHARS,
                    help='characters view prints for the items of a part (headings, item headers, line numbers, text '
                         'and context, line breaks included); the cut is greedy: a group goes whole into a part when '
                         'it fits, else it is cut into units (an item to answer with the context after it), and a '
                         'part goes over only when one unit alone does (build counts such parts)')
    bu.add_argument('--batch-parts', type=int, default=BATCH_PARTS)
    bu.add_argument('--first-batch-parts', type=int, help='parts of the first batch (moves the batch edges)')
    bu.add_argument('--first-part-chars', type=int, help='characters of the first part (moves the part edges)')
    bu.add_argument('--group-starts-part', action='store_true', help='every group starts a new part')
    bu.add_argument('--group-in-one-batch', action='store_true', help='a group cut over parts stays in one batch')
    bu.add_argument('--before-chars', type=int, default=0, help='show the end of the page before an item')
    bu.add_argument('--before-page', action='store_true', help='show the whole page before an item')
    bu.add_argument('--after-chars', type=int, default=0, help='show the start of the page after an item')
    bu.add_argument('--line-numbers', action='store_true', help='number the lines as the page counts them')
    bu.add_argument('--shuffle-seed', help='shuffle the items of each group with this seed')
    bu.add_argument('--shuffle-groups', action='store_true', help='with --shuffle-seed: shuffle the groups too')
    bu.set_defaults(func=cmd_build)
    vi = sub.add_parser('view', help='print one part for its reader (page text: never copy it anywhere)')
    vi.add_argument('--pass', dest='pass_dir', required=True)
    vi.add_argument('--pages', required=True)
    vi.add_argument('--order')
    vi.add_argument('--instructions', help='text file printed first: what the reader is asked')
    vi.add_argument('--rules', help='labels by rules: the rule set, for the reminder of its topics and roles')
    vi.add_argument('--types', help='choice with types: the types file')
    vi.add_argument('--format-help', action='store_true', help='mentions: print the format of a mention')
    vi.add_argument('--info', action='store_true', help='only how many parts and items the batch has')
    vi.add_argument('batch')
    vi.add_argument('part', nargs='?')
    vi.set_defaults(func=cmd_view)
    pu = sub.add_parser('put', help="check and store a reader's answers to one part (standard input)")
    pu.add_argument('--pass', dest='pass_dir', required=True)
    pu.add_argument('--pages', required=True)
    pu.add_argument('--rules')
    pu.add_argument('--types')
    pu.add_argument('--replace', action='store_true', help='overwrite the stored answers of the part')
    pu.add_argument('batch')
    pu.add_argument('part')
    pu.set_defaults(func=cmd_put)
    st = sub.add_parser('status', help='which parts are answered')
    st.add_argument('--pass', dest='pass_dir', required=True)
    st.add_argument('batch', nargs='*')
    st.set_defaults(func=cmd_status)
    co = sub.add_parser('compare', help='agreement of two passes of choice answers')
    co.add_argument('--a', required=True)
    co.add_argument('--b', required=True)
    co.add_argument('--ids', help='JSON {"ids": [...]}: compare only these items')
    co.add_argument('--partial', action='store_true', help='compare the items answered so far')
    co.add_argument('--out', help='JSON: "confirmed" (same answer; flags both gave) and "ids" (where they differ)')
    co.set_defaults(func=cmd_compare)
    ta = sub.add_parser('tally', help='how many items got each answer, by item class')
    ta.add_argument('--pass', dest='pass_dir', required=True)
    ta.add_argument('--partial', action='store_true')
    ta.set_defaults(func=cmd_tally)
    args = ap.parse_args(argv)
    if args.command == 'view' and not args.info and args.part is None:
        ap.error('view needs a part, or --info')
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
