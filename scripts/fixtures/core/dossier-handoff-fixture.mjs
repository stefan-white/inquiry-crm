import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFollowupWork } from "../../../src/lib/customer-mail/followup-work.ts";
import { chromium } from "playwright-core";
import { getTeamUserContext } from "../../../src/lib/team-permissions.ts";
import { prepareHandoff } from "../../../src/lib/customer-mail/dossier-handoff.ts";
import { persistFetchedMessages } from "../../../src/lib/imap/sync.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { operationsStore } from "../../../src/lib/customer-mail/store.ts";

export async function verifyDossierHandoff({
  db,
  owner,
  sales,
  former,
  api,
  login,
  origin,
  passed,
}) {
  assert.match(
    new URL(process.env.DATABASE_URL).pathname,
    /^\/crm_session_mail_[a-f0-9]+$/,
  );
  const box = await db.mailAccount.findFirstOrThrow({
    where: { userId: owner.id, email: "former@staff.example.invalid", deletedAt: null },
  });
  const ctx = await getTeamUserContext({ userId: String(owner.id) });
  const manager = await login(owner),
    rep = await login(sales);
  const buyer = (width) => "purchasing@fixture-handoff-" + width + ".invalid";
  const peers = [buyer(1440), buyer(390), "shared@handoff-conflict.invalid"];
  const company = "示例汽车装配厂";
  const registered = await db.customer.create({
    data: {
      customerName: company,
      contactName: "项目采购组", country: "德国", interestedProduct: "焊装夹具",
      nextAction: "确认设备尺寸后更新报价",
      email: buyer(390),
      userId: owner.id,
      ownerId: owner.id,
    },
  });
  await db.followupRecord.create({data: {
    customerId: registered.id, userId: owner.id, followupAt: new Date(), content: "已向采购组说明夹具报价",
    customerFeedback: "客户希望先核对尺寸图",
  }});
  await db.followupRecord.createMany({data: Array.from({length:10}, (_,i) => ({
    customerId: registered.id, userId: owner.id, followupAt: new Date(Date.UTC(2025,0,i+1)),
    content: "Fixture prior contact " + i,
  }))});
  const others = await db.customer.createMany({
    data: ["One", "Two"].map((n) => ({
      customerName: "Shared candidate " + n,
      email: peers[2],
      userId: owner.id,
    })),
  });
  assert.equal(others.count, 2);
  const makeMail = (peer, i) => ({
    uid: 14001 + i,
    messageId: "<handoff-" + i + "@synthetic.invalid>",
    fromAddress: peer,
    fromName: "Fixture Buyer",
    toAddress: [{ address: box.email }],
    ccAddress: [],
    subject: "Request a quotation for vehicle assembly fixtures",
    textContent:
      "Please quote 20 welding fixtures for our assembly plant. Please send the lead time and technical specifications.",
    htmlContent: null,
    receivedAt: new Date(Date.UTC(2026, 0, 14, 3, i)),
  });
  await persistFetchedMessages({
    userId: owner.id,
    accountId: box.id,
    mailboxVersion: box.connectionVersion,
    messages: peers.map(makeMail),
  });
  await syncOperations("increment", { pages: 100, work: 5000 });
  const store = operationsStore(true);
  let ids;
  try {
    ids = peers.map(
      (peer) =>
        store.prepare("SELECT dossier FROM membership WHERE peer=?").get(peer)
          .dossier,
    );
  } finally {
    store.close();
  }
  const propose = (id) => prepareHandoff(ctx, id);
  const path = "/api/followups/handoffs";
  const body = (p) => ({
    action: "assign",
    dossierId: p.dossierId,
    stamp: p.stamp,
    previousOwner: p.previousOwner,
    previousReceipt: p.previousReceipt,
    customerId: p.customerId,
    target: String(sales.id),
    operationKey: randomUUID(),
  });
  const first = await propose(ids[0]),
    matched = await propose(ids[1]),
    shared = await propose(ids[2]);
  assert(first && first.customerId === null && !first.ambiguous);
  assert.equal(matched.customerId, String(registered.id));
  assert(shared.ambiguous);
  for (const payload of [
    body(shared),
    { ...body(first), target: String(former.id) },
    { ...body(matched), previousOwner: String(former.id) },
  ])
    assert.equal((await api(path, manager, "POST", payload)).status, 409);
  assert.equal((await api(path, rep, "POST", body(first))).status, 403);
  for (const [i, peer] of peers.slice(0, 2).entries()) {
    const board = await readFollowupWork(ctx, { queue: "former", q: peer });
    assert(
      board.items.some((t) => t.handoffId === ids[i]),
      "fixture customer must be in FormerSales queue: " +
        JSON.stringify(board.items.map((t) => [t.title, t.handoffId])),
    );
  }
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--disable-background-networking"],
  });
  async function signedIn(width, cookie) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      isMobile: width < 600,
      serviceWorkers: "block",
    });
    await context.addCookies([
      {
        name: cookie.split("=")[0],
        value: cookie.slice(cookie.indexOf("=") + 1),
        url: origin,
      },
    ]);
    return { context, page: await context.newPage() };
  }
  try {
    for (const [i, width] of [1440, 390].entries()) {
      const m = await signedIn(width, manager),
        s = await signedIn(width, rep);
      const proposal = [first, matched][i];
      await m.page.goto(
        origin +
          "/dashboard/followups?queue=former&q=" +
          encodeURIComponent(peers[i]),
      );
      // Registered customers may display their company instead of the contact email.
      if (!(await m.page.locator("details summary").count()))
        await m.page.goto(
          origin +
            "/dashboard/followups?queue=former&q=" +
            encodeURIComponent(proposal.title),
        );
      const record = m.page.locator("article").filter({
        has: m.page.locator('a[href$="/handoffs/' + ids[i] + '"]'),
      });
      const preview = async (step) => {
        const dir = process.env.CRM_HANDOFF_SCREENSHOTS;
        if (!dir) return;
        await mkdir(dir, { recursive:true });
        await m.page.screenshot({ path: join(dir, width + "-" + step + ".png") });
        if (width === 390 && step === "detail") {
          await m.page.setViewportSize({width:1440,height:900});
          await m.page.screenshot({path:join(dir,"registered-desktop.png")});
          await m.page.setViewportSize({width,height:900});
        }
      };
      await preview("list");
      const open = record.getByRole("link", {name:"查看资料并交接 →"});
      assert(await open.isVisible());
      await open.focus();
      await open.press("Enter");
      await m.page.getByRole("heading", {name:"客户资料",exact:true}).waitFor();
      await m.page.getByRole("link", {name:"查看往来原件 ↗"}).first().waitFor();
      await preview("detail");
      assert(await m.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await m.page.getByRole("navigation", {name:"本页导航"}).getByRole("link", {name:"人工跟进"}).click();
      await m.page.waitForURL(/#followups$/);
      if (i === 1) {
        await m.page.getByText("已向采购组说明夹具报价", {exact:true}).waitFor();
        await m.page.getByRole("navigation",{name:"人工跟进分页"}).getByText("下一页").click();
        await m.page.getByText("Fixture prior contact 0",{exact:true}).waitFor();
      }
      else assert(!(await m.page.locator("main").innerText()).includes("已向采购组说明夹具报价"));
      await m.page.getByRole("navigation", {name:"本页导航"}).getByRole("link", {name:"指定接手人 ↓"}).click();
      await m.page.waitForURL(/#handoff$/);
      assert(await m.page.getByRole("button", {name:"确认指定接手人"}).isDisabled());
      await m.page.getByLabel("接手业务员").selectOption(String(sales.id));
      await m.page.getByRole("checkbox").check();
      await preview("confirm");
      const saving = m.page.waitForRequest(
        (req) => req.url() === origin + path && req.method() === "POST",
      );
      await m.page.getByRole("button", { name: "确认指定接手人" }).click();
      const sent = (await saving).postDataJSON();
      await m.page.waitForURL(origin + "/dashboard/followups/handoffs");
      const retry = await api(path, manager, "POST", sent);
      assert.equal(retry.status, 200);
      assert.equal(
        (
          await api(path, manager, "POST", {
            ...sent,
            target: String(former.id),
          })
        ).status,
        409,
      );
      const saved = await db.dossierHandoff.findUniqueOrThrow({
        where: { operationKey: sent.operationKey },
      });
      assert.equal(saved.ownerId, sales.id);
      assert.equal(saved.createdCustomer, i === 0);
      assert.equal(
        (
          await db.customer.findUniqueOrThrow({
            where: { id: saved.customerId },
          })
        ).ownerId,
        sales.id,
      );
      if (i === 1) assert.equal(saved.customerId, registered.id);
      const assignedCustomer = await db.customer.findUniqueOrThrow({
        where: { id: saved.customerId },
      });
      await s.page.goto(origin + "/dashboard/followups");
      await s.page.getByRole("link", { name: "我的客户交接" }).click();
      const receipt = s.page.getByRole("article").filter({
        has: s.page.locator(
          'a[href="/dashboard/customers/' + saved.customerId + '"]',
        ),
      });
      await receipt.getByRole("button", { name: "确认我已接手" }).click();
      await receipt.getByText(/已接手 ·/).waitFor();
      await receipt.getByRole("link").click();
      await s.page.getByRole("button", { name: "编辑档案" }).waitFor();
      const ownList = await (
        await api(
          "/dashboard/followups?queue=unplanned&q=" +
            encodeURIComponent(assignedCustomer.customerName),
          rep,
        )
      ).text();
      assert(ownList.includes(assignedCustomer.customerName));
      assert.equal(
        await db.customerActivity.count({
          where: { customerId: saved.customerId, title: "业务员确认接手" },
        }),
        1,
      );
      const receiptPage = await (
        await api("/dashboard/followups/handoffs", rep)
      ).text();
      assert(!receiptPage.includes("/dashboard/mail/evidence?"));
      await m.context.close();
      await s.context.close();
      passed(
        "FormerSales dossier to current salesperson, exact registration, scoped acceptance and retry at " +
          width +
          "px",
      );
    }
  } finally {
    await browser.close();
  }
}
