import assert from "node:assert/strict";
import { test } from "node:test";
import { morningPriorities, morningPriority } from "../../../src/lib/customer-mail/morning-priority.ts";

const rank = (detail, label = "往来来信", newInquiry = false) =>
  morningPriorities[morningPriority({ label, detail, newInquiry })];

test("dated commitments, core inquiries and evidenced progress have distinct priorities", () => {
  assert.equal(rank("Customs clearance is due tomorrow."), "已明确的项目硬节点");
  assert.equal(rank("安装到场最迟 12 月 8 日"), "已明确的项目硬节点");
  assert.equal(rank("Please quote a final assembly line.", "邮件询盘", true), "主营新询盘");
  assert.equal(rank("Revised drawings submitted."), "已有项目进展");
  assert.equal(rank("Confirmed receipt of your message."), "其他业务线索");
});

test("tentative dates and forwarded text cannot promote a hard milestone", () => {
  assert.equal(rank("Is installation due tomorrow?"), "其他业务线索");
  assert.equal(rank("Installation confirmed, tentative delivery by Friday."), "其他业务线索");
  assert.equal(rank("Delivery status updated by a colleague on Tuesday."), "其他业务线索");
  assert.equal(rank("Re: Fwd: Installation due tomorrow", "客户提问"), "其他业务线索");
  assert.equal(rank("Installation due tomorrow", "转发线索"), "其他业务线索");
});

test("adjacent inquiries keep their own priority and confirmed execution can take precedence", () => {
  assert.equal(rank("CEER 涂装夹具询价", "网站表单", true), "相邻业务");
  assert.equal(rank("Seat assembly line and welding fixtures", "网站表单", true), "主营新询盘");
  assert.equal(rank("Paint fixtures: installation due tomorrow", "邮件询盘", true), "已明确的项目硬节点");
});

test("bulletins stay below customer work even with a deadline", () => {
  assert.equal(rank("Installation due tomorrow", "招标线索"), "招标线索");
});
