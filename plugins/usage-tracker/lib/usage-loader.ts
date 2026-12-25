import type { SidebarProviderId } from "./preferences.ts";
import type { UsageSnapshot } from "./usage.ts";

export interface UsageLoaderOptions {
  fetchUsage(
    providerId: SidebarProviderId,
    signal: AbortSignal,
    force: boolean,
  ): Promise<UsageSnapshot>;
  onUsage(usage: UsageSnapshot): void;
  /** Called when loading or error state changes. */
  onChange(): void;
  now?: () => number;
}

export interface UsageLoader {
  /** Loads each provider on its own; one already in flight is not repeated. */
  load(providerIds: readonly SidebarProviderId[], force?: boolean): void;
  isLoading(providerId: SidebarProviderId): boolean;
  error(providerId: SidebarProviderId): string | null;
  /** True when the last successful load is older than `maxAgeMs`. */
  isStale(providerId: SidebarProviderId, maxAgeMs: number): boolean;
  dispose(): void;
}

export function createUsageLoader({
  fetchUsage,
  onUsage,
  onChange,
  now = Date.now,
}: UsageLoaderOptions): UsageLoader {
  const requests = new Map<SidebarProviderId, AbortController>();
  const errors = new Map<SidebarProviderId, string>();
  const loadedAt = new Map<SidebarProviderId, number>();
  let disposed = false;

  const loadProvider = async (
    providerId: SidebarProviderId,
    force: boolean,
  ): Promise<void> => {
    const controller = new AbortController();
    requests.set(providerId, controller);
    errors.delete(providerId);
    try {
      const usage = await fetchUsage(providerId, controller.signal, force);
      if (disposed) return;
      onUsage(usage);
      loadedAt.set(providerId, now());
    } catch (error) {
      errors.set(
        providerId,
        error instanceof Error ? error.message : "Usage is unavailable.",
      );
    } finally {
      requests.delete(providerId);
      if (!disposed) onChange();
    }
  };

  return {
    load(providerIds, force = false) {
      if (disposed) return;
      const idle = providerIds.filter((providerId) => !requests.has(providerId));
      if (idle.length === 0) return;
      for (const providerId of idle) void loadProvider(providerId, force);
      onChange();
    },
    isLoading: (providerId) => requests.has(providerId),
    error: (providerId) => errors.get(providerId) ?? null,
    isStale: (providerId, maxAgeMs) =>
      now() - (loadedAt.get(providerId) ?? 0) > maxAgeMs,
    dispose() {
      disposed = true;
      for (const controller of requests.values()) controller.abort();
    },
  };
}
