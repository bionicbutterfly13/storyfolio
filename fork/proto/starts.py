#!/usr/bin/env python3
"""Settle where entries start from the marks of two or three readers, and keep them up to date.

Standard library only; no files, no text: page ids, line numbers and kinds.

A read of a page is its entry starts, [[line, kind], ...] with rising line numbers from 1; kind 'd' (the start
has a written date) or 'n' (it has none). settle() turns the reads of each page into its starts. breaks() names
the pages two readers both found not to follow on from the page before. update() puts the result for pages
read again into the starts and breaks kept from before; its output is what entries.py spans reads.
"""

KINDS = ('d', 'n')
BREAK = 'G'


def _check_read(read):
    last = 0
    for mark in read:
        if (not isinstance(mark, (list, tuple)) or len(mark) != 2 or isinstance(mark[0], bool)
                or not isinstance(mark[0], int) or mark[1] not in KINDS):
            raise ValueError('a start is [line number, "d" or "n"]')
        if mark[0] <= last:
            raise ValueError('line numbers start at 1 and rise within a page')
        last = mark[0]


def vote(reads):
    """The starts at least two of three reads mark within one line of each other: on the line most of them
    chose (the lowest on a tie), dated when at least half of them say dated. A reader counts once per start."""
    marks = sorted((m[0], m[1], r) for r, read in enumerate(reads) for m in read)
    clusters = []
    for line, kind, reader in marks:
        if clusters and line - clusters[-1][-1][0] <= 1 and reader not in {x[2] for x in clusters[-1]}:
            clusters[-1].append((line, kind, reader))
        else:
            clusters.append([(line, kind, reader)])
    out = []
    for c in clusters:
        if len(c) < 2:
            continue
        lines = [x[0] for x in c]
        best = min(set(lines), key=lambda v: (-lines.count(v), v))
        dated = sum(1 for x in c if x[1] == 'd') * 2 >= len(c)
        out.append([best, 'd' if dated else 'n'])
    return out


def settle(reads_by_page):
    """(starts, open_pages) from {page: [read, read] or [read, read, read]}.

    Two reads that mark the same lines settle the page (a start is dated when either read says so); two reads
    that differ leave it open for a third read; three reads are settled by vote()."""
    out, open_pages = {}, []
    for page, reads in reads_by_page.items():
        if len(reads) not in (2, 3):
            raise ValueError('a page is settled from two or three reads, not %d' % len(reads))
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
    pos = {p: i for i, p in enumerate(order)}
    if any(p not in pos for p in answers_a):
        raise ValueError('a page that was read is not in the order')
    return sorted((p for p in answers_a if answers_a[p] == BREAK and answers_b[p] == BREAK), key=pos.get)


def update(old_starts, old_breaks, new_starts, new_breaks, order):
    """{'starts': {page: starts}, 'breaks': [page, ...]} for the pages of `order`: pages in `new_starts` (the
    pages read again) take their new starts and are a break only when `new_breaks` says so; every other page
    keeps what it had. Pages no longer in the order are dropped."""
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
