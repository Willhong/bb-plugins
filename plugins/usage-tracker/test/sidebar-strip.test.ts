import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { mountSidebarUsageStrip } from "../lib/sidebar-strip.ts";

test("usage details escape the clipped footer and clean up after provider changes", async () => {
  const dom = new JSDOM(
    '<div style="clip-path: inset(0)"><div data-sidebar="footer"><ul data-sidebar="menu"></ul></div></div>',
    { url: "http://localhost", pretendToBeVisual: true },
  );
  const globals = ["window", "document", "localStorage", "Node", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "requestAnimationFrame"
      ? dom.window.requestAnimationFrame.bind(dom.window)
      : key === "cancelAnimationFrame"
        ? dom.window.cancelAnimationFrame.bind(dom.window)
        : dom.window[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      value,
    });
  }
  previous.set("fetch", Object.getOwnPropertyDescriptor(globalThis, "fetch"));
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    value: async (url: string) => ({
      ok: true,
      json: async () => ({ ok: true, result: url.endsWith("getPreferences")
        ? { enabledProviderIds: ["claudeCode", "codex"] }
        : { fetchedAt: new Date().toISOString(), providers: [{
          id: "codex", name: "Codex", status: "ok", source: "cliproxy:http://proxy",
          accountEmail: null, planLabel: "OAuth proxy · 2 accounts", message: "Highest reported usage across proxy accounts.",
          windows: [
            { label: "one@example.com (prolite) · Codex · Weekly limit", usedPercent: 14, barPercent: 14, resetsAt: null, cost: null },
            { label: "two@example.com (pro) · Codex · Weekly limit", usedPercent: 2, barPercent: 2, resetsAt: null, cost: null },
          ],
          accounts: [
            { id: "one", name: "one@example.com", accountEmail: "one@example.com", planLabel: "prolite", status: "ok", message: null, windows: [
              { label: "Codex · Weekly limit", usedPercent: 14, barPercent: 14, resetsAt: null, cost: null },
            ] },
            { id: "two", name: "two@example.com", accountEmail: "two@example.com", planLabel: "pro", status: "ok", message: null, windows: [
              { label: "Codex · Weekly limit", usedPercent: 2, barPercent: 2, resetsAt: null, cost: null },
            ] },
          ],
        }] } }),
    }),
  });
  const controller = new dom.window.AbortController();
  let dispose: (() => void) | undefined;
  try {
    dispose = mountSidebarUsageStrip(controller.signal);
    await new Promise<void>((resolve) => setImmediate(resolve));
    const button = (provider: string) => {
      const node = dom.window.document.querySelector<HTMLButtonElement>(`button[data-provider="${provider}"]`);
      assert.ok(node);
      return node;
    };
    button("claudeCode").click();
    const dialog = dom.window.document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.closest('[data-sidebar="footer"]'), null);
    assert.equal(dialog.getAttribute("aria-label"), "Claude Code usage limits");
    assert.ok(dialog.closest('[data-bb-plugin="usage-tracker"]'));
    assert.equal(button("claudeCode").getAttribute("aria-expanded"), "true");
    dialog.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
    assert.equal(dom.window.document.querySelectorAll('[role="dialog"]').length, 1);
    button("codex").click();
    assert.equal(dom.window.document.querySelectorAll('[role="dialog"]').length, 1);
    assert.equal(dom.window.document.querySelector('[role="dialog"]')?.getAttribute("aria-label"), "Codex usage limits");
    const proxyDialog = dom.window.document.querySelector('[role="dialog"]')!;
    assert.match(proxyDialog.textContent!, /14%one@example.com.*2%two@example.com/);
    assert.equal(proxyDialog.querySelectorAll('[data-accounts="true"] .usage-tracker-sidebar__window').length, 2);
    assert.match(proxyDialog.textContent!, /Highest reported usage/);
    assert.match(button("codex").textContent!, /14%/);
    dom.window.document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
    button("codex").click();
    dom.window.document.body.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
    button("claudeCode").click();
    const close = dom.window.document.querySelector<HTMLButtonElement>('[aria-label="Close usage details"]');
    assert.ok(close);
    close.click();
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
    button("claudeCode").click();
    controller.abort();
    dispose();
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
    assert.equal(dom.window.document.querySelector('[data-usage-tracker-sidebar]'), null);
  } finally {
    controller.abort();
    dispose?.();
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
