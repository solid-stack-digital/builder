# Changelog

## 5.1.1 (source tree; publication not implied)

### Added

- Complete 5.0 → 5.1 migration guide (`docs/migration/v5.0-to-v5.1.md`), registered in `docsManifest` and linked from `README.md` and `docs/README.md`.

## 5.1.0 (source tree; publication not implied)

### Added

- Optional immutable `gitRef` (strict 40-character lowercase hexadecimal commit SHA) on `mesh.json` `services.<alias>` entries, immutable across `dev`/`prod`/`e2e` overlays, allowing a mesh to mount a service at a pinned historical commit alongside or instead of its working-tree checkout.
- Offline direct git-object materialization (`git ls-tree -r -z` + `git cat-file --batch`) into `<meshDir>/.builder/git-sources/<sha12>-<hash12>/tree/` with zero `tar`/network dependency, immunity to `.gitattributes` `export-ignore`, executable bit preservation, pre-write symlink-escape validation, linked git worktree support, and recursive `160000` submodule resolution via `.gitmodules`.
- Phase 1/2 isolation for `gitRef` sources: immutable `tree/` snapshot paired with isolated sibling `state/` for Phase 1 `run*.state` and `AUTO` port allocations, `-git-<sha7>` Compose project-name disambiguation, and Phase 1 deduplication by `(canonicalSourcePath, gitRef ?? null, variant ?? null)`.
- `builder mesh export dockerfile --json` now emits `"gitRef": <sha|null>` with `"context"` pointing to `.builder/git-sources/<key>/tree` (`service export dockerfile --json` is unchanged).
- `builder prune` now supports `-C, --project-dir <dir>` and cleans stale `.builder/git-sources/` snapshots not referenced by `mesh.json` or active run states when `--lifecycle` is omitted (honors `--dry-run`; skipped when `--lifecycle` is set).

### Changed

- `builder mesh up test` Phase 1 deduplicates identical `(canonicalSourcePath, gitRef, variant)` base entries while keeping distinct Phase 2 mesh identities.

## 5.0.0 (source tree; publication not implied)

### Breaking

- Runtime `env` keys colliding with Dockerfile `ARG`s in the active target closure (`closureArgNames ∪ globalFromVarNames`) now fail compilation with `ConfigError` (predefined proxy/`BUILDKIT_*`, platform args, and Builder-injected `PORT` on `main` are exempt).
- `builder check` and `builder mesh check` now validate dormant ordinary modules across every effective stage and variant (`healthRequired: false`, `prerequisite: false`). Stage compilation continues to materialize only reachable nodes.
- Valueless Compose `build.args` entries (`["FOO"]` or `{ FOO: null }`) are rejected on `export dockerfile` instead of silently baking empty strings.

### Added

- Generalized `export dockerfile` for ordinary Compose modules (reachable or dormant) and `tester` (standalone and mesh global), targetless Dockerfile support, `${dockerfile}.dockerignore` precedence, and `--json` output (banner-free).
- Stage-aware service `variants` in `build.json` (`base → variant.base → stage → variant.stage` + isolated overlays), immutable `variant` selection in `mesh.json`, `--variant` CLI support, per-variant project names (`-<variant>`) and run state (`.builder/run.<variant>.state`), and sequential multi-variant `service up test*` runs.
- `tester.requisites` in `build.json` and `mesh.json` (`<source>.source.<ordinary>`) materialized only in `e2e` with `main`-closure isolation and exact `requirement`/`dependency`/`prerequisite` semantics.
- `builder service run <service> [stage]` to execute dormant ordinary modules and their transitive requisites in an isolated project without touching `.builder/run*.state`.

## 4.1.0 (source tree; publication not implied)

### Added

- Lifecycle ownership labels (`dev.solidstack.builder.owned=true` and `dev.solidstack.builder.lifecycle=<dev|prod|test>`) on containers, `build.labels`, and non-external networks and volumes.
- Automatic post-teardown pruning of dangling Builder-owned images for the active lifecycle (best-effort, non-fatal).
- `--clean-images` on `builder service up test|test-unit|test-e2e` and `builder mesh up test` to remove locally built test images immediately on teardown (`--rmi local`).
- Extended `builder prune` with `--images`, `--all`, `--lifecycle <dev|prod|test>`, and opt-in host-wide `--build-cache` (never included in `--all`).

### Changed

- `dev`/`prod` teardown (`removeVolumes: false`) runs `docker compose rm -s -f -v` across all project services before `down --remove-orphans`, removing image-declared anonymous `VOLUME`s while preserving named volumes.
- `builder service down` and `builder mesh down` for test stages (`test`, `test-unit`, `test-e2e`) now remove ephemeral test volumes by default.

## 4.0.0 (source tree; publication not implied)

### Breaking

- `EXEC_MODE` and `INFRA_MODE` are now build-time arguments only; Builder no longer injects them into container `environment` (`PORT` remains runtime).
- Setting `EXEC_MODE` or `INFRA_MODE` in `buildArgs`, override `build.args`, mesh `extends`, `env`, override `environment`, or `.env.*` is rejected.
- Every Dockerfile target closure must declare `ARG EXEC_MODE` and `ARG INFRA_MODE` inside closure stages (global `ARG` alone does not count), and every other supplied build arg must be declared in the closure or used in a closure `FROM` line (predefined proxy/`BUILDKIT_*` args exempt).
- `ENV` setting `EXEC_MODE`/`INFRA_MODE` in the closure and `ONBUILD ARG`/`ONBUILD ENV` anywhere are rejected.
- `${VAR}` in override `build.args` is interpolated via `docker compose config`; unset variables without defaults fail.

### Added

- `builder service export dockerfile <stage> --out <path> [--full] [-C dir]` and `builder mesh export dockerfile <source> <stage> --out <path> [-C dir]` to export a deterministic, deployable Dockerfile with resolved `ARG` defaults.
- Real Dockerfile parser with heredoc, continuation, BOM, CRLF, and `# escape` directive support.

## 3.3.0 (source tree; publication not implied)

### Added

- Global `--silent` flag: the terminal shows only `success` (stdout) or `failure: <reason>` (stderr). Exit codes are unchanged.
- Global `--logfile <dir>` flag: everything Builder and its child processes print (Docker, Compose, BuildKit, containers) is written to a new `<epoch-ms>-<pid>-<command>.log` file in `<dir>`, and the terminal shows only the result. See [output modes](docs/reference/cli.md#output-modes).
- In those modes, attached `up dev|prod` waits for healthy services, prints `running (press Ctrl-C to stop)` and follows container logs. Ctrl-C reports `success`.
- `createOutput` and `runWithOutput` in the library API to scope output for embedded use.

### Changed

- Test workflows stream the selected tester's (or unit main's) logs live while waiting, instead of printing them after the run. Other members' logs are still printed once at the end.

### Compatibility

- Without the new flags, output and exit codes match 3.2.0 apart from the live test log ordering above. `service export env` and `--dry-run --debug` reject the new flags with exit code 2.

## 3.2.0 (source tree; publication not implied)

### Added

- Optional `on-inframode-isolated` overlay in `build.json` `dev` and `test` stages. Builder merges it last and only in isolated runs, so `service up dev`, `service up test-unit`, and the unit phase of `mesh up test` can start local helper modules while main keeps `INFRA_MODE=isolated`. Integrated runs ignore it.
- `service up test-unit` waits on main's exit and returns its code when the isolated graph contains modules; main-only unit runs are unchanged.
- [3.1.0 to 3.2.0 migration guide](docs/migration/v3.1-to-v3.2.md).

### Compatibility

- Configurations without the block compile to the same Compose output as 3.1.0.

## 3.0.0 (source tree; publication not implied)

### Breaking changes

- Replace V2 `app`, `dependencies`, provider substitution and root tester configuration with `services.main`, ordinary modules, explicit requisites, mesh `extends`, and dedicated tester Compose files.
- Require names and testers in complete build and mesh configuration. V3 rejects old fields; there is no V2 runtime fallback.
- Use main Dockerfile targets `dev`, `test`, and `prod`; E2E runs a production main with an independent selected tester runner. Public mesh tests use `builder mesh up test`.
- Mesh endpoint publication is explicit and stage arrays replace earlier selections. Source and Compose paths remain immutable across overlays.

### Added

- Strict V3 schemas, graph and lifecycle validation, namespace-safe shared Compose compilation, environment/reference resolution, and V3 test workflows.
- Deferred image health checks resolved after image preparation and before startup; Builder ownership labels scope `builder prune` to Builder resources.
- Migrated examples, V3 public documentation, and the [2.2.0 to 3.0.0 migration guide](docs/migration/v2.2-to-v3.0.md).

# Changelog

## 1.1.1

### Patch Changes

- Refactor individual service tester environment overrides and URL templating in `compileEnvironment` to run directly before compose name attachment, ensuring consistent interpolation of `${<dependency>.network_url}`, `${app.network_url}`, and `${app.public_url}` for declared dependencies in individual service E2E testing.

## 1.1.0

### Minor Changes

- 6a9f1a8: ### Features & Enhancements
  
  #### 1. CLI Version Declaration
  - The CLI now displays its current version (`builder v<version>`) dimmed on every run.
  - When running help or version queries (`-h`, `--help`, `-V`, `--version`), the banner is suppressed to preserve clean output.
  - When executed with no arguments, the version banner is printed alongside the command help usage.
  
  #### 2. Standardized Internal Networking & Host Port Precedence
  - **Standardized Internal Port (3000)**: All services in a mesh now listen internally on port `3000` (`environment.PORT = "3000"`). Builder internal DNS and TCP healthchecks strictly target container port `3000`.
  - **Public Port Cascade**:
    1. `mesh.services[name].port`: Explicitly exposes the specified host port, mapping `<port>:3000`. Overrides all other declarations.
    2. `mesh.services[name].preservePort === true`: Uses the `port` field defined in the service's `build.json`, mapping `<buildJson.port>:3000`.
    3. If both `port` and `preservePort` are absent, the service is accessible only to other members of the internal network and does not bind any host ports.
  
  #### 3. URL Templating Engine & Mesh Tester Environment Overrides
  - Added Pass 1 URL registry in the mesh compiler to resolve internal `networkUrl` (`http://<service>:3000`) and host `publicUrl` (`http://localhost:<publicPort>`).
  - Supported dynamic template variable interpolation:
    - `${<service>.network_url}`
    - `${<service>.public_url}`
    - Path suffixes like `${<service>.public_url}/api`
  - Templates are resolved across `serviceConfig.envOverrides` and global `mesh.tester.envOverrides`.
  - Strict compile-time validation: Throws a clear `ScriptError` if a template references an undeclared service or attempts to resolve `${service.public_url}` on a service that does not expose a public port.
  
  #### 4. Individual Service E2E Tester Overrides & Templating
  - Added `tester.envOverrides` support to `build.json` and `BuildJson` type.
  - During individual service `e2e` stage compilation (`compileEnvironment`), resolves internal URLs for `app` (`http://app:3000`), the app's public URL (if `build.json` defines `port`), and all declared `dependencies` (`http://<dep>:3000`).
  - Interpolates templates in `buildJson.tester.envOverrides` and injects them into the `tester` container.
  - Throws descriptive errors if an unresolved template variable is detected.
  
  #### 5. Standalone Compilation Port Support
  - `compileEnvironment` standalone compilation now checks for `buildJson.port` and injects `PUBLIC_PORT` and `PORT: "3000"` into Docker Compose evaluation.
  
  #### 6. JSON Schema Generation & IDE Autocomplete
  - Added `buildJsonSchema` Zod definition in `src/core/buildSchema.ts` with comprehensive field documentation.
  - Added optional `$schema` property to `buildJsonSchema`, `meshSchema`, `BuildJson`, and `MeshConfig` so developers can add `$schema` references in `build.json` and `mesh.json` for IDE autocomplete without triggering strict validation errors.
  - Added `scripts/generate-schemas.ts` using `zod-to-json-schema` to output `schemas/mesh-schema.json` and `schemas/build-schema.json`.
  - Added `"build:schemas"` script in `package.json` and added `"schemas"` to npm package distribution files.

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - Initial Release
- Initial release of the package.
