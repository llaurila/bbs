import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { S3Client } from "@aws-sdk/client-s3";
import { expect, it, vi } from "vitest";
import { workspaceRoot } from "../src/cli/data-root.js";
import { checkoutPaths } from "../src/cli/data-batch.js";
import { DataReader } from "../src/core/data.js";
import { collisionKey, dataPath, dataPrefix } from "../src/core/data-path.js";
import { MemoryStore } from "../src/storage/memory.js";
import { collect } from "./data-probe.js";
import { S3Store } from "../src/storage/s3.js";

it("rejects ambiguous or nonportable keys before constructing S3 paths", () => {
  for (const bad of [
    "",
    ".",
    "..",
    "a/../b",
    "a/./c",
    "/b",
    "a//b",
    "a/",
    "\\\\server",
    "F:relative",
    "C:/test",
    "a\\b",
    "x\0y",
    "a\nx",
    "A/COM¹.log",
    "lpt9",
    "a/NUL .txt",
    "CON",
    "aux.",
    "prn.json",
    "CONOUT$",
    "a ",
    "file.",
    "*",
    "?",
    "a:b",
    "a|b",
    "a<b",
    "a>b",
    'a"b',
    "\ud800",
    "é".repeat(128),
  ]) {
    expect(() => dataPath(bad), JSON.stringify(bad)).toThrow();
  }
  for (const bad of ["../", "/", "a//", "a/../", "a\\"])
    expect(() => dataPrefix(bad)).toThrow();
  expect(dataPrefix("")).toBe("");
  expect(dataPrefix("art/駒/")).toBe("art/駒/");
  expect(dataPath("Mixed Case/e\u0301.txt")).toBe("Mixed Case/e\u0301.txt");
  expect(collisionKey("É.TXT")).toBe(collisionKey("e\u0301.txt"));
});

it("rejects an ambiguous bulk checkout before selecting any local spelling", async () => {
  for (const [a, b] of [
    ["a", "A"],
    ["Straße", "STRAẞE"],
    ["Tree/a", "tree/b"],
    ["tree", "tree/b"],
    ["é", "e\u0301"],
  ]) {
    const store = new MemoryStore();
    for (const path of [a!, b!])
      await store.writeData(path, Readable.from([]), 0, {});
    await expect(checkoutPaths(store)).rejects.toThrow(/collision/);
  }
});

it("only exposes data streams to the runtime and distinguishes storage errors", async () => {
  const store = new MemoryStore();
  await store.put("config/system.json", { version: 1 });
  const reader = new DataReader(store);
  expect(await reader.exists("config/system.json")).toBe(false);
  expect(await reader.read("config/system.json")).toBeUndefined();
  await expect(reader.read("../config/system.json")).rejects.toThrow();
  expect(await collect(reader.list())).toEqual([]);
  const bytes = Buffer.from([0, 255, 128]);
  await store.writeData("nested/X", Readable.from(bytes), bytes.length, {});
  expect(await reader.exists("nested/X")).toBe(true);
  expect(await buffer((await reader.read("nested/X"))!)).toEqual(bytes);
  expect(await collect(reader.list("nested/"))).toMatchObject([
    { path: "nested/X", size: 3 },
  ]);
  vi.spyOn(store, "readData").mockRejectedValue(new Error("offline"));
  await expect(reader.read("nested/X")).rejects.toThrow("offline");
});

it("separates S3 locations but ignores credential changes and optional root slash", async () => {
  const root = (
    bucket = "test-bbs",
    prefix = "Board",
    endpoint = "https://example.test",
    profile = "a",
  ) =>
    workspaceRoot(
      new S3Store(
        new S3Client({ region: "us-east-1", endpoint, profile }),
        bucket,
        prefix,
      ),
    );
  const original = await root();
  expect(await root(undefined, "Board/", undefined, "b")).toBe(original);
  expect(await root("other")).not.toBe(original);
  expect(await root(undefined, "board")).not.toBe(original);
  expect(await root(undefined, undefined, "https://different.test")).not.toBe(
    original,
  );
});
