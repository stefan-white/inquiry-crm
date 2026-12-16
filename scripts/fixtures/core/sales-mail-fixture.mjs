import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chromium } from "playwright-core";
import { ImapFlow } from "imapflow";
import {
  matchedSalesMail,
  salesMailBindings,
} from "../../../src/lib/customers/sales-mail.ts";
import { contactStates } from "../../../src/lib/customers/timeline.ts";
import { syncCustomerHistory } from "../../../src/lib/imap/sync.ts";
import { encrypt } from "../../../src/lib/crypto.ts";

export async function verifySalesMail({
  db,
  sales,
  owner,
  passwordHash,
  cred,
  passed,
  origin,
  managerCookie,
  salesCookie,
}) {
  const peer = "buyer@sales-match.invalid",
    at = new Date("2020-11-01T11:00:00Z");
  const third = await db.user.create({
    data: {
      username: "mail-no-custody",
      email: "mail-no-custody@fixture.invalid",
      passwordHash,
    },
  });
  const box = (userId, email, generation = 0) =>
    db.mailAccount.create({
      data: {
        userId,
        email,
        archiveGeneration: generation,
        imapHost: "192.0.2.1",
        password: encrypt(cred),
      },
    });
  const own = await box(sales.id, sales.email, 1),
    mirror = await box(owner.id, sales.email),
    unrelated = await box(third.id, sales.email);
  const former = await db.user.findUniqueOrThrow({
    where: { email: "former@staff.example.invalid" },
  });
  const oldBox = await box(former.id, former.email);
  assert.deepEqual(
    (await salesMailBindings(db, oldBox.id)).map((r) => r.accountId),
    [],
  );
  const sole = await db.customer.create({
    data: {
      userId: sales.id,
      ownerId: sales.id,
      customerName: "Mail fixture registered",
    },
  });
  await db.customerContact.create({
    data: {
      customerId: sole.id,
      userId: sales.id,
      name: "Synthetic fixture",
      email: peer,
    },
  });
  const other = await db.customer.create({
    data: {
      userId: owner.id,
      customerName: "Different owner same contact",
      email: peer,
    },
  });
  const event = (b, key, type, generation = b.archiveGeneration) =>
    db.inquiryMailEvent.create({
      data: {
        userId: b.userId,
        accountId: b.id,
        generation,
        fingerprint: createHash("sha256").update(key).digest("hex"),
        peer,
        type,
        reason: "fixture",
        subject: key,
        occurredAt: at,
      },
    });
  const personal = await event(own, "copied", "in");
  await event(mirror, "copied", "in");
  await event(mirror, "private sent subject", "out");
  await event(unrelated, "separate account", "in");
  await event(own, "old generation", "in", 0);
  const read = () => matchedSalesMail(db, sole.id, sales.id, false, 0, 20);
  await db.mailAccount.update({
    where: { id: mirror.id },
    data: { imapHost: "wrong-provider.example.invalid" },
  });
  assert.deepEqual(await salesMailBindings(db, mirror.id), []);
  await db.mailAccount.update({
    where: { id: mirror.id },
    data: { imapHost: own.imapHost },
  });
  const first = await read();
  assert.equal(first.total, 2);
  assert.equal(first.list.length, 2);
  assert(
    first.list.some(
      (r) =>
        r.title.endsWith("copied") &&
        r.originalHref?.includes("id=" + personal.id),
    ),
  );
  const mirrored = first.list.find((r) => r.title === "业务员发信");
  assert.equal(mirrored.originalHref, null);
  assert(!JSON.stringify(first.list).includes("private sent subject"));
  assert.equal(
    (await matchedSalesMail(db, sole.id, sales.id, false, 1, 1)).list.length,
    1,
  );
  assert.equal(
    (await matchedSalesMail(db, sole.id, third.id, false, 0, 20)).total,
    0,
  );
  assert.equal(
    (await contactStates([sole])).get(sole.id).lastMailAt,
    at.toISOString(),
  );
  assert.equal((await contactStates([other])).get(other.id).lastMailAt, null);
  const ambiguous = await db.customer.create({
    data: {
      userId: sales.id,
      email: peer,
      customerName: "Same owner same contact",
    },
  });
  assert.equal((await read()).total, 0);
  await db.customer.update({
    where: { id: ambiguous.id },
    data: { deletedAt: new Date() },
  });
  await db.customer.update({
    where: { id: sole.id },
    data: { ownerId: third.id },
  });
  assert.equal((await read()).total, 0);
  await db.customerCollaborator.create({
    data: { customerId: sole.id, userId: sales.id, createdBy: owner.id },
  });
  assert.equal((await read()).total, 2);
  await db.mailAccount.update({ where: { id: own.id }, data: { status: 0 } });
  assert.equal((await read()).total, 0);
  await db.mailAccount.update({ where: { id: own.id }, data: { status: 1 } });
  passed(
    "sales history matches unique accessible contacts including old manager-held mirrors; roles, current bindings, deduplication, reassignment and original isolation",
  );
  const now = new Date();
  now.setMilliseconds(0);
  const plan = (b) =>
    db.collectionPlan.create({
      data: {
        accountId: b.id,
        userId: b.userId,
        enabled: true,
        enabledAt: now,
        nextRunAt: now,
        replayAt: new Date(+now + 86400000),
        connectionVersion: b.connectionVersion,
      },
    });
  const message = (b, key) =>
    db.mailMessage.create({
      data: {
        userId: b.userId,
        accountId: b.id,
        messageId: key,
        fromAddress: peer,
        subject: key,
        receivedAt: now,
      },
    });
  const current = await message(own, "current personal"),
    stale = await message(own, "old inbox"),
    managed = await message(mirror, "manager copy");
  await db.mailFolderMessage.create({
    data: {
      userId: sales.id,
      accountId: own.id,
      version: 1,
      folderKey: "b".repeat(64),
      folder: "INBOX",
      kind: "inbox",
      validity: 1n,
      uid: 1,
      messageId: current.messageId,
      subject: current.subject,
      sender: peer,
      recipients: {},
      occurredAt: now,
      text: "",
      html: "",
    },
  });
  const oldList = ImapFlow.prototype.list;
  try {
    ImapFlow.prototype.list = async () => [];
    const personalPlan = await plan(own);
    await syncCustomerHistory(personalPlan, own, () => {
      throw Error("unexpected archive");
    });
    await syncCustomerHistory(await plan(mirror), mirror, () => {
      throw Error("unexpected archive");
    });
    const link = async (m) =>
      (await db.mailMessage.findUniqueOrThrow({ where: { id: m.id } }))
        .customerId;
    assert.equal(await link(current), sole.id);
    assert.equal(await link(stale), null);
    assert.equal(await link(managed), null);
    assert.equal(
      await db.customerActivity.count({
        where: { relatedId: managed.id, relatedType: "mail_received" },
      }),
      0,
    );
    // Replay makes the same decision without creating a second activity.
    await syncCustomerHistory(personalPlan, own, () => {
      throw Error("unexpected archive");
    });
    assert.equal(
      await db.customerActivity.count({
        where: { relatedId: current.id, relatedType: "mail_received" },
      }),
      1,
    );
  } finally {
    ImapFlow.prototype.list = oldList;
  }
  passed(
    "real history worker links only current inbox originals and leaves same-address manager copies read-only on replay",
  );
  await verifySalesMailPages({
    db,
    sales,
    owner,
    own,
    mirror,
    origin,
    managerCookie,
    salesCookie,
    passed,
  });
}

async function verifySalesMailPages({
  db,
  sales,
  owner,
  own,
  mirror,
  origin,
  managerCookie,
  salesCookie,
  passed,
}) {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--disable-background-networking", "--disable-component-update"],
  });
  async function session(cookie, width) {
    const context = await browser.newContext({
      viewport: { width, height: width === 390 ? 844 : 1000 },
      isMobile: width === 390,
      hasTouch: width === 390,
      serviceWorkers: "block",
    });
    const [name, value] = cookie.split("=");
    await context.addCookies([{ name, value, url: origin }]);
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    );
    return context;
  }
  try {
    for (const width of [1440, 390]) {
      const manager = await session(managerCookie, width),
        rep = await session(salesCookie, width);
      try {
        const address = "buyer-" + width + "@ui-match.invalid",
          at = new Date("2021-04-11T13:00:00Z");
        const create = await manager.request.post(origin + "/api/customers", {
          data: {
            customerName: "Hand over customer " + width,
            email: address,
            ownerId: String(owner.id),
          },
        });
        assert.equal(create.status(), 200);
        const id = (await create.json()).data.id;
        const resource = origin + "/api/customers/" + id + "/activities";
        assert.equal(
          (await rep.request.get(resource + "?channel=matched")).status(),
          404,
        );
        const archive = async (box, version, text) =>
          db.mailFolderMessage.create({
            data: {
              userId: box.userId,
              accountId: box.id,
              version,
              folderKey: "a".repeat(64),
              folder: "INBOX",
              kind: "inbox",
              validity: 1n,
              uid: width,
              messageId: "ui-" + width,
              subject: text,
              sender: address,
              recipients: {},
              occurredAt: at,
              text,
              html: "",
            },
          });
        const stale = await archive(
          own,
          0,
          "OBSOLETE FIXTURE ORIGINAL " + width,
        );
        const privateArchive = await archive(
          mirror,
          mirror.archiveGeneration,
          "PRIVATE MANAGER ORIGINAL " + width,
        );
        const insert = (box, peer, subject, archiveId = null) =>
          db.inquiryMailEvent.create({
            data: {
              userId: box.userId,
              accountId: box.id,
              generation: box.archiveGeneration,
              archiveId,
              fingerprint: createHash("sha256").update(subject).digest("hex"),
              peer,
              type: "in",
              reason: "synthetic evidence",
              subject,
              occurredAt: at,
            },
          });
        const visible = await insert(
          own,
          address,
          "Own visible event " + width,
          stale.id,
        );
        const hidden = await insert(
          mirror,
          address,
          privateArchive.subject,
          privateArchive.id,
        );
        await insert(
          own,
          "different@ui-match.invalid",
          "Different address same domain " + width,
        );
        const mgrPage = await manager.newPage();
        await mgrPage.goto(origin + "/dashboard/customers/" + id);
        await mgrPage.getByRole("button", { name: "编辑档案" }).click();
        const dialog = mgrPage.getByRole("dialog");
        await dialog.getByLabel("所属业务员").selectOption(String(sales.id));
        const save = mgrPage.waitForResponse(
          (r) =>
            r.request().method() === "PUT" &&
            new URL(r.url()).pathname === "/api/customers/" + id,
        );
        await dialog.locator(".ant-modal-footer .ant-btn-primary").click();
        assert.equal((await save).status(), 200);
        const repPage = await rep.newPage();
        await repPage.goto(origin + "/dashboard/customers/" + id);
        const mail = repPage.getByRole("region", { name: "客户邮件往来" });
        await mail.getByText("自动匹配往来", { exact: true }).click();
        const list = mail.getByRole("article");
        await list.filter({ hasText: visible.subject }).waitFor();
        assert.equal(await list.count(), 2);
        assert(!(await mail.innerText()).includes(privateArchive.subject));
        assert(
          !(await mail.innerText()).includes("Different address same domain"),
        );
        const response = await rep.request.get(resource + "?channel=matched");
        assert.equal(response.status(), 200);
        const output = (await response.json()).data;
        assert.equal(output.total, 2);
        assert(!JSON.stringify(output).includes(privateArchive.subject));
        assert.equal(
          output.list.find((x) => x.id === String(hidden.id)).originalHref,
          null,
        );
        await mail.getByRole("link", { name: "查看邮件依据" }).click();
        await repPage.waitForURL(
          (url) =>
            url.pathname === "/dashboard/mail/evidence" &&
            url.searchParams.get("id") === String(visible.id),
        );
        await repPage.getByRole("heading", { name: visible.subject }).waitFor();
        await repPage.getByText("当前邮箱归档中未能核实对应原件。").waitFor();
        assert.equal(await repPage.locator("pre").count(), 0);
        await repPage.getByRole("link", { name: "返回来源" }).click();
        await repPage.waitForURL(url => url.pathname === "/dashboard/customers/" + id &&
          url.searchParams.get("mailView") === "matched" && url.hash === "#customer-mail-records");
        const privatePage = await rep.request.get(
          origin + "/dashboard/mail/archive?id=" + privateArchive.id,
        );
        assert(!(await privatePage.text()).includes(privateArchive.subject));
        const hiddenEvidence = await rep.request.get(
          origin +
            "/dashboard/mail/evidence?source=event&account=" +
            mirror.id +
            "&id=" +
            hidden.id +
            "&generation=" +
            mirror.archiveGeneration,
        );
        assert.equal(hiddenEvidence.status(), 404);
        const revoke = await manager.request.put(
          origin + "/api/customers/" + id,
          { data: { ownerId: String(owner.id) } },
        );
        assert.equal(revoke.status(), 200);
        for (const channel of ["matched", "mail", "archive", ""]) {
          assert.equal(
            (await rep.request.get(resource + "?channel=" + channel)).status(),
            404,
          );
        }
        passed(
          "manager assigns a newly registered customer; salesperson opens own matched evidence, cannot open a manager mirror or stale generation, and loses access after reassignment at " +
            width +
            "px",
        );
      } finally {
        await manager.close();
        await rep.close();
      }
    }
  } finally {
    await browser.close();
  }
}
