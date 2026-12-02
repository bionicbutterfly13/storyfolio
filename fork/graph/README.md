# Journal graph

People, places, events, groups and things named in the journal, the relations between them, and the topic
judgments, each tied to the pages it was read from. Built by readers that read the pages; queried
by an outside agent (for example Claude Code) through `graph.py`. Standard library only; run from this
directory. Tests: `python3 -m unittest`.

Page text is private. The store (`<data dir>/graph.sqlite`) and the page copy (`<data dir>/pages.jsonl`, from
`../proto/export_pages.py`) live in the private data folder; writing commands refuse a path inside a git work
tree or through a symbolic link. Output names entities and may hold page text: `--out` writes a new file
(mode 600, never over an existing file), and printing into a redirected file inside a git work tree is refused.
Errors give positions, never values. No page text, name or query belongs in this directory or in a commit.

## Building

    python3 graph.py init --store <data dir>/graph.sqlite
    python3 graph.py stale --store <store> --pages <data dir>/pages.jsonl [--list]
    python3 graph.py reader-input --store <store> --pages <pages> <page id> [...] --out <data dir>/in.json
    python3 graph.py ingest --store <store> --pages <pages> <data dir>/records.jsonl [...]
    python3 graph.py unit --store <store> <unit id>
    python3 graph.py prune --store <store> --pages <pages> --confirm-gone <number of gone pages from stale>
    python3 graph.py merge --store <store> <keep id> <drop id>

`stale` lists what to read: pages never read, pages whose text changed or whose date changed, pages no longer
live, and the stored units that cite any of those (`--list` adds each unit's pages, `unit` shows one). After each
import: export the page copy again, run `stale`, read the listed pages and units, `ingest` the records, and
`prune` units whose pages are gone. `prune` needs the number of gone pages and refuses to remove more than 2% of the read pages
without `--allow-large`, so a partial page copy cannot erase the graph. `merge` first writes a copy of the store (`<store>.before-merge-<time>`) to undo a wrong merge.

A page's fingerprint is the sha256 of its text as stored in Immich (UTF-8). A record carries the fingerprint and
the page date the reader saw; ingest refuses it when either has changed since. Entity ids are never reused.
Other names and the kind of an entity come from its readings only, so a name withdrawn by a re-read is gone.

A unit is one page, or the pages of one entry read together (an entry that runs over a page break). Ingesting a
unit again replaces everything that unit gave before. A page belongs to one unit.

## What a reader writes

`reader-input` gives the unit's pages (id, date, text, `text_sha256`; copy id, `text_sha256` and date into
the record) and the roster: every entity already in the
store with its id, type, names and notes. The reader answers with one JSON object per unit (the format is in
`records.py`). Rules for the reader:

- Record every person, place, event, group or thing the text names or clearly refers to, with the name as
  written. `kind` narrows the type where it helps (town, home, room; trip, wedding; band, school).
- `match` an entity of the roster only when the text makes it the same one. A shared name alone is not enough.
  When it may be the same but the text does not settle it, use `maybe` with the candidate ids: the two stay
  apart until someone merges them.
- The author is the ref `author`; do not list the author as an entity.
- Relations: a short verb phrase from the subject to the object (`lives-in`, `sibling-of`, `works-at`,
  `dating`, `broke-up-with`, `attended`, `member-of`, `owns`). Use the same phrase for the same kind of link.
- Dates (`start`, `end`) only when the text gives them, as YYYY, YYYY-MM or YYYY-MM-DD; otherwise put the
  text's words in `when` (for example "last summer"). The page date is known to the store; do not copy it.
- `unsure: true` when the text leaves the fact in doubt. `set_aside` only when a standing rule removes the fact
  (give the rule as the reason).
- `note`: a short description that will help the next reader match this entity (a role, not a quote).
- Topic judgments go in `topics` with the rule set version in `ruleset`.

## Asking

    python3 graph.py entities --store <store> [--type person] [--name <part of a name>]
    python3 graph.py entity --store <store> <id or name>
    python3 graph.py timeline --store <store> <id or name>
    python3 graph.py related --store <store> <id or name>
    python3 graph.py path --store <store> <id or name> <id or name>
    python3 graph.py topic --store <store> <topic> [--sure-only]
    python3 graph.py topics --store <store>
    python3 graph.py context --store <store> --pages <pages> <id or name> [--max-pages 30]
    python3 graph.py page --pages <pages> <page id>
    python3 graph.py search --pages <pages> "<words>" [--limit 20]

An agent answers from the facts (`entity`, `timeline`, `path`, `topic`) and reads the pages behind them
(`context`, `page`) to write the narrative, citing page ids. `search` (word ranking over the page copy) finds
pages for questions the graph does not cover. Facts set aside by a rule are left out unless `--all`; unsure
facts are included and marked.
