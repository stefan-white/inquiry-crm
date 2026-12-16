import assert from "node:assert/strict";
import test from "node:test";
import { archiveSubject, parts, readBodies } from "../../mail-archive-content.mjs";

test("archive respects plain flowed and delsp without changing html, fixed text or attachments", async () => {
  const parse = parameters => readBodies({parts: parts({type:"text/plain", parameters})},
    {bodyParts:new Map([["1", Buffer.from("a \r\nb")]])});
  assert.equal((await parse({format:"Flowed"})).text, "a b");
  assert.equal((await parse({format:"flowed",delsp:"YES"})).text, "ab");
  assert.equal((await parse({format:"flowed",delsp:"no"})).text, "a b");
  for (const format of [undefined,"fixed","flowed\r\nX-Test: yes"])
    assert.equal((await parse({format,delsp:"yes"})).text, "a \nb");
  const all = parts({type:"multipart/alternative",childNodes:[
    {part:"1",type:"text/html",parameters:{format:"flowed"}},
    {part:"2",type:"text/plain",parameters:{name:"ignore.txt"}},
    {part:"3",type:"text/plain",disposition:"attachment"},
  ]});
  assert.deepEqual(all.map(p=>[p.key,p.options]), [["1",""]]);
  await assert.rejects(readBodies({parts:all},{}), /missing_body_part/);
});

test("archive restores only exact truncated subject prefixes from a single decoded header", async () => {
  const prefix = "x".repeat(512);
  const header = s => Buffer.from("Subject: "+s+"\r\n");
  const full = prefix+" "+ "z".repeat(485);
  assert.equal(await archiveSubject(prefix,header(prefix+"\r\n "+full.slice(513))),full);
  for (const value of [undefined,header("other"+prefix),header(full+"\r\nSubject: "+full),
    header(prefix+"x".repeat(489)),header(prefix+"=?UTF-8?Q?=0Aabc?="),Buffer.alloc(65537)])
    assert.equal(await archiveSubject(prefix,value),prefix);
  assert.equal(await archiveSubject("a",header("abc")),"a");
  assert.equal(await archiveSubject(null,header("abc")),"(无主题)");
});
