import { createHash } from "node:crypto";
import { validateBannerBytes } from "./branding-svg.js";
export { validateBannerBytes } from "./branding-svg.js";
import { Fault, type Store } from "./store.js";
import { ConfigService } from "./config.js";
import type { Theme } from "./types.js";

const THEME_KEY = "config/theme.json";
const BANNER_KEY = "config/banner.svg";
const THEME_LIMIT = 8 * 1024;
const BANNER_LIMIT = 512 * 1024;
const COLOR_KEYS =
  "background surface text border primary hotkey bar barText footerText bright success greeting action highlight muted input separator error".split(
    " ",
  );
const THEME_FIELDS = new Set(["version", "colors"]);
function invalid(message: string): never {
  throw new Fault(400, message);
}

function snapshotBytes(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array)) invalid("Branding asset must be bytes");
  return Uint8Array.from(bytes);
}

function decodeUtf8(bytes: Uint8Array, limit: number, label: string) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > limit)
    invalid(`${label} exceeds the ${limit}-byte limit`);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    invalid(`${label} must be valid UTF-8`);
  }
}

export function validateThemeBytes(bytes: Uint8Array): Theme {
  const source = decodeUtf8(bytes, THEME_LIMIT, "Theme");
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    invalid("Theme must be valid JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    invalid("Theme must be an object");
  const root = value as Record<string, unknown>;
  if (
    Object.keys(root).length !== THEME_FIELDS.size ||
    Object.keys(root).some((key) => !THEME_FIELDS.has(key)) ||
    root.version !== 1 ||
    !root.colors ||
    typeof root.colors !== "object" ||
    Array.isArray(root.colors)
  )
    invalid("Theme must contain exactly version and colors");
  const colors = root.colors as Record<string, unknown>;
  if (
    Object.keys(colors).length !== COLOR_KEYS.length ||
    COLOR_KEYS.some(
      (key) =>
        typeof colors[key] !== "string" ||
        !/^#[0-9a-fA-F]{6}$/.test(colors[key] as string),
    ) ||
    Object.keys(colors).some(
      (key) => !(COLOR_KEYS as readonly string[]).includes(key),
    )
  )
    invalid("Theme colors must be the complete six-digit palette");
  return {
    version: 1,
    colors: Object.fromEntries(
      COLOR_KEYS.map((key) => [key, colors[key]]),
    ) as unknown as Theme["colors"],
  };
}

function opaqueRevision(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("base64url");
}

export type SeedAssetStatus = "created" | "exists";
export interface BrandingSeedResult {
  theme: SeedAssetStatus;
  banner: SeedAssetStatus;
}
type AssetResult<T> =
  | { status: "missing" }
  | { status: "invalid"; etag: string }
  | { status: "valid"; value: T; etag: string };

export class BrandingService {
  constructor(private readonly store: Store) {}

  validateThemeBytes(bytes: Uint8Array) {
    return validateThemeBytes(bytes);
  }

  validateBannerBytes(bytes: Uint8Array) {
    return validateBannerBytes(bytes);
  }

  private async readAsset<T>(
    key: string,
    limit: number,
    validate: (bytes: Uint8Array) => T,
  ): Promise<AssetResult<T>> {
    const object = await this.store.readBytes(key, limit);
    if (!object) return { status: "missing" };
    if (object.kind === "too-large")
      return { status: "invalid", etag: object.etag };
    try {
      return {
        status: "valid",
        value: validate(object.bytes),
        etag: object.etag,
      };
    } catch (error) {
      if (error instanceof Fault && error.status === 400)
        return { status: "invalid", etag: object.etag };
      throw error;
    }
  }

  private themeObject() {
    return this.readAsset(THEME_KEY, THEME_LIMIT, validateThemeBytes);
  }

  private bannerObject() {
    return this.readAsset(BANNER_KEY, BANNER_LIMIT, (bytes) => {
      validateBannerBytes(bytes);
      return bytes;
    });
  }

  async readTheme(): Promise<Theme | null> {
    const result = await this.themeObject();
    return result.status === "valid" ? result.value : null;
  }

  async readBanner(): Promise<{ bytes: Uint8Array; revision: string } | null> {
    const result = await this.bannerObject();
    if (result.status !== "valid") return null;
    return {
      bytes: Uint8Array.from(result.value),
      revision: opaqueRevision(result.value),
    };
  }

  async inspect(): Promise<{
    theme: "valid" | "missing" | "invalid";
    banner: "valid" | "missing" | "invalid";
  }> {
    const [theme, banner] = await Promise.all([
      this.themeObject(),
      this.bannerObject(),
    ]);
    return { theme: theme.status, banner: banner.status };
  }

  private async requireInstallation() {
    await new ConfigService(this.store).read();
  }

  private async import(
    key: string,
    bytes: Uint8Array,
    maxBytes: number,
    contentType: "application/json" | "image/svg+xml",
    read: () => Promise<{ etag?: string }>,
  ) {
    if (bytes.byteLength > maxBytes)
      invalid("Branding asset exceeds its size limit");
    await this.requireInstallation();
    const observed = await read();
    let written: boolean;
    try {
      written = await this.store.putBytes(key, bytes, contentType, observed.etag);
    } catch (error) {
      try {
        const current = await this.store.readBytes(key, maxBytes);
        if (
          current?.kind === "value" &&
          Buffer.compare(Buffer.from(current.bytes), Buffer.from(bytes)) === 0
        )
          return;
      } catch {
        // Preserve the write error if reconciliation cannot confirm exact bytes.
      }
      throw error;
    }
    if (!written)
      throw new Fault(409, "Branding changed during import; inspect and retry");
  }

  async importTheme(bytes: Uint8Array): Promise<void> {
    const snapshot = snapshotBytes(bytes);
    validateThemeBytes(snapshot);
    await this.import(
      THEME_KEY,
      snapshot,
      THEME_LIMIT,
      "application/json",
      async () => {
        const observed = await this.store.readBytes(THEME_KEY, THEME_LIMIT);
        return observed ? { etag: observed.etag } : {};
      },
    );
  }

  async importBanner(bytes: Uint8Array): Promise<void> {
    const snapshot = snapshotBytes(bytes);
    validateBannerBytes(snapshot);
    await this.import(
      BANNER_KEY,
      snapshot,
      BANNER_LIMIT,
      "image/svg+xml",
      async () => {
        const observed = await this.store.readBytes(BANNER_KEY, BANNER_LIMIT);
        return observed ? { etag: observed.etag } : {};
      },
    );
  }

  private async seedOne(
    key: string,
    bytes: Uint8Array,
    contentType: "application/json" | "image/svg+xml",
  ): Promise<SeedAssetStatus> {
    try {
      return (await this.store.putBytes(key, bytes, contentType))
        ? "created"
        : "exists";
    } catch (error) {
      // A transport failure can arrive after S3 committed. Reconcile only an
      // exact byte match; otherwise preserve the original I/O failure.
      try {
        const observed = await this.store.readBytes(key, bytes.byteLength);
        if (
          observed?.kind === "value" &&
          Buffer.compare(Buffer.from(observed.bytes), Buffer.from(bytes)) === 0
        )
          return "exists";
      } catch {
        // Keep the write failure as the primary failure.
      }
      throw error;
    }
  }

  async seed(
    themeBytes: Uint8Array,
    bannerBytes: Uint8Array,
  ): Promise<BrandingSeedResult> {
    const themeSnapshot = snapshotBytes(themeBytes);
    const bannerSnapshot = snapshotBytes(bannerBytes);
    validateThemeBytes(themeSnapshot);
    validateBannerBytes(bannerSnapshot);
    await this.requireInstallation();
    const theme = await this.seedOne(
      THEME_KEY,
      themeSnapshot,
      "application/json",
    );
    const banner = await this.seedOne(
      BANNER_KEY,
      bannerSnapshot,
      "image/svg+xml",
    );
    return { theme, banner };
  }
}
