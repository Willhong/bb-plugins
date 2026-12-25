import { test } from "node:test";
import assert from "node:assert/strict";
import { createUsageCache, USAGE_FRESH_TTL_MS, USAGE_STALE_TTL_MS } from "../server.ts";

const config = { codexProxyUrl: "https://proxy.example", proxyManagementKey: "key", proxyCredentialsFile: "", enableAntigravity: true };

test("fresh cache avoids another load", async () => {
  let time = 0, calls = 0;
  const get = createUsageCache(async () => ++calls, () => time);
  assert.equal(await get(null, config), 1);
  time = USAGE_FRESH_TTL_MS - 1;
  assert.equal(await get(null, config), 1);
  assert.equal(calls, 1);
});

test("concurrent cold requests share one load", async () => {
  let calls = 0;
  let resolve!: (value: number) => void;
  const get = createUsageCache(() => { calls++; return new Promise<number>((r) => { resolve = r; }); });
  const first = get(null, config), second = get(null, config);
  await Promise.resolve();
  assert.equal(calls, 1);
  resolve(42);
  assert.deepEqual(await Promise.all([first, second]), [42, 42]);
});

test("stale results return immediately while one background refresh runs", async () => {
  let time = 0, calls = 0;
  let resolve!: (value: number) => void;
  const get = createUsageCache(() => ++calls === 1 ? Promise.resolve(1) : new Promise<number>((r) => { resolve = r; }), () => time);
  assert.equal(await get(null, config), 1);
  time = USAGE_FRESH_TTL_MS;
  assert.equal(await get(null, config), 1);
  assert.equal(await get(null, config), 1);
  assert.equal(calls, 2);
  resolve(2);
  // A forced request joins the pending background refresh.
  assert.equal(await get(null, config, true), 2);
  assert.equal(await get(null, config), 2);
});

test("force bypasses fresh and stale entries", async () => {
  let time = 0, calls = 0;
  const get = createUsageCache(async () => ++calls, () => time);
  assert.equal(await get(null, config), 1);
  assert.equal(await get(null, config, true), 2);
  time = USAGE_FRESH_TTL_MS;
  assert.equal(await get(null, config, true), 3);
  time += USAGE_STALE_TTL_MS;
  assert.equal(await get(null, config), 4);
});

test("each relevant settings change and thread uses a separate cache", async () => {
  let calls = 0;
  const get = createUsageCache(async () => ++calls);
  assert.equal(await get(null, config), 1);
  for (const change of [{ codexProxyUrl: "other" }, { proxyManagementKey: "other" }, { proxyCredentialsFile: "other" }, { enableAntigravity: false }]) {
    await get(null, { ...config, ...change });
  }
  await get("thread", config);
  assert.equal(calls, 6);
});

test("a hanging provider does not hold back or replace another provider's entry", async () => {
  const get = createUsageCache((_threadId, _config, providerId) =>
    providerId === "codex" ? new Promise<string>(() => {}) : Promise.resolve(String(providerId)));
  void get(null, config, false, "codex");
  assert.equal(await get(null, config, false, "claudeCode"), "claudeCode");
  assert.equal(await get(null, config, false, "antigravity"), "antigravity");
  assert.equal(await get(null, config), "undefined");
});
