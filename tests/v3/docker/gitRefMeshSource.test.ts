import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { materializeGitSource } from "../../../src/core/mesh/materializeGitSource.js";
import { runMeshTest } from "../../../src/core/mesh/runners/runMeshTest.js";
import { deriveProjectName } from "../../../src/utils/projectName.js";
import { dockerFixture, imagesByProject, statusByProject, write } from "./support.js";

const BIN = path.resolve("dist/bin.js");

function runGit(cwd: string, args: readonly string[]): string {
  const result = spawnSync("git", [...args], { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function initRepo(dir: string): void {
  runGit(dir, ["init"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
}

function commitAll(dir: string, message: string): string {
  runGit(dir, ["add", "-A"]);
  runGit(dir, ["commit", "-m", message]);
  return runGit(dir, ["rev-parse", "HEAD"]);
}

describe("V5.1 gitRef real-Docker acceptance tests", () => {
  it("[GIT14] dual-version mesh (working tree + gitRef) passes full runMeshTest Phase 1 and Phase 2 with isolated state and zero leaked resources", async () => {
    const f = dockerFixture("v51-git14");
    const apiName = `${f.name}-api`;
    const meshName = `${f.name}-mesh`;
    try {
      initRepo(f.root);
      const serverScript = (version: string) =>
        [
          "import http.server, os, signal",
          "signal.signal(signal.SIGTERM, lambda *_: os._exit(0))",
          "signal.signal(signal.SIGINT, lambda *_: os._exit(0))",
          "class H(http.server.BaseHTTPRequestHandler):",
          "    def do_GET(self):",
          "        self.send_response(200)",
          "        self.end_headers()",
          `        self.wfile.write(b"${version}")`,
          "    def log_message(self, *a): pass",
          'http.server.HTTPServer(("0.0.0.0", 3100), H).serve_forever()',
          "",
        ].join("\n");

      write(f, "services/api/server.py", serverScript("v1"));
      write(
        f,
        "services/api/Dockerfile",
        [
          `FROM ${f.image} AS dev`,
          "ARG EXEC_MODE",
          "ARG INFRA_MODE",
          "COPY server.py /app/server.py",
          'CMD ["python", "/app/server.py"]',
          'HEALTHCHECK --interval=1s --timeout=1s --retries=10 CMD python -c "import urllib.request; urllib.request.urlopen(\'http://127.0.0.1:3100/\', timeout=1)"',
          "FROM dev AS test",
          'CMD ["python", "-c", "print(\'unit-ok\')"]',
          "FROM dev AS prod",
          "",
        ].join("\n"),
      );
      write(
        f,
        "services/api/build.json",
        JSON.stringify(
          {
            name: apiName,
            services: {
              main: { endpoints: { http: { port: 3100, publicPort: "AUTO", primary: true, scheme: "http" } } },
              tester: { compose: "e2e/compose.yml", service: "runner", env: { TARGET_URL: "${main.endpoints.http.public_url}" } },
            },
          },
          null,
          2,
        ),
      );
      write(
        f,
        "services/api/e2e/compose.yml",
        stringify({
          services: {
            runner: {
              image: f.image,
              command: [
                "python",
                "-c",
                "import os, urllib.request; body=urllib.request.urlopen(os.environ['TARGET_URL'], timeout=5).read().decode(); assert body in ('v1','v2'), body; print('svc-e2e', body)",
              ],
            },
          },
        }),
      );
      const v1Sha = commitAll(f.root, "api v1");

      // Advance working tree to v2.
      write(f, "services/api/server.py", serverScript("v2"));
      write(
        f,
        "e2e.yml",
        stringify({
          services: {
            runner: {
              image: f.image,
              command: [
                "python",
                "-c",
                "import os, urllib.request; v1=urllib.request.urlopen(os.environ['PREV_URL'], timeout=5).read().decode(); v2=urllib.request.urlopen(os.environ['CURR_URL'], timeout=5).read().decode(); assert v1=='v1' and v2=='v2', (v1, v2); print('mesh-e2e-ok', v1, v2)",
              ],
            },
          },
        }),
      );
      write(
        f,
        "mesh.json",
        JSON.stringify(
          {
            name: meshName,
            services: {
              tester: {
                compose: "./e2e.yml",
                service: "runner",
                env: {
                  PREV_URL: "${api-prev.source.main.endpoints.http.public_url}",
                  CURR_URL: "${api.source.main.endpoints.http.public_url}",
                },
              },
              api: { source: "./services/api", publish: ["main.endpoints.http"] },
              "api-prev": { source: "./services/api", gitRef: v1Sha, publish: ["main.endpoints.http"] },
            },
          },
          null,
          2,
        ),
      );
      commitAll(f.root, "mesh with v1 and v2");

      const status = await runMeshTest({ projectDir: f.root, debug: false, detach: false, cleanImages: true });
      expect(status).toBe(0);

      for (const projectName of [
        deriveProjectName(apiName, "test"),
        deriveProjectName(apiName, "e2e"),
        deriveProjectName(apiName, "test", undefined, { gitRef: v1Sha }),
        deriveProjectName(apiName, "e2e", undefined, { gitRef: v1Sha }),
        deriveProjectName(meshName, "e2e"),
      ]) {
        expect(imagesByProject(projectName)).toEqual([]);
        const leftovers = statusByProject(projectName);
        expect([...leftovers.containers, ...leftovers.networks, ...leftovers.volumes]).toEqual([]);
      }

      const materialized = materializeGitSource({
        meshDir: f.root,
        sourceFile: path.join(f.root, "mesh.json"),
        alias: "api-prev",
        sourcePath: "./services/api",
        gitRef: v1Sha,
        sourceConfigPath: "services.api-prev.source",
        gitRefConfigPath: "services.api-prev.gitRef",
      });
      expect(fs.existsSync(path.join(materialized.treeDir, ".builder"))).toBe(false);
    } finally {
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }, 120_000);

  it("[GIT15] built CLI mesh export dockerfile --json builds exact gitRef image from materialized context", () => {
    const f = dockerFixture("v51-git15");
    const imageTag = `builder-git15-${f.nonce}:test`;
    try {
      initRepo(f.root);
      write(
        f,
        "services/api/build.json",
        JSON.stringify(
          {
            name: `${f.name}-api`,
            services: {
              main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
              tester: { compose: "e2e/compose.yml", service: "runner" },
            },
          },
          null,
          2,
        ),
      );
      write(
        f,
        "services/api/Dockerfile",
        [
          `FROM ${f.image} AS dev`,
          "ARG EXEC_MODE",
          "ARG INFRA_MODE",
          'CMD ["python", "-c", "print(\'v1-baked\')"]',
          "HEALTHCHECK CMD true",
          "FROM dev AS test",
          'CMD ["python", "-c", "print(\'unit\')"]',
          "FROM dev AS prod",
          "",
        ].join("\n"),
      );
      write(
        f,
        "services/api/e2e/compose.yml",
        stringify({ services: { runner: { image: f.image, command: ["python", "-c", "print('ok')"] } } }),
      );
      const v1Sha = commitAll(f.root, "api v1");

      // Modify working tree so it differs from v1Sha.
      write(
        f,
        "services/api/Dockerfile",
        [
          `FROM ${f.image} AS dev`,
          "ARG EXEC_MODE",
          "ARG INFRA_MODE",
          'CMD ["python", "-c", "print(\'v2-working-tree\')"]',
          "HEALTHCHECK CMD true",
          "FROM dev AS test",
          'CMD ["python", "-c", "print(\'unit\')"]',
          "FROM dev AS prod",
          "",
        ].join("\n"),
      );
      write(
        f,
        "e2e.yml",
        stringify({ services: { runner: { image: f.image, command: ["python", "-c", "print('ok')"] } } }),
      );
      write(
        f,
        "mesh.json",
        JSON.stringify(
          {
            name: `${f.name}-mesh`,
            services: {
              tester: { compose: "./e2e.yml", service: "runner" },
              "api-prev": { source: "./services/api", gitRef: v1Sha },
            },
          },
          null,
          2,
        ),
      );

      const outPath = path.join(f.root, "out/Dockerfile.api-prev");
      const exported = spawnSync(
        "node",
        [BIN, "mesh", "export", "dockerfile", "api-prev", "prod", "--out", outPath, "--json", "-C", f.root],
        { encoding: "utf8" },
      );
      expect(exported.status, exported.stderr).toBe(0);
      const meta = JSON.parse(exported.stdout) as {
        context: string;
        dockerfile: string;
        service: string;
        gitRef: string | null;
      };
      expect(meta.gitRef).toBe(v1Sha);
      expect(meta.service).toBe("main");
      expect(meta.context).toMatch(/^\.builder\/git-sources\/[0-9a-f]{12}-[0-9a-f]{12}\/tree$/);

      const buildCtx = path.resolve(f.root, meta.context);
      const built = spawnSync("docker", ["build", "-t", imageTag, "-f", outPath, buildCtx], { encoding: "utf8" });
      expect(built.status, built.stderr).toBe(0);

      const run = spawnSync("docker", ["run", "--rm", imageTag], { encoding: "utf8" });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout.trim()).toBe("v1-baked");
    } finally {
      spawnSync("docker", ["image", "rm", "-f", imageTag], { encoding: "utf8" });
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }, 120_000);
});
