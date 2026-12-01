#!/usr/bin/env python3
"""Loader for the exported journal pages (JSONL: id, date, visibility, text, clean).

Standard library only. Page text is private: this module prints numbers only.
"""
import dataclasses
import json
import math
import statistics
import sys

KEYS = ('id', 'date', 'visibility', 'text', 'clean')


@dataclasses.dataclass(frozen=True)
class Page:
    id: str
    date: str
    visibility: str
    text: str
    clean: str


def parse_page(obj, where='record'):
    if not isinstance(obj, dict):
        raise ValueError('%s: not a JSON object' % where)
    missing = [k for k in KEYS if k not in obj]
    if missing:
        raise ValueError('%s: missing key(s) %s' % (where, ', '.join(missing)))
    text = obj['text']
    if not isinstance(text, str) or not text.strip():
        raise ValueError('%s: empty or non-string text' % where)
    clean = obj['clean']
    if not isinstance(clean, str):
        raise ValueError('%s: non-string clean' % where)
    return Page(id=str(obj['id']), date=obj['date'], visibility=obj['visibility'], text=text, clean=clean)


def load_pages(path):
    with open(path, 'rb') as f:
        return parse_pages(f.read())


def parse_pages(data):
    """The pages of the bytes of a pages.jsonl, sorted by id (lines split on '\\n' only)."""
    pages = []
    seen = set()
    for n, line in enumerate(data.decode('utf-8').split('\n'), 1):
        if not line.strip():
            continue
        where = 'line %d' % n
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            raise ValueError('%s: invalid JSON' % where) from None
        page = parse_page(obj, where)
        if page.id in seen:
            raise ValueError('%s: duplicate id %s' % (where, page.id))
        seen.add(page.id)
        pages.append(page)
    pages.sort(key=lambda p: p.id)
    return pages


def summary(pages):
    lengths = sorted(len(p.text) for p in pages)
    n = len(lengths)
    return {
        'pages': n,
        'words': sum(len(p.text.split()) for p in pages),
        'median_chars': statistics.median(lengths) if n else 0,
        'p90_chars': lengths[max(math.ceil(0.9 * n) - 1, 0)] if n else 0,
        'max_chars': lengths[-1] if n else 0,
    }


def main(argv):
    if len(argv) != 2:
        raise SystemExit('usage: pages.py PAGES.jsonl')
    try:
        pages = load_pages(argv[1])
    except (OSError, ValueError) as e:
        raise SystemExit('error: %s' % e)
    print(json.dumps(summary(pages)))


if __name__ == '__main__':
    main(sys.argv)
