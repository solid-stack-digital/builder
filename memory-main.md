# Session memory: Builder 4.0.0 (as of 2026-12-08)

Repo: `/home/erwin/Documents/solid-stack-digital/test/ssd-ecosystem/builder` (`@solid-stack/builder`, a CLI compiling `build.json` / `mesh.json` to Docker Compose).

## Current state

- Branch `feat/dockerfile-export`, version **4.0.0** in source. Not tagged, published or merged to `main`.
- **Uncommitted:** `tests/conformance/v3-requirements.test.ts` (expected catalog count 391 → 398).
- **Untracked:** `feature-requests/0002-export-deployable-dockerfile.md`, `.agents/skills/worktree-orchestrator/`, this file.
- Verified: `pnpm test` passed with the count fix (514/514 incl. Docker, 152 s of a 180 s budget); fast suite re-run after the fix passed (503/503). Package dry run OK; every example exports at all four stages.
- **Code is deployment ready.**

## Next steps

1. Commit the count fix (offered; user has not answered).
2. Open a PR to `main`; CI runs only there (also Node 20/22).
3. Migrate dependent projects before they bump the version (none checked). Only the user's company depends on the package.

## What was built

- Request imported anonymously from a downstream project as feature request `0002`.
- Plan: `.docs/execution_docs/08-implement_v4.0/00_PLAN.md`; review fixes: `01_FIX_PLAN.md` (both implemented).
- Spec with rationale: `.docs/specs_v3/feature_spec_v4.0.0.md`.
- Migration guide: `docs/migration/v3.3-to-v4.0.md`. Also `docs/concepts/build-and-runtime-env.md`, `docs/reference/dockerfile-export.md`.
- Code: `src/core/dockerfile/` (parser, target closure, arg checks, export), `src/core/composition/interpolateBuildArgs.ts`.

## Key decisions

- `EXEC_MODE` / `INFRA_MODE` are **build args only**; users cannot set them; `ENV` for them is rejected. `PORT` stays runtime. `dev` and `dev --full` give different images.
- Builder only passes the values. The user's Dockerfile/bundler stores them and the app loads them. No loader utility.
- Mode `ARG`s and every user build arg must be declared in a stage that goes into the target (`FROM`, `COPY --from`, `RUN --mount from=`).
- `${VAR}` in override `build.args` is resolved by Compose; unset without a default fails.
- Export commands: `builder service export dockerfile <stage> --out <path> [--full]` and `builder mesh export dockerfile <source> <stage> --out <path>`.
- Export covers the **build step only** (no runtime settings), all stages, success or nothing. Build secrets are unsupported.
- Build env = what the app is; runtime env = how and where it runs. Secrets are runtime. Runtime tuning (TTL, log level) is fine.

## User preferences for plans

- Use superpowers skills; ask questions first; all decisions made in the plan.
- No subagents. No `pnpm test` as a gate; run only affected tests; no large gates or repeated initial checks.
- Merge tasks into bigger changes, order for efficiency, very strict types, include documentation, full edge-case coverage.
- Do not write a plan until asked.
- Backwards compatibility is not required (the package is deployed, but full migration is acceptable).

## Lessons

- Adding test IDs also requires updating the hardcoded catalog count in `tests/conformance/v3-requirements.test.ts`.
- `.docs/EXECUTION_MODEL.md` sections 2–7 are historical V2.
