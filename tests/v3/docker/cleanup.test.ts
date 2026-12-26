import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { handlePrune } from "../../../src/commands/prune/handler.js";
import { compileServiceComposition } from "../../../src/core/composition/compileServiceComposition.js";
import { runTestE2e } from "../../../src/core/runners/runTestE2e.js";
import { teardownCompose } from "../../../src/core/teardownCompose.js";
import { deriveProjectName } from "../../../src/utils/projectName.js";
import {
  anonymousVolumes,
  cleanupFixtureProjects,
  dockerFixture,
  imageId,
  imagesByProject,
  statusByProject,
  write,
  type DockerFixture,
} from "./support.js";

const CLEANUP_FIXTURES: DockerFixture[] = [];

afterEach(async () => {
  while (CLEANUP_FIXTURES.length > 0) {
    const f = CLEANUP_FIXTURES.pop()!;
    await cleanupFixtureProjects(f.root, f.name, ["dev", "test", "e2e"]);
  }
});

describe("real V4.1 Docker cleanup & scoped prune", () => {
  it("[CLN13] dev teardown with removeVolumes: false removes image-declared anonymous volumes while preserving named volumes", async () => {
    const f = dockerFixture("cln13");
    CLEANUP_FIXTURES.push(f);
    const baseDockerfile = fs.readFileSync(path.join(f.root, "Dockerfile"), "utf8");
    write(
      f,
      "Dockerfile",
      baseDockerfile.replace("FROM dev AS test\n", "VOLUME /var/lib/anon\nFROM dev AS test\n"),
    );
    write(
      f,
      "build.json",
      JSON.stringify({
        name: f.name,
        services: {
          main: {
            endpoints: { http: { port: 3100, publicPort: "AUTO", primary: true, scheme: "http" } },
            env: { ROLE: "main", NONCE: f.nonce, MARKER_DIR: "/markers" },
            "override-compose": "override.yml",
          },
          tester: { compose: "e2e/tester.yml", service: "runner" },
        },
      }),
    );
    write(
      f,
      "override.yml",
      [
        "services:",
        "  main:",
        "    volumes:",
        "      - ./markers:/markers",
        "      - persist:/persist",
        "volumes:",
        "  persist: {}",
        "",
      ].join("\n"),
    );
    write(f, "e2e/tester.yml", `services:\n  runner:\n    image: ${f.image}\n`);

    const compiled = compileServiceComposition("dev", f.root, { validationMode: true });
    const yaml = stringify(compiled.compose);

    const before = anonymousVolumes();
    const up = spawnSync(
      "docker",
      ["compose", "--project-directory", f.root, "-f", "-", "up", "--build", "--detach", "--wait", "main"],
      { cwd: f.root, input: yaml, encoding: "utf8", timeout: 90_000 },
    );
    expect(up.status, `${up.stdout}\n${up.stderr}`).toBe(0);

    try {
      const during = [...anonymousVolumes()].filter((v) => !before.has(v));
      expect(during.length).toBeGreaterThanOrEqual(1);

      await teardownCompose(yaml, f.root, { removeVolumes: false });
      const after = anonymousVolumes();
      const leaked = [...after].filter((v) => !before.has(v));
      expect(leaked).toEqual([]);
      expect(statusByProject(compiled.projectName).volumes).toHaveLength(1);
    } finally {
      await cleanupFixtureProjects(f.root, f.name, ["dev"]);
    }
  }, 120_000);

  it("[CLN14] test E2E removes anonymous volumes, prunes dangling test images on rebuild, and removes local images with --clean-images", async () => {
    const f = dockerFixture("cln14");
    CLEANUP_FIXTURES.push(f);
    const baseDockerfile = fs.readFileSync(path.join(f.root, "Dockerfile"), "utf8");
    write(f, "Dockerfile", `${baseDockerfile}RUN echo rev-1 > /tmp/rev\n`);
    write(
      f,
      "dep/Dockerfile",
      `FROM ${f.image}\nVOLUME /var/lib/anon\nCMD ["python", "/runtime/serve.py"]\nHEALTHCHECK --interval=1s --timeout=1s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5432/health',timeout=1)"\n`,
    );
    write(
      f,
      "dep.yml",
      [
        "services:",
        "  dep:",
        "    build: ./dep",
        "    environment:",
        "      ROLE: dep",
        '      PORT: "5432"',
        `      NONCE: ${f.nonce}`,
        "      MARKER_DIR: /markers",
        "    volumes:",
        "      - ./markers:/markers",
        "",
      ].join("\n"),
    );
    write(
      f,
      "build.json",
      JSON.stringify({
        name: f.name,
        services: {
          main: {
            endpoints: { http: { port: 3100, publicPort: "AUTO", primary: true, scheme: "http" } },
            requisites: { dep: "dependency" },
            env: { ROLE: "main", NONCE: f.nonce, MARKER_DIR: "/markers" },
            "override-compose": "override.yml",
          },
          dep: { compose: "dep.yml", service: "dep" },
          tester: { compose: "e2e/tester.yml", service: "runner" },
        },
      }),
    );
    write(f, "override.yml", "services:\n  main:\n    volumes:\n      - ./markers:/markers\n");
    write(
      f,
      "e2e/tester.yml",
      [
        "services:",
        "  runner:",
        `    image: ${f.image}`,
        '    command: ["python", "/runtime/runner.py"]',
        "    network_mode: host",
        "    environment:",
        `      NONCE: ${f.nonce}`,
        "      MARKER_DIR: /markers",
        "    volumes:",
        "      - ../markers:/markers",
        "",
      ].join("\n"),
    );

    const before = anonymousVolumes();
    const passStatus = await runTestE2e({ projectDir: f.root, debug: false, detach: false });
    expect(passStatus).toBe(0);
    expect([...anonymousVolumes()].filter((v) => !before.has(v))).toEqual([]);

    const e2eProject = deriveProjectName(f.name, "e2e");
    const builtMainImage = `${e2eProject}-main`;
    const inspectLabels = spawnSync(
      "docker",
      ["image", "inspect", builtMainImage, "--format", "{{json .Config.Labels}}"],
      { encoding: "utf8" },
    );
    expect(inspectLabels.status).toBe(0);
    const labels = JSON.parse(inspectLabels.stdout.trim()) as Record<string, string>;
    expect(labels["dev.solidstack.builder.owned"]).toBe("true");
    expect(labels["dev.solidstack.builder.lifecycle"]).toBe("test");
    const firstImageId = imageId(builtMainImage);
    expect(firstImageId).toBeDefined();

    // Force rebuild to create a dangling previous image + failing tester exit 5
    write(f, "Dockerfile", `${baseDockerfile}RUN echo rev-2 > /tmp/rev\n`);
    write(
      f,
      "e2e/tester.yml",
      [
        "services:",
        "  runner:",
        `    image: ${f.image}`,
        '    command: ["python", "/runtime/runner.py"]',
        "    network_mode: host",
        "    environment:",
        `      NONCE: ${f.nonce}`,
        "      MARKER_DIR: /markers",
        '      EXIT_STATUS: "5"',
        "    volumes:",
        "      - ../markers:/markers",
        "",
      ].join("\n"),
    );
    const failStatus = await runTestE2e({ projectDir: f.root, debug: false, detach: false });
    expect(failStatus).toBe(5);
    expect([...anonymousVolumes()].filter((v) => !before.has(v))).toEqual([]);

    const secondImageId = imageId(builtMainImage);
    expect(secondImageId).toBeDefined();
    expect(secondImageId).not.toBe(firstImageId);
    if (firstImageId) expect(imageId(firstImageId)).toBeUndefined();

    const dangling = spawnSync(
      "docker",
      [
        "image",
        "ls",
        "-q",
        "--filter",
        "dangling=true",
        "--filter",
        "label=dev.solidstack.builder.owned=true",
        "--filter",
        "label=dev.solidstack.builder.lifecycle=test",
      ],
      { encoding: "utf8" },
    );
    expect(dangling.stdout.trim()).toBe("");

    // Re-run passing with cleanImages: true
    write(
      f,
      "e2e/tester.yml",
      [
        "services:",
        "  runner:",
        `    image: ${f.image}`,
        '    command: ["python", "/runtime/runner.py"]',
        "    network_mode: host",
        "    environment:",
        `      NONCE: ${f.nonce}`,
        "      MARKER_DIR: /markers",
        "    volumes:",
        "      - ../markers:/markers",
        "",
      ].join("\n"),
    );
    const cleanStatus = await runTestE2e({
      projectDir: f.root,
      debug: false,
      detach: false,
      cleanImages: true,
    });
    expect(cleanStatus).toBe(0);
    expect([...anonymousVolumes()].filter((v) => !before.has(v))).toEqual([]);
    expect(imagesByProject(e2eProject)).toEqual([]);
  }, 180_000);

  it("[CLN15] builder prune --lifecycle test --images --volumes removes test images while preserving dev images", async () => {
    const fDev = dockerFixture("cln15dev");
    const fTest = dockerFixture("cln15test");
    CLEANUP_FIXTURES.push(fDev, fTest);

    for (const f of [fDev, fTest]) {
      write(
        f,
        "build.json",
        JSON.stringify({
          name: f.name,
          services: {
            main: {
              endpoints: { http: { port: 3100, publicPort: "AUTO", primary: true, scheme: "http" } },
              "override-compose": "override.yml",
            },
            tester: { compose: "e2e/tester.yml", service: "runner" },
          },
        }),
      );
      write(
        f,
        "override.yml",
        ["services:", "  main:", "    volumes:", "      - data:/data", "volumes:", "  data: {}", ""].join("\n"),
      );
      write(f, "e2e/tester.yml", `services:\n  runner:\n    image: ${f.image}\n`);
    }

    const devCompiled = compileServiceComposition("dev", fDev.root, { validationMode: true });
    const testCompiled = compileServiceComposition("test", fTest.root, { validationMode: true });

    try {
      for (const [f, compiled] of [
        [fDev, devCompiled],
        [fTest, testCompiled],
      ] as const) {
        const composeYaml = stringify(compiled.compose);
        const up = spawnSync(
          "docker",
          ["compose", "--project-directory", f.root, "-f", "-", "up", "--build", "--no-start", "main"],
          { cwd: f.root, input: composeYaml, encoding: "utf8", timeout: 90_000 },
        );
        expect(up.status, `${up.stdout}\n${up.stderr}`).toBe(0);

        const rm = spawnSync(
          "docker",
          ["compose", "--project-directory", f.root, "-f", "-", "rm", "-f", "main"],
          { cwd: f.root, input: composeYaml, encoding: "utf8", timeout: 90_000 },
        );
        expect(rm.status, `${rm.stdout}\n${rm.stderr}`).toBe(0);
      }

      expect(imagesByProject(devCompiled.projectName).length).toBeGreaterThan(0);
      expect(statusByProject(devCompiled.projectName).volumes).toHaveLength(1);
      expect(imagesByProject(testCompiled.projectName).length).toBeGreaterThan(0);
      expect(statusByProject(testCompiled.projectName).volumes).toHaveLength(1);

      await handlePrune({ lifecycle: "test", images: true, volumes: true });
      expect(imagesByProject(testCompiled.projectName)).toEqual([]);
      expect(statusByProject(testCompiled.projectName).volumes).toEqual([]);
      expect(imagesByProject(devCompiled.projectName).length).toBeGreaterThan(0);
      expect(statusByProject(devCompiled.projectName).volumes).toHaveLength(1);
    } finally {
      await cleanupFixtureProjects(fDev.root, fDev.name, ["dev"]);
      await cleanupFixtureProjects(fTest.root, fTest.name, ["test"]);
    }
  }, 120_000);
});
