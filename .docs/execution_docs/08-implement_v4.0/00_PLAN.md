# Builder 4.0.0: build-time modes and Dockerfile export — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use `superpowers:executing-plans` and implement every task yourself, in order, in one session. **Do not use subagents**, for implementation or for review. Steps use checkbox (`- [ ]`) syntax.

**Goal:** `EXEC_MODE`/`INFRA_MODE` become build-time only, build args are strictly checked, and one service's build can be exported as a Dockerfile.

**Architecture:** One real Dockerfile parser replaces the regex scan in `checkDockerfileContract.ts` and serves both validation and export. `compileGraphComposition` stays the single chokepoint for `up`, `check`, `--dry-run` and export, and records each main's final build in `CompiledComposition.mainBuilds`. Export is a pure text transform of the source Dockerfile plus that record.

**Tech Stack:** TypeScript ESM (Node ≥ 20), commander, yaml, zod, vitest. No new dependencies.

**Spec:** this document (section "Decisions") and `feature-requests/0002-export-deployable-dockerfile.md`. Where they differ, this document wins.

## Execution rules

- Work on branch `feat/v4.0-dockerfile-export` created from `main`.
- **Never run `pnpm test`** (or `pnpm test:v3`, `pnpm check:full`). Run only the commands written in the steps.
- Do not re-verify the starting state. Each task starts from the previous task's verified end state.
- Do not re-test unchanged behavior beyond the commands listed.
- `pnpm test:v3:fast` (no Docker) is run where a change touches nearly every fixture, and only there.

## Decisions

Do not reopen these.

**Modes**
1. `EXEC_MODE` and `INFRA_MODE` are build args only. Builder no longer puts them in `environment`. `PORT` stays runtime. Testers and ordinary modules are unchanged.
2. Users cannot set them: not in `buildArgs`, override `build.args`, mesh `extends`, `env`, override `environment` or dotenv. Reject; never silently override.
3. Builder only passes the values. No loader utility, no file written into images.
4. No compatibility mode. The only users migrate: version **4.0.0**.

**Build arg rules (apply to every command that compiles a main)**
5. The *target closure* is the target stage plus, transitively, every stage reached by `FROM`, `COPY --from` or `RUN --mount=...from=`.
6. Both modes must be declared by `ARG` inside a stage of the closure. A global (pre-`FROM`) `ARG` alone does not count.
7. Every other supplied build arg must be declared in a closure stage, or be a global `ARG` referenced by a closure stage's `FROM` line. Docker predefined args are exempt: `HTTP_PROXY`, `HTTPS_PROXY`, `FTP_PROXY`, `NO_PROXY`, `ALL_PROXY` (either case) and any `BUILDKIT_*`.
8. `ENV` naming `EXEC_MODE` or `INFRA_MODE` anywhere in the closure fails. So does `ONBUILD ARG`/`ONBUILD ENV` anywhere.
9. `${VAR}` in override `build.args` is resolved by `docker compose config`, so Compose's own rules and `.env` handling apply. An unset variable without a default fails. Other Compose interpolation (ports, `environment`, module files) is untouched.

**Export**
10. Commands: `builder service export dockerfile <stage> --out <path> [--full] [-C dir]` and `builder mesh export dockerfile <source> <stage> --out <path> [-C dir]`. Service stages: `dev|prod|test|e2e`. Mesh stages: `dev|prod|e2e`. `--out` is required and resolves against the process cwd. `--full` is valid only with service `dev` (else exit 2). `--silent`/`--logfile` are rejected (exit 2).
11. It builds nothing, runs no Hadolint/Conftest, needs no Docker daemon (only the Compose CLI when decision 9 applies), and adds no runtime settings.
12. Resolved values become the default of **every** matching `ARG` declaration in the file. If the target is not the last stage, append `FROM <target>`.
13. Success or nothing. Fail, writing nothing, when: an `ARG` in the closure has no value and no default (platform args and predefined args exempt); a supplied arg has no `ARG` (including predefined ones, which a file cannot express); a surviving build arg uses a Builder endpoint reference; the compiled main `build` has a key other than `context`, `dockerfile`, `target`, `args`; a value contains a newline or NUL; `--out` exists and lacks the generated header (this covers the source Dockerfile); a hand-written `<out>.dockerignore` exists (a previously generated one is replaced, or removed if the source has none).
14. Build secrets: Builder already rejects every main override `build` key except `args`/`context`. Keep that; add no secret support.
15. Output is deterministic: no timestamps, no absolute paths in the file.

## Global Constraints

- Strict types: no `any`, no `as unknown as`, no non-null `!` in new source files; new data shapes are `readonly` interfaces; exhaustive `switch` with a `never` check.
- All user errors are `ConfigError` or `ScriptError`. All printing goes through `currentOutput()` (`pnpm check:no-console` enforces it).
- Test names carry IDs `[DKF..]`, `[MOD..]`, `[EXP..]`. Every ID must be registered in `tests/v3/requirementsCatalog.ts`, or the coverage gate fails with `unregistered executed case`.
- Fast tests must not spawn `docker`. Inject fakes.

## Review Focus

1. A `buildArgs` key declared at base level but used by only one target now fails for the others — the error must name the arg **and** the target (MOD06).
2. Heredoc bodies containing `FROM x` or `ENV INFRA_MODE=` must not be parsed as instructions (DKF04).
3. CRLF, BOM and ``# escape=` `` Dockerfiles must survive export unchanged apart from the edits (EXP07).
4. `FROM ${BASE}` naming an earlier stage must extend the closure (DKF07).
5. A hand-written file at `--out` must never be overwritten (EXP10).

---

### Task 1: Dockerfile parser and analysis

**Files:**
- Create: `src/core/dockerfile/parseDockerfile.ts`, `src/core/dockerfile/analyzeDockerfile.ts`
- Modify: `src/core/checkers/checkDockerfileContract.ts` (`assertMainDockerfileContract` uses the parser; same messages and signature)
- Test: `tests/v3/dockerfileParser.test.ts`; `tests/v3/requirementsCatalog.ts`

**Interfaces — Produces:**

```ts
// parseDockerfile.ts
export interface DockerInstruction {
  readonly keyword: string;      // upper case
  readonly value: string;        // logical line after the keyword, continuations joined
  readonly startLine: number;    // 0-based index into lines
  readonly endLine: number;      // inclusive, includes heredoc bodies
}
export interface ArgEntry { readonly name: string; readonly raw: string; readonly hasDefault: boolean }
export interface DockerStage {
  readonly index: number;
  readonly name: string | undefined;   // lower case
  readonly from: DockerInstruction;
  readonly base: string;               // as written
  readonly instructions: readonly DockerInstruction[];
}
export interface ParsedDockerfile {
  readonly lines: readonly string[];
  readonly eol: "\n" | "\r\n";
  readonly escape: "\\" | "`";
  readonly directiveLineCount: number;
  readonly globalArgs: readonly DockerInstruction[];
  readonly stages: readonly DockerStage[];
}
export function parseDockerfile(source: string): ParsedDockerfile;
export function parseArgEntries(instruction: DockerInstruction, escape: "\\" | "`"): readonly ArgEntry[];
export function parseEnvNames(instruction: DockerInstruction, escape: "\\" | "`"): readonly string[];

// analyzeDockerfile.ts
export function findStage(file: ParsedDockerfile, name: string): DockerStage | undefined;
/** Ascending stage index. `args` expands variables in FROM lines. Throws Error with a plain reason. */
export function targetClosure(file: ParsedDockerfile, target: string, args: Readonly<Record<string, string>>): readonly DockerStage[];
export function isPredefinedArg(name: string): boolean;  // decision 7 list
export function isPlatformArg(name: string): boolean;    // TARGET|BUILD + PLATFORM|OS|ARCH|VARIANT, and TARGETSTAGE
```

Parser rules: strip BOM; parser directives are the leading `# key=value` comment lines; comment and blank lines inside a continuation are skipped; `RUN`/`COPY`/`ADD` heredocs (`<<X`, `<<-X`, `<<"X"`, several per line) consume lines up to each terminator (`<<-` allows leading tabs); `ARG` accepts several `name[=value]` tokens with quotes and escapes; `ENV` accepts both `K=V K2=V2` and legacy `K V`; instructions before the first `FROM` other than `ARG` are an error.

Closure rules: a `FROM` base matches an **earlier** stage by name, case-insensitively; `$VAR`, `${VAR}`, `${VAR:-d}`, `${VAR-d}` in `FROM` expand from `args`, then global defaults, else throw; `--from=`/`from=` may be a stage name or numeric index (anything else is an external image); a `$` in `from=` throws.

- [ ] **Step 1: Write the failing tests** in `tests/v3/dockerfileParser.test.ts`:

```ts
const names=(src:string,target:string,args:Record<string,string>={})=>targetClosure(parseDockerfile(src),target,args).map(s=>s.name);
const base='FROM alpine AS build\nARG A\nFROM nginx AS prod\n';

it("[DKF01] joins continuations and skips comments inside them",()=>{
  const f=parseDockerfile('FROM alpine AS dev\nRUN echo a \\\n  # note\n\n  b\nCMD ["x"]\n');
  expect(f.stages[0]!.instructions.map(i=>i.keyword)).toEqual(["RUN","CMD"]);
  expect(f.stages[0]!.instructions[0]).toMatchObject({startLine:1,endLine:4});
  expect(f.stages[0]!.instructions[0]!.value.replace(/\s+/g," ")).toBe("echo a b");
});
it("[DKF02] honors escape directive, CRLF and BOM",()=>{
  const f=parseDockerfile('\uFEFF# escape=`\r\nFROM alpine AS dev\r\nRUN echo `\r\n b\r\n');
  expect(f).toMatchObject({escape:"`",eol:"\r\n",directiveLineCount:1});
  expect(f.stages[0]!.instructions).toHaveLength(1);
});
it("[DKF03] parses multi ARG and both ENV forms",()=>{
  const f=parseDockerfile('FROM alpine\nARG A B="x y" C=\nENV K=1 INFRA_MODE=2\nENV LEGACY some value\n'),[a,e,l]=f.stages[0]!.instructions;
  expect(parseArgEntries(a!,f.escape).map(x=>[x.name,x.hasDefault])).toEqual([["A",false],["B",true],["C",true]]);
  expect(parseEnvNames(e!,f.escape)).toEqual(["K","INFRA_MODE"]);
  expect(parseEnvNames(l!,f.escape)).toEqual(["LEGACY"]);
});
it("[DKF04] ignores heredoc bodies",()=>{
  const f=parseDockerfile('FROM alpine AS dev\nRUN <<EOF\nFROM evil\nENV INFRA_MODE=x\nEOF\nCOPY <<-"A" <<B /d/\n\tx\n\tA\ny\nB\nCMD ["x"]\n');
  expect(f.stages).toHaveLength(1);
  expect(f.stages[0]!.instructions.map(i=>i.keyword)).toEqual(["RUN","COPY","CMD"]);
});
it("[DKF05] closure follows FROM, COPY --from, RUN mount and index",()=>{
  const src='FROM alpine AS a\nFROM a AS b\nFROM alpine AS c\nFROM alpine AS d\nFROM alpine AS unused\nFROM alpine AS prod\nCOPY --from=b /x /x\nCOPY --from=2 /y /y\nRUN --mount=type=bind,from=d,target=/m true\nCOPY --from=nginx:1 /z /z\n';
  expect(names(src,"prod")).toEqual(["a","b","c","d","prod"]);
});
it("[DKF06] closure excludes unrelated stages and rejects a missing target",()=>{
  expect(names(base,"prod")).toEqual(["prod"]);
  expect(()=>names(base,"nope")).toThrow(/nope/);
});
it("[DKF07] expands FROM variables from args then global defaults",()=>{
  const src='ARG BASE=one\nFROM alpine AS one\nFROM alpine AS two\nFROM ${BASE} AS prod\n';
  expect(names(src,"prod")).toEqual(["one","prod"]);
  expect(names(src,"prod",{BASE:"two"})).toEqual(["two","prod"]);
  expect(()=>names('FROM $NOPE AS prod\n',"prod")).toThrow(/NOPE/);
});
it("[DKF08] rejects variable mount source and stray instructions",()=>{
  expect(()=>names('FROM alpine AS prod\nCOPY --from=$X /a /a\n',"prod")).toThrow(/from/);
  expect(()=>parseDockerfile('RUN true\nFROM alpine\n')).toThrow(/before the first FROM/);
});
```

- [ ] **Step 2:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/dockerfileParser.test.ts` → FAIL (modules missing).
- [ ] **Step 3:** Implement both modules, then rewrite the scanning part of `assertMainDockerfileContract` on `parseDockerfile` (parser errors become `ConfigError` with `sourceFile` = the Dockerfile). Register `DKF01`–`DKF08` in the catalog, following the existing `[id,setup,expected]` loop.
- [ ] **Step 4:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/dockerfileParser.test.ts tests/v3/lifecycleMatrix.test.ts tests/v3/opsMatrix.test.ts && pnpm typecheck` → PASS.
- [ ] **Step 5:** `git add -A src tests && git commit -m "feat: parse Dockerfiles and compute target closures"`

---

### Task 2: Build-time modes and strict build args

**Files:**
- Create: `src/core/dockerfile/assertBuildArgs.ts`, `src/core/composition/interpolateBuildArgs.ts`
- Modify: `src/core/composition/compileGraphComposition.ts`, `compileServiceComposition.ts`, `types.ts`, `src/core/mesh/compileMeshComposition.ts`
- Modify (fixtures): `tests/v3/support/fixtures.ts`, inline Dockerfiles in `tests/v3/{opsMatrix,lifecycleMatrix,specIntegration}.test.ts`, `tests/v3/docker/support.ts`, `tests/v3/docker/{buildArgs,isolatedOverlay}.test.ts`, `tests/docker-acceptance/v3-runtime/unit.py`
- Modify (examples): every main `Dockerfile` under `examples/` and `docs/examples/`
- Test: `tests/v3/buildModes.test.ts`, `tests/v3/docker/buildModes.test.ts`; catalog

**Interfaces — Consumes:** Task 1. **Produces:**

```ts
// types.ts
export interface MainBuild {
  readonly contextDir: string;                     // absolute
  readonly dockerfile: string;                     // absolute
  readonly target: ExecutionMode;
  readonly args: Readonly<Record<string, string>>; // final, resolved, NOT $-escaped
  readonly referenceArgKeys: readonly string[];    // winning keys authored with an endpoint reference
  readonly buildKeys: readonly string[];           // keys of the compiled compose `build`
}
// CompiledComposition gains: readonly mainBuilds: ReadonlyMap<NodeId, MainBuild>;

// interpolateBuildArgs.ts
export type BuildArgsByService = Readonly<Record<string, Readonly<Record<string, string>>>>;
export type ComposeInterpolator = (projectDir: string, args: BuildArgsByService) => BuildArgsByService;
export const composeInterpolator: ComposeInterpolator;
export function needsInterpolation(value: string): boolean; // an unpaired "$"

// assertBuildArgs.ts — decisions 5–8
export function assertBuildArgs(input: {
  readonly dockerfile: string; readonly target: ExecutionMode;
  readonly args: Readonly<Record<string, string>>;
  readonly stage: Environment; readonly composition: "service" | "mesh";
}): void;
```

`GraphCompileInput`, `CompileServiceCompositionOptions` and the mesh options gain `interpolate?: ComposeInterpolator` (default `composeInterpolator`).

**Implementation:**
- In `compileGraphComposition`: extend `assertNoReservedBuildArgs` to reject `EXEC_MODE_KEY`/`INFRA_MODE_KEY` with reason `Builder-owned build argument cannot be set by configuration`. Remove the two modes from `service.environment` (keep every existing env rejection). `effectiveArgs` = `{...sourceArgs,...overrideArgs,...meshArgs, EXEC_MODE, INFRA_MODE}` and is now always set on `build.args`.
- After all mains are built, call `interpolate` **once**, only with the args whose value `needsInterpolation`; skip the call when there are none. Write results back `$`→`$$` escaped. Then run `assertBuildArgs` per main and fill `mainBuilds` (`args` unescaped).
- `composeInterpolator`: `spawnSync("docker",["compose","--project-directory",dir,"-f","-","config","--format","json"])` with a document containing only `services.<key>.build = {context:".", args}`. Fail with `ScriptError` on spawn error, non-zero status, or stderr matching `/The \\?"([A-Za-z_]\w*)\\?" variable is not set/` (message: `Build argument variable "<name>" is not set and has no default`). Unescape `$$` in results.
- Error reasons (exact): `Dockerfile target "<t>" does not declare ARG <name>`; `Dockerfile must not set <name> with ENV`; `Dockerfile must not use ONBUILD ARG or ONBUILD ENV`.

**Fixtures:**
- `fixtures.ts`: export `basicDockerfile(args: readonly string[] = FIXTURE_BUILD_ARGS): string`, the current content with `ARG EXEC_MODE`, `ARG INFRA_MODE` and one `ARG` per name in the `dev` stage; `writeBasic` uses it. `FIXTURE_BUILD_ARGS` is a `readonly string[]` of every user build-arg name the existing fast tests supply: run `tests/v3/buildArgs.test.ts` and add each name the new error reports until it passes.
- Inline test Dockerfiles that must compile: add the two mode `ARG`s to the first stage. Assertions that read `environment.EXEC_MODE`/`INFRA_MODE` move to `build.args`.
- Examples: add both `ARG`s as late as possible (after dependency install) in `dev`, `test` and the stage that produces prod's artifacts. For `examples/fullstack/services/gateway`, `prod` copies from `builder`, so `dev`, `test`, `builder` suffice. `docs/examples/*`: in the `dev` stage (others inherit).
- Docker: `support.ts` Dockerfile gets both `ARG`s and `RUN printf '%s %s' "$EXEC_MODE" "$INFRA_MODE" > /tmp/build-mode` in `dev`. `unit.py` replaces its env check with `if Path("/tmp/build-mode").read_text() != "test isolated": raise SystemExit(11)`. `isolatedOverlay` asserts `compose("exec","-T","main","cat","/tmp/build-mode").stdout` is `"dev isolated"`. `docker/buildArgs.test.ts` Dockerfile gets the two `ARG`s.

- [ ] **Step 1: Write the failing tests** in `tests/v3/buildModes.test.ts`. Helpers: `args(root,stage,full?)` returns `compileServiceComposition(...,{validationMode:true,full}).compose.services.main.build.args`; `put(root,dockerfile)` overwrites the Dockerfile; `fail(root,stage)` is `()=>args(root,stage)`.

```ts
const modes=(execMode:string,infraMode:string)=>({EXEC_MODE:execMode,INFRA_MODE:infraMode});
it("[MOD01] passes modes as build args for every workflow",()=>{
  const root=writeBasic();
  expect(args(root,"dev")).toEqual(modes("dev","isolated"));
  expect(args(root,"dev",true)).toEqual(modes("dev","integrated"));
  expect(args(root,"test")).toEqual(modes("test","isolated"));
  expect(args(root,"prod")).toEqual(modes("prod","integrated"));
  expect(args(root,"e2e")).toEqual(modes("prod","integrated"));
});
it("[MOD02] keeps modes out of runtime environment and keeps PORT",()=>{
  const env=compileServiceComposition("prod",writeBasic(),{validationMode:true}).compose.services.main!.environment;
  expect(env).not.toHaveProperty("EXEC_MODE");expect(env).not.toHaveProperty("INFRA_MODE");expect(env).toHaveProperty("PORT","3100");
});
```
- `[MOD03]` `it.each(["EXEC_MODE","INFRA_MODE"])`: set in base `buildArgs`, a stage overlay, override `build.args` (map and list form) and mesh `extends.main.buildArgs`; each throws `/Builder-owned build argument/`.
- `[MOD04]` Dockerfile declaring only one mode, or both only before the first `FROM`, throws `/does not declare ARG INFRA_MODE|EXEC_MODE/`.
- `[MOD05]` modes declared only in a `build` stage reached by `COPY --from` compile for prod; declared only in `dev` with prod `FROM alpine` fail for prod.
- `[MOD06]` base `buildArgs:{ONLY_PROD:"x"}` with `ARG ONLY_PROD` only in the prod closure: prod compiles; dev throws a message containing `"dev"` and `ONLY_PROD`.
- `[MOD07]` a global `ARG NODE=22` used by `FROM node:${NODE}` accepts `buildArgs.NODE`; an unused global `ARG` is rejected; `HTTP_PROXY` and `BUILDKIT_INLINE_CACHE` need no `ARG`.
- `[MOD08]` `ENV INFRA_MODE=x`, legacy `ENV EXEC_MODE x` and `ENV A=1 INFRA_MODE=$INFRA_MODE` in the closure throw `/with ENV/`; the same line in a stage outside the closure compiles; `ONBUILD ARG X` throws.
- `[MOD09]` override `build.args.V: ${V}` with a fake interpolator: it receives only that arg, `build.args.V` is the `$`-escaped result and `mainBuilds.get(nodeId(undefined,"main"))!.args.V` is the raw result (`"a$b"` → `"a$$b"` / `"a$b"`).
- `[MOD10]` with no unpaired `$` (including a JSON `buildArgs` value `"a$b"`) a throwing fake interpolator is never called.
- `[MOD11]` `mainBuilds` records `target`, absolute `contextDir`/`dockerfile`, `referenceArgKeys:["URL"]` for `URL:"${main.endpoints.http.network_url}"`, and omits a referenced key that an override replaced with a literal; a mesh compile has one entry per source.
- `[MOD12]` `compileApplicationEnv("prod",root,{validationMode:true},fake)` output has no mode keys (fake resolver echoes the compiled environment, as `[CLI08]` does).

`tests/v3/docker/buildModes.test.ts`, `[MOD13]`: fixture override `build.args.FLAVOR: ${BUILDER_T_FLAVOR}` (Dockerfile declares `ARG FLAVOR`); with the variable unset `compileServiceComposition` throws `/BUILDER_T_FLAVOR.*not set/`; set to `x$y` the resolved arg is `x$y`; with `${BUILDER_T_FLAVOR:-dflt}` and unset it is `dflt`. Restore `process.env` in `finally`.

- [ ] **Step 2:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/buildModes.test.ts` → FAIL.
- [ ] **Step 3:** Implement, update fixtures and examples as above, register `MOD01`–`MOD13`.
- [ ] **Step 4:** `pnpm test:v3:fast && pnpm typecheck` → PASS (this change touches nearly every fixture).
- [ ] **Step 5:** `pnpm test:v3:prepare && pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/buildModes.test.ts tests/v3/docker/buildArgs.test.ts tests/v3/docker/isolatedOverlay.test.ts tests/v3/docker/standalone.test.ts` → PASS.
- [ ] **Step 6:** `git add -A src tests examples docs/examples && git commit -m "feat!: pass EXEC_MODE and INFRA_MODE at build time and check build args"`

---

### Task 3: Dockerfile export

**Files:**
- Create: `src/core/dockerfile/renderExport.ts`, `src/core/dockerfile/exportDockerfile.ts`, `src/commands/service/commands/export/dockerfile.ts`, `src/commands/mesh/commands/export/{command,handler}.ts`
- Modify: `src/commands/service/commands/export/command.ts`, `src/commands/service/command.ts`, `src/commands/mesh/command.ts`, `src/cli.ts`
- Test: `tests/v3/exportDockerfile.test.ts`, `tests/v3/docker/exportDockerfile.test.ts`; catalog

**Interfaces — Consumes:** `parseDockerfile`, `targetClosure`, `MainBuild`. **Produces:**

```ts
export const EXPORT_HEADER = "# Generated by builder export dockerfile. Do not edit.";
/** Pure. Throws ScriptError for every decision-13 content failure. */
export function renderExport(source: string, build: MainBuild): string;

export type ExportRequest =
  | { readonly composition: "service"; readonly stage: Environment; readonly full: boolean }
  | { readonly composition: "mesh"; readonly stage: MeshConfigStage; readonly source: string };
export interface ExportResult { readonly dockerfile: string; readonly context: string; readonly dockerignore: string | undefined }
export function exportDockerfile(request: ExportRequest, options: {
  readonly projectDir: string; readonly out: string; readonly interpolate?: ComposeInterpolator;
}): ExportResult;
```

**Implementation:**
- `renderExport`: check `buildKeys` and `referenceArgKeys`; compute the closure; every supplied arg must appear in some `ARG` (decision 13); every `ARG` in a closure stage must get a value from: supplied, own default, a global default of the same name, or an earlier valued declaration in the same stage or a `FROM` ancestor. Rewrite only `ARG` instructions containing a supplied name: replace their line range with one `ARG` line, supplied entries as `name="value"` (prefix `\`, `"`, `$` with the file's escape char), others kept as their `raw`. Insert `EXPORT_HEADER` after `directiveLineCount` lines. If the target stage is not last, append `FROM <target>`. Keep `eol` and the trailing newline.
- `exportDockerfile`: compile with `validationMode:true`; mesh picks `nodeId(source,"main")`, unknown source fails listing the available names. Validate **all** failures (render, `--out`, dockerignore) before writing. `--out` must not be a directory; if it exists its content must contain `EXPORT_HEADER` as a line. Create parent dirs; write each file via temp file + `renameSync`. Copy `<contextDir>/Dockerfile.dockerignore` to `<out>.dockerignore` with the header prepended; a stale `<out>.dockerignore` bearing the header is deleted when the source has none, any other fails.
- Handlers print exactly two lines via `currentOutput().log`: `context: <contextDir relative to projectDir, or ".">` and `dockerfile: <absolute out>`.
- CLI: `.addArgument(new Argument("<stage>").choices([...]))`, `.requiredOption("--out <path>")`, `-C, --project-dir`, service only `--full`. `--full` with a non-`dev` stage throws `ScriptError("--full is only valid with the dev stage",{exitCode:2})`.
- `cli.ts` `assertOutputFlagCombination`: `action.name()==="dockerfile" && action.parent?.name()==="export"` → `--silent and --logfile cannot be used with export dockerfile`, exit 2.
- Both group `preAction` hooks return early for `export dockerfile` (no daemon check).

- [ ] **Step 1: Write the failing tests** in `tests/v3/exportDockerfile.test.ts`. Use `runCli(["node","builder",...])` for command behavior and `exportDockerfile` / `renderExport` directly for content. Every failure test asserts `fs.existsSync(out)===false`.

```ts
const SRC='# syntax=docker/dockerfile:1\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE APP="x"\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n';
it("[EXP01] fills defaults, adds the header after directives, keeps everything else",()=>{
  const b=basicBuild();b.services.main.buildArgs={APP:"beta"};const root=writeBasic(b);put(root,SRC);
  const out=path.join(root,"out/Dockerfile");exportDockerfile({composition:"service",stage:"prod",full:false},{projectDir:root,out});
  expect(fs.readFileSync(out,"utf8")).toBe(SRC
    .replace("# syntax=docker/dockerfile:1\n",`# syntax=docker/dockerfile:1\n${EXPORT_HEADER}\n`)
    .replace("ARG EXEC_MODE\n",'ARG EXEC_MODE="prod"\n')
    .replace('ARG INFRA_MODE APP="x"','ARG INFRA_MODE="integrated" APP="beta"'));
});
```
- `[EXP02]` non-last target (`dev`) appends `FROM dev\n`; `prod` (last) appends nothing; `--full` yields `INFRA_MODE="integrated"` for dev; `test` and `e2e` yield `test isolated` and `prod integrated`.
- `[EXP03]` every redeclaration, including global and later stages, gets the same default.
- `[EXP04]` values `a"b`, `c$d`, `e\f`, `` (empty) render as `"a\"b"`, `"c\$d"`, `"e\\f"`, `""`; a newline value fails.
- `[EXP05]` closure `ARG REQUIRED` without value fails naming it; passes with a global default, an inherited valued declaration, or `ARG TARGETPLATFORM`/`ARG HTTP_PROXY`; an unvalued `ARG` outside the closure passes.
- `[EXP06]` endpoint-referencing build arg fails; supplied `HTTP_PROXY` without `ARG` fails; `renderExport` with `buildKeys:["context","secrets"]` fails.
- `[EXP07]` CRLF + BOM + ``# escape=` `` source with a heredoc and a continued `ARG` keeps CRLF and the heredoc body; escaping uses a backtick.
- `[EXP08]` two exports of the same inputs are byte-identical and contain no absolute path.
- `[EXP09]` two mesh sources with the same `source` directory differing only in `extends.main.buildArgs.APP` produce files differing only on that line; unknown source fails listing names.
- `[EXP10]` existing hand-written `--out`, `--out` = source Dockerfile and `--out` = a directory fail and leave content unchanged; an earlier export is overwritten.
- `[EXP11]` `Dockerfile.dockerignore` is copied next to `--out`; a stale generated one is removed when the source has none; a hand-written one fails.
- `[EXP12]` CLI: missing `--out`, mesh stage `test`, `--full` with `prod` (exit 2), `--silent` and `--logfile` (exit 2) all reject; success logs the `context:` and `dockerfile:` lines for service and mesh (mesh context is the source dir).

`tests/v3/docker/exportDockerfile.test.ts`, `[EXP13]`: dockerFixture whose Dockerfile has a `build` stage (`ARG EXEC_MODE`, `ARG INFRA_MODE`, `ARG APP`, `RUN printf '%s %s %s' "$EXEC_MODE" "$INFRA_MODE" "$APP" > /tmp/out`) and `FROM <image> AS prod` doing `COPY --from=build /tmp/out /tmp/out` with `USER`, `CMD`, `HEALTHCHECK`; `APP` is `'a $b "c"'`. Build once through the compiled Compose file and once with `docker build -f <export> <contextDir>`. Assert `/tmp/out` is identical (`docker run --rm <img> cat /tmp/out`) and `inspect` of `.Config.Env`, `.Config.Cmd`, `.Config.Entrypoint`, `.Config.User`, `.Config.WorkingDir`, `.Config.Healthcheck` are equal. Remove both images in `finally`.

- [ ] **Step 2:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/exportDockerfile.test.ts` → FAIL.
- [ ] **Step 3:** Implement; register `EXP01`–`EXP13`.
- [ ] **Step 4:** `pnpm exec vitest run --config vitest.v3.config.ts tests/v3/exportDockerfile.test.ts tests/v3/outputCli.test.ts tests/v3/publicApiMatrix.test.ts && pnpm typecheck` → PASS. If `CLI01` reports a missing `dist/bin.js`, run `pnpm build` first.
- [ ] **Step 5:** `pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/exportDockerfile.test.ts` → PASS.
- [ ] **Step 6:** `git add -A src tests && git commit -m "feat: export a service build as a Dockerfile"`

---

### Task 4: Documentation and 4.0.0 release

**Files:**
- Create: `docs/concepts/build-and-runtime-env.md`, `docs/reference/dockerfile-export.md`, `docs/migration/v3.3-to-v4.0.md`, `.docs/specs_v3/feature_spec_v4.0.0.md`
- Modify: `package.json`, `README.md`, `CHANGELOG.md`, `CLAUDE.md`, `.docs/README.md`, `.docs/EXECUTION_MODEL.md`, `docs/README.md`, `docs/getting-started/installation.md`, `docs/reference/{cli,build-json,dockerfile-contract,environment-precedence,override-compose-contract,stage-matrix}.md`, `docs/concepts/environment.md`, `docs/guides/export-resolved-environment.md`, `tests/v3/support/docsManifest.ts`, `tests/v3/{documentation,repositoryContract}.test.ts` (version `4.0.0`)

- [ ] **Step 1:** `docs/concepts/build-and-runtime-env.md` — publish this text:

> **Build env** decides **what the app is**. It is fixed into the image; changing it means building a new one. **Runtime env** decides **how and where that app runs**. It is supplied at startup; changing it needs only a restart.
>
> Ask in order and stop at the first "yes".
>
> | # | Question | Put it in | Examples |
> |---|---|---|---|
> | 1 | Is it a secret? | Runtime | database password, API key |
> | 2 | Is it needed to produce the image? | Build | base path, app variant, values inlined into browser code |
> | 3 | Does it swap which implementation the app uses? | Build | `INFRA_MODE`, `EXEC_MODE` |
> | 4 | Would a wrong value in production make a different, unsafe app? | Build | fake login, test endpoints |
> | 5 | Anything else | Runtime | `DATABASE_URL`, `PORT`, `CACHE_TTL`, `LOG_LEVEL` |
>
> In short: if changing it should require testing a new app, it is build env.

Add: validate runtime values at startup; browser apps have no runtime env (use a relative `/api` path or fetch config on load).

- [ ] **Step 2:** `docs/migration/v3.3-to-v4.0.md`: the changes in decisions 1, 2, 6–9 as an action checklist, then how to keep the modes, one snippet each: server app (`RUN` writes a file outside the source tree, one module reads it, missing file crashes), bundled frontend (bundler `define`; a dev server reads the file because `ARG`s are gone at container start), compiled binary (compiler flag). State that an `ARG` does not cross `COPY --from`, that `ENV` is forbidden because it can be overridden, and that Builder writes nothing into images.
- [ ] **Step 3:** `docs/reference/dockerfile-export.md`: decisions 10–13 and 15, the promise (same context and platform give the same image, apart from timestamps and labels; unpinned bases and downloads can still differ), runtime settings are the operator's job, add exported files to `.dockerignore`, shell-resolved values are written into the file.
- [ ] **Step 4:** Update the other public pages so none says Builder sets the modes at runtime. In `build-json.md` replace the advice to "use build secrets" with: Builder passes no build secrets to main; never put secrets in build args. Add the new commands to `cli.md`. Register the three new pages in `docsManifest.ts` and link them from `docs/README.md` and `README.md`. Set version `4.0.0` everywhere the version is asserted or stated; add the `4.0.0` CHANGELOG entry (Breaking / Added).
- [ ] **Step 5:** Internal docs. `feature_spec_v4.0.0.md`: copy "Decisions" and add one line of rationale for: modes are build-time (behavior, not wiring); no `ENV` (overridable); closure rule (`ARG` is stage-scoped, `COPY --from` carries files only); Compose does interpolation (cannot drift); no runtime settings in export (separate concern); no CLI value overrides (deploy only what was tested). `EXECUTION_MODEL.md`: rewrite section 1 for build-time modes and mark sections 2–7 as historical V2. `CLAUDE.md` and `.docs/README.md`: version 4.0.0, current specs under `specs_v3/`, latest plan `08-implement_v4.0`, export command, `src/core/dockerfile/`.
- [ ] **Step 6:** Release verification:
`pnpm build && pnpm test:v3:fast && pnpm check:v3-no-legacy && pnpm check:no-console && pnpm typecheck && node dist/bin.js --version && node dist/bin.js service export dockerfile prod --out "$(mktemp -d)/Dockerfile" -C docs/examples/docs-service`
Expected: all pass, version `4.0.0`, and the export prints `context: .`.
Docker files not run in Tasks 2–3 exercise the changed fixtures: `pnpm exec vitest run --config vitest.v3-docker.config.ts tests/v3/docker/mesh.test.ts tests/v3/docker/failure.test.ts tests/v3/docker/outputModes.test.ts` → PASS.
- [ ] **Step 7:** `git add -A && git commit -m "docs: document 4.0.0 and release"`. Report: downstream projects must follow the migration page before upgrading. Do not push, tag or publish.
