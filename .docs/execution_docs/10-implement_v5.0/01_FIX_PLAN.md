# Builder 5.0.0 Audit Fix Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Fix all 2 test blockers, 6 core code bugs/gaps, 1 Docker performance trap, strict-type `!` assertions, and git hygiene issues uncovered by the V5.0.0 audit on `main`.

**Architecture:** All fixes stay inside existing core pure modules (`exportDockerfile.ts`, `compileGraphComposition.ts`, `compileTester.ts`, `resolveMeshStage.ts`, `serviceGraph.ts`, `checkInfra.ts`, `service/command.ts`, `assertBuildArgs.ts`, `runServiceModule.ts`) with zero new files or dependencies. Fixture isolation (`basicDockerfile` defaulting to `[]`) restores the 5 env/ref/int tests cleanly without weakening V5 collision enforcement, and a 2-line `SIGTERM` handler in `[VAR15]` eliminates the 4×10s Docker stop timeout.

**Tech Stack:** TypeScript ESM (Node ≥ 20), commander, vitest. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.0.0.md` and `.docs/execution_docs/10-implement_v5.0/00_PLAN.md`.

## Execution rules

- Work on a new branch `fix/v5.0-audit-fixes` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm check:full`) as a gate between tasks. Run only the targeted verification commands listed in each task.
- **Do not repeat initial checks** between tasks. Verify only what changed in the current task.
- Use `pnpm exec vitest ...` (never `npx`, which triggers `devEngines.packageManager` rejection).
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **Test fixture isolation:** `basicDockerfile(args: readonly string[] = [])` and `writeBasic(build = basicBuild(), dockerfileArgs: readonly string[] = [])` in `tests/v3/support/fixtures.ts` default to `[]` (declaring only `ARG EXEC_MODE` and `ARG INFRA_MODE`). `tests/v3/buildArgs.test.ts` passes `FIXTURE_BUILD_ARGS` explicitly via a local helper. Do **not** weaken `assertNoEnvArgCollisions` or alter the 5 failing env/ref/int test assertions.
2. **`[CFG05]` update:** Replace `["tester", "requisites"]` with `["tester", "buildArgs"]` in `tests/v3/schemaMatrix.test.ts` so kind spoofing remains tested while reflecting V5's legal `tester.requisites`.
3. **Mesh export `variant` consistency:** `exportDockerfile` for `composition: "mesh"` always returns the mesh source's `variant` (`sourceEntry.variant`, or `undefined` if none) across `main`, materialized ordinary services, and dormant ordinary services.
4. **Mesh export `--service tester` guard:** `builder mesh export dockerfile <source> <stage> --service tester` (when `<source> !== "tester"`) fails fast with `ScriptError(..., { exitCode: 2 })` directing the caller to `builder mesh export dockerfile tester <stage>`.
5. **Multi-service `env`/`ARG` collision parity:** Both `compileGraphComposition` (for ordinary modules) and `compileTester` check `assertNoEnvArgCollisions` on **every** local-build service in `raw.services`, matching `validateDormantModules.ts`. Helper services in `tester` check their own Compose `environment` + `env_file`; the selected `tester.service` also checks `tester.env` + `.env.e2e-tester`.
6. **Valueless `build.args` on `main` `override-compose`:** Extract `{ args, valuelessKeys }` via `extractComposeBuildArgs` in `compileGraphComposition` so `[BAR12]` runtime normalization stays intact while `mainBuilds.valuelessArgKeys` feeds `renderExport` to fail fast on export.
7. **Uninterpolated `${VAR}` in `assertNoEnvArgCollisions`:** When `validationMode: true` leaves ordinary/`tester` `build.args` uninterpolated (no custom `interpolate` passed), omit uninterpolated `${VAR}` entries from the `args` map passed to `assertNoEnvArgCollisions` (preventing literal `${VAR}` expansion in `FROM`), and in `exportDockerfile` run `assertNoEnvArgCollisions` after `interpolateExportArgs` for materialized builds as well.
8. **Fail-fast `--variant` before Docker checks:** `checkInfra` validates `resolveRequestedVariant` **before** calling `checkDockerfile` (Hadolint) / `checkDockerfileContract` (Conftest). `service.hook("preAction")` validates `--variant` (`assertSingleVariant` for `dev`/`prod`, `resolveRequestedVariant(..., "all-or-one", ...)` for `test`/`test-unit`/`test-e2e`) **before** calling `checkInfra`.
9. **Mesh `tester.requisites` `false` deletion validation:** `resolveMeshStage` records deleted `tester.requisites` entries (`deletedTesterRequisites`), and `buildDeclaredGraph` validates every deleted `<source>.source.<ordinary>` target exists in `input.nodes` (failing with `ConfigError` `"Unknown requisite target"` when missing).
10. **Docker test stop performance (`[VAR15]`):** Install `signal.signal(signal.SIGTERM, lambda *_: os._exit(0))` and `SIGINT` in `[VAR15]`'s `server.py` (matching `tests/docker-acceptance/v3-runtime/serve.py`).
11. **No catalog ID count change:** All new regression assertions live inside existing cataloged test cases (`EXP18`, `EXP20`, `EXP26`, `COL04`, `VAR14`, `DRM05`, `DRM07`, `CFG05`), keeping the registry count at **463**.

## Global Constraints

- Very strict types: zero `any`, zero `as unknown as`, zero non-null `!` in modified/added lines; `readonly` interfaces; exhaustive `never` switches.
- Keep all guards and validation logic pure inside `src/core/`; CLI hooks/handlers stay thin.
- `pnpm check:no-console` and `pnpm check:v3-no-legacy` must stay clean.

## Review Focus

1. `builder mesh export dockerfile web prod --json` must report `"variant": "web"` identically for `main`, a materialized ordinary service, and a dormant ordinary service (`EXP18`).
2. `builder service up dev` (missing `--variant` on a multi-variant service) and `builder check --variant bogus` must reject with exit code 2 **without** running Hadolint/Conftest (`VAR14`).
3. A multi-service ordinary module or multi-service `tester` whose *helper* container collides on an `env`/`ARG` must fail `compileServiceComposition` (not only `builder check`) (`COL04`).
4. Valueless `args: ["FOO"]` in `main`'s `override-compose` must still normalize in `[BAR12]` runtime compilation while failing fast on `export dockerfile` (`EXP20`).
5. Deleting a nonexistent target in `mesh.json` `e2e.services.tester.requisites: { "api.source.ghost": false }` must fail with `ConfigError` (`"Unknown requisite target"`) (`DRM07`).

---

### Task 1: Fix Core Bugs, Remove Non-Null `!` Assertions, and Restore the 6 Failing Fast Tests

**Files:**
- Modify: `src/core/config/types.ts`
- Modify: `src/core/config/resolveMeshStage.ts`
- Modify: `src/core/config/serviceGraph.ts`
- Modify: `src/core/dockerfile/assertBuildArgs.ts`
- Modify: `src/core/composition/compileTester.ts`
- Modify: `src/core/composition/compileGraphComposition.ts`
- Modify: `src/core/dockerfile/exportDockerfile.ts`
- Modify: `src/core/checkers/checkInfra.ts`
- Modify: `src/commands/service/command.ts`
- Modify: `src/core/runners/runServiceModule.ts`
- Modify: `tests/v3/support/fixtures.ts`
- Modify: `tests/v3/buildArgs.test.ts`
- Modify: `tests/v3/schemaMatrix.test.ts`
- Modify: `tests/v3/exportDockerfile.test.ts`
- Modify: `tests/v3/envArgCollision.test.ts`
- Modify: `tests/v3/variants.test.ts`
- Modify: `tests/v3/dormantModules.test.ts`

**Interfaces:**
- `EffectiveMeshConfig` and `EffectiveComposition` gain `readonly deletedTesterRequisites?: readonly { readonly target: string; readonly origin: Origin }[]`.
- `exportDockerfile` mesh branch returns `variant: sourceEntry.variant` consistently and rejects `<source> !== "tester"` with `service === "tester"` (`exitCode: 2`).
- `writeBasic(build?: BuildJson, dockerfileArgs?: readonly string[]): string` and `basicDockerfile(args?: readonly string[]): string` default to `[]`.

- [ ] **Step 1: Add regression assertions to existing test files and fix fixture defaults**

1. `tests/v3/support/fixtures.ts`: change `basicDockerfile(args: readonly string[] = [])` and `writeBasic(build: BuildJson = basicBuild(), dockerfileArgs: readonly string[] = [])` to pass `dockerfileArgs` to `basicDockerfile(dockerfileArgs)`.
2. `tests/v3/buildArgs.test.ts`: import `FIXTURE_BUILD_ARGS` from `./support/fixtures.js` and add a local helper `const writeArgs = (build = basicBuild()) => writeBasic(build, FIXTURE_BUILD_ARGS);` used in place of `writeBasic` inside `buildArgs.test.ts`.
3. `tests/v3/schemaMatrix.test.ts`: in `[CFG05]`, replace `["tester", "requisites"]` with `["tester", "buildArgs"]`.
4. `tests/v3/exportDockerfile.test.ts`:
   - In `[EXP18]` (or `[EXP19]`): add a multi-variant mesh source (`web` with `variant: "web"`) and assert `exportDockerfile` returns `variant: "web"` for `main`, a materialized ordinary service, and a dormant ordinary service.
   - In `[EXP20]`: add an assertion that `main` with `override-compose` containing `build: { args: ["VER"] }` fails `exportDockerfile` (`has no value in Compose`) and writes nothing.
   - In `[EXP26]`: assert `exportDockerfile({ composition: "mesh", stage: "e2e", source: "api", service: "tester" }, ...)` rejects with `exitCode: 2` and points to `mesh export dockerfile tester`.
5. `tests/v3/envArgCollision.test.ts`:
   - In `[COL04]`: add a multi-service ordinary module (`worker` + `sidecar` helper with `build.dockerfile` colliding with `sidecar`'s Compose `environment`) and a multi-service `tester` (`runner` + `helper` with `build.dockerfile` colliding with `helper`'s Compose `environment`), asserting `compileServiceComposition` rejects both.
6. `tests/v3/variants.test.ts`:
   - In `[VAR14]`: assert that calling `checkInfra(root, { dockerfile: spy1, dockerfileContract: spy2 }, { variant: "unknown" })` throws AND `spy1` / `spy2` were called **0 times**.
   - In `[VAR13]`: assert `runCli(["node", "builder", "service", "up", "dev", "--dry-run", "-C", root])` and `checkInfra` with missing/unknown `--variant` fail with exit code 2.
7. `tests/v3/dormantModules.test.ts`:
   - In `[DRM07]`: add `mesh.e2e = { services: { tester: { requisites: { "api.source.ghost": false } } } }` and assert `compileMeshComposition("e2e", ...)` throws `ConfigError` matching `/Unknown requisite target/`.

- [ ] **Step 2: Run targeted tests to confirm new assertions fail before code fixes**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/exportDockerfile.test.ts tests/v3/envArgCollision.test.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts`
Expected: FAIL on the new regression assertions added in Step 1.

- [ ] **Step 3: Implement all core fixes with strict types (zero `!` assertions in touched code)**

1. `src/core/config/types.ts` & `src/core/config/resolveMeshStage.ts` & `src/core/config/serviceGraph.ts`:
   - Add `readonly deletedTesterRequisites?: readonly { readonly target: string; readonly origin: Origin }[]` to `EffectiveMeshConfig` and `EffectiveComposition`.
   - In `resolveMeshStage`: when `next.requisites` has `kind === false`, record `{ target: key, origin: originFor(sourceFile, `${layer}.services.tester.requisites.${key}`, layer) }` in `deletedTesterRequisites`.
   - In `buildDeclaredGraph`: validate every entry in `input.deletedTesterRequisites ?? []` with the same `MESH_TESTER_TARGET_PATTERN` + `input.nodes.has(target)` check as live `testerEdges` (throwing `ConfigError` `"Unknown requisite target"`). Replace `match[1]!`/`match[2]!` with destructured narrowing `const [, meshRoot, ordinary] = match; if (!meshRoot || !ordinary) return fail(...)`.
2. `src/core/dockerfile/assertBuildArgs.ts`:
   - Eliminate `rootStage!` by extracting a local helper returning `DockerStage` (`if (!found) return fail(...); return found;`).
3. `src/core/composition/compileGraphComposition.ts`:
   - Pass `...(input.mesh?.deletedTesterRequisites ? { deletedTesterRequisites: input.mesh.deletedTesterRequisites } : {})` into `buildDeclaredGraph`.
   - For `main`'s `override-compose`: use `extractComposeBuildArgs` to capture both `args` (into `mainOverrideBuildArgs`) and `valuelessKeys` (into `mainOverrideValuelessArgs: Map<NodeId, readonly string[]>`), and pass `valuelessArgKeys: mainOverrideValuelessArgs.get(id) ?? []` into `mainBuilds` (excluding any key shadowed by `meshArgs`).
   - For materialized ordinary modules: track all local-build services in `raw.services` (not only `rawRep`) and check `assertNoEnvArgCollisions` on every local-build service in the module (using `declEnvEntries` + `collectComposeServiceEnvEntries(rawSvc, file, localName)`). For `validationMode: true` without `interpolate`, omit keys whose raw value satisfies `needsInterpolation(v)` from the `args` map passed into `assertNoEnvArgCollisions` so `FROM` never expands a literal `"${VAR}"`.
   - Avoid invoking `compileTester` twice with `interpolate`: on the first `validationOnly: true` call (line 271), omit `interpolate` and skip collision checks (or run `compileTester` once if `validationOnly` is only for pre-port reference validation — simpler: pass `skipEnvCollisionCheck: true` on the `validationOnly: true` pre-pass so `assertNoEnvArgCollisions` and `interpolate` run exactly once on the real pass!).
4. `src/core/composition/compileTester.ts`:
   - Support optional `readonly skipEnvCollisionCheck?: boolean` on `TesterCompileInput`.
   - When `!input.skipEnvCollisionCheck`: loop over **every** `[localName, rawSvc]` in `raw.services` (not only `tester.service`), extract `extractLocalComposeBuild`, build `envEntries` (`tester.env` + `.env.e2e-tester` + Compose env/env_file for `localName === tester.service`; Compose env/env_file only for helper services), omit uninterpolated `${VAR}` keys when `validationOnly && !input.interpolate`, and call `assertNoEnvArgCollisions`.
5. `src/core/dockerfile/exportDockerfile.ts`:
   - In `case "mesh"`:
     - Immediately after the `request.source === "tester"` checks, if `request.service === "tester"`, throw `new ScriptError('Use "builder mesh export dockerfile tester <stage>" to export the mesh tester; source testers are not part of mesh composition', { exitCode: 2 })`.
     - Resolve `const resolvedMesh = resolveMeshStage(getMeshJson(projectDir), request.stage, meshFile);` and look up `const sourceEntry = resolvedMesh.services[request.source];` once, so `const variant = sourceEntry?.variant;` is returned for **all three** branches (`main`, materialized ordinary, dormant ordinary).
     - Replace `loaded.get(request.source)!` with explicit narrowing guard (`const extended = loaded.get(request.source); if (!extended) throw new ScriptError(...)`).
     - When returning a materialized ordinary or `tester` build whose `args` needed interpolation (`Object.values(build.args).some(needsInterpolation)`), re-run `assertNoEnvArgCollisions` after `interpolateExportArgs` (or pass `interpolate` directly to `compileServiceComposition`/`compileMeshComposition`, which already interpolates when `interpolate` is provided, and pass `composeInterpolator` when `options.interpolate` is omitted ONLY if `needsInterpolation` is detected — even simpler: pass `interpolate: options.interpolate ?? composeInterpolator` into `compileServiceComposition` / `compileMeshComposition` inside `exportDockerfile.ts`! Wait: check `tests/v3/exportDockerfile.test.ts` fast tests — `composeInterpolator` is ONLY invoked when `needsInterpolation(v)` is true, so fast tests without `${VAR}` never spawn Docker, AND real CLI runs with `${VAR}` interpolate once before `assertNoEnvArgCollisions`! Verify this passes `[PKG08]` no-external-process guard in fast tests!).
6. `src/core/checkers/checkInfra.ts` & `src/commands/service/command.ts`:
   - In `checkInfra`: call `resolveRequestedVariant(buildJson, options.variant, "all-or-one", ...)` **before** `(adapters.dockerfile ?? checkDockerfile)` and `(adapters.dockerfileContract ?? checkDockerfileContract)`.
   - In `src/commands/service/command.ts` `preAction`: inside `if (actionCommand.name() === "up")`, validate `--variant` before `checkInfra`: for `dev`/`prod` call `assertSingleVariant(getBuildJson(projectDir), options.variant, { sourceFile, command: \`builder service up \${stage}\` })`; for `test`/`test-unit`/`test-e2e` call `resolveRequestedVariant(getBuildJson(projectDir), options.variant, "all-or-one", { sourceFile, command: \`builder service up \${stage}\` })`.
7. `src/core/runners/runServiceModule.ts`:
   - Replace `compiled.modules.get(nodeId(undefined, options.service))!.representative` with an explicit guard throwing `ScriptError` if missing.

- [ ] **Step 4: Run targeted fast tests, typecheck, and no-console check**

Run:
`pnpm typecheck && pnpm check:no-console && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/schemaMatrix.test.ts tests/v3/environment.test.ts tests/v3/environmentMatrix.test.ts tests/v3/references.test.ts tests/v3/specIntegration.test.ts tests/v3/buildArgs.test.ts tests/v3/buildModes.test.ts tests/v3/exportDockerfile.test.ts tests/v3/envArgCollision.test.ts tests/v3/variants.test.ts tests/v3/dormantModules.test.ts`
Expected: PASS (0 type errors, 0 console writes, all 11 test files green — including all 6 previously failing tests and all new regression checks).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/ tests/v3/
git commit -m "fix: resolve v5 audit bugs, collision parity, mesh export variants, and fixture isolation"
```

---

### Task 2: Fix `[VAR15]` SIGTERM Stop Timeout, Polish Spec/Docs, Commit Feature Request `0004`, Rebuild `dist/`, and Verify Real Docker

**Files:**
- Modify: `tests/v3/docker/v5Features.test.ts`
- Modify: `.docs/specs_v3/feature_spec_v5.0.0.md`
- Modify: `docs/reference/dockerfile-export.md`
- Stage & commit: `feature-requests/0004-complete-recipe-parity-and-variants.md`

**Interfaces:**
- Consumes from Task 1: updated `dist/bin.js` (via `pnpm build`), mesh export `variant` metadata, and all core fixes.

- [ ] **Step 1: Add `SIGTERM`/`SIGINT` handler to `[VAR15]` `server.py` and polish export spec/reference notes**

1. `tests/v3/docker/v5Features.test.ts`:
   - In `[VAR15]`'s `serverPy`, add `import signal` and `signal.signal(signal.SIGTERM, lambda *_: os._exit(0))` + `signal.signal(signal.SIGINT, lambda *_: os._exit(0))` before `HTTPServer(...).serve_forever()` so containers stop immediately instead of waiting 10s for `SIGKILL`.
2. `.docs/specs_v3/feature_spec_v5.0.0.md` & `docs/reference/dockerfile-export.md`:
   - Add concise 1-line clarifications:
     - Valueless Compose `build.args` rejection on export applies to `main`'s `override-compose` as well as ordinary modules and `tester`.
     - `builder mesh export dockerfile <source> <stage> --service tester` is rejected (exit code 2); use `builder mesh export dockerfile tester <stage>`.
     - `builder mesh export dockerfile <source> <stage> --json` reports the mesh source's `variant` consistently for `main`, materialized ordinary services, and dormant ordinary services.

- [ ] **Step 2: Rebuild `dist/`, verify docs/catalog/fast coverage, and run `v5Features.test.ts`**

Run:
`pnpm build && pnpm check:v3-no-legacy && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts tests/conformance/v3-requirements.test.ts && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/v5Features.test.ts`
Expected: PASS (`[EXP27]`, `[VAR15]`, `[DRM15]`, `[DRM16]` all pass, `[VAR15]` completes in ~12–15s instead of ~39s, zero leaked Docker images).

- [ ] **Step 3: Commit Task 2 (including `feature-requests/0004-complete-recipe-parity-and-variants.md`)**

```bash
git add tests/v3/docker/v5Features.test.ts .docs/specs_v3/feature_spec_v5.0.0.md docs/reference/dockerfile-export.md feature-requests/0004-complete-recipe-parity-and-variants.md
git commit -m "fix: speed up v5 docker tests, polish export docs, and commit feature request 0004"
```
