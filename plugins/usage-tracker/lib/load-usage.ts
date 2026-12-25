import {
  bbProviderId,
  normalizeUsage,
  type ProviderId,
  type RawUsageResponse,
  type UsageSnapshot,
} from "./usage.ts";
import { loadAntigravityUsage, type AntigravityUsageOptions } from "./antigravity-usage.ts";
import { loadProxyClaudeUsage, loadProxyCodexUsage, type ProxyUsageOptions } from "./proxy-usage.ts";

export interface UsageSdk {
  threads: {
    get(args: { threadId: string }): Promise<{ environmentId: string | null }>;
  };
  environments: {
    get(args: { environmentId: string }): Promise<{ hostId: string }>;
  };
  hosts: {
    get(args: { hostId: string }): Promise<{ name: string }>;
  };
  system: {
    usageLimits(args?: {
      hostId?: string;
      /** bb releases that predate this filter ignore it and return everything. */
      providerId?: string;
    }): Promise<RawUsageResponse>;
  };
}

export async function resolveThreadHostId(
  sdk: Pick<UsageSdk, "threads" | "environments">,
  threadId: string,
): Promise<string | null> {
  const thread = await sdk.threads.get({ threadId });
  if (thread.environmentId === null) return null;

  try {
    const environment = await sdk.environments.get({
      environmentId: thread.environmentId,
    });
    return environment.hostId;
  } catch {
    return null;
  }
}

async function resolveHostName(
  sdk: Pick<UsageSdk, "hosts">,
  hostId: string | null,
): Promise<string | null> {
  if (hostId === null) return null;
  try {
    return (await sdk.hosts.get({ hostId })).name;
  } catch {
    return null;
  }
}

/**
 * bb answers only after every provider it was asked about has answered, so name
 * the one provider you need instead of waiting for all installed providers.
 */
export async function loadUsageSnapshot(
  sdk: UsageSdk,
  threadId: string | null,
  fetchedAt = new Date(),
  proxy?: ProxyUsageOptions,
  antigravity?: AntigravityUsageOptions | false,
  providerId?: ProviderId,
): Promise<UsageSnapshot> {
  const hostId =
    threadId === null ? null : await resolveThreadHostId(sdk, threadId);
  const wants = (id: ProviderId) => providerId === undefined || providerId === id;
  const usesProxy = Boolean(proxy?.baseUrl.trim());
  // These two never show a bb reading, so do not wait for one.
  const skipsLocal = providerId === "antigravity" || (providerId === "codex" && usesProxy);
  const localUsage = async (): Promise<RawUsageResponse> => {
    if (skipsLocal) return {};
    try {
      return await sdk.system.usageLimits({
        ...(hostId === null ? {} : { hostId }),
        ...(providerId === undefined ? {} : { providerId: bbProviderId(providerId) }),
      });
    } catch (error) {
      if (!usesProxy) throw error;
      const unavailable = { status: "error" as const, message: "Local provider usage could not be loaded." };
      return { codex: unavailable, "claude-code": unavailable, "acp-cursor": unavailable };
    }
  };
  const [response, hostName, proxyCodex, proxyClaude, antigravityUsage] = await Promise.all([
    localUsage(),
    resolveHostName(sdk, hostId),
    proxy && usesProxy && wants("codex") ? loadProxyCodexUsage(proxy, fetchedAt) : null,
    proxy && usesProxy && wants("claudeCode") ? loadProxyClaudeUsage(proxy, fetchedAt) : null,
    antigravity && wants("antigravity") ? loadAntigravityUsage(fetchedAt, antigravity) : null,
  ]);

  const snapshot = normalizeUsage(response, { id: hostId, name: hostName }, fetchedAt, providerId);
  if (proxyCodex !== null || proxyClaude !== null) {
    snapshot.providers = snapshot.providers.map((provider) => {
      if (provider.id === "codex" && proxyCodex !== null) return proxyCodex;
      // Keep a healthy local Claude reading when the proxy has no usable Claude account.
      if (provider.id === "claudeCode" && proxyClaude !== null
        && (proxyClaude.accounts?.some((account) => account.status === "ok") || provider.status !== "ok")) {
        return proxyClaude;
      }
      return provider;
    });
  }
  if (antigravityUsage !== null) {
    snapshot.providers.push(antigravityUsage);
  }
  return snapshot;
}
