#!/usr/bin/env python3
"""Split cleaned journal page text into passages (short runs of sentences).

Standard library only. A port of server/src/utils/page-passages.ts that takes text already
cleaned by the database (f_strip_page_markers), so there is no marker stripping and no offset map.
Offsets are Python str indexes into the clean text (the TypeScript uses UTF-16 units).
"""
import dataclasses
import math
import re

BARRIER = '\x02'

# JavaScript's \s, spelled out: Python's \s and str.split() differ (U+001C-U+001F, U+0085).
JS_WS = ('\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a'
         '\u2028\u2029\u202f\u205f\u3000\ufeff')
_WORD = re.compile('[^%s]+' % JS_WS)
_RUN = re.compile('[%s]+' % JS_WS)
_SENTENCE_END = re.compile('[.!?…]+["\'”’)\\]]*\\Z')
_BLANK_LINE = re.compile('\n[%s]*\n' % JS_WS.replace('\n', ''))


@dataclasses.dataclass(frozen=True)
class SplitConfig:
    min_words: int = 25
    max_words: int = 40
    chunk_words: int = 32
    merge_extra: int = 15
    tail_words: int = 10


def js_round(x):
    return int(math.floor(x + 0.5))


def config_for(min_words, max_words):
    if min_words < 1 or max_words < min_words:
        raise ValueError('need 1 <= min_words <= max_words, got %r and %r' % (min_words, max_words))
    return SplitConfig(min_words=min_words, max_words=max_words,
                       chunk_words=js_round(max_words * 0.8),
                       merge_extra=js_round(max_words * 0.375),
                       tail_words=js_round(min_words * 0.4))


@dataclasses.dataclass(frozen=True)
class Passage:
    start: int
    end: int
    text: str


def js_words(text):
    """Words as (start, end) spans: maximal runs of non-whitespace (JavaScript sense)."""
    return [m.span() for m in _WORD.finditer(text)]


def _words(spaced):
    found = []
    for start, end in js_words(spaced):
        found.append([start, end, _SENTENCE_END.search(spaced[start:end]) is not None])
    for i in range(len(found) - 1):
        if _BLANK_LINE.search(spaced[found[i][1]:found[i + 1][0]]):
            found[i][2] = True
    return found


def _sentences(words):
    result = []
    start = 0
    for i, word in enumerate(words):
        if not word[2] and i < len(words) - 1:
            continue
        result.append((start, i + 1))
        start = i + 1
    return result


def _chunk(span, config):
    start, end = span
    length = end - start
    if length <= config.max_words:
        return [(start, end)]
    pieces = -(-length // config.chunk_words)
    size = -(-length // pieces)
    return [(s, min(s + size, end)) for s in range(start, end, size)]


def _windows(spans, config):
    result = []
    current = None
    for span in (c for sentence in spans for c in _chunk(sentence, config)):
        if current and current[1] - current[0] + (span[1] - span[0]) > config.max_words:
            result.append(current)
            current = None
        current = (current[0] if current else span[0], span[1])
        if current[1] - current[0] < config.min_words:
            continue
        result.append(current)
        current = None
    if current:
        previous = result[-1] if result else None
        if (previous and current[1] - current[0] < config.tail_words
                and current[1] - previous[0] <= config.max_words + config.merge_extra):
            result[-1] = (previous[0], current[1])
        else:
            result.append(current)
    return result


def split_passages(clean, config=SplitConfig()):
    spaced = clean.replace(BARRIER, ' ')
    words = _words(spaced)
    if not words:
        return []
    out = []
    for first, last in _windows(_sentences(words), config):
        start, end = words[first][0], words[last - 1][1]
        text = _RUN.sub(' ', spaced[start:end]).strip(JS_WS)
        out.append(Passage(start, end, text))
    return out
