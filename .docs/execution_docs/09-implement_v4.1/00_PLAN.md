# Builder 4.1.0: Automatic Docker Cleanup & Scoped `builder prune` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation or for review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Eliminate Docker disk leaks (image-declared anonymous volumes, dangling rebuild images, randomized test-suite images) across Builder lifecycles, add opt-in `--clean-images` for test runs, and extend `builder prune` with lifecycle-scoped image/volume cleanup and opt-in host-wide BuildKit cache pruning.

**Architecture:** `compileGraphComposition` remains the single labeling chokepoint, stamping `dev.solidstack.builder.owned=true` and `dev.solidstack.builder.lifecycle=<dev|prod|test>` on containers, `build.labels`, and non-external networks/volumes. A new pure planner module `src/core/dockerPrune.ts` owns all prune guard logic and Docker argument assembly, shared by `builder prune` and `teardownCompose`. `teardownCompose` enforces uniform anonymous-volume cleanup (`rm -s -f -v` across all project services when `removeVolumes: false`), supports `--rmi local`, and runs best-effort lifecycle-scoped dangling-image pruning after teardown.

**Tech Stack:** TypeScript ESM (Node >= 20), commander, yaml, vitest. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v4.1.0.md` (normative) and `feature-requests/0003-test-docker-cleanup.md`. Where they differ, the spec and the Decisions below win.

## Execution rules

- Work on a new branch `feat/v4.1-docker-cleanup` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm check:full`) as a gate. Run only the targeted commands listed in each task.
- Do not re-verify the starting state between tasks. Each task begins from the previous task's verified output; verify only what changed.
- Do not modify legacy V2 test files outside `tests/v3/` and `tests/conformance/v3-*.test.ts` (such as `tests/docker-acceptance/` or `tests/teardown-volumes-regression.test.ts`).
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **Labels:** Keep `dev.solidstack.builder.owned="true"` and add `dev.solidstack.builder.lifecycle="dev"|"prod"|"test"` (`test` and `e2e` stages both map to `"test"`). Stamp on `service.labels`, `service.build.labels` (normalizing string `build` to `{ context, labels }` and preserving user labels), and non-external `networks`/`volumes`. Stamp `build.labels` **after** `mainBuilds` captures `buildKeys` so `export dockerfile` is unaffected.
2. **Anonymous volumes (`dev`/`prod`):** When `teardownCompose` runs with `removeVolumes: false`, run `docker compose <baseArgs> rm -s -f -v` across all project services (no YAML-only service filter) before `down --remove-orphans`. This removes image-declared `VOLUME`s (e.g. Postgres `/var/lib/postgresql/data`) while preserving every named volume. Keep `anonymousVolumeServices` optional on `TeardownOptions` and `RunState` for reading prior `run.state` files safely.
3. **Anonymous volumes (`down test`):** `service down test|test-unit|test-e2e` and `mesh down test|test-e2e` default `removeVolumes` to `true`. `down dev|prod` default `removeVolumes` to `false` unless `-v`/`--volumes` is passed.
4. **Dangling image cleanup:** After `down` succeeds (when `pruneDanglingLifecycle` is set and `!silent`), `teardownCompose` runs `docker image prune -f --filter label=dev.solidstack.builder.owned=true --filter label=dev.solidstack.builder.lifecycle=<lifecycle>` via the same `spawnProcess` boundary. Failure logs a warning via `currentOutput().warn(...)` and never fails the run or leaves `.builder/run.state` behind.
5. **Opt-in `--clean-images`:** Supported on `builder service up test|test-unit|test-e2e` and `builder mesh up test`. Rejected with `ScriptError(..., { exitCode: 2 })` on `dev`/`prod`. Passes `removeImages: "local"` (`down --rmi local`) to post-run teardown and `composeCleanup` signal registration, and forwards through `runMeshServiceTests` + `runMeshTestE2e`. Never use `--rmi all`.
6. **Extended `builder prune` (no `builder clean`):**
   - Default: `container prune`, `network prune`, dangling `image prune` (all filtered by `label=dev.solidstack.builder.owned=true`).
   - `-v, --volumes`: adds `volume prune -f -a --filter label=dev.solidstack.builder.owned=true` (`-a` required on Docker >= 23 to match labeled named volumes).
   - `--images`: adds `-a` to `image prune` (all unused Builder-owned images).
   - `--all`: enables `--volumes` and `--images`, **never** `--build-cache`.
   - `--lifecycle <dev|prod|test>`: appends `--filter label=dev.solidstack.builder.lifecycle=<value>` to every Builder-scoped prune command; invalid value throws `ScriptError` with `exitCode: 2`.
   - `--build-cache`: opt-in, appends `docker builder prune -f` (`hostWide: true`), emits a warning via `currentOutput().warn(...)` noting host-wide scope; combining `--build-cache` with `--lifecycle` throws `ScriptError` with `exitCode: 2`.
   - `--dry-run`: prints planned `docker ...` commands (and host-wide warning if `--build-cache` is set) without spawning Docker.
7. **Builder's own Docker tests:** Every randomized `v3-*` test in `tests/v3/docker/` cleans up its locally built images and asserts `imagesByProject(...)` is empty.
8. **Version:** Bump to **4.1.0**.

## Global Constraints

- Strict types: no `any`, no `as unknown as`, no non-null `!` in new or newly added source code; new data shapes use `readonly` interfaces; exhaustive `switch` with `const exhaustive: never = ...`.
- Keep infra pure: all CLI/flag guards, lifecycle validation, and Docker command planning live in typed core functions (`src/core/dockerPrune.ts`, `src/core/composition/compileGraphComposition.ts`), not ad-hoc shell strings inside handlers.
- All user errors are `ConfigError` or `ScriptError`. All printing goes through `currentOutput()` (`pnpm check:no-console` enforces zero `console.*` in `src/`).
- Every new test ID `[CLN01]`–`[CLN15]` must be registered in `tests/v3/requirementsCatalog.ts` (`CLN13`–`CLN15` in `dockerCases`), and the catalog length in `tests/conformance/v3-requirements.test.ts` updated from `398` to `413`.
- Fast tests (`vitest.v3.config.ts`) must never spawn `docker`; inject fakes.

## Review Focus

1. An image-declared `VOLUME` (not listed in Compose YAML) in `dev`/`prod` must be removed on `down` (`removeVolumes: false`) without touching named volumes (`CLN03`, `CLN13`).
2. A Compose service whose `build` is a shorthand string (`build: ./ctx`) or already has user `build.labels` (array or object) must preserve them while adding Builder labels (`CLN01`).
3. Adding `build.labels` in `compileGraphComposition` must never break `export dockerfile`'s strict `buildKeys` check (`CLN02`).
4. A failing post-teardown dangling-image prune (e.g. daemon lock) must warn and still resolve cleanly without masking the run exit code or retaining `.builder/run.state` (`CLN04`).
5. `volume prune` must pass `-a` alongside `--filter label=dev.solidstack.builder.owned=true` so Docker >= 23 prunes labeled named volumes, while `--build-cache` must never fire under `--all` and must reject `--lifecycle` (`CLN05`, `CLN06`, `CLN15`).

---

### Task 1: Lifecycle labels, pure prune planner, and teardown cleanup engine

**Files:**
- Modify: `src/types/index.ts`
- Modify: `src/core/composition/compileGraphComposition.ts`
- Create: `src/core/dockerPrune.ts`
- Modify: `src/core/teardownCompose.ts`
- Modify: `src/core/composeCleanup.ts`
- Modify: `src/core/runCompose.ts`
- Create: `tests/v3/cleanup.test.ts`
- Modify: `tests/v3/opsMatrix.test.ts` (`[OPS09]` asserts lifecycle label as well)
- Modify: `tests/v3/requirementsCatalog.ts` (register `CLN01`–`CLN06`)

**Interfaces — Produces:**

```ts
// src/types/index.ts
export const BUILDER_LIFECYCLES = ["dev", "prod", "test"] as const;
export type BuilderLifecycle = (typeof BUILDER_LIFECYCLES)[number];
// ServiceUpOptions gains: cleanImages?: boolean;

// src/core/composition/compileGraphComposition.ts
export const BUILDER_OWNER_LABEL = "dev.solidstack.builder.owned";
export const BUILDER_LIFECYCLE_LABEL = "dev.solidstack.builder.lifecycle";
export function stageToLifecycle(stage: Environment): BuilderLifecycle;

// src/core/dockerPrune.ts
export type PruneResourceKind = "container" | "network" | "volume" | "image" | "build-cache";
export interface PruneOptions {
  readonly volumes?: boolean;
  readonly images?: boolean;
  readonly all?: boolean;
  readonly lifecycle?: BuilderLifecycle;
  readonly buildCache?: boolean;
  readonly dryRun?: boolean;
}
export interface PruneCommand {
  readonly kind: PruneResourceKind;
  readonly args: readonly string[];
  readonly hostWide: boolean;
}
export function parseBuilderLifecycle(raw: string): BuilderLifecycle;
export function buildDanglingImagePruneArgs(lifecycle: BuilderLifecycle): readonly string[];
export function buildPruneCommands(options: PruneOptions): readonly PruneCommand[];
export function pruneBuilderResources(options?: PruneOptions, spawn?: typeof spawnSync): Promise<number>;

// src/core/teardownCompose.ts
export type TeardownImageRemoval = "local";
export interface TeardownOptions {
  readonly removeVolumes?: boolean;
  readonly removeImages?: TeardownImageRemoval;
  readonly pruneDanglingLifecycle?: BuilderLifecycle;
  readonly anonymousVolumeServices?: readonly string[];
  readonly projectName?: string;
  readonly silent?: boolean;
  readonly spawnProcess?: typeof spawn;
}

// src/core/runCompose.ts (RunComposeOptions) & src/core/composeCleanup.ts (registerActiveCompose)
// Gain: readonly removeImages?: TeardownImageRemoval; readonly pruneDanglingLifecycle?: BuilderLifecycle;
```

- [ ] **Step 1: Create branch and write failing tests `[CLN01]`–`[CLN06]` in `tests/v3/cleanup.test.ts` + register IDs in `tests/v3/requirementsCatalog.ts`**

Create branch `feat/v4.1-docker-cleanup` from `main`.
Add `[CLN01]`–`[CLN06]` to `tests/v3/cleanup.test.ts`:
- `[CLN01]`: compile `dev`, `prod`, `test`, `e2e` service compositions (including an ordinary module with a shorthand string `build: ./mod` and one with `build: { context: ./mod2, labels: ["custom=1"] }`, plus an external network/volume); assert `service.labels`, `service.build.labels`, and non-external `networks`/`volumes` carry `dev.solidstack.builder.owned: "true"` and `dev.solidstack.builder.lifecycle` (`dev`, `prod`, `test`, `test`), user label `custom: "1"` is preserved, and external resources have no labels.
- `[CLN02]`: compile `prod` service composition with `compileServiceComposition` and call `exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir, out })`; assert `mainBuilds.get(...)!.buildKeys` does not include `"labels"` while `compose.services.main!.build` has `labels`, and export succeeds.
- `[CLN03]`: call `teardownCompose` with `{ removeVolumes: false, spawnProcess }` for both YAML stdin (`services:\n  db:\n    image: postgres:16\n`) and `{ projectName: "app-dev", removeVolumes: false, spawnProcess }`; assert first spawn is `["compose", ..., "rm", "-s", "-f", "-v"]` (no service names appended) and second spawn is `["compose", ..., "down", "--remove-orphans"]` (no `"-v"`).
- `[CLN04]`: call `teardownCompose` with `{ removeVolumes: true, removeImages: "local", pruneDanglingLifecycle: "test", spawnProcess }` -> assert `down` args include `"-v"`, `"--rmi"`, `"local"`, `"--remove-orphans"`, followed by `["image", "prune", "-f", "--filter", "label=dev.solidstack.builder.owned=true", "--filter", "label=dev.solidstack.builder.lifecycle=test"]`; with `silent: true` -> assert `image prune` is skipped; when `image prune` returns exit code 1 -> assert `teardownCompose` resolves (does not reject) and warns via `currentOutput()`.
- `[CLN05]`: assert `buildPruneCommands` exact output for `{}` (`container`, `network`, dangling `image`), `{ volumes: true }` (adds `volume prune -f -a --filter label=dev.solidstack.builder.owned=true`), `{ images: true }` (`image prune -f -a ...`), `{ all: true }` (volumes `-a` + images `-a`, no `build-cache`), `{ lifecycle: "test", all: true }` (both owned + lifecycle filters on all 4 commands), and `{ buildCache: true }` (adds `{ kind: "build-cache", args: ["builder", "prune", "-f"], hostWide: true }`).
- `[CLN06]`: assert `parseBuilderLifecycle("staging")` throws `ScriptError` with `exitCode === 2`, and `buildPruneCommands({ lifecycle: "test", buildCache: true })` throws `ScriptError` with `exitCode === 2`.

Update `[OPS09]` in `tests/v3/opsMatrix.test.ts` to also check `dev.solidstack.builder.lifecycle === "prod"`.
Register `CLN01`–`CLN06` in `tests/v3/requirementsCatalog.ts`.

- [ ] **Step 2: Run targeted test to confirm red state**

Run: `npx vitest run --config vitest.v3.config.ts tests/v3/cleanup.test.ts`
Expected: FAIL (missing `dockerPrune.ts` / `BUILDER_LIFECYCLE_LABEL`).

- [ ] **Step 3: Implement labels, `src/core/dockerPrune.ts`, and `teardownCompose`/`composeCleanup`/`runCompose` updates**

1. `src/types/index.ts`: add `BUILDER_LIFECYCLES`, `BuilderLifecycle`, and `cleanImages?: boolean` on `ServiceUpOptions`.
2. `src/core/composition/compileGraphComposition.ts`:
   - Export `BUILDER_LIFECYCLE_LABEL = "dev.solidstack.builder.lifecycle"` and exhaustive `stageToLifecycle(stage: Environment): BuilderLifecycle`.
   - Extend `markOwned(value, lifecycle)` to set both `BUILDER_OWNER_LABEL = "true"` and `BUILDER_LIFECYCLE_LABEL = lifecycle` while normalizing array/object labels safely (no `any`).
   - Add `markBuildOwned(service: ComposeService, lifecycle: BuilderLifecycle): void`: if `typeof service.build === "string"`, replace with `{ context: service.build, labels: { [BUILDER_OWNER_LABEL]: "true", [BUILDER_LIFECYCLE_LABEL]: lifecycle } }`; if object (non-null, non-array), call `markOwned(service.build as Record<string, unknown>, lifecycle)`.
   - Call `markOwned` and `markBuildOwned` at the end of `compileGraphComposition` (after `mainBuilds` is constructed) for all `compose.services` and non-external `compose.networks` / `compose.volumes`.
3. Create `src/core/dockerPrune.ts`:
   - Implement `parseBuilderLifecycle`, `buildDanglingImagePruneArgs`, `buildPruneCommands`, and `pruneBuilderResources(options = {}, spawn = spawnSync)` with strict types (no `any`, no `!`).
   - In `pruneBuilderResources`: call `buildPruneCommands(options)`. If any command has `hostWide: true`, emit `out.warn("Pruning BuildKit build cache is host-wide and affects non-builder Docker builds.")`. In `dryRun`, print `docker ${cmd.args.join(" ")}` for each command and return `0`. Otherwise execute sequentially via `spawn("docker", [...cmd.args], ...)`, routing output through `currentOutput()` identically to the prior `handlePrune`, throwing `ScriptError` on non-zero exit, and printing `pc.green("Builder-owned Docker resources pruned.")` on completion.
4. `src/core/teardownCompose.ts`:
   - Add `TeardownImageRemoval = "local"`, `removeImages?: TeardownImageRemoval`, `pruneDanglingLifecycle?: BuilderLifecycle` to `TeardownOptions`.
   - When `!removeVolumes`: run `runSpawn("docker", [...baseArgs, "rm", "-s", "-f", "-v"], absProjectDir, inputData, true, 15_000, options.spawnProcess)` unconditionally (remove `anonymousVolumeServices` import if unused; keep optional `anonymousVolumeServices` on `TeardownOptions` for API compatibility).
   - Build `downArgs`: include `"-v"` when `removeVolumes`, `"--rmi", "local"` when `options.removeImages === "local"`, and `"--remove-orphans"`.
   - After `down` succeeds, if `options.pruneDanglingLifecycle && !silent`: invoke `runSpawn("docker", [...buildDanglingImagePruneArgs(options.pruneDanglingLifecycle)], absProjectDir, undefined, true, 30_000, options.spawnProcess)`; if `result.error || result.status !== 0`, emit `currentOutput().warn(...)` and continue.
5. `src/core/composeCleanup.ts` & `src/core/runCompose.ts`:
   - Propagate `removeImages` and `pruneDanglingLifecycle` in `RunComposeOptions` and `registerActiveCompose` -> `ActiveComposeEntry` -> signal shutdown `teardownCompose` call.

- [ ] **Step 4: Run affected fast tests and typecheck**

Run: `pnpm typecheck && npx vitest run --config vitest.v3.config.ts tests/v3/cleanup.test.ts tests/v3/opsMatrix.test.ts tests/v3/outputChildren.test.ts tests/v3/exportDockerfile.test.ts`
Expected: PASS (0 type errors, all targeted tests green).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/types/index.ts src/core/composition/compileGraphComposition.ts src/core/dockerPrune.ts src/core/teardownCompose.ts src/core/composeCleanup.ts src/core/runCompose.ts tests/v3/cleanup.test.ts tests/v3/opsMatrix.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat: add builder lifecycle labels, prune planner, and teardown cleanup"
```

---

### Task 2: Runners, `down` test-volume defaults, and CLI (`--clean-images`, extended `builder prune`)

**Files:**
- Modify: `src/core/RunOptions.ts`
- Modify: `src/core/mesh/MeshRunOptions.ts`
- Modify: `src/core/runners/runTestUnit.ts`
- Modify: `src/core/runners/runTestE2e.ts`
- Modify: `src/core/runners/runFiniteTester.ts`
- Modify: `src/core/runners/runLongLived.ts`
- Modify: `src/core/mesh/runners/runMeshTestE2e.ts`
- Modify: `src/core/mesh/runners/runMeshServiceTests.ts`
- Modify: `src/commands/service/commands/up/command.ts`, `src/commands/service/commands/up/handler.ts`
- Modify: `src/commands/mesh/commands/up/command.ts`, `src/commands/mesh/commands/up/handler.ts`
- Modify: `src/commands/service/commands/down/command.ts`, `src/commands/service/commands/down/handler.ts`
- Modify: `src/commands/mesh/commands/down/command.ts`, `src/commands/mesh/commands/down/handler.ts`
- Modify: `src/commands/prune/command.ts`, `src/commands/prune/handler.ts`
- Modify: `src/index.ts`
- Modify: `tests/v3/cleanup.test.ts` (add `[CLN07]`–`[CLN12]`)
- Modify: `tests/v3/runtimeBoundaryMatrix.test.ts` (update `[OPS14]` for default dangling-image prune)
- Modify: `tests/v3/requirementsCatalog.ts` (register `CLN07`–`CLN12`)

**Interfaces:**
- Consumes from Task 1: `BuilderLifecycle`, `TeardownImageRemoval`, `parseBuilderLifecycle`, `pruneBuilderResources`, `PruneOptions`.
- Produces:
  - `RunOptions.cleanImages?: boolean | undefined`
  - `MeshRunOptions.cleanImages?: boolean | undefined`
  - CLI: `builder service up [stage] --clean-images`, `builder mesh up [stage] --clean-images`, `builder prune [-v|--volumes] [--images] [--all] [--lifecycle <dev|prod|test>] [--build-cache] [--dry-run]`
  - Public exports in `src/index.ts`: `BUILDER_LIFECYCLES`, `type BuilderLifecycle`, `type PruneOptions`, `type TeardownImageRemoval`.

- [ ] **Step 1: Add failing tests `[CLN07]`–`[CLN12]` to `tests/v3/cleanup.test.ts` and register IDs in `tests/v3/requirementsCatalog.ts`**

Add tests to `tests/v3/cleanup.test.ts`:
- `[CLN07]`: invoke `runTestUnit`, `runTestE2e`, `runMeshTestE2e` (with injected `teardown` & `compose` adapters) for both default (`cleanImages: false`) and `{ cleanImages: true }` (including a non-zero exit path): assert post-run `teardown` receives `{ removeVolumes: true, pruneDanglingLifecycle: "test" }` and `removeImages: "local"` iff `cleanImages: true`; pre-run `silent: true` teardown does not pass `pruneDanglingLifecycle`; `runLongLived("dev"|"prod", ...)` passes `{ removeVolumes: false, pruneDanglingLifecycle: stage }` without `removeImages`.
- `[CLN08]`: register an active compose entry via `registerActiveCompose(yaml, dir, { removeVolumes: true, removeImages: "local", pruneDanglingLifecycle: "test" })` with no active child, mock `process.exit`, trigger `SIGTERM` (or inspect teardown call via spy) and verify signal cleanup forwards `removeImages: "local"` and `pruneDanglingLifecycle: "test"`.
- `[CLN09]`: via `runCli`: `service up dev --clean-images` and `service up prod --clean-images` reject with `ScriptError` (`exitCode: 2`); `mesh up dev --clean-images` and `mesh up prod --clean-images` reject with `ScriptError` (`exitCode: 2`); `service up test --dry-run --skip-checks --clean-images` and `mesh up test --dry-run --skip-checks --clean-images` succeed.
- `[CLN10]`: test `handleServiceDown` and `handleMeshDown` (mocking `teardownCompose`): `service down test`, `test-unit`, `test-e2e` and `mesh down test`, `test-e2e` pass `{ removeVolumes: true, pruneDanglingLifecycle: "test" }` even without `-v`; `service down dev|prod` and `mesh down dev|prod` pass `{ removeVolumes: false, pruneDanglingLifecycle: stage }` unless `-v` is set.
- `[CLN11]`: via `runCli` / `handlePrune` with fake `spawn`: test `--images`, `--all`, `--lifecycle test`, `--build-cache`, `--dry-run`, invalid `--lifecycle nope` (exit 2), and `--lifecycle test --build-cache` (exit 2). Verify host-wide warning is emitted on `--build-cache`.
- `[CLN12]`: run `handlePrune({ all: true, buildCache: true, dryRun: true }, spawn)` and `handlePrune({ images: true }, spawn)` inside `createOutput({ mode: "silent" })` and `createOutput({ mode: "logfile", ... })`; verify zero Docker spawns on `--dry-run`, quiet stdout in silent mode, and full capture in logfile mode.

Update `[OPS14]` in `tests/v3/runtimeBoundaryMatrix.test.ts` so `expect(calls.map(args => args[0])).toEqual(["container", "network", "volume", "image"])` and assert `"volume"` includes `"-a"`.
Register `CLN07`–`CLN12` in `tests/v3/requirementsCatalog.ts`.

- [ ] **Step 2: Run targeted tests to verify failures**

Run: `npx vitest run --config vitest.v3.config.ts tests/v3/cleanup.test.ts tests/v3/runtimeBoundaryMatrix.test.ts`
Expected: FAIL on `[CLN07]`–`[CLN12]` and `[OPS14]`.

- [ ] **Step 3: Wire runners, `down` handlers, CLI commands, and public exports**

1. `src/core/RunOptions.ts` & `src/core/mesh/MeshRunOptions.ts`: add `cleanImages?: boolean | undefined`.
2. `src/core/runners/runTestUnit.ts`, `src/core/runners/runTestE2e.ts`, `src/core/runners/runFiniteTester.ts`, `src/core/mesh/runners/runMeshTestE2e.ts`:
   - Compute `const removeImages = options.cleanImages ? ("local" as const) : undefined;`.
   - Pass `{ removeVolumes: true, ...(removeImages ? { removeImages } : {}), pruneDanglingLifecycle: "test" }` to the post-run teardown in `runWithCleanup` (leave pre-run `silent: true` teardown as `{ removeVolumes: true, silent: true }`).
   - Add `readonly cleanImages?: boolean | undefined` to `FiniteTesterAdapters` in `src/core/runners/runFiniteTester.ts`; forward `removeImages` (`adapters.cleanImages ? "local" : undefined`) and `pruneDanglingLifecycle: "test"` on every `compose(...)` call inside `runFiniteTester` and `runTestUnit`. Pass `{ ...adapters.finite, cleanImages: Boolean(options.cleanImages) }` from `runTestE2e` and `runMeshTestE2e`.
3. `src/core/mesh/runners/runMeshServiceTests.ts`: forward `...(options.cleanImages !== undefined ? { cleanImages: options.cleanImages } : {})` to `runTest`.
4. `src/core/runners/runLongLived.ts`: pass `pruneDanglingLifecycle: stage` to post-run `teardownCompose` and `runCompose` options (`removeVolumes: false`).
5. `src/commands/service/commands/up/{command,handler}.ts`:
   - Add `.option("--clean-images", "Remove locally built test images on teardown (test stages only)")`.
   - In `handleServiceUp`: validate `if (options.cleanImages && !["test", "test-unit", "test-e2e"].includes(stage)) throw new ScriptError("--clean-images applies only to test, test-unit, and test-e2e", { exitCode: 2 });` and pass `cleanImages: Boolean(options.cleanImages)` in `runOptions`.
6. `src/commands/mesh/commands/up/{command,handler}.ts`:
   - Add `.option("--clean-images", "Remove locally built test images on teardown (mesh test only)")`.
   - In `handleMeshUp`: validate `if (options.cleanImages && stage !== "test") throw new ScriptError("--clean-images applies only to mesh test", { exitCode: 2 });` and forward `cleanImages: Boolean(options.cleanImages)`.
7. `src/commands/service/commands/down/{command,handler}.ts` & `src/commands/mesh/commands/down/{command,handler}.ts`:
   - Determine `const isTestStage = stage === "test" || stage === "test-unit" || stage === "test-e2e";` and `const lifecycle: BuilderLifecycle = isTestStage ? "test" : stage === "prod" ? "prod" : "dev";`.
   - Pass `removeVolumes: isTestStage ? true : Boolean(options.volumes)` and `pruneDanglingLifecycle: lifecycle` to `teardownCompose`.
   - In `handleMeshDown` Phase 1 cascade (`stage === "test"`), `handleServiceDown("test", ...)` now automatically uses `removeVolumes: true`.
   - Update `--volumes` option description in both `down/command.ts` files to note test stages always remove ephemeral test volumes.
8. `src/commands/prune/{command,handler}.ts`:
   - Update `registerPruneCommand` with:
     - `.option("-v, --volumes", "Also prune unused Builder-owned volumes")`
     - `.option("--images", "Prune all unused Builder-owned images (not only dangling)")`
     - `.option("--all", "Prune all unused Builder-owned containers, networks, volumes, and images (excludes build cache)")`
     - `.option("--lifecycle <lifecycle>", "Restrict prune to a lifecycle (dev, prod, test)")`
     - `.option("--build-cache", "Also prune host-wide BuildKit build cache (affects non-builder builds)")`
     - `.option("--dry-run", "Print scoped prune commands without running Docker")`
   - In `handlePrune`: parse/validate `lifecycle` via `parseBuilderLifecycle` when provided, and delegate directly to `pruneBuilderResources(parsedOptions, spawn)`.
9. `src/index.ts`: export `BUILDER_LIFECYCLES`, `type BuilderLifecycle`, `type TeardownImageRemoval`, and `type PruneOptions`.

- [ ] **Step 4: Run affected fast tests, typecheck, and no-console check**

Run: `pnpm typecheck && pnpm check:no-console && npx vitest run --config vitest.v3.config.ts tests/v3/cleanup.test.ts tests/v3/runtimeBoundaryMatrix.test.ts tests/v3/outputChildren.test.ts tests/v3/outputCli.test.ts tests/v3/publicApiMatrix.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```bash
git add src/ tests/v3/cleanup.test.ts tests/v3/runtimeBoundaryMatrix.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat: wire --clean-images, down test volume defaults, and extended builder prune"
```

---

### Task 3: Builder's own Docker test cleanup and real-Docker acceptance cases `[CLN13]`–`[CLN15]`

**Files:**
- Modify: `tests/v3/docker/support.ts`
- Modify: `tests/v3/docker/standalone.test.ts`
- Modify: `tests/v3/docker/mesh.test.ts`
- Modify: `tests/v3/docker/failure.test.ts`
- Modify: `tests/v3/docker/isolatedOverlay.test.ts`
- Modify: `tests/v3/docker/outputModes.test.ts`
- Create: `tests/v3/docker/cleanup.test.ts`
- Modify: `tests/v3/requirementsCatalog.ts` (register `CLN13`–`CLN15` and add them to `dockerCases`)
- Modify: `tests/conformance/v3-requirements.test.ts` (update expected catalog count `398` -> `413`)

**Interfaces:**
- Consumes from Tasks 1–2: `teardownCompose(..., { removeImages: "local", pruneDanglingLifecycle })`, `runTest`/`runTestE2e`/`runMeshTestE2e` `cleanImages: true`, `handlePrune`.
- Produces in `tests/v3/docker/support.ts`:
  - `export function imagesByProject(projectName: string): string[]`
  - `export function anonymousVolumes(): Set<string>` (lists local 64-hex unlabeled volume names via `docker volume ls --format '{{.Name}}\t{{.Labels}}'`)
  - `export async function cleanupFixtureProjects(root: string, name: string, stages: readonly Environment[]): Promise<void>` (runs `teardownCompose("", root, { projectName, removeVolumes: true, removeImages: "local", silent: true })` and removes any leftover `imagesByProject(projectName)` via `docker image rm -f`).

- [ ] **Step 1: Add helpers to `tests/v3/docker/support.ts` and update existing randomized Docker tests**

1. Add `imagesByProject`, `anonymousVolumes`, and `cleanupFixtureProjects` to `tests/v3/docker/support.ts`.
2. Update `standalone.test.ts`, `mesh.test.ts`, `failure.test.ts`, `isolatedOverlay.test.ts`, and `outputModes.test.ts`:
   - Pass `cleanImages: true` (or `--clean-images` in `outputModes.test.ts`, `--rmi local` in `[ISO23]`).
   - Replace `afterEach` cleanup with `await cleanupFixtureProjects(current.root, current.name, ...)`.
   - Assert `expect(imagesByProject(deriveProjectName(f.name, stage))).toEqual([])` at the end of each test.

- [ ] **Step 2: Create `tests/v3/docker/cleanup.test.ts` with `[CLN13]`–`[CLN15]` and register catalog IDs**

Write `tests/v3/docker/cleanup.test.ts`:
- `[CLN13]`: create fixture whose `dev` stage declares `VOLUME /var/lib/anon` in its Dockerfile and mounts a named volume `persist:/persist` in `override.yml`. Snapshot `before = anonymousVolumes()`, bring up `dev` detached, then call `teardownCompose(yaml, f.root, { removeVolumes: false })`. Assert:
  - No new anonymous volumes remain (`[...anonymousVolumes()].filter(v => !before.has(v))` is `[]`).
  - The named volume for `persist` still exists (`statusByProject(compiled.projectName).volumes` has length 1).
  - Clean up named volume and image in `finally` via `cleanupFixtureProjects`.
- `[CLN14]`: create fixture with a dependency image (built from a local Dockerfile declaring `VOLUME /var/lib/anon`) and `main` + `tester`.
  - Snapshot `before = anonymousVolumes()`.
  - Run `runTestE2e({ projectDir: f.root, debug: false, detach: false })` (passing, default `cleanImages: false`): assert 0 new anonymous volumes, and inspect `${projectName}-main` labels to confirm `dev.solidstack.builder.owned === "true"` and `dev.solidstack.builder.lifecycle === "test"`.
  - Modify a dummy file in `f.root` so rebuild creates a new image ID, re-run `runTestE2e` with a failing tester (`EXIT_STATUS: "5"`) and `cleanImages: false`: assert exit `5`, 0 new anonymous volumes, and 0 dangling Builder-owned test images (`docker image ls -q --filter dangling=true --filter label=dev.solidstack.builder.owned=true --filter label=dev.solidstack.builder.lifecycle=test` is empty).
  - Re-run `runTestE2e` with `cleanImages: true`: assert exit `0`, 0 new anonymous volumes, and `imagesByProject(deriveProjectName(f.name, "e2e"))` is `[]`.
- `[CLN15]`: build one `dev` fixture image (`fDev`) and one `test` fixture image (`fTest`) via Compose, keeping no containers running. Run `handlePrune({ lifecycle: "test", images: true, volumes: true })`. Assert `imagesByProject(deriveProjectName(fTest.name, "test"))` is `[]`, while `imagesByProject(deriveProjectName(fDev.name, "dev"))` still contains the `dev` image (cleaned up in `finally`).

Register `CLN13`–`CLN15` in `tests/v3/requirementsCatalog.ts` (and add `"CLN13", "CLN14", "CLN15"` to `dockerCases`).
Update `tests/conformance/v3-requirements.test.ts` expected catalog length from `398` to `413`.

- [ ] **Step 3: Run ONLY the affected Docker tests and catalog check**

First ensure the prepared V3 runtime image exists (skip if `.builder/test-images.json` is already valid; otherwise run `pnpm test:v3:prepare`).
Run:
`pnpm build && npx vitest run --config vitest.v3.config.ts tests/conformance/v3-requirements.test.ts && npx vitest run --config vitest.v3-docker.config.ts tests/v3/docker/cleanup.test.ts tests/v3/docker/standalone.test.ts tests/v3/docker/mesh.test.ts tests/v3/docker/failure.test.ts tests/v3/docker/isolatedOverlay.test.ts tests/v3/docker/outputModes.test.ts`
Expected: PASS (note: `pnpm build` is required before `outputModes.test.ts` because `[OUT26]` executes `dist/bin.js`).

- [ ] **Step 4: Commit Task 3**

```bash
git add tests/v3/docker/ tests/v3/requirementsCatalog.ts tests/conformance/v3-requirements.test.ts
git commit -m "test: clean up docker test images and add real-docker cleanup acceptance tests"
```

---

### Task 4: Documentation, version bump (`4.1.0`), and final build check

**Files:**
- Modify: `package.json` (`"version": "4.1.0"`)
- Modify: `README.md` (`source package declares version 4.1.0`)
- Modify: `CHANGELOG.md` (add `## 4.1.0` section)
- Modify: `docs/guides/clean-up-builder-resources.md`
- Modify: `docs/reference/cli.md`
- Modify: `docs/troubleshooting/docker-and-compose.md`
- Modify: `tests/v3/documentation.test.ts` (`[DOCS11]` version `4.1.0`)
- Modify: `tests/v3/repositoryContract.test.ts` (`[PKG05]` version `4.1.0`)
- Verify: `.docs/specs_v3/feature_spec_v4.1.0.md` matches shipped behavior

- [ ] **Step 1: Update version metadata and concise documentation**

1. Bump `package.json` to `"4.1.0"`, update `README.md` version reference to `4.1.0`, update `[DOCS11]` in `tests/v3/documentation.test.ts` and `[PKG05]` in `tests/v3/repositoryContract.test.ts` to expect `"4.1.0"`, and add a concise `## 4.1.0` entry to `CHANGELOG.md`.
2. Update `docs/guides/clean-up-builder-resources.md` (keep crisp and direct):
   - Explain automatic dead-weight cleanup: `dev`/`prod` teardown removes anonymous volumes (including image-declared `VOLUME`s) while preserving named volumes; test `up` and `down` always remove ephemeral test volumes; teardown automatically prunes dangling Builder-owned images for that lifecycle.
   - Document `--clean-images` on `service up test|test-unit|test-e2e` and `mesh up test` for removing locally built test images immediately after runs.
   - Document extended `builder prune` (`--volumes`, `--images`, `--all`, `--lifecycle <dev|prod|test>`, opt-in host-wide `--build-cache`, `--dry-run`) and the `dev.solidstack.builder.owned` + `dev.solidstack.builder.lifecycle` labels.
   - Add a brief note on Docker's native BuildKit GC (`daemon.json` `builder.gc`) and the one-time manual `docker image prune` / `docker volume prune` needed for pre-4.1 unlabeled artifacts.
3. Update `docs/reference/cli.md`:
   - Add `[--clean-images]` to `service up test|test-unit|test-e2e` and `mesh up test` rows.
   - Note that `service down` / `mesh down` for test stages removes ephemeral test volumes by default.
   - Update the `builder prune` row with `[--volumes] [--images] [--all] [--lifecycle <dev|prod|test>] [--build-cache] [--dry-run]`.
4. Update `docs/troubleshooting/docker-and-compose.md`:
   - Add a short paragraph covering disk growth from anonymous base-image volumes, dangling images, and BuildKit cache, pointing to [Clean up Builder resources](../guides/clean-up-builder-resources.md).

- [ ] **Step 2: Run final targeted checks (no full `pnpm test` gate)**

Run:
`pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm build && npx vitest run --config vitest.v3.config.ts tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts tests/conformance/v3-requirements.test.ts`
Expected: PASS (0 type errors, 0 console calls, 0 legacy violations, clean build, all doc/contract/registry checks green).

- [ ] **Step 3: Commit Task 4**

```bash
git add package.json README.md CHANGELOG.md docs/ .docs/specs_v3/feature_spec_v4.1.0.md tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts
git commit -m "docs: document 4.1.0 automatic cleanup and scoped prune"
```
