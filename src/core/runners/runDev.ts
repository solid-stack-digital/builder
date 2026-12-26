import type { RunOptions } from "../RunOptions.js";
import { compileServiceComposition } from "../composition/compileServiceComposition.js";
import { runLongLived } from "./runLongLived.js";
export const runDev=(options:RunOptions):Promise<number>=>runLongLived("dev",options.projectDir,options,validationMode=>compileServiceComposition("dev",options.projectDir,{full:options.full,...(options.variant!==undefined?{variant:options.variant}:{}),validationMode}),"service");
