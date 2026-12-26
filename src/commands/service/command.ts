import path from "node:path";
import type { Command } from "commander";
import { checkInfra } from "../../core/checkers/checkInfra.js";
import { assertSingleVariant, resolveRequestedVariant } from "../../core/config/variants.js";
import { SERVICE_STAGES } from "../../types/index.js";
import { checkComposeAvailability, checkDependencies } from "../../utils/checkDependencies.js";
import { getBuildJson } from "../../utils/getBuildJson.js";
import { resolveProjectDir } from "../../utils/paths.js";
import { registerDownCommand } from "./commands/down/command.js";
import { registerUpCommand } from "./commands/up/command.js";
import { registerRunCommand } from "./commands/run/command.js";
import { registerExportCommand } from "./commands/export/command.js";

export const registerServiceCommand = (cmd: Command): void => {
  const service = cmd.command("service").description("Manage and run services");

  // attach hooks
  service.hook("preAction", async (_thisCommand, actionCommand) => {
    if(actionCommand.name()==="up"){
      const options=actionCommand.opts(),stageArg=actionCommand.args[0]?.toLowerCase();
      if(stageArg&&!SERVICE_STAGES.includes(stageArg as typeof SERVICE_STAGES[number]))return;
      if(stageArg){
        const projectDir=resolveProjectDir(options.projectDir);
        const sourceFile=path.join(projectDir,"build.json");
        const command=`builder service up ${stageArg}`;
        if(stageArg==="dev"||stageArg==="prod"){
          assertSingleVariant(getBuildJson(projectDir),options.variant,{sourceFile,command});
        }else{
          resolveRequestedVariant(getBuildJson(projectDir),options.variant,"all-or-one",{sourceFile,command});
        }
      }
      if(options.dryRun)return;
    }
    if (actionCommand.name() === "run") {
      const options = actionCommand.opts();
      if (options.dryRun) return;
      checkDependencies();
      return;
    }
    if (actionCommand.name() === "env" && actionCommand.parent?.name() === "export") {
      checkComposeAvailability();
      return;
    }
    if (actionCommand.name() === "dockerfile" && actionCommand.parent?.name() === "export") {
      return;
    }
    // Validate dependencies (e.g. docker installed, daemon running)
    checkDependencies();

    if (actionCommand.name() === "up") {
      const options = actionCommand.opts();
      const projectDir = resolveProjectDir(options.projectDir);

      if (!options.skipChecks) {
        checkInfra(projectDir, {}, options.variant !== undefined ? { variant: options.variant } : {});
      }
    }
  });

  // attach up command
  registerUpCommand(service);

  // attach run command
  registerRunCommand(service);

  // attach down command
  registerDownCommand(service);
  registerExportCommand(service);
};
