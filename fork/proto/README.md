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
        --method passage --passage-store <data dir>/passages-25-40 [--agg max|top2|top3|top2z|top3z] \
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

Cross-encoder rerank (`rerank`): the local reranker (reached through `docker exec <reranker container> curl`)
rescores the first `--rerank-top` pages of a base ranking and puts them, reordered, before the rest, which keep
their base order. `--base` is one part (its own ranking) or several fused with RRF (`--rrf-k`, `--weights`,
`--depth` as for `rrf`). The reranker reads each page's best passage (highest passage score from
`--passage-store`, which is always needed) and `--window` neighbours on each side from the same page, from
`--passages` (the file the store was embedded from: same ids in the same order, else it stops). A page's final
score is `A * reranker score + (1 - A) * base score` (`--rerank-mix A`; the base score is min-max normalized over
the rescored pages). Pages not rescored have `null` in `scores` and `rerank_scores`. Scores are cached by
`sha256(model id, query, evidence text)` in `--rerank-cache` (hashes and numbers only; mode 600, refused through a
symbolic link or inside a git work tree; one run at a time), so a rerun is free and an interrupted run resumes.
The run stops without writing if the reranker's model id changed. Use `--common-pool` when a base store holds pages
without passages:

    python3 run_offline.py --queries <queries.json> --query-vectors <data dir>/queries-raw \
        --method rerank --base page,passage,lexical --page-store <data dir>/page-vectors \
        --passage-store <data dir>/passages-25-40 --passages <data dir>/passages-25-40.jsonl \
        --pages <data dir>/pages.jsonl --rerank-cache <data dir>/rerank-cache.jsonl \
        [--rerank-top 50] [--window 0|1|2] [--rerank-mix 1.0] [--rerank-container <reranker container>] \
        --out-dir <runs dir> --label rerank-all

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

`--agg top2|top3` average a page's best 2 or 3 passages over the passages it has (a one-passage page keeps its
score); `top2z|top3z` count missing passages as 0 and always divide by 2 or 3. The `offline` block's
`passage_count_median` (top-10 pages vs all candidates) shows whether a method favours long or short pages.

`recall_at_100` is only recorded for a query whose cap is at least 100 or whose ranking was not cut (each record
stores `complete`; `compare_runs.py` and `summarize_runs.py` apply the same rule, from `measure.py`). It is recall
of the known relevant pages only.

Label states. Next to `relevant` and `irrelevant`, a related query in the queries file may carry
`judged_partial` and `judged_not` (page ids a judge read and found partly relevant / not relevant). For a query a
page is `relevant`, `partial`, `not` (`judged_not` or `irrelevant`) or `unjudged`; a page in two sets is refused.
Partial and not score as not relevant; the states tell "read and rejected" from "never read". The scripts read
these keys from the file's bytes (the harness drops them); `judgments_sha256` still covers `relevant` and
`irrelevant` only, `queries_sha256` the whole file. Each query record has `labels_at_10` and `labels_at_5`; the
`offline` block has `label_coverage` (share of judged top-10 / top-5 slots, queries with relevant ids, overall and
by category) and `top_scores` (no-answer vs answered queries: results in the top 10, min/median/max best score),
the data for choosing a score cut-off later.

Paired comparison of two run files (`run_offline.py` or the harness's `run`; related queries only).
It first checks the query ids, caps, relevant-id sets, the `judgments_sha256`, `candidates_sha256` and
`queries_sha256` hashes and the query store's `data_sha256` (`query_vectors`; a lexical-only run has none); each
check is `ok`, `MISMATCH` (stops unless `--allow-mismatch`) or `unverified` (a run lacks the information;
reported and counted on the last line, never fatal). Then how many queries returned identical ordered lists (in
full and in the top 10), per-metric means (`recall_at_100_known`), B better/same/worse counts, a 95% bootstrap
interval and a sign test, first relevant ranks for known-item, late-page and multi-entry queries, and without
`--queries` `novel_at_10` (pages in one run's top 10 that the other never returned; unjudged pages count as not
relevant):

    python3 compare_runs.py <runs dir>/<run A>.json <runs dir>/<run B>.json [--allow-mismatch] \
        [--expect-identical] [--queries <queries.json>] [--emit-unjudged <data dir>/<unjudged.json>]

`--expect-identical` lists the queries whose ordered lists differ and exits non-zero if any do.
`--queries` (the file the runs were made from) also checks each query's relevant ids against the file, the
file's sha256 against each run's `queries_sha256` and its recomputed `judgments_sha256` (so `irrelevant` sets
count) against each run's; reports `false_hits_at_10` (top-10 pages the file marks irrelevant, by category,
no-answer queries included); and replaces `novel_at_10` with `labels_at_10` (each run's top-10 slots as
relevant / partial / not / unjudged, overall and by category) and `only_in_this_run` (top-10 pages the other run
never returned, same four states). A run with more than 5% unjudged top-10 slots (queries with relevant ids)
gets a warning that its precision is a lower bound. `--emit-unjudged` needs `--queries` and writes, per query,
the page ids of either run's top 10 in the `unjudged` state only (sorted by id; mode 600, refused inside a git
work tree or through a symbolic link) and prints only the counts.

One shareable row per run (no query ids, no query text): label (from the file name), method tag, queries; for
the specific group (categories containing one of the substrings) how many have a relevant page at rank 3 or
better, at 10 or better, none returned, and MRR; for the other queries with relevant ids (theme) precision@5,
recall@10, MRR and `recall_at_100_known`; then each group's judged share of top-10 slots. It refuses runs whose
`judgments_sha256`, `candidates_sha256` or `queries_sha256` differ (from each other or from the file) or are
missing, unless `--allow-mismatch`:

    python3 summarize_runs.py <runs dir>/<run A>.json [<runs dir>/<run B>.json ...] --queries <queries.json> \
        [--specific-categories known-item,late-page,multi-entry] [--allow-mismatch]

Stores carry a `data_sha256` of their `.f32`; `load_store` refuses a store without it, with a mismatch
(rebuild it), with non-finite values, or with rows that are not unit length. `seal` is only for a legacy store
made before checksums (no `data_sha256`); it refuses a store that already has one:

    python3 vectors.py seal <data dir>/<legacy store>

`run_offline.py` also refuses a query store whose `source_sha256` is not the `--queries` file's, or that
lacks a related query: re-embed the queries.

Entries. A journal entry often runs over several pages; Immich keeps their order in each page's local time
(the pages of one entry are close in time; the gap that starts a new entry is set
with `--max-gap-seconds`). `export-order` writes id and local time of every page with
text (one read-only SELECT); `group` sorts the pages by (time, id) and starts a new entry wherever a page is more
than `--max-gap-seconds` after the page before it (a gap equal to the cut stays in the entry; the cut must be a
finite number, zero or more). An entry's id is the id of its first page. `--pages` only reports: it adds to the
output the ids present on one side only (`not_in_pages`, `pages_without_order`) and prints their counts, so a
page file exported earlier can be compared with the current order. It never changes the grouping: every page of
the order file is grouped, whether or not `--pages` holds it, so such a page can open an entry and give it its
id. `--out` may not be one of the input files. It prints counts only, including how many gaps sit close to the
cut on either side:

    python3 entries.py export-order --out <data dir>/page-order.jsonl
    python3 entries.py group --order <data dir>/page-order.jsonl --out <data dir>/entries.json \
        [--max-gap-seconds 600] [--pages <data dir>/pages.jsonl]

Entry spans. A page often holds the end of one entry and the start of the next, so an entry is a span of
lines, not a set of whole pages. `spans` takes the page order, the page text (only to count lines: a page's lines
are its text split on `\n`, numbered from 1) and a starts file `{"starts": {page id: [[line, "d"|"n"], ...]}}`
that lists, for every ordered page, the lines on which an entry starts (`d`: with a written date, `n`: without;
line numbers rise within a page). A span opens on every start line and runs to the line before the next span
opens, across page breaks; lines above a page's first start belong to the span open from the pages before.
`--breaks {"breaks": [page id, ...]}` names pages that do not follow on from the page before them (a page is
missing or out of order): the open span ends there, and unless that page starts with a mark on line 1 a span of
kind `orphan` opens on its line 1 (its real start is not on these pages). The first page opens a span of kind
`open` in the same way. Pages are taken in the order `group` uses, by (time, id) from the order file, not in
the order of its rows; "the page before" always means the page before in that order, and a break must be one of
the ordered pages. A page id may appear only once in the starts file. Every line of every page lies in exactly
one span. The output holds positions only
(`{"id": "<page>:<line>", "kind", "parts": [{"page", "from", "to"}]}`, lines inclusive); `span_text` in
`entries.py` joins a span's lines and stops if a span does not fit the text it is given. `--out` may not be one
of the inputs, under any spelling of their paths. It prints counts only:

    python3 entries.py spans --order <data dir>/page-order.jsonl --pages <data dir>/pages.jsonl \
        --starts <data dir>/starts.json [--breaks <data dir>/breaks.json] --out <data dir>/spans.json

Topic rules. Whether a page belongs to a find-all topic is often a matter of judgement (does a plan
that was dropped count? a dream?), so the rulings are kept as a standing rule set that every batch of pages is
labelled with. `rules.py build` makes it from two private files. The rulings file holds, per topic id (`t01`,
`t02L`), `{"complete": true, "rows": [{"row": 1, "description", "owner_words_in_short"}]}`: the kinds of
borderline text that has a ruling. The topics file holds `decided_by`, `ruled`, `source`, `plain` (what the
role `plain` means), `principles` and `topics`: `[{"id", "title", "rule", "needs", "place", "roles"}]`, where
`place` (`{"1": "planned", ...}`, keyed by row number) sends every ruled row to one of the roles defined in
`roles` or to `not-counted`, `entry` (decided from the whole entry) or `owner` (checked by hand), and
`roles` is `{code: {"kind": "counts"|"sub-element", "label"}}`. The build adds the role `plain` (the rule is met
directly) to every topic as its first role; `plain` cannot be defined in `roles` and no row can be placed under
it. The build stops unless `complete` is `true`, the rows placed are exactly the rows ruled, the roles used are
exactly the roles defined, and the topics ruled are exactly the topics in the table, so no ruling is lost or
invented. A label is `<topic>.<role>`, with `?` after it when the judge cannot tell (`parse_label`); `needs`
names a topic whose label must sit on the same part. `render` gives the rule set as text for a judge.

Rules by date: `date_rulings` in the rulings file
(`[{"topic", "before": "YYYY-MM-DD", "effect": "another-person", "ruled", "description", "owner_words_in_short"}]`)
say that on pages dated before a day the topic's name means someone else. They go under their topic as `by_date`,
are left out of `render`, and are applied to the judged labels afterwards by `apply_dates(labels, page date,
rules)`, which sets aside that topic and every topic that needs it; the page date is `YYYY-MM-DD`, alone or
followed by `THH:MM:SS` and an optional fraction, as `export-order` writes it. `check` validates a rule set; with
both sources it also fails unless the file is, as JSON, exactly what they build. An existing rule set is
replaced only with `--replace` and a new version; without `--replace` an existing file is never written over,
also when it appears while the build runs. Neither command prints rule text (`render`, under Judging in
batches, prints it for a judge):

    python3 rules.py build --rulings <data dir>/rulings.json --topics <data dir>/topics.json \
        --version <new version> --out <data dir>/topic-rules.json [--replace]
    python3 rules.py check --rules <data dir>/topic-rules.json \
        [--rulings <data dir>/rulings.json --topics <data dir>/topics.json]

Merging readers. `labels.py` holds the rules that turn several readers' labels for one segment
(`{topic: (role, unsure)}` each) into the label that is kept. `merge_segment` takes two or three main readers: a
label is kept when at least two give it; its role is the one two of them chose (`None`, with all roles listed,
when no role has two votes); it is unsure when at least half of its votes are; a label only one reader gave is
dropped. `add_extra` takes readers of another kind (another model): they never settle or change a label; a
label that every one of at least two extra readers gives, and the kept set lacks, is added as unsure and marked
`"source": "extra"`, so it goes to review; a topic that needs another topic (`needs`) is added only when that
topic is kept or added with it. Role codes are those of `rules.py`. These functions read and write no files; the
command lines `agree` and `merge` are under Judging in batches.

Place mentions. For the lists a find-all question really asks for (where the author lived, and when),
labelled entries are read once more and each mention of a place is recorded on one line, `mentions.py`:
`<segment>: <relation>[?] | <place> | <in> | <level> | <when> | <with>`, or `<segment>: -` for none. The
relations (`lives`, `moved-in`, `moved-out`, `plans`, `considers`, `stays`, `lived`, `household`, `detail`,
`address`) and levels (`city`, `area`, `home`, `room`) are listed in the module. `parse_lines` checks a reader's
lines for a part (every segment answered, six fields, known codes) and reports every problem at once;
`place_key` and `distinct_places` reduce place names for joining the same place written in different ways. The
module reads and writes no files.

Places and timeline. `places.py` joins and orders the mentions. A joiner groups the distinct place names
(`mentions.distinct_places`, numbered from 1), one group per line: `<numbers> | <name> | <level> | <name of the
group it lies in, or ->`; `parse_groups` checks that every number is in exactly one group, names are unique,
and a parent is a larger place with no circles. `timeline(mentions, groups, "city"|"home")` takes mentions
that carry `date`, `page`, `unsure`, `relation` and the name of their group, counts a room for its home and a
home for its town, and returns the stays: runs of consecutive evidence (`lives`, `moved-in`, `address`) of one
place, each with first and last date, how many mentions and how many unsure, its pages, `workup_from` (the
first plan or thought of living there since the stay before began), `moved_in` and `moved_out` dates. A
reported move out of the place itself ends the stay, so coming back starts a new one; a move between two homes
of one town is no move of town; a move-out goes to the latest stay of that place that began on or before that
day. A stay's dates are the first and last evidence, not the day of the move. `others` lists temporary stays,
towns only planned or weighed, and towns the author only looks back on or left. Every date is checked. The
functions read and write no files; the command lines `list`, `groups` and `table` are under Judging in batches.

Answer key and find-all scores. `answer_key.py` turns judged topic labels into a queries file that
`run_offline.py`, `compare_runs.py` and `summarize_runs.py` read. A query's id is the topic id of its labels.
Per query and page of `--pool` (the pages the runs rank): `relevant` when any part of the page has a sure label
for the topic, `judged_partial` when it has only unsure labels, `judged_not` when the page was read and has
none (a label set aside by a rule counts as none), otherwise unjudged; `irrelevant` stays empty. The labels
file must list every segment read (`read`), so a page never read stays unjudged. The cap of every query is
the pool size; for `rrf` also give `--depth` of at least the pool size, or fusion ranks only the top of each part
and the run returns fewer pages. `--wording` picks the original wording (`original`) or the
search-shaped one (`simplified`):

    python3 answer_key.py --queries <data dir>/queries.json --labels <data dir>/final.json \
        --pool <data dir>/pool.jsonl --out <data dir>/answer-key.json [--wording original|simplified]

`findall.py` scores find-all queries in one or more runs made from that key: per query R (relevant pages),
recall at R, recall at each `--depths`, average precision, the depth at which 50%, 80%, 90% and 100% of the
relevant pages are found, and partial pages in the top R; then the mean. Recall past the end of a list is
known only when the run returned all its candidates (`candidate_count`). The key, not the run, gives each
query's category. It refuses a run made from another key file unless `--allow-mismatch`, a run that misses a
query or holds one twice, and malformed rankings:

    python3 findall.py <runs dir>/<run A>.json [<run B>.json ...] --queries <data dir>/answer-key.json \
        [--depths 100,250,500,1000]

Tests (synthetic text only):

    python3 -m unittest -v

Later batches of pages. Judging is done once per page and kept. After a new export (pages added, edited or
re-dated), `changes.py` says what has to be read again; it handles ids only. `pages_to_read(old_order, new_order,
old_text, new_text)` gives the `new` pages, the `changed` pages (text differs), the pages `after` them (their
page before is new, changed or another page than it was, and whether an entry starts at the top of a page
depends on the page before it), the pages that are `gone`, and `read`: all of these in the new order.
`runs(pages, order)` cuts a set of pages into stretches that follow each other, so a reader gets each stretch
with the end of the page before it. `carried_spans(old_spans, new_spans, read)` names the spans whose labels
still stand: same id, kind and parts as before, and no page that is read again.

Settling entry starts. Readers mark, per page, the lines on which an entry starts (`[[line, "d"|"n"], ...]`).
`starts.py` holds the rules, on ids and line numbers only. `settle({page: [read, read(, read)]})` returns the
settled starts and the pages still open: two reads with the same lines settle a page (dated when either read says
so); two reads that differ leave it open for a third; three reads are settled by `vote`: a line two readers
mark is a start; of the marks left, the line with the most readers within one line of it is a start when that
is at least two readers (the lowest such line first); a mark still left one line from a start counts as its
reader's vote for it; a start is dated when at least half of its votes say so. The order of the readers does
not change the result. `breaks(answers_a, answers_b, order)` names the pages both transition readers answered `G` (the
page does not follow on from the page before it). `update(old_starts, old_breaks, new_starts, new_breaks, order)`
gives the starts and breaks of every ordered page after a later batch: pages read again take the new result,
the others keep what they had. Its two parts are the `--starts` and `--breaks` inputs of `entries.py spans`.

Judging in batches. Several readers (people or model agents) judge the same items, each in a pass of their own,
without seeing each other's answers; two passes, and a third where they differ, are combined by the rules above.
`batches.py` runs the reading. Page text, the readers' instructions and every answer stay in the data folder:
every command prints numbers only, except `view`, which prints one part for the reader who answers it (never copy
it anywhere), and `places.py list`, `rules.py render` and `borderline.py list`, the joiner's, the judge's and the
sorter's own reading.

An item is one thing a reader answers. An items file is `{"items": [...], "headings": {group: text}}`, an item
`{"id", "page", "from", "to", "group", "answer", "note", "class"}`: `id` is what the answer is stored under (a
page id, `<span id>|<page id>`, `<query id>|<page id>`); `page` the page shown, `from`/`to` only those lines of it;
items of one `group` (a run of pages, an entry, a query) stand next to each other and its heading is printed
above them; `"answer": false` marks an item shown only as context (it gets no number, and every group holds an
item to answer); `note` is printed with the item, `class` (a code) is what `tally` counts by. An ids file is
`{"ids": [...]}`. Three commands make items files:

    python3 batches.py page-items --pages <data dir>/pages.jsonl --order <data dir>/page-order.jsonl \
        [--sort order|date] [--ids <ids.json> ...] [--sample <ids.json> N --seed S] [--runs] --out <items.json>
    python3 batches.py span-items --spans <data dir>/spans.json [--skip <labels or carried.json> --rules <rules>] \
        [--only <span ids.json>] --out <items.json>
    python3 batches.py topic-items --spans ... --pages ... --labels <final.json> --topic <id> [--whole-chars 14500] \
        [--answered <pass> ...] --out <items.json>

`page-items` takes every page (in stored order, or by date with `--sort date`), or the union of the ids files, and
with `--sample` draws N more pages of an ids file that are not chosen yet (fixed by `--seed`); `--runs` makes pages
that follow each other in the order one group. `span-items` gives the segments of entry spans (the lines of one
page inside one span), one group per span, leaving out spans whose every segment `--skip` lists as read under the
same rule version. `topic-items` gives the segments that carry a topic label and were not answered in the
`--answered` passes, with the rest of their entry as context: the whole entry up to `--whole-chars` characters,
else its first segment and the neighbours of each labelled segment.

A pass is a folder: `batches.json` from `build` and `answers/` from `put`. `build` cuts the items into parts and
batches of `--batch-parts` parts, named `<prefix>01`, .... `--max-chars` counts every character `view` prints for
the items of a part (group headings, item headers, line numbers, the text and the context around it, line breaks
included), not the reader's instructions nor the lines that open and close the part. The cut is greedy and never
looks ahead: a group goes whole into the current part when the part with it fits, else it starts a new part and
goes into it whole when it fits there; a group that does not fit a part is cut into units (an item to answer with
the context items after it), each going into the current part when the part with it fits, else into a new part.
So every part has an item to answer, and a part goes over `--max-chars` (the first part: `--first-part-chars`,
when given) only when one unit alone does; `build` prints how many parts do: with `--first-part-chars`, the first
part against it and the other parts against `--max-chars`, separately. `--group-starts-part` starts a new part at every group,
`--group-in-one-batch` keeps the parts of a cut group in one batch. A second pass over the same items gets other
batch edges with `--first-batch-parts` (and other part edges with `--first-part-chars`); `--shuffle-seed` (with
`--shuffle-groups`) shuffles the items so their position tells the reader nothing. What `view` shows is fixed
here: `--before-chars N` or `--before-page` (the end, or all, of the page before an item, unless the item before
it is that page), `--after-chars N`, `--line-numbers` (the page's own line numbers). A pass is built once; `view`
and `put` refuse a pages file, and `view` an order file, other than the one the pass was built from. Every
command that writes refuses an output that is one of its inputs, a file of a pass it reads or inside such a pass,
or the same file as its other output; and no writer of this folder writes what belongs to a pass (its
`batches.json` and everything under its `answers/`), except `put` into its own pass. Other files in or below a
pass folder are written as anywhere else. A command that settles or compares readers (`compare`, `starts.py settle`
and `update`, `labels.py agree` and `merge`, `pooled.py merge`) refuses one pass given twice and passes built from
different pages files:

    python3 batches.py build --items <items.json> --pages ... [--order ...] --pass <data dir>/<pass> --prefix A \
        --format choice|labels|starts|mentions [--choices C,S,G --flags m --unsure --with-types] \
        [--codes <codes.json> | --rules <rules>] [--max-chars 14500] [--batch-parts 10] [--first-batch-parts 5] \
        [--first-part-chars N] [--group-starts-part] [--group-in-one-batch] [--before-chars N | --before-page] \
        [--after-chars N] [--line-numbers] [--shuffle-seed S [--shuffle-groups]]
    python3 batches.py view --pass ... --pages ... [--order ...] [--instructions <text file>] [--rules ...] \
        [--types ...] [--format-help] BATCH PART|--info
    python3 batches.py put --pass ... --pages ... [--rules ...] [--types ...] [--replace] BATCH PART < answers
    python3 batches.py status --pass ... [BATCH ...]

A reader answers the numbered items of a part one line each, `<number>: <answer>`, every number once; `put` checks
the whole part and stores nothing unless every line is right, listing every problem (`answers.py`). The formats:
`choice` (one code of `--choices`, then any `--flags`; `?` after the code with `--unsure`; with `--with-types` also
the letters of a types file), `labels` (`-` or labels, each with `?` when unsure: codes of `--codes`
`{"codes": [...], "needs": {code: code}}`, or `<topic>.<role>` of the rule set; a label that needs another stands
only with it), `starts` (`-` or `7d 22n`: lines of the whole page that rise and are not blank) and `mentions`
(`mentions.py`). A stored part is overwritten only with `--replace`.

    python3 batches.py compare --a <pass> --b <pass> [--ids <ids.json>] [--partial] [--out <confirmed.json>]
    python3 batches.py tally --pass <pass> [--partial]

`compare` takes two passes of choice answers: same answers, Cohen's kappa, a table of A's answers against B's, and
with `--out` what both answered alike (`confirmed`, with the flags both gave) and the items where they differ
(`ids`). `tally` counts the answers of a pass by item class.

Entry starts. Two passes of the pages in stored order (format `starts`, `--before-chars`, `--line-numbers`) and two
transition passes (format `choice`, one code per page for how it follows the page before; a break is `G`).
`settle` settles the pages both readers marked alike and writes the others as items for a third reader; with
`--c`, the third read of exactly those pages, every page is settled (`starts.settle`); the settled file names the
pages file the marks were made on (its sha256), and the page order when the passes used one. `update` refuses
other pages, transitions read (or starts marked) in another page order than `--order`, and a settled start on a
blank line, and writes the
`--starts` and `--breaks` files of `entries.py spans`: the settled pages take their new starts and are a break when
both transition readers (who read exactly these pages) say so; the other pages keep `--old-starts` and
`--old-breaks`. `entries.py transitions` checks the time-gap grouping against a transition pass: the step to a page
is inside an entry or at a boundary, `--expect` gives the answer each should get; the pass must have been built in
the page order the entries were grouped from:

    python3 starts.py settle --a <pass> --b <pass> [--c <pass>] --out <settled.json> [--items-out <items.json>]
    python3 starts.py update --settled <settled.json> --trans-a <pass> --trans-b <pass> --order ... --pages ... \
        [--old-starts <starts.json> --old-breaks <breaks.json>] --starts-out <starts.json> --breaks-out <breaks.json>
    python3 entries.py transitions --entries <entries.json> --pass <pass> --expect inside=C,boundary=S \
        [--partial] [--out <differ.json>]

Topic labels. Two passes of `span-items` (format `labels --rules`, `--group-in-one-batch`; the judge reads the rule
set once with `rules.py render`, with a line per topic on how its person is written). `agree` reports, per topic,
the states `agreed`, `role-split`, `unsure`, `one-only` and `one-unsure` and Cohen's kappa of giving the label (any,
and sure only); `--items-out --select one-pass --whole-groups` writes the whole entries holding a label one pass
gave alone, for a third pass. `merge` settles every segment of the spans (`merge_segment` over A and B, and C where
it read; `add_extra` for passes by readers of another kind on the segments they all read; then the rules by
date, whose labels go to `set_aside` with the reason) and writes the labels file `answer_key.py` reads. It
refuses a pass whose item of a segment shows other lines than the spans hold:

    python3 rules.py render --rules <rules> [--names <names.json>]
    python3 labels.py agree --a <pass> --b <pass> [--rules <rules>] [--partial] [--out <agree.json>] \
        [--items-out <items.json> --select one-pass|not-agreed [--topic <id>] [--whole-groups]]
    python3 labels.py merge --spans ... --rules ... --order ... --a <pass> --b <pass> [--c <pass>] \
        [--extra <pass> ...] [--carried <carried.json> --old <final.json>] --out <final.json>

Later batches. `changes.py to-read` writes the pages to read again as an ids file (`page-items --ids --runs` makes
each stretch of them a group, `build --group-starts-part --before-chars N` shows each stretch with the end of the
page before it, and `starts.py update` keeps the starts of the other pages). `changes.py carry` writes the segments whose labels still stand (`carried_spans`, every segment read before,
same rule version); `span-items --skip` leaves them out and `labels.py merge --carried --old` keeps the labels
readers settled on them, kept or set aside, and applies the rules by date to them again from the current page
dates, so a corrected date is never overruled by an earlier decision:

    python3 changes.py to-read --old-order ... --new-order ... --old-pages ... --new-pages ... --out <read.json>
    python3 changes.py carry --old-order ... --new-order ... --old-pages ... --new-pages ... --old-spans ... \
        --new-spans ... --old-labels <final.json> --rules <rules> --out <carried.json>

Borderline types. To learn what the readers disagree about, `labels.py agree --select not-agreed --topic <id>`
writes the disputed items of one topic, each with the class `one-sure` or `unsure-only`; a pass over them (format
`choice --with-types`, with a few fixed answers) lets the reader sort each item
into a type of borderline case, which the reader adds with `borderline.py add` when the first item of its kind
comes up (letters a, b, ...; a description is neutral: lower-case letters and , ; ( ) / ' - only, 15 to 160
characters, no word of a name in `--names`, at most `--max-types`). `batches.py tally` counts the answers by class;
the types become rows to rule on (`rules.py`):

    python3 borderline.py add --types <types.json> --names <names.json> [--allow word,word] [--max-types 12] "<description>"
    python3 borderline.py list --types <types.json>

Places, from the reading. A pass of `topic-items` for a topic about places (format `mentions`;
`view --format-help` prints the format). `places.py list` numbers the distinct places for the joiner (it prints
place names: the joiner's own list), `groups` checks and saves the joiner's group lines (`parse_groups`) with the
places they were made for, and `table` writes the tables to a private file (towns and homes once each and run by
run, temporary stays, towns only planned or weighed, towns only looked back on; dates written out,
`--link-format` with `%s` links each to its page); it refuses groups made for other places than the mentions name.
Mentions follow one order everywhere (sorting, stays, move-outs): date, page order (`pos`), the first line of their
segment (`line`), segment id, then their place in the reader's answer (`n`), never the page ids or the order of the
passes:

    python3 places.py list --mentions <pass> [--mentions <pass> ...] --order ...
    python3 places.py groups --mentions ... --order ... --out <groups.json> [--replace] < group lines
    python3 places.py table --mentions ... --order ... --groups <groups.json> --out <places.md> [--link-format URL]

Pooled judging of single-answer queries. For queries that ask for one event, and queries with no answer, `pool`
takes per query the first `--depth` pages of every pooling run (a list shorter than the depth is refused unless
`--allow-short`, for a word ranking), `items` makes the (query, page) pairs, grouped by query under its wording,
for two passes (format `choice --choices y,p,n --unsure`, `--group-starts-part`, other `--shuffle-seed` values and
`--shuffle-groups`). `merge` settles a pair when two readers give the same answer and not both add `?`, else
`unsure`, and writes the pairs where A and B differ as items for a third pass; it refuses third answers to
pairs where A and B agree, a pass whose item of a pair shows another page or only some of its lines, and passes
that showed a pair under another query or the query under another wording. `pool` refuses a run that holds a query twice, `key` and `confirm` a `--final` file
without settled labels, or with labels settled on another wording of a query than the queries file gives now
(`merge` records the heading the readers saw). `key` writes the queries file the
runs read (relevant = yes, judged_partial = part or unsure, judged_not = no; without `--final` every set is empty,
for the pooling runs), `confirm` the pages settled per query for a final check, and `summarize_runs.py --by-category`
one row per run and category (queries, with relevant pages, at rank 3 and 10 or better, MRR, top-10 slots by label):

    python3 pooled.py pool --queries <queries.json> --kinds single-event,no-answer --depth 20 [--allow-short] \
        --out <pool.json> <runs dir>/<run>.json ...
    python3 pooled.py items --pool <pool.json> --queries <queries.json> --out <items.json>
    python3 pooled.py merge --pool <pool.json> --a <pass> --b <pass> [--c <pass>] [--partial] \
        [--items-out <items.json>] [--out <final.json>]
    python3 pooled.py key --queries <queries.json> --kinds ... --cap <candidates> [--final <final.json>] \
        [--wording original|simplified] --out <key.json>
    python3 pooled.py confirm --final <final.json> --queries ... --kind single-event --pages ... --order ... \
        [--link-format URL] --out <confirm.json>
    python3 summarize_runs.py <runs dir>/<run>.json ... --queries <key.json> --by-category
