import type { Command } from "commander";
import { checkDependencies } from "../../utils/checkDependencies.js";
import { registerMeshCheckCommand } from "./commands/check/command.js";
import { registerMeshDownCommand } from "./commands/down/command.js";
import { registerMeshExportCommand } from "./commands/export/command.js";
import { registerMeshUpCommand } from "./commands/up/command.js";

export const registerMeshCommand = (program: Command) => {
  const meshCmd = program
    .command("mesh")
    .description("Manage and orchestrate multi-service mesh environments");

  meshCmd.hook("preAction", (_thisCommand,actionCommand) => {
    if(actionCommand.name()==="dockerfile"&&actionCommand.parent?.name()==="export")return;
    if(actionCommand.name()==="up"){const options=actionCommand.opts(),stage=actionCommand.args[0]?.toLowerCase();if(options.dryRun||(stage&&!(["dev","prod","test"] as string[]).includes(stage)))return;}
    checkDependencies();
  });

  registerMeshUpCommand(meshCmd);
  registerMeshDownCommand(meshCmd);
  registerMeshCheckCommand(meshCmd);
  registerMeshExportCommand(meshCmd);
};
