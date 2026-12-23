import type { Config, PublicConfig, User } from "../core/types.js";

// Explicit allowlists: extending a storage schema cannot accidentally expose a field.
export function publicConfig(config: Config): PublicConfig {
  const {
    name,
    description,
    sysop,
    welcome,
    motd,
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
    motd,
    timezone,
    registration,
    maintenance,
    maxMessageLength,
    maxUploadBytes,
  };
}

export function publicUser({ id, nickname, lastLogin }: User): User {
  return { id, nickname, lastLogin };
}
