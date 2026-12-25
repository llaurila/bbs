import { createPatch } from "diff";
import type { LocalFile, Snapshot, Workspace } from "./data-contract.js";

const inputLimit = 256 * 1024;
const outputLimit = 1024 * 1024;

// A display patch, not input to `patch`: retain line boundaries, but never
// emit terminal escape sequences, carriage returns or direction overrides.
function display(text: string) {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) =>
    c === "\n" || c === "\t" ? c : `\\u{${c.codePointAt(0)!.toString(16)}}`,
  );
}

async function text(ws: Workspace, snapshot?: Snapshot) {
  if (!snapshot) return "";
  const body = await ws.open(snapshot);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > inputLimit) return;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return;
  }
}

async function patch(ws: Workspace, file: LocalFile) {
  const { path, baseline, local } = file;
  const before = baseline?.revision ? baseline : undefined;
  if (before && local?.sha256 === before.sha256) return "";
  const oldSize = before?.size ?? 0;
  const newSize = local?.size ?? 0;
  const label = `${path}: ${oldSize} -> ${newSize} bytes`;
  if (!local && !before) return `${path}: missing local file\n`;
  if (Math.max(oldSize, newSize) > inputLimit)
    return `${label}; too large for text diff\n`;
  const left = await text(ws, before);
  const right = await text(ws, local && (await ws.capture(file)));
  if (left === undefined || right === undefined)
    return `${label}; binary files differ\n`;
  const result = createPatch(
    path,
    left,
    right,
    before ? "baseline" : "new",
    local ? "local" : "missing",
    {
      maxEditLength: 1000,
      timeout: 150,
      context: 3,
    },
  );
  return result ?? `${label}; too complex for text diff\n`;
}

export async function localDiff(ws: Workspace, path?: string) {
  const parts: string[] = [];
  let remaining = outputLimit;
  for (const name of path === undefined ? await ws.paths() : [path]) {
    const file = await ws.inspect(name);
    if (!file.local && !file.baseline)
      return display(`${name}: not in workspace\n`);
    const part = display(await patch(ws, file));
    remaining -= Buffer.byteLength(part);
    if (remaining < 0) {
      parts.push("Diff output limit reached; remaining changes omitted.\n");
      break;
    }
    if (part) parts.push(part);
  }
  return parts.join("");
}
