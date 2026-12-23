import { nightwireConfig } from "./config-fixture.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { confirm, password } from "@inquirer/prompts";
import { afterEach, expect, it, vi } from "vitest";
import { createProgram } from "../src/cli/program.js";
import { AuthService } from "../src/core/auth.js";
import { ConfigService } from "../src/core/config.js";
import { MessageService } from "../src/core/messages.js";
import { FileService } from "../src/core/files.js";
import { MemoryStore } from "../src/storage/memory.js";

vi.mock("@inquirer/prompts", () => ({
  confirm: vi.fn(),
  password: vi.fn(),
  editor: vi.fn(),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

async function setup() {
  const store = new MemoryStore();
  const config = new ConfigService(store);
  await config.init(nightwireConfig());
  const settings = await config.read();
  const found = vi.fn();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const run = (...args: string[]) =>
    createProgram(() => store, found).parseAsync(args, { from: "user" });
  const tty = vi
    .spyOn(process, "stdin", "get")
    .mockReturnValue(
      Object.assign(Object.create(process.stdin), { isTTY: false }),
    );
  const interactive = () =>
    tty.mockReturnValue(
      Object.assign(Object.create(process.stdin), {
        isTTY: true,
        setRawMode: vi.fn(),
      }),
    );
  return {
    store,
    run,
    interactive,
    found,
    output,
    auth: new AuthService(store),
    board: settings.messageAreas[0]!.id,
    area: settings.fileAreas[0]!.id,
  };
}

it("requires a hidden double prompt for reset, revokes sessions and keeps credentials out of output", async () => {
  const { auth, run, interactive, output } = await setup();
  await auth.register("Alice", "Alice Example", "old password");
  const { token } = await auth.login("Alice", "old password");
  await run("users", "list");
  await run("users", "show", "alice");
  expect(output.mock.calls[0]?.[0]).toContain("Alice");
  expect(output.mock.calls[1]?.[0]).toContain("Alice Example");
  const reset = ["users", "reset-password", "Alice"];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  await expect(run(...reset, "--password=new-secret")).rejects.toThrow();
  await expect(run(...reset, "--yes")).rejects.toThrow("interactive terminal");
  expect(password).not.toHaveBeenCalled();
  interactive();
  vi.mocked(confirm).mockResolvedValue(true);
  vi.mocked(password)
    .mockResolvedValueOnce("new-secret")
    .mockResolvedValueOnce("different")
    .mockResolvedValue("new-secret");
  await expect(run(...reset)).rejects.toThrow("do not match");
  expect((await auth.authenticate(token)).nickname).toBe("Alice");
  await run(...reset);
  expect(password).toHaveBeenCalledTimes(4);
  for (const [options] of vi.mocked(password).mock.calls)
    expect(options.mask).toBe(false);
  await expect(auth.authenticate(token)).rejects.toMatchObject({ status: 401 });
  await expect(auth.login("Alice", "new-secret")).resolves.toBeDefined();
  const printed = JSON.stringify([output.mock.calls, error.mock.calls]);
  expect(printed).not.toMatch(/hash|generation|argon2|new-secret|old password/);
  expect(printed).not.toContain(token);
});

it("requires confirmation to disable, then checks and cleans revoked sessions only on explicit apply", async () => {
  const { auth, run, store, found, output } = await setup();
  await auth.register("Alice", "Alice Example", "old password");
  const { token } = await auth.login("Alice", "old password");
  await expect(run("users", "disable", "Alice")).rejects.toThrow(
    "Not confirmed",
  );
  await run("users", "disable", "Alice", "--yes");
  expect((await auth.show("Alice")).enabled).toBe(false);
  await run("users", "enable", "Alice");
  expect((await auth.show("Alice")).enabled).toBe(true);
  const remove = vi.spyOn(store, "remove");
  await run("maintenance", "check");
  const cleanup = ["maintenance", "cleanup-sessions"];
  await run(...cleanup, "--yes");
  expect(found).toHaveBeenCalledTimes(2);
  await expect(run(...cleanup, "--apply")).rejects.toThrow("Not confirmed");
  expect(remove).not.toHaveBeenCalled();
  await run(...cleanup, "--apply", "--yes");
  expect(remove).toHaveBeenCalledTimes(1);
  expect(found).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(output.mock.calls)).not.toContain(token);
});

it("lists only metadata and confirms deletion of each content type", async () => {
  const { board, area, run, store, output, interactive } = await setup();
  const user = { id: "alice", nickname: "Alice", lastLogin: null };
  const messages = new MessageService(store);
  const files = new FileService(store);
  await messages.post(board, user, {
    to: "All",
    subject: "Test subject",
    body: "private body",
  });
  await files.upload(
    area,
    user,
    "Test.txt",
    "Info",
    3,
    Readable.from(Buffer.from("abc")),
  );
  await run("messages", "list", board);
  await run("files", "list", area);
  expect(output.mock.calls[0]?.[0]).toContain("Test subject");
  expect(output.mock.calls[0]?.[0]).not.toContain("private body");
  expect(output.mock.calls[1]?.[0]).toContain("Test.txt");
  await expect(run("messages", "delete", board, "0", "--yes")).rejects.toThrow(
    "Invalid message number",
  );
  interactive();
  vi.mocked(confirm).mockResolvedValue(false);
  for (const args of [
    ["messages", "delete", board, "1"],
    ["files", "delete", area, "Test.txt"],
  ]) {
    await expect(run(...args)).rejects.toThrow("Not confirmed");
    await run(...args, "--yes");
  }
  expect(await messages.list(board)).toEqual([]);
  expect(await files.list(area)).toEqual([]);
});

it("repairs orphan bodies only after explicit apply and verifies the result", async () => {
  const { store, board, run, found } = await setup();
  const prefix = `messages/${board}/`;
  await store.put(`${prefix}manifest.json`, {
    version: 1,
    high: 0,
    pending: [],
    entries: [],
  });
  const orphan = `${prefix}bodies/${randomUUID()}.json`;
  await store.put(orphan, { version: 1, body: "lost" });
  const repair = ["maintenance", "repair"];
  await run(...repair);
  await run(...repair, "--dry-run");
  await expect(run(...repair, "--apply")).rejects.toThrow("Not confirmed");
  expect(await store.get(orphan)).toBeDefined();
  await run(...repair, "--apply", "--yes");
  expect(await store.get(orphan)).toBeUndefined();
  expect(found).toHaveBeenCalledTimes(2);
});
