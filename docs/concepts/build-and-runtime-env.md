# Build and Runtime Environment

**Build env** decides **what the app is**. It is fixed into the image; changing it means building a new one. **Runtime env** decides **how and where that app runs**. It is supplied at startup; changing it needs only a restart.

Ask in order and stop at the first "yes".

| # | Question | Put it in | Examples |
|---|---|---|---|
| 1 | Is it a secret? | Runtime | database password, API key |
| 2 | Is it needed to produce the image? | Build | base path, app variant, values inlined into browser code |
| 3 | Does it swap which implementation the app uses? | Build | `INFRA_MODE`, `EXEC_MODE` |
| 4 | Would a wrong value in production make a different, unsafe app? | Build | fake login, test endpoints |
| 5 | Anything else | Runtime | `DATABASE_URL`, `PORT`, `CACHE_TTL`, `LOG_LEVEL` |

In short: if changing it should require testing a new app, it is build env.

## Practical Rules

- Validate runtime environment values at startup so missing or malformed configuration fails fast.
- Browser apps have no runtime environment in the container: use a relative `/api` path or fetch runtime config from the server on load.
- Builder 5.0.0 mechanically rejects any user-supplied runtime `env` key (`build.json`, `mesh.json`, override `environment`, Compose `environment`, `.env.*`, Compose `env_file`) that matches a Dockerfile `ARG` in the active target closure (`closureArgNames ∪ globalFromVarNames`). Predefined proxy/`BUILDKIT_*` args, platform args, and Builder-injected `PORT` on `main` are exempt. Image-only, remote-context, and `dockerfile_inline` builds are skipped.
