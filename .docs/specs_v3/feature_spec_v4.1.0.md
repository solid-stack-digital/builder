# Feature spec V4.1.0: automatic Docker cleanup and scoped `builder prune`

Status: normative for 4.1.0.

Origin: `feature-requests/0003-test-docker-cleanup.md`. Where the request and this spec differ, this spec wins.

## Decisions

**Labels**
1. Keep the existing `dev.solidstack.builder.*` namespace. Do not introduce a `com.solidstack.builder.*` prefix.
   - Constants: `BUILDER_OWNER_LABEL = "dev.solidstack.builder.owned"` (`"true"`) and `BUILDER_LIFECYCLE_LABEL = "dev.solidstack.builder.lifecycle"` (`"dev" | "prod" | "test"`).
   - Stage mapping: `dev -> "dev"`, `prod -> "prod"`, `test -> "test"`, `e2e -> "test"`.
2. Stamp both labels on every compiled service (`service.labels`), every compiled service with a `build` definition (`service.build.labels`, normalizing string `build` to `{ context, labels }` and preserving user labels), and every non-external network and volume.
   - Rationale: Docker never copies container labels onto built images; `build.labels` is required so dangling and tagged Builder images are safely identifiable without touching non-builder images.
   - Ordering invariant: `service.build.labels` is stamped after `mainBuilds` captures `buildKeys`, so `export dockerfile` validation (`context`, `dockerfile`, `target`, `args`) is unaffected.
3. External networks and external volumes are never labeled.

**Anonymous volumes**
4. On `dev`/`prod` teardown (`removeVolumes: false`), `teardownCompose` runs `docker compose <baseArgs> rm -s -f -v` across all project services (no YAML-only service filter) before `down --remove-orphans`.
   - Rationale: `rm -s -f -v` removes container-attached anonymous volumes — including image-declared `VOLUME` directives such as Postgres's `/var/lib/postgresql/data` — while preserving all named volumes.
5. Manual test recovery (`builder service down test|test-unit|test-e2e`, `builder mesh down test|test-e2e`) defaults `removeVolumes` to `true`. Long-lived `down dev|prod` continues to preserve named volumes unless `-v`/`--volumes` is passed.
   - Rationale: test volumes are ephemeral by contract; recovering an interrupted test run must not orphan test volumes.

**Image cleanup on teardown**
6. Repeatable user `test` runs keep their latest tagged images warm by default for fast reruns, and automatically prune dangling (`<none>:<none>`) Builder-owned images for that lifecycle after post-run teardown:
   `docker image prune -f --filter label=dev.solidstack.builder.owned=true --filter label=dev.solidstack.builder.lifecycle=<lifecycle>`.
   - Same dangling-image prune runs after `dev`/`prod` foreground teardown and `down` commands so rebuilds never accumulate `<none>:<none>` layers.
   - Dangling-image prune is best-effort after `down` succeeds: if Docker returns an error, Builder logs a warning through `currentOutput().warn` and does not fail the command or retain `.builder/run.state`.
   - Silent pre-run teardowns (`silent: true`) do not run dangling-image prune.
7. Add `--clean-images` to `builder service up` (valid only for `test`, `test-unit`, `test-e2e`) and `builder mesh up` (valid only for `test`). Passing `--clean-images` to `dev` or `prod` fails with exit code 2.
   - When set, post-run teardown (and signal teardown via `composeCleanup`) passes `--rmi local` to `docker compose down`.
   - Never use `--rmi all` (must not delete pulled base images).
   - For `mesh up test --clean-images`, the flag forwards to both Phase 1 (`runMeshServiceTests`) and Phase 2 (`runMeshTestE2e`).
8. Builder's own Docker test suites (`tests/v3/docker/`) must remove all locally built randomized `v3-*` images during teardown and assert zero leftover project images.

**Extended `builder prune`**
9. Extend `builder prune` rather than adding a separate `builder clean` command.
   - Default (`builder prune`): prunes stopped Builder-owned containers, unused Builder-owned networks, and **dangling** Builder-owned images.
   - `-v, --volumes`: also runs `docker volume prune -f -a --filter label=dev.solidstack.builder.owned=true` (`-a` is required on Docker ≥23 so labeled named volumes are actually matched, while `--filter` strictly limits scope to Builder-owned volumes).
   - `--images`: switches image pruning to `-a` (all unused Builder-owned images, not just dangling).
   - `--all`: enables both `--volumes` and `--images` (Builder-owned containers, networks, volumes, and unused images). Does **not** include `--build-cache`.
   - `--lifecycle <dev|prod|test>`: appends `--filter label=dev.solidstack.builder.lifecycle=<value>` to every Builder-scoped prune command. Invalid values fail with exit code 2.
   - `--build-cache`: explicit opt-in flag that appends `docker builder prune -f`. Because BuildKit cache is daemon-global (not scoped to Builder), Builder emits a warning via `currentOutput().warn` and rejects `--build-cache` combined with `--lifecycle` (exit code 2).
   - `--dry-run`: prints every planned `docker ...` command (and host-wide warning if `--build-cache` is set) without invoking Docker.

**Migration & compatibility**
10. Non-breaking minor release: **4.1.0**. No `build.json`, `mesh.json`, or `Dockerfile` changes required. Pre-4.1 unlabeled images and already-orphaned anonymous volumes on developer hosts require a one-time manual `docker image prune` / `docker volume prune`; resources created by 4.1.0+ are tracked and cleaned automatically.
