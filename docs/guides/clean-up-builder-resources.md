# Clean up Builder resources

Use the matching `builder service down <stage> -C <service>` or `builder mesh down <stage> -C <mesh>` for project-specific cleanup. Detached `dev`/`prod` runs leave state and runtime until `down`; test phases tear down strictly and remove owned test volumes. Saved runtime identity supports `down` after a configuration edit; inspect failures and keep state for recovery if cleanup fails. Source-local mesh Phase 1 contexts clean before the next source.

## Automatic dead-weight cleanup

- **Anonymous volumes (`dev` / `prod`):** `down` with `removeVolumes: false` removes anonymous volumes (including image-declared `VOLUME`s) across all project services before `down --remove-orphans`, while preserving every named volume.
- **Test volumes:** Both `up` and `down` for test stages (`test`, `test-unit`, `test-e2e`) remove ephemeral test volumes by default.
- **Dangling images:** After teardown succeeds, Builder automatically prunes dangling Builder-owned images for that lifecycle (`dev`, `prod`, or `test`) on a best-effort basis without failing the run.
- **Test images (`--clean-images`):** Pass `--clean-images` to `builder service up test|test-unit|test-e2e` or `builder mesh up test` to remove locally built test images immediately on teardown (`--rmi local`).

## Scoped `builder prune`

Builder stamps `dev.solidstack.builder.owned=true` and `dev.solidstack.builder.lifecycle=<dev|prod|test>` on containers, `build.labels`, and non-external networks/volumes. `builder prune` uses these labels to stay scoped to Builder-owned resources:

- Default: prunes stopped Builder-owned containers, unused networks, and dangling images.
- `-v, --volumes`: also prunes unused Builder-owned volumes (`volume prune -f -a`).
- `--images`: prunes all unused Builder-owned images (`image prune -f -a`), not only dangling ones.
- `--all`: enables `--volumes` and `--images` (never includes `--build-cache`).
- `--lifecycle <dev|prod|test>`: restricts pruning to a single lifecycle.
- `--build-cache`: opt-in host-wide BuildKit build cache prune (`docker builder prune -f`). Affects non-builder builds too and cannot be combined with `--lifecycle`.
- `--dry-run`: prints the planned `docker ...` commands (and any stale `rm -rf <path>` snapshot removals) without executing Docker or deleting files.
- `-C, --project-dir <dir>`: selects the project directory used when pruning stale `.builder/git-sources/` snapshots. When `--lifecycle` is omitted and `.builder/git-sources/` exists, snapshots not referenced by `mesh.json` (any stage) or active `.builder/run*.state` files (root or snapshot `state/`) are removed; when `--lifecycle` is set, git source snapshots are left untouched. Outside a mesh directory, snapshot pruning is a clean no-op.

## BuildKit GC and pre-4.1 artifacts

For automatic BuildKit cache size limits across the host, configure `builder.gc` in Docker's `daemon.json`. Pre-4.1 Builder artifacts lack the `dev.solidstack.builder.owned` / `lifecycle` labels and require a one-time manual `docker image prune` / `docker volume prune`.
