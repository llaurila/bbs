import type { Config, PublicConfig, Theme, User } from "../core/types.js";

// Explicit allowlists: extending a storage schema cannot accidentally expose a field.
export function publicConfig(
  config: Config,
  branding: {
    motd?: string;
    theme: Theme | null;
    bannerRevision: string | null;
  } = {
    motd: "",
    theme: null,
    bannerRevision: null,
  },
): PublicConfig {
  const {
    name,
    description,
    sysop,
    welcome,
    timezone,
    registration,
    maintenance,
    maxMessageLength,
    maxUploadBytes,
  } = config;
  return {
    name,
    description,
    sysop,
    welcome,
    motd: branding.motd ?? "",
    timezone,
    registration,
    maintenance,
    maxMessageLength,
    maxUploadBytes,
    theme: branding.theme,
    bannerRevision: branding.bannerRevision,
  };
}

export function publicUser({ id, nickname, lastLogin }: User): User {
  return { id, nickname, lastLogin };
}
