# Builder 4.0.0 fix plan: parser, closure and export defects

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans`. Implement every task yourself, in order. **Do not use subagents.** Steps use checkbox (`- [ ]`) syntax.

**Goal:** fix the defects found reviewing the 4.0.0 implementation (merge `bd45840`).

**Architecture:** all code fixes are inside `src/core/dockerfile/`. No public interface, CLI or schema changes.

**Tech Stack:** TypeScript ESM, vitest, Docker (one test file).

**Spec:** `.docs/specs_v3/feature_spec_v4.0.0.md`.

## Global Constraints

- Work on the current branch `feat/dockerfile-export`. Version stays `4.0.0`.
- Never run `pnpm test`. Run only the commands in the steps. The review left typecheck, build, the fast suite (497) and the Docker suite (10) green; do not re-check that.
- Strict types: no `any`, no new non-null `!` in `src/`.
- New test IDs must be registered in `tests/v3/requirementsCatalog.ts`.

## Findings

| # | Severity | Defect | Evidence |
|---|---|---|---|
| F1 | High | `RUN echo $((1<<2))` and `RUN cat <<< "x"` fail with `Unterminated heredoc`. Docker builds both. This breaks `up`, `check` and export, and is a regression from 3.3. | reproduced |
| F2 | High | A source ending in a line-continuation swallows the appended `FROM <target>`: export succeeds and builds the wrong stage. | reproduced with `docker build` |
| F3 | Medium | `COPY --from="build"` is not followed, so a valid Dockerfile is rejected as missing `ARG`s, and `ENV` in that stage goes unchecked. | reproduced |
| F4 | Medium | Chained global args (`ARG S=one`, `ARG BASE=${S}`, `FROM ${BASE}`) are not expanded: the closure misses the stage and supplying `S` is rejected. | reproduced |
| F5 | Medium | `--out` equal to the source Dockerfile overwrites it when the source itself carries the generated header (a committed export). The header check alone does not protect it. The plan was wrong to rely on it. | by reading `exportDockerfile.ts` |
| F6 | Low | Docs are stale or incomplete (Task 2). | read |

---

### Task 1: Fix F1–F5

**Files:**
- Modify: `src/core/dockerfile/parseDockerfile.ts` (`extractHeredocs`), `analyzeDockerfile.ts`, `assertBuildArgs.ts`, `renderExport.ts`, `exportDockerfile.ts`
- Test: `tests/v3/dockerfileParser.test.ts`, `tests/v3/exportDockerfile.test.ts`, `tests/v3/docker/exportDockerfile.test.ts`, `tests/v3/requirementsCatalog.ts`

**Decisions:**
- **F1** A heredoc starts only at the **start of a shell word** (quote-aware split; reuse `tokenizeWords`): `^\d*<<(-?)(.*)$`, where the remainder does not start with `<`. An empty remainder takes the next word as the name (Docker accepts `<< EOF`). Strip surrounding quotes from the name. `$((1<<2))`, `<<<` and `"<<EOF"` are not heredocs.
- **F2** `ParsedDockerfile` gains `readonly danglingContinuation: boolean` (the last instruction's continuation never ended). `renderExport` throws `Cannot export Dockerfile: the last instruction ends with a line continuation` when it is true, whether or not a `FROM` would be appended.
- **F3** Strip one pair of surrounding quotes from `--from=` values and from `from=` inside `--mount=`.
- **F4** Replace `collectGlobalArgDefaults(file)` with `resolveGlobalArgs(file, args): ReadonlyMap<string,string>`: walk global `ARG`s in order; a supplied value wins; otherwise expand the default with `expandFromBase` against the values so far; if expansion throws, leave the name unset (a `FROM` using it then fails). In `assertBuildArgs`, "used by a closure `FROM`" is transitive: a global `ARG` referenced by the default of a used global `ARG` is used too. Single-quoted defaults are not expanded.
- **F5** In `exportDockerfile`, before the header check, fail with `Cannot export Dockerfile: --out is the source Dockerfile` when `canonicalPath(outPath) === canonicalPath(build.dockerfile)` (`src/utils/paths.ts`; it follows symlinks).

- [ ] **Step 1: Write the failing tests.**

In `dockerfileParser.test.ts`:

```ts
it("[DKF09] treats << as a heredoc only at the start of a word",()=>{
  const count=(src:string)=>parseDockerfile(src).stages[0]!.instructions.length;
  for(const line of ['RUN echo $((1<<2))','RUN cat <<< "x"','RUN echo "<<EOF"'])expect(count(`FROM a\n${line}\nCMD ["x"]\n`),line).toBe(2);
  for(const open of ["<<EOF","<< EOF","0<<-EOF","<<'EOF'"])expect(count(`FROM a\nRUN cat ${open}\nFROM b\nEOF\nCMD ["x"]\n`),open).toBe(2);
});
it("[DKF10] follows quoted --from and mount sources",()=>{
  const src='FROM a AS one\nFROM a AS two\nFROM a AS prod\nCOPY --from="one" /a /a\nRUN --mount=type=bind,from=\'two\',target=/m true\n';
  expect(names(src,"prod")).toEqual(["one","two","prod"]);
});
it("[DKF11] expands chained global args",()=>{
  const src='ARG S=one\nARG BASE=${S}\nFROM a AS one\nFROM a AS two\nFROM ${BASE} AS prod\n';
  expect(names(src,"prod")).toEqual(["one","prod"]);
  expect(names(src,"prod",{S:"two"})).toEqual(["two","prod"]);
});
```

- `[DKF12]` in the same file, via `assertBuildArgs` on a temp file (mode `ARG`s in the stage): args `{S:"two"}` are accepted for the chained source above; an unreferenced global `ARG Z=1` supplied as `Z` still throws `/does not declare ARG Z/`.

In `exportDockerfile.test.ts`:

- `[EXP14]` source `'FROM alpine AS prod\nARG EXEC_MODE INFRA_MODE\nFROM alpine AS other\nRUN true \\\n'` through `renderExport` throws `/line continuation/`.
- `[EXP15]` put `` `${EXPORT_HEADER}\n${SRC}` `` as the project Dockerfile; exporting to `<root>/Dockerfile`, and to a symlink pointing at it, throws `/--out is the source Dockerfile/` and leaves the content byte-identical.

In `docker/exportDockerfile.test.ts`, `[EXP16]`: add one case whose Dockerfile contains `RUN echo $((1<<2))`, `ARG S=build`, `ARG BASE=${S}` and `COPY --from="build"`; build it with `docker build` from the export and assert exit 0. Remove the image in `finally`.

- [ ] **Step 2:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/dockerfileParser.test.ts tests/v3/exportDockerfile.test.ts` → the new tests FAIL.
- [ ] **Step 3:** Implement F1–F5; register `DKF09`–`DKF12` and `EXP14`–`EXP16`.
- [ ] **Step 4:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/dockerfileParser.test.ts tests/v3/exportDockerfile.test.ts tests/v3/buildModes.test.ts tests/v3/lifecycleMatrix.test.ts tests/v3/opsMatrix.test.ts && pnpm typecheck` → PASS.
- [ ] **Step 5:** `pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/exportDockerfile.test.ts` → PASS (run `pnpm test:v3:prepare` first only if it reports a missing image).
- [ ] **Step 6:** `git add src tests && git commit -m "fix: align Dockerfile parsing and export with Docker"`

---

### Task 2: Fix the documentation (F6)

**Files and exact changes:**
- `docs/getting-started/installation.md`: both `3.2.0` → `4.0.0`.
- `docs/reference/override-compose-contract.md`: add that `EXEC_MODE`/`INFRA_MODE` are reserved in `build.args` and `environment`; that `${VAR}` in `build.args` is resolved by Compose and an unset variable without a default fails; that every arg needs a matching `ARG`.
- `docs/guides/export-resolved-environment.md`: state that the export no longer contains `EXEC_MODE`/`INFRA_MODE` (build-time), replace "Builder's internal execution variables" wording accordingly, and link `../reference/dockerfile-export.md` for build export.
- `docs/reference/dockerfile-export.md`: add the two new failure conditions (F2, F5).
- `docs/migration/v3.3-to-v4.0.md`: (a) add a checklist item: a base-level `buildArgs` key used by only one target now fails the others; move it to that stage's overlay or declare the `ARG` in each target. (b) Add the missing dev-server snippet: the `dev` stage runs `RUN printf '%s\n%s\n' "$EXEC_MODE" "$INFRA_MODE" > /etc/app-mode`, and the bundler config reads that file instead of `process.env`.
- `CLAUDE.md` "Docs layout": current specs are `spec_v3.0.0.md` plus feature specs through `feature_spec_v4.0.0.md`; latest plan is `08-implement_v4.0`; remove the remark that `.docs/README.md` points at `specs_v2`.
- `CHANGELOG.md`: nothing (4.0.0 is unreleased).

- [ ] **Step 1:** Make the edits.
- [ ] **Step 2:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/documentation.test.ts` → PASS.
- [ ] **Step 3:** `git add docs CLAUDE.md && git commit -m "docs: complete 4.0.0 documentation"`. Do not push, tag or publish.
