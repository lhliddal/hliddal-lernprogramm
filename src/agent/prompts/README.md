# Prompt composition

[`listSourceSegments` and `effectivePromptSegments`](../prompt-segments.ts) discover native instructions and resolve overrides. [`composeInstructions`](../teacher-agent.ts) checks available tools, removes empty segments and joins the rest with `\n\n---\n\n`. Numeric filenames matching `^\d+-[\w.-]+\.md$` load in lexicographic order.

## Composition order

| Role | Instructions in order |
|---|---|
| Prober | [Teaching base](../system-prompt.md) → `prober/` → shared guidance |
| Teacher | Teaching base → `teacher/` → shared guidance |
| Practice | `practice/` → shared guidance |
| ILM | Teacher tool instructions → shared guidance → [personal ILM instructions](../ilm/instructions.ts) |
| Side questions | [Side chat](../side-chat.ts) uses its own base, shared voice, accuracy and formatting, then its own style |

All four main roles pick up new `shared/` fragments by default. Keep exceptions in `usesSharedFragment`. The prober measures understanding before instruction. Teacher, Practice and ILM share [motivated explanations](shared/19-motivated-steps.md) within each role's help limits. Only Prober and Teacher receive the question and confidence mechanics. File discovery follows the same shared instructions in each role with access to local files.

The live registry controls access to instructions for graph readers, saved sessions, local search, research, PDF reading, interactive demos and annotated figures. The teacher fragments in `TOOL_REQUIREMENTS` also serve ILM. Practice and Prober receive short instructions for enabled PDF, visual and demo tools. Shared formatting covers figure selection and the limits on hints. Disabled tools cannot be reintroduced by an override. Research and PDF reading have independent switches. The PDF section formerly in `teacher/40-jobs.md` now lives in `teacher/45-pdf.md`. The explanation method formerly in `teacher/05-method.md` now has its own shared key. Check custom overrides for overlapping text when upgrading.

ILM uses the teacher engine without the probe, plan or mandatory quiz sequence. Its personal instructions set help limits, language and source rules. Hybrid native roles also receive the same language preference and [ZSF rules](ilm/20-quellen.md), including the [detailed reference format](ilm/21-referenzen.md) when selected. The subject context remains session-specific.

ILM and Practice share [help with the learner’s own work](ilm/25-wegpruefung.md). When the learner asks for limited help or assessment on the open Practice card, the native registry omits `problem` and `conclude`. This also drops the normal Practice progression instructions. A retry or background result takes its help scope from the most recent submission on that card.

## Overrides and defaults

Source files are the default instructions. User override files mirror segment keys under [`PROMPTS_OVERRIDE_DIR`](../../../config.ts), normally `data/prompts/` (relocated by `LH_DATA_DIR`):

```text
system-prompt.md
prober/<fragment>.md
teacher/<fragment>.md
practice/<fragment>.md
shared/<fragment>.md
```

An override is effective only when **both** its `settings.json` → `agent.prompts[segmentPath]` switch is `true` **and** its file can be read. Absent/off switches and missing/unreadable files use source text. File presence alone does not enable anything. An enabled empty override contributes no text after trimming; it does not fall back to source.

The normal turn handler passes the resolved switch map, so composition reads source/override text fresh for each newly constructed agent. Bare native fixtures without switches, tool settings, isolation or memory use cached source previews. Editing a file does not rewrite an already-running agent's instructions. There are no factory-enabled overrides.

The available segment list always comes from current source discovery. An override for a removed source segment stops composing but is not automatically deleted from disk. Shared segments use the same key across all agents that include them. Path grammar is defined in [`src/core/prompt-segments.ts`](../../core/prompt-segments.ts); override CRUD lives in [`src/store/prompt-overrides.ts`](../../store/prompt-overrides.ts), exposed by the settings prompt routes/UI. The agent-side reader is separate so agents do not import store adapters.

## Phases and tool contracts

- Teaching sessions start with the prober. A successful `probe_done` call **and matching result** select the teacher on later turns; a bare/refused call does not. The teacher plans and teaches with its own tool registry. The first tagged teaching question or successful `plan_position` starts the displayed teaching phase. The latter records progress through the plan without claiming mastery.
- Practice sessions use the practice prompt from turn one. `problem` commits a solution before posing; `conclude` reveals it. The doctrine requires a pause after conclusion until the learner explicitly moves on. This is a conversational agent, not the retired problem-set generation/grading pipeline.
- Prompt instructions are not a substitute for structural validation. For example, `plan_init` can rewrite the map, and the conclude pause is doctrine rather than a terminating execute result. Read the actual registry and schemas before describing a behavior as enforced.

See [architecture](../../../docs/architecture.md#teaching-and-practice) for runtime phases, registry differences and pause mechanics; [teaching methodology](../../../docs/teaching-methodology.md) for the method. Background workers and extraction have their own instructions in their implementation modules; this loader is not a catalog of every prompt in the application.

## Editing fragments

- Put agent-specific doctrine in that agent's directory. Check the role and tool boundaries above before adding shared guidance.
- Match tool names and input fields to the actual schemas in `src/agent/tools.ts` and `src/agent/tools/`. Agents share history, not identical toolsets: prober `probe`/`recall` and teacher `quiz`/`explain` deliberately differ. Do not imply a tool is available merely because another phase uses it.
- Keep always-in-context text concise. Avoid duplicating the base, other fragments, tool schemas or runtime reference documentation.
- Verify composition/override behavior against `tests/prompt-overrides.test.ts` and the agent-flow tests when changing loader behavior. Prompt assets must remain included in standalone packaging (`scripts/build-server.mjs`).
