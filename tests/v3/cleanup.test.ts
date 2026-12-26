import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileServiceComposition } from "../../src/core/composition/compileServiceComposition.js";
import {
  BUILDER_LIFECYCLE_LABEL,
  BUILDER_OWNER_LABEL,
} from "../../src/core/composition/compileGraphComposition.js";
import { exportDockerfile } from "../../src/core/dockerfile/exportDockerfile.js";
import {
  buildPruneCommands,
  parseBuilderLifecycle,
} from "../../src/core/dockerPrune.js";
import { createOutput, runWithOutput } from "../../src/core/output/index.js";
import { teardownCompose } from "../../src/core/teardownCompose.js";
import { ScriptError } from "../../src/errors/ScriptError.js";
import { basicBuild, writeBasic } from "./support/fixtures.js";

afterEach(() => vi.restoreAllMocks());

function makeFakeSpawn(
  calls: Array<{ cmd: string; args: readonly string[] }>,
  exitByCmd?: (cmd: string, args: readonly string[]) => number,
): typeof spawn {
  return ((cmd: string, args: readonly string[]) => {
    calls.push({ cmd, args: [...args] });
    const child = new EventEmitter() as EventEmitter & {
      stdin: EventEmitter & { write: () => void; end: () => void };
      stdout: EventEmitter | null;
      stderr: EventEmitter | null;
      kill: () => void;
    };
    child.stdin = Object.assign(new EventEmitter(), {
      write: () => {},
      end: () => {},
    });
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const status = exitByCmd ? exitByCmd(cmd, args) : 0;
    queueMicrotask(() => child.emit("close", status));
    return child as unknown as ReturnType<typeof spawn>;
  }) as typeof spawn;
}

describe("V4.1 Docker cleanup & scoped prune (unit/integration)", () => {
  it("[CLN01] stamps owned and lifecycle labels on services, build.labels, and non-external resources", () => {
    const build = basicBuild();
    build.services.main.requisites = { mod1: "dependency", mod2: "dependency" };
    build.dev = {
      "on-inframode-isolated": {
        services: { main: { requisites: { mod1: "dependency", mod2: "dependency" } } },
      },
    };
    build.test = {
      "on-inframode-isolated": {
        services: { main: { requisites: { mod1: "dependency", mod2: "dependency" } } },
      },
    };
    build.services.mod1 = { compose: "mod1.yml", service: "api" };
    build.services.mod2 = { compose: "mod2.yml", service: "worker" };
    const root = writeBasic(build);
    fs.mkdirSync(path.join(root, "mod1ctx"), { recursive: true });
    fs.writeFileSync(path.join(root, "mod1ctx", "Dockerfile"), "FROM alpine\n");
    fs.mkdirSync(path.join(root, "mod2ctx"), { recursive: true });
    fs.writeFileSync(path.join(root, "mod2ctx", "Dockerfile"), "FROM alpine\n");
    fs.writeFileSync(
      path.join(root, "mod1.yml"),
      [
        "services:",
        "  api:",
        "    build: ./mod1ctx",
        "    healthcheck:",
        '      test: ["CMD", "true"]',
        "    networks:",
        "      - ext_net",
        "    volumes:",
        "      - local_vol:/data",
        "networks:",
        "  ext_net:",
        "    external: true",
        "volumes:",
        "  local_vol: {}",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(root, "mod2.yml"),
      [
        "services:",
        "  worker:",
        "    build:",
        "      context: ./mod2ctx",
        "      labels:",
        '        - "custom=1"',
        "    healthcheck:",
        '      test: ["CMD", "true"]',
        "    volumes:",
        "      - ext_vol:/ext",
        "volumes:",
        "  ext_vol:",
        "    external: true",
        "",
      ].join("\n"),
    );

    const expected: Array<readonly ["dev" | "prod" | "test" | "e2e", "dev" | "prod" | "test"]> = [
      ["dev", "dev"],
      ["prod", "prod"],
      ["test", "test"],
      ["e2e", "test"],
    ];

    for (const [stage, lifecycle] of expected) {
      const compiled = compileServiceComposition(stage, root, { validationMode: true });
      const services = compiled.compose.services;

      for (const svc of Object.values(services)) {
        expect(svc.labels).toMatchObject({
          [BUILDER_OWNER_LABEL]: "true",
          [BUILDER_LIFECYCLE_LABEL]: lifecycle,
        });
      }

      const mod1Svc = Object.entries(services).find(([k]) => k.includes("mod1"))?.[1];
      expect(mod1Svc?.build).toMatchObject({
        context: "./mod1ctx",
        labels: {
          [BUILDER_OWNER_LABEL]: "true",
          [BUILDER_LIFECYCLE_LABEL]: lifecycle,
        },
      });

      const mod2Svc = Object.entries(services).find(([k]) => k.includes("mod2"))?.[1];
      expect(mod2Svc?.build).toMatchObject({
        context: "./mod2ctx",
        labels: {
          custom: "1",
          [BUILDER_OWNER_LABEL]: "true",
          [BUILDER_LIFECYCLE_LABEL]: lifecycle,
        },
      });

      const nonExternalVolumes = Object.entries(compiled.compose.volumes ?? {}).filter(
        ([, v]) => !(v as { external?: unknown }).external,
      );
      expect(nonExternalVolumes.length).toBeGreaterThan(0);
      for (const [, vol] of nonExternalVolumes) {
        expect(vol).toMatchObject({
          labels: {
            [BUILDER_OWNER_LABEL]: "true",
            [BUILDER_LIFECYCLE_LABEL]: lifecycle,
          },
        });
      }

      const extNet = Object.entries(compiled.compose.networks ?? {}).find(
        ([, n]) => (n as { external?: unknown }).external,
      );
      expect(extNet?.[1]).not.toHaveProperty("labels");

      const extVol = Object.entries(compiled.compose.volumes ?? {}).find(
        ([, v]) => (v as { external?: unknown }).external,
      );
      expect(extVol?.[1]).not.toHaveProperty("labels");
    }
  });

  it("[CLN02] stamping build.labels does not pollute mainBuilds.buildKeys during export dockerfile", () => {
    const root = writeBasic();
    fs.writeFileSync(
      path.join(root, "Dockerfile"),
      [
        "FROM alpine AS dev",
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        'CMD ["echo", "dev"]',
        "HEALTHCHECK CMD true",
        "FROM dev AS test",
        'CMD ["echo", "test"]',
        "FROM dev AS prod",
        'CMD ["echo", "prod"]',
        "",
      ].join("\n"),
    );
    const compiled = compileServiceComposition("prod", root, { validationMode: true });
    const mainId = [...compiled.mainBuilds.keys()][0]!;
    const mainBuild = compiled.mainBuilds.get(mainId)!;
    expect(mainBuild.buildKeys).not.toContain("labels");
    expect((compiled.compose.services.main!.build as Record<string, unknown>).labels).toMatchObject({
      [BUILDER_OWNER_LABEL]: "true",
      [BUILDER_LIFECYCLE_LABEL]: "prod",
    });

    const out = path.join(root, "exported.Dockerfile");
    const result = exportDockerfile(
      { composition: "service", stage: "prod", full: false },
      { projectDir: root, out },
    );
    expect(fs.existsSync(result.dockerfile)).toBe(true);
  });

  it("[CLN03] teardownCompose with removeVolumes: false runs rm -s -f -v across all services before down", async () => {
    const root = writeBasic();
    const yaml = "services:\n  db:\n    image: postgres:16\n";

    const yamlCalls: Array<{ cmd: string; args: readonly string[] }> = [];
    await teardownCompose(yaml, root, {
      removeVolumes: false,
      spawnProcess: makeFakeSpawn(yamlCalls),
    });
    expect(yamlCalls.map((c) => c.args)).toEqual([
      ["compose", "--project-directory", root, "-f", "-", "rm", "-s", "-f", "-v"],
      ["compose", "--project-directory", root, "-f", "-", "down", "--remove-orphans"],
    ]);

    const projectCalls: Array<{ cmd: string; args: readonly string[] }> = [];
    await teardownCompose("", root, {
      projectName: "app-dev",
      removeVolumes: false,
      spawnProcess: makeFakeSpawn(projectCalls),
    });
    expect(projectCalls.map((c) => c.args)).toEqual([
      ["compose", "-p", "app-dev", "rm", "-s", "-f", "-v"],
      ["compose", "-p", "app-dev", "down", "--remove-orphans"],
    ]);
  });

  it("[CLN04] teardownCompose forwards --rmi local, runs lifecycle dangling-image prune, and warns without failing on prune error", async () => {
    const root = writeBasic();
    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    await teardownCompose("services:\n  app:\n    image: alpine\n", root, {
      removeVolumes: true,
      removeImages: "local",
      pruneDanglingLifecycle: "test",
      spawnProcess: makeFakeSpawn(calls),
    });
    expect(calls.map((c) => c.args)).toEqual([
      ["compose", "--project-directory", root, "-f", "-", "down", "-v", "--rmi", "local", "--remove-orphans"],
      [
        "image",
        "prune",
        "-f",
        "--filter",
        "label=dev.solidstack.builder.owned=true",
        "--filter",
        "label=dev.solidstack.builder.lifecycle=test",
      ],
    ]);

    const silentCalls: Array<{ cmd: string; args: readonly string[] }> = [];
    await teardownCompose("services:\n  app:\n    image: alpine\n", root, {
      removeVolumes: true,
      pruneDanglingLifecycle: "test",
      silent: true,
      spawnProcess: makeFakeSpawn(silentCalls),
    });
    expect(silentCalls.map((c) => c.args)).toEqual([
      ["compose", "--project-directory", root, "-f", "-", "down", "-v", "--remove-orphans"],
    ]);

    const warnCalls: Array<{ cmd: string; args: readonly string[] }> = [];
    const logDir = path.join(root, "logs");
    const output = createOutput({ mode: "logfile", dir: logDir, command: "prune-warn" });
    try {
      await runWithOutput(output, async () => {
        await expect(
          teardownCompose("services:\n  app:\n    image: alpine\n", root, {
            removeVolumes: true,
            pruneDanglingLifecycle: "test",
            spawnProcess: makeFakeSpawn(warnCalls, (_cmd, args) =>
              args[0] === "image" && args[1] === "prune" ? 1 : 0,
            ),
          }),
        ).resolves.toBeUndefined();
      });
    } finally {
      await output.close();
    }
    const logText = fs.readFileSync(output.logPath!, "utf8");
    expect(logText).toMatch(/dangling/i);
  });

  it("[CLN05] buildPruneCommands constructs exact scoped Docker arguments", () => {
    expect(buildPruneCommands({})).toEqual([
      {
        kind: "container",
        args: ["container", "prune", "-f", "--filter", "label=dev.solidstack.builder.owned=true"],
        hostWide: false,
      },
      {
        kind: "network",
        args: ["network", "prune", "-f", "--filter", "label=dev.solidstack.builder.owned=true"],
        hostWide: false,
      },
      {
        kind: "image",
        args: ["image", "prune", "-f", "--filter", "label=dev.solidstack.builder.owned=true"],
        hostWide: false,
      },
    ]);

    expect(buildPruneCommands({ volumes: true })).toContainEqual({
      kind: "volume",
      args: ["volume", "prune", "-f", "-a", "--filter", "label=dev.solidstack.builder.owned=true"],
      hostWide: false,
    });

    expect(buildPruneCommands({ images: true })).toContainEqual({
      kind: "image",
      args: ["image", "prune", "-f", "-a", "--filter", "label=dev.solidstack.builder.owned=true"],
      hostWide: false,
    });

    const allCmds = buildPruneCommands({ all: true });
    expect(allCmds.map((c) => c.kind)).toEqual(["container", "network", "volume", "image"]);
    expect(allCmds.some((c) => c.kind === "build-cache")).toBe(false);
    expect(allCmds.find((c) => c.kind === "volume")?.args).toContain("-a");
    expect(allCmds.find((c) => c.kind === "image")?.args).toContain("-a");

    const scopedAll = buildPruneCommands({ lifecycle: "test", all: true });
    expect(scopedAll).toHaveLength(4);
    for (const cmd of scopedAll) {
      expect(cmd.args).toContain("label=dev.solidstack.builder.owned=true");
      expect(cmd.args).toContain("label=dev.solidstack.builder.lifecycle=test");
    }

    const withCache = buildPruneCommands({ buildCache: true });
    expect(withCache).toContainEqual({
      kind: "build-cache",
      args: ["builder", "prune", "-f"],
      hostWide: true,
    });
  });

  it("[CLN06] parseBuilderLifecycle and buildPruneCommands reject invalid combinations with ScriptError(exitCode: 2)", () => {
    try {
      parseBuilderLifecycle("staging");
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ScriptError);
      expect((err as ScriptError).exitCode).toBe(2);
    }

    try {
      buildPruneCommands({ lifecycle: "test", buildCache: true });
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(ScriptError);
      expect((err as ScriptError).exitCode).toBe(2);
    }
  });
});
