import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { compileServiceComposition } from "../../../src/core/composition/compileServiceComposition.js";
import { runMeshTest } from "../../../src/core/mesh/runners/runMeshTest.js";
import { runServiceModule } from "../../../src/core/runners/runServiceModule.js";
import { runTest } from "../../../src/core/runners/runTest.js";
import { runTestE2e } from "../../../src/core/runners/runTestE2e.js";
import { deriveProjectName } from "../../../src/utils/projectName.js";
import { readRunState } from "../../../src/utils/runState.js";
import { teardownCompose } from "../../../src/core/teardownCompose.js";
import { dockerFixture, imagesByProject, statusByProject, write } from "./support.js";

const BIN = path.resolve("dist/bin.js");

function removeImage(tag: string): void {
  spawnSync("docker", ["image", "rm", "-f", tag], { encoding: "utf8" });
}

async function cleanupProjects(root: string, projectNames: readonly string[]): Promise<void> {
  for (const projectName of projectNames) {
    const leftovers = statusByProject(projectName);
    const images = imagesByProject(projectName);
    if ([...leftovers.containers, ...leftovers.networks, ...leftovers.volumes, ...images].length > 0) {
      await teardownCompose("", root, {
        projectName,
        removeVolumes: true,
        removeImages: "local",
        silent: true,
      });
    }
    const remaining = imagesByProject(projectName);
    if (remaining.length > 0) {
      spawnSync("docker", ["image", "rm", "-f", ...remaining], { encoding: "utf8" });
    }
  }
}

describe("V5 real-Docker acceptance tests", () => {
  it("[EXP27] CLI export dockerfile --json builds dormant ordinary module and mesh tester", () => {
    const f = dockerFixture("v5-exp27");
    const jobTag = `${f.name}-job-export:test`;
    const testerTag = `${f.name}-tester-export:test`;
    try {
      const build = {
        name: f.name,
        services: {
          main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
          tester: { compose: "e2e/compose.yml", service: "runner" },
          job: { compose: "job.yml", service: "job" },
        },
      };
      write(f, "build.json", JSON.stringify(build, null, 2));
      write(f, "e2e/compose.yml", stringify({ services: { runner: { image: f.image, command: ["sh", "-c", "exit 0"] } } }));
      write(f, "job.yml", stringify({
        services: {
          job: {
            build: { context: ".", dockerfile: "Dockerfile.job", args: { JOB_NAME: "nightly-seed" } },
          },
        },
      }));
      write(f, "Dockerfile.job", `FROM ${f.image}\nARG JOB_NAME\nENV JOB_NAME=$JOB_NAME\nCMD ["sh", "-c", "echo $JOB_NAME"]\n`);

      const jobOut = path.join(f.root, "out/Dockerfile.job");
      const jobExport = spawnSync(
        "node",
        [BIN, "service", "export", "dockerfile", "prod", "--service", "job", "--out", jobOut, "--json", "-C", f.root],
        { encoding: "utf8" },
      );
      expect(jobExport.status, jobExport.stderr).toBe(0);
      const jobMeta = JSON.parse(jobExport.stdout) as { context: string; dockerfile: string; service: string; dockerignore: string | null };
      expect(jobMeta.service).toBe("job");
      expect(jobMeta.dockerfile).toBe(jobOut);
      const jobCtx = path.resolve(f.root, jobMeta.context);
      expect(spawnSync("docker", ["build", "-t", jobTag, "-f", jobOut, jobCtx], { encoding: "utf8" }).status).toBe(0);
      const jobRun = spawnSync("docker", ["run", "--rm", jobTag], { encoding: "utf8" });
      expect(jobRun.status).toBe(0);
      expect(jobRun.stdout.trim()).toBe("nightly-seed");

      const meshDir = path.join(f.root, "mesh");
      const svcDir = path.join(meshDir, "svc");
      fs.mkdirSync(path.join(svcDir, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(svcDir, "build.json"), JSON.stringify(build, null, 2));
      fs.writeFileSync(path.join(svcDir, "Dockerfile"), fs.readFileSync(path.join(f.root, "Dockerfile"), "utf8"));
      fs.writeFileSync(path.join(svcDir, "e2e/compose.yml"), fs.readFileSync(path.join(f.root, "e2e/compose.yml"), "utf8"));
      fs.writeFileSync(path.join(meshDir, "tester.yml"), stringify({
        services: {
          runner: {
            build: { context: ".", dockerfile: "Dockerfile.tester", args: { SUITE_NAME: "mesh-e2e" } },
          },
        },
      }));
      fs.writeFileSync(path.join(meshDir, "Dockerfile.tester"), `FROM ${f.image}\nARG SUITE_NAME\nENV SUITE_NAME=$SUITE_NAME\nCMD ["sh", "-c", "echo $SUITE_NAME"]\n`);
      fs.writeFileSync(path.join(meshDir, "mesh.json"), JSON.stringify({
        name: `${f.name}-mesh`,
        services: {
          svc: { source: "./svc" },
          tester: { compose: "tester.yml", service: "runner" },
        },
      }));

      const testerOut = path.join(meshDir, "out/Dockerfile.tester");
      const testerExport = spawnSync(
        "node",
        [BIN, "mesh", "export", "dockerfile", "tester", "e2e", "--out", testerOut, "--json", "-C", meshDir],
        { encoding: "utf8" },
      );
      expect(testerExport.status, testerExport.stderr).toBe(0);
      const testerMeta = JSON.parse(testerExport.stdout) as { context: string; dockerfile: string; service: string };
      expect(testerMeta.service).toBe("tester");
      const testerCtx = path.resolve(meshDir, testerMeta.context);
      expect(spawnSync("docker", ["build", "-t", testerTag, "-f", testerOut, testerCtx], { encoding: "utf8" }).status).toBe(0);
      const testerRun = spawnSync("docker", ["run", "--rm", testerTag], { encoding: "utf8" });
      expect(testerRun.status).toBe(0);
      expect(testerRun.stdout.trim()).toBe("mesh-e2e");
    } finally {
      removeImage(jobTag);
      removeImage(testerTag);
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("[VAR15] multi-variant service test loop and mesh dual-mount variants pass and clean up images", async () => {
    const f = dockerFixture("v5-var15");
    const meshDir = path.join(f.root, "mesh");
    const svcDir = path.join(meshDir, "fe");
    const meshName = `${f.name}-mesh`;
    const webProjects = [
      deriveProjectName(f.name, "test", undefined, { variant: "web" }),
      deriveProjectName(f.name, "e2e", undefined, { variant: "web" }),
    ];
    const adminProjects = [
      deriveProjectName(f.name, "test", undefined, { variant: "admin" }),
      deriveProjectName(f.name, "e2e", undefined, { variant: "admin" }),
    ];
    const meshProject = deriveProjectName(meshName, "e2e");
    try {
      const serverPy = [
        "import http.server, os, signal",
        "signal.signal(signal.SIGTERM, lambda *_: os._exit(0))",
        "signal.signal(signal.SIGINT, lambda *_: os._exit(0))",
        "class H(http.server.BaseHTTPRequestHandler):",
        "    def do_GET(self):",
        "        self.send_response(200)",
        "        self.end_headers()",
        "        self.wfile.write(os.environ['APP_VARIANT'].encode())",
        "    def log_message(self, *args):",
        "        pass",
        "http.server.HTTPServer(('0.0.0.0', 3100), H).serve_forever()",
        "",
      ].join("\n");
      const df = [
        `FROM ${f.image} AS dev`,
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        "ARG APP_VARIANT=unset",
        "ENV APP_VARIANT=$APP_VARIANT",
        "COPY server.py /tmp/server.py",
        'CMD ["python", "/tmp/server.py"]',
        'HEALTHCHECK --interval=1s --timeout=1s --retries=5 CMD python -c "import urllib.request; urllib.request.urlopen(\'http://127.0.0.1:3100/\',timeout=1)"',
        "FROM dev AS test",
        'CMD ["sh", "-c", "test -n \\"$APP_VARIANT\\""]',
        "FROM dev AS prod",
        "",
      ].join("\n");
      const build = {
        name: f.name,
        services: {
          main: { endpoints: { http: { port: 3100, publicPort: "AUTO", primary: true, scheme: "http" } } },
          tester: {
            compose: "e2e/compose.yml",
            service: "runner",
            env: { TARGET_URL: "${main.endpoints.http.public_url}" },
          },
        },
        variants: {
          admin: {
            services: {
              main: { buildArgs: { APP_VARIANT: "admin" } },
              tester: { env: { EXPECTED: "admin" } },
            },
          },
          web: {
            services: {
              main: { buildArgs: { APP_VARIANT: "web" } },
              tester: { env: { EXPECTED: "web" } },
            },
          },
        },
      };
      write(f, "build.json", JSON.stringify(build, null, 2));
      write(f, "Dockerfile", df);
      write(f, "server.py", serverPy);
      write(f, "e2e/compose.yml", stringify({
        services: {
          runner: {
            image: f.image,
            command: ["python", "-c", "import os,urllib.request; got=urllib.request.urlopen(os.environ['TARGET_URL'],timeout=5).read().decode(); assert got==os.environ['EXPECTED'], (got, os.environ['EXPECTED'])"],
          },
        },
      }));

      expect(await runTest({ projectDir: f.root, debug: false, detach: false, cleanImages: true })).toBe(0);
      for (const proj of [...webProjects, ...adminProjects]) {
        expect(imagesByProject(proj)).toEqual([]);
      }

      fs.mkdirSync(path.join(svcDir, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(svcDir, "build.json"), JSON.stringify(build, null, 2));
      fs.writeFileSync(path.join(svcDir, "Dockerfile"), df);
      fs.writeFileSync(path.join(svcDir, "server.py"), serverPy);
      fs.writeFileSync(path.join(svcDir, "e2e/compose.yml"), fs.readFileSync(path.join(f.root, "e2e/compose.yml"), "utf8"));
      fs.writeFileSync(path.join(meshDir, "tester.yml"), stringify({
        services: {
          runner: {
            image: f.image,
            command: ["python", "-c", "import os,urllib.request; a=urllib.request.urlopen(os.environ['ADMIN_URL'],timeout=5).read().decode(); w=urllib.request.urlopen(os.environ['WEB_URL'],timeout=5).read().decode(); assert a=='admin' and w=='web', (a,w)"],
          },
        },
      }));
      fs.writeFileSync(path.join(meshDir, "mesh.json"), JSON.stringify({
        name: meshName,
        services: {
          admin: { source: "./fe", variant: "admin", publish: ["main.endpoints.http"] },
          web: { source: "./fe", variant: "web", publish: ["main.endpoints.http"] },
          tester: {
            compose: "tester.yml",
            service: "runner",
            env: {
              ADMIN_URL: "${admin.source.main.endpoints.http.public_url}",
              WEB_URL: "${web.source.main.endpoints.http.public_url}",
            },
          },
        },
      }));

      expect(await runMeshTest({ projectDir: meshDir, debug: false, detach: false, cleanImages: true })).toBe(0);
      expect(imagesByProject(meshProject)).toEqual([]);
    } finally {
      await cleanupProjects(f.root, [...webProjects, ...adminProjects]);
      await cleanupProjects(meshDir, [meshProject]);
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }, 120_000);

  it("[DRM15] dormant tester.requisites prerequisite runs only in e2e and gates tester", async () => {
    const f = dockerFixture("v5-drm15");
    const e2eProject = deriveProjectName(f.name, "e2e");
    try {
      const build = {
        name: f.name,
        services: {
          main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
          tester: { compose: "e2e/compose.yml", service: "runner", requisites: { prep: "prerequisite" } },
          prep: { compose: "prep.yml", service: "prep" },
        },
      };
      write(f, "build.json", JSON.stringify(build, null, 2));
      write(f, "e2e/compose.yml", stringify({ services: { runner: { image: f.image, command: ["sh", "-c", "exit 0"] } } }));
      write(f, "prep.yml", stringify({ services: { prep: { image: f.image, command: ["sh", "-c", "exit 0"] } } }));

      const prod = compileServiceComposition("prod", f.root, { validationMode: true });
      expect(prod.modules.size).toBe(0);

      expect(await runTestE2e({ projectDir: f.root, debug: false, detach: false, cleanImages: true })).toBe(0);
      expect(imagesByProject(e2eProject)).toEqual([]);

      write(f, "prep.yml", stringify({ services: { prep: { image: f.image, command: ["sh", "-c", "exit 9"] } } }));
      expect(await runTestE2e({ projectDir: f.root, debug: false, detach: false, cleanImages: true })).not.toBe(0);
      expect(imagesByProject(e2eProject)).toEqual([]);
    } finally {
      await cleanupProjects(f.root, [e2eProject]);
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  });

  it("[DRM16] runServiceModule runs dormant module with dependencies and propagates exit codes", async () => {
    const f = dockerFixture("v5-drm16");
    const runProject = deriveProjectName(f.name, "prod", undefined, { runService: "migrate" });
    try {
      const build = {
        name: f.name,
        services: {
          main: { endpoints: { http: { port: 3100, primary: true, scheme: "http" } } },
          tester: { compose: "e2e/compose.yml", service: "runner" },
          db: { compose: "db.yml", service: "db", endpoints: { http: { service: "db", port: 3100, primary: true, scheme: "http" } } },
          migrate: {
            compose: "migrate.yml",
            service: "migrate",
            requisites: { db: "dependency" },
            env: { DB_URL: "${db.endpoints.http.network_url}/health" },
          },
        },
      };
      write(f, "build.json", JSON.stringify(build, null, 2));
      write(f, "e2e/compose.yml", stringify({ services: { runner: { image: f.image, command: ["sh", "-c", "exit 0"] } } }));
      write(f, "db.yml", stringify({
        services: {
          db: {
            image: f.image,
            command: ["python", "/runtime/serve.py"],
            healthcheck: { test: ["CMD", "python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3100/health',timeout=1)"], interval: "1s", timeout: "1s", retries: 5 },
          },
        },
      }));
      write(f, "migrate.yml", stringify({
        services: {
          migrate: {
            image: f.image,
            command: ["python", "-c", "import os,urllib.request; urllib.request.urlopen(os.environ['DB_URL'],timeout=5)"],
          },
        },
      }));

      expect(await runServiceModule({ service: "migrate", stage: "prod", projectDir: f.root, debug: false, cleanImages: true })).toBe(0);
      expect(imagesByProject(runProject)).toEqual([]);
      expect(readRunState(f.root)).toBeNull();

      write(f, "migrate.yml", stringify({ services: { migrate: { image: f.image, command: ["sh", "-c", "exit 6"] } } }));
      expect(await runServiceModule({ service: "migrate", stage: "prod", projectDir: f.root, debug: false, cleanImages: true })).toBe(6);
      expect(imagesByProject(runProject)).toEqual([]);
    } finally {
      await cleanupProjects(f.root, [runProject]);
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  });
});
