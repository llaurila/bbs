import { Fault } from "./store.js";

const reserved =
  /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i;
const forbidden = /[<>:"\\|?*\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u;

// Do not translate or normalise keys. Even on Unix every name must travel
// unchanged to a Windows workspace (including device names with extensions).
export function dataPath(path: string): string {
  if (
    Buffer.byteLength(path) > 1019 ||
    path
      .split("/")
      .some(
        (part) =>
          !part ||
          Buffer.byteLength(part) > 255 ||
          forbidden.test(part) ||
          reserved.test(part) ||
          /[. ]$/.test(part),
      )
  )
    throw new Fault(400, "Unsafe or non-portable data path");
  return path;
}

export function dataPrefix(prefix: string): string {
  if (prefix) dataPath(prefix.endsWith("/") ? prefix.slice(0, -1) : prefix);
  return prefix;
}

// Comparison only; never use this representation as a filename or key.
export function collisionKey(path: string): string {
  // Lower first so capital sharp S and sharp S both expand to SS.
  return path.normalize("NFD").toLowerCase().toUpperCase().normalize("NFD");
}
