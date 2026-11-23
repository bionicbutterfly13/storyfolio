# Search eval harness (fork)

Measures the all-text and description-semantic searches before/after a change. Python 3 stdlib only; read-only
(only the two search POSTs plus GET `/api/server/about` and `/api/system-config` are ever sent).

    cd fork/eval
    python3 search_eval.py template                      # writes the private starter query set (fake entries)
    python3 search_eval.py run --label before            # runs every query 3x, writes runs/run-*.json + .txt
    python3 search_eval.py compare RUN_A.json RUN_B.json # regressions first
    python3 -m unittest                                  # unit tests, no network

Defaults: queries `$SEARCH_EVAL_QUERIES` (default `queries.json`; keep it outside the repo; `template`
refuses to write inside any git work tree), key file `$IMMICH_API_KEY_FILE` (default `api-key.txt`)
(never printed), base URL `http://localhost:2283`, results `$SEARCH_EVAL_RUNS` (default `runs/`).
Use `--queries`, `--key-file`, `--base-url`, `--out-dir`, `--cap` (max results per query, default 500).

Query entry: `id`, `query`, `mode` (`exact` | `exact-page-text` | `related`), `options` (extra request fields, e.g.
`albumIds`, `journal`), `relevant` (must be returned), `irrelevant` (must not), `category`, `note`, optional `cap`
(max results for that query, overriding `--cap`; e.g. 100 for `related`). Other keys are ignored.

Metrics: exact modes give recall, false hits, total count. `related` gives Recall@10, Precision@5, MRR and false
hits in the top 10 (`irrelevant` ids a searcher would see); for no-answer queries (empty `relevant`) it gives the
count returned in the top 10. Aggregates are given overall, per mode and per category. Latency: cold = first of 3 runs,
warm = median of the other two; p50/p95 per mode. Results hold ids, ranks, counts and timings only. The server
image tag comes from `/api/server/about`; the embedding model id needs admin config access and is recorded only
if the key may read it.

Known gap: the search API returns no distance or score, so `related` cannot be cut off by relevance and
no-answer queries always return a full page of results until the API exposes one. Related latency also depends on
the server's query-embedding cache (cold includes embedding the query).
