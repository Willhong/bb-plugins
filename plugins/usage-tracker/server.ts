import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { createHash } from "node:crypto";
import { loadUsageSnapshot } from "./lib/load-usage.ts";
import {
  enabledSidebarProviderIds,
  SIDEBAR_PROVIDER_IDS,
  type SidebarProviderId,
} from "./lib/preferences.ts";
import { PROVIDER_IDS } from "./lib/usage.ts";
const costSchema = z
  .object({
    usedUsdCents: z.number().finite(),
    limitUsdCents: z.number().finite(),
  })
  .strict();

const usageWindowSchema = z
  .object({
    label: z.string(),
    usedPercent: z.number().finite(),
    barPercent: z.number().finite().min(0).max(100),
    resetsAt: z.string().nullable(),
    cost: costSchema.nullable(),
  })
  .strict();

const providerSchema = z
  .object({
    id: z.enum(PROVIDER_IDS),
    source: z.string().optional(),
    name: z.string(),
    status: z.enum([
      "ok",
      "not_installed",
      "unauthenticated",
      "expired",
      "error",
    ]),
    accountEmail: z.string().nullable(),
    planLabel: z.string().nullable(),
    message: z.string().nullable(),
    windows: z.array(usageWindowSchema),
    accounts: z.array(z.object({
      id: z.string(),
      name: z.string(),
      accountEmail: z.string().nullable(),
      planLabel: z.string().nullable(),
      status: z.enum(["ok", "error"]),
      message: z.string().nullable(),
      windows: z.array(usageWindowSchema),
    }).strict()).optional(),
  })
  .strict();

export const usageRpcContract = defineRpcContract({
  getPreferences: {
    input: z.null(),
    output: z
      .object({
        enabledProviderIds: z.array(z.enum(SIDEBAR_PROVIDER_IDS)),
      })
      .strict(),
  },
  getUsage: {
    input: z
      .object({
        threadId: z.string().trim().min(1).nullable(),
        /** Loads only this provider. Omit it to load every known provider. */
        providerId: z.enum(SIDEBAR_PROVIDER_IDS).optional(),
        force: z.boolean().optional(),
      })
      .strict(),
    output: z
      .object({
        fetchedAt: z.string(),
        host: z
          .object({
            id: z.string().nullable(),
            name: z.string().nullable(),
          })
          .strict(),
        providers: z.array(providerSchema),
      })
      .strict(),
  },
});

export const USAGE_FRESH_TTL_MS = 60_000;
export const USAGE_STALE_TTL_MS = 5 * 60_000;

type UsageSettings = {
  codexProxyUrl: string;
  proxyManagementKey?: string;
  proxyCredentialsFile: string;
  enableAntigravity: boolean;
};

export function createUsageCache<T>(loader: (threadId: string | null, config: UsageSettings, providerId?: SidebarProviderId) => Promise<T>, now = Date.now) {
  const cache = new Map<string, { snapshot: T; cachedAt: number }>();
  const inFlight = new Map<string, Promise<T>>();

  return (threadId: string | null, config: UsageSettings, force = false, providerId?: SidebarProviderId): Promise<T> => {
    // Hash settings so the management secret is not retained in map keys.
    const fingerprint = createHash("sha256").update(JSON.stringify([
      config.codexProxyUrl, config.proxyManagementKey,
      config.proxyCredentialsFile, config.enableAntigravity,
    ])).digest("hex");
    const key = JSON.stringify([threadId ?? "", fingerprint, providerId ?? ""]);
    const refresh = (): Promise<T> => {
      const existing = inFlight.get(key);
      if (existing) return existing;
      const pending = Promise.resolve().then(() => loader(threadId, config, providerId)).then((snapshot) => {
        cache.delete(key);
        cache.set(key, { snapshot, cachedAt: now() });
        if (cache.size > 32) cache.delete(cache.keys().next().value!);
        return snapshot;
      }).finally(() => { inFlight.delete(key); });
      inFlight.set(key, pending);
      return pending;
    };
    const entry = cache.get(key);
    if (!force && entry) {
      const age = now() - entry.cachedAt;
      if (age < USAGE_FRESH_TTL_MS) return Promise.resolve(entry.snapshot);
      if (age < USAGE_STALE_TTL_MS) {
        void refresh().catch(() => {});
        return Promise.resolve(entry.snapshot);
      }
    }
    return refresh();
  };
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    codexProxyUrl: {
      type: "string",
      label: "OAuth proxy URL (Codex + Claude)",
      description: "CLIProxyAPI server root URL (v8 management API). Leave empty to use local CLI usage.",
      default: "",
    },
    proxyManagementKey: {
      type: "string",
      label: "Proxy management key",
      description: "Management key, not the inference client API key. Used only on the BB server.",
      secret: true,
    },
    proxyCredentialsFile: {
      type: "string",
      label: "Proxy credentials file",
      description: "Optional absolute path on the BB server to JSON containing managementKey. Used when the management key setting is empty.",
      default: "",
    },
    enableClaudeCode: {
      type: "boolean",
      label: "Enable Claude Code",
      description: "Show Claude Code usage in the sidebar footer.",
      default: true,
    },
    enableCodex: {
      type: "boolean",
      label: "Enable Codex",
      description: "Show Codex usage in the sidebar footer.",
      default: true,
    },
    enableAntigravity: {
      type: "boolean",
      label: "Enable Antigravity",
      description: "Show Antigravity (agy) usage in the sidebar footer.",
      default: true,
    },
  });

  const getCachedUsage = createUsageCache((threadId, config, providerId) => loadUsageSnapshot(
    bb.sdk, threadId, new Date(),
    { baseUrl: config.codexProxyUrl, managementKey: config.proxyManagementKey, credentialsFile: config.proxyCredentialsFile },
    config.enableAntigravity ? {} : false,
    providerId,
  ));

  bb.rpc.register(usageRpcContract, {
    async getPreferences() {
      return {
        enabledProviderIds: enabledSidebarProviderIds(await settings.get()),
      };
    },
    async getUsage({ threadId, providerId, force }) {
      const config = await settings.get();
      return getCachedUsage(threadId, config, force, providerId);
    },
  });
}
