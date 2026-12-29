import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";
import { meshSchema } from "../../src/core/mesh/meshSchema.js";
import { resolveMeshStage } from "../../src/core/config/resolveMeshStage.js";
import { generateV3Schemas } from "../../scripts/generate-schemas.js";
import {
  assertSafeSubmoduleGitDir,
  assertSafeSymlinkTarget,
} from "../../src/core/mesh/gitModulesParser.js";
import {
  GIT_SOURCES_CACHE_RELATIVE_DIR,
  MATERIALIZED_MARKER_FILENAME,
  materializeGitSource,
} from "../../src/core/mesh/materializeGitSource.js";
import type { DockerPruneSpawner } from "../../src/core/dockerPrune.js";
import { planGitSourceCachePrune } from "../../src/core/mesh/pruneGitSourceCache.js";
import { resolveMeshSourceLocation } from "../../src/core/mesh/resolveMeshSourceLocation.js";
import { compileMeshComposition } from "../../src/core/mesh/compileMeshComposition.js";
import { checkMesh } from "../../src/core/mesh/checkers/checkMesh.js";
import { runMeshServiceTests } from "../../src/core/mesh/runners/runMeshServiceTests.js";
import { handleMeshDown } from "../../src/commands/mesh/commands/down/handler.js";
import { handlePrune } from "../../src/commands/prune/handler.js";
import { runCli } from "../../src/cli.js";
import * as teardownModule from "../../src/core/teardownCompose.js";
import { persistHostPortAllocations } from "../../src/core/config/hostPorts.js";
import { ConfigError } from "../../src/errors/ConfigError.js";
import { basicDockerfile, fixtureDir } from "./support/fixtures.js";

const VALID_SHA = "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2";
const OTHER_SHA = "b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3";

const cleanupDirs: string[] = [];

function trackDir(dir: string): string {
  cleanupDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_ALLOW_PROTOCOL: "file",
    },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function initGitRepo(label: string): string {
  const dir = trackDir(fixtureDir(label));
  runGit(dir, ["init"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  return dir;
}

function commitAll(repoDir: string, message: string): string {
  runGit(repoDir, ["add", "-A"]);
  runGit(repoDir, ["commit", "-m", message]);
  return runGit(repoDir, ["rev-parse", "HEAD"]);
}

function writeServiceFiles(
  serviceDir: string,
  options: { readonly name?: string; readonly marker?: string; readonly includeDockerfile?: boolean } = {},
): void {
  fs.mkdirSync(path.join(serviceDir, "e2e"), { recursive: true });
  fs.writeFileSync(
    path.join(serviceDir, "build.json"),
    JSON.stringify(
      {
        name: options.name ?? "api",
        services: {
          main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
          tester: { compose: "e2e/compose.yml", service: "runner" },
        },
      },
      null,
      2,
    ),
  );
  if (options.includeDockerfile !== false) {
    fs.writeFileSync(path.join(serviceDir, "Dockerfile"), basicDockerfile(["APP_VER"]));
  }
  fs.writeFileSync(
    path.join(serviceDir, "e2e/compose.yml"),
    'services:\n  runner:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
  );
  if (options.marker !== undefined) {
    fs.writeFileSync(path.join(serviceDir, "marker.txt"), options.marker);
  }
}

afterEach(() => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("V5.1 gitRef mesh sources — schema and materialization", () => {
  it("[GIT01] meshSchema and generated mesh-schema.json enforce 40-char lowercase hex gitRef", () => {
    const baseMesh = {
      name: "platform",
      services: {
        tester: { compose: "./e2e.yml", service: "runner" },
        api: { source: "./services/api", gitRef: VALID_SHA },
      },
    };
    expect(meshSchema.safeParse(baseMesh).success).toBe(true);
    for (const bad of [
      "main",
      "v1.0.0",
      "a1b2c3d",
      "HEAD",
      "HEAD~1",
      VALID_SHA.toUpperCase(),
      "https://example.com/repo.git",
    ]) {
      const parsed = meshSchema.safeParse({
        ...baseMesh,
        services: { ...baseMesh.services, api: { source: "./services/api", gitRef: bad } },
      });
      expect(parsed.success, bad).toBe(false);
    }
    const generated = generateV3Schemas().mesh;
    expect(JSON.stringify(generated)).toContain("^[0-9a-f]{40}$");
  });

  it("[GIT02] resolveMeshStage enforces gitRef immutability across overlays while allowing stage-added sources", () => {
    const meshFile = "/tmp/fake/mesh.json";
    const validStageAdded = resolveMeshStage(
      {
        name: "platform",
        services: {
          tester: { compose: "./e2e.yml", service: "runner" },
          api: { source: "./services/api", gitRef: VALID_SHA },
        },
        prod: {
          services: {
            api: { gitRef: VALID_SHA },
            legacy: { source: "./services/legacy", gitRef: OTHER_SHA },
          },
        },
      },
      "prod",
      meshFile,
    );
    expect(validStageAdded.services.api?.gitRef).toBe(VALID_SHA);
    expect(validStageAdded.services.legacy?.gitRef).toBe(OTHER_SHA);

    expect(() =>
      resolveMeshStage(
        {
          name: "platform",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api", gitRef: VALID_SHA },
          },
          prod: { services: { api: { gitRef: OTHER_SHA } } },
        },
        "prod",
        meshFile,
      ),
    ).toThrow(/gitRef is immutable/);

    expect(() =>
      resolveMeshStage(
        {
          name: "platform",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api" },
          },
          e2e: { services: { api: { gitRef: VALID_SHA } } },
        },
        "e2e",
        meshFile,
      ),
    ).toThrow(/gitRef is immutable/);
  });

  it("[GIT03] materializeGitSource extracts exact committed files, executable bits, reuses cache, and works in linked git worktrees", () => {
    const repoDir = initGitRepo("git03-repo");
    const svcDir = path.join(repoDir, "services/api");
    writeServiceFiles(svcDir, { marker: "v1" });
    fs.mkdirSync(path.join(svcDir, "bin"), { recursive: true });
    const runShPath = path.join(svcDir, "bin/run.sh");
    fs.writeFileSync(runShPath, "#!/bin/sh\necho ok\n");
    fs.chmodSync(runShPath, 0o755);
    const v1Sha = commitAll(repoDir, "v1");

    fs.writeFileSync(path.join(svcDir, "marker.txt"), "v2");
    commitAll(repoDir, "v2");

    const first = materializeGitSource({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(first.cacheKey).toMatch(/^[0-9a-f]{12}-[0-9a-f]{12}$/);
    expect(first.cacheKey.startsWith(v1Sha.slice(0, 12))).toBe(true);
    expect(fs.readFileSync(path.join(first.treeDir, "marker.txt"), "utf8")).toBe("v1");
    expect(fs.statSync(path.join(first.treeDir, "bin/run.sh")).mode & 0o111).not.toBe(0);
    expect(fs.existsSync(path.join(first.cacheRootDir, ".materialized"))).toBe(true);

    const mtimeBefore = fs.statSync(path.join(first.treeDir, "marker.txt")).mtimeMs;
    const second = materializeGitSource({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(second.treeDir).toBe(first.treeDir);
    expect(fs.statSync(path.join(second.treeDir, "marker.txt")).mtimeMs).toBe(mtimeBefore);

    const worktreeParent = trackDir(fixtureDir("git03-wt-parent"));
    const worktreeDir = path.join(worktreeParent, "wt");
    runGit(repoDir, ["worktree", "add", "--detach", worktreeDir, "HEAD"]);
    try {
      const fromWorktree = materializeGitSource({
        meshDir: worktreeDir,
        sourceFile: path.join(worktreeDir, "mesh.json"),
        alias: "api-prev",
        sourcePath: "./services/api",
        gitRef: v1Sha,
        sourceConfigPath: "services.api-prev.source",
        gitRefConfigPath: "services.api-prev.gitRef",
      });
      expect(fromWorktree.cacheKey).toBe(first.cacheKey);
      expect(fs.readFileSync(path.join(fromWorktree.treeDir, "marker.txt"), "utf8")).toBe("v1");
    } finally {
      spawnSync("git", ["worktree", "remove", "--force", worktreeDir], { cwd: repoDir });
    }
  });

  it("[GIT04] materializeGitSource ignores .gitattributes export-ignore rules and extracts committed files verbatim", () => {
    const repoDir = initGitRepo("git04-repo");
    const svcDir = path.join(repoDir, "services/api");
    writeServiceFiles(svcDir);
    fs.mkdirSync(path.join(svcDir, "tests"), { recursive: true });
    fs.writeFileSync(path.join(svcDir, ".gitattributes"), "Dockerfile export-ignore\ntests/ export-ignore\n");
    fs.writeFileSync(path.join(svcDir, "tests/unit.txt"), "keep");
    const sha = commitAll(repoDir, "with export-ignore");

    const result = materializeGitSource({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fs.existsSync(path.join(result.treeDir, "Dockerfile"))).toBe(true);
    expect(fs.readFileSync(path.join(result.treeDir, "tests/unit.txt"), "utf8")).toBe("keep");
  });

  it("[GIT05] materializeGitSource resolves historical source path even after directory is deleted at HEAD", () => {
    const repoDir = initGitRepo("git05-repo");
    writeServiceFiles(path.join(repoDir, "services/api-v1"));
    const v1Sha = commitAll(repoDir, "add api-v1");
    runGit(repoDir, ["rm", "-rf", "services/api-v1"]);
    commitAll(repoDir, "remove api-v1");

    expect(fs.existsSync(path.join(repoDir, "services/api-v1"))).toBe(false);
    const result = materializeGitSource({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api-v1",
      gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fs.existsSync(path.join(result.treeDir, "build.json"))).toBe(true);
  });

  it("[GIT06] materializeGitSource rejects non-git dir, missing git binary, missing commit with shallow-clone hint, path escapes, missing build.json, and escaping symlinks", () => {
    const nonGitDir = trackDir(fixtureDir("git06-nongit"));
    const repoDir = initGitRepo("git06-repo");
    writeServiceFiles(path.join(repoDir, "services/api"));
    fs.mkdirSync(path.join(repoDir, "services/no-build-json"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "services/no-build-json/README.md"), "no build.json here\n");
    const cleanSha = commitAll(repoDir, "clean");

    fs.mkdirSync(path.join(repoDir, "services/rel-esc"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/rel-esc"));
    fs.symlinkSync("../../outside", path.join(repoDir, "services/rel-esc/bad-link"));
    const escapingRelSymlinkSha = commitAll(repoDir, "rel escaping symlink");

    fs.rmSync(path.join(repoDir, "services/rel-esc"), { recursive: true, force: true });
    fs.mkdirSync(path.join(repoDir, "services/abs-esc"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/abs-esc"));
    fs.symlinkSync("/etc/passwd", path.join(repoDir, "services/abs-esc/bad-abs-link"));
    const escapingAbsSymlinkSha = commitAll(repoDir, "abs escaping symlink");

    fs.mkdirSync(path.join(repoDir, "services/chain-esc/sub"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/chain-esc"));
    fs.symlinkSync("..", path.join(repoDir, "services/chain-esc/sub/link1"));
    fs.symlinkSync("link1/..", path.join(repoDir, "services/chain-esc/sub/link2"));
    const chainedSymlinkSha = commitAll(repoDir, "chained escaping symlink");

    fs.mkdirSync(path.join(repoDir, "services/dangling-chain-esc/sub"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/dangling-chain-esc"));
    fs.symlinkSync("..", path.join(repoDir, "services/dangling-chain-esc/sub/link1"));
    fs.symlinkSync("link1/../nonexistent", path.join(repoDir, "services/dangling-chain-esc/sub/link2"));
    const danglingChainSymlinkSha = commitAll(repoDir, "dangling chained escaping symlink");

    fs.mkdirSync(path.join(repoDir, "services/dangling-safe/sub"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/dangling-safe"));
    fs.symlinkSync("../missing-internal", path.join(repoDir, "services/dangling-safe/sub/safe-link"));
    const danglingSafeSha = commitAll(repoDir, "dangling safe internal symlink");

    fs.mkdirSync(path.join(repoDir, "services/loop-esc"), { recursive: true });
    writeServiceFiles(path.join(repoDir, "services/loop-esc"));
    fs.symlinkSync("b", path.join(repoDir, "services/loop-esc/a"));
    fs.symlinkSync("a", path.join(repoDir, "services/loop-esc/b"));
    const loopSymlinkSha = commitAll(repoDir, "symlink loop");

    const baseReq = {
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: cleanSha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    };

    expect(() => materializeGitSource({ ...baseReq, meshDir: nonGitDir })).toThrow(/git/i);
    expect(() =>
      materializeGitSource({
        ...baseReq,
        gitRunner: () => ({
          status: -1,
          stdout: Buffer.alloc(0),
          stderr: "",
          spawnError: Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }),
        }),
      }),
    ).toThrow(/git/i);
    const enobufsRunner = () => ({
      status: -1,
      stdout: Buffer.alloc(0),
      stderr: "",
      spawnError: Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" }),
    });
    expect(() => materializeGitSource({ ...baseReq, gitRunner: enobufsRunner })).toThrow(/ENOBUFS/);
    expect(() => materializeGitSource({ ...baseReq, gitRunner: enobufsRunner })).not.toThrow(/git executable is required/i);
    expect(() => materializeGitSource({ ...baseReq, gitRef: OTHER_SHA })).toThrow(/fetch-depth: 0|unshallow/i);
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "../outside" })).toThrow(ConfigError);
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "./services/nonexistent" })).toThrow(
      /api-prev.*nonexistent/,
    );
    expect(() => materializeGitSource({ ...baseReq, sourcePath: "./services/no-build-json" })).toThrow(/build\.json/);
    expect(() =>
      materializeGitSource({ ...baseReq, sourcePath: "./services/rel-esc", gitRef: escapingRelSymlinkSha }),
    ).toThrow(/symlink|escapes/i);
    expect(() =>
      materializeGitSource({ ...baseReq, sourcePath: "./services/abs-esc", gitRef: escapingAbsSymlinkSha }),
    ).toThrow(/symlink|escapes/i);
    expect(() =>
      materializeGitSource({ ...baseReq, sourcePath: "./services/chain-esc", gitRef: chainedSymlinkSha }),
    ).toThrow(/symlink|escapes/i);
    expect(() =>
      materializeGitSource({ ...baseReq, sourcePath: "./services/dangling-chain-esc", gitRef: danglingChainSymlinkSha }),
    ).toThrow(/symlink|escapes/i);
    const safeDangling = materializeGitSource({
      ...baseReq,
      sourcePath: "./services/dangling-safe",
      gitRef: danglingSafeSha,
    });
    expect(fs.lstatSync(path.join(safeDangling.treeDir, "sub/safe-link")).isSymbolicLink()).toBe(true);
    expect(() =>
      materializeGitSource({ ...baseReq, sourcePath: "./services/loop-esc", gitRef: loopSymlinkSha }),
    ).toThrow(/symlink|cycle|loop|escapes/i);
    expect(() =>
      assertSafeSubmoduleGitDir("/repo/.git/modules", "../../evil", {
        sourceFile: "/repo/mesh.json",
        configPath: "services.api.gitRef",
      }),
    ).toThrow(ConfigError);
    expect(() =>
      assertSafeSymlinkTarget("/tmp/tree", "bad-empty", "", {
        sourceFile: "/repo/mesh.json",
        configPath: "services.api.source",
      }),
    ).toThrow(ConfigError);

    const cacheDir = path.join(repoDir, ".builder/git-sources");
    const leftovers = fs.existsSync(cacheDir) ? fs.readdirSync(cacheDir).filter((name) => name.startsWith(".tmp-")) : [];
    expect(leftovers).toEqual([]);
  });

  it("[GIT07] materializeGitSource extracts initialized 160000 submodules (including renamed .gitmodules name) and rejects uninitialized or missing submodule commits", () => {
    const subRepo = initGitRepo("git07-sub");
    writeServiceFiles(path.join(subRepo), { name: "sub-api" });
    fs.writeFileSync(path.join(subRepo, "version.txt"), "sub-v1");
    const subSha = commitAll(subRepo, "sub v1");

    const parentRepo = initGitRepo("git07-parent");
    fs.mkdirSync(path.join(parentRepo, "services"), { recursive: true });
    runGit(parentRepo, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "--name",
      "legacy-name",
      subRepo,
      "services/sub-api",
    ]);
    const parentSha = commitAll(parentRepo, "add submodule");

    const ok = materializeGitSource({
      meshDir: parentRepo,
      sourceFile: path.join(parentRepo, "mesh.json"),
      alias: "sub-prev",
      sourcePath: "./services/sub-api",
      gitRef: parentSha,
      sourceConfigPath: "services.sub-prev.source",
      gitRefConfigPath: "services.sub-prev.gitRef",
    });
    expect(fs.readFileSync(path.join(ok.treeDir, "version.txt"), "utf8")).toBe("sub-v1");

    // Simulate uninitialized submodule by deleting <gitCommonDir>/modules/legacy-name
    const modulesDir = path.join(parentRepo, ".git/modules/legacy-name");
    fs.rmSync(modulesDir, { recursive: true, force: true });
    // Clear existing cache so materialization must re-read the submodule store
    fs.rmSync(path.join(parentRepo, ".builder/git-sources"), { recursive: true, force: true });

    expect(() =>
      materializeGitSource({
        meshDir: parentRepo,
        sourceFile: path.join(parentRepo, "mesh.json"),
        alias: "sub-prev",
        sourcePath: "./services/sub-api",
        gitRef: parentSha,
        sourceConfigPath: "services.sub-prev.source",
        gitRefConfigPath: "services.sub-prev.gitRef",
      }),
    ).toThrow(new RegExp(`services/sub-api.*${subSha}|${subSha}.*services/sub-api`));

    const nestedSubRepo = initGitRepo("git07-nested-sub");
    fs.writeFileSync(path.join(nestedSubRepo, "lib.txt"), "nested-v1");
    commitAll(nestedSubRepo, "nested sub v1");

    const nestedParentRepo = initGitRepo("git07-nested-parent");
    writeServiceFiles(path.join(nestedParentRepo, "services/app"), { name: "app" });
    runGit(nestedParentRepo, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      nestedSubRepo,
      "services/app/shared",
    ]);
    const nestedParentSha = commitAll(nestedParentRepo, "add nested submodule");

    const nestedOk = materializeGitSource({
      meshDir: nestedParentRepo,
      sourceFile: path.join(nestedParentRepo, "mesh.json"),
      alias: "app-prev",
      sourcePath: "./services/app",
      gitRef: nestedParentSha,
      sourceConfigPath: "services.app-prev.source",
      gitRefConfigPath: "services.app-prev.gitRef",
    });
    expect(fs.readFileSync(path.join(nestedOk.treeDir, "shared/lib.txt"), "utf8")).toBe("nested-v1");
  });

  it("[GIT08] resolveMeshSourceLocation returns working-tree paths without gitRef and isolated tree/state dirs with gitRef", () => {
    const repoDir = initGitRepo("git08-repo");
    writeServiceFiles(path.join(repoDir, "services/api"));
    const v1Sha = commitAll(repoDir, "v1");

    const working = resolveMeshSourceLocation({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api",
      source: "./services/api",
      sourceConfigPath: "services.api.source",
    });
    expect(working.projectDir).toBe(path.join(repoDir, "services/api"));
    expect(working.stateDir).toBe(working.projectDir);
    expect(working.gitRef).toBeUndefined();
    expect(working.cacheKey).toBeUndefined();

    const pinned = resolveMeshSourceLocation({
      meshDir: repoDir,
      sourceFile: path.join(repoDir, "mesh.json"),
      alias: "api-prev",
      source: "./services/api",
      gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(pinned.projectDir.endsWith(`${path.sep}tree`)).toBe(true);
    expect(pinned.stateDir.endsWith(`${path.sep}state`)).toBe(true);
    expect(pinned.projectDir).not.toBe(pinned.stateDir);
    expect(pinned.gitRef).toBe(v1Sha);
    expect(pinned.cacheKey).toMatch(/^[0-9a-f]{12}-[0-9a-f]{12}$/);
  });
});

async function captureCliStdout(argv: readonly string[]): Promise<string> {
  const logs: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
    logs.push(String(msg));
  });
  try {
    await runCli([...argv]);
  } finally {
    spy.mockRestore();
  }
  return logs.join("\n").trim();
}

function writeMeshTester(meshDir: string): void {
  fs.writeFileSync(
    path.join(meshDir, "e2e.yml"),
    'services:\n  runner:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
  );
}

describe("V5.1 gitRef mesh sources — pipeline, export, and prune", () => {
  it("[GIT09] dual-mounted mesh (working tree + gitRef) compiles cleanly in prod and e2e with distinct contexts and referencedGitSourceKeys", () => {
    const meshDir = initGitRepo("git09-mesh");
    const svcDir = path.join(meshDir, "services/api");
    writeServiceFiles(svcDir, { marker: "v1" });
    writeMeshTester(meshDir);
    const v1Sha = commitAll(meshDir, "v1");

    fs.writeFileSync(path.join(svcDir, "marker.txt"), "v2");
    fs.writeFileSync(
      path.join(meshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "dual-mesh",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api" },
            "api-prev": { source: "./services/api", gitRef: v1Sha },
          },
        },
        null,
        2,
      ),
    );
    commitAll(meshDir, "mesh");

    const prod = compileMeshComposition("prod", meshDir, { validationMode: true });
    const e2e = compileMeshComposition("e2e", meshDir, { validationMode: true });
    const apiBuild = prod.compose.services.api?.build as { context: string };
    const prevBuild = prod.compose.services["api-prev"]?.build as { context: string };
    expect(apiBuild.context).toBe("services/api");
    expect(prevBuild.context).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);
    const expectedCacheKey = prevBuild.context.split("/")[2];
    expect(prod.referencedGitSourceKeys).toEqual([expectedCacheKey]);
    expect(e2e.referencedGitSourceKeys).toEqual([expectedCacheKey]);
    expect(e2e.mainServiceNames.size).toBe(2);
  });

  it("[GIT10] checkMesh validates gitRef snapshots (variants, dormant modules, env/ARG collisions, Dockerfile contract) and attributes snapshot errors with alias and gitRef", () => {
    const validMeshDir = initGitRepo("git10-valid");
    const variantSvcDir = path.join(validMeshDir, "services/api");
    fs.mkdirSync(path.join(variantSvcDir, "e2e"), { recursive: true });
    fs.writeFileSync(
      path.join(variantSvcDir, "build.json"),
      JSON.stringify(
        {
          name: "api",
          services: {
            main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
            tester: { compose: "e2e/compose.yml", service: "runner" },
            job: { compose: "job.yml", service: "job" },
          },
          variants: {
            web: { services: { main: { buildArgs: { APP_VER: "web-v1" } } } },
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(path.join(variantSvcDir, "Dockerfile"), basicDockerfile(["APP_VER"]));
    fs.writeFileSync(
      path.join(variantSvcDir, "job.yml"),
      'services:\n  job:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
    );
    fs.writeFileSync(
      path.join(variantSvcDir, "e2e/compose.yml"),
      'services:\n  runner:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
    );
    writeMeshTester(validMeshDir);
    const validSha = commitAll(validMeshDir, "variant + dormant v1");
    fs.writeFileSync(
      path.join(validMeshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "check-ok",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": { source: "./services/api", gitRef: validSha, variant: "web" },
          },
        },
        null,
        2,
      ),
    );
    const contractDirs: string[] = [];
    expect(() =>
      checkMesh(validMeshDir, {
        dockerfileContract: (_build, projectDir) => {
          contractDirs.push(projectDir);
        },
      }),
    ).not.toThrow();
    expect(contractDirs.some((dir) => dir.includes(".builder/git-sources/"))).toBe(true);

    // Missing variant on gitRef source names alias and gitRef:
    fs.writeFileSync(
      path.join(validMeshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "check-missing-variant",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": { source: "./services/api", gitRef: validSha },
          },
        },
        null,
        2,
      ),
    );
    expect(() => checkMesh(validMeshDir, { dockerfileContract: () => {} })).toThrow(
      new RegExp(`api-prev.*${validSha}|${validSha}.*api-prev`),
    );

    // Runtime env colliding with Dockerfile ARG APP_VER fails checkMesh with materialized sourceFile:
    fs.writeFileSync(
      path.join(validMeshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "check-collision",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": {
              source: "./services/api",
              gitRef: validSha,
              variant: "web",
              extends: { main: { env: { APP_VER: "runtime-collision" } } },
            },
          },
        },
        null,
        2,
      ),
    );
    expect(() => checkMesh(validMeshDir, { dockerfileContract: () => {} })).toThrow(/APP_VER/);

    const brokenMeshDir = initGitRepo("git10-broken");
    const brokenSvcDir = path.join(brokenMeshDir, "services/api");
    writeServiceFiles(brokenSvcDir);
    fs.writeFileSync(path.join(brokenSvcDir, "build.json"), "{ not valid json");
    writeMeshTester(brokenMeshDir);
    const brokenSha = commitAll(brokenMeshDir, "broken v1");
    fs.writeFileSync(
      path.join(brokenMeshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "check-broken",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": { source: "./services/api", gitRef: brokenSha },
          },
        },
        null,
        2,
      ),
    );
    try {
      checkMesh(brokenMeshDir, { dockerfileContract: () => {} });
      expect.unreachable("expected checkMesh to reject broken gitRef snapshot");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect(String(error)).toContain("api-prev");
      expect(String(error)).toContain(brokenSha);
      expect((error as ConfigError).context.sourceFile).toContain(".builder/git-sources/");
    }
  });

  it("[GIT11] runMeshServiceTests deduplicates by (source, gitRef, variant), isolates Phase 1 project names with -git-<sha7> and state in sibling state/, and handleMeshDown cleans both", async () => {
    const meshDir = initGitRepo("git11-mesh");
    writeServiceFiles(path.join(meshDir, "services/api"), { name: "api", marker: "v1" });
    writeMeshTester(meshDir);
    const v1Sha = commitAll(meshDir, "v1");
    fs.writeFileSync(
      path.join(meshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "phase1-mesh",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api" },
            "api-prev": { source: "./services/api", gitRef: v1Sha },
            "api-prev-dup": { source: "./services/api", gitRef: v1Sha },
          },
        },
        null,
        2,
      ),
    );

    const seenProjects: string[] = [];
    const seenCwds: string[] = [];
    const fakeUnit = {
      checkPorts: async () => {},
      teardown: async () => {},
      compose: async (_args: readonly string[], yaml: string, cwd: string) => {
        seenProjects.push(String((parseYaml(yaml) as { name: string }).name));
        seenCwds.push(cwd);
        return 0;
      },
    };
    const fakeE2e = {
      checkPorts: async () => {},
      teardown: async () => {},
      finite: { compose: fakeUnit.compose, inspectRunnerExit: () => 0, follow: () => ({ done: Promise.resolve(0), stop: async () => 0 }) },
    };

    const status = await runMeshServiceTests({ projectDir: meshDir }, { unit: fakeUnit, e2e: fakeE2e });
    expect(status).toBe(0);
    const uniqueProjects = [...new Set(seenProjects)];
    expect(uniqueProjects).toHaveLength(4);
    expect(uniqueProjects).toContain("api-test");
    expect(uniqueProjects).toContain("api-e2e");
    expect(uniqueProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-test`);
    expect(uniqueProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-e2e`);

    const materialized = materializeGitSource({
      meshDir,
      sourceFile: path.join(meshDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: v1Sha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    expect(fs.existsSync(path.join(materialized.treeDir, ".builder"))).toBe(false);

    // Delete `.builder/git-sources/` before running `handleMeshDown("test")` and seed both a corrupt and valid orphaned Phase 1 state file:
    fs.rmSync(path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR), { recursive: true, force: true });
    const corruptOrphanStateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, "000000000000-000000000000/state");
    const corruptOrphanStatePath = path.join(corruptOrphanStateDir, ".builder/run.state");
    fs.mkdirSync(path.dirname(corruptOrphanStatePath), { recursive: true });
    fs.writeFileSync(corruptOrphanStatePath, "{ corrupt json");

    const orphanStateDir = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR, "deadbeef1234-abcdef123456/state");
    const orphanStatePath = path.join(orphanStateDir, ".builder/run.state");
    fs.mkdirSync(path.dirname(orphanStatePath), { recursive: true });
    fs.writeFileSync(
      orphanStatePath,
      JSON.stringify({
        version: 3,
        projectName: "api-git-deadbee-test",
        stage: "test-unit",
        projectDir: orphanStateDir,
        allocatedEndpointKeys: ["main.endpoints.http"],
        timestamp: new Date().toISOString(),
      }),
    );
    persistHostPortAllocations(orphanStateDir, new Map([["main.endpoints.http", 20456]]));

    const tornDownProjects: string[] = [];
    const teardownSpy = vi.spyOn(teardownModule, "teardownCompose").mockImplementation(async (_yaml, _dir, opts) => {
      if (opts?.projectName) tornDownProjects.push(opts.projectName);
    });
    try {
      expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0);
      expect(tornDownProjects).toContain("api-test");
      expect(tornDownProjects).toContain("api-e2e");
      expect(tornDownProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-test`);
      expect(tornDownProjects).toContain(`api-git-${v1Sha.slice(0, 7)}-e2e`);
      expect(tornDownProjects).toContain("api-git-deadbee-test");
      expect(fs.existsSync(path.join(materialized.treeDir, "build.json"))).toBe(false);
      expect(fs.existsSync(orphanStatePath)).toBe(false);
      expect(fs.existsSync(path.join(orphanStateDir, ".builder/port-allocations.json"))).toBe(false);

      // One broken gitRef entry in mesh.json must NOT skip sibling teardown:
      tornDownProjects.length = 0;
      fs.writeFileSync(
        path.join(meshDir, "mesh.json"),
        JSON.stringify(
          {
            name: "phase1-mesh",
            services: {
              tester: { compose: "./e2e.yml", service: "runner" },
              api: { source: "./services/api" },
              broken: { source: "../escapes-mesh", gitRef: OTHER_SHA },
            },
          },
          null,
          2,
        ),
      );
      expect(await handleMeshDown("test", { projectDir: meshDir })).toBe(0);
      expect(tornDownProjects).toContain("api-test");
      expect(tornDownProjects).toContain("api-e2e");
    } finally {
      teardownSpy.mockRestore();
    }
  });

  it("[GIT12] exportDockerfile and CLI mesh export dockerfile --json emit materialized tree context and gitRef while keeping service export unchanged", async () => {
    const meshDir = initGitRepo("git12-mesh");
    const svcDir = path.join(meshDir, "services/api");
    writeServiceFiles(svcDir, { name: "api", marker: "v1" });
    fs.writeFileSync(path.join(svcDir, "Dockerfile"), `${basicDockerfile([])}ARG APP_VER=v1\n`);
    writeMeshTester(meshDir);
    const v1Sha = commitAll(meshDir, "v1");

    fs.writeFileSync(path.join(svcDir, "Dockerfile"), `${basicDockerfile([])}ARG APP_VER=v2\n`);
    fs.writeFileSync(
      path.join(meshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "export-mesh",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            api: { source: "./services/api" },
            "api-prev": { source: "./services/api", gitRef: v1Sha },
          },
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(
      path.join(meshDir, "e2e.yml"),
      'services:\n  runner:\n    build:\n      context: .\n      dockerfile: Dockerfile.tester\n',
    );
    fs.writeFileSync(path.join(meshDir, "Dockerfile.tester"), "FROM node:22-alpine\n");

    const pinnedOut = path.join(meshDir, "out/Dockerfile.prev");
    const pinnedJson = await captureCliStdout([
      "node",
      "builder",
      "mesh",
      "export",
      "dockerfile",
      "api-prev",
      "prod",
      "--out",
      pinnedOut,
      "--json",
      "-C",
      meshDir,
    ]);
    const pinnedMeta = JSON.parse(pinnedJson) as Record<string, unknown>;
    expect(pinnedMeta.gitRef).toBe(v1Sha);
    expect(String(pinnedMeta.context)).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);
    expect(fs.readFileSync(pinnedOut, "utf8")).toContain("ARG APP_VER=v1");

    const workingMeta = JSON.parse(
      await captureCliStdout([
        "node",
        "builder",
        "mesh",
        "export",
        "dockerfile",
        "api",
        "prod",
        "--out",
        path.join(meshDir, "out/Dockerfile.curr"),
        "--json",
        "-C",
        meshDir,
      ]),
    ) as Record<string, unknown>;
    expect(workingMeta.gitRef).toBeNull();

    const testerMeta = JSON.parse(
      await captureCliStdout([
        "node",
        "builder",
        "mesh",
        "export",
        "dockerfile",
        "tester",
        "e2e",
        "--out",
        path.join(meshDir, "out/Dockerfile.tester"),
        "--json",
        "-C",
        meshDir,
      ]),
    ) as Record<string, unknown>;
    expect(testerMeta.gitRef).toBeNull();

    const serviceMeta = JSON.parse(
      await captureCliStdout([
        "node",
        "builder",
        "service",
        "export",
        "dockerfile",
        "prod",
        "--out",
        path.join(svcDir, "out/Dockerfile.svc"),
        "--json",
        "-C",
        svcDir,
      ]),
    ) as Record<string, unknown>;
    expect("gitRef" in serviceMeta).toBe(false);
  });

  it("[GIT13] pruneGitSourceCache and handlePrune clean stale snapshots, protect active mesh/run-state snapshots, respect --dry-run, skip on --lifecycle, and no-op outside a mesh", async () => {
    const meshDir = initGitRepo("git13-mesh");
    const nonMeshDir = trackDir(fixtureDir("git13-nonmesh"));
    writeServiceFiles(path.join(meshDir, "services/api"), { name: "api" });
    writeMeshTester(meshDir);
    const activeSha = commitAll(meshDir, "active");

    fs.writeFileSync(
      path.join(meshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "prune-mesh",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": { source: "./services/api", gitRef: activeSha },
          },
        },
        null,
        2,
      ),
    );

    const active = materializeGitSource({
      meshDir,
      sourceFile: path.join(meshDir, "mesh.json"),
      alias: "api-prev",
      sourcePath: "./services/api",
      gitRef: activeSha,
      sourceConfigPath: "services.api-prev.source",
      gitRefConfigPath: "services.api-prev.gitRef",
    });
    const cacheBase = path.join(meshDir, GIT_SOURCES_CACHE_RELATIVE_DIR);
    const activeKey = active.cacheKey;
    const staleKey = "111111111111-111111111111";
    const stateKey = "222222222222-222222222222";
    const phase1Key = "333333333333-333333333333";

    for (const key of [staleKey, stateKey, phase1Key]) {
      const dir = path.join(cacheBase, key);
      fs.mkdirSync(path.join(dir, "tree"), { recursive: true });
      fs.mkdirSync(path.join(dir, "state/.builder"), { recursive: true });
      fs.writeFileSync(path.join(dir, MATERIALIZED_MARKER_FILENAME), "{}\n");
    }
    fs.mkdirSync(path.join(meshDir, ".builder"), { recursive: true });
    fs.writeFileSync(
      path.join(meshDir, ".builder/run.state"),
      JSON.stringify({
        version: 3,
        projectName: "prune-mesh",
        stage: "dev",
        projectDir: meshDir,
        timestamp: new Date().toISOString(),
        referencedGitSourceKeys: [stateKey],
      }),
    );
    fs.writeFileSync(
      path.join(cacheBase, phase1Key, "state/.builder/run.state"),
      JSON.stringify({
        version: 3,
        projectName: "api-git-3333333-test",
        stage: "test-unit",
        projectDir: path.join(cacheBase, phase1Key, "state"),
        timestamp: new Date().toISOString(),
      }),
    );

    const fakeSpawn: DockerPruneSpawner = () => ({ status: 0, stdout: "", stderr: "" });

    await handlePrune({ projectDir: meshDir, lifecycle: "test" }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(true);

    await handlePrune({ projectDir: meshDir, dryRun: true }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(true);

    await handlePrune({ projectDir: meshDir }, fakeSpawn);
    expect(fs.existsSync(path.join(cacheBase, staleKey))).toBe(false);
    expect(fs.existsSync(path.join(cacheBase, activeKey))).toBe(true);
    expect(fs.existsSync(path.join(cacheBase, stateKey))).toBe(true);
    expect(fs.existsSync(path.join(cacheBase, phase1Key))).toBe(true);

    expect(await handlePrune({ projectDir: nonMeshDir }, fakeSpawn)).toBe(0);

    // Per-stage resilience: valid prod gitRef stays protected even when e2e overlay has an immutability error:
    fs.writeFileSync(
      path.join(meshDir, "mesh.json"),
      JSON.stringify(
        {
          name: "prune-mesh",
          services: {
            tester: { compose: "./e2e.yml", service: "runner" },
            "api-prev": { source: "./services/api", gitRef: activeSha },
          },
          e2e: {
            services: {
              "api-prev": { gitRef: OTHER_SHA },
            },
          },
        },
        null,
        2,
      ),
    );
    const resilientPlan = planGitSourceCachePrune(meshDir);
    expect(resilientPlan?.referencedKeys.has(activeKey)).toBe(true);
  });
});
