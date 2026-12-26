# Claude Code

LearnHarness can use an externally installed **Claude Code CLI** as a model provider. This is separate from the Anthropic API and built-in subscription connections. The CLI owns authentication, routing, model access, and billing; LearnHarness does **not** guarantee subscription-only use.

## Set up

1. [Install and authenticate Claude Code](https://code.claude.com/docs/en/setup) outside LearnHarness, on **the machine running the LearnHarness server**, under its OS user. No always-running CLI process is needed.
2. Make the executable discoverable in that server's `PATH` or a common user/native installation location. On Windows, a directly runnable `claude.exe` is required; `claude.cmd` alone does not qualify. LearnHarness also checks WinGet Links (`%LOCALAPPDATA%\Microsoft\WinGet\Links`, with `~\AppData\Local` as the default root), Scoop shims (`%SCOOP%\shims` or `~\scoop\shims`), and the native executable inside a global npm install (`<npm prefix>\node_modules\@anthropic-ai\claude-code\bin`), which the `claude.cmd` shim launches. Desktop launch environments may differ from terminals.
3. Enable **Settings → Providers → External CLI → Claude Code**. This app-wide opt-in is **off by default**. Use **Check again** to refresh installation status.
4. Select a Claude Code model: `opus`, `sonnet`, `haiku`, or `fable`. These are CLI aliases, not pinned underlying versions.

The minimum version is **2.1.259** ([contract](../src/core/contracts/claude-code.ts)). The check runs only `--version`, not authentication or inference. Version output such as `2.1.310 (Claude Code)` or `claude 2.1.330.1781` is accepted; the optional fourth numeric build component is ignored for display and minimum-version comparison. Settings and fresh model processes both check candidates in discovery order (PATH first, then known installation locations) and select the first executable meeting the minimum version, skipping old or unverifiable candidates. If none qualifies, model launch is refused. Passing proves neither account access, quota, billing method, nor complete protocol compatibility.

Install, update, sign in, and change CLI accounts externally. LearnHarness has no CLI account-status or reauthentication control. Disabling the opt-in blocks future requests without rewriting model selections or signing out the CLI; it does not interrupt an already admitted turn. Use normal cancellation for running work.

## What goes through the CLI

LearnHarness keeps control of its agent loop, tools, questions, saved history, and jobs. It supplies prompts, relevant history, and tool results to the CLI's configured service.

The launcher removes credentials injected **only by LearnHarness's key store**. Original launch-environment credentials, native CLI authentication, and routing remain available and may affect billing. LearnHarness does not copy its saved API keys into this provider.

Each child runs without a shell in an empty temporary working directory. LearnHarness disables built-in tools, hooks, slash commands, CLI session persistence, and permission prompts, and exposes its own declared tools through a token-protected loopback MCP bridge. Streamed tool intent is insufficient: execution requires an authenticated MCP request whose unique identity, name, and arguments match the stream. There is no stdout-only fallback.

LearnHarness starts its Claude Code sessions in Manual mode (`default`), overriding the CLI's `permissions.defaultMode` for those sessions only. Explicit permission rules and managed policies still apply. Standalone Claude Code sessions are unaffected.

These are integration boundaries, **not an OS sandbox or a provider-policy certification**. User settings/authentication remain available. Managed settings still take precedence where the CLI defines them. Bounded CLI stderr is logged when the process closes, so server logs can contain CLI diagnostics.

### Instruction loading

LearnHarness forces `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` in the child environment **and** inline settings, and pins `outputStyle: default`. User auth/routing settings otherwise remain available. The CLI's documented memory switch excludes user/project/managed-policy `CLAUDE.md` instructions, their imports/rules, and auto memory; it does not remove managed settings.

These controls depend on the CLI honoring them. Instruction isolation at the accepted minimum **2.1.259 has not been runtime verified**. Official documentation does not establish the switch's first supported version or exact startup evaluation order; managed settings can outrank inline settings. This is not a guarantee against every plugin instruction channel or CLI-added account context.

Official references: [memory switch](https://code.claude.com/docs/en/env-vars#variables), [managed instruction files](https://code.claude.com/docs/en/memory#deploy-organization-wide-claude-md), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence), and [settings environment values](https://code.claude.com/docs/en/settings-reference#env).

## Questions, reuse, and cancellation

The saved LearnHarness chat is authoritative. Tool calls can wait for results in their original child, including while the learner answers a question. The main chat can also keep its last idle process after a successful CLI result. For a direct follow-up only the new user input goes to that process. Original pages remain available inside its context. No separate CLI history is written.

Reuse checks the adapter, chat, model, prompt, tools, effort, launch environment, learning mode, subject and source checks, plus a digest of the app transcript up to the new input. The digest covers PDF receipts and editions without retaining their pixels. A mismatch, changed compaction cut, expired process or insufficient context triggers normal replay. The CLI manages its own login. External account changes without an environment change may require an app restart.

The adapter previews only the public message in a declared `send_to_user` call. The authenticated MCP call remains the sole committed delivery. For the main dialogue a successful delivery can end with a transport checkmark, consumed by the adapter. This avoids [empty-turn retries after a tool response](https://github.com/anthropics/claude-code/issues/70422). A thinking-only stop retires the process.

A harness tool called by its bare name (without `mcp__learnharness__`) or with unparsable JSON input is left for the CLI to reject. Skipped bare-name calls are logged as warnings with the tool name and session ID when available as short, single-line identifiers. The warning does not include call arguments or transcript content. These calls are not published as executable tools, and the CLI can continue with its own next response. This does not repair malformed input or change MCP admission. When a `send_to_user` is skipped for either reason in a response handed to the teacher, its narration guard rejects a built-in question if no valid preceding `send_to_user` in that response has delivered prose. This gives the model a chance to resend through MCP before posing the question. The signal is private to the running response, not part of the transcript. This shares the guard's two-block budget per run; it does not guarantee delivery or change non-question tool behavior.

The last completed dialogue can stay idle for **60 minutes**. An open tool request still expires locally after **10 minutes**, ahead of the CLI's **30-minute** MCP timeout. With a matching CLI capacity report the app uses up to 200,000 tokens by default, leaving a 16,384-token reserve inside the reported window. An explicit threshold replaces the default. Without a report the ordinary 150,000-token default applies.

When no eligible process remains, the next call replays active app history with labelled messages. The app can restore original pages from the last answer in memory when the source edition still matches and the request fits. Explicit page references and quotes select pages. A single unambiguous original can carry over implicitly. After an app restart the PDF tool can reopen the source. Historical Claude Code calls to tools the new child exposes use their current MCP names in the replay, as do results that match those calls. Other or ambiguous names are left as recorded. This only changes replay labels; it does not guarantee that the model will call the tool correctly. This is not CLI `--resume` or exact native-role/thinking restoration. Admitted compatibility failures are reported, not silently hidden by replay.

Abort terminates the child and active stream. Cancelling a queued tool request prevents later admission but cannot undo already admitted work. Normal exit, failure, abort, and idle expiry close bridge calls/listeners and remove temporary directories, escalating process termination if necessary. Cleanup is not guaranteed after an OS crash or forced server termination.

## Usage and troubleshooting

The [local usage report](development.md#local-learning-usage) distinguishes server text, visible reply, and persistence. It records the initial reuse decision, confirmed receipt usage and the CLI's one-hour write count when available. The effective context window from the local CLI can be smaller than the nominal model window due to CLI auto-compaction.

Dollar costs remain **unpriced** and menus say **CLI billing**. LearnHarness does not import successful CLI result-line dollar totals; internal zero rates are placeholders, not free inference. Check actual charges and entitlements independently. See [accounting](compaction-accounting.md).

| Symptom | Check |
| --- | --- |
| Model absent/unavailable | Enable opt-in; check executable discovery under the server's OS user/environment. |
| Not found, unchecked, or update required | Repair/update the external executable, then **Check again**. Each version probe times out after five seconds; checking several candidates can take longer. |
| Meets minimum but requests fail | Check native authentication, routing, model access, and quota externally. |
| Model refused to complete the request | The provider declined the request. LearnHarness displays any refusal category and explanation supplied in the terminal stream; missing details leave the generic refusal message. |
| MCP identity/admission error | Investigate installed-CLI compatibility; do not bypass the bridge's admission checks. |
| Answer starts a new process | Expected after idle expiry, restart, or failed reuse validation. |
| No context maximum/dollar estimate | Missing budget metadata or CLI-controlled billing—not zero usage. |

## Maintainer entry points

[`src/agent/claude-code/`](../src/agent/claude-code/) contains discovery/launch, stream adaptation, MCP admission, reuse, replay, and context-window probing. The engine is registered in [`models.ts`](../src/agent/models.ts); credential provenance is in [`auth-env.ts`](../src/core/auth-env.ts). Settings status is exposed by [`server/claude-code.ts`](../src/server/claude-code.ts).

The `tests/claude-code-*.test.*` suites use synthetic CLI processes and MCP requests. They cover adapter contracts, not live account eligibility, provider approval, billing, or lesson quality.
