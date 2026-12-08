# Feature spec V4.0.0: build-time modes and Dockerfile export

Status: normative for 4.0.0.

## Decisions

**Modes**
1. `EXEC_MODE` and `INFRA_MODE` are build args only. Builder no longer puts them in `environment`. `PORT` stays runtime. Testers and ordinary modules are unchanged.
   - Rationale: modes are build-time because they select application behavior and implementations, not runtime wiring.
2. Users cannot set them: not in `buildArgs`, override `build.args`, mesh `extends`, `env`, override `environment` or dotenv. Reject; never silently override.
3. Builder only passes the values. No loader utility, no file written into images.
4. No compatibility mode. The only users migrate: version **4.0.0**.

**Build arg rules (apply to every command that compiles a main)**
5. The *target closure* is the target stage plus, transitively, every stage reached by `FROM`, `COPY --from` or `RUN --mount=...from=`.
   - Rationale: `ARG` is stage-scoped in Dockerfiles and `COPY --from` carries files only, so build args must be checked across the full closure.
6. Both modes must be declared by `ARG` inside a stage of the closure. A global (pre-`FROM`) `ARG` alone does not count.
7. Every other supplied build arg must be declared in a closure stage, or be a global `ARG` referenced by a closure stage's `FROM` line. Docker predefined args are exempt: `HTTP_PROXY`, `HTTPS_PROXY`, `FTP_PROXY`, `NO_PROXY`, `ALL_PROXY` (either case) and any `BUILDKIT_*`.
8. `ENV` naming `EXEC_MODE` or `INFRA_MODE` anywhere in the closure fails. So does `ONBUILD ARG`/`ONBUILD ENV` anywhere.
   - Rationale: `ENV` is forbidden because it persists into the image and can be overridden at container startup.
9. `${VAR}` in override `build.args` is resolved by `docker compose config`, so Compose's own rules and `.env` handling apply. An unset variable without a default fails. Other Compose interpolation (ports, `environment`, module files) is untouched.
   - Rationale: delegating interpolation to Compose guarantees compiled output and export cannot drift.

**Export**
10. Commands: `builder service export dockerfile <stage> --out <path> [--full] [-C dir]` and `builder mesh export dockerfile <source> <stage> --out <path> [-C dir]`. Service stages: `dev|prod|test|e2e`. Mesh stages: `dev|prod|e2e`. `--out` is required and resolves against the process cwd. `--full` is valid only with service `dev` (else exit 2). `--silent`/`--logfile` are rejected (exit 2).
    - Rationale: no CLI value overrides are allowed so operators deploy only what was tested; runtime settings are omitted as a separate deployment concern.
11. It builds nothing, runs no Hadolint/Conftest, needs no Docker daemon (only the Compose CLI when decision 9 applies), and adds no runtime settings.
12. Resolved values become the default of **every** matching `ARG` declaration in the file. If the target is not the last stage, append `FROM <target>`.
13. Success or nothing. Fail, writing nothing, when: an `ARG` in the closure has no value and no default (platform args and predefined args exempt); a supplied arg has no `ARG` (including predefined ones, which a file cannot express); a surviving build arg uses a Builder endpoint reference; the compiled main `build` has a key other than `context`, `dockerfile`, `target`, `args`; a value contains a newline or NUL; `--out` exists and lacks the generated header (this covers the source Dockerfile); a hand-written `<out>.dockerignore` exists (a previously generated one is replaced, or removed if the source has none).
14. Build secrets: Builder already rejects every main override `build` key except `args`/`context`. Keep that; add no secret support.
15. Output is deterministic: no timestamps, no absolute paths in the file.
