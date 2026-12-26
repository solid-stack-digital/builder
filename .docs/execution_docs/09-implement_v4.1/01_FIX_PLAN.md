# Builder 4.1.0 Fix Plan: Real-Docker Cleanup Acceptance Tests & Repo Hygiene

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every step yourself, in order, in one session. **Do not use subagents**, for implementation or for review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Eliminate the vacuous assertions in the V4.1.0 real-Docker cleanup acceptance tests (`[CLN13]`–`[CLN15]`) so anonymous volume removal, dangling-image pruning, and lifecycle-scoped volume/image pruning are genuinely proven against Docker Engine, and commit the untracked 4.1.0 spec and feature request on `main`.

**Architecture:** All code edits are confined to `tests/v3/docker/support.ts` and `tests/v3/docker/cleanup.test.ts`. Production code (`src/`), schemas, CLI flags, version (`4.1.0`), and the fast suite (515/515) are already verified green and stay untouched.

**Tech Stack:** TypeScript ESM (Node >= 20), vitest, Docker Engine / Compose. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v4.1.0.md` (normative).

## Execution rules

- Work on `main` (or a fix worktree branched from `main` and merged back). Version stays `4.1.0`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm test:v3:fast`, `pnpm build`). Prior verification already left typecheck, `check:no-console`, `check:v3-no-legacy`, build, `prepublish-check`, and all 515 fast tests green; do not re-run them.
- Run **only** the targeted verification commands listed in the steps.
- Repo is not graphified (no graphify index present).

## Findings

| # | Severity | Defect | Evidence |
|---|---|---|---|
| F1 | High | `anonymousVolumes()` in `tests/v3/docker/support.ts` requires `labels.trim() === ""`, but Docker Engine labels anonymous volumes with `com.docker.volume.anonymous=`. The helper always returns an empty `Set`, making every anonymous-volume assertion in `[CLN13]` and `[CLN14]` vacuous. | Verified live via `docker volume ls --format '{{.Name}} \| {{.Labels}}'` |
| F2 | High | `[CLN13]` appends `VOLUME /var/lib/anon` after replacing `FROM dev AS prod`, which puts `VOLUME` into the `test` stage instead of `dev`. The tested `dev` container never created an anonymous volume, and the test never asserted one existed prior to teardown. | Inspected `tests/v3/docker/cleanup.test.ts:34-39` vs `support.ts:35` |
| F3 | High | `[CLN14]` forces a "rebuild" by appending `# rebuild-marker 2`. BuildKit ignores comments and reuses the cached image ID, so no dangling image is ever created or proven pruned. | Inspected `tests/v3/docker/cleanup.test.ts:170-171` |
| F4 | Medium | `[CLN15]` calls `handlePrune({ lifecycle: "test", images: true, volumes: true })` without creating labeled named volumes for `fDev` and `fTest`, so `docker volume prune -f -a --filter label=...` is not exercised on real volumes. | Inspected `tests/v3/docker/cleanup.test.ts:242-288` |
| F5 | Low | `.docs/specs_v3/feature_spec_v4.1.0.md` and `feature-requests/0003-test-docker-cleanup.md` remain untracked on `main`. | `git status -sb` |

## Decisions

Do not reopen these.

1. **F1 (`anonymousVolumes`):** Match a volume as anonymous when `/^[0-9a-f]{64}$/.test(name)` AND either `labels.trim() === ""` or `labels.split(",").some((entry) => entry.split("=")[0]?.trim() === "com.docker.volume.anonymous")`. Add `export function imageId(ref: string): string | undefined` to `tests/v3/docker/support.ts` (returns trimmed `docker image inspect <ref> --format '{{.Id}}'` on exit 0, else `undefined`).
2. **F2 (`[CLN13]`):** Insert `VOLUME /var/lib/anon` inside the **`dev`** stage (immediately before `FROM dev AS test\n`). After `up --build --detach --wait main`, assert `[...anonymousVolumes()].filter((v) => !before.has(v)).length >= 1` (proving the image-declared anonymous volume exists while running) before calling `teardownCompose(yaml, f.root, { removeVolumes: false })` and asserting 0 leaked anonymous volumes + 1 preserved named volume.
3. **F3 (`[CLN14]`):** Put `RUN echo rev-1 > /tmp/rev` at the end of `baseDockerfile` (which ends with `FROM dev AS prod\n`, the target built by `test-e2e`). Capture `firstImageId = imageId(builtMainImage)` after the first `runTestE2e` and assert it is defined. Before the second (failing) `runTestE2e`, replace `rev-1` with `RUN echo rev-2 > /tmp/rev`, capture `secondImageId = imageId(builtMainImage)`, assert `secondImageId !== undefined && secondImageId !== firstImageId`, and assert `imageId(firstImageId)` is `undefined` (proving post-teardown dangling-image prune actually deleted the replaced image).
4. **F4 (`[CLN15]`):** Add `override.yml` mounting a named volume `data:/data` (`volumes: { data: {} }`) to both `fDev` and `fTest`. For each fixture, run `docker compose ... up --build --no-start main` followed by `docker compose ... rm -f main` so both a labeled image and an unused labeled named volume exist before pruning. Assert both exist pre-prune; after `handlePrune({ lifecycle: "test", images: true, volumes: true })`, assert `fTest` has 0 images and 0 volumes while `fDev` retains its image and named volume.
5. **F5 (Git hygiene):** Commit `.docs/specs_v3/feature_spec_v4.1.0.md` and `feature-requests/0003-test-docker-cleanup.md` alongside the test fixes so `main` has a clean working tree.

## Global Constraints

- Strict types: no `any`, no `as unknown as`, no new non-null `!` in modified test helpers or tests.
- No catalog ID additions: `[CLN13]`–`[CLN15]` are already registered in `tests/v3/requirementsCatalog.ts` (count stays `413`).
- Do not modify `src/` unless a real-Docker test exposes an actual production bug (if so, stop and report).

## Review Focus

1. `anonymousVolumes()` must match both Docker >= 23 (`com.docker.volume.anonymous=`) and legacy unlabeled 64-hex volumes without matching named Compose volumes (`F1`).
2. `[CLN13]` must prove an anonymous volume actually appeared during `up` before proving `teardownCompose(..., { removeVolumes: false })` removed it (`F2`).
3. `[CLN14]` must prove the rebuild actually minted a new image ID and that the old `firstImageId` no longer exists in Docker (`F3`).
4. `[CLN15]` must prove `volume prune -f -a --filter label=...` deletes the unused `test`-lifecycle named volume while preserving the unused `dev`-lifecycle named volume (`F4`).
5. `finally` / `afterEach` blocks in `[CLN13]`–`[CLN15]` must leave zero containers, networks, named volumes, or images behind (`F1`–`F4`).

---

### Task 1: Fix Docker cleanup test helper and `[CLN13]`–`[CLN15]`, verify against Docker, and commit untracked 4.1.0 docs

**Files:**
- Modify: `tests/v3/docker/support.ts` (`anonymousVolumes`, add `imageId`)
- Modify: `tests/v3/docker/cleanup.test.ts` (`[CLN13]`, `[CLN14]`, `[CLN15]`)
- Stage & commit untracked: `.docs/specs_v3/feature_spec_v4.1.0.md`, `feature-requests/0003-test-docker-cleanup.md`

**Interfaces:**
- Produces in `tests/v3/docker/support.ts`:
  - `export function anonymousVolumes(): Set<string>` (matches 64-hex volumes with empty labels or `com.docker.volume.anonymous` label key)
  - `export function imageId(ref: string): string | undefined`

- [ ] **Step 1: Update `tests/v3/docker/support.ts`**

1. In `anonymousVolumes()`, update the label check to accept either `labels.trim() === ""` or a comma-separated label entry whose key (`entry.split("=")[0]?.trim()`) equals `"com.docker.volume.anonymous"`.
2. Add `export function imageId(ref: string): string | undefined`: run `spawnSync("docker", ["image", "inspect", ref, "--format", "{{.Id}}"], { encoding: "utf8" })`; if `status === 0` and `stdout.trim()` is non-empty, return `stdout.trim()`, else `undefined`.

- [ ] **Step 2: Fix `[CLN13]`, `[CLN14]`, and `[CLN15]` in `tests/v3/docker/cleanup.test.ts`**

Apply Decisions 2, 3, and 4:
1. **`[CLN13]`:**
   - Replace `FROM dev AS test\n` in `baseDockerfile` with `VOLUME /var/lib/anon\nFROM dev AS test\n` (putting `VOLUME /var/lib/anon` inside the `dev` stage).
   - Immediately after `up --build --detach --wait main` succeeds, capture `const during = [...anonymousVolumes()].filter((v) => !before.has(v));` and assert `expect(during.length).toBeGreaterThanOrEqual(1);`.
   - After `teardownCompose(yaml, f.root, { removeVolumes: false })`, assert `[...anonymousVolumes()].filter((v) => !before.has(v))` is `[]` and `statusByProject(compiled.projectName).volumes` has length `1`.
2. **`[CLN14]`:**
   - First Dockerfile write: `${baseDockerfile}RUN echo rev-1 > /tmp/rev\n`.
   - After first passing `runTestE2e`, capture `const firstImageId = imageId(builtMainImage); expect(firstImageId).toBeDefined();` alongside the existing label assertions.
   - Before second (failing) `runTestE2e`, write `${baseDockerfile}RUN echo rev-2 > /tmp/rev\n`.
   - After second `runTestE2e` (exit 5), capture `const secondImageId = imageId(builtMainImage);` and assert:
     - `expect(secondImageId).toBeDefined();`
     - `expect(secondImageId).not.toBe(firstImageId);`
     - `if (firstImageId) expect(imageId(firstImageId)).toBeUndefined();`
     - Existing dangling-image query and anonymous-volume assertions remain.
   - Third `runTestE2e` (`cleanImages: true`): keep existing exit `0`, 0 new anonymous volumes, and `imagesByProject(e2eProject)` equal to `[]` assertions.
3. **`[CLN15]`:**
   - Add `"override-compose": "override.yml"` to `main` in both `fDev` and `fTest`, and write `override.yml` with `services.main.volumes: ["data:/data"]` and `volumes: { data: {} }`.
   - For each of `(fDev, devCompiled)` and `(fTest, testCompiled)`, run `docker compose --project-directory <root> -f - up --build --no-start main` (expect status `0`) followed by `docker compose --project-directory <root> -f - rm -f main` (expect status `0`) so both the built image and an unused labeled named volume exist for each lifecycle.
   - Assert pre-prune: `imagesByProject(...)` length `> 0` and `statusByProject(...).volumes` length `1` for both `devCompiled.projectName` and `testCompiled.projectName`.
   - Call `await handlePrune({ lifecycle: "test", images: true, volumes: true });`.
   - Assert post-prune:
     - `expect(imagesByProject(testCompiled.projectName)).toEqual([]);`
     - `expect(statusByProject(testCompiled.projectName).volumes).toEqual([]);`
     - `expect(imagesByProject(devCompiled.projectName).length).toBeGreaterThan(0);`
     - `expect(statusByProject(devCompiled.projectName).volumes).toHaveLength(1);`

- [ ] **Step 3: Run targeted typecheck and real-Docker cleanup tests**

Run:
`pnpm typecheck && npx vitest run --config vitest.v3-docker.config.ts tests/v3/docker/cleanup.test.ts`
Expected: PASS (0 type errors; all 3 real-Docker cases `[CLN13]`, `[CLN14]`, `[CLN15]` pass with non-vacuous assertions).

- [ ] **Step 4: Commit fixes and untracked 4.1.0 spec/request files, then verify clean git status**

```bash
git add tests/v3/docker/support.ts tests/v3/docker/cleanup.test.ts .docs/specs_v3/feature_spec_v4.1.0.md feature-requests/0003-test-docker-cleanup.md
git commit -m "test: fix vacuous v4.1 docker cleanup assertions and commit 4.1.0 spec"
git status -sb
```
Expected: clean working tree (`## main...origin/main [ahead 7]`, no untracked/modified files).
