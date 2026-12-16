import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { ImapFlow } from "imapflow";
import { fetchNewMessages, resolveReceivedAt } from "../../../src/lib/imap/client.ts";
import { indexedRows } from "../../../src/lib/customer-mail/inquiry-triage.ts";
import { collapseAiRepeats, repeatWindow, requestFingerprint } from "../../../src/lib/customer-mail/inquiry-repeats.ts";
import { buyerQuoteForForward, matchOperatorForwards, retainForwardOriginal } from "../../../src/lib/customer-mail/operator-forwards.ts";
import { channelOf } from "../../../src/lib/customer-mail/inquiry-channel.ts";
import { platformNotice } from "../../../src/lib/customer-mail/platform-mail.ts";
import { decisionsForView, mergeReviews } from "../../../src/lib/customer-mail/reviewed-inquiries.ts";

const day = 86_400_000;
const base = Date.UTC(2023, 11, 31, 16); // New Year's midnight in Shanghai.
const iso = offset => new Date(base + offset).toISOString();

// ca69a18: the parser and IMAP envelope can disagree, independently of calendar boundaries.
test("received time follows the first valid source and warns only beyond 24 hours", t => {
  t.mock.timers.enable({ apis: ["Date"], now: base });
  const warn = t.mock.method(console, "warn", () => {});
  const dates = [null, new Date(NaN), ...[-day - 1, -day, -1, 0, 1, day, day + 1].map(n => new Date(base + n))];
  for (const envelopeDate of dates) {
    for (const parsedDate of dates) {
      warn.mock.resetCalls();
      const valid = [envelopeDate, parsedDate].filter(value => value && Number.isFinite(+value));
      const result = resolveReceivedAt({ envelopeDate, parsedDate, uid: 1 });
      assert.equal(+result, valid.length ? +valid[0] : base);
      assert.equal(warn.mock.callCount(), Number(valid.length === 2 && Math.abs(valid[0] - valid[1]) > day));
    }
  }
});

// 811a811: evaluate the production SQLite query independently against its eligibility contract.
test("routine triage includes late arrivals by source, while explicit dates remain strict", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE sources(src TEXT,id INTEGER,box TEXT,mkey TEXT,disposition TEXT);
      CREATE TABLE evidence(src TEXT,id INTEGER,kind TEXT,mkey TEXT,at TEXT,peer TEXT,data TEXT)`);
    const source = db.prepare("INSERT INTO sources VALUES (?,?,?,?,?)");
    const evidence = db.prepare("INSERT INTO evidence VALUES (?,?,?,?,?,?,?)");
    const rows = [];
    for (const src of ["inbox", "archive"]) {
      for (let id = 1; id <= 8; id++) {
        const key = src + id;
        const box = id === 8 ? "hidden" : "visible";
        const at = iso([-day, -1, 0, 1][id % 4]);
        source.run(src, id, box, key, "active");
        evidence.run(src, id, "in", key, at, "buyer", '{"author":{"author":"buyer"}}');
        rows.push({ key, src, id, box, at });
      }
    }
    for (const inbox of [0, 1, 5, 8]) {
      for (const archive of [0, 2, 6, 8]) {
        for (const since of [iso(-1), iso(0), iso(1)]) {
          for (const window of [null, { since, inbox, archive }]) {
            const expected = rows.filter(r => r.box === "visible" &&
              (r.at >= since || (window && r.id > window[r.src])));
            const { rows: actual } = indexedRows(db, ["visible"], since, window);
            assert.deepEqual(actual.map(r => r.mkey).sort(), expected.map(r => r.key).sort(),
              JSON.stringify({ since, window }));
          }
        }
      }
    }
  } finally {
    db.close();
  }
});

// 6e1815c: exact wording, project subject and elapsed time all matter for direct inquiries.
test("direct AI inquiries merge iff the buyer, full request, project and seven-day window agree", () => {
  const text = "Our assembly plant needs forty mounting cradles for the incoming robot cell and transfer station.";
  const first = { key: "first", kind: "邮件询盘", decidedBy: "ai", peer: "a@example.invalid",
    originalSubject: "Project A", at: iso(0), requestFingerprint: requestFingerprint(text) };
  for (const peer of [first.peer, "b@example.invalid"]) {
    for (const subject of [first.originalSubject, "Project B"]) {
      for (const wording of [text, text.replace("forty", "six"), text + "〔略〕"]) {
        for (const delta of [1, repeatWindow - 1, repeatWindow, repeatWindow + 1]) {
          const second = { ...first, key: "second", peer, originalSubject: subject,
            requestFingerprint: requestFingerprint(wording), at: iso(delta) };
          const merge = peer === first.peer && subject === first.originalSubject && wording === text && delta < repeatWindow;
          for (const items of [[first, second], [second, first]]) {
            assert.deepEqual(collapseAiRepeats(items).map(x => x.key), merge ? ["first"] : ["first", "second"],
              JSON.stringify({ peer, subject, wording, delta }));
          }
        }
      }
    }
  }
});

// aac268d: forwarding a merged form must still find the counted request's handoff.
test("a merged form proves transfer only with its own quotation, recipient evidence and time", () => {
  for (const quantity of [7, 20, 75]) {
    const body = `Our factory needs ${quantity} pallet transfer units for our existing welding line under specification Z97.`;
    const make = (key, kind, offset) => {
      const item = { key, peer: key + "@example.invalid", aiCustomer: "same customer", decidedBy: "ai", kind,
        originalSubject: kind === "网站表单" ? "Website inquiry" : "Equipment RFQ", at: iso(offset),
        originalMessageId: "<" + key + "@example.invalid>", need: "Generated summary", requestFingerprint: requestFingerprint(body) };
      return { ...item, forwardOriginals: [{ ...item, quote: buyerQuoteForForward(body) }] };
    };
    const first = make("direct", "邮件询盘", 0);
    const form = make("form", "网站表单", day);
    const rows = collapseAiRepeats([form, first], retainForwardOriginal);
    assert.deepEqual(rows.map(r => r.key), [first.key]);
    const operationsBox = "operations-one@staff.example.invalid";
    const active = new Set(["repone@staff.example.invalid"]);
    for (const delta of [-1, 0, 1]) {
      for (const quoted of [body, body.replace(String(quantity), "999")]) {
        for (const cc of [[], [{ address: "other@example.invalid" }]]) {
          const sent = { id: 1, sender: "operator@example.invalid", occurredAt: new Date(base + day + delta),
            subject: "Fwd: Website inquiry", recipients: { to: [{ address: operationsBox }], cc },
            text: form.peer + "\n> " + quoted, html: "" };
          const { matches } = matchOperatorForwards(rows, [sent], active);
          const proofs = matches.get(first.key) || [];
          assert.deepEqual(proofs.map(p => p.people), delta >= 0 && quoted === body ? [cc.length ? [] : [operationsBox]] : []);
        }
      }
    }
  }
});

// cb91b33 and 4a10280: preserve identity across storage copies and route both platforms consistently.
test("platform notice mirrors keep their identity, independent requests and channels stay distinct", () => {
  for (const domain of ["alibaba.com", "made-in-china.com"]) {
    for (const prefix of ["", "notice.", "buyer.notify."]) {
      for (let project = 1; project <= 8; project++) {
        const row = { id: "1", box: "10", sender: "message@" + prefix + domain, mid: `<p${project}@fixture.invalid>`,
          subject: "New buyer message", text: "Request for project " + project, html: null, to: [], at: new Date(base), kind: "inbox" };
        const original = platformNotice(row, "inbox");
        const mirror = platformNotice({ ...row, id: "2", box: "11", to: { to: [] } }, "archive");
        assert.ok(original);
        assert.equal(mirror.mkey, original.mkey);
        assert.equal(mirror.seal, original.seal);
        assert.equal(channelOf({ key: "mail/" + project, source: original.source }), "platform");
        assert.equal(channelOf({ key: "mail/" + project, source: "直接来信" }), "direct");
        assert.notEqual(platformNotice({ ...row, mid: "<other@fixture.invalid>" }, "inbox").mkey, original.mkey);
        assert.notEqual(platformNotice({ ...row, text: row.text + " revised" }, "inbox").seal, original.seal);
      }
    }
  }
});

// 1800912: restricting which originals a view reads must retain its manual and AI decisions.
test("display filtering preserves every combination of manual override and AI verdict", () => {
  for (const action of [null, "include", "exclude"]) {
    for (const verdict of ["inquiry", "not_inquiry", "uncertain"]) {
      const d = { seal: "s", mkey: "m", verdict };
      const rules = new Map(action ? [[d.seal, { ...d, action }]] : []);
      for (const view of ["inquiries", "followups", "all"]) {
        const visible = decisionsForView(rules, [d], view);
        const included = action ? action === "include" : verdict === "inquiry";
        const uncertain = !action && verdict === "uncertain";
        assert.equal(visible.length, Number(view === "all" || included || (view === "followups" && uncertain)));
        for (const peer of ["buyer@example.invalid", "platform:alibaba"]) {
          for (const channel of ["direct", "platform"]) {
            const [actual] = decisionsForView(rules, [{ ...d, peer }], view, channel);
            const queueMatches = (channel === "platform") === (peer === "platform:alibaba");
            assert.equal(Boolean(actual), view === "all" || included || (view === "followups" && uncertain && queueMatches));
          }
        }
        const effective = mergeReviews(rules, visible);
        assert.equal(effective.includedKeys.length, Number(included));
        assert.equal(effective.uncertain.length, Number(uncertain && view !== "inquiries"));
      }
    }
  }
});

// fa8b58f and ca69a18: the real client must request the fields it uses and increment by actual UID.
test("incremental fetch uses sparse UIDs and the envelope timestamp over the wire", async t => {
  const prototype = ImapFlow.prototype;
  let mailbox = [];
  t.mock.method(prototype, "connect", async function () {
    this.mailbox = { exists: mailbox.length, uidNext: (mailbox.at(-1) ?? 0) + 1, uidValidity: 1n };
  });
  t.mock.method(prototype, "logout", async () => {});
  t.mock.method(prototype, "getMailboxLock", async () => ({ release() {} }));
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(prototype, "fetch", async function* (range, query, options) {
    const [lo, hi] = range.split(":").map(Number);
    for (const [seq, uid] of mailbox.entries()) {
      const n = options?.uid ? uid : seq + 1;
      if (n >= lo && n <= hi) {
        const thread = seq === 1 ? "In-Reply-To: <exact@fixture.invalid>\r\n" :
          seq === 2 ? "References: <older@fixture.invalid> <newer@fixture.invalid>\r\n" : "";
        yield { uid, envelope: query.envelope ? { date: new Date(base + uid * 1000) } : undefined,
          source: Buffer.from(`Date: Sun, 01 Jan 2023 00:00:00 +0000\r\n${thread}Subject: Fixture\r\n\r\nTest.`) };
      }
    }
  });
  // A literal address skips DNS; all transport methods are replaced before constructing the client.
  const originalEndpoints = process.env.CRM_IMAP_ALLOWED_ENDPOINTS;
  process.env.CRM_IMAP_ALLOWED_ENDPOINTS = "192.0.2.1:993";
  t.after(() => {
    if (originalEndpoints === undefined) delete process.env.CRM_IMAP_ALLOWED_ENDPOINTS;
    else process.env.CRM_IMAP_ALLOWED_ENDPOINTS = originalEndpoints;
  });
  const config = { host: "192.0.2.1", port: 993, secure: true, user: "fixture", password: "fixture" };
  for (const stride of [1, 4, 51]) {
    mailbox = [2, 2 + stride, 2 + 2 * stride];
    for (const cursor of [0, 2, 3, mailbox.at(-1), mailbox.at(-1) + 1]) {
      const expected = mailbox.filter(uid => uid > cursor);
      const result = await fetchNewMessages(config, cursor, { savedUidValidity: 1n });
      assert.deepEqual(result.messages.map(m => m.uid), expected, JSON.stringify({ stride, cursor }));
      assert.deepEqual(result.messages.map(m => +m.receivedAt), expected.map(uid => base + uid * 1000));
      assert.deepEqual(result.messages.map(m => m.isThreadReply), expected.map(uid => uid !== mailbox[0]));
      assert.equal(result.maxSeenUid, Math.max(cursor, ...expected));
    }
  }
});

// 02ebe7c: merging one WhatsApp lead must retain all its mail handoff evidence.
test("merged WhatsApp inquiries use the earliest time and preserve every linked original for handoff", async () => {
  // Prisma constructs its client on import. mergeWhatsApp itself performs no database I/O.
  const before = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "mysql://fixture@127.0.0.1:1/disposable";
  try {
    const { mergeWhatsApp } = await import("../../../src/lib/customer-mail/whatsapp.ts");
    for (let count = 1; count <= 4; count++) {
      const mail = Array.from({ length: count }, (_, i) => ({ key: "mail/" + i, at: iso(i * day),
        kind: "邮件询盘", originalMessageId: "<" + i + "@example.invalid>", href: "/dashboard/mail/evidence?id=" + i }));
      for (const when of [-day, 0, day]) {
        for (const byId of [false, true]) {
          const row = { id: "73", at: iso(when), href: "/dashboard/customers/7", customerKey: "7", historical: true,
            messageIds: byId ? mail.map(m => m.originalMessageId) : [], matches: byId ? [] : mail.map(({ key, at }) => ({ key, at })) };
          for (const items of [mail, [...mail].reverse()]) {
            for (const handoff of [false, true]) {
              const [start, end] = [new Date(base - 2 * day), new Date(base + 5 * day)];
              const list = mergeWhatsApp(items, [row], start, end, handoff);
              assert.equal(list.length, 1);
              assert.equal(list[0].at, iso(Math.min(0, when)));
              assert.equal(list[0].kind, when < 0 ? "WhatsApp" : "邮件询盘");
              if (handoff) assert.deepEqual(list[0].whatsappHandoff.mail.map(m => m.key), mail.map(m => m.key));
              else assert.equal(list[0].whatsappHandoff, undefined);
            }
          }
        }
      }
    }
  } finally {
    if (before === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = before;
  }
});

test("discarding an old primary contact clears only fields still mirroring that contact", async () => {
  const { clearPrimaryMirror } = await import("../../../src/lib/primary-contact.ts");
  const fields = ["contactName", "email", "phone", "whatsapp"];
  for (let nullable = 0; nullable < 8; nullable++) {
    const values = ["Previous name", ...fields.slice(1).map((key, i) => nullable & (1 << i) ? null : "old-" + key)];
    const [name, email, phone, whatsapp] = values;
    for (let matrix = 0; matrix < 3 ** fields.length; matrix++) {
      const parent = { id: 42n };
      const expected = {};
      fields.forEach((field, i) => {
        const state = Math.floor(matrix / 3 ** i) % 3;
        parent[field] = [null, "manual-" + field, values[i]][state];
        expected[field] = state === 2 ? null : parent[field];
      });
      const customer = {
        findUniqueOrThrow: async ({ where }) => { assert.equal(where.id, parent.id); return parent; },
        update: async ({ where, data }) => { assert.equal(where.id, parent.id); Object.assign(parent, data); },
      };
      const source = { customerId: parent.id, name, email, phone, whatsapp };
      await clearPrimaryMirror({ customer }, source);
      await clearPrimaryMirror({ customer }, source);
      assert.deepEqual(parent, { id: 42n, ...expected });
    }
  }
});

test("website retries preserve source and identity across key order, tracking order, and ID case", async () => {
  const { WEBSITE_SITES, buildWebsiteLeadNo, normalizeWebsiteSource, websiteHash } = await import("../../../src/lib/website-lead-ingest.ts");
  const id = "00000000-0000-4000-8000-000000000002";
  const identities = new Set();
  for (const site of WEBSITE_SITES) {
    for (const owner of [1n, 99n, 2n ** 53n + 1n]) {
      const key = buildWebsiteLeadNo(id, owner, site);
      assert(!identities.has(key));
      identities.add(key);
      assert.equal(buildWebsiteLeadNo(id.toUpperCase(), owner, site), key);
      const source = normalizeWebsiteSource({ source: site, pageUrl: "https://" + site + "/?utm_source=expo&utm_medium=mail" });
      for (const host of [site, "www." + site]) {
        for (const query of ["utm_medium=mail&utm_source=expo", "extra=1&utm_source=expo&utm_medium=mail#ignored"]) {
          const retry = normalizeWebsiteSource({ source: site, siteKey: site, pageUrl: "https://" + host + "/?" + query });
          assert.deepEqual(retry, source);
          assert.equal(websiteHash({ source, id }), websiteHash({ id, source: retry }));
        }
      }
      assert.throws(() => normalizeWebsiteSource({ source: site, siteKey: site, pageUrl: "https://" + WEBSITE_SITES.find(s => s !== site) }));
    }
  }
});
