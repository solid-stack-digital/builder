# Session memory: Builder 5.0.0 (as of 2026-12-27)

Repo: `/home/erwin/Documents/solid-stack-digital/test/ssd-ecosystem/builder` (`@solid-stack/builder`, a strict, technology-agnostic CLI compiling `build.json` / `mesh.json` to Docker Compose). Not graphified.

## Current state

- Branch `main` at `9ab1eba` (19 commits ahead of `origin/main` at `fbe5458`), version **5.0.0** in `package.json`. Latest git tag: `v4.0.0` (`v4.1.0` and `v5.0.0` not tagged/pushed yet).
- Verified on `main` via `pnpm run prepublishOnly`:
  - `579/579` tests passed (`561` fast across 42 files + `18` Docker across 10 serial files), `463` catalog families, `61/61` invariants, `prepublish-check` (`pnpm pack --dry-run`) OK.
  - Total verification time: **186.5s** (Docker batch **154.6s**, inside the **300s** budget in `scripts/test-v3.ts`).
- **Code is deployment ready.**

## Next steps

1. Push `main` / tag `v5.0.0` / publish (`make publish`) when ready.
2. Downstream projects (`yipsy-io` etc.) upgrading from `4.x` → `5.0.0`: follow `docs/migration/v4.1-to-v5.0.md` (fix any `env`/Dockerfile `ARG` collisions, broken dormant ordinary modules, and valueless Compose `build.args`; adopt `variants`, generalized `export dockerfile --service/--json`, `tester.requisites`, and `service run`), plus one-time manual `docker image prune` + `docker volume prune` if upgrading from pre-4.1.

## Mission & core philosophy

- **3-kind model:** `main` (canonical `dev`/`test`/`prod` Dockerfile; sole owner of `EXEC_MODE`, `INFRA_MODE`, `buildArgs`, `override-compose`), ordinary Compose modules (atomic reusable units), and `tester` (separate E2E consumer).
- **Graph invariant:** *"Declared services are possibilities. Requisites define reachability. Reachable services materialize. Ordering requisites define when consumers may proceed. References configure services but never create graph edges."*
- **Service-repo independence:** Every service builds, runs, tests, and exports independently; `mesh.json` composes via explicit `extends` rewrites and `variant` selection.
- **Deploy only what was tested:** Build env decides *what the app is*; runtime env decides *how/where it runs*. Export is deterministic, all-or-nothing, and rejects CLI value overrides (`--build-arg`, `--cmd`, `--env`).

## Release history & artifacts

- **5.0.0 (Recipe export parity, stage-aware `variants`, runnable dormant modules & `env`/`ARG` collision checks):**
  - Origin: imported `feature-requests/0004-complete-recipe-parity-and-variants.md` from `yipsy-io` (`1aa1642`).
  - Spec: `.docs/specs_v3/feature_spec_v5.0.0.md`. Migration: `docs/migration/v4.1-to-v5.0.md`.
  - Plans (all executed via worktrees & merged into `main`):
    - `.docs/execution_docs/10-implement_v5.0/00_PLAN.md` (`e054e5d`) — full V5.0.0 implementation
    - `.docs/execution_docs/10-implement_v5.0/01_FIX_PLAN.md` (`800e054`) — mesh export `variant` consistency, `--service tester` guard, multi-service `env`/`ARG` collision parity, `main` override valueless `build.args`, mesh `deletedTesterRequisites`, pre-Docker `--variant` validation, fixture isolation, `[VAR15]` SIGTERM
    - `.docs/execution_docs/10-implement_v5.0/02_FIX_PLAN.md` (`f91361b`) — `[CMP05]`/`[CMP16]` fixture `ARG FLAVOR`, omitted-stage `service up` variant guard, `exportDockerfile` double-unescape fix, `[VAR15]`/`[DRM15]` Docker timing
    - `.docs/execution_docs/10-implement_v5.0/03_BUDGET_FIX_PLAN.md` (`3f4193e`) — warmed verification budget `180s → 300s` in `scripts/test-v3.ts` + `CLAUDE.md` V5 refresh
    - Final test flake fixes on `main`: `1aa1642` (fixed port in `[VAR11]` avoiding 7× `spawnSync(node)` port probes), `9ab1eba` (`checkPorts` mock in `meshWorkflowMatrix.test.ts` `finite` adapters).
  - Key new/updated code: `src/core/config/variants.ts`, `src/core/composition/extractLocalBuild.ts`, `src/core/composition/validateDormantModules.ts`, `src/core/runners/runServiceModule.ts`, `src/commands/service/commands/run/`, `src/core/config/{resolveBuildStage,resolveMeshStage,serviceGraph}.ts`, `src/core/composition/{compileGraphComposition,compileTester,composeEnvironment,validateOverrideCompose}.ts`, `src/core/dockerfile/{assertBuildArgs,renderExport,exportDockerfile}.ts`, `src/utils/{projectName,runState}.ts`, `src/cli.ts`, `schemas/*.json`.
  - Tests: `[VAR01]`–`[VAR14]` (`tests/v3/variants.test.ts`), `[DRM01]`–`[DRM14]` (`tests/v3/dormantModules.test.ts`), `[COL01]`–`[COL08]` (`tests/v3/envArgCollision.test.ts`), `[EXP17]`–`[EXP26]` (`tests/v3/exportDockerfile.test.ts`), `[EXP27]`/`[VAR15]`/`[DRM15]`/`[DRM16]` (`tests/v3/docker/v5Features.test.ts`).
- **4.1.0 (Automatic Docker cleanup & scoped `builder prune`, merged at `fbe5458`):**
  - Spec: `.docs/specs_v3/feature_spec_v4.1.0.md`; migration: `docs/migration/v4.0-to-v4.1.md`; plans: `.docs/execution_docs/09-implement_v4.1/{00_PLAN,01_FIX_PLAN,02_PERF_FIX_PLAN}.md`; code: `src/core/dockerPrune.ts`, `teardownCompose.ts`, `composeCleanup.ts`.
- **4.0.0 (Build-time modes & Dockerfile export, merged & tagged `v4.0.0`):**
  - Spec: `.docs/specs_v3/feature_spec_v4.0.0.md`; migration: `docs/migration/v3.3-to-v4.0.md`; code: `src/core/dockerfile/`, `src/core/composition/interpolateBuildArgs.ts`.

## Key architectural decisions

**5.0.0 Recipe Export Parity, Variants, Dormant Modules & Collision Checks**
- **Generalized `export dockerfile` & `--json`:** Supports `--service <name>` (default `main`; supports reachable & dormant ordinary modules and `tester`), `--variant <name>`, and `--json` (suppresses `builder v...` banner in `src/cli.ts`, emits `{ context, dockerfile, dockerignore, stage, service, variant }`). `mesh export dockerfile tester <stage>` exports global mesh tester (rejects `--service`, exit 2); `mesh export dockerfile <source> <stage> --service tester` is rejected (exit 2). Mesh export consistently reports `sourceEntry.variant` across `main`/materialized/dormant. Targetless Dockerfiles target the final stage with no appended `FROM`; non-`main` builds don't require `EXEC_MODE`/`INFRA_MODE`. `.dockerignore` checks `${dockerfile}.dockerignore` then `<context>/.dockerignore`. Valueless Compose `build.args` (`["FOO"]` / `{ FOO: null }`) are rejected on export across `main` overrides, ordinary modules, and `tester`. `exportDockerfile` passes `interpolate` into compilation and returns `compiled.testerBuild`/`serviceBuilds` directly (never double-unescaping `$$`).
- **Stage-aware `variants` (Cartesian `Variants × Stages`):** Optional non-empty `variants` in `build.json` (`Record<identifier, { services?, dev?, prod?, test?, e2e? }>`). Merge order: standalone `base → variant.base → stage → variant.stage → stage.on-inframode-isolated → variant.stage.on-inframode-isolated → override-compose → Builder`; mesh adds `mesh base extends → mesh stage extends → Builder`. `buildArgs` remains `main`-only. `mesh.json` source `variant` is immutable across mesh stages, required iff source declares `variants`. CLI: omitting `--variant` on multi-variant repos checks/tests all variants sequentially (sorted), fails exit 2 on `up dev|prod`, `down`, `run`, `export`; passing `--variant` when none declared fails exit 2. Pre-Docker validation runs before Hadolint/Conftest (`checkInfra` & `service` `preAction`, including omitted-stage `service up`). Project names append `-<variant>`; run state isolates via `.builder/run.<variant>.state`; `export env` defaults to `.env.<stage>.<variant>.resolved`.
- **Dormant ordinary modules:**
  - `tester.requisites` allowed in `build.json` (ordinary targets) and `mesh.json` (`<source>.source.<ordinary>` only; `false` deletions validated in `buildDeclaredGraph`). Materializes only in `e2e`; `main`'s closure excludes `testerOnly` nodes. `mainReachable` nodes keep implicit tester wait; `testerOnly` nodes obey exact edge kinds (`requirement` = materialize without wait/healthcheck; `dependency` = `service_healthy`; `prerequisite` = `service_completed_successfully`).
  - `builder service run <service> [stage]` (default `prod`, rejects `main`/`tester` exit 2) evaluates `<service>` as sole integrated root, forbids non-`"no"` `restart`, uses isolated project name `<name>[-<variant>]-run-<service>[-<stage>]`, never touches `.builder/run*.state`, streams representative logs live, propagates exit code, and follows 4.1.0 lifecycle teardown rules.
  - `builder check` / `builder mesh check` validate all declared dormant ordinary modules (`validateDormantModules.ts`, `healthRequired: false, prerequisite: false`) while stage compilation keeps V3 reachability intact.
- **`env` vs Dockerfile `ARG` collisions:** Closure-scoped (`closureArgNames ∪ globalFromVarNames`) across all local-build services (including every helper container in multi-service ordinary modules and `tester`, skipping image-only/remote/`dockerfile_inline`), checking all user runtime env sources (`build.json`, `mesh.json`, override/Compose `environment`, `.env.*`, Compose `env_file`). Exempt: predefined proxy/`BUILDKIT_*`, platform args (`TARGETPLATFORM`, etc.), Builder-injected `PORT` on `main`, and Dockerfile `ENV FOO=$FOO` without user runtime `env`.

**4.1.0 Cleanup & Prune**
- **Labels:** `dev.solidstack.builder.{owned="true",lifecycle="dev"|"prod"|"test"}` (`test`/`e2e` → `"test"`), stamped on `service.labels`, `service.build.labels` (after `mainBuilds`/`serviceBuilds` capture `buildKeys`), and non-external networks/volumes.
- **Teardown:** `dev`/`prod` (`removeVolumes: false`) run `rm -s -f -v` across all project services before `down --remove-orphans` (clears image-declared anonymous volumes, preserves named volumes); `down test*` defaults `removeVolumes: true`. Post-teardown best-effort dangling-image prune for active lifecycle (skipped when `silent: true`). Opt-in `--clean-images` (`--rmi local`, never `--rmi all`) on `service up test*` / `mesh up test` / `service run`.
- **Extended `builder prune` (no `builder clean`):** Default prunes containers, networks, dangling images; `-v/--volumes` adds `volume prune -f -a --filter ...`; `--images` adds `-a`; `--all` = `--volumes` + `--images` (never `--build-cache`); `--lifecycle <dev|prod|test>` scopes Builder filters; `--build-cache` is host-wide opt-in with warning and rejects `--lifecycle` (exit 2).

**4.0.0 Modes & Export**
- `EXEC_MODE` / `INFRA_MODE` are build args only (users cannot set them; `ENV` rejected in closure; `ONBUILD ARG`/`ENV` rejected; `PORT` stays runtime). All mode + user build args must be declared in target closure (`FROM`, `COPY --from`, `RUN --mount from=`).

## User preferences for plans

- Use superpowers skills (`brainstorming`, `writing-plans`, `verification-before-completion`); ask clarifying questions first; lock all decisions in the plan.
- No subagents. No `pnpm test` / `make test` as a gate between tasks; run only affected tests; no repeated initial checks.
- Merge tasks into bigger, efficiently ordered changes; very strict types (no `any`, no `!`, `readonly` interfaces, exhaustive `never` switches); keep infra/persistence pure (guards/logic in core TS); concise docs with rationale; full edge-case coverage.
- Do not write a plan until asked. Backwards compatibility is not required when a clean migration is better.

## Lessons & gotchas

- **Catalog & docs manifests:** New test IDs require registering in `tests/v3/requirementsCatalog.ts` (`dockerCases` for Docker tests) and updating hardcoded count in `tests/conformance/v3-requirements.test.ts` (currently **463**). New `docs/**/*.md` files must be added to `tests/v3/support/docsManifest.ts`.
- **Package manager & vitest:** Always use `pnpm exec vitest ...` (never `npx`, which fails `devEngines.packageManager`). Fast tests have `testTimeout: 2000` across 4 workers — avoid `"AUTO"` ports in fast workflow tests (triggers synchronous `spawnSync(node)` port probes) and always pass `checkPorts` mock into `finite` adapters. `basicDockerfile()`/`writeBasic()` default to `args = []` so non-buildArg tests don't collide on `env`/Dockerfile `ARG` checks (pass `FIXTURE_BUILD_ARGS` or explicit args when needed).
- **Docker Engine & test suite quirks verified live:**
  - Keep `vitest.v3-docker.config.ts` serial (`fileParallelism: false, maxWorkers: 1`): parallel `AUTO`-port workers race on `AUTO_PORT_SCAN_START = 20000` before `docker compose up` binds. Warmed budget in `scripts/test-v3.ts` is **300s**.
  - `dist/` is gitignored — after merging worktree commits to `main`, run `pnpm build` before running Docker tests that invoke `dist/bin.js`.
  - Untracked files on `main` are not inherited by git worktrees — commit imported feature requests on `main` before spawning worktrees.
  - Very fast finite runner containers (`exit 0` in 1ms) can exit before `docker compose logs --follow` attaches, stalling 10s on `FOLLOW_DRAIN_MS`; add a short `sleep 0.2; echo ...` in fixture runners.
  - Anonymous volumes carry `com.docker.volume.anonymous=`; `docker volume prune --filter label=...` on Docker >= 23 requires `-a`; BuildKit ignores comment-only Dockerfile edits; PID 1 needs explicit `SIGTERM`/`SIGINT` → `os._exit(0)` (installed in `serve.py` and `[VAR15]`); running `pnpm test:v3:prepare` in a worktree invalidates parent `.builder/test-images.json` until re-run in parent.
- `.docs/EXECUTION_MODEL.md` sections 2–7 and legacy `tests/docker-acceptance/*.test.ts` / `tests/teardown-volumes-regression.test.ts` are historical V2 (not part of `vitest.v3*.config.ts`).
