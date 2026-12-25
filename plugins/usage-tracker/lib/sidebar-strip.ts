import {
  formatResetTime,
  formatUsedPercent,
  providerStatusLabel,
  type ProviderUsage,
  type UsageSnapshot,
  type UsageWindow,
} from "./usage.ts";
import {
  SIDEBAR_PROVIDER_IDS,
  type SidebarProviderId,
} from "./preferences.ts";
import { providerMark } from "./provider-marks.ts";
import {
  mergeLastKnownWindows,
  primaryUsageWindow,
  sidebarUsageCompactSummary,
  sidebarUsagePrimarySummary,
  sidebarUsageSummary,
  sidebarUsageWindows,
  groupedLimitRows,
  selectedUsageAccount,
  accountUsage,
} from "./sidebar-usage.ts";

const ROOT_ATTRIBUTE = "data-usage-tracker-sidebar";
const CACHE_KEY = "bb:usage-tracker:sidebar:last-known";
const PREFERENCES_CACHE_KEY = "bb:usage-tracker:sidebar:enabled-providers";
const ACCOUNT_CACHE_KEY = "bb:usage-tracker:sidebar:selected-accounts";
const AUTO_REFRESH_MS = 5 * 60_000;
const PREFERENCES_REFRESH_MS = 60_000;
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function readSelectedAccounts(): Map<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(ACCOUNT_CACHE_KEY) ?? "null");
    if (value === null || typeof value !== "object" || Array.isArray(value)) return new Map();
    return new Map(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch { return new Map(); }
}

function rememberSelectedAccounts(accounts: Map<string, string>): void {
  try { localStorage.setItem(ACCOUNT_CACHE_KEY, JSON.stringify(Object.fromEntries(accounts))); }
  catch { /* The in-memory choice still works without browser storage. */ }
}

function accountSourceKey(provider: ProviderUsage): string {
  return `${provider.id}:${provider.source ?? "local"}`;
}

interface RpcEnvelope<T> {
  ok: boolean;
  result?: T;
  error?: { message?: string };
}

interface PreferencesResult {
  enabledProviderIds: SidebarProviderId[];
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function providerGlyph(providerId: SidebarProviderId): SVGSVGElement {
  const mark = providerMark(providerId);
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", mark.viewBox);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  if (mark.fillRule !== undefined) svg.setAttribute("fill-rule", mark.fillRule);
  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", mark.path);
  svg.append(path);
  return svg;
}

function refreshGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const path = document.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", "M20 6v5h-5M4 18v-5h5M6.1 9a7 7 0 0 1 11.7-2.5L20 11M4 13l2.2 4.5A7 7 0 0 0 18 15");
  svg.append(path);
  return svg;
}

function closeGlyph(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  const first = document.createElementNS(SVG_NAMESPACE, "path");
  first.setAttribute("d", "M7 7l10 10");
  const second = document.createElementNS(SVG_NAMESPACE, "path");
  second.setAttribute("d", "M17 7L7 17");
  svg.append(first, second);
  return svg;
}

function emptyProvider(providerId: SidebarProviderId): ProviderUsage {
  const name =
    providerId === "codex"
      ? "Codex"
      : providerId === "antigravity"
        ? "Antigravity"
        : "Claude Code";
  return {
    id: providerId,
    name,
    status: "error",
    accountEmail: null,
    planLabel: null,
    message: "Usage is loading.",
    windows: [],
  };
}

function readCachedSnapshot(): UsageSnapshot | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "null");
    if (
      value === null ||
      typeof value !== "object" ||
      !Array.isArray((value as Partial<UsageSnapshot>).providers)
    ) {
      return null;
    }
    return value as UsageSnapshot;
  } catch {
    return null;
  }
}

function cacheSnapshot(snapshot: UsageSnapshot): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage is an optimization. The live strip still works without it.
  }
}

function isSidebarProviderId(value: unknown): value is SidebarProviderId {
  return SIDEBAR_PROVIDER_IDS.some((providerId) => providerId === value);
}

function readCachedProviderIds(): SidebarProviderId[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(PREFERENCES_CACHE_KEY) ?? "null",
    );
    if (
      !Array.isArray(value) ||
      value.some((providerId) => !isSidebarProviderId(providerId)) ||
      new Set(value).size !== value.length
    ) {
      return [...SIDEBAR_PROVIDER_IDS];
    }
    return SIDEBAR_PROVIDER_IDS.filter((providerId) =>
      value.includes(providerId),
    );
  } catch {
    return [...SIDEBAR_PROVIDER_IDS];
  }
}

function cacheProviderIds(providerIds: readonly SidebarProviderId[]): void {
  try {
    localStorage.setItem(PREFERENCES_CACHE_KEY, JSON.stringify(providerIds));
  } catch {
    // Storage is an optimization. Preferences are still refreshed live.
  }
}

function mergeSnapshot(
  current: UsageSnapshot,
  previous: UsageSnapshot | null,
): UsageSnapshot {
  return {
    ...current,
    providers: current.providers.map((provider) =>
      mergeLastKnownWindows(
        provider,
        previous?.providers.find((candidate) => candidate.id === provider.id),
      ),
    ),
  };
}

function progressRail(window: UsageWindow | null): HTMLSpanElement {
  const rail = element("span", "usage-tracker-sidebar__rail");
  const fill = element("span", "usage-tracker-sidebar__fill");
  fill.style.width = `${window?.barPercent ?? 0}%`;
  const percent = window?.usedPercent ?? 0;
  fill.dataset.level = percent >= 95 ? "danger" : percent >= 80 ? "warning" : "normal";
  if (window === null) rail.dataset.empty = "true";
  rail.append(fill);
  return rail;
}

function detailWindowRow(
  label: string,
  window: UsageWindow | null,
  showPercent = true,
): HTMLDivElement {
  const row = element("div", "usage-tracker-sidebar__window");
  const heading = element("div", "usage-tracker-sidebar__window-heading");
  heading.append(element("span", undefined, label));
  if (showPercent) heading.append(
    element(
      "strong",
      undefined,
      window === null ? "—" : `${formatUsedPercent(window.usedPercent)}%`,
    ),
  );
  row.append(heading, progressRail(window));
  row.append(
    element(
      "span",
      "usage-tracker-sidebar__reset",
      window === null ? "No limit reported" : formatResetTime(window.resetsAt),
    ),
  );
  return row;
}

function detailsCard(
  provider: ProviderUsage,
  onClose: () => void,
  selectedAccountId: string | null = null,
  onSelectAccount?: (id: string) => void,
): HTMLDivElement {
  const pair = sidebarUsageWindows(provider);
  const card = element("div", "usage-tracker-sidebar__details");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", `${provider.name} usage limits`);

  const header = element("div", "usage-tracker-sidebar__details-header");
  const identity = element("div", "usage-tracker-sidebar__details-identity");
  const mark = element("span", "usage-tracker-sidebar__details-mark");
  mark.dataset.provider = provider.id;
  mark.append(providerGlyph(provider.id as SidebarProviderId));
  const title = element("div");
  const subtitle =
    provider.status === "ok"
      ? provider.accounts !== undefined
        ? `${provider.accounts.length} accounts · OAuth proxy`
        : provider.planLabel && provider.accountEmail
          ? `${provider.planLabel} · ${provider.accountEmail}`
          : provider.planLabel ?? "Subscription usage"
      : providerStatusLabel(provider.status);
  title.append(
    element("strong", undefined, provider.name),
    element("span", undefined, subtitle),
  );
  identity.append(mark, title);

  const close = element("button", "usage-tracker-sidebar__close");
  close.type = "button";
  close.setAttribute("aria-label", "Close usage details");
  close.append(closeGlyph());
  close.addEventListener("click", onClose);
  header.append(identity, close);

  const windows = element("div", "usage-tracker-sidebar__windows");
  if (provider.accounts !== undefined) {
    windows.dataset.accounts = "true";
    if (provider.accounts.length === 0) windows.append(element("p", "usage-tracker-sidebar__message", "No enabled accounts. Check the proxy connection and refresh usage."));
    for (const account of provider.accounts) {
      const view = accountUsage(provider, account);
      const button = element("button", "usage-tracker-sidebar__account");
      button.type = "button";
      button.dataset.account = account.id;
      button.dataset.status = account.status;
      button.setAttribute("aria-pressed", String(account.id === selectedAccountId));
      button.setAttribute("aria-label", `Display ${account.name} usage · ${sidebarUsageSummary(view)}`);
      const identity = element("span", "usage-tracker-sidebar__account-title");
      identity.append(element("strong", undefined, account.accountEmail?.split("@")[0] ?? account.name));
      const percent = element("strong", "usage-tracker-sidebar__account-percent", sidebarUsagePrimarySummary(view));
      const pair = sidebarUsageWindows(view);
      percent.dataset.limitReached = String(((pair.fiveHour ?? pair.weekly)?.usedPercent ?? 0) >= 100);
      button.append(identity, percent);
      if (account.accountEmail) button.append(element("span", "usage-tracker-sidebar__account-email", account.accountEmail));
      for (const window of account.windows) button.append(detailWindowRow(window.label, window, account.windows.length > 1));
      if (account.message) button.append(element("span", "usage-tracker-sidebar__account-error", account.message));
      button.addEventListener("click", () => onSelectAccount?.(account.id));
      windows.append(button);
    }
  } else if (provider.source === "local:antigravity" && provider.windows.length > 0) {
    windows.dataset.proxy = "true";
    for (const row of groupedLimitRows(provider.windows)) windows.append(detailWindowRow(row.label, row.window));
  } else if (provider.source?.startsWith("cliproxy:") && provider.windows.length > 0) {
    windows.dataset.proxy = "true";
    for (const window of provider.windows) windows.append(detailWindowRow(window.label, window));
  } else if (provider.id === "antigravity") {
    windows.dataset.proxy = "true";
    windows.append(detailWindowRow("Quota", null));
  } else {
    windows.append(
      detailWindowRow("5-hour limit", pair.fiveHour),
      detailWindowRow("Weekly limit", pair.weekly),
    );
  }
  card.append(header, windows);

  if (provider.message !== null) {
    const message = element(
      "p",
      "usage-tracker-sidebar__message",
      provider.message,
    );
    if (provider.status !== "ok" && provider.windows.length > 0 && !provider.source) message.prepend("Last known values · ");
    card.append(message);
  }

  return card;
}

function visibleSidebarFooterMenu(): HTMLElement | null {
  const footers = Array.from(
    document.querySelectorAll<HTMLElement>('[data-sidebar="footer"]'),
  );
  const footer =
    footers.find((footer) => footer.getClientRects().length > 0) ??
    footers[0] ??
    null;
  return footer?.querySelector<HTMLElement>('[data-sidebar="menu"]') ?? null;
}

export function mountSidebarUsageStrip(signal: AbortSignal): () => void {
  let root: HTMLLIElement | null = null;
  let overlay: HTMLDivElement | null = null;
  let snapshot = readCachedSnapshot();
  let enabledProviderIds = readCachedProviderIds();
  let selectedProviderId: SidebarProviderId | null = null;
  const selectedAccounts = readSelectedAccounts();
  let isLoading = false;
  let isLoadingPreferences = false;
  let lastError: string | null = null;
  let lastLoadedAt = 0;
  let requestController: AbortController | null = null;
  let preferencesRequestController: AbortController | null = null;
  let ensureFrame: number | null = null;
  let disposed = false;

  const providerFor = (providerId: SidebarProviderId): ProviderUsage =>
    snapshot?.providers.find((provider) => provider.id === providerId) ??
    emptyProvider(providerId);

  const selectedAccountFor = (provider: ProviderUsage) =>
    selectedUsageAccount(provider, selectedAccounts.get(accountSourceKey(provider)));

  const focusTrigger = (providerId: SidebarProviderId): void => {
    root?.querySelector<HTMLButtonElement>(`button[data-provider="${providerId}"]`)?.focus({ preventScroll: true });
  };

  const focusAccount = (id?: string): void => {
    const buttons = Array.from(overlay?.querySelectorAll<HTMLButtonElement>("button[data-account]") ?? []);
    (buttons.find((button) => button.dataset.account === id) ?? buttons[0])?.focus({ preventScroll: true });
  };

  const closeDetails = (restoreFocus: boolean): void => {
    const previousProvider = selectedProviderId;
    selectedProviderId = null;
    render();
    if (restoreFocus && previousProvider) focusTrigger(previousProvider);
  };

  const positionOverlay = (): void => {
    if (root === null || overlay === null) return;
    const anchor = root.getBoundingClientRect();
    const bounds = overlay.getBoundingClientRect();
    const edge = 8;
    const left = Math.max(edge, Math.min(anchor.right - bounds.width, window.innerWidth - bounds.width - edge));
    const top = Math.max(edge, Math.min(anchor.top - bounds.height - 6, window.innerHeight - bounds.height - edge));
    overlay.style.left = `${left}px`;
    overlay.style.top = `${top}px`;
  };

  const resizeObserver = typeof ResizeObserver === "undefined"
    ? null
    : new ResizeObserver(positionOverlay);

  const render = (): void => {
    const active = document.activeElement instanceof window.HTMLElement ? document.activeElement : null;
    const focusedAccount = active && overlay?.contains(active) ? active.dataset.account : undefined;
    const focusedProvider = active && root?.contains(active) ? active.dataset.provider as SidebarProviderId | undefined : undefined;
    overlay?.remove();
    overlay = null;
    resizeObserver?.disconnect();
    if (root === null) return;
    if (root.parentElement !== null) resizeObserver?.observe(root.parentElement);
    root.dataset.providerCount = String(enabledProviderIds.length);
    root.hidden = enabledProviderIds.length === 0;
    if (enabledProviderIds.length === 0) {
      root.replaceChildren();
      return;
    }
    const content: Node[] = [];

    const strip = element("div", "usage-tracker-sidebar__strip");
    strip.dataset.providerCount = String(enabledProviderIds.length);
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "Agent usage limits");

    for (const providerId of enabledProviderIds) {
      const parent = providerFor(providerId);
      const account = selectedAccountFor(parent);
      if (account) {
        const key = accountSourceKey(parent);
        if (selectedAccounts.get(key) !== account.id) {
          selectedAccounts.set(key, account.id);
          rememberSelectedAccounts(selectedAccounts);
        }
      }
      const provider = account ? accountUsage(parent, account) : parent;
      const switcher = parent.accounts !== undefined;
      const pair = sidebarUsageWindows(provider);
      const button = element("button", "usage-tracker-sidebar__provider");
      button.type = "button";
      button.dataset.provider = providerId;
      button.dataset.status = provider.status;
      if (switcher) button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute(
        "aria-expanded",
        String(selectedProviderId === providerId),
      );
      const identity = account ? ` · ${account.name}` : "";
      const detailHint =
        pair.fiveHour !== null
          ? "Click for 5-hour and weekly details"
          : "Click for weekly details";
      button.setAttribute("aria-label", `${provider.name}${identity}: ${sidebarUsageSummary(provider)}${switcher ? " · Select displayed account" : ""}`);
      button.title = `${provider.name}${identity} · ${sidebarUsageSummary(provider)} · ${switcher ? "Select displayed account" : detailHint}`;

      const mark = element("span", "usage-tracker-sidebar__mark");
      mark.append(providerGlyph(providerId));
      const primaryWindow = primaryUsageWindow(provider);
      const reading = element(
        "span",
        "usage-tracker-sidebar__reading",
        isLoading && snapshot === null ? "…" : sidebarUsageCompactSummary(provider),
      );
      button.append(mark, progressRail(primaryWindow), reading);
      button.addEventListener("click", () => {
        selectedProviderId =
          selectedProviderId === providerId ? null : providerId;
        render();
        if (selectedProviderId && switcher) focusAccount(account?.id);
        else focusTrigger(providerId);
      });
      strip.append(button);
    }

    const refresh = element("button", "usage-tracker-sidebar__refresh");
    refresh.type = "button";
    refresh.disabled = isLoading;
    refresh.dataset.loading = String(isLoading);
    if (lastError !== null) refresh.dataset.error = "true";
    refresh.setAttribute(
      "aria-label",
      isLoading ? "Refreshing agent usage" : "Refresh agent usage",
    );
    refresh.title = lastError ?? "Refresh agent usage";
    refresh.append(refreshGlyph());
    refresh.addEventListener("click", () => void load(true));
    strip.append(refresh);
    content.push(strip);
    root.replaceChildren(...content);
    if (selectedProviderId !== null) {
      overlay = element("div", "usage-tracker-sidebar__overlay");
      overlay.setAttribute("data-bb-plugin", "usage-tracker");
      overlay.setAttribute("data-bb-plugin-root", "");
      const parent = providerFor(selectedProviderId);
      overlay.append(detailsCard(parent, () => closeDetails(true), selectedAccountFor(parent)?.id ?? null, (id) => {
        selectedAccounts.set(accountSourceKey(parent), id);
        rememberSelectedAccounts(selectedAccounts);
        render();
        focusAccount(id);
      }));
      document.body.append(overlay);
      positionOverlay();
      resizeObserver?.observe(overlay);
    }
    if (focusedAccount) focusAccount(focusedAccount);
    else if (focusedProvider) focusTrigger(focusedProvider);
  };

  const ensureMounted = (): void => {
    if (disposed) return;
    const footerMenu = visibleSidebarFooterMenu();
    if (footerMenu === null) {
      root?.remove();
      root = null;
      render();
      return;
    }
    if (root !== null && root.parentElement === footerMenu) {
      positionOverlay();
      return;
    }
    root?.remove();
    root = element("li", "usage-tracker-sidebar");
    root.setAttribute(ROOT_ATTRIBUTE, "");
    root.setAttribute("data-sidebar", "menu-item");
    footerMenu.append(root);
    render();
  };

  const scheduleEnsureMounted = (): void => {
    if (ensureFrame !== null || disposed || (root !== null && root.isConnected)) return;
    ensureFrame = requestAnimationFrame(() => {
      ensureFrame = null;
      ensureMounted();
    });
  };

  const load = async (force = false): Promise<void> => {
    if (isLoading || disposed) return;
    isLoading = true;
    lastError = null;
    render();
    requestController = new AbortController();
    const abortRequest = () => requestController?.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const response = await fetch(
        "/api/v1/plugins/usage-tracker/rpc/getUsage",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(force ? { threadId: null, force: true } : { threadId: null }),
          credentials: "same-origin",
          signal: requestController.signal,
        },
      );
      const payload = (await response.json()) as RpcEnvelope<UsageSnapshot>;
      if (!response.ok || !payload.ok || payload.result === undefined) {
        throw new Error(payload.error?.message ?? "Usage is unavailable.");
      }
      snapshot = mergeSnapshot(payload.result, snapshot);
      cacheSnapshot(snapshot);
      lastLoadedAt = Date.now();
    } catch (error) {
      if (!requestController.signal.aborted) {
        lastError = error instanceof Error ? error.message : "Usage is unavailable.";
      }
    } finally {
      signal.removeEventListener("abort", abortRequest);
      requestController = null;
      isLoading = false;
      render();
    }
  };

  const syncPreferences = async (): Promise<void> => {
    if (isLoadingPreferences || disposed) return;
    isLoadingPreferences = true;
    preferencesRequestController = new AbortController();
    const abortRequest = () => preferencesRequestController?.abort();
    signal.addEventListener("abort", abortRequest, { once: true });

    try {
      const response = await fetch(
        "/api/v1/plugins/usage-tracker/rpc/getPreferences",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "null",
          credentials: "same-origin",
          signal: preferencesRequestController.signal,
        },
      );
      const payload = (await response.json()) as RpcEnvelope<PreferencesResult>;
      if (!response.ok || !payload.ok || payload.result === undefined) return;

      const nextProviderIds = SIDEBAR_PROVIDER_IDS.filter((providerId) =>
        payload.result?.enabledProviderIds.includes(providerId),
      );
      const newlyEnabled = nextProviderIds.some(
        (providerId) => !enabledProviderIds.includes(providerId),
      );
      const changed =
        nextProviderIds.length !== enabledProviderIds.length ||
        nextProviderIds.some(
          (providerId, index) => providerId !== enabledProviderIds[index],
        );
      if (!changed) return;

      enabledProviderIds = nextProviderIds;
      if (
        selectedProviderId !== null &&
        !enabledProviderIds.includes(selectedProviderId)
      ) {
        selectedProviderId = null;
      }
      cacheProviderIds(enabledProviderIds);
      render();
      if (newlyEnabled) void load();
    } catch {
      // Keep the last-known preference while the local server reconnects.
    } finally {
      signal.removeEventListener("abort", abortRequest);
      preferencesRequestController = null;
      isLoadingPreferences = false;
    }
  };

  const observer = new MutationObserver(scheduleEnsureMounted);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  ensureMounted();
  void load();
  void syncPreferences();

  const refreshInterval = window.setInterval(() => void load(), AUTO_REFRESH_MS);
  const preferencesRefreshInterval = window.setInterval(
    () => void syncPreferences(),
    PREFERENCES_REFRESH_MS,
  );
  const refreshIfStale = (): void => {
    void syncPreferences();
    if (Date.now() - lastLoadedAt > 60_000) void load();
  };
  window.addEventListener("focus", refreshIfStale, { signal });
  window.addEventListener("resize", positionOverlay, { signal });
  document.addEventListener("scroll", positionOverlay, { signal, capture: true });
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) refreshIfStale();
    },
    { signal },
  );
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (
        selectedProviderId !== null &&
        root !== null &&
        event.target instanceof Node &&
        !root.contains(event.target) &&
        !overlay?.contains(event.target)
      ) {
        selectedProviderId = null;
        render();
      }
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && selectedProviderId !== null) {
        closeDetails(true);
      }
    },
    { signal },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    resizeObserver?.disconnect();
    if (ensureFrame !== null) cancelAnimationFrame(ensureFrame);
    window.clearInterval(refreshInterval);
    window.clearInterval(preferencesRefreshInterval);
    requestController?.abort();
    preferencesRequestController?.abort();
    root?.remove();
    root = null;
    overlay?.remove();
    overlay = null;
  };
}
