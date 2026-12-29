import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../../src/cli.js";
import { nodeId } from "../../src/core/config/types.js";
import { EXPORT_HEADER, renderExport } from "../../src/core/dockerfile/renderExport.js";
import { exportDockerfile } from "../../src/core/dockerfile/exportDockerfile.js";
import { basicBuild, fixtureDir, writeBasic } from "./support/fixtures.js";

const put = (root: string, content: string) => fs.writeFileSync(path.join(root, "Dockerfile"), content);

const SRC =
  '# syntax=docker/dockerfile:1\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE APP="x"\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n';

describe("Dockerfile export", () => {
  it("[EXP01] fills defaults, adds the header after directives, keeps everything else", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { APP: "beta" };
    const root = writeBasic(b);
    put(root, SRC);
    const out = path.join(root, "out/Dockerfile");
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out });
    expect(fs.readFileSync(out, "utf8")).toBe(
      SRC.replace("# syntax=docker/dockerfile:1\n", `# syntax=docker/dockerfile:1\n${EXPORT_HEADER}\n`)
        .replace("ARG EXEC_MODE\n", 'ARG EXEC_MODE="prod"\n')
        .replace('ARG INFRA_MODE APP="x"', 'ARG INFRA_MODE="integrated" APP="beta"'),
    );
  });

  it("[EXP02] appends FROM <target> for non-last target and handles --full, test, e2e", () => {
    const root = writeBasic();
    put(root, SRC);
    const outDev = path.join(root, "out/dev.Dockerfile");
    exportDockerfile({ composition: "service", stage: "dev", full: false }, { projectDir: root, out: outDev });
    const devText = fs.readFileSync(outDev, "utf8");
    expect(devText).toContain('ARG EXEC_MODE="dev"');
    expect(devText).toContain('ARG INFRA_MODE="isolated"');
    expect(devText.endsWith("FROM dev\n")).toBe(true);

    const outFull = path.join(root, "out/full.Dockerfile");
    exportDockerfile({ composition: "service", stage: "dev", full: true }, { projectDir: root, out: outFull });
    expect(fs.readFileSync(outFull, "utf8")).toContain('ARG INFRA_MODE="integrated"');

    const outTest = path.join(root, "out/test.Dockerfile");
    exportDockerfile({ composition: "service", stage: "test", full: false }, { projectDir: root, out: outTest });
    const testText = fs.readFileSync(outTest, "utf8");
    expect(testText).toContain('ARG EXEC_MODE="test"');
    expect(testText).toContain('ARG INFRA_MODE="isolated"');
    expect(testText.endsWith("FROM test\n")).toBe(true);

    const outE2e = path.join(root, "out/e2e.Dockerfile");
    exportDockerfile({ composition: "service", stage: "e2e", full: false }, { projectDir: root, out: outE2e });
    const e2eText = fs.readFileSync(outE2e, "utf8");
    expect(e2eText).toContain('ARG EXEC_MODE="prod"');
    expect(e2eText).toContain('ARG INFRA_MODE="integrated"');
    expect(e2eText.endsWith("FROM prod\n")).toBe(false);
  });

  it("[EXP03] updates every redeclaration including global and later stages", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { APP: "v2" };
    const root = writeBasic(b);
    put(
      root,
      'ARG APP=v1\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG APP\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\nARG APP="old"\n',
    );
    const out = path.join(root, "out/Dockerfile");
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out });
    const text = fs.readFileSync(out, "utf8");
    expect(text.match(/ARG APP="v2"/g)).toHaveLength(3);
  });

  it("[EXP04] escapes quotes, dollars, backslashes, handles empty, rejects newline", () => {
    const root = writeBasic();
    const df = 'FROM alpine AS prod\nARG EXEC_MODE INFRA_MODE A B C D\n';
    const out = renderExport(df, {
      contextDir: root,
      dockerfile: path.join(root, "Dockerfile"),
      target: "prod",
      args: { EXEC_MODE: "prod", INFRA_MODE: "integrated", A: 'a"b', B: "c$d", C: "e\\f", D: "" },
      referenceArgKeys: [],
      buildKeys: ["context", "dockerfile", "target", "args"],
      valuelessArgKeys: [],
    });
    expect(out).toContain('A="a\\"b" B="c\\$d" C="e\\\\f" D=""');

    expect(() =>
      renderExport(df, {
        contextDir: root,
        dockerfile: path.join(root, "Dockerfile"),
        target: "prod",
        args: { EXEC_MODE: "prod", INFRA_MODE: "integrated", A: "line1\nline2" },
        referenceArgKeys: [],
        buildKeys: ["context", "dockerfile", "target", "args"],
      valuelessArgKeys: [],
      }),
    ).toThrow(/newline/);
  });

  it("[EXP05] rejects unvalued closure ARG, allows global/inherited/platform/predefined/outside-closure", () => {
    const root = writeBasic();
    const out = path.join(root, "out/Dockerfile");
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG REQUIRED\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out }),
    ).toThrow(/REQUIRED/);
    expect(fs.existsSync(out)).toBe(false);

    put(
      root,
      'ARG FROM_GLOBAL=1\nFROM alpine AS unused\nARG UNUSED_REQ\nFROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG INHERITED=yes\nARG FROM_GLOBAL\nARG TARGETPLATFORM\nARG HTTP_PROXY\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\nARG INHERITED\n',
    );
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out }),
    ).not.toThrow();
  });

  it("[EXP06] rejects endpoint-referencing arg, supplied HTTP_PROXY without ARG, and unsupported buildKeys", () => {
    const b = basicBuild();
    b.services.main.buildArgs = { URL: "${main.endpoints.http.network_url}" };
    const root = writeBasic(b);
    put(
      root,
      'FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG URL\nCMD ["x"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n',
    );
    const out = path.join(root, "out/Dockerfile");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out }),
    ).toThrow(/endpoint reference/);
    expect(fs.existsSync(out)).toBe(false);

    const b2 = basicBuild();
    b2.services.main.buildArgs = { HTTP_PROXY: "http://proxy" };
    const root2 = writeBasic(b2);
    put(root2, SRC);
    const out2 = path.join(root2, "out/Dockerfile");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root2, out: out2 }),
    ).toThrow(/HTTP_PROXY/);
    expect(fs.existsSync(out2)).toBe(false);

    expect(() =>
      renderExport('FROM alpine AS prod\nARG EXEC_MODE INFRA_MODE\n', {
        contextDir: root,
        dockerfile: path.join(root, "Dockerfile"),
        target: "prod",
        args: { EXEC_MODE: "prod", INFRA_MODE: "integrated" },
        referenceArgKeys: [],
        buildKeys: ["context", "secrets"],
        valuelessArgKeys: [],
      }),
    ).toThrow(/secrets/);
  });

  it("[EXP07] preserves CRLF, BOM, heredoc bodies and uses backtick escape directive", () => {
    const root = writeBasic();
    const crlfSrc =
      '\uFEFF# escape=`\r\nFROM alpine AS dev\r\nARG `\r\n  EXEC_MODE `\r\n  INFRA_MODE `\r\n  APP\r\nRUN <<EOF\r\nARG EXEC_MODE\r\nEOF\r\nCMD ["x"]\r\nHEALTHCHECK CMD true\r\nFROM dev AS test\r\nFROM dev AS prod\r\n';
    const rendered = renderExport(crlfSrc, {
      contextDir: root,
      dockerfile: path.join(root, "Dockerfile"),
      target: "prod",
      args: { EXEC_MODE: "prod", INFRA_MODE: "integrated", APP: 'x`y"z$w' },
      referenceArgKeys: [],
      buildKeys: ["context", "dockerfile", "target", "args"],
      valuelessArgKeys: [],
    });
    expect(rendered.startsWith("\uFEFF# escape=`\r\n" + EXPORT_HEADER + "\r\n")).toBe(true);
    expect(rendered).toContain('ARG EXEC_MODE="prod" INFRA_MODE="integrated" APP="x``y`"z`$w"\r\n');
    expect(rendered).toContain("RUN <<EOF\r\nARG EXEC_MODE\r\nEOF\r\n");
  });

  it("[EXP08] output is deterministic and contains no absolute path", () => {
    const root = writeBasic();
    put(root, SRC);
    const out1 = path.join(root, "out/1.Dockerfile");
    const out2 = path.join(root, "out/2.Dockerfile");
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: out1 });
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: out2 });
    const text1 = fs.readFileSync(out1, "utf8");
    const text2 = fs.readFileSync(out2, "utf8");
    expect(text1).toBe(text2);
    expect(text1).not.toContain(root);
  });

  it("[EXP09] exports mesh sources independently and rejects unknown source", () => {
    const root = fixtureDir("exp09-mesh");
    const srcDir = path.join(root, "shared");
    const b = basicBuild();
    fs.mkdirSync(path.join(srcDir, "e2e"), { recursive: true });
    fs.writeFileSync(path.join(srcDir, "build.json"), JSON.stringify(b));
    fs.writeFileSync(path.join(srcDir, "Dockerfile"), SRC);
    fs.writeFileSync(
      path.join(srcDir, "e2e/compose.yml"),
      'services:\n  runner:\n    image: node:22-alpine\n    command: ["node", "-e", "process.exit(0)"]\n',
    );
    fs.writeFileSync(path.join(root, "tester.yml"), "services:\n  runner:\n    image: node:22-alpine\n");
    fs.writeFileSync(
      path.join(root, "mesh.json"),
      JSON.stringify({
        name: "exp09",
        services: {
          tester: { compose: "tester.yml", service: "runner" },
          alpha: { source: "shared", extends: { main: { buildArgs: { APP: "one" } } } },
          beta: { source: "shared", extends: { main: { buildArgs: { APP: "two" } } } },
        },
      }),
    );

    const outA = path.join(root, "out/alpha.Dockerfile");
    const outB = path.join(root, "out/beta.Dockerfile");
    exportDockerfile({ composition: "mesh", stage: "prod", source: "alpha" }, { projectDir: root, out: outA });
    exportDockerfile({ composition: "mesh", stage: "prod", source: "beta" }, { projectDir: root, out: outB });
    const textA = fs.readFileSync(outA, "utf8");
    const textB = fs.readFileSync(outB, "utf8");
    expect(textA).toContain('APP="one"');
    expect(textB).toContain('APP="two"');
    expect(textA.replace('APP="one"', 'APP="two"')).toBe(textB);

    const outBad = path.join(root, "out/bad.Dockerfile");
    expect(() =>
      exportDockerfile({ composition: "mesh", stage: "prod", source: "gamma" }, { projectDir: root, out: outBad }),
    ).toThrow(/alpha.*beta/);
    expect(fs.existsSync(outBad)).toBe(false);
  });

  it("[EXP10] protects hand-written --out, source Dockerfile, and directories; overwrites prior export", () => {
    const root = writeBasic();
    put(root, SRC);
    const handWritten = path.join(root, "out/hand.Dockerfile");
    fs.mkdirSync(path.dirname(handWritten), { recursive: true });
    fs.writeFileSync(handWritten, "FROM alpine\n");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: handWritten }),
    ).toThrow(/not generated/);
    expect(fs.readFileSync(handWritten, "utf8")).toBe("FROM alpine\n");

    expect(() =>
      exportDockerfile(
        { composition: "service", stage: "prod", full: false },
        { projectDir: root, out: path.join(root, "Dockerfile") },
      ),
    ).toThrow(/--out is the source Dockerfile/);
    expect(fs.readFileSync(path.join(root, "Dockerfile"), "utf8")).toBe(SRC);

    const dirOut = path.join(root, "out/dir");
    fs.mkdirSync(dirOut, { recursive: true });
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: dirOut }),
    ).toThrow(/directory/);

    const genOut = path.join(root, "out/gen.Dockerfile");
    exportDockerfile({ composition: "service", stage: "dev", full: false }, { projectDir: root, out: genOut });
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: genOut });
    expect(fs.readFileSync(genOut, "utf8")).toContain('ARG EXEC_MODE="prod"');
  });

  it("[EXP11] manages Dockerfile.dockerignore alongside --out", () => {
    const root = writeBasic();
    put(root, SRC);
    fs.writeFileSync(path.join(root, "Dockerfile.dockerignore"), "node_modules\n");
    const out = path.join(root, "out/Dockerfile");
    const outIgnore = `${out}.dockerignore`;

    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out });
    expect(fs.readFileSync(outIgnore, "utf8")).toBe(`${EXPORT_HEADER}\nnode_modules\n`);

    fs.unlinkSync(path.join(root, "Dockerfile.dockerignore"));
    exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out });
    expect(fs.existsSync(outIgnore)).toBe(false);

    fs.writeFileSync(outIgnore, "hand-written\n");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out }),
    ).toThrow(/not generated/);
    expect(fs.readFileSync(outIgnore, "utf8")).toBe("hand-written\n");
  });

  it("[EXP12] CLI validates flags and logs context and dockerfile lines", async () => {
    const root = writeBasic();
    put(root, SRC);
    const out = path.join(root, "out/Dockerfile");

    await expect(runCli(["node", "builder", "service", "export", "dockerfile", "prod", "-C", root])).rejects.toThrow();
    await expect(
      runCli(["node", "builder", "mesh", "export", "dockerfile", "app", "test", "--out", out, "-C", root]),
    ).rejects.toThrow();
    await expect(
      runCli(["node", "builder", "service", "export", "dockerfile", "prod", "--full", "--out", out, "-C", root]),
    ).rejects.toMatchObject({ exitCode: 2 });
    await expect(
      runCli(["node", "builder", "--silent", "service", "export", "dockerfile", "prod", "--out", out, "-C", root]),
    ).rejects.toMatchObject({ exitCode: 2 });
    await expect(
      runCli([
        "node",
        "builder",
        "--logfile",
        path.join(root, "logs"),
        "service",
        "export",
        "dockerfile",
        "prod",
        "--out",
        out,
        "-C",
        root,
      ]),
    ).rejects.toMatchObject({ exitCode: 2 });
    expect(fs.existsSync(out)).toBe(false);

    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      logs.push(String(msg));
    });
    try {
      await runCli(["node", "builder", "service", "export", "dockerfile", "prod", "--out", out, "-C", root]);
      expect(logs.slice(-2)).toEqual(["context: .", `dockerfile: ${out}`]);
    } finally {
      spy.mockRestore();
    }

    const meshRoot = fixtureDir("exp12-mesh");
    fs.cpSync(root, path.join(meshRoot, "svc"), { recursive: true });
    fs.writeFileSync(path.join(meshRoot, "tester.yml"), "services:\n  runner:\n    image: node:22-alpine\n");
    fs.writeFileSync(
      path.join(meshRoot, "mesh.json"),
      JSON.stringify({
        name: "exp12",
        services: { tester: { compose: "tester.yml", service: "runner" }, web: { source: "svc" } },
      }),
    );
    const meshOut = path.join(meshRoot, "out/Dockerfile");
    const meshLogs: string[] = [];
    const spy2 = vi.spyOn(console, "log").mockImplementation((msg: unknown) => {
      meshLogs.push(String(msg));
    });
    try {
      await runCli(["node", "builder", "mesh", "export", "dockerfile", "web", "prod", "--out", meshOut, "-C", meshRoot]);
      expect(meshLogs.slice(-2)).toEqual(["context: svc", `dockerfile: ${meshOut}`]);
    } finally {
      spy2.mockRestore();
    }
  });

  it("[EXP14] rejects Dockerfile whose last instruction ends with a line continuation", () => {
    const root = writeBasic();
    expect(() =>
      renderExport("FROM alpine AS prod\nARG EXEC_MODE INFRA_MODE\nFROM alpine AS other\nRUN true \\\n", {
        contextDir: root,
        dockerfile: path.join(root, "Dockerfile"),
        target: "prod",
        args: { EXEC_MODE: "prod", INFRA_MODE: "integrated" },
        referenceArgKeys: [],
        buildKeys: ["context", "dockerfile", "target", "args"],
      valuelessArgKeys: [],
      }),
    ).toThrow(/line continuation/);
  });

  it("[EXP15] refuses to overwrite source Dockerfile even when it carries the export header", () => {
    const root = writeBasic();
    const headeredSource = `${EXPORT_HEADER}\n${SRC}`;
    put(root, headeredSource);
    const sourcePath = path.join(root, "Dockerfile");

    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: sourcePath }),
    ).toThrow(/--out is the source Dockerfile/);
    expect(fs.readFileSync(sourcePath, "utf8")).toBe(headeredSource);

    const symlinkPath = path.join(root, "Dockerfile.link");
    fs.symlinkSync(sourcePath, symlinkPath);
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: symlinkPath }),
    ).toThrow(/--out is the source Dockerfile/);
    expect(fs.readFileSync(sourcePath, "utf8")).toBe(headeredSource);
  });

  it("[EXP17] exports reachable and dormant ordinary modules including targetless Dockerfiles", () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.migrate = { compose: "migrate.yml", service: "migrate" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(
      path.join(root, "migrate.yml"),
      "services:\n  migrate:\n    build:\n      context: .\n      dockerfile: Dockerfile.migrate\n      args:\n        JOB_NAME: seed\n",
    );
    fs.writeFileSync(
      path.join(root, "Dockerfile.migrate"),
      "FROM alpine\nARG JOB_NAME\nCMD [\"echo\", \"ok\"]\n",
    );
    const out = path.join(root, "out/Dockerfile.migrate");
    const res = exportDockerfile(
      { composition: "service", stage: "e2e", service: "migrate", full: false },
      { projectDir: root, out },
    );
    const content = fs.readFileSync(res.dockerfile, "utf8");
    expect(content).toContain('ARG JOB_NAME="seed"');
    expect(content).not.toMatch(/\nFROM undefined/);
    expect(res.service).toBe("migrate");
  });

  it("[EXP18] exports service tester, mesh tester, and dormant mesh ordinary module", () => {
    const root = writeBasic();
    fs.writeFileSync(
      path.join(root, "e2e/compose.yml"),
      "services:\n  runner:\n    build:\n      context: ..\n      dockerfile: Dockerfile.tester\n      args:\n        SUITE: e2e\n",
    );
    fs.writeFileSync(
      path.join(root, "Dockerfile.tester"),
      "FROM alpine\nARG SUITE\nCMD [\"echo\", \"ok\"]\n",
    );
    const svcTesterOut = path.join(root, "out/Dockerfile.tester");
    const svcTester = exportDockerfile(
      { composition: "service", stage: "e2e", service: "tester", full: false },
      { projectDir: root, out: svcTesterOut },
    );
    expect(fs.readFileSync(svcTester.dockerfile, "utf8")).toContain('ARG SUITE="e2e"');

    const meshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-exp18-"));
    try {
      const apiDir = path.join(meshRoot, "api");
      fs.mkdirSync(apiDir, { recursive: true });
      const apiBuild = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
      apiBuild.services.backup = { compose: "backup.yml", service: "backup" };
      fs.writeFileSync(path.join(apiDir, "build.json"), JSON.stringify(apiBuild));
      fs.writeFileSync(path.join(apiDir, "Dockerfile"), SRC);
      fs.writeFileSync(path.join(apiDir, "tester.yml"), "services:\n  tester:\n    image: alpine\n");
      fs.writeFileSync(path.join(apiDir, "backup.yml"), "services:\n  backup:\n    build:\n      context: .\n      dockerfile: Dockerfile.backup\n      args:\n        BKP: nightly\n");
      fs.writeFileSync(path.join(apiDir, "Dockerfile.backup"), "FROM alpine\nARG BKP\nCMD [\"echo\", \"ok\"]\n");
      fs.writeFileSync(path.join(meshRoot, "tester.yml"), "services:\n  tester:\n    build:\n      context: .\n      dockerfile: Dockerfile.tester\n      args:\n        MESH_SUITE: global\n");
      fs.writeFileSync(path.join(meshRoot, "Dockerfile.tester"), "FROM alpine\nARG MESH_SUITE\nCMD [\"echo\", \"ok\"]\n");
      fs.writeFileSync(path.join(meshRoot, "mesh.json"), JSON.stringify({
        name: "m",
        services: { api: { source: "./api" }, tester: { compose: "tester.yml", service: "tester" } },
      }));

      const meshTester = exportDockerfile(
        { composition: "mesh", stage: "e2e", source: "tester" },
        { projectDir: meshRoot, out: path.join(meshRoot, "out/Dockerfile.tester") },
      );
      expect(fs.readFileSync(meshTester.dockerfile, "utf8")).toContain('ARG MESH_SUITE="global"');

      const meshDormant = exportDockerfile(
        { composition: "mesh", stage: "e2e", source: "api", service: "backup" },
        { projectDir: meshRoot, out: path.join(meshRoot, "out/Dockerfile.backup") },
      );
      expect(fs.readFileSync(meshDormant.dockerfile, "utf8")).toContain('ARG BKP="nightly"');

      // Multi-variant mesh source reports variant consistently for main, materialized ordinary, and dormant ordinary.
      const varBuild = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
      varBuild.services.worker = { compose: "worker.yml", service: "worker" };
      varBuild.services.dormant = { compose: "dormant.yml", service: "dormant" };
      varBuild.services.main.requisites = { worker: "requirement" };
      varBuild.variants = { web: { services: { main: { buildArgs: { APP: "web" } } } } };
      const varDir = path.join(meshRoot, "web");
      fs.mkdirSync(varDir, { recursive: true });
      fs.writeFileSync(path.join(varDir, "build.json"), JSON.stringify(varBuild));
      fs.writeFileSync(path.join(varDir, "Dockerfile"), SRC);
      fs.writeFileSync(path.join(varDir, "tester.yml"), "services:\n  tester:\n    image: alpine\n");
      fs.writeFileSync(path.join(varDir, "worker.yml"), "services:\n  worker:\n    build:\n      context: .\n      dockerfile: Dockerfile.worker\n");
      fs.writeFileSync(path.join(varDir, "Dockerfile.worker"), "FROM alpine\nCMD [\"echo\", \"worker\"]\n");
      fs.writeFileSync(path.join(varDir, "dormant.yml"), "services:\n  dormant:\n    build:\n      context: .\n      dockerfile: Dockerfile.dormant\n");
      fs.writeFileSync(path.join(varDir, "Dockerfile.dormant"), "FROM alpine\nCMD [\"echo\", \"dormant\"]\n");
      fs.writeFileSync(path.join(meshRoot, "mesh.json"), JSON.stringify({
        name: "m",
        services: {
          api: { source: "./api" },
          web: { source: "./web", variant: "web" },
          tester: { compose: "tester.yml", service: "tester" },
        },
      }));
      const webMain = exportDockerfile(
        { composition: "mesh", stage: "prod", source: "web" },
        { projectDir: meshRoot, out: path.join(meshRoot, "out/Dockerfile.web-main") },
      );
      const webWorker = exportDockerfile(
        { composition: "mesh", stage: "prod", source: "web", service: "worker" },
        { projectDir: meshRoot, out: path.join(meshRoot, "out/Dockerfile.web-worker") },
      );
      const webDormant = exportDockerfile(
        { composition: "mesh", stage: "prod", source: "web", service: "dormant" },
        { projectDir: meshRoot, out: path.join(meshRoot, "out/Dockerfile.web-dormant") },
      );
      expect(webMain.variant).toBe("web");
      expect(webWorker.variant).toBe("web");
      expect(webDormant.variant).toBe("web");
    } finally {
      fs.rmSync(meshRoot, { recursive: true, force: true });
    }
  });

  it("[EXP19] exports multi-variant service independently and rejects missing variant", () => {
    const root = writeBasic();
    put(root, "FROM alpine AS base\nARG EXEC_MODE\nARG INFRA_MODE\nARG APP_VARIANT\nFROM base AS dev\nCMD [\"echo\", \"dev\"]\nFROM base AS test\nCMD [\"echo\", \"test\"]\nFROM base AS prod\nHEALTHCHECK CMD true\nCMD [\"echo\", \"ok\"]\n");
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.variants = {
      web: { services: { main: { buildArgs: { APP_VARIANT: "web" } } } },
      admin: { services: { main: { buildArgs: { APP_VARIANT: "admin" } } } },
    };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));

    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: path.join(root, "out/no-var") }),
    ).toThrow(/specify --variant/);

    const web = exportDockerfile(
      { composition: "service", stage: "prod", full: false, variant: "web" },
      { projectDir: root, out: path.join(root, "out/Dockerfile.web") },
    );
    const admin = exportDockerfile(
      { composition: "service", stage: "prod", full: false, variant: "admin" },
      { projectDir: root, out: path.join(root, "out/Dockerfile.admin") },
    );
    expect(fs.readFileSync(web.dockerfile, "utf8")).toContain('ARG APP_VARIANT="web"');
    expect(fs.readFileSync(admin.dockerfile, "utf8")).toContain('ARG APP_VARIANT="admin"');
    expect(web.variant).toBe("web");
    expect(admin.variant).toBe("admin");
  });

  it("[EXP20] interpolates ${VAR} in ordinary build.args and rejects valueless entries", () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.job = { compose: "job.yml", service: "job" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "Dockerfile.job"), "FROM alpine\nARG VER\nCMD [\"echo\", \"ok\"]\n");
    fs.writeFileSync(path.join(root, "job.yml"), "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n      args:\n        VER: \"${MY_VER}\"\n");
    const out = path.join(root, "out/Dockerfile.job");
    exportDockerfile(
      { composition: "service", stage: "prod", service: "job", full: false },
      { projectDir: root, out, interpolate: () => ({ job: { VER: "2.3.4" } }) },
    );
    expect(fs.readFileSync(out, "utf8")).toContain('ARG VER="2.3.4"');

    fs.writeFileSync(path.join(root, "job.yml"), "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n      args:\n        - VER\n");
    const outList = path.join(root, "out/Dockerfile.list");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out: outList }),
    ).toThrow(/has no value in Compose/);
    expect(fs.existsSync(outList)).toBe(false);

    fs.writeFileSync(path.join(root, "job.yml"), "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n      args:\n        VER: null\n");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out: outList }),
    ).toThrow(/has no value in Compose/);
    expect(fs.existsSync(outList)).toBe(false);

    // Main override-compose valueless args must also fail fast on export.
    const mainOverrideBuild = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    mainOverrideBuild.services.main["override-compose"] = "main.override.yml";
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(mainOverrideBuild));
    put(root, "FROM alpine AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG VER\nCMD [\"x\"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n");
    fs.writeFileSync(path.join(root, "main.override.yml"), "services:\n  main:\n    build:\n      args:\n        - VER\n");
    const outMainList = path.join(root, "out/Dockerfile.main-list");
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out: outMainList }),
    ).toThrow(/has no value in Compose/);
    expect(fs.existsSync(outMainList)).toBe(false);

    // Materialized (requisite-reached) ordinary module must not double-unescape $$ in build.args.
    const matBuild = basicBuild();
    matBuild.services.main.requisites = { job: "requirement" };
    matBuild.services.job = { compose: "job.yml", service: "job" };
    const matRoot = writeBasic(matBuild);
    fs.writeFileSync(path.join(matRoot, "Dockerfile.job"), "FROM alpine\nARG VER\nCMD [\"echo\", \"ok\"]\n");
    fs.writeFileSync(
      path.join(matRoot, "job.yml"),
      "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n      args:\n        VER: \"a$$$$b\"\n",
    );
    const outMat = path.join(matRoot, "out/Dockerfile.job");
    exportDockerfile(
      { composition: "service", stage: "prod", service: "job", full: false },
      { projectDir: matRoot, out: outMat, interpolate: () => ({ job: { VER: "a$$b" } }) },
    );
    expect(fs.readFileSync(outMat, "utf8")).toContain('ARG VER="a\\$\\$b"');
  });

  it("[EXP21] rejects image-only, unknown service, unsupported build key, and unresolved ARG", () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.cache = { compose: "cache.yml", service: "cache" };
    build.services.sshjob = { compose: "sshjob.yml", service: "sshjob" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "cache.yml"), "services:\n  cache:\n    image: redis:7\n");
    fs.writeFileSync(path.join(root, "sshjob.yml"), "services:\n  sshjob:\n    build:\n      context: .\n      dockerfile: Dockerfile.ssh\n      ssh:\n        - default\n");
    fs.writeFileSync(path.join(root, "Dockerfile.ssh"), "FROM alpine\nCMD [\"echo\", \"ok\"]\n");

    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", service: "cache", full: false }, { projectDir: root, out: path.join(root, "out/c") }),
    ).toThrow(/no local Dockerfile build/);
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", service: "nope", full: false }, { projectDir: root, out: path.join(root, "out/n") }),
    ).toThrow(/Unknown service/);
    expect(() =>
      exportDockerfile({ composition: "service", stage: "prod", service: "sshjob", full: false }, { projectDir: root, out: path.join(root, "out/s") }),
    ).toThrow(/unsupported build key "ssh"/);
  });

  it("[EXP22] .dockerignore lookup prefers ${dockerfile}.dockerignore over <context>/.dockerignore", () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.job = { compose: "job.yml", service: "job" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "job.yml"), "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n");
    fs.writeFileSync(path.join(root, "Dockerfile.job"), "FROM alpine\nCMD [\"echo\", \"ok\"]\n");
    fs.writeFileSync(path.join(root, ".dockerignore"), "context-ignore\n");
    const out = path.join(root, "out/Dockerfile.job");
    const res1 = exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out });
    expect(res1.dockerignore).toBe(`${out}.dockerignore`);
    expect(fs.readFileSync(`${out}.dockerignore`, "utf8")).toContain("context-ignore");

    fs.writeFileSync(path.join(root, "Dockerfile.job.dockerignore"), "per-file-ignore\n");
    const res2 = exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out });
    expect(fs.readFileSync(res2.dockerignore!, "utf8")).toContain("per-file-ignore");

    fs.unlinkSync(path.join(root, "Dockerfile.job.dockerignore"));
    fs.unlinkSync(path.join(root, ".dockerignore"));
    const res3 = exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out });
    expect(res3.dockerignore).toBeUndefined();
    expect(fs.existsSync(`${out}.dockerignore`)).toBe(false);
  });

  it("[EXP23] non-main export does not require ARG EXEC_MODE or INFRA_MODE", () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.job = { compose: "job.yml", service: "job" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "job.yml"), "services:\n  job:\n    build:\n      context: .\n      dockerfile: Dockerfile.job\n      args:\n        TOOL: jq\n");
    fs.writeFileSync(path.join(root, "Dockerfile.job"), "FROM alpine\nARG TOOL\nCMD [\"echo\", \"ok\"]\n");
    const out = path.join(root, "out/Dockerfile.job");
    const res = exportDockerfile({ composition: "service", stage: "prod", service: "job", full: false }, { projectDir: root, out });
    expect(fs.readFileSync(res.dockerfile, "utf8")).toContain('ARG TOOL="jq"');
  });

  it("[EXP24] exportDockerfile returns full metadata object", () => {
    const root = writeBasic();
    put(root, "FROM alpine AS base\nARG EXEC_MODE\nARG INFRA_MODE\nFROM base AS dev\nCMD [\"echo\", \"dev\"]\nFROM base AS test\nCMD [\"echo\", \"test\"]\nFROM base AS prod\nHEALTHCHECK CMD true\nCMD [\"echo\", \"ok\"]\n");
    const out = path.join(root, "out/Dockerfile");
    const res = exportDockerfile({ composition: "service", stage: "prod", full: false }, { projectDir: root, out });
    expect(res).toEqual({
      dockerfile: out,
      context: root,
      dockerignore: undefined,
      stage: "prod",
      service: "main",
      variant: undefined,
    });
  });

  it("[EXP25] CLI export dockerfile --json suppresses banner and emits pure JSON", async () => {
    const root = writeBasic();
    const build = JSON.parse(fs.readFileSync(path.join(root, "build.json"), "utf8"));
    build.services.migrate = { compose: "migrate.yml", service: "migrate" };
    fs.writeFileSync(path.join(root, "build.json"), JSON.stringify(build));
    fs.writeFileSync(path.join(root, "migrate.yml"), "services:\n  migrate:\n    build:\n      context: .\n      dockerfile: Dockerfile.migrate\n");
    fs.writeFileSync(path.join(root, "Dockerfile.migrate"), "FROM alpine\nCMD [\"echo\", \"ok\"]\n");
    const out = path.join(root, "out/Dockerfile.migrate");
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((msg: unknown) => { logs.push(String(msg)); });
    try {
      await runCli(["node", "builder", "service", "export", "dockerfile", "prod", "--service", "migrate", "--out", out, "--json", "-C", root]);
      expect(logs).toHaveLength(1);
      const parsed = JSON.parse(logs[0]!);
      expect(parsed).toEqual({
        context: ".",
        dockerfile: out,
        dockerignore: null,
        stage: "prod",
        service: "migrate",
        variant: null,
      });
    } finally {
      spy.mockRestore();
    }

    const meshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-exp25-"));
    try {
      const apiDir = path.join(meshRoot, "api");
      fs.mkdirSync(apiDir, { recursive: true });
      fs.writeFileSync(path.join(apiDir, "build.json"), fs.readFileSync(path.join(root, "build.json"), "utf8"));
      fs.writeFileSync(path.join(apiDir, "Dockerfile"), SRC);
      fs.writeFileSync(path.join(apiDir, "e2e/compose.yml").replace("e2e/compose.yml", "tester.yml"), "services:\n  tester:\n    image: alpine\n");
      fs.mkdirSync(path.join(apiDir, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(apiDir, "e2e/compose.yml"), "services:\n  runner:\n    image: alpine\n");
      fs.writeFileSync(path.join(meshRoot, "tester.yml"), "services:\n  tester:\n    build:\n      context: .\n      dockerfile: Dockerfile.tester\n");
      fs.writeFileSync(path.join(meshRoot, "Dockerfile.tester"), "FROM alpine\nCMD [\"echo\", \"ok\"]\n");
      fs.writeFileSync(path.join(meshRoot, "mesh.json"), JSON.stringify({
        name: "m",
        services: { api: { source: "./api" }, tester: { compose: "tester.yml", service: "tester" } },
      }));
      const meshOut = path.join(meshRoot, "out/Dockerfile.tester");
      const meshLogs: string[] = [];
      const spy2 = vi.spyOn(console, "log").mockImplementation((msg: unknown) => { meshLogs.push(String(msg)); });
      try {
        await runCli(["node", "builder", "mesh", "export", "dockerfile", "tester", "e2e", "--out", meshOut, "--json", "-C", meshRoot]);
        expect(meshLogs).toHaveLength(1);
        expect(JSON.parse(meshLogs[0]!)).toEqual({
          context: ".",
          dockerfile: meshOut,
          dockerignore: null,
          stage: "e2e",
          service: "tester",
          variant: null,
          gitRef: null,
        });
      } finally {
        spy2.mockRestore();
      }
    } finally {
      fs.rmSync(meshRoot, { recursive: true, force: true });
    }
  });

  it("[EXP26] CLI rejects mesh tester with --service and export dockerfile with --silent", async () => {
    const root = writeBasic();
    await expect(
      runCli(["node", "builder", "service", "export", "dockerfile", "prod", "--service", "migrate", "--out", path.join(root, "out/df"), "--silent", "-C", root]),
    ).rejects.toThrow(/--silent and --logfile cannot be used with export dockerfile/);

    const meshRoot = fs.mkdtempSync(path.join(os.tmpdir(), "builder-v5-exp26-"));
    try {
      const apiDir = path.join(meshRoot, "api");
      fs.mkdirSync(path.join(apiDir, "e2e"), { recursive: true });
      fs.writeFileSync(path.join(apiDir, "build.json"), fs.readFileSync(path.join(root, "build.json"), "utf8"));
      fs.writeFileSync(path.join(apiDir, "Dockerfile"), SRC);
      fs.writeFileSync(path.join(apiDir, "e2e/compose.yml"), "services:\n  runner:\n    image: alpine\n");
      fs.writeFileSync(path.join(meshRoot, "tester.yml"), "services:\n  tester:\n    build:\n      context: .\n      dockerfile: Dockerfile.tester\n");
      fs.writeFileSync(path.join(meshRoot, "Dockerfile.tester"), "FROM alpine\nCMD [\"echo\", \"ok\"]\n");
      fs.writeFileSync(path.join(meshRoot, "mesh.json"), JSON.stringify({
        name: "m",
        services: { api: { source: "./api" }, tester: { compose: "tester.yml", service: "tester" } },
      }));
      await expect(
        runCli(["node", "builder", "mesh", "export", "dockerfile", "tester", "e2e", "--service", "foo", "--out", path.join(meshRoot, "out/df"), "-C", meshRoot]),
      ).rejects.toThrow(/Cannot combine mesh source "tester" with --service/);
      await expect(
        Promise.resolve().then(() =>
          exportDockerfile(
            { composition: "mesh", stage: "e2e", source: "api", service: "tester" },
            { projectDir: meshRoot, out: path.join(meshRoot, "out/df-src-tester") },
          ),
        ),
      ).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining("mesh export dockerfile tester") });
    } finally {
      fs.rmSync(meshRoot, { recursive: true, force: true });
    }
  });
});
