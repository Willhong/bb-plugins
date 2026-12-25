import assert from "node:assert/strict";
import test from "node:test";
import {
  loadUsageSnapshot,
  resolveThreadHostId,
  type UsageSdk,
} from "../lib/load-usage.ts";
import {
  clampPercent,
  formatCost,
  formatFetchedAt,
  formatResetTime,
  formatUsedPercent,
  normalizeUsage,
  providerStatusLabel,
  type RawUsageResponse,
  type UsageSnapshot,
} from "../lib/usage.ts";
import {
  mergeLastKnownWindows,
  mergeSnapshot,
  sidebarUsagePrimarySummary,
  sidebarUsageSummary,
  sidebarUsageWindows,
} from "../lib/sidebar-usage.ts";
import {
  enabledSidebarProviderIds,
  type SidebarProviderId,
} from "../lib/preferences.ts";
import { createUsageLoader } from "../lib/usage-loader.ts";

const BB_PROVIDER_IDS = ["claudeCode", "codex"] as const;

function healthyResponse(): RawUsageResponse {
  return {
    codex: {
      status: "ok",
      accountEmail: "mateo@example.com",
      planLabel: "Pro",
      windows: [
        {
          label: "Weekly limit",
          usedPercent: 17.25,
          resetsAt: "2026-08-17T00:44:00.000Z",
        },
        {
          label: "Five-hour limit",
          usedPercent: 120,
          resetsAt: null,
          cost: { usedUsdCents: 125, limitUsdCents: 500 },
        },
      ],
    },
    "claude-code": { status: "expired" },
    "acp-cursor": { status: "unauthenticated" },
  };
}

function makeSdk(overrides: Partial<UsageSdk> = {}): UsageSdk {
  return {
    threads: {
      async get() {
        return { environmentId: "env_1" };
      },
    },
    environments: {
      async get() {
        return { hostId: "host_1" };
      },
    },
    hosts: {
      async get() {
        return { name: "Mateo's MacBook" };
      },
    },
    system: {
      async usageLimits() {
        return healthyResponse();
      },
    },
    ...overrides,
  };
}

test("enables sidebar providers independently in display order", () => {
  assert.deepEqual(
    enabledSidebarProviderIds({ enableClaudeCode: true, enableCodex: true, enableAntigravity: true }),
    ["claudeCode", "codex", "antigravity"],
  );
  assert.deepEqual(
    enabledSidebarProviderIds({ enableClaudeCode: true, enableCodex: false, enableAntigravity: false }),
    ["claudeCode"],
  );
  assert.deepEqual(
    enabledSidebarProviderIds({ enableClaudeCode: false, enableCodex: true, enableAntigravity: false }),
    ["codex"],
  );
  assert.deepEqual(
    enabledSidebarProviderIds({ enableClaudeCode: false, enableCodex: false, enableAntigravity: true }),
    ["antigravity"],
  );
  assert.deepEqual(
    enabledSidebarProviderIds({ enableClaudeCode: false, enableCodex: false, enableAntigravity: false }),
    [],
  );
});

test("normalizes providers in stable order with every usage window", () => {
  const snapshot = normalizeUsage(
    healthyResponse(),
    { id: "host_1", name: "Mateo's MacBook" },
    new Date("2026-08-11T17:00:00.000Z"),
  );

  assert.equal(snapshot.fetchedAt, "2026-08-11T17:00:00.000Z");
  assert.deepEqual(
    snapshot.providers.map((provider) => provider.id),
    ["codex", "claudeCode", "cursor"],
  );
  assert.equal(snapshot.providers[0]?.windows.length, 2);
  assert.equal(snapshot.providers[0]?.windows[0]?.barPercent, 17.25);
  assert.equal(snapshot.providers[0]?.windows[1]?.usedPercent, 120);
  assert.equal(snapshot.providers[0]?.windows[1]?.barPercent, 100);
  assert.deepEqual(snapshot.providers[0]?.windows[1]?.cost, {
    usedUsdCents: 125,
    limitUsdCents: 500,
  });
  assert.equal(snapshot.providers[1]?.status, "expired");
  assert.match(snapshot.providers[1]?.message ?? "", /`claude`/);
  assert.equal(snapshot.providers[2]?.status, "unauthenticated");
  assert.match(snapshot.providers[2]?.message ?? "", /cursor-agent login/);
});

test("normalizes not-installed and provider-error states", () => {
  const response: RawUsageResponse = {
    codex: { status: "not_installed" },
    "claude-code": {
      status: "error",
      message: "Provider timed out",
      planLabel: "Max",
      accountEmail: "account@example.com",
    },
    "acp-cursor": { status: "expired" },
  };

  const snapshot = normalizeUsage(response, { id: null, name: null });
  assert.equal(snapshot.providers[0]?.message, "Codex is not installed on this machine.");
  assert.deepEqual(snapshot.providers[1], {
    id: "claudeCode",
    name: "Claude Code",
    status: "error",
    accountEmail: "account@example.com",
    planLabel: "Max",
    message: "Provider timed out",
    windows: [],
  });
  assert.equal(providerStatusLabel("not_installed"), "Not installed");
  assert.equal(providerStatusLabel("error"), "Unavailable");
});

test("clamps progress geometry and rejects non-finite values", () => {
  assert.equal(clampPercent(-3), 0);
  assert.equal(clampPercent(45.5), 45.5);
  assert.equal(clampPercent(140), 100);
  assert.throws(() => clampPercent(Number.NaN), /finite/);

  const response = healthyResponse();
  const codex = response.codex;
  if (codex?.status !== "ok") assert.fail("codex fixture must be healthy");
  codex.windows[0]!.usedPercent = Number.POSITIVE_INFINITY;
  assert.throws(
    () => normalizeUsage(response, { id: null, name: null }),
    /finite/,
  );
});

test("formats reset, update, percentage, and cost copy safely", () => {
  assert.equal(formatResetTime(null), "Reset unavailable");
  assert.equal(formatResetTime("not-a-date"), "Reset unavailable");
  assert.match(
    formatResetTime("2026-08-17T00:44:00.000Z", "en-US"),
    /^Resets /,
  );
  assert.equal(formatFetchedAt("bad"), "Updated recently");
  assert.match(formatFetchedAt("2026-08-11T17:00:00.000Z", "en-US"), /^Updated /);
  assert.equal(formatUsedPercent(Number.NaN), "—");
  assert.equal(formatUsedPercent(17.25, "en-US"), "17.3");
  assert.equal(
    formatCost({ usedUsdCents: 125, limitUsdCents: 500 }, "en-US"),
    "$1.25 of $5.00",
  );
});

test("projects five-hour and weekly windows into the compact sidebar copy", () => {
  const provider = normalizeUsage(
    healthyResponse(),
    { id: null, name: null },
  ).providers[0]!;
  const windows = sidebarUsageWindows(provider);

  assert.equal(windows.fiveHour?.label, "Five-hour limit");
  assert.equal(windows.weekly?.label, "Weekly limit");
  assert.equal(sidebarUsageSummary(provider), "120% 5h · 17.3% wk");
  assert.equal(sidebarUsagePrimarySummary(provider), "120%");
});

test("keeps last-known sidebar windows through partial and failed refreshes", () => {
  const previous = normalizeUsage(
    healthyResponse(),
    { id: null, name: null },
  ).providers[0]!;
  const partial = {
    ...previous,
    windows: previous.windows.filter((window) => window.label === "Weekly limit"),
  };
  const failed = { ...partial, status: "error" as const, message: "Rate limited" };

  assert.equal(
    sidebarUsageSummary(mergeLastKnownWindows(partial, previous)),
    "120% 5h · 17.3% wk",
  );
  assert.equal(
    sidebarUsageSummary(mergeLastKnownWindows(failed, previous)),
    "120% 5h · 17.3% wk",
  );
});

test("resolves the thread environment host", async () => {
  const sdk = makeSdk();
  assert.equal(await resolveThreadHostId(sdk, "thr_1"), "host_1");
});

test("falls back when a thread has no environment or lookup fails", async () => {
  const noEnvironment = makeSdk({
    threads: {
      async get() {
        return { environmentId: null };
      },
    },
  });
  assert.equal(await resolveThreadHostId(noEnvironment, "thr_1"), null);

  const missingEnvironment = makeSdk({
    environments: {
      async get() {
        throw new Error("environment missing");
      },
    },
  });
  assert.equal(await resolveThreadHostId(missingEnvironment, "thr_1"), null);
});

test("loads usage for the resolved host and tolerates missing host metadata", async () => {
  const calls: Array<{ hostId?: string } | undefined> = [];
  const sdk = makeSdk({
    hosts: {
      async get() {
        throw new Error("host metadata unavailable");
      },
    },
    system: {
      async usageLimits(args) {
        calls.push(args);
        return healthyResponse();
      },
    },
  });

  const snapshot = await loadUsageSnapshot(
    sdk,
    "thr_1",
    new Date("2026-08-11T17:00:00.000Z"),
  );
  assert.deepEqual(calls, [{ hostId: "host_1" }]);
  assert.deepEqual(snapshot.host, { id: "host_1", name: null });
});

test("omits host override for primary-machine fallback", async () => {
  const calls: Array<{ hostId?: string } | undefined> = [];
  const sdk = makeSdk({
    threads: {
      async get() {
        return { environmentId: null };
      },
    },
    system: {
      async usageLimits(args) {
        calls.push(args);
        return healthyResponse();
      },
    },
  });

  const snapshot = await loadUsageSnapshot(sdk, "thr_1");
  assert.deepEqual(calls, [{}]);
  assert.deepEqual(snapshot.host, { id: null, name: null });
});

test("loads the primary machine directly for the sidebar strip", async () => {
  const calls: Array<{ hostId?: string } | undefined> = [];
  const sdk = makeSdk({
    threads: {
      async get() {
        throw new Error("the primary-machine surface must not resolve a thread");
      },
    },
    system: {
      async usageLimits(args) {
        calls.push(args);
        return healthyResponse();
      },
    },
  });

  const snapshot = await loadUsageSnapshot(sdk, null);
  assert.deepEqual(calls, [{}]);
  assert.deepEqual(snapshot.host, { id: null, name: null });
});

test("propagates thread and request-level usage failures", async () => {
  const threadFailure = makeSdk({
    threads: {
      async get() {
        throw new Error("thread missing");
      },
    },
  });
  await assert.rejects(() => loadUsageSnapshot(threadFailure, "thr_1"), /thread missing/);

  const usageFailure = makeSdk({
    system: {
      async usageLimits() {
        throw new Error("usage unavailable");
      },
    },
  });
  await assert.rejects(() => loadUsageSnapshot(usageFailure, "thr_1"), /usage unavailable/);
});

test("asks bb only for the requested provider and returns only that one", async () => {
  const calls: Array<{ hostId?: string; providerId?: string } | undefined> = [];
  const all = healthyResponse();
  const sdk = makeSdk({
    system: {
      async usageLimits(args) {
        calls.push(args);
        const key = args?.providerId as keyof RawUsageResponse;
        return { [key]: all[key] };
      },
    },
  });

  const snapshots = await Promise.all(
    BB_PROVIDER_IDS.map((providerId) =>
      loadUsageSnapshot(sdk, null, new Date(), undefined, undefined, providerId),
    ),
  );
  assert.deepEqual(calls, [{ providerId: "claude-code" }, { providerId: "codex" }]);
  assert.deepEqual(
    snapshots.map(({ providers }) => providers.map(({ id, status }) => [id, status])),
    [[["claudeCode", "expired"]], [["codex", "ok"]]],
  );
});

test("does not wait for bb when the reading comes from elsewhere", async () => {
  const calls: unknown[] = [];
  const sdk = makeSdk({
    system: {
      async usageLimits(args) {
        calls.push(args);
        return { "claude-code": { status: "expired" } };
      },
    },
  });
  const proxy = {
    baseUrl: "http://proxy.test",
    managementKey: "test-key",
    fetch: (async () => Response.json({ files: [] })) as typeof fetch,
  };
  const antigravity = { tokenFile: "/nonexistent/antigravity-oauth-token" };
  const load = async (providerId: SidebarProviderId) =>
    (await loadUsageSnapshot(sdk, null, new Date(), proxy, antigravity, providerId))
      .providers.map(({ id, source }) => [id, source]);

  assert.deepEqual(await load("codex"), [["codex", "cliproxy:http://proxy.test"]]);
  assert.deepEqual(await load("antigravity"), [["antigravity", "local:antigravity"]]);
  assert.deepEqual(calls, []);
  assert.deepEqual(await load("claudeCode"), [["claudeCode", "cliproxy:http://proxy.test"]]);
  assert.deepEqual(calls, [{ providerId: "claude-code" }]);
});

test("picks the requested provider when an older bb returns all of them", async () => {
  const sdk = makeSdk({
    system: {
      async usageLimits() {
        return {
          codex: { status: "not_installed" },
          claudeCode: { status: "expired" },
          cursor: { status: "unauthenticated" },
        };
      },
    },
  });
  const snapshot = await loadUsageSnapshot(sdk, null, new Date(), undefined, undefined, "claudeCode");
  assert.deepEqual(
    snapshot.providers.map(({ id, status }) => [id, status]),
    [["claudeCode", "expired"]],
  );
});

test("merges one provider without dropping or blanking the other", () => {
  const host = { id: null, name: null };
  const previous = normalizeUsage(healthyResponse(), host);
  const failedCodex = normalizeUsage(
    { codex: { status: "error", message: "Rate limited" } },
    host,
    new Date(),
    "codex",
  );

  const merged = mergeSnapshot(failedCodex, previous);
  assert.deepEqual(
    merged.providers.map(({ id, status }) => [id, status]),
    [["claudeCode", "expired"], ["codex", "error"]],
  );
  assert.equal(sidebarUsageSummary(merged.providers[1]!), "120% 5h · 17.3% wk");
  assert.deepEqual(
    mergeSnapshot(failedCodex, null).providers.map(({ id }) => id),
    ["codex"],
  );
});

interface PendingRequest {
  providerId: SidebarProviderId;
  signal: AbortSignal;
  resolve(): void;
  reject(error: Error): void;
}

function makeLoader() {
  const requests: PendingRequest[] = [];
  const shown: string[] = [];
  const clock = { now: 1_000_000 };
  let changes = 0;
  const loader = createUsageLoader({
    fetchUsage: (providerId, signal) =>
      new Promise<UsageSnapshot>((resolve, reject) => {
        requests.push({
          providerId,
          signal,
          reject,
          resolve: () =>
            resolve(
              normalizeUsage(
                healthyResponse(),
                { id: null, name: null },
                new Date(),
                providerId,
              ),
            ),
        });
      }),
    onUsage: (usage) => shown.push(...usage.providers.map(({ id }) => id)),
    onChange: () => (changes += 1),
    now: () => clock.now,
  });
  return { loader, requests, shown, clock, changes: () => changes };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("asks the server to skip its cache only for a forced refresh", async () => {
  const forced: boolean[] = [];
  const loader = createUsageLoader({
    fetchUsage: async (_providerId, _signal, force) => {
      forced.push(force);
      return normalizeUsage(healthyResponse(), { id: null, name: null });
    },
    onUsage() {},
    onChange() {},
  });
  loader.load(["codex"]);
  await settle();
  loader.load(["codex"], true);
  await settle();
  assert.deepEqual(forced, [false, true]);
});

test("shows a finished provider while the other one hangs", async () => {
  const { loader, requests, shown } = makeLoader();
  loader.load(BB_PROVIDER_IDS);
  assert.deepEqual(requests.map(({ providerId }) => providerId), ["claudeCode", "codex"]);

  requests[1]!.resolve();
  await settle();
  assert.deepEqual(shown, ["codex"]);
  assert.equal(loader.isLoading("codex"), false);
  assert.equal(loader.isLoading("claudeCode"), true);

  // A repeated refresh reuses the hanging request instead of stacking another.
  loader.load(BB_PROVIDER_IDS);
  assert.deepEqual(
    requests.map(({ providerId }) => providerId),
    ["claudeCode", "codex", "codex"],
  );
});

test("keeps errors and staleness per provider and clears them on retry", async () => {
  const { loader, requests, shown, clock } = makeLoader();
  loader.load(BB_PROVIDER_IDS);
  requests[0]!.reject(new Error("offline"));
  requests[1]!.resolve();
  await settle();
  assert.deepEqual(shown, ["codex"]);
  assert.equal(loader.error("claudeCode"), "offline");
  assert.equal(loader.error("codex"), null);
  assert.equal(loader.isStale("claudeCode", 60_000), true);
  assert.equal(loader.isStale("codex", 60_000), false);
  clock.now += 60_001;
  assert.equal(loader.isStale("codex", 60_000), true);

  loader.load(["claudeCode"]);
  assert.equal(loader.error("claudeCode"), null);
  requests[2]!.resolve();
  await settle();
  assert.deepEqual(shown, ["codex", "claudeCode"]);
});

test("aborts requests and ignores late answers after dispose", async () => {
  const { loader, requests, shown, changes } = makeLoader();
  loader.load(BB_PROVIDER_IDS);
  const before = changes();
  loader.dispose();
  assert.ok(requests.every(({ signal }) => signal.aborted));
  requests[0]!.resolve();
  requests[1]!.reject(new Error("aborted"));
  await settle();
  loader.load(BB_PROVIDER_IDS);
  assert.deepEqual(shown, []);
  assert.equal(changes(), before);
  assert.equal(requests.length, 2);
});

test("proxy summary uses the highest reported window and never mixes old local/account readings", () => {
  const local = normalizeUsage(healthyResponse(), { id: null, name: null }).providers[0]!;
  const proxy = {
    ...local, source: "cliproxy:http://proxy", windows: [
      { ...local.windows[0]!, label: "one · Weekly limit", usedPercent: 14, barPercent: 14 },
      { ...local.windows[0]!, label: "two · Weekly limit", usedPercent: 2, barPercent: 2 },
    ],
  };
  assert.equal(sidebarUsagePrimarySummary(proxy), "14%");
  assert.equal(sidebarUsageWindows(proxy).fiveHour, null);
  assert.deepEqual(mergeLastKnownWindows(proxy, local), proxy);
  const failed = { ...proxy, status: "error" as const, windows: [] };
  assert.deepEqual(mergeLastKnownWindows(failed, proxy).windows, []);
  assert.deepEqual(mergeLastKnownWindows({ ...local, windows: [] }, proxy).windows, []);
});
