import assert from "node:assert/strict";
import { chromium } from "playwright-core";

// Only called by the disposable integration fixture. Do not accept a server URL from the CLI.
export async function benchmarkSystem({ origin, fixture, managerCookie, adminCookie, salesCookie, websiteToken, db }) {
  const results = [];
  async function measure(name, operation, samples = 11) {
    await operation();
    const elapsed = [];
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      await operation();
      elapsed.push(performance.now() - start);
    }
    elapsed.sort((a, b) => a - b);
    const quantile = q => +elapsed[Math.ceil(samples * q) - 1].toFixed(2);
    results.push({ name, samples, medianMs: quantile(0.5), p90Ms: quantile(0.9) });
  }

  const manager = { cookie: managerCookie }, sales = { cookie: salesCookie }, admin = { cookie: adminCookie };
  const dated = "/dashboard?date=" + fixture.daily.date;
  const routes = [
    ["login", "/login", {}], ["admin-login", "/console/login", {}],
    ["daily", dated, manager], ["platform", dated + "&channel=platform", manager],
    ["board", "/dashboard/followups", manager], ["sales-board", "/dashboard/followups", sales],
    ["won", "/dashboard/followups?deal=won", manager], ["first-contact", "/dashboard/followups/first-contact", manager],
    ["handoffs", "/dashboard/followups/handoffs", manager], ["customers", "/dashboard/customers?follow=全部", manager],
    ["market", "/dashboard/customers?view=board", manager], ["whatsapp", "/dashboard/customers?view=whatsapp", manager],
    ["customer", "/dashboard/customers/" + fixture.crm, manager], ["mail-dossier", "/dashboard/customers/" + fixture.independent, manager],
    ["leads", "/dashboard/leads", manager], ["settings", "/dashboard/mail/settings", sales],
    ["archive", "/dashboard/mail/archive", manager], ["archive-original", "/dashboard/mail/archive?id=" + fixture.archiveId, manager],
    ["inbox-original", "/dashboard/mail/" + fixture.ownId, sales],
    ["evidence", "/dashboard/mail/evidence?source=inbox&id=" + fixture.inboxId + "&account=" + fixture.inboxBox + "&generation=0", manager],
    ["users", "/console/users", admin], ["session", "/api/auth/session", sales], ["admin-session", "/api/admin/auth/session", admin],
    ["team", "/api/team/options", manager], ["api-customers", "/api/customers", manager], ["api-customer", "/api/customers/" + fixture.crm, manager],
    ["activities", "/api/customers/" + fixture.crm + "/activities", manager], ["contacts", "/api/customer-contacts?customerId=" + fixture.crm, manager],
    ["api-followups", "/api/followups", manager], ["api-leads", "/api/website-leads", manager],
    ["accounts", "/api/mail/accounts", sales], ["collection", "/api/mail/collection", sales],
    ["api-mail", "/api/mail/messages/" + fixture.ownId, sales], ["api-users", "/api/admin/users", admin],
    ["departments", "/api/admin/departments", admin], ["site-health", "/api/integrations/website/health", { authorization: "Bearer " + websiteToken }],
  ];
  for (const [name, path, headers] of routes) {
    await measure("http/" + name, async () => {
      const r = await fetch(origin + path, { headers, redirect: "manual" });
      assert.equal(r.status, 200, name);
      assert((await r.arrayBuffer()).byteLength > 0, name);
    });
  }

  const browser = await chromium.launch({ channel: "chrome", args: ["--disable-background-networking"] });
  try {
    for (const width of [1440, 390]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: "block" });
      await ctx.route(/^https?:\/\//, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
      const [name, ...parts] = managerCookie.split("=");
      await ctx.addCookies([{ name, value: parts.join("="), url: origin }]);
      const page = await ctx.newPage();
      for (const [label, path, selector] of [
        ["daily", dated, '[aria-label="询盘明细"]'],
        ["board", "/dashboard/followups", '[aria-label="工作清单"]'],
        ["lead-data", "/dashboard/leads", "tr[data-row-key]"],
      ]) {
        await measure("browser/" + width + "/" + label, async () => {
          const r = await page.goto(origin + path, { waitUntil: "domcontentloaded" });
          assert.equal(r.status(), 200);
          await page.locator(selector).first().waitFor({ state: "visible" });
        }, 7);
      }
      await ctx.close();
    }
  } finally { await browser.close(); }

  const { triageNewInquiries } = await import("../../../src/lib/customer-mail/inquiry-triage.ts");
  for (const platform of [false, true]) {
    await measure("worker/" + (platform ? "platform-preview" : "routine-preview"), async () => {
      const report = await triageNewInquiries({ apply: false, platform });
      assert.equal(report.state, "ok");
      assert(report.owners.length > 0);
    });
  }
  const size = {};
  for (const model of ["customer", "lead", "mailAccount", "mailMessage", "mailFolderMessage"]) size[model] = await db[model].count();
  console.log("CRM_BENCHMARK " + JSON.stringify({ size, results }));
}
