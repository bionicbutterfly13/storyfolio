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

One run per `--out` at a time: a run holds an exclusive lock on `<prefix>.lock` and stops with an error if
another run holds it. The lock file itself stays in place between runs (harmless).
Every command refuses an output path that is a symbolic link or resolves inside a git work tree.

Baseline, the stored one-vector-per-page embeddings (read-only SELECT):

    python3 export_page_vectors.py --out <data dir>/page-vectors

Rank offline and score with the eval harness (`fork/eval`); the output is a run file its `compare` reads.
`--method page` ranks the stored page vectors the way the live related search does (`compare_runs.py
--expect-identical` compares two runs' ordered lists); it applies no per-user scope, visibility or per-query option filters:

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

Same candidates for two methods: `--common-pool` limits candidates to page ids present in every source of
the run and in every `--also-store <prefix>` / `--also-pages <pages.jsonl>` (repeatable); it combines with
`--pool` by intersection. The result's `offline` block records `candidates_sha256`, `judgments_sha256`,
`queries_sha256` and each store's `data_sha256`, so two runs can be checked for parity. BM25 indexes only the
candidate documents (after `--pool` / `--common-pool`; for the passage unit, passages of candidate pages), so
pages outside the candidates do not change its scores; `lexical_docs` records how many were indexed:

    python3 run_offline.py ... --method page --page-store <data dir>/page-vectors \
        --common-pool --also-store <data dir>/passages-25-40 --label page-common
    python3 run_offline.py ... --method passage --passage-store <data dir>/passages-25-40 \
        --common-pool --also-store <data dir>/page-vectors --label passage-common

`recall_at_100` is only recorded for a query whose cap is at least 100 or whose ranking was not cut.

Paired comparison of two run files (`run_offline.py` or the harness's `run`; related queries only).
It first checks the query ids, caps, relevant-id sets and the `judgments_sha256`, `candidates_sha256` and
`queries_sha256` hashes; each check is `ok`, `MISMATCH` (stops unless `--allow-mismatch`) or `unverified`
(a run lacks the information; reported and counted on the last line, never fatal). Then how many queries
returned identical ordered lists (in full and in the top 10), per-metric means, B better/same/worse counts, a
95% bootstrap interval and a sign test, first relevant ranks for known-item, late-page and multi-entry
queries, and `novel_at_10` (pages in one run's top 10 that the other never returned; unjudged pages count as
not relevant):

    python3 compare_runs.py <runs dir>/<run A>.json <runs dir>/<run B>.json [--allow-mismatch] \
        [--expect-identical] [--queries <queries.json>] [--emit-unjudged <data dir>/<unjudged.json>]

`--expect-identical` lists the queries whose ordered lists differ and exits non-zero if any do.
`--queries` (the file the runs were made from) also checks each query's relevant ids against the file,
reports `false_hits_at_10` (top-10 pages the file marks irrelevant, by category, no-answer queries included)
and splits `novel_at_10` into known relevant, explicitly irrelevant and unjudged. `--emit-unjudged` writes,
per query, the page ids in either run's top 10 that are not yet judged (sorted by id; mode 600, refused
inside a git work tree or through a symbolic link) and prints only the counts.

Stores carry a `data_sha256` of their `.f32`; `load_store` refuses a store without it, with a mismatch
(rebuild it), with non-finite values, or with rows that are not unit length. `seal` is only for a legacy store
made before checksums (no `data_sha256`); it refuses a store that already has one:

    python3 vectors.py seal <data dir>/<legacy store>

`run_offline.py` also refuses a query store whose `source_sha256` is not the `--queries` file's, or that
lacks a related query: re-embed the queries.

Tests (synthetic text only):

    python3 -m unittest -v
