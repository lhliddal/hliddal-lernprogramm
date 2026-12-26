# Development

For product setup, see [Getting started](getting-started.md). For runtime flows, see [Architecture](architecture.md). These guides follow [the repository source](README.md#about-these-docs).

## Setup

CI and release builds use **Node 26**. Use the lockfile and a compatible native build environment:

```sh
npm ci
npm run plugins:setup  # generate local SDKs and install locked source-plugin dependencies
npm run dev            # normally http://localhost:3000
npm run dev:graph      # macOS, knowledge graph in the Electron test window
npm run desktop:dev    # Next dev + Electron on localhost:3000
```

`plugins:setup` prepares each source package under `plugins/`: it generates its ignored `.sdk/` when needed, then runs `npm ci`. Run it after a fresh checkout and again after public API or plugin lockfile changes. Root typecheck/build includes plugin sources, so CI uses the same preparation. It does not build plugin bundles, install/enable plugins in your learning-data directory, or populate `core-plugins/`.

`npm run plugins:build-core` builds the IDs in `core-plugins.json` and stages complete app-owned packages in generated `core-plugins/<id>/`. `dev` and `build` run it automatically; `desktop:dev`, `desktop:dist` and `dev:fresh` use those entry points. Core code loads directly from this directory; restart the server after source edits/rebuilding (there is no plugin hot reload). Do not use raw `next dev`/`next build` without first staging core packages. Fresh checkouts need `plugins:setup` before these commands.

`desktop:dev` waits for the development server to answer HTTP before opening its Electron window, including core-package staging and first-route compilation. Startup has a 30-second total budget; an unavailable server produces a terminal/log error and unsuccessful exit, while Next's development error pages remain visible normally.

For a community/developer plugin, build in its source directory and follow the [installation guide](plugin-authoring.md#package-and-installation). Generated `core-plugins/`, plugin `dist/`, `.sdk/` and `node_modules/` stay out of Git. UI Showcase remains a developer example, not a shipped core package. Never install a community package using a reserved core ID.

Core data lives in `<learning data>/core-plugin-data/<id>/`; community code/data remains `<learning data>/plugins/<id>/{dist,data}/`. All newly discovered plugins start disabled. Core code is never copied into the learning-data directory, and switching to this layout does not migrate old development data.

No key is needed to open the UI. Configure connections and the Strong/Cheap/Vision slots before model-driven use; there are no factory model selections. OpenRouter is supported, not mandatory.

```sh
npm run build          # stage core plugins, then Next production/standalone build
npm start              # serve the production build with Next
```

`npm run desktop:dist` creates a local Apple Silicon app with an ad hoc signature. For the isolated build, Windows packaging and manual updates, see [Desktop builds and releases](desktop-release.md).

### Graph development in Electron

1. Run `npm run dev:graph` from the project root on macOS. Use the Electron window it opens for visual checks and interaction tests. The loopback server on port 48379 feeds that window. No browser tab or standalone prototype is needed.
2. Edit the app's graph components and core layout directly. The test window reloads changes automatically. Saved positions stay anchored, so use the regroup action in the test window to evaluate a fresh layout.
3. Check the change, commit it and follow the local Mac build procedure in [AGENTS.md](../AGENTS.md). The build uses the current working tree, including uncommitted changes. Check the installed app after the build. There is no separate renderer to port or remote push required for a local build.

The test profile lives in `~/Library/Application Support/Hliddal Lernprogramm-dev/graph-preview/data`. It checks for graph and subject changes in the installed app every 2.5 seconds. Sync is one-way. Local graph edits can be replaced on refresh or restart. Appearance and model selections are seeded once. Session titles and subjects provide graph attribution. Chat histories, original source documents and credentials stay outside the test profile, so the sidebar and sign-in state can differ.

### Other devices on your network

`npm run dev`, `npm start`, and `desktop:dev` listen on `localhost` only. Browser-only mode has **no login**: anyone who can reach the port can read every chat and setting, change saved keys, and start agent turns. To open it from another device on a network you trust, pass a later host flag:

```sh
npm run dev -- -H 0.0.0.0     # then browse to http://<this machine's IP>:3000
```

The API accepts `localhost` and IP addresses as the host name. To use any other name (`mymac.local`, a reverse-proxy domain), list it in `LH_ALLOWED_HOSTS`. Browser writes must come from the same origin as the page.

## Configuration

Nonsecret settings are deltas in `<data root>/settings.json`; absent values resolve through `src/core/settings.ts` and `settings-resolution.ts`. Models and role overrides are settings, not environment variables. [Prompt overrides](../src/agent/prompts/README.md) live under `<data root>/prompts/` and require explicit enable switches.

| Variable | Purpose |
| --- | --- |
| `LH_DATA_DIR` | Mutable chats/jobs/graph/settings/prompts; default repo `data/`. |
| `LH_AUTH_FILE` | Keys/custom-endpoint binding; default repo-root `auth.json`, outside `data/`. |
| Provider API-key variables | Optional, selected-provider dependent; UI names are in `src/core/auth-keys.ts`. |
| `TAVILY_API_KEY`, `BRAVE_API_KEY`, `EXA_API_KEY`, `FIRECRAWL_API_KEY`, `OLLAMA_API_KEY`, `DEEPSEEK_SEARCH_API_KEY` | Optional search adapters. Without a Settings pin, the first keyed engine wins: Tavily → Brave → Exa → Firecrawl → Ollama → DeepSeek Search. DeepSeek Search sends queries to the standalone DeepSeek API and bills the configured account. It never reads the model credential `DEEPSEEK_API_KEY`. A pinned engine requires its own key; no silent fallback. Ollama search is hosted at ollama.com, not a local model server. Page fetching is independent; research can fetch known URLs without a search key. |
| `DEEPGRAM_API_KEY` | Optional dictation token minting. |
| `CHROME_PATH` | Chrome/Chromium executable fallback for demo verification; Electron's browser helper is primary. No extra Chromium is downloaded. |
| `LH_ALLOWED_HOSTS` | Browser-only mode: extra host names the API accepts besides `localhost` and IP addresses. Comma-separated, case-insensitive, port ignored, no wildcards. |

Ordinary Next development can read `.env.local`. Real environment keys take precedence over saved keys. Saved auth is restrictive-permission plaintext, not an encrypted vault. Packaged Electron sets separate data/auth locations under `userData`; it does not use the repo development profile.

Ordinary key inventory reads treat an unreadable or malformed `auth.json` as having no saved keys. Saving or deleting a key refuses such a file without changing it or the live reflected keys; repair the file and retry. Only a missing file can initialize empty. Updates to valid JSON objects preserve unrelated entries, including unknown values and the custom endpoint credential binding.

Provider-specific setup and limitations: [Claude Code](claude-code.md), [custom endpoints](custom-providers.md), [context/cost accounting](compaction-accounting.md).

### Subscription connections in web/dev

`npm run dev` and `npm start` support ChatGPT, GitHub Copilot, and Grok sign-in. `desktop:dev` uses those same dev-server connections; packaged desktop has a separate main-process credential owner/private transport. Subscription routes do not fall back to API-key billing.

Web/dev writes `chatgpt-credentials.json`, `github-copilot-credentials.json`, and `xai-credentials.json` **beside `LH_AUTH_FILE`**, in the repo by default—not under `data/` or a global Pi profile. Git/build exclusions cover these files and their write temporaries. Refresh serialization is process-local: use one server per credential directory.

ChatGPT's callback listener is `127.0.0.1` on the **server's machine**; complete sign-in in a browser there. Copilot/Grok use device codes. Allow the initiating browser's sign-in tab if blocked; Electron dev opens provider pages in the system browser. Connected browsers share server credentials, background-use consent, keys, and learning data.

This is **trusted local/shared development**, not multi-user hosting. The API's host-name and same-origin checks block DNS rebinding and cross-site writes from other websites, but they are not user authentication; nor are the short-lived, origin-bound, one-use browser-opening actions. Do not expose the server to untrusted users/public Internet without an independent access gate. Per-user isolation, remote ChatGPT callback routing, and credential import are not implemented.

## Safe local work

Use a disposable data root and a separate empty `{}` auth file:

```sh
LH_DATA_DIR=/absolute/path/to/scratch/data \
LH_AUTH_FILE=/absolute/path/to/scratch/auth.json \
npm run dev -- --port 3001
```

These variables isolate app records/saved keys, **not every external effect**. Ambient keys still win; subscription files follow the auth directory; Claude Code can use its native profile. File tools have broad read access under the server's user, subject to the [path guard](architecture.md#file-access-and-external-services). A scratch data root is not a filesystem or credential sandbox. Use synthetic fixtures/fake providers for automated reproduction and avoid personal files or ambient credentials.

Do not commit `.env.local`, credentials, or learning records. Do not copy a personal profile into a fixture. Avoid separate writers against live profiles; store initialization and maintenance scripts can mutate data or invoke model stages. Inspect scripts before using them. See [storage and compatibility](architecture.md#storage-and-notifications) before changing formats.

Read the relevant installed Next guide under `node_modules/next/dist/docs/` before framework-facing changes. The import restrictions live in `eslint.config.mjs`; they do not enforce every architectural convention. [Architecture's code map](architecture.md#code-boundaries) and [prompt composition](../src/agent/prompts/README.md) identify the main entry points. For plugins, start with the [authoring/capability map](plugin-authoring.md), [host source map and verification](plugin-architecture.md), [`examples/plugins/`](../examples/plugins/) templates and [`plugins/`](../plugins/) feature sources.

## Debugging

- `LH_PROVIDER_EVENTS=1` saves raw provider events under the selected data root. They may contain private lesson/provider content.
- `LH_BACKGROUND_CAPTURE=auditor` (or comma-separated roles, or `all`) captures background requests/results. Roles are `researcher`, `demoBuilder`, `extractor`, `auditor`, `visualMaker`, and `pdfReader`; foreground teaching/probing is excluded.

For example:

```sh
LH_BACKGROUND_CAPTURE=auditor npm run desktop:dev
```

The flag must reach the **Next server**; restart an existing server to change it. Captures are off by default and written to `<data root>/debug/background-captures/<role>-<run ID>.json`. Each file retains the last request and response/error/tool results, with prior conversation in that request and compact per-turn timings—not every request body.

`request.format: provider` means adapter-exposed outgoing payload after app transport restrictions; `context` means model-facing conversation, not HTTP wire (for example, CLI). Captures do not enable thinking or recover reasoning a provider did not return. Request options/auth headers are not recorded, recognized nested credential/header fields are redacted, and POSIX files are owner-only. They still contain private source/graph content, have **no automatic expiry**, and require review before sharing and manual deletion when no longer needed. Capture/serialization errors do not fail workers.

For frontend failures, inspect the actual UI, requests, console, and state. A static render alone does not establish that an interaction works.

## Local learning usage

Run [learning-usage.ts](../scripts/learning-usage.ts) at the project root to examine saved chats and background jobs locally. The report uses counts, timestamps and identifiers, with no chat text or document content. Omit `--mac` to use `LH_DATA_DIR` or the project's default data directory. Use the chat IDs from the first command in the remaining examples.

```sh
node --import tsx scripts/learning-usage.ts --mac
node --import tsx scripts/learning-usage.ts --mac CHAT_ID
node --import tsx scripts/learning-usage.ts --mac --json CHAT_ID
node --import tsx scripts/learning-usage.ts --mac --compare CHAT_A:1 CHAT_B:1
```

`--compare` reports trial minus baseline. Omit the turn suffixes to compare whole chats. Each numbered row corresponds to one recorded main handler invocation, including automatic continuations. Match task, model, thinking level, source revision and prior context where possible. Check the original answers for completeness before attributing savings to a change.

- `firstTextMs` measures time to the first public text on the server, including streaming previews. `firstVisibleTextMs` runs on the submitting client from send to the first observed visible Markdown text in that turn. It includes network and rendering. A hidden tab, a missed live stream, steering or an unconfirmed turn can leave it unknown. The local report sends only the turn ID and elapsed milliseconds.
- `stepsBeforeText` counts usage-bearing steps preceding the first public assistant message where the transcript matches the call log. A rejected preview or mismatched usage leaves the count unknown. `receiptInput` counts inputs of confirmed Claude delivery acknowledgements already included in the totals. Older logs lack that marker.
- `durationMs` ends at transcript persistence. The starred fallback for older records starts at the first assistant message. `toolMs` merges concurrent intervals. Model, tool and background durations can overlap.
- `input` sums fresh input, cache reads and cache writes across calls. `nonRead` excludes cache reads. `write1h` is the reported one-hour subset of cache writes. Missing CLI retention data stays unknown. `measuredContext` gives the last known context size. `firstWrite` shows cache writes on the first reporting call. Reasoning is included in output. Missing measurements stay unknown. Subscription charges cannot be inferred from these counts.
- JSON separates main `totals`, `allTurns` (includes preparation, side chats and compaction), `graph` and `jobTokens`. The breakdown in `extra` repeats individual contributions.
- `context.first` and peak sizes measure the app projection. `archivedPdfChars` counts clipped text from retained PDF receipts. `reloadedWithEmptyProjection` counts full pages seen in an earlier turn and requested again when no PDF images were in the first projection. When `claudeReuse` is `resumed` these sizes describe fallback replay. Other values describe the start decision. `unavailable` means no reusable process was found and does not establish a timeout. The last completed Claude dialogue can remain in memory for 60 minutes. Pending tool calls retain their 10-minute limit. A new process replays the app record and can include selected originals from the last answer still in memory. Server-side prompt caching is independent.
- In `rows[].pdf`, document numbers identify distinct editions within a chat. `unresolved` lists deferred or missing page images through that turn. `events[].selection` records ambiguous matches, limits and fallbacks. `fromPreviousTurn` counts repeated full pages, and `afterCut` counts repeats whose prior copy preceded the compaction boundary. Crops are counted separately. A repeat can be useful and an open page can be irrelevant. Check the source before deciding to change a limit.

## Checks

```sh
npm run test:focus -- tests/check-changed.test.ts  # replace with relevant test files
npm test               # full Node suite, two files at a time
npm run typecheck      # tsc --noEmit
npm run lint           # ESLint, including import restrictions
npm run build          # Next production build
```

The suite requires no paid models or real sign-in. Some tests use temporary files, native processes, or local fake endpoints: deterministic does not mean every test is pure or cannot bind a loopback port. Inspect focused-suite setup before running beside a live app.

[Golden fixtures](../tests/fixtures/golden-data/README.md) exercise saved records through production paths. Keep compatibility expectations with intentional format changes; do not hand-edit fixture content to make tests pass. [Standalone skill-reader tests](../tests/skills/README.md) run separately with Python and no app runtime.

Additional runtime gates have prerequisites:

| Check | Prerequisite / purpose |
| --- | --- |
| `node scripts/smoke-provider-runtime.mjs` | Fresh build; traced provider payload/runtime paths with fixtures. Also used during packaging. |
| `node scripts/smoke-web-subscriptions.mjs` | Build, no dev server running; isolated synthetic connection checks, external traffic blocked. Briefly changes/restores a source mtime to exercise reload. |
| `node scripts/build-plugin-types.mjs` | Builds the portable type-only plugin SDK under `dist/plugin-sdk`. |
| `node scripts/build-server.mjs` then `node scripts/smoke-server.mjs --isolated --browser` | Fresh build; assemble/verify a source-free standalone copy, installed plugin backends and browser UI. Add `--electron` for Electron's bundled Node; browser checks require local Chrome/Chromium. |
| `node --test scripts/smoke-selection-boundaries.mjs` | Local Chrome/Chromium (`CHROME_PATH` if not the default macOS path); checks the selection projection with real DOM ranges, without a dev server. |
| `node scripts/smoke-right-panel.mjs` | POSIX, local Chrome/Chromium (`CHROME_PATH` if not the default macOS path), installed unchanged-lockfile dependencies and regenerated SDKs; run `npm run plugins:build-core` and `npm --prefix plugins/ui-showcase run build` first. Starts its own loopback dev server with synthetic home/data/auth and browser profile, tests right-panel layout, tab/portal focus and navigation with no model or microphone calls, and cleans up owned processes/scratch on exit. Renderer chord checks are not proof of browser-chrome or Electron physical shortcut delivery. |
| `node scripts/smoke-desktop-ui-preferences.mjs` | Installed unchanged-lockfile Electron and a graphical session (including Windows/Linux). Starts the real development shell with a fresh scratch profile, a minimal loopback page using the real panel state, and two different renderer origins. Verifies that a cold first open, hide and close survive immediate normal quit and relaunch without waiting for a preference acknowledgment, while an unrelated saved view stays unchanged. No learning data, external requests or packaged update checks; removes the scratch profile on exit. |
| `node --test scripts/smoke-session-scroll.mjs` | POSIX, local Chrome/Chromium (`CHROME_PATH` if needed), installed dependencies, no other dev server in the checkout. Starts its own scratch dev app and a keyless loopback fixture to check transcript scroll stability and layout, plus plan marginalia resizing without horizontal overflow. Set `LH_SCROLL_SMOKE_PORTS=FIRST-LAST` to use a loopback port range other than `3140-3149`. Set `LH_TRANSCRIPT_SURFACE_SHOTS` to an existing scratch directory to save the transcript's real-font Dark and Ivory screenshots, or `LH_NARROW_COMPOSER_SHOTS` to capture the composer stages in Dark. Set `LH_SCROLL_SMOKE_CASE=narrow-composer` to run only the composer check. It sweeps dock widths pixel by pixel and covers panel combinations and desktop CSS viewport floors; recording uses a synthetic audio source, not a microphone or speech-to-text provider. |
| Other `scripts/smoke-*.mjs` | Standalone/native renderers, image workers, demo helper, compression, file paths, opening. Read each script and the [release guide](desktop-release.md) before running. |

Run checks proportionate to the change. Offline gates prove exercised contracts, not live entitlements or model-authored lesson quality.

### Local tests

Run `npm run test:focus -- tests/selectable-models.test.ts` with the test files relevant to the change. Explicit test files run one at a time to completion, without scanning the repository. If unsure which tests apply, pass source paths instead, e.g. `npm run test:focus -- components/settings/selectable-models.ts`. For each source this stops at the first dependency distance with tests, combines those results and runs them with one worker within 20 seconds including selection. The wider pre-push selection below still follows all indirect dependencies. A partial result reports outstanding files. Run any critical omissions by explicit test path. An empty selection, an incomplete run or a test failure returns a nonzero exit code.

Use existing files relative to the project root. Both modes isolate temporary data and skip lint, typecheck and Python. Run those separately when relevant. Avoid concurrent local runs and sharding. Reserve `npm test` for explicit full runs or changes with a concrete risk across the application.

### Pre-push check

`npm run check` runs affected Node tests nearest to your changes (since the upstream, uncommitted and new files included) with at most two workers, followed by lint, typecheck and the Python suites in sequence. CI runs the full suite on pull requests and on `main`, not on other branch pushes. Enable it as a `pre-push` hook once per checkout:

```sh
git config core.hooksPath .githooks
```

A test is affected when it reaches a changed file through imports or through strings naming a file or directory, directly or via other files; `package.json`, the lockfile and `tsconfig*.json` affect everything. They run nearest first (changed tests, then direct users, then indirect ones) until 20 seconds have passed including selection time; the output names what was stopped and counts what is left to CI. `npm run check -- --all` runs all affected tests without a limit, which for central modules is most of the suite. The tests get a throwaway data and temp folder, so stopped ones leave nothing behind. Paths assembled entirely at runtime are not seen. The hook checks the working tree, so uncommitted edits count even though they are not pushed. `npm run check -- --list` prints the selection, `--files <path>...` simulates changes and `--base <ref>` compares with another ref. Skip the hook once with `git push --no-verify`.
