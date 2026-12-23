import { CommanderError } from "commander";
import { Fault } from "../core/store.js";
import { fromEnv } from "../storage/s3.js";
import { createProgram } from "./program.js";

try {
  await createProgram(fromEnv, () => {
    process.exitCode = 2;
  }).parseAsync();
} catch (error) {
  if (error instanceof CommanderError) process.exitCode = error.exitCode;
  else if (error instanceof Error && error.name === "ExitPromptError") {
    console.error("Cancelled");
    process.exitCode = 130;
  } else {
    console.error(
      error instanceof Fault
        ? error.message
        : "Command failed. Check AWS_REGION, BBS_S3_BUCKET, prefix, credentials and storage access.",
    );
    process.exitCode = 1;
  }
}
