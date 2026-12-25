import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  loadAntigravityUsage,
  parseAntigravityQuotaWindows,
} from "../lib/antigravity-usage.ts";
import {
  groupedLimitRows,
  mergeLastKnownWindows,
  primaryUsageWindow,
  sidebarUsageCompactSummary,
  sidebarUsagePrimarySummary,
  sidebarUsageSummary,
} from "../lib/sidebar-usage.ts";

test("groups Antigravity models by family, skips internal tab models, and ignores untouched placeholder resets", () => {
  const windows = parseAntigravityQuotaWindows({
    models: {
      "gemini-3-flash": {
        displayName: "Gemini 3 Flash",
        quotaInfo: { remainingFraction: 0.9418, resetTime: "2026-12-08T13:53:51Z" },
      },
      "gemini-3.8-flash-tiered": {
        quotaInfo: { remainingFraction: 0.88, resetTime: "2026-12-08T13:53:51Z" },
      },
      "claude-opus-5-5-medium": {
        displayName: "Claude Opus 5.5 (Medium)",
        quotaInfo: { remainingFraction: 1, resetTime: "2026-12-08T14:09:06Z" },
      },
      "gpt-oss-120b-medium": {
        displayName: "GPT-OSS 120B (Medium)",
        quotaInfo: { remainingFraction: 0.75, resetTime: "2026-12-08T14:09:06Z" },
      },
      "gpt-oss-120b-rolling": {
        quotaInfo: { remainingFraction: 1, resetTime: "2026-11-30T14:09:06Z" },
      },
      tab_flash_lite_preview: {
        quotaInfo: { remainingFraction: 1 },
      },
    },
  }, null, new Date("2026-11-30T10:00:00Z"));

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
    [
      { label: "Gemini · Weekly", usedPercent: 12, resetsAt: "2026-12-08T13:53:51.000Z" },
      { label: "Claude · Weekly", usedPercent: 0, resetsAt: "2026-12-08T14:09:06.000Z" },
      { label: "GPT · Weekly", usedPercent: 25, resetsAt: "2026-12-08T14:09:06.000Z" },
    ],
  );
});

test("combines fetchAvailableModels with retrieveUserQuotaSummary into weekly windows", () => {
  const windows = parseAntigravityQuotaWindows(
    {
      models: {
        "gemini-3-flash": {
          quotaInfo: { remainingFraction: 0.824, resetTime: "2026-12-05T13:53:51Z" },
        },
        "claude-opus-5-5-medium": {
          quotaInfo: { remainingFraction: 0.7, resetTime: "2026-11-30T16:25:00Z" },
        },
        "gpt-oss-120b-medium": {
          quotaInfo: { remainingFraction: 0.7, resetTime: "2026-11-30T16:25:00Z" },
        },
      },
    },
    {
      groups: [
        {
          displayName: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, GPT-OSS 120B",
          buckets: [
            {
              bucketId: "3p-weekly",
              displayName: "Weekly Limit Remaining",
              window: "weekly",
              remainingFraction: 0.88,
            },
            {
              bucketId: "3p-5h",
              displayName: "Five Hour Limit Remaining",
              window: "5h",
              remainingFraction: 0.7,
            },
          ],
        },
      ],
    },
    new Date("2026-11-30T12:00:00Z"),
  );

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
    [
      { label: "Gemini · Weekly", usedPercent: 17.6, resetsAt: "2026-12-05T13:53:51.000Z" },
      { label: "Claude / GPT · Weekly", usedPercent: 12, resetsAt: null },
    ],
  );
});

test("drops the rolling 5-hour model reset and keeps weekly windows", () => {
  // Shape observed from the live API on 2026-12-04: Gemini models carry a
  // multi-day reset while Claude models still carry the retired rolling
  // 5-hour reset, which must no longer surface as a limit.
  const windows = parseAntigravityQuotaWindows(
    {
      models: {
        "gemini-3-flash": {
          quotaInfo: { remainingFraction: 0.13937604, resetTime: "2026-12-08T07:01:17Z" },
        },
        "claude-opus-5-5-high": {
          quotaInfo: { remainingFraction: 1, resetTime: "2026-12-04T13:24:25Z" },
        },
      },
    },
    {
      groups: [
        {
          displayName: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            {
              bucketId: "3p-weekly",
              window: "weekly",
              resetTime: "2026-12-07T11:32:34Z",
              remainingFraction: 0.78368306,
            },
            { bucketId: "3p-5h", window: "5h", remainingFraction: 1 },
          ],
        },
      ],
    },
    new Date("2026-12-04T08:24:25Z"),
  );

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
    [
      { label: "Gemini · Weekly", usedPercent: 86.1, resetsAt: "2026-12-08T07:01:17.000Z" },
      { label: "Claude / GPT · Weekly", usedPercent: 21.6, resetsAt: "2026-12-07T11:32:34.000Z" },
    ],
  );
});

test("keeps a weekly quota that resets within a few hours", () => {
  // Shape observed from the live API on 2026-12-07: Gemini models were 13%
  // used with a reset 3 hours away, and dropping near resets hid Gemini.
  const windows = parseAntigravityQuotaWindows(
    {
      models: {
        "gemini-3-flash": {
          quotaInfo: { remainingFraction: 0.8692856, resetTime: "2026-12-07T14:27:03Z" },
        },
        "claude-opus-5-5-high": {
          quotaInfo: { remainingFraction: 1, resetTime: "2026-12-07T16:35:17Z" },
        },
      },
    },
    {
      groups: [
        {
          displayName: "Claude and GPT models",
          description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          buckets: [
            { bucketId: "3p-weekly", window: "weekly", remainingFraction: 1 },
            { bucketId: "3p-5h", window: "5h", remainingFraction: 1 },
          ],
        },
      ],
    },
    new Date("2026-12-07T11:35:17Z"),
  );

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
    [
      { label: "Gemini · Weekly", usedPercent: 13.1, resetsAt: "2026-12-07T14:27:03.000Z" },
      { label: "Claude / GPT · Weekly", usedPercent: 0, resetsAt: null },
    ],
  );
});

test("shows an untouched family with a placeholder reset as 0% without a reset time", () => {
  const windows = parseAntigravityQuotaWindows(
    {
      models: {
        "gemini-3-flash": {
          quotaInfo: { remainingFraction: 1, resetTime: "2026-12-07T16:35:17Z" },
        },
      },
    },
    null,
    new Date("2026-12-07T11:35:17Z"),
  );

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt })),
    [{ label: "Gemini · Weekly", usedPercent: 0, resetsAt: null }],
  );
});

test("ignores a retired 5-hour bucket and keeps the model-derived weekly window", () => {
  const windows = parseAntigravityQuotaWindows(
    {
      models: {
        "gemini-3-flash": {
          quotaInfo: { remainingFraction: 0.5, resetTime: "2026-12-08T07:01:17Z" },
        },
      },
    },
    {
      groups: [
        {
          displayName: "Gemini models",
          buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.9 }],
        },
      ],
    },
    new Date("2026-12-04T08:24:25Z"),
  );

  assert.deepEqual(
    windows.map((w) => ({ label: w.label, resetsAt: w.resetsAt })),
    [{ label: "Gemini · Weekly", resetsAt: "2026-12-08T07:01:17.000Z" }],
  );
});

test("loads Antigravity usage from local OAuth token and formats sidebar summary", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agy-usage-"));
  const tokenFile = join(dir, "antigravity-oauth-token");
  try {
    await writeFile(
      tokenFile,
      JSON.stringify({
        token: {
          access_token: "ya29.test-token",
          expiry: "2026-11-30T19:00:00+09:00",
        },
        auth_method: "consumer",
        id_token_email: "user@example.com",
      }),
    );

    const calls: string[] = [];
    const fetcher = (async (url: string | URL | Request) => {
      const target = String(url);
      calls.push(target);
      if (target.endsWith(":loadCodeAssist")) {
        return new Response(
          JSON.stringify({
            cloudaicompanionProject: "aicode-consumers",
            paidTier: { name: "Google AI Pro" },
          }),
          { status: 200 },
        );
      }
      if (target.endsWith(":fetchAvailableModels")) {
        return new Response(
          JSON.stringify({
            models: {
              "gemini-3-flash": {
                quotaInfo: { remainingFraction: 0.942, resetTime: "2026-12-05T13:53:51Z" },
              },
              "claude-opus-5-5-medium": {
                quotaInfo: { remainingFraction: 1, resetTime: "2026-11-30T14:09:06Z" },
              },
            },
          }),
          { status: 200 },
        );
      }
      if (target.endsWith(":retrieveUserQuotaSummary")) {
        return new Response(
          JSON.stringify({
            groups: [
              {
                displayName: "Claude and GPT models",
                description: "Models within this group: Claude Opus 5.5, GPT-OSS 120B",
                buckets: [
                  { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0.9 },
                  { bucketId: "3p-5h", window: "5h", remainingFraction: 1 },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const usage = await loadAntigravityUsage(new Date("2026-11-30T18:00:00+09:00"), {
      tokenFile,
      fetch: fetcher,
      refreshAuth: async () => {
        throw new Error("should not refresh valid token");
      },
    });

    assert.equal(calls.length, 3);
    assert.equal(usage.status, "ok");
    assert.equal(usage.accountEmail, "user@example.com");
    assert.equal(usage.planLabel, "Google AI Pro");
    assert.equal(primaryUsageWindow(usage)?.label, "Claude / GPT · Weekly");
    assert.equal(sidebarUsagePrimarySummary(usage), "10%");
    assert.equal(sidebarUsageSummary(usage), "10% wk");

    const failed = { ...usage, status: "error" as const, windows: [] };
    // The error state keeps the last-known weekly window (the highest one).
    assert.equal(mergeLastKnownWindows(failed, usage).windows.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("refreshes expiring Antigravity token via refreshAuth before calling API", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agy-refresh-"));
  const tokenFile = join(dir, "antigravity-oauth-token");
  try {
    await writeFile(
      tokenFile,
      JSON.stringify({
        token: {
          access_token: "ya29.expired",
          expiry: "2026-11-30T18:00:30+09:00",
        },
        id_token_email: "user@example.com",
      }),
    );

    let refreshedCount = 0;
    const seenTokens: string[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seenTokens.push(headers.get("Authorization") ?? "");
      if (String(url).endsWith(":loadCodeAssist")) {
        return new Response(JSON.stringify({ cloudaicompanionProject: "aicode-consumers" }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          models: {
            "gemini-3-flash": {
              quotaInfo: { remainingFraction: 0.5, resetTime: "2026-12-05T13:53:51Z" },
            },
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const usage = await loadAntigravityUsage(new Date("2026-11-30T18:00:00+09:00"), {
      tokenFile,
      fetch: fetcher,
      refreshAuth: async () => {
        refreshedCount += 1;
        await writeFile(
          tokenFile,
          JSON.stringify({
            token: {
              access_token: "ya29.fresh",
              expiry: "2026-11-30T19:00:00+09:00",
            },
            id_token_email: "user@example.com",
          }),
        );
      },
    });

    assert.equal(refreshedCount, 1);
    assert.deepEqual(seenTokens, ["Bearer ya29.fresh", "Bearer ya29.fresh", "Bearer ya29.fresh"]);
    assert.equal(usage.status, "ok");
    assert.equal(usage.windows[0]?.usedPercent, 50);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("reports unauthenticated when Antigravity token file is missing", async () => {
  const usage = await loadAntigravityUsage(new Date(), {
    tokenFile: "/nonexistent/antigravity-oauth-token",
  });
  assert.equal(usage.status, "unauthenticated");
  assert.match(usage.message ?? "", /agy/);
});

test("falls back to go-keyring-base64 keychain token when token file is missing", async () => {
  const encoded =
    "go-keyring-base64:" +
    Buffer.from(
      JSON.stringify({
        token: {
          access_token: "ya29.keychain-token",
          expiry: "2026-11-30T19:00:00+09:00",
        },
        auth_method: "consumer",
        id_token_email: "keychain@example.com",
      }),
      "utf8",
    ).toString("base64");

  const seenTokens: string[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seenTokens.push(headers.get("Authorization") ?? "");
    if (String(url).endsWith(":loadCodeAssist")) {
      return new Response(
        JSON.stringify({
          cloudaicompanionProject: "aicode-consumers",
          paidTier: { name: "Google AI Pro" },
        }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        models: {
          "gemini-3-flash": {
            quotaInfo: { remainingFraction: 0.886, resetTime: "2026-12-05T13:53:51Z" },
          },
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const usage = await loadAntigravityUsage(new Date("2026-11-30T18:00:00+09:00"), {
    tokenFile: "/nonexistent/antigravity-oauth-token",
    readKeychainRaw: async () => encoded,
    fetch: fetcher,
    refreshAuth: async () => {
      throw new Error("should not refresh valid keychain token");
    },
  });

  assert.equal(usage.status, "ok");
  assert.equal(usage.accountEmail, "keychain@example.com");
  assert.equal(usage.planLabel, "Google AI Pro");
  assert.equal(usage.windows[0]?.usedPercent, 11.4);
  assert.deepEqual(seenTokens, ["Bearer ya29.keychain-token", "Bearer ya29.keychain-token", "Bearer ya29.keychain-token"]);
});

test("details list only the rows Antigravity reports, without 5-hour placeholders", () => {
  const window = (label: string, usedPercent: number) => ({
    label, usedPercent, barPercent: usedPercent, resetsAt: null, cost: null,
  });
  const rows = groupedLimitRows([
    window("Gemini · Weekly", 86.1),
    window("Claude / GPT · Weekly", 21.6),
  ]);
  assert.deepEqual(
    rows.map((row) => [row.label, row.window?.usedPercent ?? null]),
    [
      ["Gemini · Weekly", 86.1],
      ["Claude / GPT · Weekly", 21.6],
    ],
  );
});

test("footer strip reading rounds to a whole percent so it fits the narrow cell", () => {
  const provider = {
    id: "antigravity" as const,
    name: "Antigravity",
    source: "local:antigravity",
    status: "ok" as const,
    accountEmail: null,
    planLabel: null,
    message: null,
    windows: [
      { label: "Gemini · Weekly", usedPercent: 13.1, barPercent: 13.1, resetsAt: null, cost: null },
      { label: "Claude / GPT · Weekly", usedPercent: 0, barPercent: 0, resetsAt: null, cost: null },
    ],
  };
  assert.equal(sidebarUsagePrimarySummary(provider), "13.1%");
  assert.equal(sidebarUsageCompactSummary(provider), "13%");
  assert.equal(sidebarUsageCompactSummary({ ...provider, windows: [] }), "—%");
});
