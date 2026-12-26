# Feature spec V5.0.0: Recipe Export Parity, Service Variants, Runnable Dormant Modules, and Build/Runtime Env Collision Checks

Status: normative for 5.0.0.

Origin: `feature-requests/0004-complete-recipe-parity-and-variants.md`. Where the request and this spec differ, this spec wins.

## Decisions

**Release & SemVer**
1. Ship all four capabilities together as **5.0.0** (major bump because Decisions 15 and 16 tighten validation and may fail previously-accepted configurations).
2. Preserve Builder's 3-kind model (`main`, ordinary Compose modules, `tester`) and keep `buildArgs` in `build.json` / `mesh.json` restricted to `services.main` only.

**1. Generalized `export dockerfile` & `--json`**
3. Extend export commands:
   - `builder service export dockerfile <stage> [--service <name>] [--variant <name>] --out <path> [--json] [--full] [-C <dir>]`
   - `builder mesh export dockerfile <source> <stage> [--service <name>] --out <path> [--json] [-C <dir>]`
   - `builder mesh export dockerfile tester <stage> --out <path> [--json] [-C <dir>]`
   - `--service` defaults to `main` (unchanged from 4.0.0). When `<source>` is `tester`, `--service` is rejected (exit code 2). When `<source>` is not `tester`, `--service tester` is rejected (exit code 2); use `builder mesh export dockerfile tester <stage>`.
   - `--full` remains valid only with service `dev` (else exit code 2).
   - `--silent` and `--logfile` remain rejected on export commands (exit code 2).
   - Zero CLI overrides (`--build-arg`, `--cmd`, `--env` are never accepted).
4. Exporting an ordinary Compose module or `tester`:
   - Resolves the module's Compose configuration for `<stage>` (including variant overlays and mesh `extends`), including when the module is dormant (not reached from `main`).
   - Selects the module's representative Compose service (`service` field, or primary endpoint owner when `service` is omitted; `tester.service` for `tester`).
   - Captures `ExportableBuild` (`contextDir`, `dockerfile`, optional `target`, `args`, `referenceArgKeys`, `buildKeys`) **before** 4.1.0 `markBuildOwned` stamps Builder image labels.
   - Interpolates `${VAR}` in ordinary/`tester` Compose `build.args` through `docker compose config` with `--project-directory <projectDir>` (matching `runCompose`), failing fast on unresolved variables.
   - **Valueless `args` guard:** Rejects list-form valueless entries (`args: ["FOO"]`) and map-form `null`/`undefined` entries (`args: { FOO: null }`) on export across `main`'s `override-compose`, ordinary modules, and `tester` rather than silently baking `ARG FOO=""`, because Docker Compose reads those from the host environment.
   - **Targetless Dockerfiles:** When `build.target` is omitted, `renderExport` targets the final stage of the Dockerfile and appends no `FROM <target>`.
   - **Non-`main` `ARG` checks:** Ordinary modules and `tester` do not receive `EXEC_MODE` or `INFRA_MODE`, so their export validation checks closure `ARG` completeness without requiring mode `ARG`s.
   - **`.dockerignore` discovery:** Check `${build.dockerfile}.dockerignore` first, then `<context>/.dockerignore` (preserving `<context>/Dockerfile.dockerignore` when Dockerfile is `<context>/Dockerfile`).
   - Fails non-zero and writes nothing when: `--service` does not exist, the representative has no `build` block (image-only) or uses `dockerfile_inline` / remote build context, `build` contains unsupported keys outside `context|dockerfile|target|args`, any closure `ARG` lacks value/default, any supplied arg lacks an `ARG` declaration, or any build arg references a Builder endpoint.
5. `--json` output:
   - Suppresses the normal `builder v5.0.0` stdout banner and human `context:` / `dockerfile:` lines, emitting a single JSON object to stdout:
     `{"context":"<rel-to-projectDir>","dockerfile":"<resolved-out>","dockerignore":<string|null>,"stage":"<stage>","service":"<service>","variant":<string|null>}`
   - For `builder mesh export dockerfile <source> <stage> --json`, `variant` reports the mesh source's selected `variant` consistently for `main`, materialized ordinary services, and dormant ordinary services.

**2. First-class stage-aware `variants` in `build.json` and `variant` in `mesh.json`**
6. `build.json` accepts an optional top-level `variants` map:
   - Keys must match `BUILDER_IDENTIFIER_PATTERN` (`^[a-z][a-z0-9-]*$`). Empty `variants: {}` is rejected by schema.
   - Each variant entry has the shape `{ services?, dev?, prod?, test?, e2e? }` (reusing `isolatableBuildStageSchema` for `dev`/`test` and `buildStageSchema` for `prod`/`e2e`; `services` uses the standard stage service overlay schema).
   - Simple variants need only `{ "services": { "main": { "buildArgs": { ... } } } }`; complex variants may also override per-stage overlays and `on-inframode-isolated`.
   - `compose` immutability applies across all layers including variants.
7. Variant merge precedence (low to high):
   - Standalone: `base → variant.base → stage (dev | prod | test | prod→e2e) → variant.stage (dev | prod | test | prod→e2e) → stage.on-inframode-isolated (isolated only) → variant.stage.on-inframode-isolated (isolated only) → override-compose → Builder`.
   - Mesh: `source base → source variant.base → source stage → source variant.stage → source override-compose → mesh base extends → mesh stage extends → Builder`.
8. `mesh.json` source entries accept optional `variant`:
   - `variant` is immutable across mesh stage overlays (same rule as `source`). Stage-added mesh sources may declare `variant`.
   - If the referenced source `build.json` declares `variants`, the mesh entry **must** specify a valid `variant` (failing fast with `ConfigError` otherwise).
   - If the referenced source `build.json` does **not** declare `variants`, specifying `variant` on the mesh entry fails fast with `ConfigError`.
   - `mesh up test` Phase 1 runs each base mesh entry's standalone test lifecycle for its selected `(sourceDir, variant)`; `mesh down test` Phase 1 recovers each `(sourceDir, variant)` pair.
9. CLI `--variant <name>` rules:
   - Accepted by `service up`, `service down`, `service run`, `service export env`, `service export dockerfile`, and `check`.
   - When `variants` is **not** declared: passing `--variant` fails fast with exit code 2.
   - When `variants` **is** declared and `--variant` is omitted:
     - `builder check` validates every declared variant (sorted).
     - `builder service up test` / `test-unit` / `test-e2e` runs every declared variant sequentially (sorted) with full teardown between variants, stopping on first failure.
     - `builder service up dev|prod`, `service down`, `service run`, `service export env`, `service export dockerfile` fail fast with exit code 2 listing valid variants.
   - `service export env --variant <name>` defaults its output filename to `.env.<stage>.<variant>.resolved`.
   - Compose project names include `-<variant>` when a variant is active, and `.builder/run.<variant>.state` isolates per-variant run state so two variants can run concurrently.

**3. Dormant ordinary modules: `tester.requisites`, `service run`, and `check`**
10. `services.tester` (and stage/variant overlays for `tester`) accepts optional `requisites`:
    - In `build.json`: standard ordinary service identifiers with `"requirement" | "dependency" | "prerequisite"` (and `false` in overlays). Edges targeting `tester` remain forbidden.
    - In `mesh.json`: targets must match `<source>.source.<ordinary>` (rejecting `main` and `tester` as target; `false` removes an inherited edge in mesh stage overlays).
    - `tester.requisites` materialize **only** when `tester` attaches (`e2e` / `service up test-e2e` / `mesh up test` Phase 2), never in `dev`, `prod`, or `test-unit`.
    - `main`'s closure remains isolated from modules reachable only through `tester.requisites` (`main` cannot reference their endpoints). `tester` may reference endpoints of all active nodes (both `main`-reachable and `tester`-reachable).
    - Lifecycle & waiting semantics:
      - Nodes reachable from `main` retain existing V3 behavior (`tester` implicitly waits on all of them: `service_completed_successfully` for prerequisites, `service_healthy` for long-running).
      - Nodes reachable **only** via `tester.requisites` obey exact edge kinds: `"requirement"` = materialize without wait (no healthcheck required); `"dependency"` = wait for `service_healthy` (healthcheck required); `"prerequisite"` = wait for `service_completed_successfully` (restart policy forbidden).
      - Lifecycle conflicts (`dependency` + `prerequisite` on the same target) and ordering cycles remain forbidden across the combined graph.
11. `builder service run <service> [stage] [--variant <name>] [--dry-run] [--debug] [--clean-images] [-C <dir>]`:
    - `<service>` must be a declared ordinary service in the resolved `build.json`; passing `main` or `tester` fails with exit code 2.
    - `[stage]` defaults to `prod` and accepts `dev | prod | test | e2e`.
    - Evaluates `<service>` as the sole graph root in integrated mode (following `<service>`'s transitive `requisites`), rejects non-`"no"` `restart` policy on `<service>`'s representative, waits for `dependency`/`prerequisite` readiness, runs `<service>`'s representative to completion (streaming its logs live, then dumping other members' logs), propagates its exit code, and tears down cleanly.
    - Uses a dedicated isolated Compose project name (`<project>[-<variant>]-run-<service>[-<stage>]`) so it never interferes with or tears down a running `service up <stage>` stack, and does not overwrite `service up`'s `.builder/run*.state`.
    - Volume & image teardown follows 4.1.0 lifecycle rules: `dev`/`prod` preserve named volumes while clearing anonymous volumes (`rm -s -f -v`), `test`/`e2e` remove all volumes (`-v`); `--clean-images` passes `--rmi local`; post-run dangling-image prune runs for `stageToLifecycle(stage)`.
    - Supports global `--silent` and `--logfile <dir>`.
12. Dormant ordinary module validation in `builder check` / `builder mesh check`:
    - Normal stage compilation (`compileServiceComposition`, `compileMeshComposition`) continues to materialize only reachable nodes (preserving V3 reachability invariants).
    - `builder check` and `builder mesh check` run an explicit dormant-module validation pass across every declared ordinary module in every effective stage/variant: validating Compose contract (`healthRequired: false, prerequisite: false`), path safety, Compose resource references, Compose files/build inputs, and Decision 13 `env`/`ARG` collisions.

**4. Runtime `env` vs Dockerfile `ARG` collision checks**
13. For every built service with a local Dockerfile (`main`, local-build ordinary modules, and local-build `tester` — skipping image-only, remote-context, and `dockerfile_inline` builds):
    - Compute the target closure `ARG` set (`closureArgNames ∪ globalFromVarNames`), excluding Docker predefined proxy/`BUILDKIT_*` args and platform args (`TARGETPLATFORM`, `TARGETOS`, `TARGETARCH`, `TARGETVARIANT`, `BUILDPLATFORM`, `BUILDOS`, `BUILDARCH`, `BUILDVARIANT`, `TARGETSTAGE`).
    - If any user-supplied runtime `env` key (from `build.json` `env`, `mesh.json` `extends.*.env`, override `environment`, Compose `environment`, `.env.<envStage>`, `.env.e2e-tester`, or Compose `env_file`) matches a name in that set, fail fast with a `ConfigError` naming the key, its env origin, and the Dockerfile target closure.
    - Builder-injected `PORT` on `main` is not user-supplied and is exempt.
    - A Dockerfile writing `ENV FOO=$FOO` from `ARG FOO` without any user runtime `env` passing `FOO` remains valid (except `EXEC_MODE`/`INFRA_MODE`, which remain forbidden in `ENV` per V4.0).
