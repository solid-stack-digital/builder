# Builder 5.0.0 Final Polish & Perf Fix Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Resolve the remaining 2 fast test failures (`[CMP05]`, `[CMP16]`), fix the omitted-stage `builder service up` variant pre-check and `exportDockerfile` double-unescape/double-interpolation bug, and optimize `v5Features.test.ts` so full `pnpm test` finishes comfortably inside its 180-second budget.

**Architecture:** One cohesive fix task touching 4 existing files (`src/commands/service/command.ts`, `src/core/dockerfile/exportDockerfile.ts`, `tests/v3/{composeMatrix,composition,variants,exportDockerfile}.test.ts`, and `tests/v3/docker/v5Features.test.ts`) with zero new modules, zero schema changes, and zero catalog ID count changes (stays at **463**).

**Tech Stack:** TypeScript ESM (Node ≥ 20), commander, vitest. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.0.0.md` and `.docs/execution_docs/10-implement_v5.0/01_FIX_PLAN.md`.

## Execution rules

- Work on a new branch `fix/v5.0-final-polish` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm check:full`) as a gate. Run only the targeted verification commands listed below.
- **Do not repeat initial checks.** Verify only what changed.
- Use `pnpm exec vitest ...` (never `npx`, which triggers `devEngines.packageManager` rejection).
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **`[CMP05]` & `[CMP16]` fixture declaration:** Update `writeBasic(b)` → `writeBasic(b, ["FLAVOR"])` in `tests/v3/composition.test.ts:15` and `tests/v3/composeMatrix.test.ts:32` so those two override-arg tests declare `ARG FLAVOR` explicitly without polluting the default `basicDockerfile()`.
2. **Omitted `[stage]` on `builder service up`:** In `src/commands/service/command.ts` `preAction`, compute `const stageArg = (actionCommand.args[0] ?? "dev").toLowerCase();` so `builder service up` (no positional stage, defaulting to `dev`) validates `--variant` *before* Docker dependency checks / Hadolint / Conftest.
3. **Eliminate double-unescape / double-interpolation in `exportDockerfile.ts`:** Because `exportDockerfile` passes `interpolate: effectiveInterpolate` into `compileServiceComposition` and `compileMeshComposition`, both `compiled.testerBuild` and `compiled.serviceBuilds` are already interpolated and `$$`-unescaped once. Return `compiled.testerBuild` and `materialized` directly without calling `interpolateExportArgs(...)` a second time (only `resolveDormantOrdinaryBuild` and `resolveDeclaredTesterBuild` call `interpolateExportArgs`).
4. **Optimize `v5Features.test.ts` runtime (71s → ~38s) with zero coverage loss:**
   - In `[VAR15]`: run `runTest` standalone on `f.root` (testing all variants sequentially: `admin` unit+e2e, `web` unit+e2e) and `runMeshTestE2e` on `meshDir` (testing dual-mount `admin` + `web` mesh global E2E), eliminating the 4 duplicate Phase-1 lifecycles (~18s saved; `[VAR12]` already verifies `runMeshServiceTests` per-entry variant forwarding).
   - In `[DRM15]`: use `command: ["sh", "-c", "sleep 0.2; echo e2e-ok"]` on `runner` so `docker compose logs --follow` attaches before container exit instead of waiting out the 10-second `FOLLOW_DRAIN_MS` drain timer, and pass `cleanImages: false` on run 1 / `cleanImages: true` on run 2 (avoiding rebuilding `main` twice while still asserting `imagesByProject(e2eProject)` is `[]` after run 2; ~12s saved).
5. **No catalog ID changes:** All new regression assertions live inside existing cataloged cases (`[VAR13]`, `[EXP20]`), keeping the registry count at **463**.
6. **Documentation:** No public docs changes needed (behavior already matches `docs/reference/dockerfile-export.md` and `docs/migration/v4.1-to-v5.0.md`). Update `memory-main.md` only after merge on `main` (not in this branch).

## Global Constraints

- Strict types: zero `any`, zero `as unknown as`, zero non-null `!` in touched lines.
- `pnpm typecheck`, `pnpm check:no-console`, `pnpm check:v3-no-legacy`, and `pnpm build` must stay clean.

## Review Focus

1. Running `builder service up --dry-run -C <multi-variant-dir>` with **omitted** `[stage]` must reject missing `--variant` with exit code 2 before Docker checks (`[VAR13]`).
2. Exporting a materialized ordinary service whose Compose `build.args` contains escaped `$$$$` (`"a$$$$b"`, representing literal `"a$$b"` after Compose unescaping) or a `${VAR}` resolving to `"a$b"` must NOT double-unescape or double-interpolate (`[EXP20]`).
3. `[CMP05]` and `[CMP16]` pass alongside all other fast tests (`[ENV01]`, `[ENV11]`, `[ENV18]`, `[REF08]`, `[INT01]`, `[CFG05]`).
4. `tests/v3/docker/v5Features.test.ts` passes all 4 tests in `< 45s` with zero leaked images.

---

### Task 1: Fix `[CMP05]`/`[CMP16]`, Omitted-Stage Variant Pre-Check, Double-Unescape Bug, and `v5Features.test.ts` Performance

**Files:**
- Modify: `src/commands/service/command.ts:18-33`
- Modify: `src/core/dockerfile/exportDockerfile.ts:235-260,290-338`
- Modify: `tests/v3/composition.test.ts:15`
- Modify: `tests/v3/composeMatrix.test.ts:32`
- Modify: `tests/v3/variants.test.ts` (`[VAR13]`)
- Modify: `tests/v3/exportDockerfile.test.ts` (`[EXP20]`)
- Modify: `tests/v3/docker/v5Features.test.ts` (`[VAR15]`, `[DRM15]`)

**Interfaces:**
- No public signature changes.

- [ ] **Step 1: Add regression assertions and update `[CMP05]`/`[CMP16]`**

1. `tests/v3/composition.test.ts:15` (`[CMP05]`): change `writeBasic(b)` to `writeBasic(b, ["FLAVOR"])`.
2. `tests/v3/composeMatrix.test.ts:32` (`[CMP16]`): change `writeBasic(b)` to `writeBasic(b, ["FLAVOR"])`.
3. `tests/v3/variants.test.ts` (`[VAR13]`): add `await expect(runCli(["node", "builder", "service", "up", "--dry-run", "-C", root])).rejects.toThrow(/admin, web/);` verifying omitted `[stage]` enforces `--variant` in `preAction`.
4. `tests/v3/exportDockerfile.test.ts` (`[EXP20]`): add a materialized (requisite-reached) ordinary module with `args: { VER: "a$$$$b" }` (representing literal `a$$b` in Compose) and assert the exported Dockerfile contains `ARG VER="a\$\$b"` (escaped single-pass `a$$b`, NOT corrupted to `a$b`).

- [ ] **Step 2: Run targeted tests to confirm `[EXP20]` double-unescape assertion fails before code fix**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/exportDockerfile.test.ts -t "EXP20"`
Expected: FAIL (currently double-unescapes `a$$$$b` → `a$b`).

- [ ] **Step 3: Apply the 3 code/perf fixes**

1. `src/commands/service/command.ts`:
   - Change `const options=actionCommand.opts(),stageArg=actionCommand.args[0]?.toLowerCase();` to `const options = actionCommand.opts(); const stageArg = (actionCommand.args[0] ?? "dev").toLowerCase();` and remove the now-redundant `if (stageArg)` wrapper (keep `if (!SERVICE_STAGES.includes(stageArg as (typeof SERVICE_STAGES)[number])) return;`).
2. `src/core/dockerfile/exportDockerfile.ts`:
   - In `case "service"`: return `{ build: compiled.testerBuild, service, variant }` (when `compiled.testerBuild` is present) and `{ build: materialized, service, variant }` (when `materialized` is present) directly without calling `interpolateExportArgs` a second time.
   - In `case "mesh"`: return `{ build: compiled.testerBuild, service: "tester", variant: undefined }` (when `compiled.testerBuild` is present) and `{ build: materialized, service, variant: sourceVariant }` (when `materialized` is present) directly without calling `interpolateExportArgs` a second time.
3. `tests/v3/docker/v5Features.test.ts`:
   - Import `runMeshTestE2e` from `../../../src/core/mesh/runners/runMeshTestE2e.js` (replace `runMeshTest`).
   - In `[VAR15]`: call `await runMeshTestE2e({ projectDir: meshDir, debug: false, detach: false, cleanImages: true })` instead of `runMeshTest` (avoiding duplicating the 4 standalone lifecycles already executed right above via `runTest`).
   - In `[DRM15]`: change `runner` command to `["sh", "-c", "sleep 0.2; echo e2e-ok"]` so `logs --follow` attaches before container exit and finishes immediately instead of hitting `FOLLOW_DRAIN_MS`; pass `cleanImages: false` on the passing run 1 and `cleanImages: true` on the failing run 2, still asserting `expect(imagesByProject(e2eProject)).toEqual([])` after run 2.

- [ ] **Step 4: Build and run targeted fast + Docker tests**

Run:
`pnpm typecheck && pnpm check:no-console && pnpm build && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/composition.test.ts tests/v3/composeMatrix.test.ts tests/v3/variants.test.ts tests/v3/exportDockerfile.test.ts && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/v5Features.test.ts`
Expected: PASS (0 type errors, all 4 fast files green, all 4 Docker tests green in `< 45s` with zero leaked images).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/commands/service/command.ts src/core/dockerfile/exportDockerfile.ts tests/v3/composition.test.ts tests/v3/composeMatrix.test.ts tests/v3/variants.test.ts tests/v3/exportDockerfile.test.ts tests/v3/docker/v5Features.test.ts
git commit -m "fix: fix CMP05/CMP16 fixtures, omitted-stage variant guard, export double-unescape, and v5 Docker test timing"
```
