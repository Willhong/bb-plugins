import {
  bbProviderId,
  normalizeUsage,
  type ProviderId,
  type RawUsageResponse,
  type UsageSnapshot,
} from "./usage.ts";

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
  providerId?: ProviderId,
): Promise<UsageSnapshot> {
  const hostId =
    threadId === null ? null : await resolveThreadHostId(sdk, threadId);
  const [response, hostName] = await Promise.all([
    sdk.system.usageLimits({
      ...(hostId === null ? {} : { hostId }),
      ...(providerId === undefined
        ? {}
        : { providerId: bbProviderId(providerId) }),
    }),
    resolveHostName(sdk, hostId),
  ]);

  return normalizeUsage(
    response,
    { id: hostId, name: hostName },
    fetchedAt,
    providerId,
  );
}
