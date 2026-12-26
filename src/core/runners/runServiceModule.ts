import { stringify } from "yaml";
import { ScriptError } from "../../errors/ScriptError.js";
import type { Environment } from "../../types/index.js";
import { checkHostPortCollisions, extractHostPorts } from "../../utils/checkPortCollision.js";
import { redactYamlSecrets } from "../../utils/redactSecrets.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { stageToLifecycle } from "../composition/compileGraphComposition.js";
import { inspectRequiredHealth, type InspectImage } from "../composition/inspectRequiredHealth.js";
import { nodeId } from "../config/types.js";
import { currentOutput } from "../output/index.js";
import { runCompose } from "../runCompose.js";
import { runWithCleanup } from "../runWithCleanup.js";
import { teardownCompose } from "../teardownCompose.js";
import { finishFollow, followerFor, type FollowCompose } from "./liveLogs.js";
import { inspectRunnerExit } from "./runFiniteTester.js";
import type { InspectServiceExit } from "./runTestUnit.js";

export interface ServiceModuleRunOptions {
  readonly service: string;
  readonly stage: Environment;
  readonly projectDir: string;
  readonly variant?: string | undefined;
  readonly debug: boolean;
  readonly dryRun?: boolean | undefined;
  readonly cleanImages?: boolean | undefined;
}

export interface ServiceModuleRunAdapters {
  readonly compose?: typeof runCompose;
  readonly teardown?: typeof teardownCompose;
  readonly inspectExit?: InspectServiceExit;
  readonly inspectImage?: InspectImage;
  readonly checkPorts?: typeof checkHostPortCollisions;
  readonly follow?: FollowCompose;
}

export async function runServiceModule(
  options: ServiceModuleRunOptions,
  adapters: ServiceModuleRunAdapters = {},
): Promise<number> {
  const compiled = compileServiceComposition(options.stage, options.projectDir, {
    rootService: options.service,
    ...(options.variant !== undefined ? { variant: options.variant } : {}),
    validationMode: Boolean(options.dryRun),
  });
  const yaml = stringify(compiled.compose);
  if (options.debug) currentOutput().log(redactYamlSecrets(yaml));
  if (options.dryRun) return 0;

  const isTestStage = options.stage === "test" || options.stage === "e2e";
  const lifecycle = stageToLifecycle(options.stage);
  const removeImages = options.cleanImages ? ("local" as const) : undefined;
  const teardownOpts = {
    removeVolumes: isTestStage,
    ...(removeImages ? { removeImages } : {}),
    pruneDanglingLifecycle: lifecycle,
  };
  const compose = adapters.compose ?? runCompose;
  const teardown = adapters.teardown ?? teardownCompose;
  const inspectExit = adapters.inspectExit ?? inspectRunnerExit;
  const checkPorts = adapters.checkPorts ?? checkHostPortCollisions;
  const follow = followerFor(adapters);
  const targetModule = compiled.modules.get(nodeId(undefined, options.service));
  if (!targetModule) {
    throw new ScriptError(`Compiled service composition is missing module "${options.service}"`);
  }
  const representative = targetModule.representative;
  const others = compiled.runtimeServiceNames.filter((name) => name !== representative);

  await checkPorts(extractHostPorts(yaml));
  await teardown(yaml, options.projectDir, { removeVolumes: isTestStage, silent: true });

  return runWithCleanup(async () => {
    const built = compiled.runtimeServiceNames.filter((name) => compiled.compose.services[name]?.build !== undefined);
    const images = compiled.runtimeServiceNames.filter(
      (name) => compiled.compose.services[name]?.build === undefined && compiled.compose.services[name]?.image !== undefined,
    );
    if (built.length > 0) {
      const buildStatus = await compose(["build", ...built], yaml, options.projectDir, teardownOpts);
      if (buildStatus !== 0) return buildStatus;
    }
    if (images.length > 0) {
      const pullStatus = await compose(["pull", "--policy", "missing", ...images], yaml, options.projectDir, teardownOpts);
      if (pullStatus !== 0) return pullStatus;
    }
    inspectRequiredHealth(compiled.deferredHealthChecks, options.projectDir, adapters.inspectImage, options.stage, "service");

    const started = await compose(["up", "--no-build", "--detach", ...compiled.runtimeServiceNames], yaml, options.projectDir, {
      ...teardownOpts,
      timeoutMs: 120_000,
    });
    if (started !== 0) {
      try {
        await compose(["logs", "--no-color"], yaml, options.projectDir, teardownOpts);
      } catch (error) {
        currentOutput().warn("Could not collect startup logs", error);
      }
      return started;
    }

    const follower = follow(["logs", "--follow", "--no-color", representative], yaml, options.projectDir);
    const waited = await compose(["wait", representative], yaml, options.projectDir, teardownOpts);
    const status = inspectExit(yaml, options.projectDir, representative) ?? (waited === 0 ? 1 : waited);
    await finishFollow(follower);

    if (others.length > 0) {
      try {
        await compose(["logs", "--no-color", ...others], yaml, options.projectDir, teardownOpts);
      } catch (error) {
        currentOutput().warn("Could not collect dependency logs", error);
      }
    }
    return status;
  }, async () => {
    await teardown(yaml, options.projectDir, teardownOpts);
  });
}
