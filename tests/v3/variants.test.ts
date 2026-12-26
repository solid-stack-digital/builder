import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { runCli } from "../../src/cli.js";
import { checkInfra } from "../../src/core/checkers/checkInfra.js";
import { runTest } from "../../src/core/runners/runTest.js";
import { runMeshServiceTests } from "../../src/core/mesh/runners/runMeshServiceTests.js";
import { handleExportEnv } from "../../src/commands/service/commands/export/handler.js";
import { handleMeshDown } from "../../src/commands/mesh/commands/down/handler.js";
import * as teardownMod from "../../src/core/teardownCompose.js";
import * as runTestMod from "../../src/core/runners/runTest.js";
import { buildJsonSchema } from "../../src/core/buildSchema.js";
import { meshSchema } from "../../src/core/mesh/meshSchema.js";
import { resolveBuildStage } from "../../src/core/config/resolveBuildStage.js";
import { resolveMeshStage } from "../../src/core/config/resolveMeshStage.js";
import { loadMeshSources } from "../../src/core/mesh/loadMeshSources.js";
import { assertSingleVariant, declaredVariantNames, resolveRequestedVariant } from "../../src/core/config/variants.js";
import { deriveProjectName } from "../../src/utils/projectName.js";
import { clearRunState, getRunStatePath, projectNamesForServiceStage, readRunState, writeRunState } from "../../src/utils/runState.js";
import { generateV3Schemas } from "../../scripts/generate-schemas.js";
import { basicBuild } from "./support/fixtures.js";
import type { BuildJson, OrdinaryService } from "../../src/types/index.js";
import type { MeshConfig } from "../../src/core/mesh/types.js";

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `builder-v5-var-${prefix}-`));
}

describe("V5 variants and tester.requisites configuration", () => {
  it("[VAR01] buildJsonSchema accepts flat and stage-aware variants and rejects invalid forms", () => {
    const flat = basicBuild();
    flat.variants = {
      web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
      admin: {
        services: { main: { buildArgs: { APP_VARIANT: "admin" } } },
        dev: {
          services: { main: { env: { MODE: "admin-dev" } } },
          "on-inframode-isolated": { services: { main: { env: { ISO: "1" } } } },
        },
        prod: { services: { main: { env: { MODE: "admin-prod" } } } },
        test: { services: { main: { env: { MODE: "admin-test" } } } },
        e2e: { services: { main: { env: { MODE: "admin-e2e" } } } },
      },
    };
    expect(buildJsonSchema.safeParse(flat).success).toBe(true);

    const empty = basicBuild();
    empty.variants = {};
    expect(buildJsonSchema.safeParse(empty).success).toBe(false);

    const badKey = basicBuild();
    badKey.variants = { Web: { services: {} }, "1bad": { services: {} } };
    expect(buildJsonSchema.safeParse(badKey).success).toBe(false);

    const testerInIsolated = basicBuild();
    testerInIsolated.variants = {
      web: {
        dev: {
          "on-inframode-isolated": {
            services: { tester: { env: { NO: "1" } } } as Record<string, Record<string, unknown>>,
          },
        },
      },
    };
    expect(buildJsonSchema.safeParse(testerInIsolated).success).toBe(false);

    const generated = generateV3Schemas();
    expect(generated.build).toEqual(JSON.parse(fs.readFileSync(path.resolve("schemas/build-schema.json"), "utf8")));
    expect(generated.mesh).toEqual(JSON.parse(fs.readFileSync(path.resolve("schemas/mesh-schema.json"), "utf8")));
  });

  it("[VAR02] resolveBuildStage merges base, variant.base, stage, variant.stage, and isolated overlays with origins", () => {
    const build = basicBuild();
    const sourceFile = path.resolve(".builder/test-tmp/var02/build.json");
    build.services.main.buildArgs = { BASE_ARG: "base", SHARED: "base" };
    build.services.main.env = { ORDER: "base", STAGE_VAL: "base" };
    build.prod = { services: { main: { env: { ORDER: "prod", STAGE_VAL: "prod" }, buildArgs: { SHARED: "prod" } } } };
    build.e2e = { services: { main: { env: { E2E_ONLY: "e2e" } } } };
    build.dev = {
      services: { main: { env: { ISO_ORDER: "dev" } } },
      "on-inframode-isolated": { services: { main: { env: { ISO_ORDER: "dev-iso", FROM_DEV_ISO: "yes" } } } },
    };
    build.variants = {
      web: {
        services: { main: { buildArgs: { SHARED: "var-base", VAR_ONLY: "web" }, env: { ORDER: "var-base" } } },
        prod: { services: { main: { env: { ORDER: "var-prod", VAR_PROD: "yes" }, buildArgs: { SHARED: "var-prod" } } } },
        e2e: { services: { main: { env: { VAR_E2E: "yes" } } } },
        dev: {
          services: { main: { env: { ISO_ORDER: "var-dev" } } },
          "on-inframode-isolated": { services: { main: { env: { ISO_ORDER: "var-dev-iso" } } } },
        },
      },
    };

    const e2e = resolveBuildStage(build, "e2e", sourceFile, { variant: "web" });
    const mainE2e = e2e.services.main as Extract<typeof e2e.services.main, { kind: "main" }>;
    expect(e2e.variant).toBe("web");
    expect(mainE2e.env.ORDER).toBe("var-prod");
    expect(mainE2e.env.STAGE_VAL).toBe("prod");
    expect(mainE2e.env.E2E_ONLY).toBe("e2e");
    expect(mainE2e.env.VAR_PROD).toBe("yes");
    expect(mainE2e.env.VAR_E2E).toBe("yes");
    expect(mainE2e.buildArgs.SHARED).toBe("var-prod");
    expect(mainE2e.buildArgs.VAR_ONLY).toBe("web");
    expect(e2e.buildArgsOrigins.get("main")?.get("VAR_ONLY")?.configPath).toBe("variants.web.services.main.buildArgs.VAR_ONLY");
    expect(e2e.envOrigins.get("main")?.get("VAR_PROD")?.configPath).toBe("variants.web.prod.services.main.env.VAR_PROD");

    const devIso = resolveBuildStage(build, "dev", sourceFile, { variant: "web", isolated: true });
    const mainDev = devIso.services.main as Extract<typeof devIso.services.main, { kind: "main" }>;
    expect(mainDev.env.ISO_ORDER).toBe("var-dev-iso");
    expect(mainDev.env.FROM_DEV_ISO).toBe("yes");
    expect(devIso.envOrigins.get("main")?.get("ISO_ORDER")?.configPath).toBe("variants.web.dev.on-inframode-isolated.services.main.env.ISO_ORDER");
    expect(devIso.envOrigins.get("main")?.get("ISO_ORDER")?.isolatedOverlay).toBe(true);
  });

  it("[VAR03] resolveBuildStage rejects immutable compose override, unknown deletions, and missing/unknown variant", () => {
    const sourceFile = path.resolve(".builder/test-tmp/var03/build.json");
    const noVar = basicBuild();
    expect(() => resolveBuildStage(noVar, "prod", sourceFile, { variant: "web" })).toThrow(/declares no variants/);

    const withVar = basicBuild();
    withVar.variants = { web: { services: { main: { buildArgs: { V: "web" } } } } };
    expect(() => resolveBuildStage(withVar, "prod", sourceFile)).toThrow(/Variant is required/);
    expect(() => resolveBuildStage(withVar, "prod", sourceFile, { variant: "missing" })).toThrow(/Unknown variant/);

    const badCompose = basicBuild();
    badCompose.services.db = { compose: "db.yml", service: "db" } as OrdinaryService;
    badCompose.variants = { web: { services: { db: { compose: "other.yml" } } } };
    expect(() => resolveBuildStage(badCompose, "prod", sourceFile, { variant: "web" })).toThrow(/compose is immutable/);

    const badDelete = basicBuild();
    badDelete.variants = { web: { services: { main: { requisites: { ghost: false } } } } };
    expect(() => resolveBuildStage(badDelete, "prod", sourceFile, { variant: "web" })).toThrow(/Unknown requisite target/);
  });

  it("[VAR04] resolveRequestedVariant and assertSingleVariant enforce required vs all-or-one policies", () => {
    const plain = basicBuild();
    expect(declaredVariantNames(plain)).toEqual([]);
    expect(resolveRequestedVariant(plain, undefined, "all-or-one", { sourceFile: "build.json", command: "test" })).toEqual([undefined]);
    expect(assertSingleVariant(plain, undefined, { sourceFile: "build.json", command: "prod" })).toBeUndefined();
    expect(() => assertSingleVariant(plain, "web", { sourceFile: "build.json", command: "prod" })).toThrow(/declares no variants/);

    const multi = basicBuild();
    multi.variants = { zeta: {}, alpha: {} };
    expect(declaredVariantNames(multi)).toEqual(["alpha", "zeta"]);
    expect(resolveRequestedVariant(multi, undefined, "all-or-one", { sourceFile: "build.json", command: "test" })).toEqual(["alpha", "zeta"]);
    expect(resolveRequestedVariant(multi, "zeta", "all-or-one", { sourceFile: "build.json", command: "test" })).toEqual(["zeta"]);
    expect(() => assertSingleVariant(multi, undefined, { sourceFile: "build.json", command: "prod" })).toThrow(/alpha, zeta/);
    expect(() => assertSingleVariant(multi, "nope", { sourceFile: "build.json", command: "prod" })).toThrow(/unknown variant "nope"/i);
  });

  it("[VAR05] meshSchema accepts variant on sources and resolveMeshStage enforces immutability", () => {
    const mesh: MeshConfig = {
      name: "demo",
      services: {
        web: { source: "./frontend", variant: "web" },
        tester: { compose: "tester.yml", service: "tester" },
      },
      prod: {
        services: {
          admin: { source: "./frontend", variant: "admin" },
        },
      },
    };
    expect(meshSchema.safeParse(mesh).success).toBe(true);
    const resolved = resolveMeshStage(mesh, "prod", path.resolve(".builder/test-tmp/var05/mesh.json"));
    expect(resolved.services.web?.variant).toBe("web");
    expect(resolved.services.admin?.variant).toBe("admin");

    const mutating: MeshConfig = {
      name: "demo",
      services: {
        web: { source: "./frontend", variant: "web" },
        tester: { compose: "tester.yml", service: "tester" },
      },
      prod: {
        services: {
          web: { variant: "admin" },
        },
      },
    };
    expect(() => resolveMeshStage(mutating, "prod", path.resolve(".builder/test-tmp/var05/mesh.json"))).toThrow(/variant is immutable/);
  });

  it("[VAR06] loadMeshSources validates source variant presence, existence, and absence", () => {
    const root = tempDir("var06");
    try {
      const feDir = path.join(root, "frontend");
      const plainDir = path.join(root, "plain");
      fs.mkdirSync(feDir, { recursive: true });
      fs.mkdirSync(plainDir, { recursive: true });
      const feBuild: BuildJson = basicBuild();
      feBuild.name = "fe";
      feBuild.variants = {
        web: { services: { main: { buildArgs: { V: "web" } } } },
        admin: { services: { main: { buildArgs: { V: "admin" } } } },
      };
      fs.writeFileSync(path.join(feDir, "build.json"), JSON.stringify(feBuild));

      const plainBuild: BuildJson = basicBuild();
      plainBuild.name = "plain";
      fs.writeFileSync(path.join(plainDir, "build.json"), JSON.stringify(plainBuild));

      const meshFile = path.join(root, "mesh.json");
      const okMesh = resolveMeshStage({
        name: "m",
        services: {
          web: { source: "./frontend", variant: "web" },
          admin: { source: "./frontend", variant: "admin" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }, "prod", meshFile);
      const loaded = loadMeshSources(okMesh, "prod");
      expect(loaded.get("web")?.variant).toBe("web");
      expect(loaded.get("admin")?.variant).toBe("admin");

      const missingVar = resolveMeshStage({
        name: "m",
        services: {
          web: { source: "./frontend" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }, "prod", meshFile);
      expect(() => loadMeshSources(missingVar, "prod")).toThrow(/specify "variant"/);

      const unknownVar = resolveMeshStage({
        name: "m",
        services: {
          web: { source: "./frontend", variant: "mobile" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }, "prod", meshFile);
      expect(() => loadMeshSources(unknownVar, "prod")).toThrow(/Unknown variant "mobile"/);

      const unexpectedVar = resolveMeshStage({
        name: "m",
        services: {
          plain: { source: "./plain", variant: "web" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }, "prod", meshFile);
      expect(() => loadMeshSources(unexpectedVar, "prod")).toThrow(/declares no variants/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[VAR07] deriveProjectName appends -<variant> and -run-<service> cleanly", () => {
    expect(deriveProjectName("app", "prod")).toBe("app-prod");
    expect(deriveProjectName("app", "dev")).toBe("app");
    expect(deriveProjectName("app", "prod", undefined, { variant: "web" })).toBe("app-web-prod");
    expect(deriveProjectName("app", "prod", undefined, { runService: "migrate" })).toBe("app-run-migrate-prod");
    expect(deriveProjectName("app", "prod", undefined, { variant: "web", runService: "migrate" })).toBe("app-web-run-migrate-prod");
    expect(deriveProjectName("app", "dev", undefined, { variant: "web" })).toBe("app-web");
  });

  it("[VAR08] runState helpers isolate per-variant .builder/run.<variant>.state files", () => {
    const root = tempDir("var08");
    try {
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify({ ...basicBuild(), name: "app" }));
      expect(path.basename(getRunStatePath(root))).toBe("run.state");
      expect(path.basename(getRunStatePath(root, "web"))).toBe("run.web.state");
      expect(path.basename(getRunStatePath(root, "admin"))).toBe("run.admin.state");

      writeRunState(root, { projectName: "app-web-prod", stage: "prod", projectDir: root }, "web");
      writeRunState(root, { projectName: "app-admin-prod", stage: "prod", projectDir: root }, "admin");
      expect(readRunState(root)).toBeNull();
      expect(readRunState(root, "web")?.projectName).toBe("app-web-prod");
      expect(readRunState(root, "admin")?.projectName).toBe("app-admin-prod");
      clearRunState(root, "web");
      expect(readRunState(root, "web")).toBeNull();
      expect(readRunState(root, "admin")?.projectName).toBe("app-admin-prod");
      expect(projectNamesForServiceStage(root, "prod", "web")).toEqual(["app-web-prod"]);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[VAR09] buildJsonSchema and meshSchema accept tester.requisites with strict target patterns", () => {
    const build = basicBuild();
    build.services.prep = { compose: "prep.yml", service: "prep" } as OrdinaryService;
    build.services.tester.requisites = { prep: "prerequisite" };
    build.e2e = { services: { tester: { requisites: { prep: false } } } };
    expect(buildJsonSchema.safeParse(build).success).toBe(true);

    const meshOk = {
      name: "demo",
      services: {
        api: { source: "./api" },
        tester: { compose: "tester.yml", service: "tester", requisites: { "api.source.backup": "prerequisite" } },
      },
    };
    expect(meshSchema.safeParse(meshOk).success).toBe(true);

    for (const badTarget of ["main", "tester", "api", "api.source.main", "api.source.tester"]) {
      const bad = {
        name: "demo",
        services: {
          api: { source: "./api" },
          tester: { compose: "tester.yml", service: "tester", requisites: { [badTarget]: "prerequisite" } },
        },
      };
      expect(meshSchema.safeParse(bad).success, badTarget).toBe(false);
    }
  });

  it("[VAR10] resolveBuildStage tracks tester.requisites origins and validates false deletions", () => {
    const sourceFile = path.resolve(".builder/test-tmp/var10/build.json");
    const build = basicBuild();
    build.services.prep = { compose: "prep.yml", service: "prep" } as OrdinaryService;
    build.services.tester.requisites = { prep: "prerequisite" };
    const resolved = resolveBuildStage(build, "e2e", sourceFile);
    expect(resolved.requisiteOrigins.get("tester")?.get("prep")?.configPath).toBe("services.tester.requisites.prep");

    const bad = basicBuild();
    bad.e2e = { services: { tester: { requisites: { ghost: false } } } };
    expect(() => resolveBuildStage(bad, "e2e", sourceFile)).toThrow(/Unknown requisite target/);
  });

  const VAR_DF = "FROM alpine AS base\nARG EXEC_MODE\nARG INFRA_MODE\nARG APP_VARIANT=web\nFROM base AS dev\nHEALTHCHECK CMD true\nCMD [\"echo\", \"dev\"]\nFROM base AS test\nCMD [\"echo\", \"test\"]\nFROM base AS prod\nHEALTHCHECK CMD true\nCMD [\"echo\", \"prod\"]\n";

  it("[VAR11] runTest loops sorted variants and stops on first failure", async () => {
    const root = tempDir("var11");
    try {
      const build = basicBuild();
      build.services.main.endpoints = {
        http: { port: 3100, publicPort: 18111, primary: true, scheme: "http" },
      };
      build.variants = {
        web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
        admin: { services: { main: { buildArgs: { APP_VARIANT: "admin" } } } },
      };
      fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), VAR_DF);
      fs.writeFileSync(path.join(root, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));

      const seen: string[] = [];
      const unitCompose = vi.fn(async (_args: string[], yaml: string) => {
        seen.push(yaml.includes("APP_VARIANT: admin") ? "admin" : "web");
        return seen.length === 1 ? 0 : 0;
      });
      const e2eStatus = await runTest({ projectDir: root, debug: false, detach: false, cleanImages: true }, {
        unit: { compose: unitCompose, teardown: vi.fn(async () => {}), checkPorts: vi.fn(async () => {}) },
        e2e: {
          finite: { compose: vi.fn(async () => 0), inspectRunnerExit: () => 0, inspectImage: () => ({ Config: {} }), follow: () => ({ stop: async () => 0, done: Promise.resolve(0) }) },
          teardown: vi.fn(async () => {}),
          checkPorts: vi.fn(async () => {}),
        },
      });
      expect(e2eStatus).toBe(0);
      expect(seen).toEqual(["admin", "web"]);

      const singleSeen: string[] = [];
      const single = await runTest({ projectDir: root, variant: "web", debug: false, detach: false }, {
        unit: { compose: vi.fn(async (_args: string[], yaml: string) => { singleSeen.push(yaml.includes("APP_VARIANT: web") ? "web" : "other"); return 0; }), teardown: vi.fn(async () => {}), checkPorts: vi.fn(async () => {}) },
        e2e: {
          finite: { compose: vi.fn(async () => 0), inspectRunnerExit: () => 0, inspectImage: () => ({ Config: {} }), follow: () => ({ stop: async () => 0, done: Promise.resolve(0) }) },
          teardown: vi.fn(async () => {}),
          checkPorts: vi.fn(async () => {}),
        },
      });
      expect(single).toBe(0);
      expect(singleSeen).toEqual(["web"]);

      const failed = await runTest({ projectDir: root, debug: false, detach: false }, {
        unit: { compose: vi.fn(async () => 5), teardown: vi.fn(async () => {}), checkPorts: vi.fn(async () => {}) },
        e2e: { teardown: vi.fn(async () => {}), checkPorts: vi.fn(async () => {}) },
      });
      expect(failed).toBe(5);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[VAR12] runMeshServiceTests passes per-entry variant to runTest and mesh down tears down both", async () => {
    const root = tempDir("var12");
    try {
      const feDir = path.join(root, "frontend");
      fs.mkdirSync(path.join(feDir, "e2e"), { recursive: true });
      const feBuild = basicBuild();
      feBuild.name = "fe";
      feBuild.variants = {
        web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
        admin: { services: { main: { buildArgs: { APP_VARIANT: "admin" } } } },
      };
      fs.writeFileSync(path.join(feDir, "build.json"), JSON.stringify(feBuild));
      fs.writeFileSync(path.join(feDir, "Dockerfile"), VAR_DF);
      fs.writeFileSync(path.join(feDir, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "mesh.json"), JSON.stringify({
        name: "m",
        services: {
          admin: { source: "./frontend", variant: "admin" },
          web: { source: "./frontend", variant: "web" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }));

      const runTestSpy = vi.spyOn(runTestMod, "runTest").mockResolvedValue(0);
      const teardownSpy = vi.spyOn(teardownMod, "teardownCompose").mockResolvedValue(undefined);
      try {
        expect(await runMeshServiceTests({ projectDir: root })).toBe(0);
        expect(runTestSpy.mock.calls.map(c => c[0].variant)).toEqual(["admin", "web"]);

        expect(await handleMeshDown("test", { projectDir: root })).toBe(0);
        const torn = teardownSpy.mock.calls.map(c => c[2]?.projectName).filter(Boolean);
        expect(torn).toEqual(expect.arrayContaining(["fe-admin-test", "fe-admin-e2e", "fe-web-test", "fe-web-e2e"]));
      } finally {
        runTestSpy.mockRestore();
        teardownSpy.mockRestore();
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[VAR13] CLI enforces --variant on service up, down, export env, and export dockerfile", async () => {
    const root = tempDir("var13");
    try {
      const build = basicBuild();
      build.services.main.endpoints = {
        http: { port: 3100, publicPort: 18111, primary: true, scheme: "http" },
      };
      build.variants = {
        web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
        admin: { services: { main: { buildArgs: { APP_VARIANT: "admin" } } } },
      };
      fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), VAR_DF);
      fs.writeFileSync(path.join(root, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));

      await expect(runCli(["node", "builder", "service", "up", "prod", "--dry-run", "-C", root])).rejects.toMatchObject({ exitCode: 2, message: expect.stringMatching(/admin, web/) });
      await expect(runCli(["node", "builder", "service", "up", "dev", "--dry-run", "-C", root])).rejects.toMatchObject({ exitCode: 2, message: expect.stringMatching(/admin, web/) });
      await expect(runCli(["node", "builder", "service", "up", "--dry-run", "-C", root])).rejects.toThrow(/admin, web/);
      await expect(runCli(["node", "builder", "service", "export", "dockerfile", "prod", "--out", path.join(root, "out/df"), "-C", root])).rejects.toThrow(/admin, web/);
      await expect(handleExportEnv("prod", { projectDir: root })).rejects.toThrow(/admin, web/);

      const plainDir = tempDir("var13-plain");
      try {
        fs.mkdirSync(path.join(plainDir, "e2e"), { recursive: true });
        fs.writeFileSync(path.join(plainDir, "build.json"), JSON.stringify(basicBuild()));
        fs.writeFileSync(path.join(plainDir, "Dockerfile"), VAR_DF);
        fs.writeFileSync(path.join(plainDir, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));
        await expect(runCli(["node", "builder", "service", "up", "prod", "--dry-run", "--variant", "web", "-C", plainDir])).rejects.toThrow(/declares no variants/);
      } finally {
        fs.rmSync(plainDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[VAR14] checkInfra validates all declared variants or single --variant", () => {
    const root = tempDir("var14");
    try {
      const build = basicBuild();
      build.services.main.endpoints = {
        http: { port: 3100, publicPort: 18111, primary: true, scheme: "http" },
      };
      build.variants = {
        web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
        admin: { services: { main: { buildArgs: { APP_VARIANT: "admin" } } } },
      };
      fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), VAR_DF);
      fs.writeFileSync(path.join(root, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));

      expect(() => checkInfra(root, { dockerfile: () => {}, dockerfileContract: () => {} })).not.toThrow();
      expect(() => checkInfra(root, { dockerfile: () => {}, dockerfileContract: () => {} }, { variant: "web" })).not.toThrow();
      const dfSpy = vi.fn();
      const contractSpy = vi.fn();
      expect(() => checkInfra(root, { dockerfile: dfSpy, dockerfileContract: contractSpy }, { variant: "unknown" })).toThrow(/unknown variant/i);
      expect(dfSpy).not.toHaveBeenCalled();
      expect(contractSpy).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
