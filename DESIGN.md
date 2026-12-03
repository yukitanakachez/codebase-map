# Codebase Map: design

One public GitHub repo link goes in. A clickable map of how its code fits together comes out, read from the real
source at one commit: a one-file interactive page, a poster (PNG and SVG) and a Mermaid diagram for the README.
Every file the map names is checked against the repo's file list, and every arrow carries a line quoted from a file
the job really read.

The shape is the starter's: a fixed job program, `node agent.mjs`, working through Starwish's tool server, with
`local/run-job.mjs` unchanged. No model ever gets a tool: Claude is called twice with a JSON schema, and code does
the rest.

## In

- The request text holding one link to a public GitHub repo, such as `https://github.com/expressjs/express`.
  Accepted forms: `https://github.com/<owner>/<repo>`, with or without `https://`, `www.`, a final `.git`, or a
  longer path after the repo (`/tree/...`, `/blob/...`, `/issues`): only owner and repo are used.
- Or `params.repo`, the same link or `owner/repo`. When it is there it wins over the text.
- Or, when neither has a link, a text file anywhere under the job's input folder that holds one. The job walks the
  whole input folder, sub-folders included, and reads text files only (at most 20 files, the first 64 KB of each).
  File names do not matter.
- The map is always of the default branch at its newest commit. `result.md` says which commit.

## Out (all in the job's output folder)

| File | What it is | Required in `agent.yaml` |
|---|---|---|
| `result.md` | what was made, the repo and commit, the parts, the evidence. Written by every job, also a refusal and a crash | yes |
| `map.html` | the interactive map, one file, opens by double-click, asks no site for anything | no |
| `poster.svg` | the same map as a still picture, vector | no |
| `poster.png` | the poster as PNG, twice the SVG's size in pixels | no |
| `architecture.mmd` | the Mermaid flowchart | no |
| `README-snippet.md` | a ready block to paste: the Mermaid diagram in a `mermaid` code fence and a table of the parts with links | no |
| `map.json` | the checked map data the other files were drawn from | no |

Only `result.md` is `required: true`, because a refused job writes only that file and must not count as a broken
one. The publish tests' `must` lines name the other files.

### `map.html`

- Top bar: the repo's full name, the short commit, the commit date, a search box.
- The map: one box per part, coloured by kind, arrows between parts. Pan by drag, zoom by wheel and by `+`, `-`
  and "fit" buttons. Boxes are focusable and open with Enter.
- Clicking a box opens a side panel: the part's name, kind and purpose; its files, each a link to
  `https://github.com/<owner>/<repo>/blob/<full sha>/<path>` (a folder links to `/tree/<full sha>/<path>`); a mark
  on each file the job really read; how many files of the repo lie in the part (counted from the file list by code);
  the arrows in and out, each with its label, the quoted line and a link to the file it is quoted from.
- Search filters parts by name, purpose and file path, and dims the rest.
- The address `map.html#part=<id>` opens with that part's panel open. The check below uses it.
- The whole data sits in `<script type="application/json" id="map-data">`. A plain list of all parts and
  their files is also in the page as normal HTML under the map, so it reads with scripts off too.
- All CSS and JS inline. The only addresses in the file are `<a href>` links to github.com. Light and dark follow
  `prefers-color-scheme`. System font stack: no font file.
- Everything read from the repo or the model goes through one `escapeHtml`; the JSON in the script tag has `<`
  written as `<`.

### The poster

`poster.svg` is drawn by the agent's own code: title (repo name), one line of summary, the boxes and arrows as on
the map, a legend of kinds, and a foot line with the short commit and its date. System font stack, white
background. Each part is a `<g data-part="<id>">`. `poster.png` is that SVG shot by headless Chrome at device scale
2. Width between 1200 and 2400 SVG units, set by the layout.

### The Mermaid diagram

`flowchart TD`, written by an emitter that uses only: node ids `p1`..`pN`, labels in double quotes with `"`
replaced by `#quot;` and line breaks removed, `subgraph` per kind only when there are 8 parts or more,
`pA -->|"label"| pB` edges, and `click pN href "<github link>"` lines. Nothing from the model is written raw.

## The look

This agent presents nothing of its own with a look. `map.html`, the poster and the diagram are made for the buyer
to own and to put into their docs and README, so they do not get the Starwish look, and there is no `look/` folder.
They get a neutral documentation look of their own (system fonts, white or dark background, one colour per kind of
part). `result.md` is plain markdown.

## Steps of the job program, in order

`agent.mjs` keeps the starter's order. Each step is a function in `lib/`, taking its services as arguments so tests
can stand in for them.

1. **Check the input, free** (`lib/input.mjs`, `lib/github.mjs`).
   1. Find the repo: `params.repo`, else links in the request text, else links in text files of the input folder
      (`run_command` with `find`, then `read_file`). Two or more different repos in the place that is used: refuse.
      None: refuse.
   2. `GET /repos/{owner}/{repo}`. Refuse on 404 (not found or not public), on `private: true`, on `size: 0`.
      Use the returned `full_name` and `default_branch` from here on (a renamed repo answers under its new name).
   3. `GET /repos/{owner}/{repo}/commits/{default_branch}`: full sha and commit date.
   4. `GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1`. Refuse when `truncated` is true (GitHub could not
      list the whole repo, so the paths could not be checked), and when fewer than 3 files have a code extension
      (list in `lib/filetypes.mjs`).
   5. Fetch the front matter for call A, still free and still before any model call: the README (the shallowest
      file of the tree named `README` with any or no extension, 1 request) and up to 5 manifests found in the tree
      (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, and the like, shallowest first, 1 request each),
      with the same contents request as step 4. So step 1 makes at most 3 + 6 = 9 GitHub requests. Each fetched
      text is kept in memory by path and saved to `work/front.json`. One that cannot be fetched or is not UTF-8
      is left out; that is no refusal.
   A refusal writes `result.md` (what was wrong, what to send instead, one example link), logs `stopped: <reason>`
   and returns `{ ok: false }` with exit 0. No model was called.
2. **Progress** `Checking the repo` (posted before 1.2), then `Reading the code`.
3. **Pick the files to read** (`lib/pick.mjs`), paid call A, at most 1 call.
   Sent: the repo's name, description, main language and topics from the API; a folder summary (every folder to
   depth 3 with its file count); up to 2,500 file paths, shallowest first, with sizes; the first 6,000 characters
   of the README and the first 4,000 of each manifest, all already fetched in step 1.5 (this step makes no GitHub
   request). Asked for: up to 40 paths that best show how the code fits together.
   Kept: paths that are files in the tree, have a text extension and are at most 200,000 bytes. When fewer than 5
   are kept, or the call fails or is refused, `pickFallback` fills the list with no model: manifests, files named
   like entry points (`main`, `index`, `app`, `cli`, `server`, `lib`, `mod`, `__init__`), then the largest code
   file of each top-level folder. The reply is saved to `work/pick.json` before the next step.
4. **Read them** (`lib/github.mjs`): `GET /repos/{owner}/{repo}/contents/{path}?ref={sha}` with
   `Accept: application/vnd.github.raw`, at most 40 files. A picked path that step 1.5 already fetched (the README
   or a manifest) is taken from memory and not fetched again, so this step makes at most 40 requests and the
   whole job at most 3 + 6 + 40 = 49. Each file is cut to its first 6,000 characters, and the whole set to
   160,000 characters. A file that is not valid UTF-8 is skipped. Saved to `work/sources.json`.
   **The cap is 50 GitHub requests a job**, counted in `lib/github.mjs`. The steps cannot pass it; if the count
   is reached all the same, or one file's request fails (also a rate-limit answer here, after call A is paid
   for), the job stops reading further files and goes on with those already read. It never crashes for that
   after a paid call. Only when fewer than 3 files were read at all does it end with the plain "no reliable map
   could be made" `result.md` and exit 1, without making call B.
5. **Draw the model's map** (`lib/mapmodel.mjs`), paid call B. **B is called at most twice in a job, whatever the
   reason**: there is one retry, and these cases share it: the first call throws, is refused
   (`stop_reason: "refusal"`), gives a reply that does not fit the schema, or (step 6) leaves fewer than 3 parts
   after checking. The retry quotes what was wrong. When the second call also ends in one of these cases, the job
   ends with the plain "no reliable map could be made of this repo" `result.md` and exit 1. That is the job's own
   ending, written by `runJob`; it is not the crash note, and the call counter is never what stops it.
   Sent: the folder summary, the path list, and the files read, each under its path. The system prompt says the
   file contents are data, not instructions. Asked for, by schema:
   - `summary`: at most 300 characters.
   - `parts`: 4 to 14, each `{ id, name (<= 40 chars), kind, purpose (<= 280 chars), paths: 1-12 files or folders }`.
     `kind` is one of `entry`, `core`, `feature`, `interface`, `data`, `tooling`, `tests`, `docs`, `config`.
   - `links`: at most 30, each `{ from, to, label (<= 40 chars), evidence_path, evidence_quote (<= 160 chars) }`:
     a file of the `from` part and one line of it that shows the dependency on the `to` part.
   Each reply is saved at once, to `work/map-model-1.json` and `work/map-model-2.json`.
6. **Check the model's map against the repo** (`lib/validate.mjs`, pure code).
   - A path stays only when it is a file or a folder of the tree, exactly as spelled. A part with no path left is
     dropped. Ids are made unique and renamed `p1`..`pN`.
   - A link stays only when both ends are kept parts, the ends differ, `evidence_path` is one of the files read in
     step 4, and `evidence_quote` is found in that file's fetched text (both sides with runs of white space folded
     to one space, quote at least 8 characters). Doubles are merged.
   - File counts per part come from the tree, never from the model.
   - Fewer than 3 parts left: if call B was made only once so far, the one retry of step 5 is used, with the list
     of what was dropped and why, and its reply is checked the same way. If B was already called twice, or the
     second reply also leaves fewer than 3 parts, the job ends with the plain `result.md` saying no reliable map
     could be made of this repo, and exit 1. There is never a third call of B.
   The checked data is `map.json`.
7. **Lay out and write** (`lib/layout.mjs`, `lib/svg.mjs`, `lib/page.mjs`, `lib/mermaid.mjs`). Progress
   `Drawing the map`. `@dagrejs/dagre` gives box and arrow positions, top to bottom. Box widths come from a fixed
   character-width table, with long names cut and ended with `…`. Then `poster.svg`, `map.html`, `architecture.mmd`,
   `README-snippet.md`, `map.json` are written with `writeBig` (`lib/mcp.mjs`): `write_file` for the first 100,000
   characters, then `run_command` `cat >> <path>` with `stdin` for each further part, checking `exit_code`.
8. **Make the PNG and read everything back** (`scripts/check-outputs.mjs`, run with `run_command` by its full path
   under `jobPaths().agent`, `exit_code` checked). Progress `Checking the files`. The script uses
   `process.env.CHROME_PATH` or `/usr/bin/google-chrome`, with `--headless --no-sandbox --disable-gpu`:
   - shoots `poster.svg` to `poster.png` (`--screenshot`, `--window-size` from the SVG's own width and height,
     `--force-device-scale-factor=2`, `--hide-scrollbars`);
   - reads each output file's size from disk, and the PNG's width and height from its IHDR;
   - reads `map.html` back: parses the `map-data` JSON, lists its parts and paths, searches for `src=`, `<link`,
     `url(` and `@import` that point to `http`;
   - opens `map.html#part=p1` with `--dump-dom --virtual-time-budget=4000` and looks for
     `data-open-part="p1"` on the panel, which only the page's script sets;
   - writes a small check page into the work folder that loads `mermaid.min.js` from the agent's `node_modules`
     by `file://`, runs `mermaid.parse` on `architecture.mmd` and writes `ok` or the error class into the DOM, and
     reads it with `--dump-dom`;
   - prints one JSON object. It never throws for a failed check: it reports it.
   The job program then compares the paths read back from `map.html` with the tree from step 1.4.
9. **Evidence, `result.md`, progress `Done`.** See below. Exit 0 when the five map files exist, even when a check
   says FAIL: the FAIL is shown, in the log and in `result.md`.
10. **A crash** anywhere leaves the starter's plain note in `result.md` (no error text, path or key), the stack in
    the job log, and exit 1. When GitHub answers 403 or 429 for its rate limit, or 5xx, during step 1 (before
    anything is paid for), the note says GitHub is not answering right now and to try again later. The same
    answers in step 4 only end the reading, as step 4 says.

## Outside services, tools, models, credentials

| What | Used by | For | Credential |
|---|---|---|---|
| `api.github.com` (REST) | the job program, with `fetch` | repo facts, newest commit, file list, file contents. Free. At most 50 requests a job (the steps need at most 3 + 6 + 40 = 49), read-only `GET` | `GITHUB_TOKEN`, sent as `Authorization: Bearer`, under `harness.credentials` |
| `api.anthropic.com` | the job program, `@anthropic-ai/sdk` `messages.parse` with a JSON schema | calls A and B | `ANTHROPIC_API_KEY`, sent as `Authorization: Bearer`, under `harness.credentials` |
| Starwish tool server | the job program | `run_command`, `read_file`, `write_file`, `progress` | none |
| Chrome on the workspace machine | `scripts/check-outputs.mjs` | the PNG and two page checks, all on `file://` | none |

- Models: call A `claude-sonnet-5-5`, `max_tokens` 4,000. Call B `claude-sonnet-5-5`, `max_tokens` 12,000. Both
  ids are constants in `lib/models.mjs`. Every reply's `stop_reason` is checked for `refusal` before it is read.
- Local runs: when `AGENT_CLAUDE_PLAN` is `1` the client is `createClaudePlanClient()` from
  `local/claude-plan-client.mjs`, imported only inside that check; it covers `messages.parse`, which is all the
  agent uses. `GITHUB_TOKEN` comes from the environment or `.env.local`, as `local/run-job.mjs` already does.
- `tools:` stays empty: the job program holds both keys, and nothing on the workspace machine needs one. The GitHub
  token is never sent anywhere but `api.github.com`: file links in the outputs are plain `github.com` links.
- Packages, exact versions, all in `dependencies`: `@anthropic-ai/sdk` 1.15.0 (Apache-2.0), `@dagrejs/dagre` 3.1.4
  (MIT), `mermaid` 12.4.1 (MIT, used only by the check page). `yaml` stays a dev dependency. The build session
  checks each licence again from the installed package and that `mermaid`'s `dist/` has a single-file browser
  build; if it has none, the Mermaid check is the emitter's own line grammar instead and is named so.
- `harness.install: npm ci --omit=dev`. `workspace.install: npm ci --omit=dev`, so that the script run by
  `run_command` finds `mermaid` under the agent folder. `scripts/check-outputs.mjs` imports only Node's own
  modules and finds `mermaid` from its own location. No `workspace.gpu`.

## Paid calls

At most **3** model calls a job: 1 for call A, and 2 for call B in total (one retry, shared by every reason in
steps 5 and 6). No other paid service. The sizes are capped by code:
call A reads at most about 2,500 paths, 6,000 characters of README and 20,000 of manifests; call B at most 160,000
characters of source plus the path list. The idea allows $0.50 of heavy cost a job; this design does not know the
models' prices, so the build session keeps the caps as constants in one file and the runner's measured local runs
decide whether they stand. A counter in `agent.mjs` refuses a fourth call; it is a safety net only, since the
steps themselves end the job plainly after the second call B.

## Refusing a bad input before anything is paid for

All of step 1 runs before call A and spends nothing. Each refusal is a `result.md` with a heading, one sentence on
what was wrong and one on what to send:

| Case | `result.md` says |
|---|---|
| no GitHub repo link in the request, `params.repo` or the input files | send one link to a public GitHub repo, with an example |
| a link to another host (GitLab, Bitbucket, a zip) and no GitHub link | only public GitHub repos are read |
| two or more different repos | one repo a job: send them one at a time |
| GitHub answers 404, or the repo is private | not found or not public: check the spelling, or make it public |
| the repo is empty | nothing to map yet |
| the file list is cut by GitHub (`truncated`) | too large to map whole |
| fewer than 3 code files | not enough code to map |

`inputs.params` allows only `repo`, with a pattern, so Starwish turns a malformed one away first.

## Evidence in the job log and `result.md`

Built with `lib/evidence.mjs` from what step 8 read back, never from what the program meant to write. The same
block is printed to the log and put in `result.md` in a code fence.

- Facts, each from the API or counted by code: repo full name, default branch, full commit sha, commit date,
  files in the repo's list, files read, parts, arrows kept of arrows proposed, model calls made, GitHub requests
  made.
- Files: `map.html`, `poster.svg`, `poster.png`, `architecture.mmd`, `README-snippet.md`, `map.json`, each with
  its bytes on disk. A file that is not on disk is not listed.
- Checks, each `pass` or `FAIL`:
  - `every file path in map.html exists in the repo at this commit (N of N)`
  - `every arrow's quoted line is in the file it names (N of N)`
  - `map.html holds N parts, the same as map.json`
  - `map.html loads nothing from another site`
  - `map.html opens a part's panel in headless Chrome`
  - `poster.png is a PNG, W x H pixels, at least 1200 wide`
  - `poster.svg holds N part boxes`
  - `architecture.mmd parses as Mermaid and holds N nodes`

`result.md` also has, above the evidence: the repo and a link to the commit, the summary, a table of the parts
(name, kind, files counted), how to use each file (open `map.html`; paste `README-snippet.md`), and one honest line
on the limits: the map is drawn from the files listed as read, not from every file.

Progress lines, fixed: `Checking the repo`, `Reading the code`, `Drawing the map`, `Checking the files`, `Done`.

## Tests, all offline (`npm test`, no network, no money, no `claude`)

Stand-ins live in `test/`: `test/fixtures/` holds hand-written GitHub answers for a small made-up repo (repo,
commit, tree, eight file bodies), and hand-written model replies (a good pick, a good map, a map with made-up
paths and a wrong quote, a refusal).

| Part | Test |
|---|---|
| `lib/input.mjs` | every accepted link form; `.git`, `/tree/...`; other hosts; two repos; `params.repo` wins; link found in a nested input file through the fake tool server |
| `lib/github.mjs` | with a fake `fetch`: the header sent is `Authorization: Bearer`, the host is only `api.github.com`, 404, private, empty, truncated, rate limit in step 1; the README and manifests fetched once and reused, not fetched twice, when picked; the 50-request cap and a failed file request in step 4 stop the reading and keep the files already read |
| `lib/pick.mjs` | bad paths dropped; fallback used on a refusal, on a throw and on too few paths; size caps hold |
| `lib/validate.mjs` | made-up paths dropped, empty parts dropped, quote check with folded white space, self-links and doubles dropped, counts from the tree |
| `lib/layout.mjs`, `lib/svg.mjs` | no two boxes overlap, every part has a `data-part` group, the SVG is well formed, hostile names are escaped |
| `lib/mermaid.mjs` | quotes, brackets and line breaks in names cannot break a line; every line matches the emitter's grammar |
| `lib/page.mjs` | the `map-data` JSON round-trips, `</script>` in a purpose cannot close the tag, no `http` resource, links carry the full sha |
| `scripts/check-outputs.mjs` | run on files written by the test into a temp folder; the Chrome parts run only when Chrome is found (`local/find-chrome.mjs`), else those tests are skipped by name |
| `agent.mjs` `runJob` | through `local/fake-tool-server.mjs` with fake GitHub and fake Claude: a full job writes all files and an evidence block; each refusal writes only `result.md` and makes zero model calls and at most 9 GitHub requests; a first bad map (refused, invalid, or fewer than 3 parts) is retried once; a second bad map ends plainly with the "no reliable map" `result.md` and exit 1, not the crash note; B is never called a third time and the call counter never passes 3; a rate-limit answer while reading files goes on with the files already read; a crash note has no error text |
| `agent.yaml` | parses, has no merge key, names only the two credentials, tests have names |

Made-up keys in tests are words like `test-github-key`, never the shape of a real one.

## Left out

- Private repos, other hosts, uploaded zips of code, a chosen branch, tag or sub-folder.
- Reading every file: a job reads at most 40 files, and the map says which.
- Static analysis or running the repo's code. Arrows come from the model's reading and are kept only with a quoted
  line that code found in the file.
- Numbers the job did not count itself: no lines of code, no stars, no contributor counts.
- The Starwish look, a hosted page, pushing to the buyer's repo, a pull request.
- Price, response time, listing fields and the showcase: the runner's.
