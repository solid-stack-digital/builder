# Builder 5.1.0: Git-Pinned Mesh Sources (`gitRef`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task in one session. **Do not use subagents** for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver `@solid-stack/builder` **5.1.0**, allowing `mesh.json` source entries to pin an optional immutable 40-character lowercase commit SHA (`gitRef`) that materializes offline from the local git object store into `.builder/git-sources/<key>/tree/` and flows seamlessly through `mesh check`, `mesh up`, `mesh up test`, `mesh down`, `mesh export dockerfile --json`, and `builder prune`.

**Architecture:** Add a pure git-object materialization module under `src/core/mesh/` behind a thin injectable `GitCommandRunner` adapter so all parsing, symlink-escape validation, cache-key derivation, and prune planning stay pure TypeScript with zero external `tar` or network dependency. Centralize `{ source, gitRef }` → `{ projectDir, stateDir, canonicalSourcePath, gitRef, cacheKey }` behind `resolveMeshSourceLocation`, then wire it once through `loadMeshSources`, `checkMeshServices`, `runMeshServiceTests`, `handleMeshDown`, and `exportDockerfile`. Route Phase 1 runtime state and `AUTO` port allocations into sibling `state/` directories via an internal `stateDir` override so materialized `tree/` snapshots stay byte-for-byte immutable, and disambiguate Phase 1 Compose project names with `-git-<sha7>`.

**Tech Stack:** TypeScript ESM (Node ≥ 20), Zod, commander, yaml, vitest, local `git` CLI. No new npm dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.1.0.md` (normative) and `feature-requests/0005-git-ref-mesh-source.md`. Where they differ, the spec and Decisions below win.

## Execution Rules

- Commit `feature-requests/0005-git-ref-mesh-source.md`, `.docs/specs_v3/feature_spec_v5.1.0.md`, and `.docs/execution_docs/11-implement_v5.1/00_PLAN.md` on `main` before creating the feature branch or worktree (untracked files on `main` are not inherited by git worktrees).
- Work on branch `feat/v5.1-git-ref-mesh-source` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `make test`, `pnpm test`, `pnpm test:v3`, or `pnpm check:full` as a gate between tasks.** Run only the targeted affected tests specified in each task's verification step.
- **Do not repeat initial checks** at the start of each task; each task builds directly on the previous task's verified output. Only verify what changed in the current task.
- Always invoke vitest with `pnpm exec vitest run ...` (never `npx`, which fails `devEngines.packageManager`).
- Repo is not graphified (no graphify index exists).

## Decisions

All design decisions are locked here; do not reopen or defer them:

1. **Direct git-object extraction (no `git archive`, no external `tar`):** Extract committed trees verbatim via `git ls-tree -r -z` + `git cat-file --batch` using a pure-TypeScript writer. Immune to `.gitattributes` `export-ignore`/`export-subst`, preserves executable bits (`100755` → `0o755`, `100644` → `0o644`), validates every `120000` symlink target *before* writing anything to disk, and has zero `tar` binary dependency.
2. **Worktree-safe & recursive `160000` submodules:** Resolve `--show-toplevel` and `--git-common-dir` via `git rev-parse` from `meshDir`. For `160000` gitlinks (at source root or nested), look up submodule names in `.gitmodules` at `<gitRef>` (falling back to subpath), locate `<gitCommonDir>/modules/<name>` (recursing into `modules/<outer>/modules/<inner>` for nested submodules), verify the pinned commit locally, and extract verbatim. Fail fast with `ConfigError` if uninitialized or missing locally.
3. **Immutable `tree/` + isolated sibling `state/`:** Cache layout is `<meshDir>/.builder/git-sources/<sha12>-<hash12>/{tree,state,.materialized}`, populated in a sibling temp dir and atomically renamed into place. Builder never writes `.builder/run*.state` or `port-allocations.json` inside `tree/`; Phase 1 runs store state in `state/` via an internal `stateDir` override.
4. **Phase 1 `mesh up test` deduplication & `-git-<sha7>` project names:** Keep running Phase 1 standalone tests on `gitRef` sources ("deploy only what was tested"). Deduplicate Phase 1 runs and `mesh down test` recovery by `(canonicalSourcePath, gitRef ?? null, variant ?? null)`. Disambiguate Compose project names with `-git-<gitRef.slice(0, 7)>` so two aliases mounting the same `source` at different commits never collide on project or Docker image names.
5. **Schema, immutability, path safety & `checkMeshServices`:** `gitRef` is optional on `mesh.json` `services.<alias>`, strictly `/^[0-9a-f]{40}$/`, immutable across `dev`/`prod`/`e2e` overlays (same rule as `source` and `variant`). Keep `resolveInsideProject` (containment in `meshDir`, allowing deleted/renamed historical paths at `HEAD`) plus git repo root containment. Update `checkMeshServices` to iterate resolved stage sources rather than raw stage overlays.
6. **`mesh export dockerfile --json`:** Always emit `"gitRef": result.gitRef ?? null` alongside `"context"`, `"dockerfile"`, `"dockerignore"`, `"stage"`, `"service"`, `"variant"`. Leave `service export dockerfile --json` unchanged.
7. **`builder prune` cache cleanup:** When `--lifecycle` is omitted and `<projectDir>/.builder/git-sources/` exists, prune snapshot directories not referenced by `mesh.json` (any stage), active `<projectDir>/.builder/run*.state` (`referencedGitSourceKeys`), or active `<cacheDir>/state/.builder/run*.state`. Skip when `--lifecycle` is specified; honor `--dry-run` and `-C, --project-dir <dir>`; no-op cleanly outside a mesh directory.
8. **SemVer:** Ship as **5.1.0** (purely additive minor release).

## Global Constraints

- **Very strict types:** No `any`, no `as unknown as`, no non-null `!` in new or newly edited code; `readonly` properties on all new interfaces/types; exhaustive `switch` with `const exhaustive: never = ...`.
- **Descriptive naming:** Use self-documenting names (`GitCommandRunner`, `MaterializedGitSource`, `resolveMeshSourceLocation`, `pruneGitSourceCache`, `referencedGitSourceKeys`, `parseGitModulesContent`, `assertSafeSymlinkTarget`). Avoid cryptic abbreviations.
- **Pure core / thin infra:** Keep git subprocess execution in a thin `GitCommandRunner` adapter; keep `.gitmodules` parsing, symlink validation, cache-key derivation, and prune planning pure in `src/core/`; keep CLI handlers thin.
- **Errors & output:** All user-facing errors throw `ConfigError` or `ScriptError`. All output flows through `currentOutput()` (`pnpm check:no-console` enforces zero `console.*` in `src/`).
- **Catalog & docs:** Register `GIT01`–`GIT15` in `tests/v3/requirementsCatalog.ts` (`GIT14` and `GIT15` in `dockerCases`) and update the catalog length assertion in `tests/conformance/v3-requirements.test.ts` from `463` to `478`. Keep all doc JSON blocks schema-valid (`tests/v3/documentation.test.ts`).
- **Fast suite discipline:** `tests/v3/support/noExternal.setup.ts` forbids spawning `docker`, `curl`, `wget`, `npm`, `pnpm`. Fast tests have a `2000ms` per-test timeout; avoid `"AUTO"` ports in fast workflow tests and pass mocked `checkPorts` into finite/unit adapters.

## Review Focus

1. **`.gitattributes` `export-ignore` immunity:** A committed service whose `.gitattributes` marks `Dockerfile` or `tests/` with `export-ignore` must still have those files materialized verbatim in `tree/` (`[GIT04]`).
2. **Historical `source` path deleted or renamed at `HEAD`:** A mesh pinning `api-prev` to `./services/api-v1` at `<old-sha>` after `./services/api-v1` was deleted in `HEAD` must still pass containment checks and materialize cleanly (`[GIT05]`).
3. **Pre-write symlink-escape defense:** A committed `120000` symlink pointing outside the materialized root (`../../outside` or `/etc/passwd`) must fail with a path-safety `ConfigError` before creating the symlink and clean up the sibling temp directory (`[GIT06]`).
4. **Renamed & uninitialized `160000` submodules:** A submodule whose `.gitmodules` section name differs from its current path must resolve via `<gitCommonDir>/modules/<name>`, while an uninitialized submodule or missing pinned commit must fail fast with `ConfigError` instead of extracting an empty folder (`[GIT07]`).
5. **Immutable `tree/` & Phase 1 project-name isolation:** Running `runMeshServiceTests` on a dual-mounted mesh (`api` at working tree + `api-prev` at `<gitRef>`) must never write `.builder/` state or port files inside `tree/` and must disambiguate Compose project names with `-git-<sha7>` (`[GIT11]`, `[GIT14]`).

---

### Task 1: Mesh `gitRef` Schema, Immutability, Pure Git-Object Materializer & Source Resolver

**Files:**
- Modify: `src/core/mesh/types.ts`
- Modify: `src/core/mesh/meshSchema.ts`
- Modify: `src/core/config/types.ts`
- Modify: `src/core/config/resolveMeshStage.ts`
- Modify: `scripts/generate-schemas.ts`
- Regenerate: `schemas/mesh-schema.json`
- Create: `src/core/mesh/gitCommandRunner.ts`
- Create: `src/core/mesh/gitModulesParser.ts`
- Create: `src/core/mesh/materializeGitSource.ts`
- Create: `src/core/mesh/resolveMeshSourceLocation.ts`
- Modify: `tests/v3/requirementsCatalog.ts` (register `GIT01`–`GIT08`)
- Create: `tests/v3/gitRefMeshSource.test.ts` (`[GIT01]`–`[GIT08]`)

**Interfaces:**
- Consumes: `resolveInsideProject` (`src/core/config/pathSafety.ts`), `canonicalPath` (`src/utils/paths.js`), `ConfigError` (`src/errors/ConfigError.js`).
- Produces:
```ts
// src/core/mesh/types.ts
export const GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/;
// MeshSourceService gains: gitRef?: string;
// MeshSourceOverlay gains: gitRef?: string;

// src/core/config/types.ts
// EffectiveMeshSource gains: gitRef?: string; gitRefOrigin?: Origin;
// EffectiveBuildConfig gains: gitSourceCacheKey?: string;

// src/core/mesh/gitCommandRunner.ts
export interface GitCommandResult {
  readonly status: number;
  readonly stdout: Buffer;
  readonly stderr: string;
  readonly spawnError?: Error;
}
export type GitCommandRunner = (
  args: readonly string[],
  options: { readonly cwd: string; readonly input?: Buffer | string },
) => GitCommandResult;
export const defaultGitCommandRunner: GitCommandRunner;

// src/core/mesh/gitModulesParser.ts
export interface ParsedGitSubmoduleEntry {
  readonly name: string;
  readonly path: string;
}
export function parseGitModulesContent(content: string): readonly ParsedGitSubmoduleEntry[];
export function resolveSubmoduleNameForPath(
  entries: readonly ParsedGitSubmoduleEntry[],
  submodulePath: string,
): string;
export function assertSafeSymlinkTarget(
  treeRoot: string,
  entryRelativePath: string,
  rawLinkTarget: string,
  errorContext: { readonly sourceFile: string; readonly configPath: string; readonly stage?: string },
): void;
export function computeGitSourceCacheKey(
  gitRef: string,
  repoRelativePath: string,
  resolvedSubmoduleRefs: ReadonlyMap<string, string>,
): string;

// src/core/mesh/materializeGitSource.ts
export const GIT_SOURCES_CACHE_RELATIVE_DIR = ".builder/git-sources";
export const MATERIALIZED_MARKER_FILENAME = ".materialized";
export interface MaterializeGitSourceRequest {
  readonly meshDir: string;
  readonly sourceFile: string;
  readonly alias: string;
  readonly sourcePath: string;
  readonly gitRef: string;
  readonly sourceConfigPath: string;
  readonly gitRefConfigPath: string;
  readonly stage?: string;
  readonly gitRunner?: GitCommandRunner;
}
export interface MaterializedGitSource {
  readonly cacheKey: string;
  readonly cacheRootDir: string;
  readonly treeDir: string;
  readonly stateDir: string;
  readonly gitRef: string;
  readonly repoRelativePath: string;
}
export function materializeGitSource(request: MaterializeGitSourceRequest): MaterializedGitSource;
export function tryResolveGitSourceCacheKey(
  request: Omit<MaterializeGitSourceRequest, "alias" | "sourceConfigPath" | "gitRefConfigPath">,
): string | undefined;

// src/core/mesh/resolveMeshSourceLocation.ts
export interface ResolvedMeshSourceLocation {
  readonly projectDir: string;
  readonly stateDir: string;
  readonly canonicalSourcePath: string;
  readonly gitRef: string | undefined;
  readonly cacheKey: string | undefined;
}
export function resolveMeshSourceLocation(options: {
  readonly meshDir: string;
  readonly sourceFile: string;
  readonly alias: string;
  readonly source: string;
  readonly gitRef?: string;
  readonly sourceConfigPath: string;
  readonly gitRefConfigPath?: string;
  readonly stage?: string;
  readonly gitRunner?: GitCommandRunner;
}): ResolvedMeshSourceLocation;
```

- [ ] **Step 1: Write the failing tests `[GIT01]`–`[GIT08]` and register their catalog IDs**

Register `GIT01`–`GIT08` in `tests/v3/requirementsCatalog.ts` and create `tests/v3/gitRefMeshSource.test.ts` with a small `initGitRepo` helper (using `git init`, local `user.email`/`user.name`, `git add -A`, `git commit`, `git rev-parse HEAD`, cleaning temp dirs in `afterEach`):

```ts
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { meshSchema } from "../../src/core/mesh/meshSchema.js";
import { resolveMeshStage } from "../../src/core/config/resolveMeshStage.js";
import { generateV3Schemas } from "../../scripts/generate-schemas.js";
import { materializeGitSource } from "../../src/core/mesh/materializeGitSource.js";
import { resolveMeshSourceLocation } from "../../src/core/mesh/resolveMeshSourceLocation.js";
import { ConfigError } from "../../src/errors/ConfigError.js";
import { basicBuild, fixtureDir, writeBasic } from "./support/fixtures.js";

const VALID_SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const OTHER_SHA = "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3";

describe("V5.1 gitRef mesh sources — schema and materialization", () => {
  it("[GIT01] meshSchema and generated mesh-schema.json enforce 40-char lowercase hex gitRef", () => {
    const baseMesh = {
      name: "platform",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        api: { source: "./services/api", gitRef: VALID_SHA },
      },
    };
    expect(meshSchema.safeParse(baseMesh).success).toBe(true);
    for (const bad of ["main", "v1.0.0", "a1b2c3d", "HEAD", "HEAD~1", VALID_SHA.toUpperCase(), "https://example.com/repo.git"]) {
      const parsed = meshSchema.safeParse({
        ...baseMesh,
        services: { ...baseMesh.services, api: { source: "./services/api", gitRef: bad } },
      });
      expect(parsed.success, bad).toBe(false);
    }
    const generated = generateV3Schemas().mesh as { definitions: { MeshJsonV3: Record<string, unknown> } };
    expect(JSON.stringify(generated)).toContain("^[0-9a-f]{40}$");
  });

  it("[GIT02] resolveMeshStage enforces gitRef immutability across overlays while allowing stage-added sources", () => {
    const meshFile = "/tmp/fake/mesh.json";
    const validStageAdded = resolveMeshStage(
      {
        name: "platform",
        services: {
          tester: { compose: "./e2e.yml", service: "runner" },
          api: { source: "./services/api", gitRef: VALID_SHA },
        },
        prod: {
          services: {
            api: { gitRef: VALID_SHA },
            legacy: { source: "./services/legacy", gitRef: OTHER_SHA },
          },
        },
      },
      "prod",
      meshFile,
    );
    expect(validStageAdded.services.api?.gitRef).toBe(VALID_SHA);
    expect(validStageAdded.services.legacy?.gitRef).toBe(OTHER_SHA);

    expect(() =>
      resolveMeshStage(
        {
          name: "platform",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api", gitRef: VALID_SHA },
          },
          prod: { services: { api: { gitRef: OTHER_SHA } } },
        },
        "prod",
        meshFile,
      ),
    ).toThrow(/gitRef is immutable/);

    expect(() =>
      resolveMeshStage(
        {
          name: "platform",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api" },
          },
          e2e: { services: { api: { gitRef: VALID_SHA } } },
        },
        "e2e",
        meshFile,
      ),
    ).toThrow(/gitRef is immutable/);
  });

  it("[GIT03] materializeGitSource extracts exact committed files, executable bits, reuses cache, and works in linked git worktrees", () => {
    const repoDir = fixtureDir("git03-repo");
    const worktreeDir = fixtureDir("git03-wt");
    // Setup: commit v1 of services/api (build.json, Dockerfile, marker.txt="v1", bin/run.sh 0o755), then commit v2 (marker.txt="v2").
    const first = materializeGitSource({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api-prev",
      sourcePath: "./services/api", gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(first.cacheKey).toMatch(/^[0-9a-f]{12}-[0-9a-f]{12}$/);
    expect(first.cacheKey.startsWith(v1Sha.slice(0, 12))).toBe(true);
    expect(fs.readFileSync(path.join(first.treeDir, "marker.txt"), "utf8")).toBe("v1");
    expect(fs.statSync(path.join(first.treeDir, "bin/run.sh")).mode & 0o111).not.toBe(0);
    expect(fs.existsSync(path.join(first.cacheRootDir, ".materialized"))).toBe(true);

    const mtimeBefore = fs.statSync(path.join(first.treeDir, "marker.txt")).mtimeMs;
    const second = materializeGitSource({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api-prev",
      sourcePath: "./services/api", gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(second.treeDir).toBe(first.treeDir);
    expect(fs.statSync(path.join(second.treeDir, "marker.txt")).mtimeMs).toBe(mtimeBefore);

    // Linked git worktree (`git worktree add --detach <worktreeDir> HEAD`):
    const fromWorktree = materializeGitSource({
      meshDir: worktreeDir, sourceFile: path.join(worktreeDir, "mesh.json"), alias: "api-prev",
      sourcePath: "./services/api", gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fromWorktree.cacheKey).toBe(first.cacheKey);
    expect(fs.readFileSync(path.join(fromWorktree.treeDir, "marker.txt"), "utf8")).toBe("v1");
  });

  it("[GIT04] materializeGitSource ignores .gitattributes export-ignore rules and extracts committed files verbatim", () => {
    // Commit services/api with .gitattributes (`Dockerfile export-ignore\ntests/ export-ignore\n`), Dockerfile, and tests/unit.txt="keep".
    const result = materializeGitSource({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api-prev",
      sourcePath: "./services/api", gitRef: sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fs.existsSync(path.join(result.treeDir, "Dockerfile"))).toBe(true);
    expect(fs.readFileSync(path.join(result.treeDir, "tests/unit.txt"), "utf8")).toBe("keep");
  });

  it("[GIT05] materializeGitSource resolves historical source path even after directory is deleted at HEAD", () => {
    // Commit services/api-v1 at v1Sha, then `git rm -rf services/api-v1` and commit HEAD.
    expect(fs.existsSync(path.join(repoDir, "services/api-v1"))).toBe(false);
    const result = materializeGitSource({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api-prev",
      sourcePath: "./services/api-v1", gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fs.existsSync(path.join(result.treeDir, "build.json"))).toBe(true);
  });

  it("[GIT06] materializeGitSource rejects non-git dir, missing git binary, missing commit with shallow-clone hint, path escapes, missing build.json, and escaping symlinks", () => {
    expect(() => materializeGitSource({ ...baseReq, meshDir: nonGitDir })).toThrow(/git/i);
    expect(() =>
      materializeGitSource({
        ...baseReq,
        gitRunner: () => ({ status: -1, stdout: Buffer.alloc(0), stderr: "", spawnError: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }) }),
      }),
    ).toThrow(/git/i);
    expect(() => materializeGitSource({ ...baseReq, gitRef: OTHER_SHA })).toThrow(/fetch-depth: 0|unshallow/i);
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "../outside" })).toThrow(ConfigError);
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "./services/nonexistent" })).toThrow(/api-prev.*nonexistent/);
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "./services/no-build-json" })).toThrow(/build\.json/);
    expect(() => materializeGitSource({ ...baseReq, gitRef: escapingRelSymlinkSha })).toThrow(/symlink|escapes/i);
    expect(() => materializeGitSource({ ...baseReq, gitRef: escapingAbsSymlinkSha })).toThrow(/symlink|escapes/i);
    const cacheDir = path.join(repoDir, ".builder/git-sources");
    const leftovers = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).filter((name) => name.startsWith(".tmp-")) : [];
    expect(leftovers).toEqual([]);
  });

  it("[GIT07] materializeGitSource extracts initialized 160000 submodules (including renamed .gitmodules name) and rejects uninitialized or missing submodule commits", () => {
    // Submodule added with `.gitmodules` section `[submodule "legacy-name"]` and `path = services/sub-api`, pinned at subSha.
    const ok = materializeGitSource({
      meshDir: parentRepo, sourceFile: path.join(parentRepo, "mesh.json"), alias: "sub-prev",
      sourcePath: "./services/sub-api", gitRef: parentSha,
      sourceConfigPath: "services.sub-prev.source", gitRefConfigPath: "services.sub-prev.gitRef",
    });
    expect(fs.readFileSync(path.join(ok.treeDir, "version.txt"), "utf8")).toBe("sub-v1");

    // Remove `<gitCommonDir>/modules/legacy-name` (uninitialized submodule):
    expect(() =>
      materializeGitSource({
        meshDir: uninitRepo, sourceFile: path.join(uninitRepo, "mesh.json"), alias: "sub-prev",
        sourcePath: "./services/sub-api", gitRef: uninitSha,
        sourceConfigPath: "services.sub-prev.source", gitRefConfigPath: "services.sub-prev.gitRef",
      }),
    ).toThrow(new RegExp(`services/sub-api.*${subSha}|${subSha}.*services/sub-api`));
  });

  it("[GIT08] resolveMeshSourceLocation returns working-tree paths without gitRef and isolated tree/state dirs with gitRef", () => {
    const working = resolveMeshSourceLocation({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api",
      source: "./services/api", sourceConfigPath: "services.api.source",
    });
    expect(working.projectDir).toBe(path.join(repoDir, "services/api"));
    expect(working.stateDir).toBe(working.projectDir);
    expect(working.gitRef).toBeUndefined();
    expect(working.cacheKey).toBeUndefined();

    const pinned = resolveMeshSourceLocation({
      meshDir: repoDir, sourceFile: path.join(repoDir, "mesh.json"), alias: "api-prev",
      source: "./services/api", gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source", gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(pinned.projectDir.endsWith(`${path.sep}tree`)).toBe(true);
    expect(pinned.stateDir.endsWith(`${path.sep}state`)).toBe(true);
    expect(pinned.projectDir).not.toBe(pinned.stateDir);
    expect(pinned.gitRef).toBe(v1Sha);
    expect(pinned.cacheKey).toMatch(/^[0-9a-f]{12}-[0-9a-f]{12}$/);
  });
});
```

Note: Set up local git repos via the file-local `initGitRepo` helper and clean up temp worktrees/repos in `afterEach`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts`
Expected: FAIL with module-not-found errors for `materializeGitSource.js` and `resolveMeshSourceLocation.js`, and schema validation failure on `gitRef`.

- [ ] **Step 3: Implement schema, stage immutability, `gitCommandRunner.ts`, `gitModulesParser.ts`, `materializeGitSource.ts`, and `resolveMeshSourceLocation.ts`**

1. **`src/core/mesh/types.ts`:** Export `GIT_COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/`. Add `gitRef?: string;` to `MeshSourceService` and `MeshSourceOverlay`.
2. **`src/core/mesh/meshSchema.ts`:** Add `gitRef: z.string().regex(GIT_COMMIT_SHA_PATTERN, "gitRef must be a full 40-character lowercase hexadecimal commit SHA").optional()` to `meshSourceSchema`.
3. **`scripts/generate-schemas.ts`:** Add `gitRef: { type: "string", pattern: "^[0-9a-f]{40}$" }` to `source(overlay)` properties, then run `pnpm build:schemas` to regenerate `schemas/mesh-schema.json`.
4. **`src/core/config/types.ts`:** Add `gitRef?: string; gitRefOrigin?: Origin;` to `EffectiveMeshSource` and `gitSourceCacheKey?: string;` to `EffectiveBuildConfig`.
5. **`src/core/config/resolveMeshStage.ts`:**
   - Copy `gitRef` + `gitRefOrigin` (`originFor(sourceFile, `services.${name}.gitRef`, "base")`) on base sources.
   - In the overlay loop, throw `ConfigError` on `${layer}.services.${name}.gitRef` if `old && next.gitRef !== undefined && next.gitRef !== old.gitRef` (`reason: \`gitRef is immutable; previous ${old.gitRefOrigin?.configPath ?? `${old.origin.configPath}.gitRef`}\``).
   - Preserve `gitRef` + `gitRefOrigin` on stage-introduced sources (`!old`).
6. **`src/core/mesh/gitCommandRunner.ts`:** Implement `defaultGitCommandRunner` wrapping `spawnSync("git", [...args], { cwd: options.cwd, input: options.input, maxBuffer: 64 * 1024 * 1024 })` and returning `GitCommandResult`. No domain logic.
7. **`src/core/mesh/gitModulesParser.ts`:** Implement pure `parseGitModulesContent`, `resolveSubmoduleNameForPath`, `assertSafeSymlinkTarget`, and `computeGitSourceCacheKey` (`${gitRef.slice(0, 12)}-${sha256Hex.slice(0, 12)}`).
8. **`src/core/mesh/materializeGitSource.ts`:**
   - Implement `materializeGitSource(request)` using `git rev-parse --show-toplevel --git-common-dir`, offline `git --git-dir <common> cat-file -t <gitRef>`, `git ls-tree -z` / `git ls-tree -r -z` (recursive for `160000` gitlinks via `.gitmodules` + `<modulesBase>/<name>`, recursing into `<subGitDir>/modules` for nested submodules), single-batch `git --git-dir <gitDir> cat-file --batch` binary frame extraction (`<oid> <type> <size>\n<exact bytes>\n`), pre-write `assertSafeSymlinkTarget`, mode bits (`100755` → `0o755`, `100644` → `0o644`), `build.json` presence check, `.materialized` JSON marker in sibling `.tmp-*` directory, atomic `fs.renameSync` with race fallback if marker already exists, and temp cleanup in `catch`.
   - Implement `tryResolveGitSourceCacheKey(request)` reusing repo/tree/submodule key computation and returning `undefined` on any failure without creating files.
9. **`src/core/mesh/resolveMeshSourceLocation.ts`:** Always enforce `resolveInsideProject(meshDir, source, ...)` and compute `canonicalSourcePath = canonicalPath(resolvedDir)`. Return `{ projectDir: resolvedDir, stateDir: resolvedDir, canonicalSourcePath, gitRef: undefined, cacheKey: undefined }` when `gitRef` is omitted, or delegate to `materializeGitSource` when set.

- [ ] **Step 4: Run targeted tests and typecheck to verify they pass**

Run: `pnpm build:schemas && pnpm typecheck && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts tests/v3/schemas.test.ts`
Expected: PASS (0 type errors, `[GIT01]`–`[GIT08]` and all schema tests pass).

- [ ] **Step 5: Commit Task 1**

```bash
git add src/core/mesh/types.ts src/core/mesh/meshSchema.ts src/core/config/types.ts src/core/config/resolveMeshStage.ts scripts/generate-schemas.ts schemas/mesh-schema.json src/core/mesh/gitCommandRunner.ts src/core/mesh/gitModulesParser.ts src/core/mesh/materializeGitSource.ts src/core/mesh/resolveMeshSourceLocation.ts tests/v3/gitRefMeshSource.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat(mesh): add gitRef schema, immutability, and offline git-object materializer"
```

---

### Task 2: Mesh Pipeline Integration, Phase 1/2 Isolation, `export dockerfile --json` & `builder prune` Cache Cleanup

**Files:**
- Modify: `src/core/mesh/loadMeshSources.ts`
- Modify: `src/core/mesh/checkers/checkMeshServices.ts`
- Modify: `src/utils/projectName.ts`
- Modify: `src/utils/runState.ts`
- Modify: `src/core/RunOptions.ts`
- Modify: `src/types/index.ts`
- Modify: `src/core/composition/types.ts`
- Modify: `src/core/composition/compileServiceComposition.ts`
- Modify: `src/core/composition/compileGraphComposition.ts`
- Modify: `src/core/runners/runTestUnit.ts`
- Modify: `src/core/runners/runTestE2e.ts`
- Modify: `src/core/runners/runLongLived.ts`
- Modify: `src/core/mesh/runners/runMeshTestE2e.ts`
- Modify: `src/core/mesh/runners/runMeshServiceTests.ts`
- Modify: `src/commands/service/commands/down/handler.ts`
- Modify: `src/commands/mesh/commands/down/handler.ts`
- Modify: `src/core/dockerfile/exportDockerfile.ts`
- Modify: `src/commands/mesh/commands/export/handler.ts`
- Create: `src/core/mesh/pruneGitSourceCache.ts`
- Modify: `src/core/dockerPrune.ts`
- Modify: `src/commands/prune/handler.ts`
- Modify: `src/commands/prune/command.ts`
- Modify: `tests/v3/requirementsCatalog.ts` (register `GIT09`–`GIT13`)
- Modify: `tests/v3/gitRefMeshSource.test.ts` (add `[GIT09]`–`[GIT13]`)

**Interfaces:**
- Consumes from Task 1: `resolveMeshSourceLocation`, `tryResolveGitSourceCacheKey`, `GIT_SOURCES_CACHE_RELATIVE_DIR`, `EffectiveMeshSource.gitRef`, `EffectiveBuildConfig.gitSourceCacheKey`.
- Produces:
```ts
// src/utils/projectName.ts
export interface DeriveProjectOptions {
  readonly hash?: boolean;
  readonly variant?: string;
  readonly runService?: string;
  readonly gitRef?: string;
}

// src/utils/runState.ts
// RunState gains: referencedGitSourceKeys?: string[];
export function projectNamesForServiceStage(
  projectDir: string,
  stage: string,
  variant?: string,
  gitRef?: string,
): string[];

// src/core/RunOptions.ts & src/types/index.ts
// RunOptions gains: stateDir?: string | undefined; gitRef?: string | undefined;
// ServiceDownOptions gains: stateDir?: string; gitRef?: string;

// src/core/composition/types.ts
// CompiledComposition gains: readonly referencedGitSourceKeys?: readonly string[];

// src/core/dockerfile/exportDockerfile.ts
// ExportResult gains: readonly gitRef?: string;

// src/core/mesh/pruneGitSourceCache.ts
export interface GitSourcePrunePlan {
  readonly cacheBaseDir: string;
  readonly referencedKeys: ReadonlySet<string>;
  readonly staleEntries: readonly string[];
}
export function planGitSourceCachePrune(projectDir: string): GitSourcePrunePlan | null;
export function pruneGitSourceCache(
  projectDir: string,
  options?: { readonly dryRun?: boolean },
): readonly string[];

// src/core/dockerPrune.ts
// PruneOptions gains: readonly projectDir?: string;
```

- [ ] **Step 1: Write the failing tests `[GIT09]`–`[GIT13]` and register their catalog IDs**

Register `GIT09`–`GIT13` in `tests/v3/requirementsCatalog.ts` and append `[GIT09]`–`[GIT13]` to `tests/v3/gitRefMeshSource.test.ts`:

```ts
describe("V5.1 gitRef mesh sources — pipeline, export, and prune", () => {
  it("[GIT09] dual-mounted mesh (working tree + gitRef) compiles cleanly in prod and e2e with distinct contexts and referencedGitSourceKeys", () => {
    const prod = compileMeshComposition("prod", meshDir, { validationMode: true });
    const e2e = compileMeshComposition("e2e", meshDir, { validationMode: true });
    const apiBuild = prod.compose.services.api?.build as { context: string };
    const prevBuild = prod.compose.services["api-prev"]?.build as { context: string };
    expect(apiBuild.context).toBe("services/api");
    expect(prevBuild.context).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);
    expect(prod.referencedGitSourceKeys).toEqual([expectedCacheKey]);
    expect(e2e.referencedGitSourceKeys).toEqual([expectedCacheKey]);
    expect(e2e.mainServiceNames.size).toBe(2);
  });

  it("[GIT10] checkMesh validates gitRef snapshots (variants, dormant modules, env/ARG collisions, Dockerfile contract) and attributes snapshot errors with alias and gitRef", () => {
    expect(() => checkMesh(validMeshDir, { dockerfileContract: () => {} })).not.toThrow();
    try {
      checkMesh(brokenSnapshotMeshDir, { dockerfileContract: () => {} });
      expect.unreachable("expected checkMesh to reject broken gitRef snapshot");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).toContain("api-prev");
      expect(String(error)).toContain(brokenSha);
      expect((error as ConfigError).details?.sourceFile).toContain(".builder/git-sources/");
    }
  });

  it("[GIT11] runMeshServiceTests deduplicates by (source, gitRef, variant), isolates Phase 1 project names with -git-<sha7> and state in sibling state/, and handleMeshDown cleans both", async () => {
    const seenProjects: string[] = [];
    const seenCwds: string[] = [];
    const fakeUnit = {
      checkPorts: async () => {},
      teardown: async () => {},
      compose: async (_args: readonly string[], yaml: string, cwd: string) => {
        seenProjects.push(String((parseYaml(yaml) as { name: string }).name));
        seenCwds.push(cwd);
        return 0;
      },
    };
    const fakeE2e = {
      checkPorts: async () => {},
      teardown: async () => {},
      finite: { compose: fakeUnit.compose, inspectExit: () => 0, follow: () => ({ stop: async () => {} }) },
    };
    const status = await runMeshServiceTests({ projectDir: meshDir }, { unit: fakeUnit, e2e: fakeE2e });
    expect(status).toBe(0);
    // 2 unique tuples (`api` working tree + `api-prev` at v1Sha; `api-prev-dup` deduplicated) × 2 phases (unit + e2e) = 4 compose calls:
    expect(seenProjects).toHaveLength(4);
    expect(seenProjects).toContain(`api-test`);
    expect(seenProjects).toContain(`api-e2e`);
    expect(seenProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-test`);
    expect(seenProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-e2e`);
    expect(fs.existsSync(path.join(materializedTreeDir, ".builder"))).toBe(false);
    expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0);
  });

  it("[GIT12] exportDockerfile and CLI mesh export dockerfile --json emit materialized tree context and gitRef while keeping service export unchanged", async () => {
    const pinnedOut = path.join(meshDir, "out/Dockerfile.prev");
    const pinnedJson = await captureCliStdout(["node", "builder", "mesh", "export", "dockerfile", "api-prev", "prod", "--out", pinnedOut, "--json", "-C", meshDir]);
    const pinnedMeta = JSON.parse(pinnedJson) as Record<string, unknown>;
    expect(pinnedMeta.gitRef).toBe(v1Sha);
    expect(String(pinnedMeta.context)).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);
    expect(fs.readFileSync(pinnedOut, "utf8")).toContain("ARG APP_VER=v1");

    const workingMeta = JSON.parse(
      await captureCliStdout(["node", "builder", "mesh", "export", "dockerfile", "api", "prod", "--out", path.join(meshDir, "out/Dockerfile.curr"), "--json", "-C", meshDir]),
    ) as Record<string, unknown>;
    expect(workingMeta.gitRef).toBeNull();

    const testerMeta = JSON.parse(
      await captureCliStdout(["node", "builder", "mesh", "export", "dockerfile", "tester", "e2e", "--out", path.join(meshDir, "out/Dockerfile.tester"), "--json", "-C", meshDir]),
    ) as Record<string, unknown>;
    expect(testerMeta.gitRef).toBeNull();

    const serviceMeta = JSON.parse(
      await captureCliStdout(["node", "builder", "service", "export", "dockerfile", "prod", "--out", path.join(svcDir, "out/Dockerfile.svc"), "--json", "-C", svcDir]),
    ) as Record<string, unknown>;
    expect("gitRef" in serviceMeta).toBe(false);
  });

  it("[GIT13] pruneGitSourceCache and handlePrune clean stale snapshots, protect active mesh/run-state snapshots, respect --dry-run, skip on --lifecycle, and no-op outside a mesh", async () => {
    const fakeSpawn: typeof spawnSync = (() => ({
      pid: 0, output: [], stdout: "", stderr: "", status: 0, signal: null,
    })) as typeof spawnSync;
    await handlePrune({ projectDir: meshDir, lifecycle: "test" }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(true);

    await handlePrune({ projectDir: meshDir, dryRun: true }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(true);

    await handlePrune({ projectDir: meshDir }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(false);
    expect(fs.existsSync(path.join(cacheBase, activeKey))).toBe(true);
    expect(fs.existsSync(path.join(cacheBase, stateKey))).toBe(true);
    expect(fs.existsSync(path.join(cacheBase, phase1Key))).toBe(true);

    expect(await handlePrune({ projectDir: nonMeshDir }, fakeSpawn)).toBe(0);
  });
});
```

Note: In `[GIT11]`, mock `teardownCompose` in `handleMeshDown` so no real `docker` process is spawned in the fast suite (`noExternal.setup.ts`); in `[GIT13]`, type the fake `spawn` parameter strictly against `typeof spawnSync` without `as unknown as`.

- [ ] **Step 2: Run targeted tests to verify they fail**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts`
Expected: FAIL (`[GIT01]`–`[GIT08]` pass; `[GIT09]`–`[GIT13]` fail due to unwired `loadMeshSources`, missing `pruneGitSourceCache.js`, missing `gitRef` in `ExportResult` / `deriveProjectName`).

- [ ] **Step 3: Implement mesh pipeline integration, Phase 1/2 isolation, export metadata, and `pruneGitSourceCache`**

1. **`src/core/mesh/loadMeshSources.ts`:** Resolve each source via `resolveMeshSourceLocation`. When `entry.gitRef !== undefined`, wrap/rethrow `ConfigError` from `getBuildJson` / `resolveBuildStage` with alias + `gitRef` in the reason while preserving `sourceFile` inside the materialized snapshot. Attach `gitSourceCacheKey: location.cacheKey` to the returned `EffectiveBuildConfig`.
2. **`src/core/mesh/checkers/checkMeshServices.ts`:** Remove raw `mesh[stage]?.services` scanning; iterate `MESH_CONFIG_STAGES`, resolve via `resolveMeshStage` + `loadMeshSources`, run `policy(getBuildJson(build.projectDir), build.projectDir)` once per unique `build.projectDir`, then run `compileMeshComposition(stage, root, { validationMode: true })`, `applyMeshExtends`, and `validateDormantMeshModules`.
3. **`src/utils/projectName.ts` & `src/utils/runState.ts`:**
   - In `deriveProjectName`, add `readonly gitRef?: string;` to `DeriveProjectOptions`; append `-git-${normalizeProjectName(options.gitRef.slice(0, 7))}` after `variant` and before `runService`/stage.
   - In `runState.ts`, add `referencedGitSourceKeys?: string[]` to `RunState`, and add optional `gitRef?: string` parameter to `projectNamesForServiceStage`.
4. **`src/core/RunOptions.ts`, `src/types/index.ts`, `src/core/composition/types.ts`, `src/core/composition/compileServiceComposition.ts`, `src/core/composition/compileGraphComposition.ts`:**
   - Add optional `stateDir` and `gitRef` to `RunOptions`, `ServiceDownOptions`, `CompileServiceCompositionOptions`, and `GraphCompileInput`.
   - In `compileGraphComposition`: pass `gitRef` to `deriveProjectName`, pass `input.stateDir ?? input.projectDir` to `allocateHostPorts`, and collect sorted unique `gitSourceCacheKey` values from `input.instances.values()` onto `CompiledComposition.referencedGitSourceKeys`.
5. **`src/core/runners/runTestUnit.ts`, `src/core/runners/runTestE2e.ts`, `src/core/runners/runLongLived.ts`, `src/core/mesh/runners/runMeshTestE2e.ts`:**
   - In `runTestUnit` and `runTestE2e`, compute `const stateDir = options.stateDir ?? options.projectDir;`, forward `stateDir` + `gitRef` into `compileServiceComposition`, and use `stateDir` for `persistHostPortAllocations`, `removeHostPortAllocations`, `writeRunState` (with `projectDir: stateDir`), and `clearRunState`.
   - In `runLongLived` and `runMeshTestE2e`, persist `referencedGitSourceKeys` in `writeRunState` when non-empty.
6. **`src/core/mesh/runners/runMeshServiceTests.ts`, `src/commands/service/commands/down/handler.ts`, `src/commands/mesh/commands/down/handler.ts`:**
   - Deduplicate base sources in `runMeshServiceTests` and `rootServiceEntriesForCleanup` by `${location.canonicalSourcePath}\0${entry.gitRef ?? ""}\0${entry.variant ?? ""}` using `resolveMeshSourceLocation`, passing `projectDir: location.projectDir`, `stateDir` (when different from `projectDir`), `gitRef`, and `variant` into `runTest` / `handleServiceDown`.
   - In `handleServiceDown`, use `stateDir = options.stateDir ? resolveProjectDir(options.stateDir) : projectDir` for `readRunState`/`clearRunState` and pass `options.gitRef` into `projectNamesForServiceStage`.
7. **`src/core/dockerfile/exportDockerfile.ts` & `src/commands/mesh/commands/export/handler.ts`:**
   - Add `readonly gitRef?: string;` to `ExportResult`, populate from `sourceEntry?.gitRef` in `case "mesh"` for `main`, materialized ordinary services, and dormant ordinary services (`undefined` for `tester` and `case "service"`).
   - Emit `gitRef: result.gitRef ?? null` in `handleExportMeshDockerfile` `--json` output.
8. **`src/core/mesh/pruneGitSourceCache.ts`, `src/core/dockerPrune.ts`, `src/commands/prune/handler.ts`, `src/commands/prune/command.ts`:**
   - Implement pure `planGitSourceCachePrune(projectDir)` collecting referenced keys from `mesh.json` (all stages via `tryResolveGitSourceCacheKey`), `<projectDir>/.builder/run*.state` (`referencedGitSourceKeys`), and `<cacheDir>/state/.builder/run*.state`.
   - Implement `pruneGitSourceCache(projectDir, { dryRun })` logging `rm -rf <path>` on dry-run or removing stale dirs otherwise.
   - Hook into `pruneBuilderResources` when `options.lifecycle === undefined`; add optional `-C, --project-dir <dir>` to `builder prune` command and forward `projectDir` via `handlePrune`.

- [ ] **Step 4: Run targeted affected fast tests and typecheck to verify they pass**

Run: `pnpm typecheck && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/gitRefMeshSource.test.ts tests/v3/exportDockerfile.test.ts tests/v3/dockerCleanup.test.ts tests/v3/meshWorkflowMatrix.test.ts tests/v3/variants.test.ts`
Expected: PASS (0 type errors, all tests in these 5 files pass).

- [ ] **Step 5: Commit Task 2**

```bash
git add src/ tests/v3/gitRefMeshSource.test.ts tests/v3/requirementsCatalog.ts
git commit -m "feat(mesh): wire gitRef into mesh check, test isolation, export dockerfile, and prune"
```

---

### Task 3: Real-Docker Acceptance Tests, Catalog Sync, Version Bump (`5.1.0`) & Public Documentation

**Files:**
- Create: `tests/v3/docker/gitRefMeshSource.test.ts` (`[GIT14]`–`[GIT15]`)
- Modify: `tests/v3/requirementsCatalog.ts` (register `GIT14`–`GIT15`, add both to `dockerCases`)
- Modify: `tests/conformance/v3-requirements.test.ts` (update expected count `463` → `478`)
- Modify: `package.json` (`5.0.0` → `5.1.0`)
- Modify: `CHANGELOG.md`
- Modify: `docs/reference/mesh-json.md`
- Modify: `docs/reference/dockerfile-export.md`
- Modify: `docs/reference/cli.md`
- Modify: `docs/guides/clean-up-builder-resources.md`
- Modify: `CLAUDE.md`

**Interfaces:**
- Consumes: All Task 1 & Task 2 public/internal exports and built CLI `dist/bin.js`.

- [ ] **Step 1: Write real-Docker acceptance tests `[GIT14]`–`[GIT15]` and register catalog IDs**

Register `GIT14` and `GIT15` in `tests/v3/requirementsCatalog.ts`, add `"GIT14"` and `"GIT15"` to `dockerCases`, update `tests/conformance/v3-requirements.test.ts` count from `463` to `478`, and create `tests/v3/docker/gitRefMeshSource.test.ts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { runMeshTest } from "../../../src/core/mesh/runners/runMeshTest.js";
import { deriveProjectName } from "../../../src/utils/projectName.js";
import { dockerFixture, imagesByProject, statusByProject } from "./support.js";

const BIN = path.resolve("dist/bin.js");

describe("V5.1 gitRef real-Docker acceptance tests", () => {
  it("[GIT14] dual-version mesh (working tree + gitRef) passes full runMeshTest Phase 1 and Phase 2 with isolated state and zero leaked resources", async () => {
    const f = dockerFixture("v51-git14");
    // Init local git repo in f.root, commit v1 of services/api (HTTP server with SIGTERM/SIGINT -> os._exit(0) returning "v1") -> v1Sha.
    // Update services/api in working tree to return "v2". Write mesh.json with `api` (working tree) and `api-prev` (gitRef: v1Sha).
    const status = await runMeshTest({ projectDir: f.root, debug: false, detach: false, cleanImages: true });
    expect(status).toBe(0);
    for (const projectName of [
      deriveProjectName(apiName, "test"),
      deriveProjectName(apiName, "e2e"),
      deriveProjectName(apiName, "test", undefined, { gitRef: v1Sha }),
      deriveProjectName(apiName, "e2e", undefined, { gitRef: v1Sha }),
      deriveProjectName(meshName, "e2e"),
    ]) {
      expect(imagesByProject(projectName)).toEqual([]);
      const leftovers = statusByProject(projectName);
      expect([...leftovers.containers, ...leftovers.networks, ...leftovers.volumes]).toEqual([]);
    }
    expect(fs.existsSync(path.join(materializedTreeDir, ".builder"))).toBe(false);
  }, 120_000);

  it("[GIT15] built CLI mesh export dockerfile --json builds exact gitRef image from materialized context", () => {
    const f = dockerFixture("v51-git15");
    // Init local git repo in f.root, commit v1 of services/api (CMD printing "v1-baked") -> v1Sha; edit working tree to print "v2-working-tree".
    const outPath = path.join(f.root, "out/Dockerfile.api-prev");
    const exported = spawnSync("node", [BIN, "mesh", "export", "dockerfile", "api-prev", "prod", "--out", outPath, "--json", "-C", f.root], { encoding: "utf8" });
    expect(exported.status, exported.stderr).toBe(0);
    const meta = JSON.parse(exported.stdout) as { context: string; dockerfile: string; service: string; gitRef: string | null };
    expect(meta.gitRef).toBe(v1Sha);
    expect(meta.service).toBe("main");
    expect(meta.context).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);
    const buildCtx = path.resolve(f.root, meta.context);
    expect(spawnSync("docker", ["build", "-t", imageTag, "-f", outPath, buildCtx], { encoding: "utf8" }).status).toBe(0);
    const run = spawnSync("docker", ["run", "--rm", imageTag], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("v1-baked");
  });
});
```

Note: Wrap both `[GIT14]` and `[GIT15]` in `try { ... } finally { ... }` blocks that remove any built image (`docker image rm -f`) and clean up the fixture directory (`fs.rmSync(f.root, { recursive: true, force: true })`).

- [ ] **Step 2: Run catalog test to verify red state on version/docs/build prerequisites**

Run: `pnpm exec vitest run --config vitest.v3.config.ts tests/conformance/v3-requirements.test.ts`
Expected: PASS on catalog count `478` once `[GIT14]`–`[GIT15]` exist (confirming every catalog ID has an executable test), while `dist/bin.js` still reflects `5.0.0` before Step 3 build.

- [ ] **Step 3: Bump version to `5.1.0`, update `CHANGELOG.md`, and write concise public documentation**

1. **`package.json`:** Update `"version"` from `"5.0.0"` to `"5.1.0"`.
2. **`CHANGELOG.md`:** Add `## 5.1.0` section summarizing `gitRef` mesh sources, offline git-object materialization & submodule support, Phase 1/2 isolation, `mesh export dockerfile --json` `gitRef` output, and `builder prune` cache cleanup.
3. **`docs/reference/mesh-json.md`:** Document `gitRef` in the `services.<alias>` table row and add a concise subsection covering the 40-char SHA requirement, overlay immutability, offline materialization rationale (worktrees, submodules, shallow-clone `fetch-depth: 0` CI note), and a schema-valid dual-mount JSON example.
4. **`docs/reference/dockerfile-export.md`:** Document `"gitRef": <sha|null>` in `mesh export dockerfile --json`, explain that `"context"` points to `.builder/git-sources/<key>/tree`, and note not to prune between export and `docker build` if `mesh.json` changed.
5. **`docs/reference/cli.md` & `docs/guides/clean-up-builder-resources.md`:** Document `-C, --project-dir <dir>` on `builder prune` and stale `.builder/git-sources/` cleanup when `--lifecycle` is omitted (skipped when `--lifecycle` is passed).
6. **`CLAUDE.md`:** Update version reference to `V5.1.0` and add one sentence describing `gitRef` mesh source materialization under Architecture.

- [ ] **Step 4: Build and run targeted final verification**

Run:
```bash
pnpm build && pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm exec vitest run --config vitest.v3.config.ts tests/conformance/v3-requirements.test.ts tests/v3/documentation.test.ts tests/v3/publicApiMatrix.test.ts tests/v3/gitRefMeshSource.test.ts && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/gitRefMeshSource.test.ts
```
Expected: PASS (fresh `dist/bin.js` at `5.1.0`, zero type/console/legacy errors, `478` catalog IDs validated, all docs links & JSON blocks valid, `[GIT01]`–`[GIT15]` green with zero leaked Docker resources).

- [ ] **Step 5: Commit Task 3**

```bash
git add tests/v3/docker/gitRefMeshSource.test.ts tests/v3/requirementsCatalog.ts tests/conformance/v3-requirements.test.ts package.json CHANGELOG.md docs/ CLAUDE.md
git commit -m "feat(mesh): add gitRef Docker acceptance tests, catalog entries, docs, and bump to 5.1.0"
```
