# Feature spec V5.1.0: Git-Pinned Mesh Sources (`gitRef`)

Status: normative for 5.1.0.

Origin: `feature-requests/0005-git-ref-mesh-source.md`. Where the request and this spec differ, this spec wins.

## Decisions

**Release & SemVer**
1. Ship as **5.1.0** (minor SemVer bump; purely additive, zero breaking changes).
2. Preserve Builder's 3-kind model (`main`, ordinary Compose modules, `tester`), service-repo independence (`gitRef` is allowed only on `mesh.json` `services.<alias>`, never in `build.json`), offline determinism (strictly 40-char lowercase hex commit SHAs from the local git object store; never fetch from remotes), and "deploy only what was tested."

**1. Schema & Stage Immutability**
3. `mesh.json` source entries (`services.<alias>` and `<stage>.services.<alias>`) accept an optional `gitRef` field:
   - Pattern: strictly `/^[0-9a-f]{40}$/` (full 40-character lowercase hexadecimal commit SHA). Branch names, tags, short SHAs, `HEAD`, relative specs (`HEAD~1`), uppercase hex, and remote URLs fail schema validation on `services.<alias>.gitRef`.
   - `gitRef` is immutable across mesh stage overlays (`dev`, `prod`, `e2e`): overlays cannot add, change, or remove `gitRef` on an already-declared base source (matching `source` and `variant` immutability rules, throwing `ConfigError` on `<stage>.services.<alias>.gitRef`).
   - Stage-added top-level mesh sources may declare `gitRef` on their initial declaration.
   - Regenerate `schemas/mesh-schema.json` and export updated TypeScript types (`MeshSourceService`, `MeshSourceOverlay`).

**2. Offline Git-Object Materialization & Cache Layout**
4. Repository & path resolution:
   - Resolve `source` relative to `meshDir` via `resolveInsideProject` (rejecting paths escaping `meshDir`; non-existent working-tree paths are permitted so historical directories deleted or renamed at `HEAD` resolve cleanly).
   - Locate the git repository root (`--show-toplevel`) and common git directory (`--git-common-dir`) via `git rev-parse` from `meshDir` so linked and detached git worktrees work identically to primary checkouts.
   - Verify the resolved `source` path lies inside the git repository root and convert it to a normalized POSIX repo-relative path; reject escapes with a `ConfigError` on `services.<alias>.source`.
   - Verify `<gitRef>` is a local commit object (`git cat-file -t <gitRef>` === `commit`). On missing commit, throw a `ConfigError` naming `<gitRef>` and noting shallow clones (suggesting `fetch-depth: 0` or `git fetch --unshallow`).
   - If `meshDir` is not inside a git repository or the `git` executable is unavailable, throw a `ConfigError` explaining that local git is required to resolve `gitRef`.
5. Direct git-object tree extraction (no `git archive`, no external `tar`):
   - Inspect `<gitRef>:<repoRelPath>` via `git ls-tree` to verify the path exists at `<gitRef>` and is either a tree (`040000`) or a submodule gitlink (`160000`); reject missing paths or regular files with a `ConfigError` naming `<alias>`, `<source>`, and `<gitRef>`.
   - Extract files verbatim via `git ls-tree -r -z` + `git cat-file --batch` using a pure-TypeScript writer. This guarantees immunity to `.gitattributes` `export-ignore` / `export-subst` rules, preserves executable bits (`100755` → `0o755`, `100644` → `0o644`), and requires no external `tar` binary.
   - **Pre-write symlink safety:** For every `120000` symlink entry, resolve its target relative to the symlink's parent directory inside the materialized root *before* writing anything to disk. Reject absolute symlink targets and any relative target that escapes the materialized root with a path-safety `ConfigError`, deleting the temporary extraction directory.
   - **Recursive `160000` submodule handling:** When the target path is a `160000` gitlink or contains nested `160000` gitlinks, resolve each submodule's git name from `.gitmodules` at `<gitRef>` (falling back to the submodule subpath), locate its local git object store under `<gitCommonDir>/modules/<name>` (recursing into `modules/<outer>/modules/<inner>` for nested submodules), verify the pinned commit locally, and extract it verbatim into its nested path. If any referenced submodule is uninitialized or its pinned commit is missing locally, fail fast with an actionable `ConfigError` naming the submodule path and pinned commit.
   - Verify `<tree>/build.json` exists after materialization (otherwise throw `ConfigError` naming `<alias>`, `<source>`, and `<gitRef>`).
6. Content-addressed cache & state isolation:
   - Compute deterministic cache key `<sha12>-<hash12>`, where `<sha12>` is `gitRef.slice(0, 12)` and `<hash12>` is the first 12 hex characters of SHA-256 over the normalized repo-relative path plus sorted `subpath=commitSha` entries for all resolved submodules.
   - Cache directory layout: `<meshDir>/.builder/git-sources/<cacheKey>/`
     - `tree/` — strictly immutable materialized snapshot used as `projectDir` and Docker build `context`. Builder never writes `.builder/` state or port allocation files inside `tree/`.
     - `state/` — isolated state root for Phase 1 standalone test runs (`.builder/run*.state`, `.builder/port-allocations.json`).
     - `.materialized` — completion marker written inside a sibling temp directory before atomic `fs.renameSync` into place (if another concurrent process wins the race and `<cacheDir>/.materialized` already exists, clean up temp dir and reuse the cached snapshot).
   - Once `.materialized` exists, subsequent `check`, `up`, `down`, and `export` runs reuse `tree/` without re-extracting.

**3. Pipeline Integration (`check`, `up`, `up test`, `down test`, `export dockerfile`)**
7. `loadMeshSources` and `checkMeshServices`:
   - Resolve every mesh source via a shared `resolveMeshSourceLocation` helper.
   - `checkMeshServices` resolves sources per effective stage via `resolveMeshStage` + `resolveMeshSourceLocation` (rather than scanning raw overlay objects without `gitRef`), deduplicating `checkDockerfileContract` by resolved `projectDir`.
   - Snapshot validation errors (`build.json` schema, `variant` checks, dormant module checks, Compose contracts, `env`/`ARG` collisions) preserve `sourceFile` pointing at the materialized snapshot and contextualize errors with mesh alias and `gitRef` where wrapped.
8. `mesh up test` Phase 1 & `mesh down test` isolation:
   - `runMeshServiceTests` runs Phase 1 standalone tests for every unique `(canonicalSourcePath, gitRef ?? null, variant ?? null)` tuple across base mesh sources (sorted deterministically by mesh alias).
   - Phase 1 standalone runs for a `gitRef` source pass `projectDir: <cacheDir>/tree`, `stateDir: <cacheDir>/state`, and `gitRef` so:
     - Compose project names include `-git-<gitRef.slice(0, 7)>` (`<name>[-<variant>]-git-<sha7>-<stage>`), preventing project and Docker image tag collisions when two mesh aliases mount the same `source` at different commits.
     - Run state and `AUTO` port allocations persist under `<cacheDir>/state/.builder/`, leaving `tree/` byte-for-byte untouched.
   - `mesh down test` (`rootServiceEntriesForCleanup`) deduplicates by `(canonicalSourcePath, gitRef ?? null, variant ?? null)` and passes `stateDir` and `gitRef` into `handleServiceDown("test", ...)`.
   - Phase 2 global E2E and mesh `dev`/`prod` compile through `compileMeshComposition` with each source's `projectDir` set to its materialized `tree/`, naturally namespacing services by mesh alias (`api` vs `api-prev`) and recording `referencedGitSourceKeys` in `RunState`.
9. `mesh export dockerfile` & `--json`:
   - `exportDockerfile` materializes any referenced `gitRef` source if not yet cached, compiles from `tree/`, and returns `context: <cacheDir>/tree` and `gitRef: sourceEntry.gitRef`.
   - `builder mesh export dockerfile <alias|tester> <stage> [--service <name>] --out <path> [--json]` emits:
     `{"context":"<rel-to-meshDir>","dockerfile":"<resolved-out>","dockerignore":<string|null>,"stage":"<stage>","service":"<service>","variant":<string|null>,"gitRef":<string|null>}`
   - `builder service export dockerfile --json` output shape is unchanged (no `gitRef` field).

**4. `builder prune` Cache Cleanup**
10. Extend `builder prune`:
    - When `--lifecycle` is **not** specified and `<projectDir>/.builder/git-sources/` exists, prune snapshot directories not referenced by:
      1. Any source declared in `<projectDir>/mesh.json` across `base`, `dev`, `prod`, or `e2e` (computing cache keys for resolvable `gitRef` entries), OR
      2. Any active `.builder/run*.state` under `<projectDir>/.builder/` (`referencedGitSourceKeys`), OR
      3. Any active `.builder/run*.state` under `<cacheDir>/state/.builder/`.
    - When `--lifecycle <dev|prod|test>` **is** specified, skip `.builder/git-sources/` pruning because git snapshots are not lifecycle-scoped.
    - Respect `--dry-run` (log each stale snapshot directory path that would be removed without deleting it).
    - Outside a directory with `.builder/git-sources/`, no-op cleanly without error.
