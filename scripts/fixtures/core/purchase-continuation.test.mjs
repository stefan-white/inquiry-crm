import test from "node:test";
import assert from "node:assert/strict";
import { sameRequestSubject, suppliesPurchaseDetails } from "../../../src/lib/customer-mail/purchase-continuation.ts";

test("technical follow-ups preserve independent purchases and ignore quoted parameters", () => {
  assert.equal(sameRequestSubject(" Re: Re:FW: Assembly  fixtures"), "assembly fixtures");
  assert.equal(sameRequestSubject("回复：转发：项目 22"), "项目 22");
  assert.equal(suppliesPurchaseDetails("Our current capacity is five buses per day, dimensions 12,600 mm."), true);
  assert.equal(suppliesPurchaseDetails("We currently have 3–4 bus models. Please quote both options."), true);
  assert.equal(suppliesPurchaseDetails("请按要求补充尺寸 1200 mm。"), true);
  for (const text of ["We currently have 3 models. Please quote another project.",
    "We currently have 3 models. We also require a new production line.",
    "请提供新工厂设备报价，目前产能 5 台。",
    "Please quote a welding line for 3 models.",
    "Thank you.\n> Our current capacity is 12 units per day."]) assert.equal(suppliesPurchaseDetails(text),false,text);
});
