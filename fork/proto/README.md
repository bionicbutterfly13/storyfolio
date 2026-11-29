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

Embed passages and the eval's related queries with the local embedding server (reached through
`docker exec <container> curl`; resumable, one store = `<prefix>.f32` + `<prefix>.json`):

    python3 embed_texts.py --kind queries --input <queries.json> --out <data dir>/queries-raw
    python3 embed_texts.py --kind passages --input <data dir>/passages-25-40.jsonl --out <data dir>/passages-25-40

Baseline, the stored one-vector-per-page embeddings (read-only SELECT):

    python3 export_page_vectors.py --out <data dir>/page-vectors

Rank offline and score with the eval harness (`fork/eval`); the output is a run file its `compare` reads.
`--method page` on the stored page vectors reproduces the live related search exactly:

    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method page --page-store <data dir>/page-vectors --out-dir <runs dir> --label offline-page
    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method passage --passage-store <data dir>/passages-25-40 [--agg max|top2|top3] \
        --out-dir <runs dir> --label passage-max
    python3 run_offline.py ... --method blend --page-store ... --passage-store ... --alpha 0.5

Tests (synthetic text only):

    python3 -m unittest -v
