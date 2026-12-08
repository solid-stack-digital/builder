import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { stringify } from "yaml";
import { describe, expect, it } from "vitest";
import { compileServiceComposition } from "../../../src/core/composition/compileServiceComposition.js";
import { exportDockerfile } from "../../../src/core/dockerfile/exportDockerfile.js";
import { basicBuild } from "../support/fixtures.js";
import { dockerFixture, write } from "./support.js";

describe("real Docker exported Dockerfile equivalence", () => {
  it("[EXP13] exported Dockerfile builds an image equivalent to Compose build", () => {
    const f = dockerFixture("exp13");
    const build = basicBuild();
    build.name = f.name;
    build.services.main.buildArgs = { APP: 'a $b "c"' };
    write(f, "build.json", JSON.stringify(build));
    write(
      f,
      "Dockerfile",
      [
        `FROM ${f.image} AS build`,
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        "ARG APP",
        "RUN printf '%s %s %s' \"$EXEC_MODE\" \"$INFRA_MODE\" \"$APP\" > /tmp/out",
        `FROM ${f.image} AS dev`,
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        'CMD ["python", "/runtime/serve.py"]',
        "HEALTHCHECK CMD true",
        "FROM dev AS test",
        `FROM ${f.image} AS prod`,
        "COPY --from=build /tmp/out /tmp/out",
        "USER nobody",
        'CMD ["python", "/runtime/serve.py"]',
        "HEALTHCHECK CMD true",
        "",
      ].join("\n"),
    );

    const compiled = compileServiceComposition("prod", f.root, { validationMode: true });
    const composeFile = path.join(f.root, "compiled.yml");
    fs.writeFileSync(composeFile, stringify(compiled.compose));
    const composeImage = `${compiled.projectName}-main`;
    const exportedFile = path.join(f.root, "out/Dockerfile.prod");
    const exportResult = exportDockerfile(
      { composition: "service", stage: "prod", full: false },
      { projectDir: f.root, out: exportedFile },
    );
    const exportedImage = `${compiled.projectName}-exported`;

    try {
      const composeBuild = spawnSync("docker", ["compose", "-f", composeFile, "build", "main"], {
        cwd: f.root,
        encoding: "utf8",
        timeout: 90_000,
      });
      expect(composeBuild.status, `${composeBuild.stdout}\n${composeBuild.stderr}`).toBe(0);

      const directBuild = spawnSync(
        "docker",
        ["build", "-f", exportResult.dockerfile, "-t", exportedImage, exportResult.context],
        {
          cwd: f.root,
          encoding: "utf8",
          timeout: 90_000,
        },
      );
      expect(directBuild.status, `${directBuild.stdout}\n${directBuild.stderr}`).toBe(0);

      const composeOut = spawnSync("docker", ["run", "--rm", composeImage, "cat", "/tmp/out"], { encoding: "utf8" });
      const exportedOut = spawnSync("docker", ["run", "--rm", exportedImage, "cat", "/tmp/out"], { encoding: "utf8" });
      expect(composeOut.status).toBe(0);
      expect(exportedOut.status).toBe(0);
      expect(exportedOut.stdout).toBe(composeOut.stdout);
      expect(exportedOut.stdout).toBe('prod integrated a $b "c"');

      const inspectConfig = (img: string) => {
        const res = spawnSync("docker", ["image", "inspect", img, "--format", "{{json .Config}}"], {
          encoding: "utf8",
        });
        expect(res.status, res.stderr).toBe(0);
        const cfg = JSON.parse(res.stdout) as Record<string, unknown>;
        return {
          Env: cfg.Env,
          Cmd: cfg.Cmd,
          Entrypoint: cfg.Entrypoint,
          User: cfg.User,
          WorkingDir: cfg.WorkingDir,
          Healthcheck: cfg.Healthcheck,
        };
      };
      expect(inspectConfig(exportedImage)).toEqual(inspectConfig(composeImage));
    } finally {
      spawnSync("docker", ["image", "rm", "-f", composeImage, exportedImage], { encoding: "utf8" });
    }
  }, 180_000);

  it("[EXP16] builds exported Dockerfile with << shift, chained global args, and quoted COPY --from", () => {
    const f = dockerFixture("exp16");
    const build = basicBuild();
    build.name = f.name;
    write(f, "build.json", JSON.stringify(build));
    write(
      f,
      "Dockerfile",
      [
        "ARG S=build",
        "ARG BASE=${S}",
        `FROM ${f.image} AS build`,
        "RUN echo $((1<<2)) > /tmp/shift",
        `FROM ${f.image} AS dev`,
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        'CMD ["python", "/runtime/serve.py"]',
        "HEALTHCHECK CMD true",
        "FROM dev AS test",
        "FROM ${BASE} AS prod",
        "ARG EXEC_MODE",
        "ARG INFRA_MODE",
        'COPY --from="build" /tmp/shift /tmp/shift',
        'CMD ["python", "/runtime/serve.py"]',
        "HEALTHCHECK CMD true",
        "",
      ].join("\n"),
    );

    const exportedFile = path.join(f.root, "out/Dockerfile.prod");
    const exportResult = exportDockerfile(
      { composition: "service", stage: "prod", full: false },
      { projectDir: f.root, out: exportedFile },
    );
    const exportedImage = `${f.name}-exp16`;

    try {
      const directBuild = spawnSync(
        "docker",
        ["build", "-f", exportResult.dockerfile, "-t", exportedImage, exportResult.context],
        {
          cwd: f.root,
          encoding: "utf8",
          timeout: 90_000,
        },
      );
      expect(directBuild.status, `${directBuild.stdout}\n${directBuild.stderr}`).toBe(0);
    } finally {
      spawnSync("docker", ["image", "rm", "-f", exportedImage], { encoding: "utf8" });
    }
  }, 180_000);
});
