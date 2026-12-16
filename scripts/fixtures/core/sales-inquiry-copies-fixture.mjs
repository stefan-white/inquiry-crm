import assert from "node:assert/strict";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { getTeamUserContext } from "../../../src/lib/team-permissions.ts";
import { readDailyInquiries } from "../../../src/lib/customer-mail/daily.ts";
import { operationsStore } from "../../../src/lib/customer-mail/store.ts";
import { syncOperations } from "../../../src/lib/customer-mail/worker.ts";
import { platformNotice } from "../../../src/lib/customer-mail/platform-mail.ts";
import {
  PROMPT_VERSION,
  PLATFORM_PROMPT_VERSION,
} from "../../../src/lib/customer-mail/inquiry-ai-store.ts";
import {
  inquiryReviewFile,
  mailReviewSeal,
  recordMailReview,
} from "../../../src/lib/customer-mail/reviewed-inquiries.ts";

export async function salesInquiryCopiesFixture({
  db,
  owner,
  sales,
  rep,
  mail,
  archive,
  deposit,
  passed,
}) {
  assert.match(
    new URL(process.env.DATABASE_URL).pathname,
    /^\/crm_session_mail_[a-f0-9]+$/,
  );
  const store = await db.mailAccount.create({
    data: {
      userId: owner.id,
      email: rep.email,
      imapHost: rep.imapHost,
      password: "fixture-only",
    },
  });
  const date = "2019-02-07",
    at = new Date(date + "T04:00:00Z");
  const personalIds = [],
    sourceIds = [];
  const saved = await readFile(inquiryReviewFile()).catch((e) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  try {
    await db.user.update({
      where: { id: sales.id },
      data: { email: rep.email },
    });
    const ctx = await getTeamUserContext({ userId: String(sales.id) });
    const personal = (channel) =>
      readDailyInquiries(ctx, date, undefined, { channel });
    const outgoing = [
      {
        ...mail(
          9751,
          "buyer@mirror-fixture.invalid",
          rep,
          "The specification for batch K42 lists forty blue mounting cradles.",
          "Mounting layout",
        ),
        receivedAt: at,
      },
      {
        ...mail(
          9752,
          "notice@notice.alibaba.com",
          rep,
          "Buyer message concerning a conveyor.",
          "New inquiry from a buyer",
        ),
        receivedAt: at,
      },
    ];
    for (const m of outgoing) {
      const source = await archive(store, m);
      sourceIds.push(source.id);
      await deposit(rep, [m]);
      const local = await db.mailMessage.findFirstOrThrow({
        where: { userId: sales.id, accountId: rep.id, messageId: m.messageId },
      });
      personalIds.push(local.id);
    }
    await syncOperations("increment", { pages: 500, work: 10000 });
    const sqlite = operationsStore(true);
    let direct;
    try {
      const piece = sqlite
        .prepare(
          "SELECT mkey,peer,data FROM evidence WHERE src='archive' AND id=? AND json_extract(data,'$.author.author')=peer AND json_extract(data,'$.buyerRequest') IS NULL LIMIT 1",
        )
        .get(Number(sourceIds[0]));
      assert.ok(piece);
      direct = {
        mkey: piece.mkey,
        peer: piece.peer,
        seal: mailReviewSeal(
          piece.mkey,
          piece.peer,
          JSON.parse(piece.data).author.text,
        ),
      };
    } finally {
      sqlite.close();
    }
    const platform = platformNotice(
      {
        id: String(sourceIds[1]),
        box: String(store.id),
        at,
        mid: outgoing[1].messageId,
        sender: outgoing[1].fromAddress,
        kind: "inbox",
        subject: outgoing[1].subject,
        text: outgoing[1].textContent,
        html: "",
        to: { to: [{ address: rep.email }] },
      },
      "archive",
    );
    for (const [i, item] of [direct, platform].entries()) {
      await db.inquiryAiDecision.create({
        data: {
          userId: owner.id,
          accountId: store.id,
          src: "archive",
          sourceId: sourceIds[i],
          occurredAt: at,
          mkey: item.mkey,
          peer: item.peer,
          seal: item.seal,
          verdict: "inquiry",
          confidence: 1,
          reason: "operator private reason",
          title: "operator private title",
          need: "operator private needs",
          nextStep: "operator private note",
          model: "fixture",
          promptVersion: i ? PLATFORM_PROMPT_VERSION : PROMPT_VERSION,
        },
      });
    }
    for (const [i, channel] of ["direct", "platform"].entries()) {
      const result = await personal(channel);
      const row = result.rows.find(
        (x) => x.review?.seal === [direct, platform][i].seal,
      );
      assert.equal(row?.decidedBy, "ai");
      const link = new URL(row.href, "http://localhost");
      assert.equal(link.searchParams.get("id"), String(personalIds[i]));
      assert.equal(link.searchParams.get("account"), String(rep.id));
      assert.ok(!JSON.stringify(result).includes("operator private"));
    }
    await db.mailMessage.update({
      where: { id: personalIds[0] },
      data: { textContent: "Another message using the same envelope" },
    });
    assert.ok(
      !(await personal("direct")).rows.some(
        (x) => x.review?.seal === direct.seal,
      ),
    );
    await db.mailMessage.update({
      where: { id: personalIds[0] },
      data: { textContent: outgoing[0].textContent },
    });
    await db.mailAccount.update({
      where: { id: store.id },
      data: { archiveGeneration: store.archiveGeneration + 1 },
    });
    assert.ok(
      !(await personal("platform")).rows.some(
        (x) => x.review?.seal === platform.seal,
      ),
    );
    await db.mailAccount.update({
      where: { id: store.id },
      data: { archiveGeneration: store.archiveGeneration },
    });
    await db.mailAccount.update({ where: { id: rep.id }, data: { status: 0 } });
    assert.ok(
      !(await personal("platform")).rows.some(
        (x) => x.review?.seal === platform.seal,
      ),
    );
    await db.mailAccount.update({
      where: { id: rep.id },
      data: { status: rep.status },
    });
    await recordMailReview({
      owner: String(owner.id),
      mkey: direct.mkey,
      seal: direct.seal,
      action: "exclude",
      note: "operator private correction",
    });
    assert.ok(
      !(await personal("direct")).rows.some(
        (x) => x.review?.seal === direct.seal,
      ),
    );
    passed(
      "sales AI reuse for direct and platform originals: own proof link, identical body, active binding/generation and operator veto",
    );
  } finally {
    if (saved) await writeFile(inquiryReviewFile(), saved, { mode: 0o600 });
    else
      await unlink(inquiryReviewFile()).catch((e) => {
        if (e.code !== "ENOENT") throw e;
      });
    await db.inquiryAiDecision.deleteMany({
      where: { userId: owner.id, accountId: store.id },
    });
    await db.mailRuleReview.deleteMany({
      where: { messageId: { in: personalIds } },
    });
    await db.mailMessage.deleteMany({ where: { id: { in: personalIds } } });
    await db.mailFolderMessage.deleteMany({ where: { id: { in: sourceIds } } });
    await db.mailAccount.delete({ where: { id: store.id } });
    await db.mailAccount.update({
      where: { id: rep.id },
      data: { status: rep.status },
    });
    await db.user.update({
      where: { id: sales.id },
      data: { email: sales.email },
    });
    await syncOperations("rebuild", { pages: 500, work: 10000 });
  }
}
