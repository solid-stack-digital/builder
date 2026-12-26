import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BuildJson, OrdinaryService, RequisiteKind } from "../../src/types/index.js";
import { resolveBuildStage } from "../../src/core/config/resolveBuildStage.js";
import { buildDeclaredGraph, selectReachableGraph } from "../../src/core/config/serviceGraph.js";
import { nodeId, type EffectiveComposition, type GraphNode, type NodeId } from "../../src/core/config/types.js";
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
});
