import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Fault, retry, type Store } from "./store.js";
import type { Area, Config } from "./types.js";

const key = "config/system.json";
const label = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^\P{Cc}+$/u);
const areaDefinitionSchema = z.strictObject({
  name: label,
  description: z.string().max(500),
  order: z.int().nonnegative(),
});
const areaSchema = areaDefinitionSchema.extend({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  archived: z.boolean().optional(),
});
const areas = z
  .array(areaSchema)
  .refine((list) => new Set(list.map((a) => a.id)).size === list.length);
const extensions = z.array(z.string().regex(/^[a-z0-9_-]{1,32}$/));
const schema = z.strictObject({
  version: z.literal(1),
  name: label,
  description: z.string().max(1000),
  sysop: label,
  welcome: z.string().max(10000),
  motd: z.string().max(10000),
  timezone: z
    .string()
    .max(100)
    .refine((timeZone) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone });
        return true;
      } catch {
        return false;
      }
    }),
  registration: z.boolean(),
  maintenance: z.boolean(),
  maxMessageLength: z.int().positive().max(100000),
  maxUploadBytes: z
    .int()
    .positive()
    .max(2 ** 30),
  sessionHours: z.int().positive().max(8760),
  allowedExtensions: extensions,
  blockedExtensions: extensions,
  messageAreas: areas,
  fileAreas: areas,
});
const systemTemplateSchema = schema.extend({
  messageAreas: z.array(areaDefinitionSchema),
  fileAreas: z.array(areaDefinitionSchema),
});

/** Validate an ID-less bundled system template and give each area a new stable ID. */
export function configFromTemplate(value: unknown): Config {
  const result = systemTemplateSchema.safeParse(value);
  if (!result.success)
    throw new Fault(
      400,
      `Invalid system template: ${String(result.error.issues[0]?.path[0] ?? "schema")}`,
    );
  return validate(
    {
      ...result.data,
      messageAreas: result.data.messageAreas.map((area) => ({
        ...area,
        id: randomUUID(),
      })),
      fileAreas: result.data.fileAreas.map((area) => ({
        ...area,
        id: randomUUID(),
      })),
    },
    false,
  );
}

function validate(value: unknown, stored: boolean): Config {
  const result = schema.safeParse(value);
  if (!result.success) {
    if (stored)
      throw new Fault(503, "Invalid or unsupported BBS configuration");
    throw new Fault(
      400,
      `Invalid configuration: ${String(result.error.issues[0]?.path[0] ?? "schema")}`,
    );
  }
  const config = result.data;
  config.messageAreas.sort((a, b) => a.order - b.order);
  config.fileAreas.sort((a, b) => a.order - b.order);
  return config;
}

function defaults(): Config {
  return {
    version: 1,
    name: "Nightwire BBS",
    description: "A bulletin board for the night shift.",
    sysop: "SysOp",
    welcome: "Welcome to Nightwire.",
    motd: "Share your latest project in General Discussion.",
    timezone: "UTC",
    registration: true,
    maintenance: false,
    maxMessageLength: 10000,
    maxUploadBytes: 10485760,
    sessionHours: 24,
    allowedExtensions: [],
    blockedExtensions: [],
    messageAreas: [
      {
        id: randomUUID(),
        name: "General Discussion",
        description: "Introductions and conversation",
        order: 1,
      },
      {
        id: randomUUID(),
        name: "Computers & Technology",
        description: "Hardware, software and vintage systems",
        order: 2,
      },
      {
        id: randomUUID(),
        name: "Programming",
        description: "Source code and project notes",
        order: 3,
      },
      {
        id: randomUUID(),
        name: "Games",
        description: "Game discussion and high scores",
        order: 4,
      },
      {
        id: randomUUID(),
        name: "Off Topic",
        description: "Everything else",
        order: 5,
      },
    ],
    fileAreas: [
      {
        id: randomUUID(),
        name: "Utilities",
        description: "Useful tools",
        order: 1,
      },
      {
        id: randomUUID(),
        name: "Games",
        description: "Shareware and freeware",
        order: 2,
      },
      {
        id: randomUUID(),
        name: "Programming",
        description: "Developer tools and source archives",
        order: 3,
      },
      {
        id: randomUUID(),
        name: "Documents",
        description: "Manuals and guides",
        order: 4,
      },
      {
        id: randomUUID(),
        name: "Miscellaneous",
        description: "Other uploads",
        order: 5,
      },
    ],
  };
}

export class ConfigService {
  constructor(private readonly store: Store) {}

  async init(initial?: Config): Promise<boolean> {
    const existing = await this.store.get(key);
    if (existing) {
      validate(existing.value, true);
      return false;
    }
    // A missing config in an occupied prefix may indicate a damaged installation.
    for await (const item of this.store.list("")) {
      if (item.key === key || (await this.store.get(key))) {
        await this.read();
        return false;
      }
      throw new Fault(
        409,
        "Prefix is not empty; restore the configuration or choose a new prefix",
      );
    }

    const candidate = validate(initial ?? defaults(), false);
    try {
      if (await this.store.put(key, candidate)) return true;
    } catch (error) {
      // A transport error may have happened after the conditional create committed.
      const winner = await this.store.get<unknown>(key).catch(() => undefined);
      if (!winner) throw error;
      const stored = validate(winner.value, true);
      if (JSON.stringify(stored) === JSON.stringify(candidate)) return true;
      return false;
    }
    await this.read();
    return false;
  }

  private async snapshot() {
    const entry = await this.store.get<unknown>(key);
    if (!entry) throw new Fault(503, "BBS not initialized");
    return { config: validate(entry.value, true), etag: entry.etag };
  }

  async read(): Promise<Config> {
    return (await this.snapshot()).config;
  }

  async update(fn: (current: Config) => Config): Promise<Config> {
    return retry(async () => {
      const { config, etag } = await this.snapshot();
      const next = validate(fn(structuredClone(config)), false);
      for (const field of ["messageAreas", "fileAreas"] as const) {
        const ids = new Set(next[field].map((a) => a.id));
        if (config[field].some((a) => !ids.has(a.id)))
          throw new Fault(400, "Archive areas instead of removing them");
      }
      if (await this.store.put(key, next, etag)) return next;
    });
  }

  async area(kind: "message" | "file", id: string): Promise<Area> {
    const config = await this.read();
    const area = config[`${kind}Areas`].find((a) => a.id === id && !a.archived);
    if (!area) throw new Fault(404, "Area not found");
    return area;
  }
}
