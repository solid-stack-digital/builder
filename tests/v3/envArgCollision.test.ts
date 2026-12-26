import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { compileServiceComposition } from "../../src/core/composition/compileServiceComposition.js";
import { validateDormantServiceModules } from "../../src/core/composition/validateDormantModules.js";
import { resolveBuildStage } from "../../src/core/config/resolveBuildStage.js";
import { compileMeshComposition } from "../../src/core/mesh/compileMeshComposition.js";
import { basicBuild } from "./support/fixtures.js";
import type { BuildJson, OrdinaryService } from "../../src/types/index.js";

function makeTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `builder-v5-col-${prefix}-`));
}

function writeProject(dir: string, build: BuildJson, dockerfile: string, extras: Record<string, string> = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "build.json"), JSON.stringify(build, null, 2));
  fs.writeFileSync(path.join(dir, "Dockerfile"), dockerfile);
  for (const [rel, content] of Object.entries(extras)) {
    const target = path.join(dir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
}

const BASE_MAIN_DF = [
  "FROM alpine AS base",
  "ARG EXEC_MODE",
  "ARG INFRA_MODE",
  "FROM base AS dev",
  "CMD [\"sh\", \"-c\", \"echo dev\"]",
  "FROM base AS test",
  "ARG TEST_ONLY=1",
  "CMD [\"sh\", \"-c\", \"echo test\"]",
  "FROM base AS prod",
  "ARG BUILD_TOKEN=abc",
  "HEALTHCHECK CMD true",
  "CMD [\"sh\", \"-c\", \"echo prod\"]",
  "",
].join("\n");

describe("V5 runtime env vs Dockerfile ARG collision checks", () => {
  it("[COL01] main build.json env colliding with Dockerfile ARG fails with ConfigError", () => {
    const root = makeTemp("col01");
    try {
      const build = basicBuild();
      build.services.main.env = { BUILD_TOKEN: "runtime-value" };
      writeProject(root, build, BASE_MAIN_DF);
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/BUILD_TOKEN.*collides with Dockerfile ARG.*prod/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL02] .env.<stage> and override environment collide in closure; unrelated stage ARG ignored", () => {
    const root = makeTemp("col02");
    try {
      const build = basicBuild();
      build.services.main.env = { TEST_ONLY: "allowed-in-prod" };
      writeProject(root, build, BASE_MAIN_DF);
      expect(() => compileServiceComposition("prod", root, { validationMode: true })).not.toThrow();

      const buildDotenv = basicBuild();
      writeProject(root, buildDotenv, BASE_MAIN_DF, { ".env.prod": "BUILD_TOKEN=from-dotenv\n" });
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/BUILD_TOKEN.*collides with Dockerfile ARG/);

      const buildOverride = basicBuild();
      buildOverride.services.main["override-compose"] = "override.yml";
      writeProject(root, buildOverride, BASE_MAIN_DF, {
        "override.yml": stringify({ services: { main: { environment: { BUILD_TOKEN: "from-override" } } } }),
      });
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/BUILD_TOKEN.*collides with Dockerfile ARG/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL03] mesh.json extends.main.env colliding with closure ARG points to mesh.json", () => {
    const root = makeTemp("col03");
    try {
      const svcDir = path.join(root, "svc");
      const build = basicBuild();
      build.name = "svc";
      writeProject(svcDir, build, BASE_MAIN_DF, {
        "tester.yml": stringify({ services: { tester: { image: "alpine" } } }),
      });
      fs.writeFileSync(path.join(root, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "mesh.json"), JSON.stringify({
        name: "mesh",
        services: {
          api: {
            source: "./svc",
            extends: { main: { env: { BUILD_TOKEN: "mesh-collision" } } },
          },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }));
      expect(() => compileMeshComposition("prod", root, { validationMode: true }))
        .toThrow(/mesh\.json.*BUILD_TOKEN|BUILD_TOKEN.*collides with Dockerfile ARG/s);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL04] ordinary module and tester collide with local Dockerfile ARG; image-only skipped", () => {
    const root = makeTemp("col04");
    try {
      const build = basicBuild();
      build.services.worker = { compose: "worker.yml", service: "worker", env: { WORKER_ARG: "oops" } } as OrdinaryService;
      build.services.cache = { compose: "cache.yml", service: "cache", env: { ANYTHING: "ok" } } as OrdinaryService;
      build.services.main.requisites = { worker: "requirement", cache: "requirement" };
      writeProject(root, build, BASE_MAIN_DF, {
        "worker.yml": stringify({ services: { worker: { build: { context: ".", dockerfile: "Dockerfile.worker" } } } }),
        "Dockerfile.worker": "FROM alpine\nARG WORKER_ARG=default\nCMD [\"echo\", \"ok\"]\n",
        "cache.yml": stringify({ services: { cache: { image: "redis:7" } } }),
      });
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/WORKER_ARG.*collides with Dockerfile ARG/);

      const testerCol = basicBuild();
      testerCol.services.tester = { compose: "tester.yml", service: "tester", env: { TESTER_ARG: "oops" } };
      writeProject(root, testerCol, BASE_MAIN_DF, {
        "tester.yml": stringify({ services: { tester: { build: { context: ".", dockerfile: "Dockerfile.tester" } } } }),
        "Dockerfile.tester": "FROM alpine\nARG TESTER_ARG=default\nCMD [\"echo\", \"ok\"]\n",
      });
      expect(() => compileServiceComposition("e2e", root, { validationMode: true }))
        .toThrow(/TESTER_ARG.*collides with Dockerfile ARG/);

      // Multi-service ordinary module: helper container env collides with helper Dockerfile ARG.
      const multiOrd = basicBuild();
      multiOrd.services.worker = { compose: "worker.yml", service: "worker" } as OrdinaryService;
      multiOrd.services.main.requisites = { worker: "requirement" };
      writeProject(root, multiOrd, BASE_MAIN_DF, {
        "worker.yml": stringify({
          services: {
            worker: { image: "alpine" },
            sidecar: {
              build: { context: ".", dockerfile: "Dockerfile.sidecar" },
              environment: { SIDECAR_ARG: "oops" },
            },
          },
        }),
        "Dockerfile.sidecar": "FROM alpine\nARG SIDECAR_ARG=default\nCMD [\"echo\", \"ok\"]\n",
      });
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/SIDECAR_ARG.*collides with Dockerfile ARG/);

      // Multi-service tester: helper container env collides with helper Dockerfile ARG.
      const multiTester = basicBuild();
      multiTester.services.tester = { compose: "tester.yml", service: "runner" };
      writeProject(root, multiTester, BASE_MAIN_DF, {
        "tester.yml": stringify({
          services: {
            runner: { image: "alpine" },
            helper: {
              build: { context: ".", dockerfile: "Dockerfile.helper" },
              environment: { HELPER_ARG: "oops" },
            },
          },
        }),
        "Dockerfile.helper": "FROM alpine\nARG HELPER_ARG=default\nCMD [\"echo\", \"ok\"]\n",
      });
      expect(() => compileServiceComposition("e2e", root, { validationMode: true }))
        .toThrow(/HELPER_ARG.*collides with Dockerfile ARG/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL05] predefined, platform, and Builder-injected PORT on main are exempt", () => {
    const root = makeTemp("col05");
    try {
      const df = [
        "FROM alpine AS base",
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        "ARG PORT=3000",
        "ARG TARGETPLATFORM",
        "ARG HTTP_PROXY",
        "FROM base AS dev",
        "CMD [\"echo\", \"dev\"]",
        "FROM base AS test",
        "CMD [\"echo\", \"test\"]",
        "FROM base AS prod",
        "HEALTHCHECK CMD true",
        "CMD [\"echo\", \"ok\"]",
        "",
      ].join("\n");
      const build = basicBuild();
      build.services.main.env = { TARGETPLATFORM: "linux/amd64", HTTP_PROXY: "http://proxy:8080" };
      writeProject(root, build, df);
      expect(() => compileServiceComposition("prod", root, { validationMode: true })).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL06] Dockerfile ARG + ENV without user runtime env passes", () => {
    const root = makeTemp("col06");
    try {
      const df = [
        "FROM alpine AS base",
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        "ARG APP_VARIANT=web",
        "ENV APP_VARIANT=$APP_VARIANT",
        "FROM base AS dev",
        "CMD [\"echo\", \"dev\"]",
        "FROM base AS test",
        "CMD [\"echo\", \"test\"]",
        "FROM base AS prod",
        "HEALTHCHECK CMD true",
        "CMD [\"echo\", \"ok\"]",
        "",
      ].join("\n");
      const build = basicBuild();
      build.services.main.buildArgs = { APP_VARIANT: "admin" };
      writeProject(root, build, df);
      expect(() => compileServiceComposition("prod", root, { validationMode: true })).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL07] global ARG used in closure FROM collides; unreferenced global ARG does not", () => {
    const root = makeTemp("col07");
    try {
      const df = [
        "ARG NODE_TAG=22",
        "ARG UNUSED_GLOBAL=foo",
        "FROM node:${NODE_TAG} AS base",
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        "FROM base AS dev",
        "CMD [\"echo\", \"dev\"]",
        "FROM base AS test",
        "CMD [\"echo\", \"test\"]",
        "FROM base AS prod",
        "HEALTHCHECK CMD true",
        "CMD [\"echo\", \"ok\"]",
        "",
      ].join("\n");
      const okBuild = basicBuild();
      okBuild.services.main.env = { UNUSED_GLOBAL: "ok" };
      writeProject(root, okBuild, df);
      expect(() => compileServiceComposition("prod", root, { validationMode: true })).not.toThrow();

      const badBuild = basicBuild();
      badBuild.services.main.env = { NODE_TAG: "20" };
      writeProject(root, badBuild, df);
      expect(() => compileServiceComposition("prod", root, { validationMode: true }))
        .toThrow(/NODE_TAG.*collides with Dockerfile ARG/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[COL08] dormant local-build ordinary module env/ARG collision is caught by validateDormantServiceModules", () => {
    const root = makeTemp("col08");
    try {
      const build = basicBuild();
      build.services.dormant = { compose: "dormant.yml", service: "dormant", env: { JOB_ARG: "oops" } } as OrdinaryService;
      writeProject(root, build, BASE_MAIN_DF, {
        "dormant.yml": stringify({ services: { dormant: { build: { context: ".", dockerfile: "Dockerfile.dormant" } } } }),
        "Dockerfile.dormant": "FROM alpine\nARG JOB_ARG=default\nCMD [\"echo\", \"ok\"]\n",
      });
      const effective = resolveBuildStage(build, "prod", path.join(root, "build.json"));
      expect(() => validateDormantServiceModules(effective, "prod"))
        .toThrow(/JOB_ARG.*collides with Dockerfile ARG/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
