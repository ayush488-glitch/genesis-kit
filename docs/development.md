# Development and releases

## Local environment

Use Node 22 for development, with compatibility checked on Node 18 and 22. Python 3 is used by the Python graph extractor. `npm run check` checks JavaScript syntax; `npm test` runs executable regressions. `npm run demo -- --open` creates an isolated UI fixture, and `npm run benchmark:context` prints reproducible payload sizes for synthetic context. No hosted database, model API, frontend build or npm dependency is needed.

The committed devcontainer installs the development runtime. It is optional and has not been asserted to be a security boundary for hostile code. A normal checkout is sufficient. The offline installer remains separate from development and should not run automatically against a contributor's personal skill folders.

## Source map

| Area | Responsibility |
| --- | --- |
| `tools/genesis.mjs` | CLI, canonical state, transitions, proof, context and evaluation |
| `tools/dashboard.mjs` | Escaped static panel HTML/CSS and browser interactions |
| `tools/graphizer.mjs` | Advisory static dependency/symbol index |
| `recipes/` | Short host-neutral phase guides included in briefs |
| `tests/` | Synthetic fixtures exercising observable contracts |
| `tools/demo.mjs` | Disposable demonstration repository |
| `tools/benchmark-context.mjs` | Payload-size comparison; no model call or token claim |

The panel uses native HTML/CSS and a small inline script. It performs no HTTP mutation requests. Open a generated `dashboard.html` directly or serve its `.genesis` directory on loopback for UI development. Auto-refresh reloads the generated file; it does not re-run source checks. Use `genesis dashboard` to recompute the snapshot after external source changes. Never publish a real project's `.genesis` contents as a public demo.

## Compatibility

Maintain the declared Node floor and avoid new runtime dependencies for existing standard-library capabilities. State schema 2 uses additive defaults. Explain any new required field or gate rule in the changelog and migration docs. Proof binds the verifier, so code upgrades can require gates and dependent reviews to be rerun. Compact context is a retrieval view: `--full` opts into full optional records, `--id` retrieves an individual record, and a budget error means required information did not fit.

## Task amendments

`genesis task amend` changes the contract of a never-started queued implementation task during specification planning. It requires an unchanged approved SPEC, no active task or execution authorization, and no running worker, gate or experiment. A task with a manifest, attempts, controls or gate evidence is ineligible. The supported fields are `scope`, `dependencies`, `requirements`, `gates` and `scenarios`. Preserve complete manual-review definitions and review policy.

Use `--from FILE --dry-run` to preview and `--from FILE --apply --expect FP --human NAME --reason TEXT` to apply. The compatibility aliases are `--file`/`--amendment`, `--fingerprint` and `--write`. Unknown options, repeated singleton flags or aliases, conflicting modes, extra positional arguments and missing values reject. The general CLI parser is unchanged.

The closed input schema permits only `version`, `task` and `changes`. Version 1 permits an optional matching `task`; the older form with `task` and `changes` may omit the version. Any supplied version must be numeric 1. A repository-contained regular file is read through a descriptor with a 64 KiB limit and one extra byte to detect overflow. Malformed UTF-8, malformed JSON, duplicate decoded member names, prototype-related keys and nesting beyond 64 levels reject. Schema allowlists reject unknown fields at every object level.

The preview is lock-free and write-free. It reports contract differences, hashes and requirement coverage. Its fingerprint binds exact state, SPEC and input bytes, the target and resulting contract, format version, and verifier source and runtime identity. Apply recomputes it under the writer lock. Validation checks mandatory executable proof, unique gate and scenario IDs, complete scenarios referencing mandatory executable gates, approved requirement references and full plan coverage. Rejected tasks cannot supply missing coverage, and direct or transitive rejected prerequisites block unfinished work. Runtime gates default to a 300-second maximum age.

Scope and input paths are checked component by component without listing directories or reading scope contents. Absolute, traversing, drive-relative, UNC and device paths, backslashes, alternate streams and ambiguous Windows names reject. Existing symbolic links and junctions reject even when they point inside the repository. Missing descendants are allowed only below checked ordinary parents. External filesystem races remain possible.

An effective application atomically replaces `.genesis/project.json` with the changed task and a hash-chained audit event, clearing the live plan check and approval. Run `genesis plan check .` and obtain fresh human plan approval before execution. Restoring an earlier contract does not restore approval. An effective no-op still checks the fingerprint and attribution but preserves state, timestamps and approval.

### State and audit compatibility

Validation uses defaults for absent optional legacy arrays without persisting them. Inferred gate kinds are supplied in the compatibility view to preserve existing task and plan hash serialization. Official saves preserve unknown fields and unchanged legacy field absence. Effective amendments retain untouched historical records.

Versioned events use a full UUID identity and record raw before/after contracts and hashes, plan hashes, input/state/SPEC digests, verifier identity, attribution and superseded approval/check references. Contract hashes exclude `updated_at`. Validation checks versioned provenance, contract hashes, declared changes and the reconstructed fingerprint. Unversioned records remain an unchanged legacy prefix and cannot follow versioned events. Attribution is caller-supplied and is not authenticated. A privileged editor can rebuild or truncate the chain, and target-only records cannot reconstruct every historical plan.

Effective no-ops include equivalent gate defaults or object member order. They still require a current fingerprint and attribution but leave state, timestamps and approvals unchanged.

Writers and recovery use `.genesis-writer.lock` at the physical repository root, including before `.genesis` exists. The lock is excluded from source discovery, manifests and Git status. Keep it out of version control. Use one reviewed Genesis version for all writers during upgrades because mixed versions may disagree on schema, rules or fingerprints.

Atomic replacement uses a same-directory exclusive temporary file, write, `fsync`, close and rename. Windows verification should use disposable repositories to check successful replacement and locked-file, permission, write/flush and rename failures. Verify that the old canonical file remains readable on failure and temporary files are cleaned up. Filesystem and network-share semantics may differ.

## Release process

1. Land a bounded PR with current checks and migration notes. Update `package.json`, the README version badge and `CHANGELOG.md` together. Use SemVer: incompatible public contracts require a major version or an explicitly documented compatibility path.
2. From `main`, run the **Draft release** workflow with a tag matching the package version, such as `v2.3.0`. The workflow validates the tag, checks syntax, runs tests, builds an offline ZIP and writes its SHA-256 checksum.
3. Inspect the draft's notes, commit, ZIP contents and checksum. A draft is not a public release. Edit the notes to the selected version's changes and migration requirements, then publish when ready.
4. Release consumers should verify the checksum and inspect upgrade notes. Never overwrite a published version; issue a patch release. If a release is bad, explain the defect and recommend a known-good version while preparing a fix.

The workflow intentionally runs only from `main`, creates a draft, and does not publish to npm or install into contributors' hosts. It uses `contents: write` only in its release job. Re-running an existing tag fails rather than overwriting its release assets. Repository maintainers may add environment approval rules for their governance needs.

No public release, branch protection rule, maintainer team or response SLA is implied merely by adding this workflow.
