# Builder 5.1.0 `gitRef` Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task in one session. **Do not use subagents** for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all security, recovery, performance, typing, and test-coverage gaps found in the V5.1.0 `gitRef` audit, align `[MSH05]` and `CHANGELOG.md`, rebuild `dist/`, and verify `[GIT15]` passes against the built `5.1.0` CLI.

**Architecture:** Harden pure path/symlink validation in `src/core/mesh/gitModulesParser.ts` (post-write `canonicalPath` verification catching chained symlink escapes and cycles, empty-target rejection, `.gitmodules` containment), make `src/core/mesh/materializeGitSource.ts` single-pass per unit with chunked `cat-file --batch` and `ENOENT`-specific missing-git diagnostics, eliminate duplicate `loadMeshSources` passes in `src/core/mesh/checkers/checkMeshServices.ts`, make `src/commands/mesh/commands/down/handler.ts` strictly read-only with per-entry isolation and orphaned Phase 1 state recovery, isolate per-stage planning in `src/core/mesh/pruneGitSourceCache.ts`, and export a strict `DockerPruneSpawner` type eliminating `as unknown as`.

**Tech Stack:** TypeScript ESM (Node ≥ 20), vitest, local `git` CLI, Docker Engine + Compose (for `[GIT14]`/`[GIT15]`). No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.1.0.md` and `.docs/execution_docs/11-implement_v5.1/00_PLAN.md`.

## Global Constraints

- Work on branch `fix/v5.1-git-ref-audit` created from `main` (commit `.docs/execution_docs/11-implement_v5.1/01_FIX_PLAN.md` on `main` before creating a worktree).
- **Do not use subagents** for implementation, verification, or review.
- **Never run `make test`, `pnpm test`, `pnpm test:v3`, or `pnpm check:full` as a gate between tasks.** Run only the targeted affected tests listed in each task. Do not repeat initial checks between tasks.
- Always invoke vitest with `pnpm exec vitest run ...` (never `npx`, which fails `devEngines.packageManager`).
- Repo is not graphified (no graphify index exists).
- **Very strict types:** Zero `any`, zero `as unknown as`, zero non-null `!` in new or modified lines; `readonly` properties on all new interfaces/types; exhaustive `switch` with `const exhaustive: never = ...`.
- **Descriptive names & pure core:** Use self-documenting names (`assertResolvedTreeSymlinksSafe`, `assertSafeSubmoduleGitDir`, `DockerPruneSpawner`, `discoverOrphanedGitSourceStates`, `GIT_BATCH_CHUNK_SIZE`). Keep all guards and business logic pure in `src/core/`; keep CLI handlers and git subprocess execution thin.
- **All decisions locked:**
  1. Reject empty `""` symlink targets in `assertSafeSymlinkTarget`, verify post-write `canonicalPath` of every written symlink inside `tempTreeDir` via `assertResolvedTreeSymlinksSafe` before writing `.materialized`/renaming, and guard submodule git dirs with `assertSafeSubmoduleGitDir` (`isPathInside`).
  2. In `materializeGitSource.ts`, only report missing local `git` on `spawnError.code === "ENOENT"` (report actual error on `ENOBUFS`/others), pass `"--"` before `repoRelativePath` in `ls-tree`, reuse already-listed `ResolvedExtractionUnit.entries` (single `ls-tree -r -z` per unit), and chunk `cat-file --batch` to `GIT_BATCH_CHUNK_SIZE = 200` OIDs.
  3. Include `(gitRef ${entry.gitRef})` in `loadMeshSources.ts` variant-mismatch `ConfigError` reasons; eliminate duplicate `loadMeshSources` passes in `checkMeshServices.ts` by calling `applyMeshExtends` + `compileGraphComposition` on the already-loaded `loaded` map.
  4. In `src/commands/mesh/commands/down/handler.ts`, never materialize snapshots during `down`: use read-only `tryResolveGitSourceCacheKey` inside a per-entry `try/catch` (falling back to `canonicalSourcePath` as `dir` when `tree/build.json` is absent so project names never degrade to basename `"tree"`), and scan existing `.builder/git-sources/*/state/.builder/run*.state` to tear down and clear orphaned Phase 1 runs.
  5. Wrap each stage in `collectReferencedKeysFromMesh` (`src/core/mesh/pruneGitSourceCache.ts`) in its own `try/catch`.
  6. Export `DockerPruneSpawnResult` and `DockerPruneSpawner` from `src/core/dockerPrune.ts` (natively satisfied by `spawnSync`) and use it in `pruneBuilderResources`, `handlePrune`, and `[GIT13]`.
  7. Keep Phase 1 deduplication by `(canonicalSourcePath, gitRef ?? null, variant ?? null)`; update `[MSH05]`'s title in `tests/v3/meshWorkflowMatrix.test.ts` and note it in `CHANGELOG.md`.

## Review Focus

1. **Chained symlink escape & symlink loop:** Committed `sub/link1 -> ..` + `sub/link2 -> link1/..` and self-referential symlink loops (`a -> b`, `b -> a`) pass naive lexical `path.resolve` checks and must be rejected inside `tempTreeDir` before `.materialized` is written (`[GIT06]`).
2. **Crafted `.gitmodules` traversal name (`[submodule "../../evil"]`):** Must throw `ConfigError` before probing any path outside `<gitCommonDir>/modules` (`[GIT06]`).
3. **Nested `160000` submodule inside a service directory:** `services/app` containing nested submodule `services/app/shared` must extract `tree/shared/...` via `collectSubmoduleUnitsRecursive` (`[GIT07]`).
4. **Full `checkMesh` contract validation on `gitRef` snapshots:** Variants, dormant ordinary modules, runtime `env`/`ARG` collisions, and real `checkDockerfileContract` must all run and fail accurately on `gitRef` snapshots (`[GIT10]`).
5. **`mesh down test` read-only isolation & orphan recovery:** Running `handleMeshDown("test")` with `.builder/git-sources/` deleted must not re-materialize snapshots, must still tear down both `api` and `api-prev` (`-git-<sha7>`), must isolate broken `gitRef` entries from healthy siblings, and must clean orphaned `.builder/git-sources/<old>/state/.builder/run.state` (`[GIT11]`).

---

### Task 1: Harden Materializer Security, Error Discrimination, Batching, Variant Diagnostics & Single-Pass `checkMeshServices`

**Files:**
- Modify: `src/core/mesh/gitModulesParser.ts`
- Modify: `src/core/mesh/materializeGitSource.ts`
- Modify: `src/core/mesh/loadMeshSources.ts`
- Modify: `src/core/mesh/checkers/checkMeshServices.ts`
- Test: `tests/v3/gitRefMeshSource.test.ts` (`[GIT06]`, `[GIT07]`, `[GIT10]`)

**Interfaces:**
- Consumes: `canonicalPath`, `isPathInside` (`src/utils/paths.js`), `compileGraphComposition` (`src/core/composition/compileGraphComposition.js`), `ConfigError` (`src/errors/ConfigError.js`).
- Produces:
```ts
// src/core/mesh/gitModulesParser.ts
export function assertResolvedTreeSymlinksSafe(
  treeRoot: string,
  symlinkRelativePaths: readonly string[],
  errorContext: SymlinkErrorContext,
): void;
export function assertSafeSubmoduleGitDir(
  modulesBaseDir: string,
  submoduleName: string,
  errorContext: SymlinkErrorContext,
): string;
```

- [ ] **Step 1: Write the failing tests in `tests/v3/gitRefMeshSource.test.ts` (`[GIT06]`, `[GIT07]`, `[GIT10]`)**

Import `assertSafeSubmoduleGitDir` and `assertSafeSymlinkTarget` from `../../src/core/mesh/gitModulesParser.js` and add these concrete failing assertions to `[GIT06]`, `[GIT07]`, and `[GIT10]`:

```ts
// In [GIT06]:
fs.mkdirSync(path.join(repoDir, "services/chain-esc/sub"), { recursive: true });
writeServiceFiles(path.join(repoDir, "services/chain-esc"));
fs.symlinkSync("..", path.join(repoDir, "services/chain-esc/sub/link1"));
fs.symlinkSync("link1/..", path.join(repoDir, "services/chain-esc/sub/link2"));
const chainedSymlinkSha = commitAll(repoDir, "chained escaping symlink");

fs.mkdirSync(path.join(repoDir, "services/loop-esc"), { recursive: true });
writeServiceFiles(path.join(repoDir, "services/loop-esc"));
fs.symlinkSync("b", path.join(repoDir, "services/loop-esc/a"));
fs.symlinkSync("a", path.join(repoDir, "services/loop-esc/b"));
const loopSymlinkSha = commitAll(repoDir, "symlink loop");

expect(() =>
  materializeGitSource({ ...baseReq, sourcePath: "./services/chain-esc", gitRef: chainedSymlinkSha }),
).toThrow(/symlink|escapes/i);
expect(() =>
  materializeGitSource({ ...baseReq, sourcePath: "./services/loop-esc", gitRef: loopSymlinkSha }),
).toThrow(/symlink|cycle|loop|escapes/i);

const enobufsRunner = () => ({
  status: -1,
  stdout: Buffer.alloc(0),
  stderr: "",
  spawnError: Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" }),
});
expect(() => materializeGitSource({ ...baseReq, gitRunner: enobufsRunner })).toThrow(/ENOBUFS/);
expect(() => materializeGitSource({ ...baseReq, gitRunner: enobufsRunner })).not.toThrow(/git executable is required/i);

expect(() =>
  assertSafeSubmoduleGitDir("/repo/.git/modules", "../../evil", {
    sourceFile: "/repo/mesh.json",
    configPath: "services.api.gitRef",
  }),
).toThrow(ConfigError);
expect(() =>
  assertSafeSymlinkTarget("/tmp/tree", "bad-empty", "", {
    sourceFile: "/repo/mesh.json",
    configPath: "services.api.source",
  }),
).toThrow(ConfigError);

// In [GIT07]:
const nestedSubRepo = initGitRepo("git07-nested-sub");
fs.writeFileSync(path.join(nestedSubRepo, "lib.txt"), "nested-v1");
commitAll(nestedSubRepo, "nested sub v1");

const nestedParentRepo = initGitRepo("git07-nested-parent");
writeServiceFiles(path.join(nestedParentRepo, "services/app"), { name: "app" });
runGit(nestedParentRepo, [
  "-c",
  "protocol.file.allow=always",
  "submodule",
  "add",
  nestedSubRepo,
  "services/app/shared",
]);
const nestedParentSha = commitAll(nestedParentRepo, "add nested submodule");

const nestedOk = materializeGitSource({
  meshDir: nestedParentRepo,
  sourceFile: path.join(nestedParentRepo, "mesh.json"),
  alias: "app-prev",
  sourcePath: "./services/app",
  gitRef: nestedParentSha,
  sourceConfigPath: "services.app-prev.source",
  gitRefConfigPath: "services.app-prev.gitRef",
});
expect(fs.readFileSync(path.join(nestedOk.treeDir, "shared/lib.txt"), "utf8")).toBe("nested-v1");

// In [GIT10]:
// Replace the trivial validMeshDir setup with a gitRef snapshot declaring `variants: { web: ... }` and dormant ordinary module `job`:
const variantSvcDir = path.join(validMeshDir, "services/api");
fs.mkdirSync(path.join(variantSvcDir, "e2e"), { recursive: true });
fs.writeFileSync(
  path.join(variantSvcDir, "build.json"),
  JSON.stringify(
    {
      name: "api",
      services: {
        main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
        tester: { compose: "e2e/compose.yml", service: "runner" },
        job: { compose: "job.yml", service: "job" },
      },
      variants: {
        web: { services: { main: { buildArgs: { APP_VER: "web-v1" } } } },
      },
    },
    null,
    2,
  ),
);
fs.writeFileSync(path.join(variantSvcDir, "Dockerfile"), basicDockerfile(["APP_VER"]));
fs.writeFileSync(
  path.join(variantSvcDir, "job.yml"),
  'services:\n  job:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
);
fs.writeFileSync(
  path.join(variantSvcDir, "e2e/compose.yml"),
  'services:\n  runner:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
);
writeMeshTester(validMeshDir);
const validSha = commitAll(validMeshDir, "variant + dormant v1");
fs.writeFileSync(
  path.join(validMeshDir, "mesh.json"),
  JSON.stringify(
    {
      name: "check-ok",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        "api-prev": { source: "./services/api", gitRef: validSha, variant: "web" },
      },
    },
    null,
    2,
  ),
);
expect(() => checkMesh(validMeshDir)).not.toThrow();

// Missing variant on gitRef source names alias and gitRef:
fs.writeFileSync(
  path.join(validMeshDir, "mesh.json"),
  JSON.stringify(
    {
      name: "check-missing-variant",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        "api-prev": { source: "./services/api", gitRef: validSha },
      },
    },
    null,
    2,
  ),
);
expect(() => checkMesh(validMeshDir)).toThrow(new RegExp(`api-prev.*${validSha}|${validSha}.*api-prev`));

// Runtime env colliding with Dockerfile ARG APP_VER fails checkMesh with materialized sourceFile:
fs.writeFileSync(
  path.join(validMeshDir, "mesh.json"),
  JSON.stringify(
    {
      name: "check-collision",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        "api-prev": {
          source: "./services/api",
          gitRef: validSha,
          variant: "web",
          extends: { main: { env: { APP_VER: "runtime-collision" } } },
        },
      },
    },
    null,
    2,
  ),
);
expect(() => checkMesh(validMeshDir)).toThrow(/APP_VER/);
```

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts -t "GIT06|GIT07|GIT10"`
Expected: FAIL (`assertSafeSubmoduleGitDir` not exported, chained symlink escape not rejected, `ENOBUFS` misreported as missing git executable, variant error missing `gitRef`).

- [ ] **Step 3: Implement guards, single-pass materialization, chunked batching, variant diagnostics, and single-pass `checkMeshServices`**

1. **`src/core/mesh/gitModulesParser.ts`:**
   - In `assertSafeSymlinkTarget`: reject `rawLinkTarget.trim().length === 0` with `ConfigError`.
   - Implement `assertResolvedTreeSymlinksSafe(treeRoot, symlinkRelativePaths, errorContext)`: compute `canonicalRoot = canonicalPath(treeRoot)`. For each `entryRelativePath`, resolve `canonicalPath(path.join(treeRoot, entryRelativePath))` inside `try/catch` (wrapping `ELOOP` or resolution failure as `ConfigError` `"Committed symlink '${entryRelativePath}' forms a cycle or escapes materialized source root"`), then verify `path.relative(canonicalRoot, resolved)` does not equal `".."`, start with `"..${path.sep}"` / `"../"`, or satisfy `path.isAbsolute(...)`.
   - Implement `assertSafeSubmoduleGitDir(modulesBaseDir, submoduleName, errorContext)`: reject blank `submoduleName`, segments equal to `".."` or `""`, or `!isPathInside(modulesBaseDir, candidate)` with `ConfigError`, returning `candidate`.
2. **`src/core/mesh/materializeGitSource.ts`:**
   - In `assertGitAvailable`: inspect `(result.spawnError as NodeJS.ErrnoException).code === "ENOENT"` for `"Local git executable is required..."`; for all other `spawnError` values throw `"Git command failed while resolving gitRef '${request.gitRef}' for mesh source '${request.alias}': ${result.spawnError.message}"`.
   - Line 293: add `"--"` before `repoRelativePath`: `["--git-dir", repoInfo.gitCommonDir, "ls-tree", "-z", request.gitRef, "--", repoRelativePath]`.
   - Add `readonly entries: readonly GitTreeEntry[];` to `ResolvedExtractionUnit`; populate each unit's `entries` once in `buildExtractionPlan` / `collectSubmoduleUnitsRecursive`, and read `unit.entries` inside `extractUnitIntoTree` (eliminating duplicate `ls-tree -r -z` calls).
   - Replace `resolveSubmoduleGitDir` calls with `assertSafeSubmoduleGitDir(modulesBaseDir, submoduleName, { sourceFile: request.sourceFile, configPath: request.gitRefConfigPath, ...(request.stage ? { stage: request.stage } : {}) })`.
   - In `readBatchObjects`: split `uniqueOids` into chunks of `GIT_BATCH_CHUNK_SIZE = 200` and run `cat-file --batch` per chunk, accumulating into `map`.
   - Collect all written symlink relative paths across all `plan.units` inside `materializeGitSource`, then call `assertResolvedTreeSymlinksSafe(tempTreeDir, writtenSymlinks, { sourceFile: request.sourceFile, configPath: request.sourceConfigPath, ...(request.stage ? { stage: request.stage } : {}) })` before checking `build.json` and writing `.materialized`.
3. **`src/core/mesh/loadMeshSources.ts`:**
   - Append `const gitRefNote = entry.gitRef !== undefined ? \` (gitRef ${entry.gitRef})\` : "";` in all three variant-mismatch `ConfigError` reason strings.
4. **`src/core/mesh/checkers/checkMeshServices.ts`:**
   - Import `compileGraphComposition` from `../../composition/compileGraphComposition.js` and remove unused `compileMeshComposition` import.
   - Inside `for (const stage of MESH_CONFIG_STAGES)`: after checking `policy` once per unique `build.projectDir`, call `applyMeshExtends(resolvedMesh, loaded, stage)`, `compileGraphComposition({ stage, composition: "mesh", projectDir: root, name: resolvedMesh.name, instances: loaded, mesh: resolvedMesh, validationMode: true })`, and `validateDormantMeshModules(resolvedMesh, loaded, stage)`.

- [ ] **Step 4: Run targeted tests and typecheck to verify they pass**

Run: `pnpm typecheck && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts`
Expected: PASS (0 type errors, `[GIT01]`–`[GIT13]` green).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/core/mesh/gitModulesParser.ts src/core/mesh/materializeGitSource.ts src/core/mesh/loadMeshSources.ts src/core/mesh/checkers/checkMeshServices.ts tests/v3/gitRefMeshSource.test.ts
git commit -m "fix(mesh): harden gitRef symlink/submodule safety, batching, and single-pass checks"
```

---

### Task 2: Read-Only `mesh down test` Recovery, Per-Stage `prune`, Strict `DockerPruneSpawner`, `[MSH05]`/`CHANGELOG.md` Alignment & `dist/` Verification

**Files:**
- Modify: `src/commands/mesh/commands/down/handler.ts`
- Modify: `src/core/mesh/pruneGitSourceCache.ts`
- Modify: `src/core/dockerPrune.ts`
- Modify: `src/commands/prune/handler.ts`
- Modify: `tests/v3/gitRefMeshSource.test.ts` (`[GIT11]`, `[GIT13]`)
- Modify: `tests/v3/meshWorkflowMatrix.test.ts` (`[MSH05]` title)
- Modify: `CHANGELOG.md`

**Interfaces:**
- Consumes: `tryResolveGitSourceCacheKey`, `GIT_SOURCES_CACHE_RELATIVE_DIR` (`src/core/mesh/materializeGitSource.js`), `canonicalPath`, `resolveProjectDir` (`src/utils/paths.js`), `resolveInsideProject` (`src/core/config/pathSafety.js`), `readRunState`, `clearRunState` (`src/utils/runState.js`).
- Produces:
```ts
// src/core/dockerPrune.ts
export interface DockerPruneSpawnResult {
  readonly status: number | null;
  readonly stdout?: string | Buffer | null;
  readonly stderr?: string | Buffer | null;
  readonly error?: Error;
}
export type DockerPruneSpawner = (
  command: string,
  args: readonly string[],
  options?: { readonly stdio?: "inherit" | "pipe"; readonly encoding?: BufferEncoding },
) => DockerPruneSpawnResult;
export async function pruneBuilderResources(
  options?: PruneOptions,
  spawn?: DockerPruneSpawner,
): Promise<number>;

// src/commands/prune/handler.ts
export async function handlePrune(
  options?: PruneCliOptions,
  spawn?: DockerPruneSpawner,
): Promise<number>;
```

- [ ] **Step 1: Write the failing tests in `tests/v3/gitRefMeshSource.test.ts` (`[GIT11]`, `[GIT13]`)**

Import `type { DockerPruneSpawner }` from `../../src/core/dockerPrune.js` and `planGitSourceCachePrune` from `../../src/core/mesh/pruneGitSourceCache.js`. Update `[GIT11]` and `[GIT13]` with these concrete failing assertions:

```ts
// In [GIT11]:
// Delete `.builder/git-sources/` before running `handleMeshDown("test")` and seed an orphaned Phase 1 state file:
fs.rmSync(path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR), { recursive: true, force: true });
const orphanStateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, "deadbeef1234-abcdef123456/state");
const orphanStatePath = path.join(orphanStateDir, ".builder/run.state");
fs.mkdirSync(path.dirname(orphanStatePath), { recursive: true });
fs.writeFileSync(
  orphanStatePath,
  JSON.stringify({
    version: 3,
    projectName: "api-git-deadbee-test",
    stage: "test-unit",
    projectDir: orphanStateDir,
    timestamp: new Date().toISOString(),
  }),
);

const tornDownProjects: string[] = [];
const teardownSpy = vi.spyOn(teardownModule, "teardownCompose").mockImplementation(async (_yaml, _dir, opts) => {
  if (opts?.projectName) tornDownProjects.push(opts.projectName);
});
try {
  expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0);
  expect(tornDownProjects).toContain("api-test");
  expect(tornDownProjects).toContain("api-e2e");
  expect(tornDownProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-test`);
  expect(tornDownProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-e2e`);
  expect(tornDownProjects).toContain("api-git-deadbee-test");
  expect(fs.existsSync(path.join(materialized.treeDir, "build.json"))).toBe(false);
  expect(fs.existsSync(orphanStatePath)).toBe(false);

  // One broken gitRef entry in mesh.json must NOT skip sibling teardown:
  tornDownProjects.length = 0;
  fs.writeFileSync(
    path.join(meshDir, "mesh.json"),
    JSON.stringify(
      {
        name: "phase1-mesh",
        services: {
          tester: { compose: "./e2e.yml", service: "runner" },
          api: { source: "./services/api" },
          broken: { source: "../escapes-mesh", gitRef: OTHER_SHA },
        },
      },
      null,
      2,
    ),
  );
  expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0);
  expect(tornDownProjects).toContain("api-test");
  expect(tornDownProjects).toContain("api-e2e");
} finally {
  teardownSpy.mockRestore();
}

// In [GIT13]:
// Replace `as unknown as typeof spawnSync` with strictly typed spawner:
const fakeSpawn: DockerPruneSpawner = () => ({ status: 0, stdout: "", stderr: "" });

// Also assert per-stage resilience: valid prod gitRef stays protected even when e2e overlay has an immutability error:
fs.writeFileSync(
  path.join(meshDir, "mesh.json"),
  JSON.stringify(
    {
      name: "prune-mesh",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        "api-prev": { source: "./services/api", gitRef: activeSha },
      },
      e2e: {
        services: {
          "api-prev": { gitRef: OTHER_SHA },
        },
      },
    },
    null,
    2,
  ),
);
const resilientPlan = planGitSourceCachePrune(meshDir);
expect(resilientPlan?.referencedKeys.has(activeKey)).toBe(true);
```

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts -t "GIT11|GIT13"`
Expected: FAIL (`handleMeshDown` re-materializes `treeDir`, misses `api-git-deadbee-test`, drops `api` when `broken` throws; `DockerPruneSpawner` missing; `resilientPlan` drops `activeKey` when `e2e` fails).

- [ ] **Step 3: Implement read-only `handleMeshDown`, per-stage `pruneGitSourceCache`, strict `DockerPruneSpawner`, and `[MSH05]`/`CHANGELOG.md` alignment**

1. **`src/commands/mesh/commands/down/handler.ts`:**
   - Replace `resolveMeshSourceLocation` with read-only `resolveInsideProject`, `canonicalPath`, `tryResolveGitSourceCacheKey`, and `GIT_SOURCES_CACHE_RELATIVE_DIR`.
   - In `rootServiceEntriesForCleanup(meshDir)`: parse `getMeshJson(meshDir)` in its own `try/catch`, then wrap each base service entry inside its own per-entry `try/catch`:
     - If `entry.gitRef === undefined`: resolve `dir = resolveInsideProject(...)`, `canonicalSourcePath = canonicalPath(dir)`.
     - If `entry.gitRef !== undefined`: resolve `canonicalSourcePath = canonicalPath(resolveInsideProject(...))` and `cacheKey = tryResolveGitSourceCacheKey({ meshDir, sourceFile: meshPath, sourcePath: entry.source, gitRef: entry.gitRef })`. When `cacheKey !== undefined`, set `treeDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, cacheKey, "tree")`, `stateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, cacheKey, "state")`, and `dir = fs.existsSync(path.join(treeDir, "build.json")) ? treeDir : canonicalSourcePath`. When `cacheKey === undefined`, use `dir = canonicalSourcePath` and omit `stateDir`.
   - Add helper `discoverOrphanedGitSourceStates(meshDir, handledStateDirs)` scanning `<meshDir>/.builder/git-sources/*/state/.builder/run*.state`: parse each state file via `readRunState(stateDir, variant)` (skipping any `stateDir` already in `handledStateDirs`), returning `{ stateDir, projectName, variant, anonymousVolumeServices }` entries. In `handleMeshDown` (`if (stage === "test")`), tear down and `clearRunState` every orphaned entry.
2. **`src/core/mesh/pruneGitSourceCache.ts`:**
   - In `collectReferencedKeysFromMesh`: move `try/catch` inside `for (const stage of MESH_CONFIG_STAGES)` around `resolveMeshStage` and cache-key lookup so an error in one stage does not skip protecting valid stages.
3. **`src/core/dockerPrune.ts` & `src/commands/prune/handler.ts`:**
   - Export `DockerPruneSpawnResult` and `DockerPruneSpawner` from `src/core/dockerPrune.ts`; update the `spawn` parameter type on `pruneBuilderResources` and `handlePrune` from `typeof spawnSync` to `DockerPruneSpawner`.
4. **`tests/v3/meshWorkflowMatrix.test.ts` & `CHANGELOG.md`:**
   - Update `[MSH05]` description on line 31 to `"[MSH05] duplicate aliases deduplicate identical Phase 1 source tests while keeping separate Phase 2 mesh identities"`.
   - Add a `### Changed` bullet under `## 5.1.0` in `CHANGELOG.md` noting that `builder mesh up test` Phase 1 deduplicates identical `(canonicalSourcePath, gitRef, variant)` base entries while keeping distinct Phase 2 mesh identities.

- [ ] **Step 4: Rebuild `dist/` and run targeted static, fast, and real-Docker tests to verify they pass**

Run:
```bash
pnpm build && pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts tests/v3/cleanup.test.ts tests/v3/meshWorkflowMatrix.test.ts tests/v3/documentation.test.ts tests/conformance/v3-requirements.test.ts && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/gitRefMeshSource.test.ts
```
Expected: PASS (`dist/bin.js` rebuilt to `5.1.0`, zero type/console/legacy errors, `478` catalog IDs validated, all `[GIT01]`–`[GIT15]` including both real-Docker tests pass with zero leaked resources).

- [ ] **Step 5: Commit Task 2**

```bash
git add src/commands/mesh/commands/down/handler.ts src/core/mesh/pruneGitSourceCache.ts src/core/dockerPrune.ts src/commands/prune/handler.ts tests/v3/gitRefMeshSource.test.ts tests/v3/meshWorkflowMatrix.test.ts CHANGELOG.md
git commit -m "fix(mesh): make mesh down read-only with orphan recovery, harden prune, and align MSH05"
```
