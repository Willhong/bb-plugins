import {
  formatUsedPercent,
  type ProviderUsage,
  type UsageSnapshot,
  type UsageWindow,
} from "./usage.ts";
import { SIDEBAR_PROVIDER_IDS } from "./preferences.ts";

export interface SidebarUsageWindows {
  fiveHour: UsageWindow | null;
  weekly: UsageWindow | null;
}

function isFiveHourLabel(label: string): boolean {
  const normalized = label.toLowerCase();
  return (
    normalized.includes("five") ||
    normalized.includes("5 hour") ||
    normalized.includes("5-hour") ||
    normalized.includes("current session")
  );
}

function isWeeklyLabel(label: string): boolean {
  const normalized = label.toLowerCase();
  return (
    normalized.includes("week") ||
    normalized.includes("seven day") ||
    normalized.includes("7 day") ||
    normalized.includes("7-day")
  );
}

export interface LimitRow {
  label: string;
  window: UsageWindow | null;
}

/**
 * Lists every quota group's reported limits, 5-hour before Weekly. Antigravity
 * now reports weekly limits only, so a kind the provider did not report
 * renders no row instead of a "No limit reported" placeholder. Labels look
 * like "Gemini · Weekly"; windows that are neither 5-hour nor weekly are
 * kept as their own row.
 */
export function groupedLimitRows(windows: readonly UsageWindow[]): LimitRow[] {
  const groups = new Map<string, { fiveHour: UsageWindow | null; weekly: UsageWindow | null }>();
  const order: Array<{ group: string } | { other: UsageWindow }> = [];
  for (const window of windows) {
    const separator = window.label.lastIndexOf(" · ");
    const group = separator === -1 ? "" : window.label.slice(0, separator);
    const kind = isFiveHourLabel(window.label) ? "fiveHour" : isWeeklyLabel(window.label) ? "weekly" : null;
    if (kind === null) {
      order.push({ other: window });
      continue;
    }
    let entry = groups.get(group);
    if (entry === undefined) {
      entry = { fiveHour: null, weekly: null };
      groups.set(group, entry);
      order.push({ group });
    }
    if (entry[kind] === null || window.usedPercent > entry[kind].usedPercent) entry[kind] = window;
  }
  return order.flatMap((item): LimitRow[] => {
    if ("other" in item) return [{ label: item.other.label, window: item.other }];
    const entry = groups.get(item.group)!;
    const prefix = item.group ? `${item.group} · ` : "";
    const rows: LimitRow[] = [];
    if (entry.fiveHour !== null) rows.push({ label: `${prefix}5-hour`, window: entry.fiveHour });
    if (entry.weekly !== null) rows.push({ label: `${prefix}Weekly`, window: entry.weekly });
    return rows;
  });
}

export function sidebarUsageWindows(
  provider: ProviderUsage,
): SidebarUsageWindows {
  if (provider.source?.startsWith("cliproxy:") || provider.source === "local:antigravity") {
    const highest = (match: (label: string) => boolean) =>
      provider.windows.filter((window) => match(window.label)).reduce<UsageWindow | null>(
        (previous, window) => previous === null || window.usedPercent > previous.usedPercent ? window : previous,
        null,
      );
    return { fiveHour: highest(isFiveHourLabel), weekly: highest(isWeeklyLabel) };
  }
  return {
    fiveHour:
      provider.windows.find((window) => isFiveHourLabel(window.label)) ?? null,
    weekly:
      provider.windows.find((window) => isWeeklyLabel(window.label)) ?? null,
  };
}

export function primaryUsageWindow(provider: ProviderUsage): UsageWindow | null {
  const { fiveHour, weekly } = sidebarUsageWindows(provider);
  if (fiveHour !== null) return fiveHour;
  if (weekly !== null) return weekly;
  return provider.windows.reduce<UsageWindow | null>(
    (highest, window) =>
      highest === null || window.usedPercent > highest.usedPercent
        ? window
        : highest,
    null,
  );
}

export function sidebarUsageSummary(provider: ProviderUsage): string {
  const { fiveHour, weekly } = sidebarUsageWindows(provider);
  if (fiveHour === null && weekly === null && provider.windows.length > 0) {
    return provider.windows
      .map((window) => `${window.label} ${formatUsedPercent(window.usedPercent)}%`)
      .join(" · ");
  }
  const weeklyValue =
    weekly === null ? "—" : formatUsedPercent(weekly.usedPercent);
  // Antigravity has no 5-hour limit anymore; "—% 5h" would be noise.
  if (provider.source === "local:antigravity") return `${weeklyValue}% wk`;
  const fiveHourValue =
    fiveHour === null ? "—" : formatUsedPercent(fiveHour.usedPercent);
  return `${fiveHourValue}% 5h · ${weeklyValue}% wk`;
}

export function sidebarUsagePrimarySummary(provider: ProviderUsage): string {
  const primary = primaryUsageWindow(provider);
  return primary === null ? "—%" : `${formatUsedPercent(primary.usedPercent)}%`;
}

/** Whole-number reading for the footer strip, where "13.1%" does not fit. */
export function sidebarUsageCompactSummary(provider: ProviderUsage): string {
  const primary = primaryUsageWindow(provider);
  if (primary === null || !Number.isFinite(primary.usedPercent)) return "—%";
  return `${Math.round(primary.usedPercent)}%`;
}

export function mergeLastKnownWindows(
  current: ProviderUsage,
  previous: ProviderUsage | undefined,
): ProviderUsage {
  // Proxy windows include identities and quota groups. Never mix these with local
  // credentials, removed accounts, or a different proxy's cached snapshot.
  if (current.source !== previous?.source || current.source?.startsWith("cliproxy:")) return current;
  if (previous === undefined || previous.windows.length === 0) return current;
  // Antigravity unified on weekly-only limits: a cached snapshot from before
  // the change must not resurrect its 5-hour window.
  const prior =
    current.source === "local:antigravity"
      ? {
          ...previous,
          windows: previous.windows.filter((window) => !isFiveHourLabel(window.label)),
        }
      : previous;

  const currentPair = sidebarUsageWindows(current);
  const previousPair = sidebarUsageWindows(prior);
  if (
    currentPair.fiveHour === null &&
    currentPair.weekly === null &&
    previousPair.fiveHour === null &&
    previousPair.weekly === null
  ) {
    return current.windows.length > 0 ? current : { ...current, windows: prior.windows };
  }

  const windows = [...current.windows];

  if (currentPair.fiveHour === null && previousPair.fiveHour !== null) {
    windows.unshift(previousPair.fiveHour);
  }
  if (currentPair.weekly === null && previousPair.weekly !== null) {
    windows.push(previousPair.weekly);
  }

  return { ...current, windows };
}

/** Applies the providers in `current` and keeps the other sidebar providers. */
export function mergeSnapshot(
  current: UsageSnapshot,
  previous: UsageSnapshot | null,
): UsageSnapshot {
  return {
    ...current,
    providers: SIDEBAR_PROVIDER_IDS.flatMap((providerId) => {
      const before = previous?.providers.find(({ id }) => id === providerId);
      const after = current.providers.find(({ id }) => id === providerId);
      if (after !== undefined) return [mergeLastKnownWindows(after, before)];
      return before === undefined ? [] : [before];
    }),
  };
}

export function selectedUsageAccount(provider: ProviderUsage, preferredId?: string) {
  return provider.accounts?.find((account) => account.id === preferredId)
    ?? provider.accounts?.[0] ?? null;
}

export function accountUsage(provider: ProviderUsage, account: NonNullable<ProviderUsage["accounts"]>[number]): ProviderUsage {
  return {
    ...provider, accounts: undefined,
    accountEmail: account.accountEmail, planLabel: account.planLabel,
    status: account.status, message: account.message, windows: account.windows,
  };
}
