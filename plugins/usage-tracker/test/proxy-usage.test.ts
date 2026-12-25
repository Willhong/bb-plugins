import assert from "node:assert/strict";
import test from "node:test";
import { loadUsageSnapshot, type UsageSdk } from "../lib/load-usage.ts";

const sdk: UsageSdk = {
  threads: { async get() { return { environmentId: null }; } },
  environments: { async get() { return { hostId: "host_1" }; } },
  hosts: { async get() { return { name: "Mac" }; } },
  system: { async usageLimits() { return {
    codex: { status: "unauthenticated" },
    "claude-code": { status: "ok", accountEmail: "local@example.com", planLabel: "Max", windows: [] },
  }; } },
};
const options = { baseUrl: "http://localhost:18318", managementKey: "test-management-key" };
const now = new Date("2026-10-15T07:00:00Z");

function proxyFetch(failSecond = false): typeof fetch {
  return (async (input, init) => {
    const url = String(input);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-management-key");
    if (url.endsWith("/credentials")) return Response.json({ files: [
      { provider: "codex", name: "one.json", auth_index: "one", email: "one@example.com", id_token: { chatgpt_account_id: "account-one" } },
      { provider: "codex", name: "two.json", auth_index: "two", email: "two@example.com" },
      { provider: "codex", name: "disabled.json", disabled: true },
      { provider: "claude", name: "claude.json" },
    ] });
    assert.ok(url.endsWith("/requests/api-call"));
    const request = JSON.parse(String(init?.body));
    assert.equal(request.url, "https://chatgpt.com/backend-api/wham/usage");
    assert.equal(request.header.Authorization, "Bearer $TOKEN$");
    if (request.authIndex === "one") assert.equal(request.header["Chatgpt-Account-Id"], "account-one");
    if (failSecond && request.authIndex === "two") return Response.json({ status_code: 401, body: "private upstream error" });
    return Response.json({ status_code: 200, body: JSON.stringify({
      plan_type: "pro",
      rate_limit: { primary_window: { used_percent: request.authIndex === "one" ? 14 : 2, limit_window_seconds: 604800, reset_at: 1792651609 } },
      additional_rate_limits: [{ limit_name: "gpt-extra", rate_limit: { primary_window: { used_percent: 6, limit_window_seconds: 18000, reset_after_seconds: 3600 } } }],
      access_token: "must-not-escape",
    }) });
  }) as typeof fetch;
}

test("proxy OAuth accounts replace signed-out local Codex and preserve local Claude", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, { ...options, fetch: proxyFetch() });
  const codex = result.providers[0]!;
  assert.equal(codex.status, "ok");
  assert.equal(codex.source, "cliproxy:http://localhost:18318");
  assert.equal(codex.windows.length, 4);
  assert.equal(codex.accounts?.length, 2);
  assert.deepEqual(codex.accounts?.map((account) => account.accountEmail), ["one@example.com", "two@example.com"]);
  assert.deepEqual(codex.accounts?.map((account) => account.windows[0]!.usedPercent), [14, 2]);
  assert.match(codex.windows[0]!.label, /one@example.com.*Weekly/);
  assert.equal(codex.windows[0]!.usedPercent, 14);
  assert.match(codex.windows[1]!.label, /gpt-extra.*5-hour/);
  assert.equal(codex.windows[1]!.resetsAt, "2026-10-15T08:00:00.000Z");
  assert.equal(result.providers[1]!.accountEmail, "local@example.com");
  assert.doesNotMatch(JSON.stringify(result), /must-not-escape|test-management-key|account-one/);
});

test("one rejected proxy account retains other accounts and reports partial failure", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, { ...options, fetch: proxyFetch(true) });
  assert.equal(result.providers[0]!.status, "error");
  assert.equal(result.providers[0]!.windows.length, 2);
  assert.equal(result.providers[0]!.accounts?.[1]?.status, "error");
  assert.deepEqual(result.providers[0]!.accounts?.[1]?.windows, []);
  assert.match(result.providers[0]!.message!, /two@example.com.*401/);
  assert.doesNotMatch(JSON.stringify(result), /private upstream error/);
});

test("proxy authentication failure does not fall back to local login instructions", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, { ...options, fetch: async () => new Response("secret", { status: 401 }) });
  assert.equal(result.providers[0]!.status, "error");
  assert.match(result.providers[0]!.message!, /Proxy.*401/);
  assert.doesNotMatch(JSON.stringify(result), /codex login|secret/);
});

test("malformed or missing quota is not displayed as zero usage", async () => {
  for (const body of [{}, { rate_limit: { primary_window: { used_percent: "bad", limit_window_seconds: 18000 } } }]) {
    const fetcher = proxyFetch();
    const result = await loadUsageSnapshot(sdk, null, now, { ...options, fetch: async (input, init) =>
      String(input).endsWith("/credentials") ? fetcher(input, init) : Response.json({ status_code: 200, body }) });
    assert.equal(result.providers[0]!.status, "error");
    assert.deepEqual(result.providers[0]!.windows, []);
  }
});

test("disabled proxy uses the original local usage path without requesting proxy credentials", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, {
    baseUrl: "", fetch: async () => { throw new Error("must not call proxy"); },
  });
  assert.equal(result.providers[0]!.status, "unauthenticated");
  assert.equal(result.providers[0]!.source, undefined);
});

test("local usage failure does not hide healthy proxy accounts", async () => {
  const result = await loadUsageSnapshot({ ...sdk, system: { async usageLimits() { throw new Error("local offline"); } } }, null, now, { ...options, fetch: proxyFetch() });
  assert.equal(result.providers[0]!.status, "ok");
  assert.equal(result.providers[1]!.status, "error");
});

test("credentials embedded in an invalid URL are never exposed", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, { ...options, baseUrl: "https://user:private-password@proxy.test" });
  assert.equal(result.providers[0]!.status, "error");
  assert.doesNotMatch(JSON.stringify(result), /private-password/);
});

function claudeProxyFetch(): typeof fetch {
  return (async (input, init) => {
    const url = String(input);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-management-key");
    if (url.endsWith("/credentials")) return Response.json({ files: [
      { provider: "codex", name: "codex.json", auth_index: "cx", email: "c@example.com" },
      { provider: "claude", name: "claude.json", auth_index: "k1", email: "kt@example.com" },
    ] });
    const request = JSON.parse(String(init?.body));
    if (request.url === "https://chatgpt.com/backend-api/wham/usage") {
      return Response.json({ status_code: 200, body: JSON.stringify({
        plan_type: "pro",
        rate_limit: { primary_window: { used_percent: 10, limit_window_seconds: 604800, reset_at: 1792651609 } },
      }) });
    }
    assert.equal(request.url, "https://api.anthropic.com/api/oauth/usage");
    assert.equal(request.header.Authorization, "Bearer $TOKEN$");
    assert.equal(request.header["anthropic-beta"], "oauth-2025-04-20");
    return Response.json({ status_code: 200, body: JSON.stringify({
      subscription_type: "max",
      five_hour: { utilization: 23.5, resets_at: "2026-10-15T09:00:00Z" },
      seven_day: { utilization: 41, resets_at: "2026-10-18T00:00:00Z" },
      limits: [
        { kind: "weekly_scoped", scope: { model: { display_name: "Fable" } }, percent: 12, resets_at: "2026-10-19T00:00:00Z" },
        { kind: "other", scope: { model: { display_name: "Skip" } }, percent: 99 },
      ],
      access_token: "must-not-escape",
    }) });
  }) as typeof fetch;
}

test("proxy Claude accounts replace a signed-out local Claude Code", async () => {
  const signedOut: UsageSdk = { ...sdk, system: { async usageLimits() { return {
    codex: { status: "unauthenticated" },
    "claude-code": { status: "unauthenticated" },
  }; } } };
  const result = await loadUsageSnapshot(signedOut, null, now, { ...options, fetch: claudeProxyFetch() });
  const claude = result.providers[1]!;
  assert.equal(claude.id, "claudeCode");
  assert.equal(claude.status, "ok");
  assert.equal(claude.source, "cliproxy:http://localhost:18318");
  assert.equal(claude.accounts?.[0]?.planLabel, "Max");
  assert.deepEqual(claude.accounts?.[0]?.windows.map((window) => window.label),
    ["Current session", "Weekly limit", "Fable"]);
  assert.equal(claude.windows[0]!.label, "kt@example.com (Max) · Current session");
  assert.equal(claude.windows[0]!.usedPercent, 23.5);
  assert.equal(claude.windows[0]!.resetsAt, "2026-10-15T09:00:00.000Z");
  assert.doesNotMatch(JSON.stringify(result), /must-not-escape|test-management-key/);
});

test("healthy local Claude stays when the proxy has no usable Claude account", async () => {
  const result = await loadUsageSnapshot(sdk, null, now, { ...options, fetch: proxyFetch() });
  assert.equal(result.providers[1]!.status, "ok");
  assert.equal(result.providers[1]!.accountEmail, "local@example.com");
  assert.equal(result.providers[1]!.source, undefined);
});
