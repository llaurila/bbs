import { expect, it } from "vitest";
import { segment, retry } from "../src/core/store.js";
it("bounds keys and retries contention", async () => {
  expect(() => segment("../")).toThrow();
  let i = 0;
  expect(await retry(async () => i++ || undefined)).toBe(1);
});
