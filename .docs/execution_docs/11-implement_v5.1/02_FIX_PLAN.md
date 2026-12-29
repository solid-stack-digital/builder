# Builder 5.1.0 `gitRef` Final Audit Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task in one session. **Do not use subagents** for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the remaining dangling chained-symlink bypass in `gitModulesParser.ts` and uncaught corrupt orphaned `run.state` crash (plus orphan port-allocation cleanup) in `mesh down test`, rebuild `dist/`, and verify `[GIT14]`–`[GIT15]` pass cleanly against the built `5.1.0` CLI.

**Architecture:** Replace the recursive `path.join`-based symlink fallback in `src/core/mesh/gitModulesParser.ts` with a pure iterative raw-segment queue walker (`resolveSymlinkSegments`) that never lexically collapses `link/..` before dereferencing `link`. In `src/commands/mesh/commands/down/handler.ts`, wrap `readRunState` per file inside `discoverOrphanedGitSourceStates` so one corrupt orphaned state file warns and continues rather than aborting mesh teardown, and clear orphaned `allocatedEndpointKeys` via `removeHostPortAllocations`.

**Tech Stack:** TypeScript ESM (Node ≥ 20), vitest, local `git` CLI, Docker Engine + Compose (for `[GIT14]`/`[GIT15]`). No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.1.0.md` and `.docs/execution_docs/11-implement_v5.1/01_FIX_PLAN.md`.

## Global Constraints

- Commit `.docs/execution_docs/11-implement_v5.1/02_FIX_PLAN.md` on the parent branch before creating a worktree if executing in a worktree.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `make test`, `pnpm test`, `pnpm test:v3`, or `pnpm check:full` as a gate.** Run only the targeted verification commands listed in Task 1. Do not repeat unnecessary initial checks.
- Always invoke vitest via `pnpm exec vitest run ...` (never `npx`, which fails `devEngines.packageManager`).
- Repo is not graphified (no graphify index exists).
- **Very strict types:** Zero `any`, zero `as unknown as`, zero non-null `!` in new or modified lines; `readonly` properties on all new interfaces/types; exhaustive `switch` with `const exhaustive: never = ...`.
- **Descriptive names & pure core:** Keep symlink resolution pure in `src/core/mesh/gitModulesParser.ts` (`splitRawPathSegments`, `resolveSymlinkSegments`); keep CLI handler logic thin in `src/commands/mesh/commands/down/handler.ts`. All output goes through `currentOutput()` (`pnpm check:no-console` enforces zero `console.*` in `src/`).
- **All decisions locked:**
  1. Never pass unverified symlink targets through `path.join`/`path.resolve`/`path.normalize`; split raw targets on `/[\\/]+/` and prepend raw segments onto the segment queue so every symlink component is dereferenced before any subsequent `..` is applied. Cap total symlink dereferences at `MAX_SYMLINK_HOPS = 40`.
  2. In `discoverOrphanedGitSourceStates`, wrap `readRunState(stateDir, variant)` in a per-file `try/catch`, emit a warning via `currentOutput().warn(...)`, and continue recovering remaining valid orphans and the mesh root.
  3. Extend `OrphanedGitSourceStateEntry` with `readonly allocatedEndpointKeys?: readonly string[]`, and call `removeHostPortAllocations(orphan.stateDir, orphan.allocatedEndpointKeys)` during orphan teardown before `clearRunState`.
  4. Rebuild `dist/` via `pnpm build` before running `[GIT14]`/`[GIT15]` (and after merging a worktree branch back to the parent checkout, run `pnpm build` in the parent checkout as well since `dist/` is gitignored).

## Review Focus

1. **Dangling chained symlink escape (`sub/link1 -> ..` + `sub/link2 -> link1/../nonexistent`):** `realpathSync.native` throws `ENOENT`, and `path.join` previously collapsed `link1/..` before dereferencing `link1`; the raw-segment walker must resolve `link1` first and reject the escape outside `treeRoot` (`[GIT06]`).
2. **Valid dangling internal symlink (`sub/link -> ./missing-internal`):** Must still be accepted as long as its resolved target stays inside `treeRoot` (`[GIT06]`).
3. **Corrupt orphaned `run.state` alongside a valid orphan and healthy mesh:** `discoverOrphanedGitSourceStates` must warn and skip the corrupt file without aborting teardown of the valid orphan or the mesh root (`[GIT11]`).
4. **Orphaned Phase 1 `port-allocations.json` cleanup:** When an orphaned `run.state` records `allocatedEndpointKeys`, `handleMeshDown("test")` must remove those keys from `<orphanStateDir>/.builder/port-allocations.json` (`[GIT11]`).
5. **Fresh `dist/bin.js` parity (`5.1.0`):** Built CLI `mesh export dockerfile --json` must emit `.builder/git-sources/<sha12>-<hash12>/tree` and build the exact `v1-baked` image (`[GIT15]`).

---

### Task 1: Fix Dangling Chained-Symlink Walker, Resilient Orphaned State & Port Cleanup, Rebuild `dist/`, and Verify `[GIT14]`/`[GIT15]`

**Files:**
- Modify: `src/core/mesh/gitModulesParser.ts:140-190`
- Modify: `src/commands/mesh/commands/down/handler.ts:30-45,105-155,210-225`
- Test: `tests/v3/gitRefMeshSource.test.ts` (`[GIT06]`, `[GIT11]`)
- Verify Docker: `tests/v3/docker/gitRefMeshSource.test.ts` (`[GIT14]`, `[GIT15]`)

**Interfaces:**
- Consumes: `removeHostPortAllocations`, `persistHostPortAllocations` (`src/core/config/hostPorts.js`), `currentOutput` (`src/core/output/index.js`), `readRunState`, `clearRunState` (`src/utils/runState.js`).
- Produces:
```ts
// src/core/mesh/gitModulesParser.ts (internal helpers used by assertResolvedTreeSymlinksSafe)
function splitRawPathSegments(rawPath: string): readonly string[];
function resolveSymlinkSegments(
  startDir: string,
  initialSegments: readonly string[],
  maxHops: number,
): string;

// src/commands/mesh/commands/down/handler.ts
interface OrphanedGitSourceStateEntry {
  readonly stateDir: string;
  readonly projectName: string;
  readonly variant?: string;
  readonly anonymousVolumeServices?: readonly string[];
  readonly allocatedEndpointKeys?: readonly string[];
}
```

- [ ] **Step 1: Write the failing tests in `tests/v3/gitRefMeshSource.test.ts` (`[GIT06]`, `[GIT11]`)**

Import `persistHostPortAllocations` from `../../src/core/config/hostPorts.js` and add these concrete failing assertions to `[GIT06]` and `[GIT11]`:

```ts
// In [GIT06]:
// 1. Dangling chained symlink escape (`sub/link1 -> ..` + `sub/link2 -> link1/../nonexistent`) must be rejected:
fs.mkdirSync(path.join(repoDir, "services/dangling-chain-esc/sub"), { recursive: true });
writeServiceFiles(path.join(repoDir, "services/dangling-chain-esc"));
fs.symlinkSync("..", path.join(repoDir, "services/dangling-chain-esc/sub/link1"));
fs.symlinkSync("link1/../nonexistent", path.join(repoDir, "services/dangling-chain-esc/sub/link2"));
const danglingChainSymlinkSha = commitAll(repoDir, "dangling chained escaping symlink");

expect(() =>
  materializeGitSource({
    ...baseReq,
    sourcePath: "./services/dangling-chain-esc",
    gitRef: danglingChainSymlinkSha,
  }),
).toThrow(/symlink|escapes/i);

// 2. Valid dangling symlink whose target stays inside treeRoot must still succeed:
fs.mkdirSync(path.join(repoDir, "services/dangling-safe/sub"), { recursive: true });
writeServiceFiles(path.join(repoDir, "services/dangling-safe"));
fs.symlinkSync("../missing-internal", path.join(repoDir, "services/dangling-safe/sub/safe-link"));
const danglingSafeSha = commitAll(repoDir, "dangling safe internal symlink");
const safeDangling = materializeGitSource({
  ...baseReq,
  sourcePath: "./services/dangling-safe",
  gitRef: danglingSafeSha,
});
expect(fs.lstatSync(path.join(safeDangling.treeDir, "sub/safe-link")).isSymbolicLink()).toBe(true);

// In [GIT11]:
// Seed both a corrupt orphaned run.state AND a valid orphaned run.state with allocatedEndpointKeys + persisted port-allocations.json:
const corruptOrphanStateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, "000000000000-000000000000/state");
const corruptOrphanStatePath = path.join(corruptOrphanStateDir, ".builder/run.state");
fs.mkdirSync(path.dirname(corruptOrphanStatePath), { recursive: true });
fs.writeFileSync(corruptOrphanStatePath, "{ corrupt json");

persistHostPortAllocations(orphanStateDir, new Map([["main.endpoints.http", 20456]]));
// Include `allocatedEndpointKeys: ["main.endpoints.http"]` in the valid `orphanStatePath` JSON written above.
// After `expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0)`:
expect(tornDownProjects).toContain("api-git-deadbee-test");
expect(fs.existsSync(orphanStatePath)).toBe(false);
expect(fs.existsSync(path.join(orphanStateDir, ".builder/port-allocations.json"))).toBe(false);
```

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts -t "GIT06|GIT11"`
Expected: FAIL (`dangling-chain-esc` is not rejected because `path.join` collapses `link1/..`; `[GIT11]` throws on `corruptOrphanStatePath` and leaves `port-allocations.json` behind).

- [ ] **Step 3: Implement raw-segment `resolveSymlinkSegments` in `src/core/mesh/gitModulesParser.ts` and resilient orphan recovery in `src/commands/mesh/commands/down/handler.ts`**

1. **`src/core/mesh/gitModulesParser.ts`:**
   - Replace `resolveNativePathWithDanglingFallback` with pure helpers `splitRawPathSegments(rawPath: string)` (splitting on `/[\\/]+/` and filtering empty strings) and iterative `resolveSymlinkSegments(startDir: string, initialSegments: readonly string[], maxHops: number): string`:
     - Initialize `let current = startDir;`, `const queue: string[] = [...initialSegments];`, `let hopsRemaining = maxHops;`.
     - While `queue.length > 0`: shift `segment`.
       - If `segment === "."`: continue.
       - If `segment === ".."`: `current = path.dirname(current);` continue.
       - Compute `const next = path.join(current, segment);` (safe because `segment` is a single component).
       - Probe `lstatSync(next)`: on `ENOENT`, set `current = next` and continue; on any other error, rethrow.
       - If `stat.isSymbolicLink()`:
         - Decrement `hopsRemaining`; if `hopsRemaining < 0`, throw `new Error("ELOOP: too many levels of symbolic links")`.
         - Read `const linkTarget = readlinkSync(next);`.
         - If `isAbsoluteLinkTarget(linkTarget)` or `path.isAbsolute(linkTarget)`: reset `current = path.parse(linkTarget).root || path.sep` and split the root-stripped target into raw segments.
         - Otherwise: keep `current` unchanged and split `linkTarget` into raw segments.
         - Prepend those raw segments onto the front of `queue` (`queue.unshift(...targetSegments)`).
       - Else: `current = next;`.
     - Return `current`.
   - In `assertResolvedTreeSymlinksSafe`: pass `(canonicalRoot, splitRawPathSegments(entryRelativePath), MAX_SYMLINK_HOPS)` into `resolveSymlinkSegments`, then keep the existing containment check (`path.relative(canonicalRoot, resolved)`).

2. **`src/commands/mesh/commands/down/handler.ts`:**
   - Import `removeHostPortAllocations` from `../../../../core/config/hostPorts.js`.
   - Add `readonly allocatedEndpointKeys?: readonly string[];` to `OrphanedGitSourceStateEntry`.
   - In `discoverOrphanedGitSourceStates`: wrap `readRunState(stateDir, variant)` in `try/catch`; on error call `currentOutput().warn(...)` naming `path.join(builderDir, file.name)` and `continue`. Include `...(state.allocatedEndpointKeys?.length ? { allocatedEndpointKeys: state.allocatedEndpointKeys } : {})` on each returned orphan.
   - In `handleMeshDown` orphan cleanup loop: after `teardownCompose`, if `orphan.allocatedEndpointKeys?.length` call `removeHostPortAllocations(orphan.stateDir, orphan.allocatedEndpointKeys)`, then call `clearRunState(orphan.stateDir, orphan.variant)`.

- [ ] **Step 4: Rebuild `dist/` and run targeted static, fast, and real-Docker tests to verify they pass**

Run:
```bash
pnpm build && pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/gitRefMeshSource.test.ts
```
Expected: PASS (`dist/bin.js` rebuilt at `5.1.0`, zero type/console/legacy errors, `[GIT01]`–`[GIT13]` fast tests green, and `[GIT14]`–`[GIT15]` real-Docker acceptance tests green with zero leaked resources).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/core/mesh/gitModulesParser.ts src/commands/mesh/commands/down/handler.ts tests/v3/gitRefMeshSource.test.ts
git commit -m "fix(mesh): resolve dangling chained symlinks safely and harden orphaned gitRef state recovery"
```
