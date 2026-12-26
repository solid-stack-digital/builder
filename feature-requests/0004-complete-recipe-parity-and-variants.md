# Feature request: `@solid-stack/builder`: full recipe export parity, service variants, runnable dormant modules, and build/runtime env collision checks

- **Package:** `@solid-stack/builder`
- **Version seen:** 4.1.0
- **Filed:** 2026-12-27 02:54

## Summary

Builder 4.0 introduced `export dockerfile` for `main` so teams can deploy the exact tested build recipe without duplicating Dockerfile build arguments in their deployment pipeline. In real multi-service systems (especially independent service repositories composed via a root mesh), `main` is only part of what gets built, tested, and shipped:

1. **Ordinary Compose modules & `tester`** (database migrations, seeders, backups/restores, config checks, artifact builders, and deployed-environment E2E verifiers) cannot be exported with `export dockerfile`.
2. **Multi-variant services** (one service repository building two or more app profiles from one Dockerfile, e.g. `web` and `admin`) cannot declare, test, or export all of their variants inside `build.json` — forcing the root `mesh.json` to leak internal service `buildArgs`.
3. **Dormant ordinary modules** (operational jobs and one-shot artifact builders that must stay dormant during `dev`/`prod`) cannot be wired into `test-e2e`, invoked on-demand through Builder, or validated by `builder check`.
4. **Build vs runtime env separation** (`docs/concepts/build-and-runtime-env.md`) rejects `EXEC_MODE`/`INFRA_MODE` in runtime `env`, but does not yet reject user `env` keys that collide with user-declared Dockerfile `ARG`s.

This request proposes four cohesive extensions that fit directly into Builder's existing V3/V4 model — **preserving Builder's 3-kind model (`main`, ordinary modules, `tester`), its zero-CLI-override export guarantee, and its `stageMerge` / `renderExport` engines.**

---

## Problem

### 1. Only `main` can be exported as a deployable Dockerfile
`builder service export dockerfile` and `builder mesh export dockerfile` read only `compiled.mainBuilds`. Any deployable unit modeled as an ordinary Compose module (for example `migrate`, `migrate-status`, `seed`, `backup`, `restore`, `clear`, `config-check`, or an artifact builder) or as `tester` cannot be exported by Builder. Teams fall back to hand-stitching Dockerfiles (`readFileSync` + appending `FROM <target>` or `CMD [...]`) in their deployment layer, creating a second recipe path that can drift from what Builder tested.

In addition, `export dockerfile` prints human-readable text (`context: ...`) to stdout, forcing automation tools to regex-parse stdout rather than consuming structured JSON.

### 2. Multi-variant services cannot be self-contained
A single service repository often produces multiple deployable builds from one Dockerfile controlled by a build argument (for example `APP_VARIANT=web` vs `APP_VARIANT=admin`). Today:
- `build.json` only supports one `services.main` build per stage.
- To build and test the second variant, the root `mesh.json` must mount the same source twice and inject the service's internal `buildArgs` via `extends.main.buildArgs`.
- Running `builder service up test`, `builder service up prod`, or `builder service export dockerfile` inside the standalone service repository cannot build, test, or export the second variant. This breaks true service-repository independence.

### 3. Dormant ordinary modules cannot be tested, run, or checked by Builder
Builder's core invariant is: *"Declared services are possibilities. Requisites define reachability."* Operational jobs (`clear`, `backup`, `restore`, `config-check`) and one-shot artifact builders (e.g., mobile package builders) deliberately have no requisite from `main` so they never start during `up dev` or `up prod`. However:
- `services.tester` cannot declare `requisites`, so E2E cannot opt in test-only prerequisites without polluting `prod`.
- There is no command to evaluate and run a single ordinary module (plus its own transitive `requisites`) as the graph root.
- `builder check` only materializes reachable modules, leaving dormant module Compose files and Dockerfiles unvalidated until deployment time.

Because these modules are never built or run during `builder service up test` / `builder mesh up test`, teams end up deploying recipes that Builder never tested.

### 4. User `env` / `ARG` collisions are not caught by Builder
Builder documents a clear boundary between build env and runtime env and already rejects `EXEC_MODE`/`INFRA_MODE` in runtime `env`. However, if a configuration sets a runtime `env` key (in `build.json`, `mesh.json`, override `environment`, or `.env.*`) with the same name as a user-declared Dockerfile `ARG` in the target closure, Builder accepts it silently — allowing accidental build/runtime boundary leaks to survive local testing and fail later at deploy time.

---

## Proposals

### Proposal 1: Generalize `export dockerfile` to ordinary modules & `tester` + `--json`

Extend both export commands to select any declared buildable service (defaulting to `main`), and add machine-readable `--json` output:

```bash
# Single service (defaults to --service main)
builder service export dockerfile <stage> [--service <name>] [--variant <name>] --out <path> [--json] [--full] [-C <dir>]

# Mesh source (defaults to --service main)
builder mesh export dockerfile <source> <stage> [--service <name>] --out <path> [--json] [-C <dir>]

# Mesh global tester (reserved service name)
builder mesh export dockerfile tester <stage> --out <path> [--json] [-C <dir>]
```

#### Behaviour
1. When `--service` is omitted or `main`, behaviour is unchanged from 4.0.0.
2. When `--service <name>` selects an ordinary Compose module in the service (or `tester` in a service or mesh), Builder resolves that module's Compose configuration for `<stage>` (including stage overlays, `variant`, and mesh `extends`), including when the module is dormant (not reached by `main`).
3. If the module's Compose file defines multiple services, `--service <name>` exports the module's representative service (the `service` field, or the primary endpoint owner when `service` is omitted).
4. Builder extracts the resolved Compose `build` block (`context`, `dockerfile`, `target`, `args`) and passes it through the existing `renderExport()` pipeline (same `ARG` default baking, `FROM <target>` appending when non-final, deterministic output, export header check, and `.dockerignore` handling).
5. When `--json` is passed, stdout emits a single JSON object (no human text prefix):
   ```json
   {
     "context": "services/api",
     "dockerfile": "/abs/or/resolved/out/path",
     "dockerignore": "/abs/or/resolved/out/path.dockerignore",
     "stage": "e2e",
     "service": "migrate",
     "variant": null
   }
   ```
6. **Zero CLI overrides:** Consistent with V4.0 Decision 10, no `--cmd` or `--build-arg` override flags are added. Any distinct entrypoint/command (such as a config checker or deployed-environment verifier) must be declared as its own Dockerfile target / Compose module so it is tested before export.

#### Failure cases (all-or-nothing, writes nothing)
In addition to existing V4.0 export failure cases:
- `--service <name>` does not exist in the resolved service/mesh;
- the selected Compose service has no `build` section (e.g. image-only without a Dockerfile);
- the selected Compose service's `build` contains unsupported keys outside `context`, `dockerfile`, `target`, `args`;
- any `ARG` in the target closure is unresolved without a default, or any build arg references a Builder endpoint (`${...endpoints...}`).

---

### Proposal 2: First-class `variants` in `build.json` and `variant` selector in `mesh.json`

Allow a single `build.json` to declare named build variants using Builder's existing overlay merge semantics, keeping `services.main` as the single canonical root per evaluation.

#### `build.json` shape (optional — omitted for single-variant services)

```json
{
  "name": "frontend",
  "variants": {
    "web": {
      "services": {
        "main": {
          "buildArgs": { "APP_VARIANT": "web" }
        }
      }
    },
    "admin": {
      "services": {
        "main": {
          "buildArgs": { "APP_VARIANT": "admin" }
        }
      }
    }
  },
  "services": {
    "main": {
      "endpoints": {
        "http": { "port": 3000, "publicPort": 3000, "primary": true, "scheme": "http" }
      },
      "requisites": { "api": "dependency" }
    },
    "api": { "compose": "./mocks/api.yml", "endpoints": { "http": { "service": "api", "port": 4000, "primary": true } } },
    "tester": { "compose": "./e2e/docker-compose.yml", "service": "e2e-runner" }
  }
}
```

#### Resolution & precedence
- Each variant entry has the same partial overlay shape as a stage overlay (cannot redefine immutable `compose` paths).
- Effective merge order for a standalone service:
  `base → variant → stage (dev | prod | test | prod→e2e) → on-inframode-isolated (isolated only) → override-compose → Builder`
- Effective merge order in a mesh:
  `source base → source variant → source stage → source override-compose → mesh base extends → mesh stage extends → Builder`

#### `mesh.json` shape

```json
{
  "name": "fullstack",
  "services": {
    "tester": { "compose": "./e2e/docker-compose.yml", "service": "global-e2e" },
    "web":   { "source": "./services/frontend", "variant": "web",   "publish": ["main.endpoints.http"], "extends": { ... } },
    "admin": { "source": "./services/frontend", "variant": "admin", "publish": ["main.endpoints.http"], "extends": { ... } }
  }
}
```

#### CLI behaviour
- Add `--variant <name>` to `builder service up|down|export|check`.
- When `variants` is **not** declared: `--variant` fails fast with exit code 2.
- When `variants` **is** declared and `--variant` is omitted:
  - `builder check` validates **every** declared variant.
  - `builder service up test` (and `test-unit` / `test-e2e`) runs the test lifecycle for **every** declared variant sequentially with full teardown between variants (mirroring `mesh up test` Phase 1).
  - `builder service up dev|prod`, `builder service down`, `builder service export` require `--variant <name>` (fail fast with clear list of valid variants; no implicit guessing).
- In `mesh.json`: if a referenced source declares `variants`, the mesh entry MUST specify `variant` (failing fast in `mesh check` otherwise). In `mesh up test` Phase 1, each base source runs its standalone test lifecycle for its selected `variant`.

---

### Proposal 3: Running, testing, and checking dormant ordinary modules

Keep Builder's 3-kind model (`main`, ordinary modules, `tester`) and dormant-by-default semantics, and add three small, orthogonal capabilities:

#### 3a. Allow `requisites` on `services.tester` (and `<stage>.services.tester`)
- `services.tester` (in both `build.json` and `mesh.json`) accepts an optional `requisites` map using the exact same `requirement` / `dependency` / `prerequisite` grammar as `main` and ordinary modules (`false` removes an inherited edge in stage overlays).
- Edges **targeting** `tester` remain forbidden (`tester` stays a terminal E2E consumer).
- Requisites declared on `tester` materialize **only** in E2E (`test-e2e` / `mesh up test` Phase 2), never in `dev` or `prod`.
- `tester` waits for its own `dependency` (healthy) and `prerequisite` (exit 0) edges in addition to the main runtime graph, and may reference endpoints of modules reachable through its requisites.
- **Example use cases:**
  - Wiring an artifact builder module (e.g. `mobile-apk`) or `config-check` module as a `prerequisite` of `tester` in `e2e` so `service up test` builds and executes it with test env vars and fails if it exits non-zero, while keeping it dormant in `dev`/`prod`.
  - Wiring an isolated E2E verification chain (e.g. a dedicated test database + `backup` → `clear` → `restore` prerequisites) inside `services/api/build.json` so operational DB recipes are verified inside `service up test`.

#### 3b. Add `builder service run <service> [stage]`
Run any declared ordinary module as an explicit graph root:

```bash
builder service run <service> [stage] [--variant <name>] [--dry-run] [--debug] [--clean-images] [-C <dir>]
```

- `<service>` must be a declared ordinary service in `build.json` (reject `main` and `tester` with exit code 2).
- `[stage]` defaults to `prod` (accepts `dev | prod | test | e2e`).
- Evaluates `<service>` as the sole graph root (not `main`): materializes `<service>` and its transitive `requisites` (e.g. a database dependency), waits for `dependency`/`prerequisite` readiness, runs `<service>`'s representative container to completion, propagates its exit code, and executes Builder's standard 4.1.0 teardown + lifecycle cleanup (`dev.solidstack.builder.lifecycle` scoped).
- Supports global `--silent` and `--logfile <dir>` output modes.

#### 3c. Validate dormant ordinary modules in `builder check`
- `builder check` (and `builder mesh check`) validates the Compose contract, path safety, resource references, and Dockerfile build inputs of **all** declared ordinary modules — including those not reachable from `main` in any stage — so dormant operational recipes cannot silently break.

---

### Proposal 4: Reject runtime `env` keys that collide with Dockerfile `ARG`s

Extend `assertBuildArgs` / `compileGraphComposition` so that for every built service (`main`, and ordinary modules / `tester` on export and check):
- If a user-supplied runtime `env` key (from `build.json` `env`, `mesh.json` `extends.*.env`, override `environment`, or `.env.*`) has the same name as a non-predefined Dockerfile `ARG` declared in the target closure, compilation fails fast with a `ConfigError` naming the colliding key, its origin, and the Dockerfile `ARG` stage.
- Predefined Docker proxy / `BUILDKIT_*` args remain exempt.
- A Dockerfile that itself writes `ENV FOO=$FOO` from an `ARG FOO` without any runtime `env` passing `FOO` remains valid (except for `EXEC_MODE`/`INFRA_MODE`, which remain strictly forbidden in `ENV` per V4.0).

---

## Out of Scope

- Adding a 4th service kind (such as a separate top-level `tasks` or `artifacts` schema) — ordinary Compose modules already model finite jobs and artifact builders cleanly.
- CLI overrides (`--build-arg`, `--cmd`, `--env`) on `export dockerfile` — preserves the invariant that only tested configuration is exported.
- Deployment, hosting, secret management, or cloud provider integration — remains outside Builder.
- Build secrets (`RUN --mount=type=secret`) — secrets remain runtime-only.

---

## Alternatives Considered

| Alternative | Why not |
|---|---|
| Add a separate top-level `tasks` / `artifacts` section in `build.json` | Duplicates Builder's existing ordinary Compose module graph (`compose`, `service`, `env`, `requisites`, `prerequisite` exit-0 waiting) and complicates the 3-kind model unnecessarily. |
| Allow `--cmd` overrides on `export dockerfile` | Violates V4.0's core guarantee: allows exporting and deploying a command/entrypoint that was never run in `up test`. |
| Use separate `build.<variant>.json` files per variant | Duplicates shared mocks, `tester`, `dev` overrides, and endpoints across files inside one service repository and requires extra file-discovery conventions in `mesh.json`. |
| Keep exporting ordinary modules & testers via hand-written scripts in each project | Re-implements Compose path rebasing, `build.args` resolution, and Dockerfile parsing outside Builder, risking drift between tested and deployed recipes. |

---

## Acceptance Criteria

### Proposal 1 (`export dockerfile` generalization + `--json`)
- [ ] `builder service export dockerfile e2e --service <ordinary> --out <path>` exports the resolved Dockerfile for both reachable and dormant ordinary Compose modules with baked `ARG` defaults and `FROM <target>` when non-final.
- [ ] `builder mesh export dockerfile <source> e2e --service <ordinary> --out <path>` and `builder mesh export dockerfile tester e2e --out <path>` export the exact resolved Compose build from the mesh.
- [ ] `--json` outputs valid JSON `{ context, dockerfile, dockerignore, stage, service, variant }` with zero extra stdout text.
- [ ] Exporting an image-only ordinary module (no `build` block), an unknown `--service`, or a module with unsupported `build` keys or unresolved closure `ARG`s fails non-zero and writes nothing.

### Proposal 2 (`variants`)
- [ ] `build.json` without `variants` behaves identically to 4.1.0; passing `--variant` fails with exit code 2.
- [ ] `build.json` with `variants` merges `base → variant → stage → ...`; `builder check` validates every variant; `builder service up test` (without `--variant`) tests every variant sequentially with full cleanup between runs.
- [ ] `mesh.json` sources with `"variant": "<name>"` select that variant cleanly without needing `extends.main.buildArgs` to duplicate internal variant config; omitting `variant` on a source that declares `variants` fails `mesh check`.
- [ ] `builder service export dockerfile prod --variant <name>` produces deterministic exports differing only by the variant's resolved `buildArgs`.

### Proposal 3 (Dormant ordinary modules: `tester.requisites`, `service run`, `check`)
- [ ] `tester.requisites` materializes referenced ordinary modules only during E2E (`test-e2e` / `mesh up test` Phase 2), never during `dev` or `prod`; edges targeting `tester` remain rejected.
- [ ] `builder service run <ordinary> [stage]` materializes `<ordinary>` and its transitive `requisites`, runs its representative to completion, returns its exit code, and cleans up Builder-owned resources.
- [ ] `builder check` catches invalid Compose contracts, missing Dockerfiles, or bad build inputs on dormant ordinary modules even when no requisite reaches them.

### Proposal 4 (`env` vs `ARG` collision check)
- [ ] Supplying a runtime `env` key (in `build.json`, `mesh.json`, override `environment`, or `.env.*`) that matches a user-declared Dockerfile `ARG` in the target closure fails `builder check` and `up` with a clear `ConfigError`.
- [ ] `schemas/build-schema.json` and `schemas/mesh-schema.json` are regenerated and documented in `docs/reference/`.
