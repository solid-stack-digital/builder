import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import type { spawn } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import { handleMeshDown } from "../../src/commands/mesh/commands/down/handler.js";
import { handlePrune } from "../../src/commands/prune/handler.js";
import { handleServiceDown } from "../../src/commands/service/commands/down/handler.js";
import {
  registerActiveCompose,
  resetSignalHandlersForTests,
} from "../../src/core/composeCleanup.js";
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
import { runMeshTestE2e } from "../../src/core/mesh/runners/runMeshTestE2e.js";
import { runLongLived } from "../../src/core/runners/runLongLived.js";
import { runTestE2e } from "../../src/core/runners/runTestE2e.js";
import { runTestUnit } from "../../src/core/runners/runTestUnit.js";
import * as teardownMod from "../../src/core/teardownCompose.js";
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

  it("[CLN07] runners forward removeImages: local only when cleanImages is true and always set pruneDanglingLifecycle", async () => {
    const root = writeBasic();

    const unitCalls: Array<teardownMod.TeardownOptions | undefined> = [];
    await runTestUnit(
      { projectDir: root, debug: false, detach: false, cleanImages: false },
      {
        checkPorts: async () => {},
        compose: async () => 0,
        teardown: async (_y, _r, opts) => {
          unitCalls.push(opts);
        },
      },
    );
    expect(unitCalls[0]?.silent).toBe(true);
    expect(unitCalls[0]?.pruneDanglingLifecycle).toBeUndefined();
    expect(unitCalls[1]).toEqual({
      removeVolumes: true,
      pruneDanglingLifecycle: "test",
    });

    const unitCleanCalls: Array<teardownMod.TeardownOptions | undefined> = [];
    const unitExit = await runTestUnit(
      { projectDir: root, debug: false, detach: false, cleanImages: true },
      {
        checkPorts: async () => {},
        compose: async () => 3,
        teardown: async (_y, _r, opts) => {
          unitCleanCalls.push(opts);
        },
      },
    );
    expect(unitExit).toBe(3);
    expect(unitCleanCalls[1]).toEqual({
      removeVolumes: true,
      removeImages: "local",
      pruneDanglingLifecycle: "test",
    });

    const e2eCalls: Array<teardownMod.TeardownOptions | undefined> = [];
    await runTestE2e(
      { projectDir: root, debug: false, detach: false, cleanImages: true },
      {
        checkPorts: async () => {},
        teardown: async (_y, _r, opts) => {
          e2eCalls.push(opts);
        },
        finite: {
          compose: async () => 0,
          inspectRunnerExit: () => 0,
        },
      },
    );
    expect(e2eCalls[0]?.silent).toBe(true);
    expect(e2eCalls[0]?.pruneDanglingLifecycle).toBeUndefined();
    expect(e2eCalls[1]).toEqual({
      removeVolumes: true,
      removeImages: "local",
      pruneDanglingLifecycle: "test",
    });

    const meshRoot = writeBasic();
    fs.writeFileSync(
      path.join(meshRoot, "mesh.json"),
      JSON.stringify({
        name: "v41-mesh",
        services: {
          app: { source: "." },
          tester: { compose: "e2e/compose.yml", service: "runner" },
        },
      }),
    );
    const meshCalls: Array<teardownMod.TeardownOptions | undefined> = [];
    await runMeshTestE2e(
      { projectDir: meshRoot, cleanImages: true },
      {
        checkPorts: async () => {},
        teardown: async (_y, _r, opts) => {
          meshCalls.push(opts);
        },
        finite: {
          compose: async () => 0,
          inspectRunnerExit: () => 0,
        },
      },
    );
    expect(meshCalls[1]).toEqual({
      removeVolumes: true,
      removeImages: "local",
      pruneDanglingLifecycle: "test",
    });

    const prodCalls: Array<teardownMod.TeardownOptions | undefined> = [];
    await runLongLived(
      "prod",
      root,
      { projectDir: root, debug: false, detach: false },
      (validationMode) => compileServiceComposition("prod", root, { validationMode }),
      "service",
      {
        checkPorts: async () => {},
        compose: async () => 0,
        teardown: async (_y, _r, opts) => {
          prodCalls.push(opts);
        },
      },
    );
    expect(prodCalls[0]).toEqual({
      removeVolumes: false,
      pruneDanglingLifecycle: "prod",
    });
  });

  it("[CLN08] signal cleanup forwards removeImages and pruneDanglingLifecycle from registerActiveCompose", async () => {
    resetSignalHandlersForTests();
    const root = writeBasic();
    const teardownSpy = vi
      .spyOn(teardownMod, "teardownCompose")
      .mockResolvedValue(undefined);
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);

    const unregister = registerActiveCompose("services: {}\n", root, {
      removeVolumes: true,
      removeImages: "local",
      pruneDanglingLifecycle: "test",
    });

    try {
      process.emit("SIGTERM");
      await new Promise((r) => setTimeout(r, 20));
      expect(teardownSpy).toHaveBeenCalledWith("services: {}\n", root, {
        removeVolumes: true,
        removeImages: "local",
        pruneDanglingLifecycle: "test",
      });
      expect(exitSpy).toHaveBeenCalled();
    } finally {
      unregister();
      resetSignalHandlersForTests();
    }
  });

  it("[CLN09] CLI --clean-images rejects dev/prod with exitCode 2 and accepts test stages", async () => {
    const root = writeBasic();
    const meshRoot = writeBasic();
    fs.writeFileSync(
      path.join(meshRoot, "mesh.json"),
      JSON.stringify({
        name: "v41-mesh-cli",
        services: {
          app: { source: "." },
          tester: { compose: "e2e/compose.yml", service: "runner" },
        },
      }),
    );

    for (const argv of [
      ["node", "builder", "service", "up", "dev", "-C", root, "--dry-run", "--skip-checks", "--clean-images"],
      ["node", "builder", "service", "up", "prod", "-C", root, "--dry-run", "--skip-checks", "--clean-images"],
      ["node", "builder", "mesh", "up", "dev", "-C", meshRoot, "--dry-run", "--skip-checks", "--clean-images"],
      ["node", "builder", "mesh", "up", "prod", "-C", meshRoot, "--dry-run", "--skip-checks", "--clean-images"],
    ]) {
      try {
        await runCli(argv);
        expect.unreachable(`expected ScriptError for ${argv.join(" ")}`);
      } catch (err) {
        expect(err).toBeInstanceOf(ScriptError);
        expect((err as ScriptError).exitCode).toBe(2);
      }
    }

    await expect(
      runCli([
        "node",
        "builder",
        "service",
        "up",
        "test",
        "-C",
        root,
        "--dry-run",
        "--skip-checks",
        "--clean-images",
      ]),
    ).resolves.toBeUndefined();

    await expect(
      runCli([
        "node",
        "builder",
        "mesh",
        "up",
        "test",
        "-C",
        meshRoot,
        "--dry-run",
        "--skip-checks",
        "--clean-images",
      ]),
    ).resolves.toBeUndefined();
  });

  it("[CLN10] down defaults removeVolumes to true for test stages and false for dev/prod", async () => {
    const root = writeBasic();
    const calls: Array<{ stage: string; opts: teardownMod.TeardownOptions | undefined }> = [];
    const spy = vi
      .spyOn(teardownMod, "teardownCompose")
      .mockImplementation(async (_y, _r, opts) => {
        calls.push({ stage: opts?.projectName ?? "", opts });
      });

    for (const stage of ["test", "test-unit", "test-e2e"]) {
      calls.length = 0;
      await handleServiceDown(stage, { projectDir: root });
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) {
        expect(c.opts?.removeVolumes).toBe(true);
        expect(c.opts?.pruneDanglingLifecycle).toBe("test");
      }
    }

    calls.length = 0;
    await handleServiceDown("dev", { projectDir: root });
    expect(calls[0]?.opts?.removeVolumes).toBe(false);
    expect(calls[0]?.opts?.pruneDanglingLifecycle).toBe("dev");

    calls.length = 0;
    await handleServiceDown("prod", { projectDir: root });
    expect(calls[0]?.opts?.removeVolumes).toBe(false);
    expect(calls[0]?.opts?.pruneDanglingLifecycle).toBe("prod");

    calls.length = 0;
    await handleServiceDown("prod", { projectDir: root, volumes: true });
    expect(calls[0]?.opts?.removeVolumes).toBe(true);

    const meshRoot = writeBasic();
    fs.writeFileSync(
      path.join(meshRoot, "mesh.json"),
      JSON.stringify({
        name: "v41-mesh-down",
        services: {
          app: { source: "." },
          tester: { compose: "e2e/compose.yml", service: "runner" },
        },
      }),
    );
    spy.mockClear();
    await handleMeshDown("test", { projectDir: meshRoot });
    expect(spy).toHaveBeenCalled();
    for (const call of spy.mock.calls) {
      expect(call[2]?.removeVolumes).toBe(true);
      expect(call[2]?.pruneDanglingLifecycle).toBe("test");
    }

    spy.mockClear();
    await handleMeshDown("dev", { projectDir: meshRoot });
    expect(spy).toHaveBeenCalled();
    for (const call of spy.mock.calls) {
      expect(call[2]?.removeVolumes).toBe(false);
      expect(call[2]?.pruneDanglingLifecycle).toBe("dev");
    }
  });

  it("[CLN11] handlePrune supports --images, --all, --lifecycle, --build-cache, --dry-run, and rejects invalid combos", async () => {
    const calls: string[][] = [];
    const spawn = ((_cmd: string, args: string[]) => {
      calls.push(args);
      return { status: 0, stdout: "", stderr: "" };
    }) as unknown as typeof import("node:child_process").spawnSync;

    await handlePrune({ images: true }, spawn);
    expect(calls.map((a) => a[0])).toEqual(["container", "network", "image"]);
    expect(calls[2]).toContain("-a");

    calls.length = 0;
    await handlePrune({ all: true, lifecycle: "test" }, spawn);
    expect(calls.map((a) => a[0])).toEqual(["container", "network", "volume", "image"]);
    for (const a of calls) {
      expect(a).toContain("label=dev.solidstack.builder.lifecycle=test");
    }

    const root = writeBasic();
    const out = createOutput({
      mode: "logfile",
      dir: path.join(root, "prune-logs"),
      command: "prune",
    });
    try {
      await runWithOutput(out, async () => {
        calls.length = 0;
        await handlePrune({ buildCache: true }, spawn);
        expect(calls.map((a) => a[0])).toEqual([
          "container",
          "network",
          "image",
          "builder",
        ]);
      });
    } finally {
      await out.close();
    }
    expect(fs.readFileSync(out.logPath!, "utf8")).toMatch(/host-wide/i);

    await expect(
      runCli(["node", "builder", "prune", "--lifecycle", "invalid"]),
    ).rejects.toMatchObject({ exitCode: 2 });

    await expect(
      runCli(["node", "builder", "prune", "--lifecycle", "test", "--build-cache"]),
    ).rejects.toMatchObject({ exitCode: 2 });
  });

  it("[CLN12] handlePrune honors dry-run, silent mode, and logfile mode", async () => {
    const root = writeBasic();
    const calls: string[][] = [];
    const spawn = ((_cmd: string, args: string[]) => {
      calls.push(args);
      return { status: 0, stdout: "pruned\n", stderr: "" };
    }) as unknown as typeof import("node:child_process").spawnSync;

    const silentOut = createOutput({ mode: "silent" });
    await runWithOutput(silentOut, async () => {
      await handlePrune({ all: true, buildCache: true, dryRun: true }, spawn);
    });
    expect(calls).toEqual([]);

    const logOut = createOutput({
      mode: "logfile",
      dir: path.join(root, "prune-log2"),
      command: "prune",
    });
    try {
      await runWithOutput(logOut, async () => {
        await handlePrune({ images: true }, spawn);
      });
    } finally {
      await logOut.close();
    }
    expect(calls).toHaveLength(3);
    const logContent = fs.readFileSync(logOut.logPath!, "utf8");
    expect(logContent).toContain("pruned");
  });
});
