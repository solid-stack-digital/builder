import fs from "node:fs";
import path from "node:path";

export interface V3Case {
  id:string; title:string; specSections:string[]; invariantIds:number[]; decisionIds?:string[];
  layer:"U"|"I"|"W"|"D"; fixture:string; setup:string; action:string; expected:string; testFile:string;
}
export interface CaseResult { id:string; status:"passed"|"failed"|"skipped" }
const planRoot=path.resolve(".docs/execution_docs/04-implement_v3");
const files=["06_TEST_CONFIGURATION_AND_GRAPH.md","07_TEST_COMPOSE_AND_ENVIRONMENT.md","08_TEST_EXECUTION_AND_ACCEPTANCE.md"];
const casePattern=/^\| ([A-Z]{2,5}\d{2}) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|/gm;
const testRoots=[path.resolve("tests/v3"),path.resolve("tests/conformance")];
function allFiles(dir:string):string[]{return fs.readdirSync(dir,{withFileTypes:true}).flatMap(item=>item.isDirectory()?allFiles(path.join(dir,item.name)):item.name.endsWith(".test.ts")?[path.join(dir,item.name)]:[]);}
function expandIds(value:string):string[]{const output:string[]=[];for(const part of value.split(/[,\s]+/)){const range=/^([A-Z]{2,5})(\d{2})[–-]([A-Z]{2,5})?(\d{2})$/.exec(part);if(range){const prefix=range[1]!;if(range[3]&&range[3]!==prefix)continue;for(let n=Number(range[2]);n<=Number(range[4]);n++)output.push(`${prefix}${String(n).padStart(2,"0")}`);}else if(/^[A-Z]{2,5}\d{2}$/.test(part))output.push(part);}return output;}
function sourceIndex():Map<string,string>{const map=new Map<string,string>();for(const root of testRoots)for(const file of fs.existsSync(root)?allFiles(root):[]){const source=fs.readFileSync(file,"utf8");for(const match of source.matchAll(/\[([A-Z]{2,5}\d{2})\]/g))if(!map.has(match[1]!))map.set(match[1]!,path.relative(process.cwd(),file));}return map;}
export function buildV3Catalog():V3Case[]{
  const descriptions=new Map<string,{setup:string;expected:string;action:string}>();
  for(const file of files){const source=fs.readFileSync(path.join(planRoot,file),"utf8");for(const match of source.matchAll(casePattern)){if(descriptions.has(match[1]!))throw new Error(`Duplicate V3 catalog ID ${match[1]}`);descriptions.set(match[1]!,{setup:match[2]!.trim(),expected:match[3]!.trim(),action:match[4]!.trim()});}}
  for(const id of ["DOC01","DOC02","DOC03"])descriptions.set(id,{setup:`Real Docker acceptance batch ${id}`,action:"Run Builder against the prepared local fixture image and inspect owned resources",expected:"Batch passes and all owned resources are removed"});
  for(const [id,setup,expected] of [
    ["FIX01","Healthcheck command contains None","Dockerfile contract accepts an enabled healthcheck"],
    ["FIX02","Unrelated Dockerfile stage runs a background command","Dev foreground check inspects only dev stage lineage"],
    ["FIX03","Mesh publish selector is invalid","Diagnostic identifies mesh.json and the publish path"],
    ["FIX04","Mesh requisite target is invalid","Diagnostic displays the authored target without compiler prefix"],
    ["FIX05","Dormant ordinary service owner differs from primary endpoint","Isolated dev rejects the mismatch at build.json service path"],
  ])descriptions.set(id!,{setup:setup!,action:"Compile the focused V3 regression fixture",expected:expected!});
  for(const [id,setup,expected] of [
    ["ENV21","Escaped quotes in double-quoted dotenv values","Value retains its quoted content"],
    ["ENV22","Colon-separated Builder-owned dotenv key","Compilation rejects the key"],
    ["LIF23","Platform flags on Dockerfile FROM instructions","Required stage aliases resolve"],
    ["LIF24","Compose lifecycle cycle","Diagnostic names services.depends_on"],
    ["CLI11","Application environment requests a live port","Export uses the cached available port"],
    ["CMP25","Ordinary service owner mismatch in JSON or mesh overlay","Diagnostic identifies the declaring JSON file"],
  ])descriptions.set(id!,{setup:setup!,action:"Run the focused V3 regression fixture",expected:expected!});
  for(const [id,setup,expected] of [
    ["LIF25","String-form NONE healthcheck","Required health rejects the disabled command"],
    ["MSH16","Mesh source is introduced by a stage overlay","Policy checks its Dockerfile once"],
    ["MSH17","Stage-added mesh source escapes the project","Diagnostic identifies the overlay source path"],
    ["PUB21","Overlay publication selector is invalid","Diagnostic identifies the overlay publish path"],
    ["CMP26","Materialized Compose build uses a service context","Compilation rejects the hidden build dependency"],
  ])descriptions.set(id!,{setup:setup!,action:"Run the focused V3 regression fixture",expected:expected!});
  for(const [id,setup,expected] of [
    ["TST08","Tester overlay supplies a bad field","Diagnostic identifies the declaring overlay"],
    ["CMP27","Ordinary endpoint owner is absent from Compose","Diagnostic identifies its JSON declaration"],
    ["CMP28","Main override or tester mounts host root","Compilation rejects the bind mount"],
    ["LIF27","Lowercase array healthcheck command","Healthcheck is recognized as enabled"],
    ["PUB22","Publication selects a nonexistent endpoint","Diagnostic distinguishes missing endpoint from missing publicPort"],
  ])descriptions.set(id!,{setup:setup!,action:"Run the focused V3 regression fixture",expected:expected!});
  for(const [id,setup,expected] of [
    ["STG08","Stage-introduced service lacks an owner","Diagnostic identifies the declaring stage"],
    ["MSH18","Mesh-authored main override is missing","Diagnostic names the mesh field once"],
    ["CMP29","Referenced Compose file is missing","Diagnostic identifies the declaring build.json"],
    ["LIF28","Exec-form dev command backgrounds its process","Dockerfile contract rejects the command"],
    ["CHK05","Declared YAML file is missing","Diagnostic uses the canonical build.json path"],
  ])descriptions.set(id!,{setup:setup!,action:"Run the focused V3 regression fixture",expected:expected!});
  const buildArgCases=[
    "Base main build args compile","Build stages accept args","Mesh base accepts args","Mesh stages accept args",
    "Ordinary service rejects args","Tester rejects args","Mesh ordinary extends rejects args","Values require strings",
    "Empty strings survive","Stage keys merge with origins","E2E inherits prod args","Standalone override precedence",
    "Mesh source and extends precedence","Global E2E precedence","Mesh beats source override","Dotenv isolation",
    "Self endpoint reference","Requisite endpoint reference","Missing requisite reference","Pruned target reference",
    "Shadowed invalid reference","Surviving invalid reference","Reserved Builder key","Compose build args output","Docker build ingests args"
  ];
  buildArgCases.forEach((setup,index)=>{const id=`BAR${String(index+1).padStart(2,"0")}`;descriptions.set(id,{setup,action:"Run V3.1 build argument acceptance case",expected:"Build argument behavior matches the V3.1 feature specification"});});
  const outputModeCases:Array<[string,string]>=[
    ["OUT01","Log file name is <ms>-<pid>-<command>.log"],["OUT02","Logfile directory is created and a file path is rejected"],
    ["OUT03","Log file is private and ANSI-free"],["OUT04","Silent mode prints only the result"],
    ["OUT05","Silent failure is one line on stderr"],["OUT06","Logfile mode streams to file and reports the path"],
    ["OUT07","Normal mode delegates to console and has no result line"],["OUT08","Piped child output reaches the file in order; late writes ignored"],
    ["OUT09","runCompose takes stdio from the active output"],["OUT10","teardownCompose honors output mode and its silent flag"],
    ["OUT11","runStep sends captured output through Output"],["OUT12","prune and log followers follow the output mode"],
    ["OUT13","Export env rejects output flags"],["OUT14","Dry-run debug rejects output flags"],["OUT15","Help and version win over output flags"],
    ["OUT16","Silent dry-run prints only success"],["OUT17","Non-zero exit becomes a failure line"],["OUT18","Logfile captures the run and resolves relative to cwd"],
    ["OUT19","Output flags are accepted before and after the subcommand"],
    ["OUT20","Quiet attached run waits, reports running, follows logs; Ctrl-C is success"],["OUT21","Quiet attached startup failure tears down; normal and detached unchanged"],
    ["OUT22","Finite tester streams runner logs live, then dumps other members"],["OUT23","Unit runs with local modules stream main live"],
    ["OUT24","Builder sources write only through the output layer"],
    ["OUT25","Public API exposes scoped output"],["OUT26","Logfile captures real build and container output from a Docker run"],
  ];
  for(const [id,setup] of outputModeCases)descriptions.set(id,{setup,action:"Run V3.3 output mode acceptance case",expected:"Output mode behavior matches the V3.3 feature specification"});
  const isolatedOverlayCases=[
    "Dev and test accept isolated overlay","Prod and e2e reject isolated overlay","Isolated overlay rejects tester","Isolated overlay rejects nesting and unknown keys",
    "Integrated resolution ignores block","Isolated resolution merges block last","Isolated dev starts block module","Block reference resolves",
    "Dev full ignores block","Prod and e2e ignore block","Base main edges stay dropped","Block-only module declaration",
    "Activated module edges followed","Stage-specific blocks","No-block output unchanged","Block override-compose selection",
    "Block reference diagnostic","Block unknown requisite removal","Mesh global runs ignore block","Mesh Phase 1 applies source block",
    "Unit runner with local modules","Check compiles blocks","Docker isolated dev with local module","Docker unit with local module","Docker unit exit propagation"
  ];
  isolatedOverlayCases.forEach((setup,index)=>{const id=`ISO${String(index+1).padStart(2,"0")}`;descriptions.set(id,{setup,action:"Run V3.2 isolated infra-mode overlay acceptance case",expected:"Isolated overlay behavior matches the V3.2 feature specification"});});
  for(const [id,setup,expected] of [
    ["DKF01","Multiline instruction with comments and blank lines","Parser joins continuations and skips comments"],
    ["DKF02","BOM, CRLF and backtick escape directive","Parser detects escape, CRLF and directiveLineCount"],
    ["DKF03","Multi-token ARG and both ENV forms","Parser extracts ARG entries and ENV names"],
    ["DKF04","RUN/COPY heredocs containing FROM and ENV","Parser ignores heredoc bodies"],
    ["DKF05","Stages linked by FROM, COPY --from, RUN --mount and index","Closure returns transitive dependencies in order"],
    ["DKF06","Unrelated stage and missing target","Closure excludes unrelated stages and rejects missing target"],
    ["DKF07","FROM referencing build arg or global ARG default","Closure expands FROM variables"],
    ["DKF08","Variable --from and instruction before first FROM","Parser and closure reject invalid forms"],
    ["DKF09","<< inside arithmetic, here-string or quotes vs heredoc words","Parser treats << as a heredoc only at the start of a word"],
    ["DKF10","Quoted --from and mount from= stage references","Closure follows quoted stage references"],
    ["DKF11","Chained global ARGs in FROM","Closure expands chained global ARGs"],
    ["DKF12","Transitive global ARGs used in FROM vs unreferenced globals","Transitive global ARGs are accepted and unreferenced globals fail"],
  ])descriptions.set(id!,{setup:setup!,action:"Parse Dockerfile and compute target closure",expected:expected!});
  for(const [id,setup,expected] of [
    ["MOD01","Every workflow stage (dev, dev --full, test, prod, e2e)","EXEC_MODE and INFRA_MODE are passed as build args"],
    ["MOD02","Compiled main service environment","EXEC_MODE and INFRA_MODE are absent while PORT remains"],
    ["MOD03","User sets EXEC_MODE or INFRA_MODE in buildArgs, override or mesh","Compilation rejects the Builder-owned build argument"],
    ["MOD04","Dockerfile omits a mode ARG or declares it only globally","Compilation rejects the missing stage ARG"],
    ["MOD05","Mode ARGs declared in closure vs outside closure","Closure stages satisfy mode ARGs; unrelated stages do not"],
    ["MOD06","Base buildArgs key used only in one target closure","Other targets fail naming both the target and the arg"],
    ["MOD07","Global ARG used in FROM and predefined args vs unused global ARG","Used FROM arg and predefined args pass; unused global ARG fails"],
    ["MOD08","ENV setting mode keys in closure and ONBUILD ARG/ENV","Closure ENV and any ONBUILD ARG/ENV fail; outside ENV passes"],
    ["MOD09","Override build.args containing Compose variable reference","Interpolator runs once, Compose gets $$ escaped, mainBuilds gets raw"],
    ["MOD10","No override build arg has an unpaired $","Interpolator is not invoked"],
    ["MOD11","Main build with endpoint reference and mesh sources","mainBuilds records target, paths, referenceArgKeys and mesh entries"],
    ["MOD12","compileApplicationEnv output","Application environment contains no mode keys"],
    ["MOD13","Real Compose interpolation of override build.args","Unset variable fails; set and default values resolve"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify build-time modes and strict build args",expected:expected!});
  for(const [id,setup,expected] of [
    ["EXP01","Dockerfile with directives and ARG defaults","Export inserts header after directives and fills resolved defaults"],
    ["EXP02","Non-last target vs last target and --full/test/e2e","Non-last target appends FROM <target>; modes match workflow"],
    ["EXP03","ARG redeclared globally and across stages","Every matching ARG declaration gets the resolved default"],
    ["EXP04","Build arg values with quotes, dollars, backslashes, empty, newline","Special characters are escaped; newline fails"],
    ["EXP05","Unvalued closure ARG vs global/inherited/platform/predefined/outside","Missing value fails; valid defaults and exemptions pass"],
    ["EXP06","Endpoint-referencing arg, supplied HTTP_PROXY without ARG, extra buildKeys","Export rejects with ScriptError and writes nothing"],
    ["EXP07","CRLF, BOM, backtick escape, heredoc and multiline ARG","Formatting and heredoc survive; escaping uses backtick"],
    ["EXP08","Repeated exports of the same project","Output is byte-identical and free of absolute paths"],
    ["EXP09","Mesh sources sharing one directory with different buildArgs","Each exports independently; unknown source lists names"],
    ["EXP10","Hand-written --out, source Dockerfile, directory, prior export","Hand-written and dir fail untouched; prior export is overwritten"],
    ["EXP11","Dockerfile.dockerignore present, removed, or hand-written at target","Copied with header, stale removed, hand-written fails"],
    ["EXP12","CLI flags, missing --out, invalid stage/--full/--silent/--logfile","Invalid flags exit 2; success prints context and dockerfile lines"],
    ["EXP13","Real Docker build equivalence between Compose and exported Dockerfile","Built image output and Config match Compose build"],
    ["EXP14","Source ending with a line continuation","Export fails with line continuation error"],
    ["EXP15","--out pointing to source Dockerfile (or symlink) with export header","Export refuses to overwrite source Dockerfile"],
    ["EXP16","Real Docker build of exported Dockerfile with << shift, chained global ARGs, quoted COPY --from","Docker build succeeds"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify Dockerfile export",expected:expected!});
  for(const [id,setup,expected] of [
    ["CLN01","Compile dev, prod, test, e2e compositions with shorthand and object builds plus external resources","Owned and lifecycle labels appear on services, build.labels, and non-external resources"],
    ["CLN02","Compile prod composition and run export dockerfile","build.labels does not pollute mainBuilds.buildKeys and export succeeds"],
    ["CLN03","teardownCompose with removeVolumes: false","Runs rm -s -f -v across all project services before down --remove-orphans"],
    ["CLN04","teardownCompose with removeImages: local and pruneDanglingLifecycle","Passes --rmi local, runs lifecycle dangling image prune, skips when silent, warns on failure"],
    ["CLN05","buildPruneCommands across prune flag combinations","Produces exact scoped container/network/volume/image/build-cache arguments"],
    ["CLN06","Invalid lifecycle or --lifecycle + --build-cache","Rejects with ScriptError(exitCode: 2)"],
    ["CLN07","Runners with cleanImages true vs false","Forwards removeImages: local only when cleanImages is true and always sets pruneDanglingLifecycle"],
    ["CLN08","Signal cleanup via registerActiveCompose","Forwards removeImages and pruneDanglingLifecycle to teardownCompose"],
    ["CLN09","CLI --clean-images flag validation","Rejects dev/prod with exitCode 2 and accepts test stages"],
    ["CLN10","down command volume defaults","Defaults removeVolumes to true for test stages and false for dev/prod"],
    ["CLN11","handlePrune extended flags","Supports --images, --all, --lifecycle, --build-cache, --dry-run and rejects invalid combinations"],
    ["CLN12","handlePrune output modes","Honors dry-run, silent mode, and logfile mode"],
    ["CLN13","Real Docker dev teardown with removeVolumes: false","Removes image-declared anonymous volumes while preserving named volumes"],
    ["CLN14","Real Docker E2E test cleanup and --clean-images","Removes anonymous volumes, prunes dangling test images on rebuild, and removes local images with --clean-images"],
    ["CLN15","Real Docker builder prune --lifecycle test --images --volumes","Removes test images while preserving dev images"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify automatic Docker cleanup and scoped prune",expected:expected!});
  for(const [id,setup,expected] of [
    ["VAR01","buildJsonSchema accepts flat and stage-aware variants and rejects invalid forms","Schema and generated JSON Schema stay in sync"],
    ["VAR02","resolveBuildStage merges base, variant.base, stage, variant.stage, and isolated overlays","Origins track variant layer paths accurately"],
    ["VAR03","resolveBuildStage rejects immutable compose override, unknown deletions, and missing/unknown variant","Fails fast with ConfigError"],
    ["VAR04","resolveRequestedVariant and assertSingleVariant enforce required vs all-or-one policies","Exit code 2 with sorted valid variants list"],
    ["VAR05","meshSchema accepts variant on sources and resolveMeshStage enforces immutability","Mutating variant in mesh stage overlay fails"],
    ["VAR06","loadMeshSources validates source variant presence, existence, and absence","Same source mounted twice with distinct variants succeeds"],
    ["VAR07","deriveProjectName appends -<variant> and -run-<service> cleanly","Unchanged when neither option is set"],
    ["VAR08","runState helpers isolate per-variant .builder/run.<variant>.state files","projectNamesForServiceStage includes active variant"],
    ["VAR09","buildJsonSchema and meshSchema accept tester.requisites with strict target patterns","Mesh rejects main, tester, and bare source targets"],
    ["VAR10","resolveBuildStage tracks tester.requisites origins and validates false deletions","Unknown deleted tester requisite fails"],
    ["VAR11","runTest on multi-variant service loops sorted variants and stops on first failure","Passing variant runs only chosen variant"],
    ["VAR12","runMeshServiceTests passes per-entry variant to runTest and mesh down tears down both","Same source with distinct variants handled independently"],
    ["VAR13","CLI variant enforcement on service up, down, export env, and export dockerfile","Exit code 2 when missing/unknown; export env defaults to .env.<stage>.<v>.resolved"],
    ["VAR14","builder check validates all variants or single --variant","Exit code 2 on unknown variant or when no variants declared"],
    ["VAR15","Real Docker multi-variant service test loop and mesh dual-mount variants","Both variants pass with zero leaked images"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify v5 service variants and tester.requisites config",expected:expected!});
  for(const [id,setup,expected] of [
    ["DRM01","selectReachableGraph gates tester.requisites on includeTester","Marks testerOnly separately from mainReachable"],
    ["DRM02","main closure excludes testerOnly nodes in e2e","testerOnly nodes keep their own transitive closures"],
    ["DRM03","selectReachableGraph detects conflicts and cycles involving tester.requisites","Throws ConfigError across combined graph"],
    ["DRM04","selectReachableGraph supports ordinary module as sole root","Omits main unless referenced and forbids main as prerequisite"],
    ["DRM05","mesh tester.requisites resolves <source>.source.<ordinary>","Fails on missing ordinary service and omits when includeTester is false"],
    ["DRM06","compileServiceComposition wires tester.requisites with exact edge semantics in e2e","main cannot reference testerOnly; dev and prod omit them"],
    ["DRM07","compileMeshComposition wires mesh tester.requisites in e2e","dev and prod omit mesh testerOnly modules"],
    ["DRM08","compileServiceComposition supports rootService for service run","Isolates root projectName and rejects restart policy, main, tester, unknown"],
    ["DRM09","checkInfra and checkMesh validate dormant modules while stage compilation keeps V3 reachability","Dormant Compose defects fail check without materializing in prod"],
    ["DRM10","runServiceModule builds/pulls, checks health, streams logs, propagates exit, dumps others","Propagates exit 0 and 7 with clean teardown"],
    ["DRM11","runServiceModule respects lifecycle volume rules, cleanImages, and never touches run.state","dev/prod preserve named volumes; test/e2e remove volumes"],
    ["DRM12","CLI service run defaults stage to prod and rejects main, tester, unknown stage","Exit code 2 on invalid targets; supports --dry-run, --debug, --variant, --clean-images"],
    ["DRM13","CLI service run --dry-run works with --silent and --logfile","Prints success and writes log"],
    ["DRM14","CLI service run --dry-run --debug rejected with --silent or --logfile","Exit code 2"],
    ["DRM15","Real Docker dormant tester.requisites prerequisite gates e2e tester","Passes on 0, fails on 9, zero leaked images"],
    ["DRM16","Real Docker runServiceModule runs dormant module with dependency","Propagates exit 0 and 6, leaves run.state untouched"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify v5 dormant modules graph semantics",expected:expected!});
  for(const [id,setup,expected] of [
    ["COL01","main build.json env colliding with Dockerfile ARG in target closure","ConfigError names key, env origin, and target"],
    ["COL02",".env.<stage> and override environment colliding with closure ARG; unrelated stage ARG ignored","Strictly closure-scoped collision check"],
    ["COL03","mesh.json extends.main.env or extends.<ordinary>.env colliding with closure ARG","ConfigError points to mesh.json"],
    ["COL04","Ordinary module and tester runtime env colliding with local Dockerfile ARG; image/remote skipped","Checks build.json env, environment, and env_file"],
    ["COL05","Predefined, platform, and Builder-injected PORT on main exempt","No false collision error"],
    ["COL06","Dockerfile ARG + ENV without user runtime env passes","EXEC_MODE/INFRA_MODE ENV still rejected"],
    ["COL07","Global ARG used in closure FROM collides; unreferenced global ARG does not","Matches globalFromVarNames"],
    ["COL08","Dormant local-build ordinary module env/ARG collision caught by validateDormantServiceModules","Fails checkInfra"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify v5 runtime env vs Dockerfile ARG collision checks",expected:expected!});
  for(const [id,setup,expected] of [
    ["EXP17","exportDockerfile exports reachable and dormant ordinary modules including targetless Dockerfiles","Bakes ARG defaults without appending FROM when targetless"],
    ["EXP18","exportDockerfile exports service tester, mesh tester, and dormant mesh ordinary module","Resolves representative build cleanly"],
    ["EXP19","exportDockerfile exports multi-variant service independently and rejects missing variant","Outputs differ by variant buildArgs"],
    ["EXP20","Ordinary/tester Compose build.args interpolates ${VAR} and rejects valueless entries","Writes nothing on valueless list/map arg"],
    ["EXP21","exportDockerfile rejects image-only, unknown service, unsupported build key, unresolved ARG","Ignores Builder build.labels"],
    ["EXP22",".dockerignore lookup prefers ${dockerfile}.dockerignore over <context>/.dockerignore","Removes stale generated .dockerignore when absent"],
    ["EXP23","Non-main export does not require ARG EXEC_MODE or INFRA_MODE","Succeeds with only module ARGs"],
    ["EXP24","exportDockerfile returns { dockerfile, context, dockerignore, stage, service, variant }","Includes accurate metadata"],
    ["EXP25","CLI export dockerfile --json suppresses banner and emits pure JSON","stdout parses cleanly with JSON.parse"],
    ["EXP26","CLI rejects mesh tester with --service and export dockerfile with --silent","Exit code 2"],
    ["EXP27","Real Docker build of exported dormant ordinary module and mesh tester via --json","JSON parses cleanly and built images emit baked ARGs"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify v5 generalized Dockerfile export",expected:expected!});
  for(const [id,setup,expected] of [
    ["GIT01","meshSchema and generated mesh-schema.json enforce 40-char lowercase hex gitRef","Accepts valid SHA and rejects refs, short SHAs, uppercase, and URLs"],
    ["GIT02","resolveMeshStage enforces gitRef immutability across overlays while allowing stage-added sources","Throws ConfigError on overlay gitRef change/addition"],
    ["GIT03","materializeGitSource extracts exact committed files, executable bits, reuses cache, and works in linked git worktrees","Writes tree/ and .materialized deterministically across worktrees"],
    ["GIT04","materializeGitSource ignores .gitattributes export-ignore rules and extracts committed files verbatim","Dockerfile and tests/ files remain present in materialized tree/"],
    ["GIT05","materializeGitSource resolves historical source path even after directory is deleted at HEAD","Extracts deleted historical directory verbatim"],
    ["GIT06","materializeGitSource rejects non-git dir, missing git binary, missing commit with shallow-clone hint, path escapes, missing build.json, and escaping symlinks","Throws ConfigError and cleans up sibling .tmp-* directories"],
    ["GIT07","materializeGitSource extracts initialized 160000 submodules (including renamed .gitmodules name) and rejects uninitialized or missing submodule commits","Resolves <gitCommonDir>/modules/<name> or fails fast with ConfigError"],
    ["GIT08","resolveMeshSourceLocation returns working-tree paths without gitRef and isolated tree/state dirs with gitRef","Separates immutable tree/ from mutable state/"],
    ["GIT09","dual-mounted mesh (working tree + gitRef) compiles cleanly in prod and e2e with distinct contexts and referencedGitSourceKeys","Returns distinct build contexts and sorted cache keys"],
    ["GIT10","checkMesh validates gitRef snapshots and attributes snapshot errors with alias and gitRef","Validates snapshot contracts and preserves materialized sourceFile"],
    ["GIT11","runMeshServiceTests deduplicates by (source, gitRef, variant), isolates Phase 1 project names with -git-<sha7> and state in sibling state/, and handleMeshDown cleans both","No .builder/ state written inside tree/"],
    ["GIT12","exportDockerfile and CLI mesh export dockerfile --json emit materialized tree context and gitRef while keeping service export unchanged","mesh export emits gitRef string|null; service export omits gitRef"],
    ["GIT13","pruneGitSourceCache and handlePrune clean stale snapshots, protect active mesh/run-state snapshots, respect --dry-run, skip on --lifecycle, and no-op outside a mesh","Deletes only unreferenced cache entries"],
    ["GIT14","dual-version mesh (working tree + gitRef) passes full runMeshTest Phase 1 and Phase 2 with isolated state and zero leaked resources","No leaked Docker resources and immutable tree/"],
    ["GIT15","built CLI mesh export dockerfile --json builds exact gitRef image from materialized context","Docker build runs from materialized tree/ and outputs v1-baked"],
  ])descriptions.set(id!,{setup:setup!,action:"Verify v5.1 gitRef mesh source schema and materialization",expected:expected!});
  const sections=new Map<string,Set<string>>(),invariants=new Map<string,Set<number>>();
  const mapping=fs.readFileSync(path.join(planRoot,files[2]!),"utf8");
  for(const line of mapping.split("\n")){
    const cols=line.split("|").map(x=>x.trim());
    if(cols.length>=4&&cols[1]?.includes("§")){const section=cols[1]!;for(const id of expandIds(cols[2]??"")){const current=sections.get(id)??new Set<string>();current.add(section);sections.set(id,current);}}
    if(cols.length>=6&&/^\d+$/.test(cols[1]??"")){for(const [index,cases] of [[1,2],[3,4]] as const){const number=Number(cols[index]);if(!Number.isInteger(number)||number<1||number>61)continue;for(const id of expandIds(cols[cases]??"")){const current=invariants.get(id)??new Set<number>();current.add(number);invariants.set(id,current);}}}
  }
  const dockerCases=new Set(["BAR25","ISO23","ISO24","ISO25","OUT26","MOD13","EXP13","EXP16","EXP27","CLN13","CLN14","CLN15","VAR15","DRM15","DRM16","GIT14","GIT15"]),isDockerCase=(id:string)=>id.startsWith("DOC")||dockerCases.has(id);
  const tests=sourceIndex();
  return [...descriptions].sort(([a],[b])=>a.localeCompare(b)).map(([id,value])=>({id,title:value.setup,specSections:[...sections.get(id)??["verification"]],invariantIds:[...invariants.get(id)??[]].sort((a,b)=>a-b),layer:isDockerCase(id)?"D":/^(RUN|MSH|OPS|CLI)/.test(id)?"W":/^(CFG|MER|GRF|REF|ENV|PUB)/.test(id)?"U":"I",fixture:isDockerCase(id)?"tests/v3/docker":"tests/v3/support/fixtures.ts",setup:value.setup,action:value.action,expected:value.expected,testFile:tests.get(id)??""}));
}

/** Validate actual Vitest outcomes, not only test names or registry size. */
export function validateV3Report(catalog:readonly V3Case[],results:readonly CaseResult[]):string[]{
  const errors:string[]=[],ids=new Set<string>(),byId=new Map<string,CaseResult[]>();
  for(const record of catalog){if(ids.has(record.id))errors.push(`duplicate catalog ID ${record.id}`);ids.add(record.id);if(!record.testFile)errors.push(`missing executable test for ${record.id}`);for(const invariant of record.invariantIds)if(!Number.isInteger(invariant)||invariant<1||invariant>61)errors.push(`unknown invariant ${invariant} on ${record.id}`);}
  for(const result of results){const entries=byId.get(result.id)??[];entries.push(result);byId.set(result.id,entries);if(!ids.has(result.id)&&!/^DOCS\d{2}$/.test(result.id))errors.push(`unregistered executed case ${result.id}`);}
  for(const record of catalog){const entries=byId.get(record.id)??[];if(!entries.length)errors.push(`unexecuted catalog ID ${record.id}`);else if(entries.some(item=>item.status!=="passed"))errors.push(`non-passing catalog ID ${record.id}`);}
  for(let invariant=1;invariant<=61;invariant++)if(!catalog.some(record=>record.invariantIds.includes(invariant)&&(byId.get(record.id)??[]).some(item=>item.status==="passed")))errors.push(`unproven final invariant ${invariant}`);
  return errors;
}
