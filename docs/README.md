# Builder documentation

Builder 5.1.1 uses explicit service graphs, passes `EXEC_MODE` and `INFRA_MODE` at build time, supports first-class main-service Docker build arguments and stage-aware `variants`, allows `mesh.json` sources to pin immutable commits via `gitRef`, lets isolated runs start local helper modules, supports `tester.requisites` and `builder service run` for dormant ordinary modules, enforces runtime `env`/Dockerfile `ARG` collision checks, can export `main`, ordinary modules, or `tester` as a deployable Dockerfile (with `--json`), automatically cleans up ephemeral Docker dead weight and stale `.builder/git-sources/` snapshots with scoped `builder prune`, and can reduce terminal output to a single result line with `--silent` or `--logfile`. A `build.json` names a standalone main, a tester, and optional ordinary Compose modules. Requisites make ordinary modules reachable; `requirement` includes, `dependency` waits for health, and `prerequisite` waits for successful completion. A `mesh.json` imports independently runnable sources and may explicitly rewrite their requisites and environment.

Start with [installation](getting-started/installation.md), the [service quickstart](getting-started/service-quickstart.md), and the [mesh quickstart](getting-started/mesh-quickstart.md). Existing 5.0.0 users can check the [5.1 gitRef migration guide](migration/v5.0-to-v5.1.md). Existing 4.1.0 users should follow the [5.0 migration guide](migration/v4.1-to-v5.0.md). Existing 4.0.0 users can check the [4.1 cleanup migration guide](migration/v4.0-to-v4.1.md). Existing 3.3.0 users should follow the [4.0 migration guide](migration/v3.3-to-v4.0.md). Existing 2.2.0 users should follow the [V3 migration guide](migration/v2.2-to-v3.0.md).

Existing 3.0.0 projects can use the [3.1 build arguments guide](migration/v3.0-to-v3.1.md). Existing 3.1.0 projects can use the [3.2 isolated overlay guide](migration/v3.1-to-v3.2.md).

## Reference

- [build.json](reference/build-json.md), [mesh.json](reference/mesh-json.md), [JSON Schemas](reference/json-schemas.md), and [identifier rules](reference/identifier-rules.md)
- [Stages](reference/stage-matrix.md), [environment precedence](reference/environment-precedence.md), [build and runtime env](concepts/build-and-runtime-env.md), and [endpoint properties](reference/endpoint-properties.md)
- [Dockerfile](reference/dockerfile-contract.md), [Dockerfile export](reference/dockerfile-export.md), [ordinary Compose modules](reference/dependency-compose-contract.md), [main overrides](reference/override-compose-contract.md), and [CLI](reference/cli.md)

## Workflows

Read [testing](concepts/testing-model.md), [publication and ports](concepts/publication-and-ports.md), [local modules](concepts/local-dependencies.md), and [source rewrites](concepts/dependency-substitution.md). The [guides](guides/build-a-mesh.md), [recipes](recipes/real-service-replaces-local-mock.md), and [troubleshooting pages](troubleshooting/configuration-errors.md) cover common tasks. The [glossary](glossary.md) defines V3 terms.

[Earlier V1 to V2](migration/v1-to-v2.md) and [V2.1 to V2.2](migration/v2.1-to-v2.2.md) guides are historical; their examples are not V3 configuration.
