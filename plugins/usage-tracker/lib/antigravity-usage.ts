import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { clampPercent, type ProviderUsage, type UsageWindow } from "./usage.ts";

const execFileAsync = promisify(execFile);

const DEFAULT_TOKEN_FILE = join(
  homedir(),
  ".gemini",
  "antigravity-cli",
  "antigravity-oauth-token",
);
const CLOUDCODE_BASE = "https://daily-cloudcode-pa.googleapis.com/v1internal";
const USER_AGENT = "antigravity/1.5.20 darwin/arm64";
const EXPIRY_BUFFER_MS = 60_000;
const KEYCHAIN_SERVICE = "gemini";
const KEYCHAIN_ACCOUNTS = ["antigravity", "antigravity-acp"] as const;
const GO_KEYRING_BASE64_PREFIX = "go-keyring-base64:";

export interface AntigravityUsageOptions {
  tokenFile?: string;
  fetch?: typeof fetch;
  refreshAuth?: () => Promise<void>;
  readKeychainRaw?: () => Promise<string | null>;
}

type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

interface StoredOAuthToken {
  accessToken: string;
  expiryMs: number | null;
  email: string | null;
}

export function parseStoredOAuthToken(raw: string): StoredOAuthToken | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const decoded = trimmed.startsWith(GO_KEYRING_BASE64_PREFIX)
    ? Buffer.from(trimmed.slice(GO_KEYRING_BASE64_PREFIX.length), "base64").toString("utf8")
    : trimmed;
  const parsed = record(JSON.parse(decoded));
  const token = record(parsed.token);
  const accessToken = text(token.access_token);
  if (accessToken === null) return null;
  const expiryText = text(token.expiry);
  const expiryDate = expiryText === null ? null : new Date(expiryText);
  const expiryMs =
    expiryDate !== null && Number.isFinite(expiryDate.getTime())
      ? expiryDate.getTime()
      : null;
  return {
    accessToken,
    expiryMs,
    email: text(parsed.id_token_email),
  };
}

async function readTokenFile(tokenFile: string): Promise<StoredOAuthToken | null> {
  let raw: string;
  try {
    raw = await readFile(tokenFile, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
  return parseStoredOAuthToken(raw);
}

async function defaultReadKeychainRaw(): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  for (const account of KEYCHAIN_ACCOUNTS) {
    try {
      const { stdout } = await execFileAsync(
        "security",
        ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"],
        { timeout: 5_000 },
      );
      const value = stdout.trim();
      if (value) return value;
    } catch {
      // Try next keychain account or fall through when absent.
    }
  }
  return null;
}

async function defaultRefreshAuth(): Promise<void> {
  await execFileAsync("agy", ["models"], { timeout: 15_000 });
}

function classifyModelFamily(modelId: string): string | null {
  const lower = modelId.toLowerCase();
  if (lower.startsWith("tab_")) return null;
  if (lower.startsWith("gemini-")) return "Gemini";
  if (lower.startsWith("claude-")) return "Claude";
  if (lower.startsWith("gpt-")) return "GPT";
  return null;
}

const FAMILY_ORDER: Readonly<Record<string, number>> = {
  Gemini: 0,
  Claude: 1,
  "Claude / GPT": 1,
  GPT: 2,
};

function formatSummaryGroupName(displayName: string): string {
  const trimmed = displayName.trim();
  if (/^claude\s+and\s+gpt\b/i.test(trimmed)) return "Claude / GPT";
  return trimmed.replace(/\s+models$/i, "").trim() || trimmed;
}

function summaryGroupCoveredFamilies(displayName: string, description: string | null): Set<string> {
  const combined = `${displayName} ${description ?? ""}`.toLowerCase();
  const covered = new Set<string>();
  if (combined.includes("gemini")) covered.add("Gemini");
  if (combined.includes("claude")) covered.add("Claude");
  if (combined.includes("gpt")) covered.add("GPT");
  return covered;
}

function classifyBucketWindow(bucket: RecordValue): "5h" | "weekly" | null {
  const windowKind = (text(bucket.window) ?? text(bucket.bucketId) ?? text(bucket.displayName) ?? "").toLowerCase();
  if (windowKind.includes("week") || windowKind.includes("7d") || windowKind.includes("7-day")) {
    return "weekly";
  }
  if (windowKind.includes("5h") || windowKind.includes("five") || windowKind.includes("5-hour")) {
    return "5h";
  }
  return null;
}

// Per-model quotaInfo carries no window name. Antigravity unified its limits
// on weekly quotas (observed live 2026-12-04), so every model quota is shown
// as that family's weekly limit. How far away the reset is says nothing about
// the window: a weekly limit near its reset looks like a 5-hour one, and
// dropping those hid Gemini entirely (2026-12-07). An untouched quota
// (remainingFraction 1) reports a rolling placeholder reset (now + 5h), which
// is not a real reset time.
const PLACEHOLDER_RESET_MAX_MS = 5 * 60 * 60 * 1000 + 15 * 60 * 1000;

export function parseAntigravityQuotaWindows(
  payload: RecordValue,
  summaryPayload?: RecordValue | null,
  now: Date = new Date(),
): UsageWindow[] {
  const models = record(payload.models);
  const byFamily = new Map<string, UsageWindow>();

  for (const [modelId, rawModel] of Object.entries(models)) {
    const model = record(rawModel);
    const quotaInfo = record(model.quotaInfo);
    const remainingFraction = finiteNumber(quotaInfo.remainingFraction);
    const resetTime = text(quotaInfo.resetTime);
    if (remainingFraction === null || resetTime === null) continue;

    const family = classifyModelFamily(modelId);
    if (family === null) continue;

    const usedPercent = Math.round(clampPercent((1 - remainingFraction) * 100) * 10) / 10;
    const resetDate = new Date(resetTime);
    const resetMs = Number.isFinite(resetDate.getTime()) ? resetDate.getTime() : null;
    const placeholderReset =
      remainingFraction >= 1 &&
      resetMs !== null &&
      resetMs - now.getTime() <= PLACEHOLDER_RESET_MAX_MS;
    const resetsAt = resetMs === null || placeholderReset ? null : resetDate.toISOString();

    const existing = byFamily.get(family);
    if (existing === undefined || usedPercent > existing.usedPercent) {
      byFamily.set(family, {
        label: `${family} · Weekly`,
        usedPercent,
        barPercent: clampPercent(usedPercent),
        resetsAt,
        cost: null,
      });
    }
  }

  const coveredFamilies = new Set<string>();
  const summaryWindows: Array<{ groupOrder: number; window: UsageWindow }> = [];
  const groups = Array.isArray(summaryPayload?.groups) ? summaryPayload.groups : [];

  for (const rawGroup of groups) {
    const group = record(rawGroup);
    const rawDisplayName = text(group.displayName);
    const buckets = Array.isArray(group.buckets) ? group.buckets : [];
    if (rawDisplayName === null || buckets.length === 0) continue;

    const groupName = formatSummaryGroupName(rawDisplayName);
    const families = summaryGroupCoveredFamilies(rawDisplayName, text(group.description));

    let addedForGroup = false;
    for (const rawBucket of buckets) {
      const bucket = record(rawBucket);
      const remainingFraction = finiteNumber(bucket.remainingFraction);
      // Skip the retired 5-hour buckets; only weekly limits count now.
      if (remainingFraction === null || classifyBucketWindow(bucket) !== "weekly") continue;

      const usedPercent = Math.round(clampPercent((1 - remainingFraction) * 100) * 10) / 10;
      const resetText = text(bucket.resetTime);
      const resetDate = resetText === null ? null : new Date(resetText);
      const resetsAt =
        resetDate !== null && Number.isFinite(resetDate.getTime())
          ? resetDate.toISOString()
          : null;

      summaryWindows.push({
        groupOrder: FAMILY_ORDER[groupName] ?? 50,
        window: {
          label: `${groupName} · Weekly`,
          usedPercent,
          barPercent: clampPercent(usedPercent),
          resetsAt,
          cost: null,
        },
      });
      addedForGroup = true;
    }

    if (addedForGroup) {
      for (const family of families) coveredFamilies.add(family);
    }
  }

  const combined: Array<{ groupOrder: number; window: UsageWindow }> = [
    ...summaryWindows,
  ];
  for (const [family, window] of byFamily.entries()) {
    if (coveredFamilies.has(family)) continue;
    combined.push({
      groupOrder: FAMILY_ORDER[family] ?? 99,
      window,
    });
  }

  return combined
    .sort((a, b) => a.groupOrder - b.groupOrder)
    .map((entry) => entry.window);
}

async function callCloudCode(
  fetcher: typeof fetch,
  endpoint: string,
  accessToken: string,
  body: unknown,
): Promise<{ status: number; data: RecordValue }> {
  const response = await fetcher(`${CLOUDCODE_BASE}:${endpoint}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
  });
  if (!response.ok) {
    return { status: response.status, data: {} };
  }
  return { status: response.status, data: record(await response.json()) };
}

export async function loadAntigravityUsage(
  now = new Date(),
  options: AntigravityUsageOptions = {},
): Promise<ProviderUsage> {
  const tokenFile = options.tokenFile ?? DEFAULT_TOKEN_FILE;
  const fetcher = options.fetch ?? fetch;
  const refreshAuth = options.refreshAuth ?? defaultRefreshAuth;
  const readKeychainRaw =
    options.readKeychainRaw ??
    (options.tokenFile === undefined ? defaultReadKeychainRaw : undefined);

  const readStoredToken = async (): Promise<StoredOAuthToken | null> => {
    const fileToken = await readTokenFile(tokenFile);
    if (fileToken !== null) return fileToken;
    if (readKeychainRaw === undefined) return null;
    const rawKeychain = await readKeychainRaw();
    if (rawKeychain === null) return null;
    return parseStoredOAuthToken(rawKeychain);
  };

  const baseProvider: ProviderUsage = {
    id: "antigravity",
    name: "Antigravity",
    source: "local:antigravity",
    status: "error",
    accountEmail: null,
    planLabel: null,
    message: null,
    windows: [],
  };

  let token: StoredOAuthToken | null;
  try {
    token = await readStoredToken();
  } catch {
    return {
      ...baseProvider,
      message: "Antigravity credentials could not be read.",
    };
  }

  if (token === null) {
    return {
      ...baseProvider,
      status: "unauthenticated",
      message: "Sign in with `agy`, then refresh usage.",
    };
  }

  let refreshed = false;
  if (
    token.expiryMs !== null &&
    token.expiryMs <= now.getTime() + EXPIRY_BUFFER_MS
  ) {
    try {
      await refreshAuth();
      refreshed = true;
      token = await readStoredToken();
    } catch {
      // Fall through and try the current token or report expired.
    }
    if (token === null) {
      return {
        ...baseProvider,
        status: "expired",
        message: "The Antigravity session expired. Run `agy`, then refresh usage.",
      };
    }
  }

  type FetchQuotaResult =
    | { ok: true; planLabel: string | null; windows: UsageWindow[] }
    | { ok: false; authError: boolean; status: number };

  const fetchQuota = async (currentToken: StoredOAuthToken): Promise<FetchQuotaResult> => {
    const codeAssist = await callCloudCode(
      fetcher,
      "loadCodeAssist",
      currentToken.accessToken,
      {
        metadata: {
          ideType: "ANTIGRAVITY",
          platform: "PLATFORM_UNSPECIFIED",
          pluginType: "GEMINI",
        },
      },
    );
    if (codeAssist.status === 401 || codeAssist.status === 403) {
      return { ok: false, authError: true, status: codeAssist.status };
    }
    if (codeAssist.status < 200 || codeAssist.status >= 300) {
      return { ok: false, authError: false, status: codeAssist.status };
    }

    const projectRaw = codeAssist.data.cloudaicompanionProject;
    const project =
      typeof projectRaw === "string"
        ? text(projectRaw)
        : text(record(projectRaw).id);
    const planLabel =
      text(record(codeAssist.data.paidTier).name) ??
      text(record(codeAssist.data.currentTier).name);

    const [modelsResult, summaryResult] = await Promise.all([
      callCloudCode(
        fetcher,
        "fetchAvailableModels",
        currentToken.accessToken,
        project ? { project } : {},
      ),
      callCloudCode(
        fetcher,
        "retrieveUserQuotaSummary",
        currentToken.accessToken,
        project ? { project } : {},
      ).catch(() => ({ status: 0, data: {} as RecordValue })),
    ]);
    if (modelsResult.status === 401 || modelsResult.status === 403) {
      return { ok: false, authError: true, status: modelsResult.status };
    }
    if (modelsResult.status < 200 || modelsResult.status >= 300) {
      return { ok: false, authError: false, status: modelsResult.status };
    }

    const summaryData =
      summaryResult.status >= 200 && summaryResult.status < 300
        ? summaryResult.data
        : null;

    return {
      ok: true,
      planLabel,
      windows: parseAntigravityQuotaWindows(modelsResult.data, summaryData, now),
    };
  };

  try {
    let result = await fetchQuota(token);
    if (!result.ok && result.authError && !refreshed) {
      try {
        await refreshAuth();
        const nextToken = await readStoredToken();
        if (nextToken !== null) {
          token = nextToken;
          result = await fetchQuota(token);
        }
      } catch {
        // Keep the original auth error.
      }
    }

    if (!result.ok) {
      if (result.authError) {
        return {
          ...baseProvider,
          accountEmail: token.email,
          status: "expired",
          message: "The Antigravity session expired. Run `agy`, then refresh usage.",
        };
      }
      return {
        ...baseProvider,
        accountEmail: token.email,
        message: `Antigravity usage HTTP ${result.status}.`,
      };
    }

    if (result.windows.length === 0) {
      return {
        ...baseProvider,
        accountEmail: token.email,
        planLabel: result.planLabel,
        message: "No Antigravity quota windows reported.",
      };
    }

    return {
      ...baseProvider,
      status: "ok",
      accountEmail: token.email,
      planLabel: result.planLabel,
      message: null,
      windows: result.windows,
    };
  } catch {
    return {
      ...baseProvider,
      accountEmail: token.email,
      message: "Antigravity usage could not be loaded.",
    };
  }
}
