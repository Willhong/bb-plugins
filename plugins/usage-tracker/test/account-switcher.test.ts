import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountSidebarUsageStrip } from "../lib/sidebar-strip.ts";
import type { ProviderUsage, UsageAccount, UsageSnapshot } from "../lib/usage.ts";

const windowFor = (used: number) => ({ label: "Codex · Weekly limit", usedPercent: used, barPercent: used, resetsAt: "2026-10-22T06:46:49.000Z", cost: null });
const accounts = (): UsageAccount[] => [
  { id: "lite", name: "first@example.com", accountEmail: "first@example.com", planLabel: "prolite", status: "ok", message: null, windows: [windowFor(100)] },
  { id: "pro", name: "second@example.com", accountEmail: "second@example.com", planLabel: "pro", status: "ok", message: null, windows: [windowFor(6)] },
];
function snapshot(list = accounts()): UsageSnapshot {
  return { fetchedAt: "2026-10-15T10:00:00Z", host: { id: null, name: null }, providers: [{
    id: "codex", name: "Codex", source: "cliproxy:http://proxy", status: "ok", accountEmail: null, planLabel: "OAuth proxy", message: null,
    accounts: list, windows: list.flatMap((a) => a.windows),
  }] };
}
async function withSidebar(run: (context: { doc: Document; refresh: (value: UsageSnapshot) => Promise<void>; remount: () => Promise<void> }) => Promise<void>) {
  const dom = new JSDOM('<div data-sidebar="footer"><ul data-sidebar="menu"></ul></div>', { url: "http://localhost", pretendToBeVisual: true });
  const names = ["window", "document", "localStorage", "Node", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame", "fetch"] as const;
  const previous = new Map(names.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let value = snapshot();
  for (const key of names) {
    const next = key === "fetch" ? async (url: string) => ({ ok: true, json: async () => ({ ok: true, result: url.endsWith("getPreferences") ? { enabledProviderIds: ["codex"] } : value }) })
      : key === "requestAnimationFrame" ? dom.window.requestAnimationFrame.bind(dom.window)
      : key === "cancelAnimationFrame" ? dom.window.cancelAnimationFrame.bind(dom.window) : dom.window[key];
    Object.defineProperty(globalThis, key, { configurable: true, value: next });
  }
  let controller = new dom.window.AbortController();
  let dispose = mountSidebarUsageStrip(controller.signal);
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  await settle();
  try {
    await run({ doc: dom.window.document,
      async refresh(next) { value = next; dom.window.document.querySelector<HTMLButtonElement>('[aria-label="Refresh agent usage"]')!.click(); await settle(); },
      async remount() { controller.abort(); dispose(); controller = new dom.window.AbortController(); dispose = mountSidebarUsageStrip(controller.signal); await settle(); },
    });
  } finally {
    controller.abort(); dispose(); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
}

test("C: choose a displayed account, retain it after reload/reorder, and restore opener focus", async () => {
  await withSidebar(async ({ doc, remount, refresh }) => {
    const trigger = () => doc.querySelector<HTMLButtonElement>('button[data-provider="codex"]')!;
    assert.match(trigger().textContent!, /^100%$/);
    assert.equal(trigger().querySelector(".usage-tracker-sidebar__fill")?.getAttribute("data-level"), "danger");
    assert.match(trigger().getAttribute("aria-label")!, /first@example.com/);
    assert.doesNotMatch(trigger().getAttribute("aria-label")!, /prolite|Pro Lite/);
    assert.equal(doc.querySelectorAll('button[data-provider="codex"]').length, 1);
    trigger().click();
    assert.equal(doc.activeElement?.getAttribute("data-account"), "lite");
    doc.querySelector<HTMLButtonElement>('button[data-account="pro"]')!.click();
    assert.match(trigger().textContent!, /^6%$/);
    assert.equal(trigger().querySelector(".usage-tracker-sidebar__fill")?.getAttribute("data-level"), "normal");
    assert.equal(doc.querySelector('button[data-account="pro"]')?.getAttribute("aria-pressed"), "true");
    assert.match(trigger().getAttribute("aria-label")!, /second@example.com/);
    assert.doesNotMatch(doc.querySelector('[role="dialog"]')!.textContent!, /Pro Lite|prolite|Unknown plan/);
    assert.ok(doc.querySelector('[role="dialog"]'));
    await remount();
    assert.match(trigger().textContent!, /^6%$/);
    await refresh(snapshot(accounts().reverse()));
    assert.match(trigger().textContent!, /^6%$/);
    await refresh(snapshot(accounts().reverse().map((account) => ({ ...account, planLabel: "pro" }))));
    assert.match(trigger().textContent!, /^6%$/);
    trigger().click();
    assert.equal(doc.activeElement?.getAttribute("data-account"), "pro");
    doc.querySelector<HTMLButtonElement>('[aria-label="Close usage details"]')!.click();
    assert.equal(doc.activeElement, trigger());
    assert.equal(doc.querySelector('[role="dialog"]'), null);
    trigger().click();
    doc.dispatchEvent(new doc.defaultView!.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(doc.activeElement, trigger());
    assert.equal(doc.querySelector('[role="dialog"]'), null);
  });
});

test("selected account errors, removal and an empty pool never show another account's cached percentage", async () => {
  await withSidebar(async ({ doc, refresh }) => {
    const trigger = () => doc.querySelector<HTMLButtonElement>('button[data-provider="codex"]')!;
    trigger().click(); doc.querySelector<HTMLButtonElement>('button[data-account="pro"]')!.click();
    const list = accounts(); list[1] = { ...list[1]!, status: "error", message: "Usage HTTP 401.", windows: [] };
    await refresh(snapshot(list));
    assert.match(trigger().textContent!, /^—%$/);
    assert.match(doc.querySelector('[role="dialog"]')!.textContent!, /401/);
    await refresh(snapshot([accounts()[0]!]));
    assert.match(trigger().textContent!, /^100%$/);
    await refresh(snapshot([]));
    assert.match(trigger().textContent!, /^—%$/);
  });
});
