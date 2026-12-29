# `mesh.json` reference (V3)

A mesh needs `name`, `services.tester`, and at least one source. Each source needs an immutable `source` directory containing its own complete `build.json`. The tester needs `compose` and selected `service`. The key `main` is reserved in mesh `services`.

| Location | Fields | Effect |
|---|---|---|
| `services.<alias>` | `source`, `gitRef`, `variant`, `extends`, `publish` | Every effective source is a root in mesh dev/prod/E2E. `gitRef` is an optional immutable 40-char lowercase commit SHA. `variant` is immutable and required when the source declares `variants`. |
| `services.<alias>.extends.<local>` | `env`, `endpoints`, `requisites`, `override-compose`, and `buildArgs` on `main` only | Overrides an existing source-local service. It cannot replace its `compose`. |
| `services.<alias>.publish` | Array of `<local>.endpoints.<endpoint>` | Selects already reachable, `publicPort`-capable endpoints for host access. |
| `services.tester` | `compose`, `service`, `env`, `requisites` | Global E2E runner; no source tester is copied into global E2E. `requisites` target `<source>.source.<ordinary>` only (rejecting `main`/`tester`). |
| `dev`, `prod`, `e2e` | `services` overlays | Arrays replace, and `false` removes a requisite. There is no mesh `test` config overlay. |

Source overlays apply in source base → source selected stage order; then mesh base `extends` and selected mesh overlay apply. Global E2E uses source and mesh `prod` followed by `e2e`. Source-local `compose` and mesh `source` are immutable after declaration. Stage-added top-level mesh sources become roots in their active stage; they are not part of base-source Phase 1 tests.

`services.<alias>.extends.main.buildArgs` and `<stage>.services.<alias>.extends.main.buildArgs` merge string-valued Docker build arguments. Mesh values win over the source's selected `override-compose` build arguments. E2E applies source `prod` and `e2e` values, then mesh base, `prod`, and `e2e` values. An endpoint reference in a mesh build arg uses mesh scope, such as `${backend.source.main.endpoints.http.public_url}`; it still requires an effective requisite and publication for public properties.

For example, a mesh can set a source's build-time API address without changing the source's `build.json`:

```json
{
  "name": "web-system",
  "services": {
    "tester": { "compose": "./e2e/tester.yml", "service": "runner" },
    "web": {
      "source": "./web",
      "extends": {
        "main": {
          "buildArgs": { "BASE_PATH": "/web" }
        }
      }
    }
  },
  "prod": {
    "services": {
      "web": {
        "extends": {
          "main": { "buildArgs": { "BUILD_MODE": "production" } }
        }
      }
    }
  }
}
```

`source.<local>` identifies a source-local requisite in a mesh overlay. A fellow source alias names its main. References to another source use `${alias.source.main.endpoints.http.network_url}`. The reference does not add an edge. To replace a local mock, remove its edge, add a real edge, and rewrite each surviving URL. See the [complete docs-mesh fixture](../examples/docs-mesh/mesh.json) and [source replacement recipe](../recipes/real-service-replaces-local-mock.md).

A mesh is private by default. For example, `publish: ["main.endpoints.http"]` selects `main.endpoints.http` from that source. `publish` replaces the previous array in a stage; it does not accumulate entries. A selector requires a reachable endpoint with `publicPort`. `builder mesh up test` first tests each unique `(canonicalSourcePath, gitRef, variant)` base source independently and then runs a fresh global E2E composition. Public mesh `up` stages are `dev`, `prod`, and `test`.

## Git-pinned sources (`gitRef`)

A mesh source can set `gitRef` to a full 40-character lowercase hexadecimal commit SHA to pin that alias to an exact historical commit from the local git object store (never fetched from remotes). `gitRef` is immutable across `dev`, `prod`, and `e2e` overlays, matching `source` and `variant`.

Builder extracts committed trees directly from local git objects (`git ls-tree -r -z` and `git cat-file --batch`) into `.builder/git-sources/<sha12>-<hash12>/tree/` with a sibling `state/` directory for Phase 1 runtime state. Extraction works in linked git worktrees, ignores `.gitattributes` `export-ignore` rules, preserves executable bits, validates symlinks before writing, and extracts initialized `160000` submodules recursively using `.gitmodules`. In CI, use full git history (`fetch-depth: 0` or `git fetch --unshallow`) so pinned commits are present locally.

```json
{
  "name": "platform",
  "services": {
    "tester": { "compose": "./e2e/tester.yml", "service": "runner" },
    "api": { "source": "./services/api" },
    "api-prev": {
      "source": "./services/api",
      "gitRef": "0123456789abcdef0123456789abcdef01234567"
    }
  }
}
```
