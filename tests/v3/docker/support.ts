import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { teardownCompose } from "../../../src/core/teardownCompose.js";
import type { Environment } from "../../../src/types/index.js";
import { deriveProjectName } from "../../../src/utils/projectName.js";
import { fixtureDir } from "../support/fixtures.js";

export interface DockerFixture {
  root: string;
  markers: string;
  name: string;
  image: string;
  nonce: string;
}

export function preparedImage(): string {
  const file = path.resolve(".builder/test-images.json");
  if (!fs.existsSync(file)) throw new Error("V3 runtime image is unprepared; run pnpm test:v3:prepare");
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as { tag: string; imageId: string };
  const inspect = spawnSync("docker", ["image", "inspect", data.tag, "--format", "{{.Id}}"], { encoding: "utf8" });
  if (inspect.status !== 0 || inspect.stdout.trim() !== data.imageId) {
    throw new Error("V3 runtime image is stale; run pnpm test:v3:prepare");
  }
  return data.tag;
}

export function dockerFixture(label: string): DockerFixture {
  const image = preparedImage();
  const root = fixtureDir(label);
  const nonce = Math.random().toString(36).slice(2, 10);
  const name = `v3-${label}-${nonce}`.replace(/[^a-z0-9-]/g, "-");
  const markers = path.join(root, "markers");
  fs.mkdirSync(markers, { recursive: true });
  fs.mkdirSync(path.join(root, "e2e"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "Dockerfile"),
    `FROM ${image} AS dev\nARG EXEC_MODE\nARG INFRA_MODE\nRUN printf '%s %s' "$EXEC_MODE" "$INFRA_MODE" > /tmp/build-mode\nCMD ["python", "/runtime/serve.py"]\nHEALTHCHECK --interval=1s --timeout=1s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3100/health',timeout=1)"\nFROM dev AS test\nCMD ["python", "/runtime/unit.py"]\nFROM dev AS prod\n`,
  );
  return { root, markers, name, image, nonce };
}

export function write(f: DockerFixture, file: string, content: string): void {
  const target = path.join(f.root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

export function statusByProject(projectName: string): {
  containers: string[];
  networks: string[];
  volumes: string[];
} {
  const query = (args: string[]) => {
    const r = spawnSync("docker", args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`Docker resource query failed: ${r.stderr}`);
    return r.stdout.trim().split(/\s+/).filter(Boolean);
  };
  return {
    containers: query(["ps", "-aq", "--filter", `label=com.docker.compose.project=${projectName}`]),
    networks: query(["network", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`]),
    volumes: query(["volume", "ls", "-q", "--filter", `label=com.docker.compose.project=${projectName}`]),
  };
}

export function imagesByProject(projectName: string): string[] {
  const r = spawnSync("docker", ["image", "ls", "-q", "--filter", `reference=${projectName}-*`], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`Docker image query failed: ${r.stderr}`);
  return r.stdout.trim().split(/\s+/).filter(Boolean);
}

export function anonymousVolumes(): Set<string> {
  const r = spawnSync("docker", ["volume", "ls", "--format", "{{.Name}}\t{{.Labels}}"], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`Docker volume query failed: ${r.stderr}`);
  const result = new Set<string>();
  for (const line of r.stdout.split("\n")) {
    if (!line.trim()) continue;
    const [name = "", labels = ""] = line.split("\t");
    const isAnonymousLabel =
      labels.trim() === "" ||
      labels.split(",").some((entry) => entry.split("=")[0]?.trim() === "com.docker.volume.anonymous");
    if (/^[0-9a-f]{64}$/.test(name) && isAnonymousLabel) {
      result.add(name);
    }
  }
  return result;
}

export function imageId(ref: string): string | undefined {
  const r = spawnSync("docker", ["image", "inspect", ref, "--format", "{{.Id}}"], {
    encoding: "utf8",
  });
  if (r.status !== 0) return undefined;
  const id = r.stdout.trim();
  return id.length > 0 ? id : undefined;
}

export async function cleanupFixtureProjects(
  root: string,
  name: string,
  stages: readonly Environment[],
): Promise<void> {
  for (const stage of stages) {
    const projectName = deriveProjectName(name, stage);
    const leftovers = statusByProject(projectName);
    const images = imagesByProject(projectName);
    if ([...leftovers.containers, ...leftovers.networks, ...leftovers.volumes, ...images].length > 0) {
      await teardownCompose("", root, {
        projectName,
        removeVolumes: true,
        removeImages: "local",
        silent: true,
      });
    }
    const remaining = imagesByProject(projectName);
    if (remaining.length > 0) {
      spawnSync("docker", ["image", "rm", "-f", ...remaining], { encoding: "utf8" });
    }
  }
}
