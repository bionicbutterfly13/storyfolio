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
`--method page` ranks the stored page vectors the way the live related search does (`compare_runs.py
--expect-identical` compares two runs' ordered lists); it applies no per-user scope, visibility or per-query
option filters:

    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method page --page-store <data dir>/page-vectors --out-dir <runs dir> --label offline-page
    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method passage --passage-store <data dir>/passages-25-40 [--agg max|top2|top3] \
        --out-dir <runs dir> --label passage-max
    python3 run_offline.py ... --method blend --page-store ... --passage-store ... --alpha 0.5

Word-based ranking (BM25) and rank fusion (RRF, "meaning + words"). `lexical` needs no query vectors;
its unit is `page` (with `--pages`) or `passage` (with `--passages`). `rrf` fuses two or more of
`page`, `passage`, `lexical`; each part takes the options of the stand-alone method, `--pool` applies
to every part before fusion, and `--depth` is how many top results of each part enter the fusion:

    python3 run_offline.py --queries <queries.json> --method lexical --lexical-unit page \
        --pages <data dir>/pages.jsonl --out-dir <runs dir> --label bm25-page
    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method rrf --parts page,passage,lexical --page-store <data dir>/page-vectors \
        --passage-store <data dir>/passages-25-40 --pages <data dir>/pages.jsonl \
        [--rrf-k 60] [--weights 1,1,1] [--depth 200] --out-dir <runs dir> --label rrf-all

Stores carry a `data_sha256` of their `.f32` and `load_store` refuses a store without it or with a
mismatch (an interrupted publish). To seal a store made before this check, once:

    python3 vectors.py seal <data dir>/passages-25-40

`run_offline.py` also refuses a query store whose `source_sha256` is not the `--queries` file's, or that
lacks a related query: re-embed the queries.

Tests (synthetic text only):

    python3 -m unittest -v
