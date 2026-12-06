---
name: genesis
description: Start a specification-first project, adopt or resume a repository, and operate the Genesis repository-native human-AI development harness.
---

# Genesis

Use Genesis when starting a project, adopting an existing repository, resuming work from a cold session, proving a bounded task, or inspecting its software-factory state.

## Required policy

Load the official Ponytail skill at `full` before architecture or code changes. Do not replace it with a copied summary.

## Entry points

- New product: `genesis init <repo> --workflow new-product --objective "..."`. Remain in discovery/specification until human approval.
- New task-only repository: `genesis init <repo> --objective "..."`.
- Existing repository: `genesis adopt <repo>` first; run again with `--write` only after the human accepts the discovery report.
- Existing legacy spine: `genesis migrate <repo>` first, then `--write`. Migration preserves every legacy file.
- Resume: read `.genesis/KICKOFF.md`, then run `genesis brief <repo>` for the current phase and task contract.
- Connect cold coding-agent sessions: inspect `genesis agent connect <repo>` first, then use `--write` only with human approval.
- Ask the index: `genesis query <repo> search|scope|defines|callers|callees|impact|neighbours|path` (`--json` to parse). Expose the same questions to an MCP host with `genesis mcp <repo>`.
- See the codebase: `genesis serve <repo> --open` draws it as a live map, reindexes on save and is read-only.

If `genesis` is not on `PATH`, run the installed launcher directly (`~/.local/bin/genesis`, or `$GENESIS_BIN_DIR/genesis`), or `node <genesis-kit>/tools/genesis.mjs`.

## Session contract

Before editing, report `state → evidence → blocker → next action`. Inspect only the decisions, proof and code the active task needs.

Query the index before reading widely or grepping. `genesis query <repo> search NAME` finds where a name is defined; `scope PATH` gives a file or directory's dependencies in both directions; `callers`/`callees` give call edges; `impact PATH` gives everything that transitively imports a file, which is the blast radius to check before editing shared code; `path FROM TO` shows how two files connect. Search the repository before adding anything, and query it before searching.

Index answers are advisory static analysis, not authority: confirm in source before relying on one. A result marked `ambiguous` means several definitions matched and none were ruled out, so read the candidates rather than taking the first. Symbols are found by an anchored line scan and only JavaScript, TypeScript, Python and Rust are extracted, so absence from the index is not evidence of absence in the repository.

Keep going on authorized work. Stop only for a Genesis gate, an action the human has not authorized that is irreversible, spends money or reaches outside the repository, or a real blocker, conflicting requirement or uncertain side effect. Look in the repository, its configuration and attached tools before asking the human for a fact, and say what you checked. A build task ends at an opened pull request for its branch unless pushing is restricted; never push to the default branch, merge or deploy unasked. `genesis.md` has the full rule.

Obey the workflow phase instruction in `KICKOFF.md`. During discovery, specification, and planning, do not write product implementation code.

## New-product workflow

1. Interview the human about users, outcomes, constraints, non-goals, trust boundaries, risks, success criteria, and unknowns.
2. Record consequential assumptions, decisions, and sourced knowledge through `genesis record` while filling `SPEC.md`.
3. Give every functional, non-functional, and acceptance requirement a stable `FR-*`, `NFR-*`, or `AC-*` identifier.
4. Run `genesis spec check <repo>`. Show the specification and stop for explicit human approval; never approve it on the human's behalf.
5. After approval, record it with `genesis spec approve <repo> --human NAME --reason "..."`.
6. Create bounded tasks using approved `--requirement` identifiers and at least one executable `--gate` per task.
7. Run `genesis plan check <repo>`, show generated `.genesis/PLAN.md`, and stop for explicit human approval.
8. Record approval with `genesis plan approve <repo> --human NAME --reason "..."`, then implement only the activated task. Add `--next TASK-ID` when the task to start is not the first queued one.

Create one bounded task. Completing a task starts only a task that was waiting on it through `--depends`; other queued work stays queued until you name it with `genesis task complete <repo> --id ID --next NEXT` or `genesis control resume <repo> NEXT`. Every mandatory check must pass against the current source hash; pending, skipped, failed, missing, and stale proof block completion. Medium risk and above requires independent review.

Use `genesis record knowledge|decision|assumption|invariant` for durable context and provenance. Do not leave a binding decision or discovered constraint only in chat.

Decision and knowledge records require `--title` and `--text`; assumptions and invariants require `--text`. Add `--source` whenever provenance is known.

Non-low-risk tasks automatically receive an `independent-review` gate. A separate human approves it only after checking the diff and proof:

```bash
genesis control approve <repo> <task-id> --gate independent-review --human <name> --reason "..."
```

A medium-risk task added with `--review model` may instead be cleared by a review from a separate session that did not build it:

```bash
genesis control approve <repo> <task-id> --gate independent-review --reviewer <reviewing-session-id> --scope "what was reviewed" --reason "..." [--open "unresolved finding"]
```

The receipt is bound to the current source, configuration and executable proof exactly like a human review, so it goes stale when any of them change. The session that built the work never records its own review. In a specification workflow the review mode is part of the plan the human approves; do not add it afterwards. High and critical risk always need a human.

Checkpoint before handing off:

```bash
genesis checkpoint <repo>
```

The generated kickoff and dashboard are read-only projections of `project.json`. Raw traces stay local and secrets are redacted. Propose cleanup and learned rules; never delete code or promote harness rules silently.

## Verified autonomy

Use `genesis context <repo> [task-id]` to retrieve bounded task context; `--id` retrieves a full durable record. Corrections use `record ... --supersedes <id>` so obsolete knowledge stays out of active context without erasing history.

For autonomous execution, declare file scope and outcome scenarios (actor, scope, environment, duration, observable and executable gate). Record only real user authorization with `genesis authorize grant`; then `genesis run` invokes the bounded host command and verifies completion. Existing authorization persists across sessions. Read the kit's `docs/autonomy-contract.md` for argument and receipt schemas.

Never route completion through `task set`. Run executable gates; runtime gates must independently check their target and return a source-bound JSON receipt. Medium/high-risk work still requires independent review of current evidence. Do not impersonate a reviewer. Resume a stopped review with `genesis run`; unchanged successful worker attempts are reused. After a crash, use `genesis recover`, inspect uncertain side effects and resume explicitly. Do not automatically replay side effects.

Keep causal incident hypotheses separate from supported diagnoses. Learning proposals require baseline/candidate evaluation with development and holdout cases, a matching policy artifact, independent review, explicit promotion and rollback. Candidate work directories are not sandboxes; host permissions must protect the evaluator and holdout. Never treat self-reported success or a tied evaluation as measured improvement.


## Context economy

Use one bounded brief for the active slice; do not load all project.json, research history or prior tool transcripts by default. The compact packet retains binding invariants and active rules. Fetch full records with `context --id` when a summary is insufficient, and respect an explicit budget error. `--full` restores full optional record bodies with a suitable --bytes budget.

Use `--since` only after receiving and retaining the complete packet for that fingerprint. The kickoff's fingerprint alone is not that packet. Token estimates are labeled heuristics; measure actual host usage before claiming savings. Use the original recipes for research, plan, implement, verify and recover without requiring a specific model. Run `genesis dashboard <repo> --open` for the read-only control panel; its buttons copy commands, never execute or approve them. Run `genesis serve <repo> --open` for the live panel: it watches sources, reindexes incrementally on save, and draws the repository as a symbol map with call edges. Both are projections; neither approves work. Run `genesis index <repo>` if the index is stale and nothing is watching.

The brief already carries scope cards and a symptom map read from the index: what each declared scope depends on and what depends on it, and the declarations named by the task text. Start there rather than re-deriving them.

## Papercuts

When a Genesis command, a documented flag, a tool or an instruction does not behave as documented, record it before working around it: `genesis trace <repo> --event papercut --message "tried ...; expected ...; got ...; fix ..."`. Say what you tried, what you expected, what happened and what would fix it. Do this for a flag the help lists and the command rejects, a command that exits 0 on an error, a refusal whose message does not say what to do next, or a step you had to discover by reading source. Papercuts are local traces: they change no state and are not a substitute for recording a blocker on the task. List them with `genesis trace <repo> --list papercut`.
