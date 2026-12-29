# Session memory: Builder 5.1.1 (as of 2026-12-30)

Repo: `/home/erwin/Documents/solid-stack-digital/test/ssd-ecosystem/builder` (`@solid-stack/builder`, a strict, technology-agnostic CLI compiling `build.json` / `mesh.json` to Docker Compose). Not graphified.

## Current state

- Active branch `feat/githashsource` at `9269579` (plus uncommitted `5.1.1` bump + `docs/migration/v5.0-to-v5.1.md`), version **5.1.1** in `package.json` (`5.1.0` already published on npm). Branch `main` is at `bd8e929` (has `00_PLAN.md`; `01_FIX_PLAN.md` + `02_FIX_PLAN.md` are on `feat/githashsource` ready to merge). Latest git tag: `v4.0.0`.
- Verified on `feat/githashsource` (`9269579`):
  - `pnpm typecheck`, `pnpm check:no-console`, `pnpm check:v3-no-legacy`: PASS; fresh `dist/bin.js` (`5.1.0`).
  - `pnpm test:v3:fast`: **574/574** fast tests passed across 43 files (`458` fast families + `20` Docker = **478** catalog IDs, **61/61** invariants).
  - `tests/v3/docker/gitRefMeshSource.test.ts`: **2/2** passed (`[GIT14]` `24.8s` + `[GIT15]` `1.8s`, zero leaked resources).
- **V5.1.0 code is audited and clean; merge to `main` + full `pnpm run prepublishOnly` remaining before release.**

## Next steps

1. Commit `memory-main.md`, merge `feat/githashsource` into `main`, rebuild `dist/` (`pnpm build`), and run full `pnpm run prepublishOnly` (all 43 fast + 11 serial Docker test files + `prepublish-check`).
2. Push `main` / tag `v5.1.0` / publish (`make publish`) when ready.
3. Downstream projects (`yipsy-io` etc.) upgrading from `4.x` → `5.1.0`: follow `docs/migration/v4.1-to-v5.0.md` (fix `env`/Dockerfile `ARG` collisions, broken dormant ordinary modules, and valueless Compose `build.args`; adopt `variants`, generalized `export dockerfile --service/--json`, `tester.requisites`, `service run`, and `mesh.json` `gitRef`), plus one-time manual `docker image prune` + `docker volume prune` if upgrading from pre-4.1.

## Mission & core philosophy

- **3-kind model:** `main` (canonical `dev`/`test`/`prod` Dockerfile; sole owner of `EXEC_MODE`, `INFRA_MODE`, `buildArgs`, `override-compose`), ordinary Compose modules (atomic reusable units), and `tester` (separate E2E consumer).
- **Graph invariant:** *"Declared services are possibilities. Requisites define reachability. Reachable services materialize. Ordering requisites define when consumers may proceed. References configure services but never create graph edges."*
- **Service-repo independence:** Every service builds, runs, tests, and exports independently; `mesh.json` composes via explicit `extends` rewrites, `variant` selection, and optional `gitRef` pinning (`build.json` never references git or parent dirs).
- **Deploy only what was tested:** Build env decides *what the app is*; runtime env decides *how/where it runs*. Export is deterministic, all-or-nothing, and rejects CLI value overrides (`--build-arg`, `--cmd`, `--env`).

## Release history & artifacts

- **5.1.0 (Git-pinned mesh sources `gitRef` — additive minor):**
  - Origin: imported `feature-requests/0005-git-ref-mesh-source.md` from `../yipsy-io/docs/feature-requests/solid-stack-builder-git-ref-mesh-source.md` (`7a74f01`).
  - Spec: `.docs/specs_v3/feature_spec_v5.1.0.md`. Migration: `docs/migration/v5.0-to-v5.1.md`.
  - Plans (all executed via worktrees):
    - `.docs/execution_docs/11-implement_v5.1/00_PLAN.md` (`bd8e929` on `main`) — `gitRef` schema/immutability, direct git-object materializer, mesh pipeline/export/prune integration, Docker tests, docs, `5.1.0` bump.
    - `.docs/execution_docs/11-implement_v5.1/01_FIX_PLAN.md` (`1bedc6a` on `feat/githashsource`) — chained symlink & `.gitmodules` containment guards, `ENOENT`-only missing-git error, `--` pathspec, single-pass `ls-tree`, 200-OID chunked `cat-file --batch`, `gitRef` in variant errors, single-pass `checkMeshServices`, read-only `mesh down test` + orphan recovery, per-stage `pruneGitSourceCache`, strict `DockerPruneSpawner`, `[MSH05]` + `CHANGELOG.md` alignment, strengthened `[GIT06]`/`[GIT07]`/`[GIT10]`/`[GIT11]`/`[GIT13]`.
    - `.docs/execution_docs/11-implement_v5.1/02_FIX_PLAN.md` (`9269579` on `feat/githashsource`) — iterative raw-segment `resolveSymlinkSegments` (fixing dangling chained-symlink lexical collapse), per-file `try/catch` + `removeHostPortAllocations` in `discoverOrphanedGitSourceStates`, fresh `dist/bin.js` + live `[GIT14]`/`[GIT15]` pass.
  - Key new/updated code: `src/core/mesh/{gitCommandRunner,gitModulesParser,materializeGitSource,resolveMeshSourceLocation,pruneGitSourceCache}.ts`, `src/core/mesh/{meshSchema,types,loadMeshSources}.ts`, `src/core/mesh/checkers/checkMeshServices.ts`, `src/core/mesh/runners/{runMeshServiceTests,runMeshTestE2e}.ts`, `src/core/config/{resolveMeshStage,types}.ts`, `src/core/composition/{compileServiceComposition,compileGraphComposition,types}.ts`, `src/core/runners/{runTestUnit,runTestE2e,runLongLived}.ts`, `src/core/dockerfile/exportDockerfile.ts`, `src/core/dockerPrune.ts`, `src/commands/{mesh/commands/down,mesh/commands/export,service/commands/down,prune}/`, `src/utils/{projectName,runState}.ts`, `schemas/mesh-schema.json`.
  - Tests: `[GIT01]`–`[GIT13]` (`tests/v3/gitRefMeshSource.test.ts`), `[GIT14]`–`[GIT15]` (`tests/v3/docker/gitRefMeshSource.test.ts`).
- **5.0.0 (Recipe export parity, stage-aware `variants`, runnable dormant modules & `env`/`ARG` collision checks, `9ab1eba`):**
  - Origin: `feature-requests/0004-complete-recipe-parity-and-variants.md` (`1aa1642`). Spec: `.docs/specs_v3/feature_spec_v5.0.0.md`. Migration: `docs/migration/v4.1-to-v5.0.md`.
  - Plans: `.docs/execution_docs/10-implement_v5.0/{00_PLAN,01_FIX_PLAN,02_FIX_PLAN,03_BUDGET_FIX_PLAN}.md` (`e054e5d`, `800e054`, `f91361b`, `3f4193e`), plus flake fixes `1aa1642`, `9ab1eba`.
  - Key code: `variants.ts`, `extractLocalBuild.ts`, `validateDormantModules.ts`, `runServiceModule.ts`, `src/commands/service/commands/run/`, `assertBuildArgs.ts`, `renderExport.ts`, `exportDockerfile.ts`.
  - Tests: `[VAR01]`–`[VAR15]`, `[DRM01]`–`[DRM16]`, `[COL01]`–`[COL08]`, `[EXP17]`–`[EXP27]`.
- **4.1.0 (Automatic Docker cleanup & scoped `builder prune`, `fbe5458`):**
  - Spec: `.docs/specs_v3/feature_spec_v4.1.0.md`; migration: `docs/migration/v4.0-to-v4.1.md`; plans: `.docs/execution_docs/09-implement_v4.1/{00_PLAN,01_FIX_PLAN,02_PERF_FIX_PLAN}.md`; code: `dockerPrune.ts`, `teardownCompose.ts`, `composeCleanup.ts`.
- **4.0.0 (Build-time modes & Dockerfile export, tagged `v4.0.0`):**
  - Spec: `.docs/specs_v3/feature_spec_v4.0.0.md`; migration: `docs/migration/v3.3-to-v4.0.md`; code: `src/core/dockerfile/`, `interpolateBuildArgs.ts`.

## Key architectural decisions

**5.1.0 Git-Pinned Mesh Sources (`gitRef`)**
- **Schema & immutability:** Optional `gitRef` on `mesh.json` `services.<alias>` only (never `build.json`), strictly `/^[0-9a-f]{40}$/` (no branches/tags/short SHAs/HEAD/URLs), immutable across `dev`/`prod`/`e2e` overlays (stage-added sources may declare `gitRef`).
- **Direct git-object materialization (no `git archive`, no `tar`):** Uses thin `GitCommandRunner` (`--show-toplevel --git-common-dir` for linked/detached worktrees, offline `cat-file -t` with shallow-clone hint, single-pass `ls-tree -r -z` + `"--"` pathspec, 200-OID chunked `cat-file --batch`, `ENOENT`-only missing-git error). Immune to `.gitattributes` `export-ignore`/`export-subst`, preserves `0o755`/`0o644` modes, supports historical paths deleted/renamed at `HEAD`, resolves recursive `160000` submodules via `.gitmodules` + `assertSafeSubmoduleGitDir` (`isPathInside`), and validates symlinks pre-write (`assertSafeSymlinkTarget`) AND post-write via raw-segment iterative `resolveSymlinkSegments` (`MAX_SYMLINK_HOPS = 40`, blocking dangling chained symlink escapes and cycles).
- **Cache layout & Phase 1/2 isolation:** Content-addressed `<meshDir>/.builder/git-sources/<sha12>-<hash12>/{tree,state,.materialized}` via sibling `.tmp-*` + atomic rename. `tree/` stays byte-for-byte immutable; Phase 1 `runTest` stores `.builder/run*.state` and `AUTO` port allocations in sibling `state/` via internal `stateDir` override. `deriveProjectName` appends `-git-<sha7>` when `gitRef` is set. `runMeshServiceTests` deduplicates Phase 1 by `(canonicalSourcePath, gitRef ?? null, variant ?? null)` (updated `[MSH05]` + `CHANGELOG.md`). `checkMeshServices` runs single-pass per stage (`loadMeshSources` → `applyMeshExtends` → `compileGraphComposition` → `validateDormantMeshModules`).
- **Read-only `mesh down test`, `export dockerfile --json`, & `builder prune`:**
  - `handleMeshDown("test")` uses read-only `tryResolveGitSourceCacheKey` per entry inside individual `try/catch` (never materializes snapshots during `down`, falls back to `canonicalSourcePath` when `tree/build.json` is absent so project names don't degrade to `"tree"`), and scans orphaned `.builder/git-sources/*/state/.builder/run*.state` (per-file `try/catch` warning on corrupt state, clearing `allocatedEndpointKeys` + `run.state`).
  - `mesh export dockerfile --json` emits `"gitRef": <sha|null>` with `"context"` pointing to `.builder/git-sources/<key>/tree`; `service export dockerfile --json` is unchanged.
  - `builder prune` supports `-C, --project-dir <dir>` and strict `DockerPruneSpawner`; when `--lifecycle` is omitted, removes stale `.builder/git-sources/*` not referenced by `mesh.json` (per-stage resilient `try/catch`), root `run*.state` (`referencedGitSourceKeys`), or `<cache>/state/.builder/run*.state` (skipped when `--lifecycle` is set; honors `--dry-run`).

**5.0.0 Recipe Export Parity, Variants, Dormant Modules & Collision Checks**
- **Generalized `export dockerfile` & `--json`:** Supports `--service <name>` (default `main`; reachable/dormant ordinary modules + `tester`), `--variant <name>`, and `--json` (suppresses banner in `src/cli.ts`, emits `{ context, dockerfile, dockerignore, stage, service, variant }` + `gitRef` on mesh). `mesh export dockerfile tester <stage>` rejects `--service` (exit 2); `<source> <stage> --service tester` rejected (exit 2). Targetless Dockerfiles target final stage with no appended `FROM`; non-`main` builds don't require `EXEC_MODE`/`INFRA_MODE`. `.dockerignore` checks `${dockerfile}.dockerignore` then `<context>/.dockerignore`. Valueless Compose `build.args` rejected across `main` overrides, ordinary modules, and `tester`. Returns `compiled.testerBuild`/`serviceBuilds` directly (no `$$` double-unescape).
- **Stage-aware `variants`:** Optional non-empty `variants` in `build.json` (`Record<identifier, { services?, dev?, prod?, test?, e2e? }>`). Merge: `base → variant.base → stage → variant.stage → isolated overlays → override-compose → Builder` (+ mesh `extends`). `buildArgs` remains `main`-only. `mesh.json` `variant` immutable, required iff source declares `variants`. Omitting `--variant` on multi-variant repos checks/tests all sorted variants, fails exit 2 on `up dev|prod`, `down`, `run`, `export`; passing `--variant` when none declared fails exit 2. Pre-Docker validation runs before Hadolint/Conftest. Project names append `-<variant>`; run state isolates via `.builder/run.<variant>.state`; `export env` defaults to `.env.<stage>.<variant>.resolved`.
- **Dormant ordinary modules:** `tester.requisites` in `build.json` and `mesh.json` (`<source>.source.<ordinary>` only; `false` deletions validated in `buildDeclaredGraph`), materialized only in `e2e`, excluded from `main` closure; `testerOnly` nodes obey exact edge kinds. `builder service run <service> [stage]` (default `prod`, rejects `main`/`tester` exit 2) runs `<service>` as sole integrated root, forbids non-`"no"` `restart`, isolates project `<name>[-<variant>]-run-<service>[-<stage>]`, never touches `.builder/run*.state`, streams logs live, propagates exit code. `check` / `mesh check` validate dormant modules (`validateDormantModules.ts`, `healthRequired: false, prerequisite: false`).
- **`env` vs Dockerfile `ARG` collisions:** Closure-scoped (`closureArgNames ∪ globalFromVarNames`) across all local-build services (including helpers in multi-service ordinary modules and `tester`, skipping image-only/remote/`dockerfile_inline`), checking all user runtime env sources. Exempt: predefined proxy/`BUILDKIT_*`, platform args, Builder-injected `PORT` on `main`, and Dockerfile `ENV FOO=$FOO` without user runtime `env`.

**4.1.0 Cleanup & Prune**
- **Labels:** `dev.solidstack.builder.{owned="true",lifecycle="dev"|"prod"|"test"}` stamped on `service.labels`, `service.build.labels` (after `mainBuilds`/`serviceBuilds` capture `buildKeys`), and non-external networks/volumes.
- **Teardown:** `dev`/`prod` (`removeVolumes: false`) run `rm -s -f -v` before `down --remove-orphans` (clears anonymous volumes, preserves named); `down test*` defaults `removeVolumes: true`. Post-teardown dangling-image prune for active lifecycle (skipped when `silent: true`). Opt-in `--clean-images` (`--rmi local`) on `service up test*` / `mesh up test` / `service run`.
- **Extended `builder prune`:** Default prunes containers, networks, dangling images (+ stale `.builder/git-sources/` when `--lifecycle` omitted); `-v/--volumes` adds `volume prune -f -a --filter ...`; `--images` adds `-a`; `--all` = `--volumes` + `--images` (never `--build-cache`); `--lifecycle` scopes Docker filters and skips git-source cache; `--build-cache` is host-wide opt-in rejecting `--lifecycle` (exit 2).

**4.0.0 Modes & Export**
- `EXEC_MODE` / `INFRA_MODE` are build args only (users cannot set them; `ENV` rejected in closure; `ONBUILD ARG`/`ENV` rejected; `PORT` stays runtime). All mode + user build args must be declared in target closure (`FROM`, `COPY --from`, `RUN --mount from=`).

## User preferences for plans

- **MANDATORY — ALWAYS invoke superpowers skills every single time:** Only **1** plan-writing skill exists (`superpowers-writing-plans`). ALWAYS read `.agents/skills/superpowers-writing-plans/SKILL.md` (and `superpowers-brainstorming` / `superpowers-verification-before-completion` as applicable) BEFORE creating ANY plan — including fix plans — and follow its exact structure strictly: exact header (`Goal`, `Architecture`, `Tech Stack`, `Spec`, `Global Constraints`, `Review Focus`), `Files`, `Interfaces` (`Consumes`/`Produces`), strict 5-step TDD on EVERY task (`Write the failing test` with complete runnable assertions → `Run test to verify it fails` → `Implement` → `Run test to verify it passes` → `Commit`), never non-TDD tasks or commented test stubs, plus full Self-Review. Never fall back to an ad-hoc plan format.
- Ask clarifying questions first when anything is unsettled; lock all decisions in the plan.
- No subagents. No `pnpm test` / `make test` as a gate between tasks; run only affected tests; no repeated initial checks.
- Merge tasks into bigger, efficiently ordered changes; very strict types (no `any`, no `as unknown as`, no `!`, `readonly` interfaces, exhaustive `never` switches); descriptive names; keep infra/persistence pure (guards/logic in core TS); concise docs with rationale; full edge-case coverage.
- Do not write a plan until asked. Backwards compatibility is not required when a clean migration is better.

## Lessons & gotchas

- **Catalog & docs manifests:** New test IDs require registering in `tests/v3/requirementsCatalog.ts` (`dockerCases` for Docker tests) and updating hardcoded count in `tests/conformance/v3-requirements.test.ts` (currently **478**). New `docs/**/*.md` files must be added to `tests/v3/support/docsManifest.ts`.
- **Git & symlink subtleties:**
  - `git archive` honors `.gitattributes` `export-ignore`/`export-subst` — use `git ls-tree -r -z` (with `"--"` pathspec separator) + chunked `git cat-file --batch` instead.
  - `path.join`/`path.resolve` call `path.normalize` internally and lexically collapse `link/..` before symlink dereference — always walk raw unnormalized path segments when validating dangling chained symlinks (`resolveSymlinkSegments`).
  - Only `spawnError.code === "ENOENT"` means missing `git`; other codes (e.g. `ENOBUFS`) must report the real failure.
- **Package manager & vitest:** Always use `pnpm exec vitest ...` (never `npx`, which fails `devEngines.packageManager`). Fast tests forbid `docker`/`curl`/`wget`/`npm`/`pnpm` (`noExternal.setup.ts`; `checkDockerfileContract` invokes `docker run ... conftest`, while `assertMainDockerfileContract` is the pure-TS contract validator). Fast tests have `testTimeout: 2000` across 4 workers — avoid `"AUTO"` ports in fast workflow tests and pass `checkPorts` mock into `finite` adapters. `basicDockerfile()`/`writeBasic()` default to `args = []`.
- **Docker Engine & test suite quirks verified live:**
  - Keep `vitest.v3-docker.config.ts` serial (`fileParallelism: false, maxWorkers: 1`): parallel `AUTO`-port workers race on `AUTO_PORT_SCAN_START = 20000`. Warmed budget in `scripts/test-v3.ts` is **300s**.
  - `dist/` is gitignored — after merging worktree commits to the parent branch, ALWAYS run `pnpm build` in the parent checkout before running Docker tests that invoke `dist/bin.js` (`[GIT15]`, `[EXP27]`, etc.).
  - Untracked files on the parent branch are not inherited by git worktrees — commit imported feature requests / specs / plans before spawning worktrees.
  - Very fast finite runner containers (`exit 0` in 1ms) can exit before `docker compose logs --follow` attaches, stalling 10s on `FOLLOW_DRAIN_MS`; add a short `sleep 0.2; echo ...` in fixture runners.
  - Anonymous volumes carry `com.docker.volume.anonymous=`; `docker volume prune --filter label=...` on Docker >= 23 requires `-a`; BuildKit ignores comment-only Dockerfile edits; PID 1 needs explicit `SIGTERM`/`SIGINT` → `os._exit(0)`; running `pnpm test:v3:prepare` in a worktree invalidates parent `.builder/test-images.json` until re-run in parent.
- `.docs/EXECUTION_MODEL.md` sections 2–7 and legacy `tests/docker-acceptance/*.test.ts` / `tests/teardown-volumes-regression.test.ts` are historical V2 (not part of `vitest.v3*.config.ts`).
