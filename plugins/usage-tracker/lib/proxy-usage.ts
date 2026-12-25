import { readFile } from "node:fs/promises";
import type { ProviderId, ProviderUsage, UsageAccount, UsageWindow } from "./usage.ts";
import { clampPercent } from "./usage.ts";

export interface ProxyUsageOptions {
  /** Server root URL, including a deployment prefix if needed. Empty disables proxy usage. */
  baseUrl: string;
  managementKey?: string;
  /** Optional server-local JSON file containing managementKey. Never reads OAuth tokens. */
  credentialsFile?: string;
  fetch?: typeof fetch;
}

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as RecordValue : {};
}
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function quotaWindows(payload: RecordValue, identity: string, now: Date): UsageWindow[] {
  const windows: UsageWindow[] = [];
  const append = (limit: unknown, group: string) => {
    const rate = record(limit);
    for (const key of ["primary_window", "secondary_window"]) {
      const window = record(rate[key]);
      const used = number(window.used_percent);
      const duration = number(window.limit_window_seconds);
      if (used === null || duration === null || duration <= 0) continue;
      const label = duration === 18000 ? "5-hour limit"
        : duration === 604800 ? "Weekly limit"
        : `${duration / 3600}-hour limit`;
      const resetAt = number(window.reset_at);
      const resetAfter = number(window.reset_after_seconds);
      const resetMs = resetAt !== null ? resetAt * 1000
        : resetAfter !== null ? now.getTime() + resetAfter * 1000 : null;
      const reset = resetMs === null ? null : new Date(resetMs);
      windows.push({
        label: [identity, group, label].filter(Boolean).join(" · "),
        usedPercent: used,
        barPercent: clampPercent(used),
        resetsAt: reset !== null && Number.isFinite(reset.getTime()) ? reset.toISOString() : null,
        cost: null,
      });
    }
  };
  append(payload.rate_limit, "Codex");
  if (Array.isArray(payload.additional_rate_limits)) {
    for (const raw of payload.additional_rate_limits) {
      const group = record(raw);
      append(group.rate_limit, text(group.limit_name) ?? text(group.metered_feature) ?? "Additional");
    }
  }
  append(payload.code_review_rate_limit, "Code review");
  return windows;
}

/** Anthropic OAuth usage shape: five_hour/seven_day windows plus weekly_scoped per-model limits. */
function claudeQuotaWindows(payload: RecordValue): UsageWindow[] {
  const windows: UsageWindow[] = [];
  const push = (label: string | null, used: number | null, reset: string | null) => {
    if (label === null || used === null) return;
    const date = reset === null ? null : new Date(reset);
    windows.push({
      label,
      usedPercent: used,
      barPercent: clampPercent(used),
      resetsAt: date !== null && Number.isFinite(date.getTime()) ? date.toISOString() : null,
      cost: null,
    });
  };
  const five = record(payload.five_hour);
  push("Current session", number(five.utilization), text(five.resets_at));
  const week = record(payload.seven_day);
  push("Weekly limit", number(week.utilization), text(week.resets_at));
  for (const raw of Array.isArray(payload.limits) ? payload.limits : []) {
    const limit = record(raw);
    if (text(limit.kind) !== "weekly_scoped") continue;
    push(
      text(record(record(limit.scope).model).display_name),
      number(limit.percent),
      text(limit.resets_at),
    );
  }
  return windows;
}

interface ProxyProviderSpec {
  id: ProviderId;
  name: string;
  /** CLIProxyAPI credential provider/type field selecting the accounts to query. */
  providerType: string;
  /** Upstream usage URL the proxy fetches with the stored credential token. */
  usageUrl: string;
  headers(account: RecordValue): Record<string, string>;
  parse(account: RecordValue, payload: RecordValue, now: Date): { planLabel: string | null; windows: UsageWindow[] };
}

const codexSpec: ProxyProviderSpec = {
  id: "codex",
  name: "Codex",
  providerType: "codex",
  usageUrl: "https://chatgpt.com/backend-api/wham/usage",
  headers: (account) => {
    const header: Record<string, string> = {
      Authorization: "Bearer $TOKEN$", "Content-Type": "application/json", "User-Agent": "codex-cli",
    };
    const accountId = text(record(account.id_token).chatgpt_account_id);
    if (accountId) header["Chatgpt-Account-Id"] = accountId;
    return header;
  },
  parse: (account, payload, now) => ({
    planLabel: text(payload.plan_type) ?? text(record(account.id_token).plan_type),
    windows: quotaWindows(payload, "", now),
  }),
};

const claudeSpec: ProxyProviderSpec = {
  id: "claudeCode",
  name: "Claude Code",
  providerType: "claude",
  usageUrl: "https://api.anthropic.com/api/oauth/usage",
  headers: () => ({
    Authorization: "Bearer $TOKEN$",
    "Content-Type": "application/json",
    Accept: "application/json",
    "anthropic-beta": "oauth-2025-04-20",
  }),
  parse: (account, payload, _now) => {
    const subscription = text(payload.subscription_type)
      ?? text(record(account.credentials).subscription_type);
    return {
      planLabel: subscription === null ? null
        : subscription.charAt(0).toUpperCase() + subscription.slice(1),
      windows: claudeQuotaWindows(payload),
    };
  },
};

/** All provider credentials stay in CLIProxyAPI; api-call substitutes $TOKEN$ there. */
async function loadProxyUsage(
  options: ProxyUsageOptions,
  now: Date,
  spec: ProxyProviderSpec,
): Promise<ProviderUsage> {
  const base = options.baseUrl.trim().replace(/\/+$/, "");
  const provider: ProviderUsage = {
    id: spec.id, name: spec.name, status: "error", accountEmail: null,
    planLabel: "OAuth proxy", message: null, windows: [], accounts: [], source: "cliproxy:",
  };
  try {
    const url = new URL(base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("invalid proxy URL");
    }
    provider.source = `cliproxy:${base}`;
    let managementKey = options.managementKey?.trim();
    if (!managementKey && options.credentialsFile?.trim()) {
      try {
        managementKey = text(record(JSON.parse(await readFile(options.credentialsFile.trim(), "utf8"))).managementKey) ?? undefined;
      } catch {
        provider.message = "Proxy management credentials file could not be read.";
        return provider;
      }
    }
    if (!managementKey) {
      provider.message = "Set the proxy management key or credentials file in Usage Tracker settings.";
      return provider;
    }
    const fetcher = options.fetch ?? fetch;
    const request = async (path: string, body?: unknown): Promise<RecordValue> => {
      const response = await fetcher(`${base}/v8/management${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${managementKey}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`Proxy management HTTP ${response.status}.`);
      return record(await response.json());
    };
    const credentials = await request("/credentials");
    if (!Array.isArray(credentials.files)) throw new Error("Invalid proxy account list.");
    const accounts = credentials.files.map(record).filter((file) =>
      (file.provider ?? file.type) === spec.providerType && file.disabled !== true,
    );
    if (accounts.length === 0) {
      provider.message = `No enabled ${spec.name} OAuth accounts in the proxy.`;
      return provider;
    }
    // Bound upstream concurrency; the sidebar may be open in several BB windows.
    const errors: string[] = [];
    provider.accounts = [];
    for (let start = 0; start < accounts.length; start += 4) {
      const observations = await Promise.all(accounts.slice(start, start + 4).map(async (account) => {
        const identity = text(account.email) ?? text(account.name) ?? `${spec.name} account`;
        const authIndex = text(account.auth_index);
        const observation: UsageAccount = {
          id: authIndex ?? text(account.name) ?? identity,
          name: identity,
          accountEmail: text(account.email),
          planLabel: spec.id === "codex" ? text(record(account.id_token).plan_type) : null,
          status: "error", message: null, windows: [],
        };
        if (!authIndex) {
          observation.message = "Missing proxy account index.";
          return observation;
        }
        try {
          const result = await request("/requests/api-call", {
            authIndex, method: "GET", url: spec.usageUrl, header: spec.headers(account),
          });
          const status = number(result.status_code);
          if (status === null || status < 200 || status >= 300) {
            observation.message = `Usage HTTP ${status ?? "unknown"}.`;
            return observation;
          }
          const payload = record(typeof result.body === "string" ? JSON.parse(result.body) : result.body);
          const parsed = spec.parse(account, payload, now);
          observation.planLabel = parsed.planLabel ?? observation.planLabel;
          observation.windows = parsed.windows;
          observation.status = observation.windows.length ? "ok" : "error";
          observation.message = observation.windows.length ? null : "No valid quota windows reported.";
          return observation;
        } catch {
          observation.message = "Proxy usage request failed.";
          return observation;
        }
      }));
      for (const observation of observations) {
        provider.accounts.push(observation);
        const identity = observation.planLabel ? `${observation.name} (${observation.planLabel})` : observation.name;
        provider.windows.push(...observation.windows.map((window) => ({
          ...window, label: `${identity} · ${window.label}`,
        })));
        if (observation.message) errors.push(`${observation.name}: ${observation.message}`);
      }
    }
    provider.planLabel = `OAuth proxy · ${accounts.length} account${accounts.length === 1 ? "" : "s"}`;
    provider.status = errors.length ? "error" : "ok";
    provider.message = [
      "Select an account to display its usage in the footer. This does not change proxy conversation routing.",
      ...errors,
    ].join(" ");
    return provider;
  } catch (error) {
    // Never return upstream bodies, file contents, bearer tokens, or raw network errors.
    provider.message = error instanceof Error && /^Proxy management HTTP \d+\.$/.test(error.message)
      ? error.message : "Proxy usage could not be loaded. Check the URL and management credentials.";
    return provider;
  }
}

export function loadProxyCodexUsage(options: ProxyUsageOptions, now: Date): Promise<ProviderUsage> {
  return loadProxyUsage(options, now, codexSpec);
}

export function loadProxyClaudeUsage(options: ProxyUsageOptions, now: Date): Promise<ProviderUsage> {
  return loadProxyUsage(options, now, claudeSpec);
}
