import { createHash } from "node:crypto";
import { validateBannerBytes } from "./branding-svg.js";
export { validateBannerBytes } from "./branding-svg.js";
import { BANNER_LIMIT, THEME_LIMIT } from "./branding-limits.js";
import { Fault, type Store } from "./store.js";
import { ConfigService } from "./config.js";
import { THEME_COLOR_KEYS, type Theme } from "./types.js";

const THEME_KEY = "config/theme.json";
const BANNER_KEY = "config/banner.svg";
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
    Object.keys(colors).length !== THEME_COLOR_KEYS.length ||
    THEME_COLOR_KEYS.some(
      (key) =>
        typeof colors[key] !== "string" ||
        !/^#[0-9a-fA-F]{6}$/.test(colors[key] as string),
    ) ||
    Object.keys(colors).some(
      (key) => !(THEME_COLOR_KEYS as readonly string[]).includes(key),
    )
  )
    invalid("Theme colors must be the complete six-digit palette");
  return {
    version: 1,
    colors: Object.fromEntries(
      THEME_COLOR_KEYS.map((key) => [key, colors[key]]),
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
interface CacheEntry<T> {
  result: AssetResult<T>;
  checkedAt: number;
  failedAt?: number;
}
const CACHE_FRESH_MS = 30_000;
const CACHE_MAX_STALE_MS = 5 * 60_000;
const CACHE_RETRY_MS = 30_000;

export class BrandingService {
  private themeCache?: CacheEntry<Theme>;
  private bannerCache?: CacheEntry<{ bytes: Uint8Array; revision: string }>;
  private themeRefresh?: Promise<CacheEntry<Theme>>;
  private bannerRefresh?: Promise<CacheEntry<{ bytes: Uint8Array; revision: string }>>;
  private themeGeneration = 0;
  private bannerGeneration = 0;
  private lastClockValue?: number;
  private clockRegressed = false;

  constructor(
    private readonly store: Store,
    private readonly clock: () => number = () => globalThis.performance.now(),
  ) {}

  private clockNow() {
    const value = this.clock();
    if (!Number.isFinite(value)) throw new Error("Branding clock must be finite");
    const previous = this.lastClockValue;
    if (previous !== undefined && value < previous && !this.clockRegressed) {
      this.clockRegressed = true;
      this.invalidate(THEME_KEY);
      this.invalidate(BANNER_KEY);
    } else if (
      previous !== undefined &&
      this.clockRegressed &&
      value >= previous
    ) {
      this.clockRegressed = false;
      this.invalidate(THEME_KEY);
      this.invalidate(BANNER_KEY);
    }
    if (previous === undefined || value > previous) this.lastClockValue = value;
    return { value, stable: !this.clockRegressed };
  }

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
        value: validate(snapshotBytes(object.bytes)),
        etag: object.etag,
      };
    } catch (error) {
      if (error instanceof Fault && error.status === 400)
        return { status: "invalid", etag: object.etag };
      throw error;
    }
  }

  private invalidate(key: string) {
    if (key === THEME_KEY) {
      this.themeGeneration++;
      this.themeCache = undefined;
      this.themeRefresh = undefined;
    } else if (key === BANNER_KEY) {
      this.bannerGeneration++;
      this.bannerCache = undefined;
      this.bannerRefresh = undefined;
    }
  }

  private async cachedAsset<T>(
    key: string,
    limit: number,
    validate: (bytes: Uint8Array) => T,
    entry: CacheEntry<T> | undefined,
    setEntry: (entry: CacheEntry<T>) => void,
    refresh: Promise<CacheEntry<T>> | undefined,
    setRefresh: (refresh: Promise<CacheEntry<T>> | undefined) => void,
    currentGeneration: () => number,
    isCurrentRefresh: (refresh: Promise<CacheEntry<T>>) => boolean,
  ): Promise<AssetResult<T>> {
    const observation = this.clockNow();
    const now = observation.value;
    const generation = currentGeneration();
    if (observation.stable && entry && now - entry.checkedAt < CACHE_FRESH_MS)
      return entry.result;
    if (
      observation.stable &&
      entry?.failedAt !== undefined &&
      now - entry.failedAt < CACHE_RETRY_MS &&
      entry.result.status === "valid" &&
      now - entry.checkedAt <= CACHE_MAX_STALE_MS
    )
      return entry.result;
    if (refresh) return (await refresh).result;

    const pending = (async (): Promise<CacheEntry<T>> => {
      const previousEtag =
        entry?.result.status === "missing" ? undefined : entry?.result.etag;
      let object;
      try {
        object = await this.store.readBytesIfChanged(
          key,
          limit,
          previousEtag,
        );
      } catch (error) {
        const failureClock = this.clockNow();
        const failedAt = failureClock.value;
        if (
          failureClock.stable &&
          currentGeneration() === generation &&
          entry?.result.status === "valid" &&
          failedAt - entry.checkedAt <= CACHE_MAX_STALE_MS
        ) {
          const stale = { ...entry, failedAt };
          if (currentGeneration() === generation) setEntry(stale);
          return stale;
        }
        throw error;
      }

      if (object?.kind === "not-modified") {
        if (!entry || entry.result.status === "missing")
          throw new Error("Storage returned not-modified without a cached object");
        return { result: entry.result, checkedAt: this.clockNow().value };
      }
      if (!object)
        return { result: { status: "missing" }, checkedAt: this.clockNow().value };
      if (object.kind === "too-large")
        return {
          result: { status: "invalid", etag: object.etag },
          checkedAt: this.clockNow().value,
        };
      const bytes = snapshotBytes(object.bytes);
      try {
        return {
          result: {
            status: "valid",
            value: validate(bytes),
            etag: object.etag,
          },
          checkedAt: this.clockNow().value,
        };
      } catch (error) {
        if (error instanceof Fault && error.status === 400)
          return {
            result: { status: "invalid", etag: object.etag },
            checkedAt: this.clockNow().value,
          };
        throw error;
      }
    })();
    setRefresh(pending);
    try {
      const refreshed = await pending;
      if (currentGeneration() === generation && !this.clockRegressed)
        setEntry(refreshed);
      return refreshed.result;
    } finally {
      if (isCurrentRefresh(pending)) setRefresh(undefined);
    }
  }

  private themeObject() {
    return this.cachedAsset(
      THEME_KEY,
      THEME_LIMIT,
      validateThemeBytes,
      this.themeCache,
      (entry) => (this.themeCache = entry),
      this.themeRefresh,
      (refresh) => (this.themeRefresh = refresh),
      () => this.themeGeneration,
      (refresh) => this.themeRefresh === refresh,
    );
  }

  private bannerObject() {
    return this.cachedAsset(
      BANNER_KEY,
      BANNER_LIMIT,
      (bytes) => {
        validateBannerBytes(bytes);
        return { bytes, revision: opaqueRevision(bytes) };
      },
      this.bannerCache,
      (entry) => (this.bannerCache = entry),
      this.bannerRefresh,
      (refresh) => (this.bannerRefresh = refresh),
      () => this.bannerGeneration,
      (refresh) => this.bannerRefresh === refresh,
    );
  }

  async readTheme(): Promise<Theme | null> {
    const result = await this.themeObject();
    if (result.status !== "valid") return null;
    return {
      version: 1,
      colors: { ...result.value.colors },
    };
  }

  async readBanner(): Promise<{ bytes: Uint8Array; revision: string } | null> {
    const result = await this.bannerObject();
    if (result.status !== "valid") return null;
    return {
      bytes: Uint8Array.from(result.value.bytes),
      revision: result.value.revision,
    };
  }

  async inspect(): Promise<{
    theme: "valid" | "missing" | "invalid";
    banner: "valid" | "missing" | "invalid";
  }> {
    this.invalidate(THEME_KEY);
    this.invalidate(BANNER_KEY);
    try {
      const [theme, banner] = await Promise.all([
        this.readAsset(THEME_KEY, THEME_LIMIT, validateThemeBytes),
        this.readAsset(BANNER_KEY, BANNER_LIMIT, (bytes) => {
          validateBannerBytes(bytes);
          return bytes;
        }),
      ]);
      return { theme: theme.status, banner: banner.status };
    } finally {
      this.invalidate(THEME_KEY);
      this.invalidate(BANNER_KEY);
    }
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
    this.invalidate(key);
    try {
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
    } finally {
      this.invalidate(key);
    }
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
    this.invalidate(THEME_KEY);
    this.invalidate(BANNER_KEY);
    try {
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
    } finally {
      this.invalidate(THEME_KEY);
      this.invalidate(BANNER_KEY);
    }
  }
}
