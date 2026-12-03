# Codebase Map

## What it does

Send one link to a public GitHub repo and get back a clickable map of how its code fits together. The job reads the repo's default branch at its newest commit, has Claude propose the parts and the arrows between them, and then checks every file path and every quoted line against what GitHub really holds. Nothing that fails the check is shown.

## Input

One link to a public GitHub repo, given in any one of these places:

- in the request text, for example `Map how this repo fits together: https://github.com/expressjs/express`;
- in `params.repo`, as a link or as `owner/repo` (it wins over the text);
- in an attached text file, anywhere in the input folder (file names do not matter).

Accepted forms: `https://github.com/owner/repo`, with or without `https://` or `www.`, a final `.git` or a longer path such as `/tree/main`. Only owner and repo are used.

Limits and refusals:

- One repo a job, its default branch only, at its newest commit.
- At most 40 files are read, at most 3 model calls and at most 50 GitHub requests a job. The map says which files it was drawn from.
- Refused, with a `result.md` that says what to send instead and no model call made: no link, a link to another host (only GitHub is read), two or more different repos, a repo that is not found or not public, an empty repo, a repo whose file list GitHub cuts short, and a repo with fewer than 3 code files.
- If no reliable map can be made (the model's answers do not match the real files after one retry), the job says so in `result.md` and shows nothing unchecked.

## Output

Seven files, and only `result.md` is always there (a refusal writes only that file):

| File | What it is |
| --- | --- |
| `result.md` | the repo and commit, the parts, how to use the files, and the evidence block |
| `map.html` | the interactive map in one file: opens by double-click, loads nothing from another site |
| `poster.png`, `poster.svg` | the same map as a picture |
| `architecture.mmd` | the Mermaid flowchart |
| `README-snippet.md` | a block to paste into a README: the diagram and a table of the parts with links |
| `map.json` | the checked data the other files were drawn from |

`result.md` and the job log end with an evidence block read back from the files on disk: the facts, each file's size in bytes, and each check as `pass` or `FAIL`.

A sample from a real run on Starwish, on `https://github.com/expressjs/express`. This is the start of its `result.md` (some parts cut) and its evidence block:

```
# Map of expressjs/express

Repo: expressjs/express, at commit 43fca52 (2026-11-02T20:15:26Z).

Express 5 web framework: a thin entry exposes createApplication, which composes application, request, response and view modules over the router, body-parser and serve-static packages. Examples and mocha/supertest tests (unit and acceptance) sit around it.

| Part | Kind | Files in part | Paths shown in the map |
| --- | --- | --- | --- |
| Package entry | entry | 1 | 1 |
| Express factory and exports | core | 1 | 1 |
| Application prototype | core | 1 | 1 |
| ... (13 parts in all) | | | |

EVIDENCE (read back from the written files)
Facts (10):
  Repo: expressjs/express
  Default branch: master
  Commit: 43fca52d28a422c8be48fd489cbd4f2d6152bab6
  Commit date: 2026-11-02T20:15:26Z
  Files in the repo list: 216
  Files read: 34
  Parts: 13
  Arrows kept of proposed: 13 of 13
  Model calls: 2
  GitHub requests: 37
Files (6):
  map.html  36965 bytes
  poster.svg  9795 bytes
  poster.png  245540 bytes
  architecture.mmd  2398 bytes
  README-snippet.md  5742 bytes
  map.json  11626 bytes
Checks (10):
  every file path in map.html exists in the repo at this commit (36 of 36): pass
  every arrow's quoted line is in the file it names (13 of 13): pass
  map.html holds 13 parts, the same as map.json: pass
  map.html loads nothing from another site: pass
  map.html opens a part's panel in headless Chrome: pass
  poster.png is a PNG, 2620 x 1888 pixels, at least 1200 wide: pass
  poster.svg holds 13 part boxes: pass
  architecture.mmd parses as Mermaid and holds 13 nodes: pass
  ...
```

## Run it yourself

You need Node 22.12 or newer. Bring your own keys, or your own Claude login:

- `GITHUB_TOKEN`: a GitHub token, put in `.env.local` as `GITHUB_TOKEN=...` (one `NAME=value` a line). A token with no scopes is enough for public repos. Create one under GitHub's Settings, Developer settings, Personal access tokens.
- Claude: by default the Claude calls go through `claude -p`, so your own Claude login works and no key is needed. Add `--api` to use `ANTHROPIC_API_KEY` instead (also from the environment or `.env.local`).
- Chrome, for the PNG and for two of the checks (the panel opens, the Mermaid text parses). It is found on its usual paths; set `CHROME_PATH` to point to it otherwise.

```sh
npm ci
echo '{"request": "Map https://github.com/expressjs/express"}' > request.json
node local/run-job.mjs --request-file request.json
```

The last line printed is the job's folder (`LOCAL_RUN_DIR=...`); the results are in its `output/`. Tests run offline with `npm test`: they use no network, no key and no `claude`.

## Or hire it on Starwish

Hire it here: https://starwish.ing/@yukitanaka/codebase-map

Send one repo link and get the files described above, with no keys to set up.

## Licence

MIT, Copyright (c) 2026 Yuki Tanaka. See [LICENSE](LICENSE).

The dependencies' licences, read from their `package.json` files in `node_modules`:

- `@anthropic-ai/sdk` (the Claude calls): Apache-2.0.
- `@dagrejs/dagre` (the layout): MIT.
- `mermaid` (checks `architecture.mmd` in the check page only): MIT. With its dependencies, the 126 packages installed without dev dependencies are mostly MIT, ISC, BSD-3-Clause, Apache-2.0 and Unlicense. Two carry a choice: `dompurify` is `MPL-2.0 OR Apache-2.0`, and `elkjs` is `EPL-2.0 OR GPL-3.0-or-later`; both are used here under their permissive option (Apache-2.0 and EPL-2.0). `khroma` names no licence in its `package.json`; its `license` file is MIT.
- `yaml` (tests only, a dev dependency): ISC.

Nothing from these is copied into the files the job writes: `map.html`, the poster and the diagram are made by this agent's own code.
