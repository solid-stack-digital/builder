# Builder 4.1.0 Fix Plan 2: Eliminate 10s PID-1 `SIGTERM` Timeout in Docker Test Fixture

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every step yourself, in order, in one session. **Do not use subagents**, for implementation or for review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Eliminate ~110s of idle `SIGTERM` → `SIGKILL` wait time during Docker test teardown so `make publish` / `pnpm test` stays well within the 180-second verification budget while preserving **100% of test coverage, assertions, and edge cases**.

**Architecture:** `tests/docker-acceptance/v3-runtime/serve.py` runs as PID 1 in every long-lived Docker test container and currently installs no `SIGTERM` handler, forcing Docker to wait its full 10-second stop timeout on every container teardown (and stacking 10s per `depends_on` tier). Adding explicit `SIGTERM` and `SIGINT` handlers calling `os._exit(0)` lets Compose tear down test containers in milliseconds with zero changes to production code (`src/`) or test assertions.

**Tech Stack:** Python 3.12 (test runtime image), TypeScript ESM, vitest, Docker Engine / Compose. No new dependencies.

**Spec:** `.docs/specs_v3/feature_spec_v4.1.0.md` and `scripts/test-v3.ts` (180-second warmed verification budget).

## Execution rules

- Work on `main` (or a fix worktree branched from `main` and merged back). Version stays `4.1.0`.
- **Do not use subagents** for implementation, verification, or review.
- **Keep 100% of test coverage:** Do NOT delete, skip, combine, or weaken any test case, assertion, or edge case across fast or Docker suites (`529/529` cases, `413` catalog families, `61` invariants unchanged).
- **Do not touch `src/`:** Production code is unchanged.
- **No unnecessary gates:** Do not re-run fast tests (except `tests/v3/documentation.test.ts` if not already clean), typecheck, or legacy/console gates unless modified. Run `pnpm test:v3:prepare`, then `pnpm test:v3:docker` to confirm the Docker batch drops well under budget (~45–70s vs 172.8s previously).
- Repo is not graphified (no graphify index present).

## Decisions

Do not reopen these.

1. **Signal handling in `tests/docker-acceptance/v3-runtime/serve.py`:**
   - Import `signal`.
   - Define `def _stop(_signum: int, _frame: object) -> None: os._exit(0)` (use `os._exit(0)`, **never** `server.shutdown()`, which deadlocks when called from a signal handler on the `serve_forever()` thread).
   - Register `signal.signal(signal.SIGTERM, _stop)` and `signal.signal(signal.SIGINT, _stop)` right after writing the `started-{role}.json` marker and immediately before `http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()`.
   - Leave `job.py`, `runner.py`, and `unit.py` untouched (all three are finite and exit immediately).
2. **Test runtime image rebuild:**
   - Run `pnpm test:v3:prepare` so `builder-v3-test-runtime:<hash16>` is built from the updated `serve.py` and `.builder/test-images.json` records the new tag and `imageId`.
   - Remove the superseded old `builder-v3-test-runtime:*` tag after preparing the new one (optional hygiene; keep only the current prepared tag).
3. **Keep `vitest.v3-docker.config.ts` serial (`fileParallelism: false, maxWorkers: 1`):**
   - Serial execution prevents cross-file races in host-level `anonymousVolumes()` and `builder prune` assertions (`[CLN13]`–`[CLN15]`). Do not parallelize Docker files.
4. **Commit pending 4.1.0 migration docs:**
   - Commit `docs/migration/v4.0-to-v4.1.md`, `docs/README.md`, and `tests/v3/support/docsManifest.ts` alongside (or in a separate commit before) the `serve.py` fix so `main` is completely clean for `make publish`.

## Global Constraints

- Zero test or assertion removals; all 14 Docker tests (`9` files) and all 515 fast tests (`39` files) remain intact.
- Zero changes to `src/`, `package.json`, or `schemas/`.
- All edge cases and failure paths (pass + fail + rebuild + volume/image prune + isolated overlays + mesh + export equivalence) remain exercised identically.

## Review Focus

1. `signal.signal(signal.SIGTERM, _stop)` must be registered **after** `started-{role}.json` is written so a stop signal cannot leave a partial marker file.
2. `os._exit(0)` must be used (not `server.shutdown()` which deadlocks on the main thread, and not `sys.exit(0)` which can hang on daemon/request threads or emit noisy tracebacks).
3. `pnpm test:v3:prepare` must be run after editing `serve.py`, because `scripts/test-v3.ts` hashes `serve.py` and fails if `.builder/test-images.json` is stale.
4. Every single one of the 14 Docker tests (`9/9` files) must still pass, and Docker batch duration must drop well below 100s (so total `pnpm test` including ~30s non-Docker phases finishes comfortably under the 180s budget).

---

### Task 1: Add `SIGTERM`/`SIGINT` fast-exit handler to `serve.py`, rebuild test fixture image, and verify Docker batch timing

**Files:**
- Modify: `tests/docker-acceptance/v3-runtime/serve.py`
- Commit existing uncommitted 4.1.0 migration docs (if still uncommitted): `docs/migration/v4.0-to-v4.1.md`, `docs/README.md`, `tests/v3/support/docsManifest.ts`

- [ ] **Step 1: Add `SIGTERM` and `SIGINT` handlers to `tests/docker-acceptance/v3-runtime/serve.py`**

Import `signal` at the top of `tests/docker-acceptance/v3-runtime/serve.py`, and immediately before `http.server.ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()` add:

```python
def _stop(_signum, _frame):
    os._exit(0)


signal.signal(signal.SIGTERM, _stop)
signal.signal(signal.SIGINT, _stop)
```

- [ ] **Step 2: Rebuild the prepared V3 Docker runtime image**

Run: `pnpm test:v3:prepare`
Expected: prints `builder-v3-test-runtime:<new-hash> sha256:...` and updates `.builder/test-images.json` (exit 0).

- [ ] **Step 3: Run the Docker test batch and verify all 14 tests pass within budget**

Run: `pnpm test:v3:docker`
Expected:
- `Test Files  9 passed (9)`
- `Tests  14 passed (14)`
- Total Docker batch duration drops dramatically (expected ~40–75s, down from 172.8s), leaving >= 75s of headroom under the 180s total verification budget (`~30s` non-Docker phases + Docker batch < 180s).

- [ ] **Step 4: Commit changes and confirm clean working tree**

```bash
git add tests/docker-acceptance/v3-runtime/serve.py docs/migration/v4.0-to-v4.1.md docs/README.md tests/v3/support/docsManifest.ts
git commit -m "test: handle SIGTERM in v3 runtime fixture and add 4.1 migration guide"
git status -sb
```
Expected: clean working tree on `main`, ready for `make publish`.
