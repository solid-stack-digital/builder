# Feature request: `@solid-stack/builder`: export a deployable Dockerfile

- **Package:** `@solid-stack/builder`
- **Version seen:** 3.3.0
- **Filed:** 2026-12-08 19:21

## Problem

Builder compiles `build.json` and `mesh.json` into Docker Compose. The project's Dockerfile stays generic, and the values that complete a build (`buildArgs`, the target stage) live in the generated Compose file.

Many hosts do not run Compose. They take a Dockerfile and a folder, build it, and run the last stage. On such a host the build inputs Builder resolved are lost, so a team has to type them again in its deploy pipeline. The two copies can drift, and what is deployed is then not what was tested.

Example: one frontend codebase builds two apps from one Dockerfile.

```dockerfile
FROM base AS builder
ARG APP_VARIANT        # "alpha" or "beta"
ENV APP_VARIANT=$APP_VARIANT
RUN pnpm build
```

`mesh up prod` passes `APP_VARIANT=beta` for the beta entry. A Dockerfile-only host has no way to learn that from Builder.

## Proposal

A command that writes the Dockerfile for one entry at one stage. It builds and runs nothing.

```bash
# mesh
builder mesh export dockerfile <entry> --stage prod --out <path>

# single service
builder service export dockerfile <entry> --stage prod --out <path>
```

The command names are suggestions.

### Guarantee

Building the exported file from the printed build context produces an image that behaves the same as the one Builder builds for that entry and stage. If Builder cannot keep that promise, the export fails.

### Behaviour

1. Resolve the entry's build exactly as `up <stage>` does, including mesh `extends` and stage overlays.
2. Copy the source Dockerfile, keeping all of its instructions.
3. Write each resolved build argument as the default of every matching `ARG` declaration, including redeclarations in later stages.
4. If the target stage is not the last one, append `FROM <target>`, so that a host that builds the last stage gets the target. No stage is removed.
5. Print the build context folder, which a Dockerfile cannot express.
6. Produce the same output for the same inputs.

### Output example

```bash
builder mesh export dockerfile beta --stage prod --out services/web/Dockerfile.beta
# context: services/web
```

```dockerfile
FROM base AS builder
ARG APP_VARIANT="beta"
ENV APP_VARIANT=$APP_VARIANT
RUN pnpm build

FROM nginx:1.27-alpine AS prod
# ... unchanged
```

### Failure cases

The command exits non-zero, writes nothing and names the cause when:

- an `ARG` used by the target stage or its ancestors has neither a resolved value nor a default;
- a build argument resolves to something that exists only in the local composition, such as another service's `public_url` or `network_url`;
- the build uses a setting a Dockerfile cannot express (for example additional build contexts or build secrets);
- the target stage does not exist;
- `--out` is the source Dockerfile.

Docker's predefined arguments (such as `TARGETPLATFORM`) do not count as missing.

## Out of scope

- Runtime environment values, ports, networks, volumes and startup order. The host provides these.
- Other services, including mocks.
- Copying the build context.
- Command-line overrides of build values. A value changes in configuration, is tested, and is then exported; an override would allow deploying an untested build.
- Deploying, or any host-specific behaviour.

## Secrets

Exported defaults are visible in the file and in image history. Builder cannot tell which values are secret, so the command exports build arguments only, never runtime environment values, and the documentation should state that secrets must not be build arguments.

## Alternatives considered

| Alternative | Why not |
|---|---|
| Give the host the generated Compose file | Many hosts do not accept Compose, and it describes the local system, including mocks |
| Retype build values in the deploy pipeline | Two sources of truth that can drift |
| Pass values with the host's own build-argument option | Differs per host, and not every host documents one |
| A script in each project that fills in `ARG` defaults | Re-implements Builder's resolution rules outside Builder |

## Acceptance criteria

- For two mesh entries that share a source and differ only in a build argument, the two exports differ only in that default.
- An image built from an export matches the `up prod` image in files, environment, user, command and healthcheck, apart from build timestamps.
- Each failure case has a test that checks nothing was written.

## Until this exists

A project can use a small script that fills in `ARG` defaults from its Builder configuration during deployment.
