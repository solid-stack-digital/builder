# Feature Request: Automatic Ephemeral Docker Resource Cleanup After `test` Runs

**Target package:** `@solid-stack/builder`

## Summary

Running `builder service up test` and `builder mesh up test` (as well as builder's own conformance/system test suites) leaves behind orphaned anonymous volumes, dangling/uniquely-tagged test images, and unbounded BuildKit cache. On developer machines with modest SSDs, repeated test runs silently fill the disk to 100%.

Add deterministic teardown cleanup for ephemeral `test` lifecycles so test runs do not leak Docker volumes or images across runs.

---

## Problem & Observed Impact

In real-world usage over multiple test iterations on a 236 GB SSD, Docker storage grew to **~190 GB** of reclaimable data with **0 active containers**:

- **Orphaned anonymous volumes:** ~220 unused 64-hex anonymous volumes (~58 GB), primarily created by database containers (`VOLUME /var/lib/postgresql/data`) during ephemeral E2E runs.
- **Unreclaimed test images:** ~740 unused images (~87 GB reclaimed), including:
  - Uniquely-named test project images (e.g. `builder-conformance-*`, `builder-system-*`, `builder-mesh-*`, `v3-*`) that are never removed after tests exit.
  - Replaced `:latest` test/E2E images leaving untagged dangling layers behind on every rebuild.
- **BuildKit cache growth:** ~45 GB of accumulated build cache layers across repeated test builds.

### Root Causes

1. **Teardown omits `-v` for `test` stacks:** Teardown removes containers and networks (`docker compose down`), leaving anonymous volumes attached to ephemeral database/service containers intact forever.
2. **Test-built images are never removed:** Ephemeral test images (especially randomized/per-run project tags) remain registered in the local Docker daemon indefinitely after the test run completes.
3. **No lifecycle distinction between persistent (`dev`/`prod`) and ephemeral (`test`) storage:** While `dev` and `prod` should preserve named volumes and cached images, `test` runs are expected to be disposable and isolated.

---

## Proposed Solution

### 1. Remove Ephemeral Volumes on `test` Teardown (Default On)

For `service up test` and `mesh up test`, run teardown with `-v` (`--volumes`) and `--remove-orphans`:

```sh
docker compose -p <project> down -v --remove-orphans
```

- Applies **only** to the `test` lifecycle (never `dev` or `prod`).
- Ensures every ephemeral database/cache volume created during unit or E2E test runs is reclaimed immediately on both success and failure (`finally` block / trap).

### 2. Clean Up Ephemeral Test Images on Teardown

- **For uniquely-named / randomized test projects** (including builder's own conformance and system test suites): tear down with `--rmi local` (or explicitly remove project-scoped built images in test cleanup hooks) so each run leaves zero orphaned tags behind.
- **For repeatable `test` targets** (`service up test` / `mesh up test`): support a `--clean-images` flag (or config option in `build.json` / env var such as `BUILDER_TEST_CLEAN_IMAGES=1`) that passes `--rmi local` or prunes dangling layers created by that project after exit, while optionally keeping base images warm for fast local reruns.

### 3. Optional `builder clean` Utility Command

Expose a convenience command for reclaiming builder-created artifacts without affecting unrelated Docker workloads on the host:

```sh
builder clean            # removes dangling builder-labeled images & stopped test volumes
builder clean --all      # also removes builder-labeled images and prunes BuildKit cache
```

Tagging all builder-managed containers, volumes, and images with a standard label (e.g. `com.solidstack.builder.lifecycle=test`) makes targeted cleanup safe and avoids touching non-builder resources.

### 4. Opt-In Build Cache Hygiene (Nice to Have)

Document or support a configurable BuildKit cache ceiling (or warn when `docker system df` reports high reclaimable builder cache) so CI runners and developer laptops do not hit `ENOSPC`.

---

## Acceptance Criteria

- [ ] Running `builder service up test` or `builder mesh up test` (pass or fail) leaves **0** new anonymous Docker volumes behind (`docker volume ls` count is unchanged before and after).
- [ ] `dev` and `prod` lifecycles do **not** pass `-v` or delete persistent volumes.
- [ ] Builder's own conformance/system test suites remove all randomly-named images and volumes they create during teardown.
- [ ] Builder-managed test resources carry a consistent Docker label (`com.solidstack.builder.lifecycle=test`) enabling safe, scoped cleanup.
- [ ] Automated test verifies volume and image counts before and after a full `test` run (both passing and failing exit paths).
