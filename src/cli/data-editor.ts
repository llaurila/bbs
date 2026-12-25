import { spawn } from "node:child_process";
import { confirm } from "@inquirer/prompts";
import { Fault } from "../core/store.js";
import type { WorkspaceRun } from "./data-contract.js";
import { sameBaseline, type DataOperations } from "./data-operations.js";
import { printable } from "./output.js";

// Split the trusted editor setting only. No shell expansion, pipelines or
// interpolation; preserve Windows directory separators and UNC prefixes.
function command(setting: string) {
  const words: string[] = [];
  let quote = "";
  let word: string | undefined;
  for (let i = 0; i < setting.length; i++) {
    const c = setting[i]!;
    const next = setting[i + 1];
    if (!quote && /\s/.test(c)) {
      if (word !== undefined) words.push(word);
      word = undefined;
      continue;
    }
    word ??= "";
    if (!quote && /["']/.test(c)) quote = c;
    else if (c === quote) quote = "";
    else if (
      c === "\\" &&
      next &&
      quote !== "'" &&
      (next === '"' || (!quote && /['\s]/.test(next)))
    ) {
      word += next;
      i++;
    } else word += c;
  }
  if (word !== undefined) words.push(word);
  const [program, ...args] = words;
  if (!program || quote || /[\0\r\n]/.test(setting))
    throw new Fault(
      400,
      "Invalid editor setting; quote paths containing spaces",
    );
  return { program, args };
}

async function launch(
  editor: ReturnType<typeof command>,
  absolutePath: string,
) {
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(editor.program, [...editor.args, absolutePath], {
        shell: false,
        stdio: "inherit",
      });
      child.once("error", reject);
      child.once("close", (code) =>
        code === 0 ? resolve() : reject(new Error()),
      );
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code)
      throw new Fault(
        400,
        "Editor failed to start. Check --editor, VISUAL or EDITOR; quote executable paths with spaces and use an installed executable. No upload attempted.",
      );
    throw new Fault(
      400,
      "Editor failed. No upload attempted; check the working copy and use data commit manually",
    );
  }
}

export async function editData(
  ops: DataOperations,
  run: WorkspaceRun,
  path: string,
  editor?: string,
): Promise<void> {
  const fallback = process.platform === "win32" ? "notepad.exe" : "vi";
  const selected = command(
    editor ??
      (process.env.VISUAL?.trim() || process.env.EDITOR?.trim() || fallback),
  );
  const before = await ops.checkout(path, "edit");
  console.log(`Working copy: ${printable(before.absolutePath)}`);
  const release = await ops.reserveEdit(before);
  try {
    await launch(selected, before.absolutePath);
  } finally {
    await release();
  }

  const after = await run((ws) => ws.inspect(path));
  if (!sameBaseline(before, after))
    throw new Fault(
      409,
      "Baseline changed while editing; inspect local changes before committing manually",
    );
  if (!after.local)
    throw new Fault(
      409,
      "Working copy missing after editing; no upload or deletion attempted",
    );
  if (
    before.local?.sha256 === after.local.sha256 ||
    (after.baseline?.revision && after.local.sha256 === after.baseline.sha256)
  ) {
    console.log("No changes to publish from this edit.");
    return;
  }
  console.log(
    `Edited: ${before.local?.size ?? 0} -> ${after.local.size} bytes.`,
  );
  if (
    !process.stdin.isTTY ||
    !(await confirm({
      message: "Commit these changes to remote storage?",
      default: false,
    }))
  ) {
    console.log(
      "Changes kept locally. Review with data diff and publish manually with data commit <path>.",
    );
    return;
  }
  const result = await ops.commit(path, after);
  console.log(`Data ${result}.`);
}
