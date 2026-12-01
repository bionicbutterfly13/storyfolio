#!/usr/bin/env python3
"""Settle where entries start from the marks of two or three readers, and keep them up to date.

Standard library only; no files, no text: page ids, line numbers and kinds.

A read of a page is its entry starts, a list [[line, kind], ...] with rising line numbers from 1; kind 'd' (the
start has a written date) or 'n' (it has none). settle() turns the reads of each page into its starts. breaks() names
the pages two readers both found not to follow on from the page before. update() puts the result for pages
read again into the starts and breaks kept from before; its output is what entries.py spans reads.
"""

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
