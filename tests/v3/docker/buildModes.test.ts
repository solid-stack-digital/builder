import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileServiceComposition } from "../../../src/core/composition/compileServiceComposition.js";
import { nodeId } from "../../../src/core/config/types.js";
import { basicBuild } from "../support/fixtures.js";
import { dockerFixture, write } from "./support.js";

describe("real Compose build arg interpolation", () => {
  it("[MOD13] resolves override build.args via docker compose config", () => {
    const f = dockerFixture("mod13");
    const build = basicBuild();
    build.name = f.name;
    build.services.main["override-compose"] = "override.yml";
    write(f, "build.json", JSON.stringify(build));
    write(
      f,
      "Dockerfile",
      `FROM ${f.image} AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nARG FLAVOR\nCMD ["python", "/runtime/serve.py"]\nHEALTHCHECK CMD true\nFROM dev AS test\nFROM dev AS prod\n`,
    );
    const prev = process.env.BUILDER_T_FLAVOR;
    try {
      delete process.env.BUILDER_T_FLAVOR;
      write(f, "override.yml", 'services:\n  main:\n    build:\n      args:\n        FLAVOR: "${BUILDER_T_FLAVOR}"\n');
      expect(() => compileServiceComposition("prod", f.root, { validationMode: true })).toThrow(
        /BUILDER_T_FLAVOR.*not set/,
      );

      process.env.BUILDER_T_FLAVOR = "x$y";
      const compiledSet = compileServiceComposition("prod", f.root, { validationMode: true });
      expect(compiledSet.mainBuilds.get(nodeId(undefined, "main"))!.args.FLAVOR).toBe("x$y");

      delete process.env.BUILDER_T_FLAVOR;
      write(
        f,
        "override.yml",
        'services:\n  main:\n    build:\n      args:\n        FLAVOR: "${BUILDER_T_FLAVOR:-dflt}"\n',
      );
      const compiledDefault = compileServiceComposition("prod", f.root, { validationMode: true });
      expect(compiledDefault.mainBuilds.get(nodeId(undefined, "main"))!.args.FLAVOR).toBe("dflt");
    } finally {
      if (prev === undefined) {
        delete process.env.BUILDER_T_FLAVOR;
      } else {
        process.env.BUILDER_T_FLAVOR = prev;
      }
    }
  });
});
