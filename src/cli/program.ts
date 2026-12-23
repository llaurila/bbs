import { randomUUID } from "node:crypto";
import { confirm, editor, password } from "@inquirer/prompts";
import { Command, Option } from "commander";
import { AuthService } from "../core/auth.js";
import { FileService } from "../core/files.js";
import { MessageService } from "../core/messages.js";
import { ConfigService } from "../core/config.js";
import { Fault, type Store } from "../core/store.js";
import type { Config } from "../core/types.js";

function printable(value: unknown) {
  return JSON.stringify(value, null, 2).replace(
    /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

function print(value: unknown) {
  console.log(printable(value));
}

function field(config: Config, key: string) {
  if (!Object.hasOwn(config, key))
    throw new Fault(400, "Unknown configuration key");
  return config[key as keyof Config];
}

function integer(raw: string) {
  if (!/^\d+$/.test(raw))
    throw new Fault(400, "Expected a nonnegative integer");
  return Number(raw);
}

function set(config: Config, key: string, raw: string): Config {
  const current = field(config, key);
  if (["version", "messageAreas", "fileAreas"].includes(key))
    throw new Fault(400, "Read-only key; use area commands for areas");
  if (Array.isArray(current))
    return {
      ...config,
      [key]:
        raw === ""
          ? []
          : raw
              .split(",")
              .map((s) => s.trim().toLowerCase().replace(/^\./, "")),
    };
  if (typeof current === "boolean") {
    if (raw !== "true" && raw !== "false")
      throw new Fault(400, "Expected true or false");
    return { ...config, [key]: raw === "true" };
  }
  return { ...config, [key]: typeof current === "number" ? integer(raw) : raw };
}

async function requireConfirmation(message: string, yes?: boolean) {
  if (yes) return;
  if (!process.stdin.isTTY || !(await confirm({ message, default: false })))
    throw new Fault(400, "Not confirmed; use --yes to confirm explicitly");
}

export function program(store: Store): Command {
  return createProgram(() => store);
}

// Resolve the bootstrap only for actions so --help works without AWS settings.
export function createProgram(
  connect: () => Store,
  onFindings?: () => void,
): Command {
  const root = new Command("bbs")
    .description("Nightwire SysOp console")
    .exitOverride();
  const service = () => new ConfigService(connect());
  root
    .command("init")
    .description("Initialize an empty prefix or verify existing settings")
    .action(async () => {
      await service().init();
      console.log("BBS configuration ready");
    });
  const config = root.command("config").description("Manage system settings");
  config
    .command("show")
    .description("Print all settings")
    .action(async () => print(await service().read()));
  config
    .command("get <key>")
    .description("Print one setting")
    .action(async (key: string) => print(field(await service().read(), key)));
  config
    .command("set <key> <value>")
    .description("Set text, true/false, integer or comma-separated extensions")
    .action(async (key: string, value: string) => {
      await service().update((c) => set(c, key, value));
    });
  for (const key of ["motd", "welcome"] as const) {
    root
      .command(key)
      .description(`Manage ${key} text`)
      .command("edit [text]")
      .description("Supply text or open your editor")
      .action(async (text?: string) => {
        const settings = service();
        const previous = (await settings.read())[key];
        if (text === undefined && !process.stdin.isTTY)
          throw new Fault(400, "Provide text or use an interactive terminal");
        const value =
          text ?? (await editor({ message: `Edit ${key}`, default: previous }));
        await settings.update((c) => {
          if (c[key] !== previous)
            throw new Fault(
              409,
              "Text changed while editing; review and retry",
            );
          return { ...c, [key]: value };
        });
      });
  }
  for (const kind of ["message", "file"] as const) {
    const key = `${kind}Areas` as const;
    const areas = root
      .command(`${kind}-areas`)
      .description(`Manage ${kind} areas`);
    areas
      .command("list")
      .description("Include archived areas")
      .action(async () => print((await service().read())[key]));
    areas
      .command("add <name>")
      .description("Create an area")
      .option("--description <text>")
      .option("--order <n>", "Display order", integer)
      .action(
        async (
          name: string,
          options: { description?: string; order?: number },
        ) => {
          const id = randomUUID();
          const saved = await service().update((c) => {
            const list = c[key];
            const area = {
              id,
              name,
              description: options.description ?? "",
              order: options.order ?? (list.at(-1)?.order ?? 0) + 1,
            };
            return { ...c, [key]: [...list, area] };
          });
          print(saved[key].find((a) => a.id === id));
        },
      );
    areas
      .command("edit <area-id>")
      .description("Change area metadata or restore an archive")
      .option("--name <name>")
      .option("--description <text>")
      .option("--order <n>", "Display order", integer)
      .option("--restore", "Make archived content visible")
      .action(
        async (
          id: string,
          options: {
            name?: string;
            description?: string;
            order?: number;
            restore?: boolean;
          },
        ) => {
          const { restore, ...changes } = options;
          if (!restore && !Object.keys(changes).length)
            throw new Fault(400, "Specify a change");
          await service().update((c) => {
            const area = c[key].find((a) => a.id === id);
            if (!area) throw new Fault(404, "Area not found");
            Object.assign(area, changes);
            if (restore) area.archived = false;
            return c;
          });
        },
      );
    areas
      .command("remove <area-id>")
      .description("Archive without deleting content")
      .option("-y, --yes", "Confirm archive")
      .action(async (id: string, options: { yes?: boolean }) => {
        const settings = service();
        const target = await settings.area(kind, id);
        await requireConfirmation(
          `Archive ${kind} area ${target.id}?`,
          options.yes,
        );
        await settings.update((c) => {
          const area = c[key].find((a) => a.id === id && !a.archived);
          if (!area) throw new Fault(404, "Area not found");
          area.archived = true;
          return c;
        });
      });
  }
  const users = root.command("users").description("Manage local accounts");
  users
    .command("list")
    .description("List accounts (private)")
    .action(async () => print(await new AuthService(connect()).list()));
  users
    .command("show <nick>")
    .description("Show account details (private)")
    .action(async (nick: string) =>
      print(await new AuthService(connect()).show(nick)),
    );
  for (const action of ["disable", "enable", "reset-password"] as const) {
    const command = users
      .command(`${action} <nick>`)
      .description(
        action === "reset-password"
          ? "Set a new password interactively and revoke sessions"
          : `${action} an account`,
      );
    if (action !== "enable")
      command.option("-y, --yes", "Confirm session revocation");
    if (action === "reset-password")
      command.configureOutput({
        writeErr: () =>
          console.error(
            "Usage: bbs users reset-password <nick> [--yes] (interactive only)",
          ),
      });
    command.action(async (nick: string, options: { yes?: boolean }) => {
      const auth = new AuthService(connect());
      if (action === "enable") return auth.enable(nick, true);
      const { nickname } = await auth.show(nick);
      await requireConfirmation(
        `${action} for ${nickname} and revoke all sessions?`,
        options.yes,
      );
      if (action === "disable") return auth.enable(nickname, false);
      if (
        !process.stdin.isTTY ||
        typeof process.stdin.setRawMode !== "function"
      )
        throw new Fault(400, "Password reset requires an interactive terminal");
      const next = await password({ message: "New password", mask: false });
      if (
        next !== (await password({ message: "Repeat password", mask: false }))
      )
        throw new Fault(400, "Passwords do not match");
      await auth.reset(nickname, next);
    });
  }

  const messages = root
    .command("messages")
    .description("Moderate message areas");
  messages
    .command("list <area-id>")
    .description("List message headers")
    .action(async (area: string) =>
      print(await new MessageService(connect()).list(area)),
    );
  messages
    .command("delete <area-id> <message-number>")
    .description("Delete a message")
    .option("-y, --yes", "Confirm deletion")
    .action(async (area: string, raw: string, options: { yes?: boolean }) => {
      const n = integer(raw);
      if (!Number.isSafeInteger(n) || n < 1)
        throw new Fault(400, "Invalid message number");
      await requireConfirmation(
        `Delete message #${n} in ${printable(area)}?`,
        options.yes,
      );
      await new MessageService(connect()).delete(area, n);
    });
  const files = root.command("files").description("Moderate file areas");
  files
    .command("list <area-id>")
    .description("List file metadata")
    .action(async (area: string) =>
      print(await new FileService(connect()).list(area)),
    );
  files
    .command("delete <area-id> <filename>")
    .description("Delete a file by name")
    .option("-y, --yes", "Confirm deletion")
    .action(async (area: string, name: string, options: { yes?: boolean }) => {
      await requireConfirmation(
        `Delete file ${printable(name)} in ${printable(area)}?`,
        options.yes,
      );
      await new FileService(connect()).delete(area, name);
    });

  const maintenance = root
    .command("maintenance")
    .description("Inspect or repair storage");
  for (const task of ["check", "repair", "cleanup-sessions"] as const) {
    const command = maintenance
      .command(task)
      .description(
        {
          check:
            "Inspect configuration, messages, files and sessions (read-only)",
          repair: "Inspect messages and files; dry run by default",
          "cleanup-sessions":
            "Find expired or revoked sessions; dry run by default",
        }[task],
      );
    if (task !== "check")
      command
        .addOption(
          new Option("--dry-run", "Report without changes (default)").conflicts(
            "apply",
          ),
        )
        .option("--apply", "Perform changes and verify")
        .option("-y, --yes", "Confirm changes");
    command.action(async (options: { apply?: boolean; yes?: boolean }) => {
      const store = connect();
      await new ConfigService(store).read();
      async function scan(apply: boolean) {
        return {
          ...(task !== "cleanup-sessions" && {
            messages: await new MessageService(store).repair(apply),
            files: await new FileService(store).repair(apply),
          }),
          ...(task !== "repair" && {
            sessions: await new AuthService(store).cleanup(apply),
          }),
        };
      }
      if (options.apply)
        await requireConfirmation(`Apply ${task} changes?`, options.yes);
      const attempted = options.apply ? await scan(true) : undefined;
      const findings = await scan(false);
      print({ dryRun: !options.apply, attempted, findings });
      if (Object.values(findings).some((items) => items.length)) onFindings?.();
    });
  }
  return root;
}
