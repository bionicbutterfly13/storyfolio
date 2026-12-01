#!/usr/bin/env python3
"""Settle where entries start from the marks of two or three readers, and keep them up to date.

Standard library only; no files, no text: page ids, line numbers and kinds.

A read of a page is its entry starts, a list [[line, kind], ...] with rising line numbers from 1; kind 'd' (the
start has a written date) or 'n' (it has none). settle() turns the reads of each page into its starts. breaks() names
the pages two readers both found not to follow on from the page before. update() puts the result for pages
read again into the starts and breaks kept from before; its output is what entries.py spans reads.

Prints numbers only; outputs must be outside any git work tree. The reads are passes of batches.py (format starts;
the transition reads: format choice, a break answered G):

  starts.py settle --a <pass> --b <pass> [--c <pass>] --out <data dir>/settled.json [--items-out <items.json>]
      Settle every page two readers marked. Pages whose reads differ stay open; --items-out writes them as items
      for a third reader. With --c (the third read of exactly the open pages) every page is settled.
  starts.py update --settled <settled.json> --trans-a <pass> --trans-b <pass> --order <page-order.jsonl>
          --pages <pages.jsonl> --starts-out <starts.json> --breaks-out <breaks.json>
          [--old-starts <starts.json> --old-breaks <breaks.json>]
      Starts and breaks of every ordered page: the settled pages take their new starts, and are a break when both
      transition readers (who read exactly these pages) answered G; the others keep the old ones.
"""
import argparse
import sys

import entries
import rules as rules_mod

KINDS = ('d', 'n')
BREAK = 'G'


def _check_read(read):
    if not isinstance(read, (list, tuple)):
        raise ValueError('a read is a list of starts')
    last = 0
    for mark in read:
        if (not isinstance(mark, (list, tuple)) or len(mark) != 2 or isinstance(mark[0], bool)
                or not isinstance(mark[0], int) or mark[1] not in KINDS):
            raise ValueError('a start is [line number, "d" or "n"]')
        if mark[0] <= last:
            raise ValueError('line numbers start at 1 and rise within a page')
        last = mark[0]


def _check_order(order):
    if isinstance(order, (str, bytes)):
        raise ValueError('the order is a list of page ids')
    order = list(order)
    if len(set(order)) != len(order):
        raise ValueError('a page appears twice in the order')
    return order


def vote(reads):
    """The starts of a page read three times, in rising order. The result does not depend on the order of the
    readers.

    1. A line that at least two readers mark is a start.
    2. Of the marks left, the line with the most readers within one line of it is a start when that is at least
       two readers (the lowest such line first); each of them gives the mark nearest to it. Repeated until no
       line has two readers.
    3. A mark still left, one line from a start its reader has no part in, counts as that reader's vote for it.
    A start is dated when at least half of its votes say dated. A reader counts once per start."""
    if not isinstance(reads, (list, tuple)) or len(reads) != 3:
        raise ValueError('a vote takes three reads')
    for read in reads:
        _check_read(read)
    left = {(m[0], r): m[1] for r, read in enumerate(reads) for m in read}       # (line, reader) -> kind
    found = {}                                                                 # line -> {reader: kind}
    for line in sorted({k[0] for k in left}):
        readers = [r for r in range(3) if (line, r) in left]
        if len(readers) >= 2:
            found[line] = {r: left.pop((line, r)) for r in readers}
    while True:
        best = None
        for line in sorted({k[0] for k in left}):
            near = {r for (ln, r) in left if abs(ln - line) <= 1}
            if len(near) >= 2 and (best is None or len(near) > len(best[1])):
                best = (line, near)
        if best is None:
            break
        line, near = best
        votes = {}
        for r in near:
            own = min((ln for (ln, rr) in left if rr == r and abs(ln - line) <= 1), key=lambda ln: (abs(ln - line), ln))
            votes[r] = left.pop((own, r))
        found[line] = votes
    for (ln, r), kind in sorted(left.items()):
        near = [line for line in found if abs(line - ln) == 1 and r not in found[line]]
        if near:
            found[min(near)][r] = kind
    return [[line, 'd' if sum(k == 'd' for k in votes.values()) * 2 >= len(votes) else 'n']
            for line, votes in sorted(found.items())]


def settle(reads_by_page):
    """(starts, open_pages) from {page: [read, read] or [read, read, read]}.

    Two reads that mark the same lines settle the page (a start is dated when either read says so); two reads
    that differ leave it open for a third read; three reads are settled by vote()."""
    out, open_pages = {}, []
    for page, reads in reads_by_page.items():
        if not isinstance(reads, (list, tuple)) or len(reads) not in (2, 3):
            raise ValueError('a page is settled from a list of two or three reads')
        for read in reads:
            _check_read(read)
        if len(reads) == 3:
            out[page] = vote(reads)
        elif [m[0] for m in reads[0]] == [m[0] for m in reads[1]]:
            out[page] = [[a[0], 'd' if 'd' in (a[1], b[1]) else 'n'] for a, b in zip(reads[0], reads[1])]
        else:
            open_pages.append(page)
    return out, open_pages


def breaks(answers_a, answers_b, order):
    """Pages that both readers answered as a break (the page does not follow on from the page before it), in
    `order`. Each reader's answers map every page read to one answer code."""
    if set(answers_a) != set(answers_b):
        raise ValueError('the two readers did not read the same pages')
    for answers in (answers_a, answers_b):
        if not all(isinstance(v, str) and v for v in answers.values()):
            raise ValueError('an answer is one code, as text')
    pos = {p: i for i, p in enumerate(_check_order(order))}
    if any(p not in pos for p in answers_a):
        raise ValueError('a page that was read is not in the order')
    return sorted((p for p in answers_a if answers_a[p] == BREAK and answers_b[p] == BREAK), key=pos.get)


def update(old_starts, old_breaks, new_starts, new_breaks, order):
    """{'starts': {page: starts}, 'breaks': [page, ...]} for the pages of `order`: pages in `new_starts` (the
    pages read again) take their new starts and are a break only when `new_breaks` says so; every other page
    keeps what it had. Pages no longer in the order are dropped."""
    order = _check_order(order)
    for read in list(old_starts.values()) + list(new_starts.values()):
        _check_read(read)
    missing = [p for p in order if p not in new_starts and p not in old_starts]
    if missing:
        raise ValueError('%d pages have no entry starts, old or new' % len(missing))
    stray = [p for p in new_breaks if p not in new_starts]
    if stray:
        raise ValueError('%d new breaks are not among the pages read again' % len(stray))
    is_break = (set(old_breaks) - set(new_starts)) | set(new_breaks)
    return {'starts': {p: [list(m) for m in (new_starts[p] if p in new_starts else old_starts[p])] for p in order},
            'breaks': [p for p in order if p in is_break]}


# ---------- commands ----------
def _pass(path, kind):
    import batches                      # imported here: batches imports answers, which imports this module
    doc, got = batches.load_pass(path)
    if doc['format']['kind'] != kind:
        raise ValueError('a pass of %s answers is needed' % kind)
    pages = {i: doc['items'][i]['page'] for i in got}
    if any(i != p for i, p in pages.items()):
        raise ValueError('every item of the pass must be a whole page, its id the page id')
    return doc, got


def cmd_settle(args):
    import batches
    passes = [x for x in (args.a, args.b, args.c) if x]
    batches.distinct_passes(passes)
    batches.guard_outputs([args.out, args.items_out], passes=passes)
    try:
        doc, a = _pass(args.a, 'starts')
        doc_b, b = _pass(args.b, 'starts')
        docs = [doc, doc_b]
        if set(a) != set(b):
            raise ValueError('the two readers did not read the same pages')
        pages = list(a)
        got, open_pages = settle({p: [a[p], b[p]] for p in pages})
        third = None
        if args.c:
            doc_c, third = _pass(args.c, 'starts')
            docs.append(doc_c)
            if set(third) != set(open_pages):
                raise ValueError('the third read must be of exactly the pages left open (%d)' % len(open_pages))
            voted, _ = settle({p: [a[p], b[p], third[p]] for p in open_pages})
            got.update(voted)
        sha = batches.same_pages(docs)          # the readers marked lines of one and the same text
        order_sha = batches.same_source(docs, 'order_sha256', 'page order', needed=False)
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    still = [] if third is not None else [p for p in pages if p in set(open_pages)]
    batches.write_json(args.out, {'starts': {p: got[p] for p in pages if p in got}, 'open': still,
                                  'pages_sha256': sha, 'order_sha256': order_sha})
    print('pages %d, same lines %d, differ %d' % (len(pages), len(pages) - len(open_pages), len(open_pages)))
    print('starts marked: A %d, B %d' % (sum(len(a[p]) for p in pages), sum(len(b[p]) for p in pages)))
    if third is not None:
        print('third read: pages %d, starts unlike reader A on %d'
              % (len(open_pages), sum(1 for p in open_pages if [m[0] for m in got[p]] != [m[0] for m in a[p]])))
    if args.items_out:
        if not still:
            raise SystemExit('no page is left open: no items written')
        batches.write_json(args.items_out, {'items': [{'id': p, 'page': p} for p in still]})
        print('items for a third reader: %d' % len(still))


def cmd_update(args):
    import batches
    if bool(args.old_starts) != bool(args.old_breaks):
        raise SystemExit('give --old-starts and --old-breaks together')
    batches.distinct_passes([args.trans_a, args.trans_b])
    batches.guard_outputs([args.starts_out, args.breaks_out],
                          [args.settled, args.order, args.pages, args.old_starts, args.old_breaks],
                          passes=[args.trans_a, args.trans_b])
    try:
        settled = rules_mod.read_json(args.settled)
        if settled.get('open'):
            raise ValueError('%d pages are still open: settle them with a third read first' % len(settled['open']))
        new = settled.get('starts')
        if not isinstance(new, dict):
            raise ValueError('the settled file holds the starts under "starts"')
        doc_ta, ta = _pass(args.trans_a, 'choice')
        doc_tb, tb = _pass(args.trans_b, 'choice')
        ta, tb = ({p: v['answer'] for p, v in x.items()} for x in (ta, tb))
        texts, _, sha = batches.load_texts(args.pages)       # one read: the text checked is the text hashed
        if settled.get('pages_sha256') != sha or batches.same_pages([doc_ta, doc_tb]) != sha:
            raise ValueError('the starts were settled, or the transitions read, on other pages than --pages')
        order_sha = batches.load_order_ids(args.order)[1]
        if batches.same_source([doc_ta, doc_tb], 'order_sha256', 'page order') != order_sha \
                or settled.get('order_sha256') not in (None, order_sha):
            raise ValueError('the transitions were read, or the starts marked, in another page order than --order: '
                             'a break says how a page follows the page before it in that order')
        if set(ta) != set(new) or set(tb) != set(new):
            raise ValueError('the transition readers did not read exactly the settled pages')
        order = batches.load_order_ids(args.order)[0]
        new_breaks = breaks(ta, tb, order)
        old_starts = {p: [list(m) for m in v] for p, v in entries.load_starts(args.old_starts).items()} \
            if args.old_starts else {}
        old_breaks = sorted(entries.load_breaks(args.old_breaks)) if args.old_breaks else []
        got = update(old_starts, old_breaks, new, new_breaks, order)
        if any(p not in texts for p in order):
            raise ValueError('an ordered page is not in the pages file')
        lines = {p: entries.page_lines(texts[p]) for p in order}
        if any(not 1 <= m[0] <= len(lines[p]) for p in order for m in got['starts'][p]):
            raise ValueError('a start lies outside its page (the pages are not those the marks were made on)')
        if any(not lines[p][m[0] - 1].strip() for p in new if p in lines for m in new[p]):
            raise ValueError('a settled start is on a blank line of its page')
    except ValueError as e:
        raise SystemExit('error: %s' % e)
    batches.write_json(args.starts_out, {'starts': got['starts']})
    batches.write_json(args.breaks_out, {'breaks': got['breaks']})
    marks = [m for p in order for m in got['starts'][p]]
    print('pages %d (read again %d), starts %d (dated %d, undated %d), breaks %d (new %d)' % (
        len(order), len(new), len(marks), sum(m[1] == 'd' for m in marks), sum(m[1] == 'n' for m in marks),
        len(got['breaks']), len(new_breaks)))
    print('transition readers: same answer on %d of %d pages' % (sum(1 for p in new if ta[p] == tb[p]), len(new)))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = ap.add_subparsers(dest='command', required=True)
    se = sub.add_parser('settle', help='settle the starts of two (or three) readers')
    se.add_argument('--a', required=True)
    se.add_argument('--b', required=True)
    se.add_argument('--c', help='the third read of the pages left open')
    se.add_argument('--out', required=True)
    se.add_argument('--items-out', help='items file of the pages left open, for a third reader')
    se.set_defaults(func=cmd_settle)
    up = sub.add_parser('update', help='starts and breaks of every page after a batch read again')
    up.add_argument('--settled', required=True)
    up.add_argument('--trans-a', required=True)
    up.add_argument('--trans-b', required=True)
    up.add_argument('--order', required=True)
    up.add_argument('--pages', required=True)
    up.add_argument('--old-starts')
    up.add_argument('--old-breaks')
    up.add_argument('--starts-out', required=True)
    up.add_argument('--breaks-out', required=True)
    up.set_defaults(func=cmd_update)
    args = ap.parse_args(argv)
    args.func(args)


if __name__ == '__main__':
    main(sys.argv[1:])
