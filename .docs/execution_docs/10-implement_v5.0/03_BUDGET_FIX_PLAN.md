# Builder 5.0.0 Verification Budget & Developer Docs Fix Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation, verification, or review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Align the warmed verification budget in `scripts/test-v3.ts` with the 18-test serial V5 Docker suite (preventing false budget failures on healthy runs) and update `CLAUDE.md` to reflect Builder 5.0.0.

**Architecture:** Keep Docker acceptance tests strictly serial (`vitest.v3-docker.config.ts`: `fileParallelism: false, maxWorkers: 1`) so host `AUTO` port allocation (`AUTO_PORT_SCAN_START = 20000`) and host-wide `cleanup.test.ts` assertions remain 100% deterministic and flake-free. Raise the `scripts/test-v3.ts` warmed verification budget from `180_000` ms (originally sized for 3 Docker tests in V3.0) to `300_000` ms (5 minutes, giving comfortable headroom above the ~214 s measured runtime for 18 real-Docker tests + 561 fast tests).

**Tech Stack:** TypeScript ESM (Node ≥ 20). No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v5.0.0.md`.

## Execution rules

- Work on a new branch `fix/v5.0-verification-budget` created from `main`.
- **Do not use subagents** for implementation, verification, or review.
- **Never run `pnpm test`** (or `make test`, `pnpm test:v3`, `pnpm check:full`) as a gate between tasks. Run only the targeted verification commands listed below.
- **Do not repeat initial checks.** Verify only what changed.
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **Keep serial Docker execution (do NOT parallelize `vitest.v3-docker.config.ts`):** Every `AUTO`-port Docker test scans sequentially from `AUTO_PORT_SCAN_START = 20000` before `docker compose up` binds the port; concurrent workers create a TOCTOU port-bind race and can interfere with `cleanup.test.ts`'s host-wide anonymous-volume snapshots and `builder prune`. Keeping `fileParallelism: false, maxWorkers: 1` guarantees deterministic zero-flake runs.
2. **Raise budget in `scripts/test-v3.ts` from `180_000` to `300_000`:** Every Docker test in `v5Features.test.ts` is already running at native Docker speed (~5 s per lifecycle; 53.8 s total for 4 tests), and total warmed verification with 18 real-Docker tests + 561 fast tests is ~214 s. Setting the budget to `300_000` ms (300 s / 5 min) restores a healthy ~40% headroom margin matching V3/V4.1 while still catching real regressions (like missing `SIGTERM` handlers or 10 s drain stalls).
3. **Update `CLAUDE.md` concisely:** Update the V4.0.0 header/notes to **V5.0.0**, update the warm budget note (`300 s`), add `service run` and `variants` / `tester.requisites` / `env`-`ARG` collision checks to the Architecture bullets, and point latest spec/plan notes at `feature_spec_v5.0.0.md` and `10-implement_v5.0`.
4. **No source code or schema changes:** All 579/579 tests, 463/463 catalog families, and 61/61 invariants already pass.

## Global Constraints

- Strict types in `scripts/test-v3.ts` (no `any`, no `!`).
- `pnpm typecheck`, `pnpm check:no-console`, `pnpm check:v3-no-legacy` must stay clean.

## Review Focus

1. `scripts/test-v3.ts` error message text must match the new `300_000` constant (`300-second engineering budget`, not stale `180-second`).
2. `CLAUDE.md` must accurately match the new `300 s` budget and current `5.0.0` version/CLI surface without breaking any documentation test.

---

### Task 1: Update Verification Budget in `scripts/test-v3.ts` and Refresh `CLAUDE.md`

**Files:**
- Modify: `scripts/test-v3.ts:39-41`
- Modify: `CLAUDE.md`

**Interfaces:**
- No public API or schema changes.

- [ ] **Step 1: Update `scripts/test-v3.ts` budget constant and message**

In `scripts/test-v3.ts`:
- Extract `const VERIFICATION_BUDGET_MS = 300_000;` (with a concise 1-line comment: `// Warmed budget sized for serial V5 Docker acceptance suite (18 Docker tests + fast suite).`).
- Update the check and error message to compare `elapsed > VERIFICATION_BUDGET_MS` and report `"V3 warmed verification exceeded the 300-second engineering budget. Phase durations:"`.

- [ ] **Step 2: Update `CLAUDE.md` to reflect V5.0.0 and the 300 s warm budget**

In `CLAUDE.md`:
- Update `@solid-stack/builder (V4.0.0)` → `@solid-stack/builder (V5.0.0)` and note `service run` alongside `service up|down|export`.
- Update `(warm budget: 180 s)` → `(warm budget: 300 s)`.
- Update the Architecture bullets concisely to mention `variants` (`src/core/config/variants.ts`), dormant validation (`validateDormantModules.ts`), `tester.requisites`, `env`/Dockerfile `ARG` collision checks, and generalized `export dockerfile` (`--service`, `--variant`, `--json`).
- Update Docs layout note: `feature_spec_v5.0.0.md` and `10-implement_v5.0`.

- [ ] **Step 3: Run targeted checks (no full `pnpm test` gate)**

Run:
`pnpm typecheck && pnpm check:no-console && pnpm check:v3-no-legacy && pnpm exec tsx scripts/prepublish-check.ts && pnpm exec vitest run --config vitest.v3.config.ts tests/v3/documentation.test.ts tests/v3/repositoryContract.test.ts`
Expected: PASS (0 type errors, `prepublish-check` clean, docs/contract tests green).

- [ ] **Step 4: Commit Task 1**

```bash
git add scripts/test-v3.ts CLAUDE.md
git commit -m "chore: raise warmed v3/v5 verification budget to 300s and update CLAUDE.md for 5.0.0"
```
