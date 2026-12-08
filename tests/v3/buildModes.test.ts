import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { compileApplicationEnv } from "../../src/core/compileApplicationEnv.js";
import { compileServiceComposition } from "../../src/core/composition/compileServiceComposition.js";
import { nodeId } from "../../src/core/config/types.js";
import { compileMeshComposition } from "../../src/core/mesh/compileMeshComposition.js";
import type { BuildJson, Environment } from "../../src/types/index.js";
import { basicBuild, fixtureDir, writeBasic } from "./support/fixtures.js";

const modes = (execMode: string, infraMode: string) => ({ EXEC_MODE: execMode, INFRA_MODE: infraMode });

const args = (root: string, stage: Environment, full?: boolean) =>
  (compileServiceComposition(stage, root, { validationMode: true, full }).compose.services.main!.build as {
    args: Record<string, string>;
  }).args;

const put = (root: string, dockerfile: string) => fs.writeFileSync(path.join(root, "Dockerfile"), dockerfile);

const fail = (root: string, stage: Environment) => () => args(root, stage);

function meshWithBuildArgs(key: string, value: string): string {
  const root = fixtureDir("mod-mesh");
  const source = writeBasic();
  fs.cpSync(source, path.join(root, "web"), { recursive: true });
  fs.writeFileSync(path.join(root, "tester.yml"), "services:\n  runner:\n    image: node:22-alpine\n");
  fs.writeFileSync(
    path.join(root, "mesh.json"),
    JSON.stringify({
      name: "mod-mesh",
      services: {
        tester: { compose: "tester.yml", service: "runner" },
        web: { source: "web", extends: { main: { buildArgs: { [key]: value } } } },
      },
    }),
  );
  return root;
}

describe("build-time modes and strict build args", () => {
  it("[MOD01] passes modes as build args for every workflow", () => {
    const root = writeBasic();
    expect(args(root, "dev")).toEqual(modes("dev", "isolated"));
    expect(args(root, "dev", true)).toEqual(modes("dev", "integrated"));
    expect(args(root, "test")).toEqual(modes("test", "isolated"));
    expect(args(root, "prod")).toEqual(modes("prod", "integrated"));
    expect(args(root, "e2e")).toEqual(modes("prod", "integrated"));
  });

  it("[MOD02] keeps modes out of runtime environment and keeps PORT", () => {
    const env = compileServiceComposition("prod", writeBasic(), { validationMode: true }).compose.services.main!
      .environment;
    expect(env).not.toHaveProperty("EXEC_MODE");
    expect(env).not.toHaveProperty("INFRA_MODE");
    expect(env).toHaveProperty("PORT", "3100");
  });

  it.each(["EXEC_MODE", "INFRA_MODE"])("[MOD03] rejects %s set by user config", (key) => {
    const b1 = basicBuild();
    b1.services.main.buildArgs = { [key]: "custom" };
    expect(fail(writeBasic(b1), "dev")).toThrow(/Builder-owned build argument/);

    const b2 = basicBuild();
    b2.prod = { services: { main: { buildArgs: { [key]: "custom" } } } };
    expect(fail(writeBasic(b2), "prod")).toThrow(/Builder-owned build argument/);

    const b3 = basicBuild();
    b3.services.main["override-compose"] = "override.yml";
    const root3 = writeBasic(b3);
    fs.writeFileSync(
      path.join(root3, "override.yml"),
      `services:\n  main:\n    build:\n      args:\n        ${key}: custom\n`,
    );
    expect(fail(root3, "dev")).toThrow(/Builder-owned build argument/);

    const b4 = basicBuild();
    b4.services.main["override-compose"] = "override.yml";
    const root4 = writeBasic(b4);
    fs.writeFileSync(
      path.join(root4, "override.yml"),
      `services:\n  main:\n    build:\n      args: ["${key}=custom"]\n`,
    );
    expect(fail(root4, "dev")).toThrow(/Builder-owned build argument/);

    const meshRoot = meshWithBuildArgs(key, "custom");
    expect(() => compileMeshComposition("prod", meshRoot, { validationMode: true })).toThrow(
      /Builder-owned build argument/,
    );
  });

  it("[MOD04] rejects missing mode ARG or global-only mode ARG", () => {
    const root1 = writeBasic();
    put(
      root1,
      'FROM alpine AS dev\nARG EXEC_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(fail(root1, "dev")).toThrow(/does not declare ARG INFRA_MODE/);

    const root2 = writeBasic();
    put(
      root2,
      'ARG EXEC_MODE\nARG INFRA_MODE\nFROM alpine AS dev\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(fail(root2, "dev")).toThrow(/does not declare ARG (EXEC_MODE|INFRA_MODE)/);
  });

  it("[MOD05] checks mode ARGs across target closure", () => {
    const root1 = writeBasic();
    put(
      root1,
      'FROM alpine AS build\nARG EXEC_MODE\nARG INFRA_MODE\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM alpine AS prod\nCOPY --from=build /a /a\nCMD ["x"]\nHEALTHCHECK CMD true\n',
    );
    expect(args(root1, "prod")).toEqual(modes("prod", "integrated"));

    const root2 = writeBasic();
    put(
      root2,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM alpine AS prod\nCMD ["x"]\nHEALTHCHECK CMD true\n',
    );
    expect(fail(root2, "prod")).toThrow(/does not declare ARG/);
  });

  it("[MOD06] rejects base buildArgs key unused in target closure and names target and arg", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { ONLY_PROD: "x" };
    const root = writeBasic(b);
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\nARG ONLY_PROD\n',
    );
    expect(args(root, "prod")).toMatchObject({ ONLY_PROD: "x" });
    try {
      args(root, "dev");
      throw new Error("Expected dev compile to fail");
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      expect(msg).toContain("dev");
      expect(msg).toContain("ONLY_PROD");
    }
  });

  it("[MOD07] accepts global ARG used in FROM and predefined args, rejects unused global ARG", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { NODE: "22", HTTP_PROXY: "http://p", BUILDKIT_INLINE_CACHE: "1" };
    const root = writeBasic(b);
    put(
      root,
      'ARG NODE=22\nARG UNUSED=1\nFROM node:${NODE} AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(args(root, "dev")).toMatchObject({ NODE: "22", HTTP_PROXY: "http://p", BUILDKIT_INLINE_CACHE: "1" });

    const bBad = basicBuild();
    bBad.services.main.buildArgs = { UNUSED: "1" };
    const rootBad = writeBasic(bBad);
    put(
      rootBad,
      'ARG NODE=22\nARG UNUSED=1\nFROM node:${NODE} AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(fail(rootBad, "dev")).toThrow(/does not declare ARG UNUSED/);
  });

  it("[MOD08] forbids ENV setting mode keys in closure and ONBUILD ARG/ENV anywhere", () => {
    for (const envLine of ["ENV INFRA_MODE=x", "ENV EXEC_MODE x", "ENV A=1 INFRA_MODE=$INFRA_MODE"]) {
      const root = writeBasic();
      put(
        root,
        `FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\n${envLine}\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n`,
      );
      expect(fail(root, "dev")).toThrow(/with ENV/);
    }

    const rootOutside = writeBasic();
    put(
      rootOutside,
      'FROM alpine AS unused\nENV INFRA_MODE=x\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(args(rootOutside, "dev")).toEqual(modes("dev", "isolated"));

    const rootOnbuild = writeBasic();
    put(
      rootOnbuild,
      'FROM alpine AS unused\nONBUILD ARG X\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(fail(rootOnbuild, "dev")).toThrow(/ONBUILD ARG or ONBUILD ENV/);
  });

  it("[MOD09] interpolates only override build.args needing it and escapes $ in compose", () => {
    const b = basicBuild();
    b.services.main["override-compose"] = "override.yml";
    const root = writeBasic(b);
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG V\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    fs.writeFileSync(path.join(root, "override.yml"), 'services:\n  main:\n    build:\n      args:\n        V: "${V}"\n');
    const seen: unknown[] = [];
    const compiled = compileServiceComposition("dev", root, {
      validationMode: true,
      interpolate: (_dir, byService) => {
        seen.push(byService);
        return { main: { V: "a$b" } };
      },
    });
    expect(seen).toEqual([{ main: { V: "${V}" } }]);
    expect((compiled.compose.services.main!.build as { args: Record<string, string> }).args.V).toBe("a$$b");
    expect(compiled.mainBuilds.get(nodeId(undefined, "main"))!.args.V).toBe("a$b");
  });

  it("[MOD10] skips interpolator when no override build arg has an unpaired $", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { J: "a$b" };
    const root = writeBasic(b);
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG J\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    const compiled = compileServiceComposition("dev", root, {
      validationMode: true,
      interpolate: () => {
        throw new Error("Should not be called");
      },
    });
    expect(compiled.mainBuilds.get(nodeId(undefined, "main"))!.args.J).toBe("a$b");
    expect((compiled.compose.services.main!.build as { args: Record<string, string> }).args.J).toBe("a$$b");
  });

  it("[MOD11] records mainBuilds metadata, referenceArgKeys, and mesh entries", () => {
    const b = basicBuild();
    b.services.main.buildArgs = {
      URL: "${main.endpoints.http.network_url}",
      OVERRIDDEN: "${main.endpoints.http.network_url}",
    };
    b.services.main["override-compose"] = "override.yml";
    const root = writeBasic(b);
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG URL\nARG OVERRIDDEN\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    fs.writeFileSync(
      path.join(root, "override.yml"),
      'services:\n  main:\n    build:\n      args:\n        OVERRIDDEN: literal\n',
    );
    const compiled = compileServiceComposition("prod", root, { validationMode: true });
    const mb = compiled.mainBuilds.get(nodeId(undefined, "main"))!;
    expect(mb.target).toBe("prod");
    expect(mb.contextDir).toBe(root);
    expect(mb.dockerfile).toBe(path.join(root, "Dockerfile"));
    expect(mb.referenceArgKeys).toEqual(["URL"]);

    const meshRoot = fixtureDir("mod11-mesh");
    const s1 = writeBasic();
    const s2 = writeBasic();
    fs.cpSync(s1, path.join(meshRoot, "a"), { recursive: true });
    fs.cpSync(s2, path.join(meshRoot, "b"), { recursive: true });
    fs.writeFileSync(path.join(meshRoot, "tester.yml"), "services:\n  runner:\n    image: node:22-alpine\n");
    fs.writeFileSync(
      path.join(meshRoot, "mesh.json"),
      JSON.stringify({
        name: "mod11-mesh",
        services: {
          tester: { compose: "tester.yml", service: "runner" },
          a: { source: "a" },
          b: { source: "b" },
        },
      }),
    );
    const meshCompiled = compileMeshComposition("prod", meshRoot, { validationMode: true });
    expect([...meshCompiled.mainBuilds.keys()].sort()).toEqual([nodeId("a", "main"), nodeId("b", "main")].sort());
  });

  it("[MOD12] compileApplicationEnv output has no mode keys", () => {
    const root = writeBasic();
    const env = compileApplicationEnv("prod", root, { validationMode: true }, (yaml) => ({
      services: { main: { environment: parseYaml(yaml).services.main.environment } },
    }));
    expect(env).not.toHaveProperty("EXEC_MODE");
    expect(env).not.toHaveProperty("INFRA_MODE");
    expect(env).toHaveProperty("PORT", "3100");
  });
});
