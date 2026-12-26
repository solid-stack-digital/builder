import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";
import { runCli } from "../../src/cli.js";
import { runServiceModule } from "../../src/core/runners/runServiceModule.js";
import { readRunState } from "../../src/utils/runState.js";
import type { BuildJson, OrdinaryService, RequisiteKind } from "../../src/types/index.js";
import { resolveBuildStage } from "../../src/core/config/resolveBuildStage.js";
import { buildDeclaredGraph, selectReachableGraph } from "../../src/core/config/serviceGraph.js";
import { nodeId, type EffectiveComposition, type GraphNode, type NodeId } from "../../src/core/config/types.js";
import { compileServiceComposition } from "../../src/core/composition/compileServiceComposition.js";
import { compileMeshComposition } from "../../src/core/mesh/compileMeshComposition.js";
import { checkInfra } from "../../src/core/checkers/checkInfra.js";
import { checkMeshServices } from "../../src/core/mesh/checkers/checkMeshServices.js";
import { basicBuild } from "./support/fixtures.js";

const sourceFile = path.resolve(".builder/test-tmp/dormant/build.json");

function makeServiceGraph(
  configure: (build: BuildJson) => void,
  options: { includeTester?: boolean; roots?: NodeId[]; stage?: "dev" | "prod" | "test" | "e2e"; infraMode?: "integrated" | "isolated" } = {},
) {
  const build = basicBuild();
  configure(build);
  const stage = options.stage ?? "e2e";
  const effective = resolveBuildStage(build, stage, sourceFile);
  const nodes = new Map<NodeId, GraphNode>();
  for (const [name, service] of Object.entries(effective.services)) {
    if (name === "tester") continue;
    const id = nodeId(undefined, name);
    nodes.set(id, {
      id,
      kind: name === "main" ? "main" : "ordinary",
      projectDir: effective.projectDir,
      sourceService: name,
      declaration: service as GraphNode["declaration"],
      envLayers: [],
      origin: effective.origins.get(name)!,
      envOrigins: effective.envOrigins.get(name)!,
      buildArgsOrigins: effective.buildArgsOrigins.get(name)!,
      requisiteOrigins: effective.requisiteOrigins.get(name)!,
    });
  }
  const testerRequisiteOrigins = effective.requisiteOrigins.get("tester");
  const declared = buildDeclaredGraph({
    nodes,
    roots: options.roots ?? [nodeId(undefined, "main")],
    tester: effective.services.tester as EffectiveComposition["tester"],
    testerOrigin: effective.origins.get("tester")!,
    ...(testerRequisiteOrigins ? { testerRequisiteOrigins } : {}),
    stage,
    composition: "service",
  });
  return selectReachableGraph(declared, {
    infraMode: options.infraMode ?? "integrated",
    stage,
    ...(options.includeTester !== undefined ? { includeTester: options.includeTester } : {}),
  });
}

function add(build: BuildJson, name: string, requisites: Record<string, RequisiteKind> = {}) {
  build.services[name] = { compose: `${name}.yml`, service: "svc", requisites } as OrdinaryService;
}

describe("V5 dormant modules graph semantics", () => {
  it("[DRM01] selectReachableGraph gates tester.requisites on includeTester", () => {
    const configure = (b: BuildJson) => {
      add(b, "prep");
      b.services.tester.requisites = { prep: "prerequisite" };
    };
    const withoutTester = makeServiceGraph(configure, { includeTester: false, stage: "prod" });
    expect(withoutTester.nodes.has(nodeId(undefined, "prep"))).toBe(false);
    expect(withoutTester.testerEdges).toHaveLength(0);

    const withTester = makeServiceGraph(configure, { includeTester: true, stage: "e2e" });
    expect(withTester.nodes.has(nodeId(undefined, "prep"))).toBe(true);
    expect(withTester.testerOnly.has(nodeId(undefined, "prep"))).toBe(true);
    expect(withTester.mainReachable.has(nodeId(undefined, "prep"))).toBe(false);
    expect(withTester.lifecycle.get(nodeId(undefined, "prep"))).toBe("prerequisite");

    expect(() =>
      makeServiceGraph(b => {
        b.services.tester.requisites = { tester: "requirement" };
      }, { includeTester: true }),
    ).toThrow(/tester cannot be a requisite target/);
  });

  it("[DRM02] main closure excludes testerOnly nodes in e2e", () => {
    const g = makeServiceGraph(b => {
      add(b, "prep", { seed: "requirement" });
      add(b, "seed");
      b.services.tester.requisites = { prep: "prerequisite" };
    }, { includeTester: true, stage: "e2e" });

    expect(g.closures.get(nodeId(undefined, "main"))?.has(nodeId(undefined, "prep"))).toBe(false);
    expect(g.closures.get(nodeId(undefined, "main"))?.has(nodeId(undefined, "seed"))).toBe(false);
    expect(g.closures.get(nodeId(undefined, "prep"))?.has(nodeId(undefined, "seed"))).toBe(true);
    expect(g.testerOnly.has(nodeId(undefined, "seed"))).toBe(true);
  });

  it("[DRM03] selectReachableGraph detects conflicts and cycles involving tester.requisites", () => {
    expect(() =>
      makeServiceGraph(b => {
        add(b, "db");
        b.services.main.requisites = { db: "dependency" };
        b.services.tester.requisites = { db: "prerequisite" };
      }, { includeTester: true, stage: "e2e" }),
    ).toThrow(/both dependency and prerequisite/);

    expect(() =>
      makeServiceGraph(b => {
        add(b, "a", { b: "dependency" });
        add(b, "b", { a: "dependency" });
        b.services.tester.requisites = { a: "requirement" };
      }, { includeTester: true, stage: "e2e" }),
    ).toThrow(/ordering cycle/);
  });

  it("[DRM04] selectReachableGraph supports ordinary module as sole root", () => {
    const g = makeServiceGraph(b => {
      add(b, "db");
      add(b, "migrate", { db: "dependency" });
      add(b, "unused");
    }, { roots: [nodeId(undefined, "migrate")], includeTester: false, stage: "prod" });

    expect([...g.nodes.keys()].sort()).toEqual([nodeId(undefined, "db"), nodeId(undefined, "migrate")].sort());
    expect(g.nodes.has(nodeId(undefined, "main"))).toBe(false);

    expect(() =>
      makeServiceGraph(b => {
        add(b, "job", { main: "prerequisite" });
      }, { roots: [nodeId(undefined, "job")], includeTester: false, stage: "prod" }),
    ).toThrow(/main cannot be a prerequisite/);
  });

  it("[DRM05] mesh tester.requisites resolves <source>.source.<ordinary>", () => {
    const meshOrigin = { sourceFile: "/mesh/mesh.json", configPath: "services.tester", projectDir: "/mesh", scope: "mesh" as const, layer: "base" as const };
    const apiOrigin = { sourceFile: "/mesh/api/build.json", configPath: "services.backup", projectDir: "/mesh/api", scope: "build" as const, meshRoot: "api", layer: "base" as const };
    const nodes = new Map<NodeId, GraphNode>();
    const mainId = nodeId("api", "main");
    const backupId = nodeId("api", "backup");
    nodes.set(mainId, {
      id: mainId,
      kind: "main",
      projectDir: "/mesh/api",
      sourceService: "main",
      meshRoot: "api",
      declaration: { kind: "main", env: {}, buildArgs: {}, endpoints: {}, requisites: {} },
      envLayers: [],
      origin: apiOrigin,
      envOrigins: new Map(),
      buildArgsOrigins: new Map(),
      requisiteOrigins: new Map(),
    });
    nodes.set(backupId, {
      id: backupId,
      kind: "ordinary",
      projectDir: "/mesh/api",
      sourceService: "backup",
      meshRoot: "api",
      declaration: { kind: "ordinary", compose: "backup.yml", service: "backup", env: {}, endpoints: {}, requisites: {} },
      envLayers: [],
      origin: apiOrigin,
      envOrigins: new Map(),
      buildArgsOrigins: new Map(),
      requisiteOrigins: new Map(),
    });
    const declared = buildDeclaredGraph({
      nodes,
      roots: [mainId],
      tester: { compose: "tester.yml", service: "tester", requisites: { "api.source.backup": "prerequisite" } },
      testerOrigin: meshOrigin,
      stage: "e2e",
      composition: "mesh",
    });

    const prod = selectReachableGraph(declared, { infraMode: "integrated", stage: "prod", includeTester: false });
    expect(prod.nodes.has(backupId)).toBe(false);

    const e2e = selectReachableGraph(declared, { infraMode: "integrated", stage: "e2e", includeTester: true });
    expect(e2e.nodes.has(backupId)).toBe(true);
    expect(e2e.testerOnly.has(backupId)).toBe(true);
    expect(e2e.lifecycle.get(backupId)).toBe("prerequisite");

    expect(() =>
      buildDeclaredGraph({
        nodes,
        roots: [mainId],
        tester: { compose: "tester.yml", service: "tester", requisites: { "api.source.missing": "prerequisite" } },
        testerOrigin: meshOrigin,
        stage: "e2e",
        composition: "mesh",
      }),
    ).toThrow(/Unknown requisite target/);
  });

  const MAIN_DF = "FROM alpine AS base\nARG EXEC_MODE\nARG INFRA_MODE\nFROM base AS dev\nHEALTHCHECK CMD true\nCMD [\"echo\", \"dev\"]\nFROM base AS test\nCMD [\"echo\", \"test\"]\nFROM base AS prod\nHEALTHCHECK CMD true\nCMD [\"echo\", \"prod\"]\n";

  it("[DRM06] compileServiceComposition wires tester.requisites with exact edge semantics in e2e", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-drm06-"));
    try {
      const build = basicBuild();
      build.services.prep = { compose: "prep.yml", service: "prep" } as OrdinaryService;
      build.services.helper = { compose: "helper.yml", service: "helper", endpoints: { http: { service: "helper", port: 8080, primary: true } } } as OrdinaryService;
      build.services.svc = { compose: "svc.yml", service: "svc" } as OrdinaryService;
      build.services.tester = { compose: "tester.yml", service: "tester", requisites: { prep: "prerequisite", helper: "requirement", svc: "dependency" }, env: { HELPER_HOST: "${helper.endpoints.http.network_host}" } };
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), MAIN_DF);
      fs.writeFileSync(path.join(root, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "prep.yml"), stringify({ services: { prep: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "helper.yml"), stringify({ services: { helper: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "svc.yml"), stringify({ services: { svc: { image: "alpine", healthcheck: { test: ["CMD", "true"] } } } }));

      const prod = compileServiceComposition("prod", root, { validationMode: true });
      expect(prod.modules.size).toBe(0);

      const e2e = compileServiceComposition("e2e", root, { validationMode: true });
      const runnerDeps = (e2e.compose.services[e2e.testerServiceName!]?.depends_on ?? {}) as Record<string, { condition: string }>;
      const prepName = e2e.modules.get(nodeId(undefined, "prep"))!.representative;
      const helperName = e2e.modules.get(nodeId(undefined, "helper"))!.representative;
      const svcName = e2e.modules.get(nodeId(undefined, "svc"))!.representative;
      expect(runnerDeps[prepName]?.condition).toBe("service_completed_successfully");
      expect(runnerDeps[svcName]?.condition).toBe("service_healthy");
      expect(runnerDeps[helperName]).toBeUndefined();

      build.services.main.env = { BAD: "${helper.endpoints.http.network_host}" };
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      expect(() => compileServiceComposition("e2e", root, { validationMode: true }))
        .toThrow(/outside effective requisite closure/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM07] compileMeshComposition wires mesh tester.requisites in e2e and omits them in dev/prod", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-drm07-"));
    try {
      const apiDir = path.join(root, "api");
      fs.mkdirSync(apiDir, { recursive: true });
      const apiBuild = basicBuild();
      apiBuild.name = "api";
      apiBuild.services.backup = { compose: "backup.yml", service: "backup" } as OrdinaryService;
      fs.writeFileSync(path.join(apiDir, "build.json"), JSON.stringify(apiBuild));
      fs.writeFileSync(path.join(apiDir, "Dockerfile"), MAIN_DF);
      fs.writeFileSync(path.join(apiDir, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      fs.writeFileSync(path.join(apiDir, "backup.yml"), stringify({ services: { backup: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      fs.writeFileSync(path.join(root, "mesh.json"), JSON.stringify({
        name: "mesh",
        services: {
          api: { source: "./api" },
          tester: { compose: "tester.yml", service: "tester", requisites: { "api.source.backup": "prerequisite" } },
        },
      }));

      const prod = compileMeshComposition("prod", root, { validationMode: true });
      expect(prod.modules.has(nodeId("api", "backup"))).toBe(false);

      const e2e = compileMeshComposition("e2e", root, { validationMode: true });
      const backupRep = e2e.modules.get(nodeId("api", "backup"))!.representative;
      const runnerDeps = (e2e.compose.services[e2e.testerServiceName!]?.depends_on ?? {}) as Record<string, { condition: string }>;
      expect(runnerDeps[backupRep]?.condition).toBe("service_completed_successfully");

      fs.writeFileSync(path.join(root, "mesh.json"), JSON.stringify({
        name: "mesh",
        services: {
          api: { source: "./api" },
          tester: { compose: "tester.yml", service: "tester", requisites: { "api.source.backup": "prerequisite" } },
        },
        e2e: { services: { tester: { requisites: { "api.source.ghost": false } } } },
      }));
      expect(() => compileMeshComposition("e2e", root, { validationMode: true })).toThrow(/Unknown requisite target/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM08] compileServiceComposition supports rootService for service run", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-drm08-"));
    try {
      const build = basicBuild();
      build.name = "svc";
      build.services.db = { compose: "db.yml", service: "db" } as OrdinaryService;
      build.services.migrate = { compose: "migrate.yml", service: "migrate", requisites: { db: "dependency" } } as OrdinaryService;
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), MAIN_DF);
      fs.writeFileSync(path.join(root, "db.yml"), stringify({ services: { db: { image: "alpine", healthcheck: { test: ["CMD", "true"] } } } }));
      fs.writeFileSync(path.join(root, "migrate.yml"), stringify({ services: { migrate: { image: "alpine" } } }));

      const compiled = compileServiceComposition("prod", root, { rootService: "migrate", validationMode: true });
      expect(compiled.projectName).toBe("svc-run-migrate-prod");
      expect(compiled.modules.has(nodeId(undefined, "migrate"))).toBe(true);
      expect(compiled.modules.has(nodeId(undefined, "db"))).toBe(true);
      expect(compiled.mainServiceNames.size).toBe(0);

      expect(() => compileServiceComposition("prod", root, { rootService: "main", validationMode: true })).toThrow(/cannot target "main"/);
      expect(() => compileServiceComposition("prod", root, { rootService: "tester", validationMode: true })).toThrow(/cannot target "tester"/);
      expect(() => compileServiceComposition("prod", root, { rootService: "missing", validationMode: true })).toThrow(/Unknown ordinary service/);

      fs.writeFileSync(path.join(root, "migrate.yml"), stringify({ services: { migrate: { image: "alpine", restart: "always" } } }));
      expect(() => compileServiceComposition("prod", root, { rootService: "migrate", validationMode: true })).toThrow(/restart/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM09] checkInfra and checkMesh validate dormant modules while stage compilation keeps V3 reachability", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-drm09-"));
    try {
      const build = basicBuild();
      build.services.dormant = { compose: "missing.yml", service: "dormant" } as OrdinaryService;
      fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(root, "Dockerfile"), MAIN_DF);
      fs.writeFileSync(path.join(root, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));

      expect(() => compileServiceComposition("prod", root, { validationMode: true })).not.toThrow();
      expect(() => checkInfra(root, { dockerfile: () => {}, dockerfileContract: () => {} })).toThrow(/missing\.yml|ENOENT|does not exist/i);

      const meshDir = path.join(root, "mesh");
      fs.mkdirSync(meshDir, { recursive: true });
      fs.writeFileSync(path.join(meshDir, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      const mesh = {
        name: "m",
        services: { api: { source: ".." }, tester: { compose: "tester.yml", service: "tester" } },
      };
      // Copy into mesh subdir so source path stays inside mesh root.
      const subApi = path.join(meshDir, "api");
      fs.mkdirSync(subApi, { recursive: true });
      fs.writeFileSync(path.join(subApi, "build.json"), JSON.stringify(build));
      fs.writeFileSync(path.join(subApi, "Dockerfile"), MAIN_DF);
      fs.writeFileSync(path.join(subApi, "tester.yml"), stringify({ services: { tester: { image: "alpine" } } }));
      mesh.services.api.source = "./api";
      fs.writeFileSync(path.join(meshDir, "mesh.json"), JSON.stringify(mesh));
      expect(() => checkMeshServices(mesh, meshDir, () => {})).toThrow(/missing\.yml|ENOENT|does not exist/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  function setupRunFixture(prefix: string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `builder-v5-${prefix}-`));
    const build = basicBuild();
    build.name = "svc";
    build.services.db = { compose: "db.yml", service: "db" } as OrdinaryService;
    build.services.migrate = { compose: "migrate.yml", service: "migrate", requisites: { db: "dependency" } } as OrdinaryService;
    fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "Dockerfile"), MAIN_DF);
    fs.writeFileSync(path.join(root, "e2e/compose.yml"), stringify({ services: { runner: { image: "alpine" } } }));
    fs.writeFileSync(path.join(root, "db.yml"), stringify({ services: { db: { image: "alpine", healthcheck: { test: ["CMD", "true"] } } } }));
    fs.writeFileSync(path.join(root, "migrate.yml"), stringify({ services: { migrate: { image: "alpine" } } }));
    return root;
  }

  it("[DRM10] runServiceModule builds/pulls, checks health, streams logs, propagates exit, dumps others", async () => {
    const root = setupRunFixture("drm10");
    try {
      for (const expectedExit of [0, 7]) {
        const calls: string[][] = [];
        const follow = vi.fn(() => ({ stop: async () => 0, done: Promise.resolve(0) }));
        const teardown = vi.fn(async () => {});
        const status = await runServiceModule(
          { service: "migrate", stage: "prod", projectDir: root, debug: false },
          {
            compose: vi.fn(async (args: string[]) => { calls.push(args); return 0; }),
            teardown,
            inspectExit: () => expectedExit,
            inspectImage: () => ({ Config: {} }),
            checkPorts: vi.fn(async () => {}),
            follow,
          },
        );
        expect(status).toBe(expectedExit);
        expect(follow).toHaveBeenCalledTimes(1);
        expect(calls.some(c => c[0] === "wait")).toBe(true);
        expect(calls.some(c => c[0] === "logs")).toBe(true);
        expect(teardown).toHaveBeenCalledTimes(2);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM11] runServiceModule respects lifecycle volume rules, cleanImages, and never touches run.state", async () => {
    const root = setupRunFixture("drm11");
    try {
      const seenOpts: Array<{ removeVolumes?: boolean; removeImages?: string; pruneDanglingLifecycle?: string }> = [];
      const seenProjects: string[] = [];
      await runServiceModule(
        { service: "migrate", stage: "prod", projectDir: root, debug: false, cleanImages: true },
        {
          compose: vi.fn(async (_args: string[], yaml: string) => {
            if (yaml.includes("name: svc-run-migrate-prod")) seenProjects.push("svc-run-migrate-prod");
            return 0;
          }),
          teardown: vi.fn(async (_yaml: string, _dir: string, opts) => {
            if (!opts?.silent) seenOpts.push(opts ?? {});
          }),
          inspectExit: () => 0,
          inspectImage: () => ({ Config: {} }),
          checkPorts: vi.fn(async () => {}),
          follow: () => ({ stop: async () => 0, done: Promise.resolve(0) }),
        },
      );
      expect(seenProjects.length).toBeGreaterThan(0);
      expect(seenOpts[0]).toMatchObject({ removeVolumes: false, removeImages: "local", pruneDanglingLifecycle: "prod" });
      expect(readRunState(root)).toBeNull();

      seenOpts.length = 0;
      await runServiceModule(
        { service: "migrate", stage: "e2e", projectDir: root, debug: false },
        {
          compose: vi.fn(async () => 0),
          teardown: vi.fn(async (_yaml: string, _dir: string, opts) => {
            if (!opts?.silent) seenOpts.push(opts ?? {});
          }),
          inspectExit: () => 0,
          inspectImage: () => ({ Config: {} }),
          checkPorts: vi.fn(async () => {}),
          follow: () => ({ stop: async () => 0, done: Promise.resolve(0) }),
        },
      );
      expect(seenOpts[0]).toMatchObject({ removeVolumes: true, pruneDanglingLifecycle: "test" });
      expect(seenOpts[0]?.removeImages).toBeUndefined();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM12] CLI service run defaults stage to prod and rejects main, tester, unknown stage", async () => {
    const root = setupRunFixture("drm12");
    try {
      await expect(runCli(["node", "builder", "service", "run", "migrate", "--dry-run", "-C", root])).resolves.toBeUndefined();
      await expect(runCli(["node", "builder", "service", "run", "main", "--dry-run", "-C", root])).rejects.toThrow(/cannot target "main"/);
      await expect(runCli(["node", "builder", "service", "run", "tester", "--dry-run", "-C", root])).rejects.toThrow(/cannot target "tester"/);
      await expect(runCli(["node", "builder", "service", "run", "migrate", "bogus", "--dry-run", "-C", root])).rejects.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM13] CLI service run --dry-run works with --silent and --logfile", async () => {
    const root = setupRunFixture("drm13");
    const logDir = path.join(root, "logs");
    const chunks: string[] = [];
    const spy = vi.spyOn(process.stdout, "write").mockImplementation(((chunk: string | Uint8Array) => {
      chunks.push(String(chunk));
      return true;
    }) as typeof process.stdout.write);
    try {
      await runCli(["node", "builder", "service", "run", "migrate", "--dry-run", "--silent", "-C", root]);
      expect(chunks.join("").trim()).toBe("success");
      await runCli(["node", "builder", "service", "run", "migrate", "--dry-run", "--logfile", logDir, "-C", root]);
      expect(fs.readdirSync(logDir).length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("[DRM14] CLI service run --dry-run --debug rejected with --silent or --logfile", async () => {
    const root = setupRunFixture("drm14");
    try {
      await expect(runCli(["node", "builder", "service", "run", "migrate", "--dry-run", "--debug", "--silent", "-C", root]))
        .rejects.toThrow(/--silent and --logfile cannot be used with --dry-run --debug/);
      await expect(runCli(["node", "builder", "service", "run", "migrate", "--dry-run", "--debug", "--logfile", path.join(root, "logs"), "-C", root]))
        .rejects.toThrow(/--silent and --logfile cannot be used with --dry-run --debug/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
