# Feature request: `@solid-stack/builder`: git-pinned mesh sources (`gitRef`)

- **Package:** `@solid-stack/builder`
- **Version seen:** 5.0.0
- **Filed:** 2026-12-29 23:16

## Summary

Allow a `mesh.json` source entry to declare an optional immutable 40-character commit SHA (`gitRef`) alongside `source`. Builder materializes that historical snapshot from the local git object store into a deterministic cache directory under `.builder/` and feeds it through the exact same compilation, validation, `mesh up`, `mesh up test`, and `mesh export dockerfile` pipelines as any working-tree source.

This preserves Builder's core invariants:
- **3-kind model** (`main`, ordinary Compose modules, `tester`) remains unchanged.
- **Service-repo independence** remains intact (`build.json` stays self-contained inside its own directory and never reaches upward into a parent repository).
- **Offline determinism** is preserved (full 40-char commit SHAs only, local git objects only, zero network fetches).
- **Deploy only what was tested** holds end-to-end (`export dockerfile` prints the materialized snapshot as `context` so downstream builds produce the exact image Builder tested).

---

## Problem

In systems with a version-routing gateway and concurrent multi-version rollouts (for example, running the current `api` and the previous `api-prev` side-by-side behind `gateway` while clients upgrade, against a shared database using expand-and-contract migrations), a mesh often needs to compose **two versions of the same service simultaneously**:

1. The current working-tree version of `./services/api` (at `HEAD`).
2. A previously released version of `./services/api` (at an immutable commit SHA `<old-sha>`).

Today, every `mesh.json` source (`services.<alias>.source`) resolves strictly to a directory on disk in the current working tree. Teams facing this scenario are forced into bad trade-offs:

- **Duplicate the service directory in git** (copying `./services/api` into `./services/api-prev`), bloating history and inviting accidental edits to frozen code.
- **Maintain multi-version branching inside one codebase**, adding long-lived version dispatch boilerplate and forcing developers to toggle version flags back and forth during testing.
- **Check out and build the previous commit outside Builder** in deployment scripts, breaking Builder's tested-recipe parity and losing the ability for `builder mesh up test` to verify that new database migrations remain backward-compatible with the previous service version before shipping.

---

## Proposal

### 1. Schema: optional `gitRef` on `mesh.json` source entries

Add an optional `gitRef` field to `services.<alias>` in `mesh.json` (same level and immutability rules as `source` and `variant`):

```json
{
  "name": "platform",
  "services": {
    "tester": { "compose": "./e2e/docker-compose.yml", "service": "runner" },
    "gateway": {
      "source": "./services/gateway",
      "publish": ["main.endpoints.http"],
      "extends": {
        "main": {
          "requisites": {
            "source.api": false,
            "api": "dependency",
            "api-prev": "dependency"
          },
          "env": {
            "API_SLOT_A_URL": "${api.source.main.endpoints.http.network_url}",
            "API_SLOT_B_URL": "${api-prev.source.main.endpoints.http.network_url}"
          }
        }
      }
    },
    "api": {
      "source": "./services/api"
    },
    "api-prev": {
      "source": "./services/api",
      "gitRef": "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2",
      "extends": {
        "main": {
          "requisites": {
            "source.db": false,
            "api.source.db": "dependency"
          },
          "env": {
            "DATABASE_HOST": "${api.source.db.endpoints.tcp.network_host}"
          }
        }
      }
    }
  }
}
```

When the previous version is retired (for example, before running a destructive database contract migration), the mesh switches `api-prev` back to a normal working-tree directory (such as a minimal dormant stub service) simply by removing `gitRef` and updating `source`:

```json
"api-prev": {
  "source": "./services/api-dormant"
}
```

#### Schema rules
- `gitRef` must match `/^[0-9a-f]{40}$/` (strictly full 40-character lowercase hexadecimal commit SHA). Branch names, tags, short SHAs, `HEAD`, relative specs (`HEAD~1`), and remote URLs are rejected by Zod/JSON Schema validation.
- Like `source` and `variant`, `gitRef` is **immutable across mesh stage overlays** (`dev`, `prod`, `e2e`). Stage overlays cannot add, change, or remove `gitRef` on an already-declared base source; a stage-added top-level source may declare `gitRef` on its initial declaration.
- `source` continues to resolve relative to `mesh.json`'s directory, and its repository-relative path is computed from the git repository root containing `mesh.json`.
- Field name (`gitRef`) is a suggestion; keeping it as a flat sibling of `source` and `variant` preserves backwards compatibility and gives field-level `ConfigError` `configPath` diagnostics (`services.<alias>.gitRef`).

### 2. Why `mesh.json` and not `build.json`

Putting `gitRef` on `mesh.json` source entries rather than inside `build.json` preserves two foundational Builder invariants:
1. **Service-repo independence:** A service's `build.json` remains strictly scoped to its own directory (`resolveInsideProject` never needs to allow parent traversal into a monorepo root).
2. **Single composition layer:** The historical snapshot at `<gitRef>` already contains its own complete `build.json`. `mesh.json` is already Builder's sole layer for selecting sources, picking `variant`, and applying `extends` overlays—avoiding a two-layer `build.json`-wrapping-`build.json` merge model.

### 3. Materialization, worktrees, and submodule (`160000` gitlink) handling

When `loadMeshSources` encounters a source with `gitRef`:

1. **Locate git repo root (worktree-safe):** Resolve the git top-level and common git dir via `git rev-parse` from `mesh.projectDir` so detached and linked git worktrees (where `.git` is a pointer file, not a directory) work identically to primary checkouts.
2. **Verify commit locally (offline):** Verify `<gitRef>` is an existing commit object in the local git object store (`git cat-file -t <gitRef>` === `commit`). Never fetch from remotes.
3. **Compute safe repo-relative path:** Resolve `source` relative to `mesh.projectDir` and convert to a POSIX path relative to the git repository root. Reject any path escaping the repository root.
4. **Verify tree & handle `160000` gitlinks:**
   - Inspect `git ls-tree <gitRef> -- <repoRelPath>` (and nested tree entries under that subtree).
   - If the path is a normal git tree, extract it deterministically via `git archive <gitRef> <repoRelPath>`.
   - If the path itself is a `160000` gitlink (submodule) or contains nested `160000` gitlinks, look up each pinned submodule commit in the local submodule git object store (under `<gitCommonDir>/modules/<subpath>`) when initialized and archive that exact commit into its nested path. If a referenced submodule is not initialized or its pinned commit is missing locally, fail fast with an actionable `ConfigError` rather than silently materializing an empty directory.
5. **Deterministic content-addressed cache:**
   - Materialize into `<meshDir>/.builder/git-sources/<sha12>-<pathHash>/` (where `<pathHash>` hashes the normalized repo-relative path + any resolved submodule commit SHAs).
   - Extract into a sibling temp directory, verify no symlink target escapes the materialized root, write a completion marker (e.g. `.materialized`), and atomically rename into place so interrupted runs never leave partial snapshots.
   - Because `<gitRef>` is immutable, subsequent `check`, `up`, and `export` runs reuse the cached directory without re-extracting.
6. **Cache cleanup:** Extend `builder prune` (or `.builder/` lifecycle maintenance) to remove stale `.builder/git-sources/*` directories not referenced by the current `mesh.json` or any saved run state.

### 4. Pipeline integration: `check`, `up`, `up test`, `variants`, and `export dockerfile`

Once materialized, the snapshot directory acts as the source's `projectDir` for the rest of Builder's pipeline:

- **`mesh check`:** Loads `<materialized>/build.json`, enforces `variant` presence/validity, validates dormant ordinary modules, checks Compose contracts, and runs closure-scoped `env`/Dockerfile `ARG` collision checks identically to working-tree sources.
- **`mesh up dev|prod`:** Compiles Compose with `build.context` pointing to the materialized snapshot directory so Docker builds the exact `<gitRef>` files (and benefits from Docker layer caching across runs).
- **`mesh up test` Phase 1 & Phase 2 isolation:**
  - Two mesh aliases pointing at the same `source` path with different `gitRef`s (for example `api` at working tree and `api-prev` at `<old-sha>`) will declare the **same** `build.json` `"name"`.
  - Phase 1 source-test deduplication keys must distinguish `(source, gitRef, variant)` so both versions are tested cleanly rather than deduplicated into one.
  - Phase 1 standalone runs must keep per-snapshot `.builder/run*.state` isolated from `<workingTreeSource>/.builder/` and ensure the state directory is writable even if extracted snapshot files are marked read-only.
  - Phase 2 global E2E namespaces services by mesh alias (`api` vs `api-prev`) as today, allowing both versions to run concurrently against the mesh's shared dependencies (e.g. current database migrations) and be verified by the global `tester`.
- **`mesh export dockerfile` (including `--json`):**
  - `builder mesh export dockerfile <alias> <stage> [--service <name>] --out <path> [--json]` materializes the snapshot if not already cached, compiles from it, and emits the materialized snapshot directory as `"context"` (alongside `"dockerfile"`, `"dockerignore"`, `"stage"`, `"service"`, `"variant"`, and optionally `"gitRef": "<sha>" | null`).
  - Preserves Builder's core export guarantee: running `docker build -f <dockerfile> <context>` builds the exact `<gitRef>` tree that Builder tested—never accidentally building `HEAD`'s working-tree files.
  - Continues to require no Docker daemon (only the `git` CLI when `gitRef` is declared) and rejects all CLI value overrides.

---

## Failure Cases (All-or-Nothing)

Every failure exits non-zero, writes no exported file, and reports a structured `ConfigError` naming `sourceFile`, `configPath`, and cause:

| Condition | Expected Failure |
|---|---|
| `gitRef` is not a 40-char lowercase hex SHA (branch, tag, short SHA, `HEAD`, uppercase) | Schema validation error on `services.<alias>.gitRef` |
| `gitRef` added, modified, or removed in `dev` / `prod` / `e2e` overlay on an existing base source | Immutability `ConfigError` on `<stage>.services.<alias>.gitRef` |
| `mesh.json` is not inside a git repository, or `git` executable is unavailable | `ConfigError` explaining git is required to resolve `gitRef` |
| Commit `<gitRef>` is not present in local git objects | `ConfigError` naming `<gitRef>` and noting shallow clones (e.g. CI `fetch-depth: 1`, suggest `fetch-depth: 0` or `git fetch --unshallow`) |
| `source` path escapes the git repository root | Path-safety `ConfigError` on `services.<alias>.source` |
| `source` path does not exist at `<gitRef>`, is a regular file, or has no `build.json` at `<gitRef>` | `ConfigError` naming `<alias>`, `<source>`, and `<gitRef>` |
| `source` path is or contains an uninitialized `160000` git submodule (or missing submodule commit object) | `ConfigError` naming the submodule path and pinned commit instead of silently extracting an empty folder |
| Extracted archive contains a symlink escaping the materialized root | Path-safety `ConfigError`; temp extraction dir removed |
| Snapshot's `build.json` fails current Builder validation (missing `variant`, broken dormant module, `env`/`ARG` collision, invalid Compose contract) | Standard Builder `ConfigError` attributing `sourceFile` to the materialized snapshot and naming `<alias>` + `<gitRef>` |

---

## Out of Scope

- Adding `gitRef` inside `build.json` (breaks service-repo independence).
- Remote git URLs, network `git fetch`/`git clone`, or git credentials/SSH auth.
- Mutable refs (branch names, tags, `HEAD`, `HEAD~N`).
- Automatic git-history discovery (such as searching history for the latest commit matching a version file); commit SHAs must be explicitly pinned in `mesh.json`.
- Deployment routing, slot management, or cloud hosting behavior.

---

## Alternatives Considered

| Alternative | Why not |
|---|---|
| Wrapper `build.json` inside a sibling directory referencing a root git hash | Forces `build.json` to escape its own directory (`..`), breaking Builder's service-repo independence and creating a two-layer `build.json`-inside-`build.json` merge model. |
| String template syntax inside `source` (e.g. `"{{gitref:<sha>}}:./services/api"`) | Introduces a `{{...}}` micro-DSL foreign to Builder, weakens Zod/JSON Schema validation and IDE autocomplete, and loses field-level `configPath` diagnostics. |
| Duplicating the old service directory in git | Bloats repository history, creates merge/lint noise on frozen code, and invites accidental drift. |
| Checking out and building old commits in external deployment scripts | Splits build truth across two tools, violates Builder's "deploy only what was tested" guarantee, and prevents `mesh up test` from testing the old version alongside current dependencies. |

---

## Acceptance Criteria

- [ ] `mesh.json` accepts optional `gitRef` (`/^[0-9a-f]{40}$/`) on `services.<alias>`, reflected in regenerated `schemas/mesh-schema.json` and public TypeScript types.
- [ ] `gitRef` is immutable across `dev` / `prod` / `e2e` overlays; non-40-char refs (branches, tags, `HEAD`, short SHAs) fail schema validation.
- [ ] `builder mesh check` materializes `<gitRef>:<source>` offline (including inside linked/detached git worktrees), runs full `build.json`, `variant`, dormant-module, and `env`/`ARG` collision validation on the snapshot, and fails cleanly on missing commits (shallow clone hint), missing paths, escaping symlinks, and uninitialized `160000` submodules.
- [ ] A mesh mounting the same `source` twice—once from the working tree and once with `gitRef`—compiles and runs both versions concurrently in `mesh up prod` and `mesh up test` Phase 2, and runs Phase 1 standalone source tests for both without state or project-name collisions.
- [ ] `builder mesh export dockerfile <alias> <stage> [--service <name>] --out <path> [--json]` returns the materialized snapshot directory as `"context"`, and building that exported Dockerfile from the printed `"context"` produces the exact image built from `<gitRef>` (not `HEAD`'s working tree).
- [ ] `builder prune` cleans up unused `.builder/git-sources/` snapshots without deleting snapshots referenced by the current mesh or active saved runs.
- [ ] Fast conformance tests cover schema, immutability, path safety, worktree/submodule resolution, and failure cases; Docker acceptance tests verify two concurrent versions of the same service (working tree + `gitRef`) in `mesh up test` and `mesh export dockerfile --json`.
- [ ] Public docs (`docs/reference/mesh-json.md`, `docs/reference/dockerfile-export.md`, `docs/reference/cli.md`) are updated and registered in `docsManifest`.
