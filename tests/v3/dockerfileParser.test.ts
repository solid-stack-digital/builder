import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertBuildArgs } from "../../src/core/dockerfile/assertBuildArgs.js";
import { parseArgEntries, parseDockerfile, parseEnvNames } from "../../src/core/dockerfile/parseDockerfile.js";
import { targetClosure } from "../../src/core/dockerfile/analyzeDockerfile.js";
import { fixtureDir } from "./support/fixtures.js";

const names = (src: string, target: string, args: Record<string, string> = {}) =>
  targetClosure(parseDockerfile(src), target, args).map((s) => s.name);

const base = "FROM alpine AS build\nARG A\nFROM nginx AS prod\n";

describe("Dockerfile parser and closure analysis", () => {
  it("[DKF01] joins continuations and skips comments inside them", () => {
    const f = parseDockerfile('FROM alpine AS dev\nRUN echo a \\\n  # note\n\n  b\nCMD ["x"]\n');
    expect(f.stages[0]!.instructions.map((i) => i.keyword)).toEqual(["RUN", "CMD"]);
    expect(f.stages[0]!.instructions[0]).toMatchObject({ startLine: 1, endLine: 4 });
    expect(f.stages[0]!.instructions[0]!.value.replace(/\s+/g, " ")).toBe("echo a b");
  });

  it("[DKF02] honors escape directive, CRLF and BOM", () => {
    const f = parseDockerfile("\uFEFF# escape=`\r\nFROM alpine AS dev\r\nRUN echo `\r\n b\r\n");
    expect(f).toMatchObject({ escape: "`", eol: "\r\n", directiveLineCount: 1 });
    expect(f.stages[0]!.instructions).toHaveLength(1);
  });

  it("[DKF03] parses multi ARG and both ENV forms", () => {
    const f = parseDockerfile('FROM alpine\nARG A B="x y" C=\nENV K=1 INFRA_MODE=2\nENV LEGACY some value\n');
    const [a, e, l] = f.stages[0]!.instructions;
    expect(parseArgEntries(a!, f.escape).map((x) => [x.name, x.hasDefault])).toEqual([
      ["A", false],
      ["B", true],
      ["C", true],
    ]);
    expect(parseEnvNames(e!, f.escape)).toEqual(["K", "INFRA_MODE"]);
    expect(parseEnvNames(l!, f.escape)).toEqual(["LEGACY"]);
  });

  it("[DKF04] ignores heredoc bodies", () => {
    const f = parseDockerfile(
      'FROM alpine AS dev\nRUN <<EOF\nFROM evil\nENV INFRA_MODE=x\nEOF\nCOPY <<-"A" <<B /d/\n\tx\n\tA\ny\nB\nCMD ["x"]\n',
    );
    expect(f.stages).toHaveLength(1);
    expect(f.stages[0]!.instructions.map((i) => i.keyword)).toEqual(["RUN", "COPY", "CMD"]);
  });

  it("[DKF05] closure follows FROM, COPY --from, RUN mount and index", () => {
    const src =
      "FROM alpine AS a\nFROM a AS b\nFROM alpine AS c\nFROM alpine AS d\nFROM alpine AS unused\nFROM alpine AS prod\nCOPY --from=b /x /x\nCOPY --from=2 /y /y\nRUN --mount=type=bind,from=d,target=/m true\nCOPY --from=nginx:1 /z /z\n";
    expect(names(src, "prod")).toEqual(["a", "b", "c", "d", "prod"]);
  });

  it("[DKF06] closure excludes unrelated stages and rejects a missing target", () => {
    expect(names(base, "prod")).toEqual(["prod"]);
    expect(() => names(base, "nope")).toThrow(/nope/);
  });

  it("[DKF07] expands FROM variables from args then global defaults", () => {
    const src = "ARG BASE=one\nFROM alpine AS one\nFROM alpine AS two\nFROM ${BASE} AS prod\n";
    expect(names(src, "prod")).toEqual(["one", "prod"]);
    expect(names(src, "prod", { BASE: "two" })).toEqual(["two", "prod"]);
    expect(() => names("FROM $NOPE AS prod\n", "prod")).toThrow(/NOPE/);
  });

  it("[DKF08] rejects variable mount source and stray instructions", () => {
    expect(() => names("FROM alpine AS prod\nCOPY --from=$X /a /a\n", "prod")).toThrow(/from/);
    expect(() => parseDockerfile("RUN true\nFROM alpine\n")).toThrow(/before the first FROM/);
  });

  it("[DKF09] treats << as a heredoc only at the start of a word", () => {
    const count = (src: string) => parseDockerfile(src).stages[0]!.instructions.length;
    for (const line of ["RUN echo $((1<<2))", 'RUN cat <<< "x"', 'RUN echo "<<EOF"']) {
      expect(count(`FROM a\n${line}\nCMD ["x"]\n`), line).toBe(2);
    }
    for (const open of ["<<EOF", "<< EOF", "0<<-EOF", "<<'EOF'"]) {
      expect(count(`FROM a\nRUN cat ${open}\nFROM b\nEOF\nCMD ["x"]\n`), open).toBe(2);
    }
  });

  it("[DKF10] follows quoted --from and mount sources", () => {
    const src =
      'FROM a AS one\nFROM a AS two\nFROM a AS prod\nCOPY --from="one" /a /a\nRUN --mount=type=bind,from=\'two\',target=/m true\n';
    expect(names(src, "prod")).toEqual(["one", "two", "prod"]);
  });

  it("[DKF11] expands chained global args", () => {
    const src = "ARG S=one\nARG BASE=${S}\nFROM a AS one\nFROM a AS two\nFROM ${BASE} AS prod\n";
    expect(names(src, "prod")).toEqual(["one", "prod"]);
    expect(names(src, "prod", { S: "two" })).toEqual(["two", "prod"]);
  });

  it("[DKF12] accepts transitive global args used in FROM and rejects unreferenced globals", () => {
    const dir = fixtureDir("dkf12");
    const dockerfile = path.join(dir, "Dockerfile");
    fs.writeFileSync(
      dockerfile,
      "ARG S=one\nARG BASE=${S}\nARG Z=1\nFROM a AS one\nFROM a AS two\nFROM ${BASE} AS prod\nARG EXEC_MODE\nARG INFRA_MODE\n",
    );
    expect(() =>
      assertBuildArgs({
        dockerfile,
        target: "prod",
        args: { S: "two" },
        stage: "prod",
        composition: "service",
      }),
    ).not.toThrow();
    expect(() =>
      assertBuildArgs({
        dockerfile,
        target: "prod",
        args: { Z: "9" },
        stage: "prod",
        composition: "service",
      }),
    ).toThrow(/does not declare ARG Z/);
  });
});
