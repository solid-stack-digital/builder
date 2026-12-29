import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { meshSchema } from "../../src/core/mesh/meshSchema.js";
import { resolveMeshStage } from "../../src/core/config/resolveMeshStage.js";
import { generateV3Schemas } from "../../scripts/generate-schemas.js";
import { materializeGitSource } from "../../src/core/mesh/materializeGitSource.js";
import { resolveMeshSourceLocation } from "../../src/core/mesh/resolveMeshSourceLocation.js";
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
