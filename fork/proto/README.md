# Passage retrieval prototype

Throwaway prototype: split journal page text into passages, embed them and score
them with the search eval. Stage 1 exports the page text (raw and marker-cleaned) and loads it. Stage 2 splits
each cleaned page into passages.

Page text is private. It lives in a data folder outside any git work tree
(`<data dir>`) and is always passed by path; the scripts refuse to write inside a repo
and print numbers only.

Standard library only. Run from this directory.

Export (read-only SELECT through `docker exec <container> psql`):

    python3 export_pages.py --out <data dir>/pages.jsonl

Loader summary (pages, words, median/p90/max characters):

    python3 pages.py <data dir>/pages.jsonl

Split into passages (25-40 words by default; needs the `clean` column, so re-export first;
stops with a count if any page loses or duplicates a word):

    python3 split_pages.py --pages <data dir>/pages.jsonl --out <data dir>/passages-25-40.jsonl \
        [--min-words 25] [--max-words 40]

Tests (synthetic text only):

    python3 -m unittest -v
