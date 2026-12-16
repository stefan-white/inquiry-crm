import test from "node:test";
import assert from "node:assert/strict";
import {ownerIdentity,attributedOriginal,resolveOrganization,reviewedEntities} from "../../../src/lib/customer-mail/identity.ts";
import { reviewChannels } from "../../../src/lib/customer-mail/identity.ts";
import { originalParts, signatureCompany } from "../../../src/lib/customer-mail/identity.ts";
import { extractPieces, intakeSignals } from "../../../src/lib/customer-mail/classify.ts";

const box={id:"1",uid:"1",generation:0,email:"info@our.example.org"}, external="writer@alpha.example.org";
const own=ownerIdentity([box,{...box,email:"our-private@freemail.example.invalid"}]), channels=reviewChannels([box],[]);
const ownName="Example City Example Vehicle Equipment Co., Ltd.", other="Fixture Engineering Ltd";
const proof={at:"2026-01-01T00:00:00.000Z",refs:[{source:"archive",box:"1",id:"7"}]};
const row={peers:[external],fields:{},files:[]};
const website={domain:"alpha.example.org",name:other,type:"企业",aliases:[other,"Fixture Engineering"],url:"https://alpha.example.org/about/",
  checkedAt:"2026-01-01T00:00:00.000Z",excerpt:"Fixture Engineering is the public trading name.",title:"Official organization",basis:"官网标注的运营主体。"};
const records=(...orgs)=>reviewedEntities({version:1,organizations:orgs});
function original(text,extra={}) {
  const m={id:"7",box:"1",mid:"<a@example.org>",kind:"inbox",sender:external,subject:"Project",to:{to:[{address:box.email}]},
    text,html:"",at:new Date(proof.at),...extra};
  const v=attributedOriginal(m,"archive",box,channels,own);
  return v&&{...v,proof};
}
const resolve=(mail,web=[],r=row,storage=[])=>resolveOrganization(r,mail.filter(Boolean),records(...web),own,storage);

test("formatted website forms and the historical relay attribute the buyer's own request", () => {
  const fields = [["Lead ID", "12345678-1234-1234-1234-123456789abc"], ["Name", "Jane West"],
    ["Email", external], ["Company", other], ["Message", "We need an assembly line for our factory."]];
  const table = pairs => "<h1>New inquiry</h1><table>" + pairs.map(([k,v]) =>
    '<tr><th align="left">' + k + "</th><td>" + v + "</td></tr>").join("") + "</table>";
  const message = { sender: "inquiry@send.primary.example.invalid", subject: "New EXAMPLE inquiry from Fixture", html: table(fields) };
  const record = original("NEW INQUIRY Lead ID...NameJaneEmail...", message);
  assert.equal(record.author, external);
  assert.equal(record.company, other);
  assert.equal(record.occurrence, "表单填报人");
  assert.match(record.text, /assembly line/);
  assert.equal(original("", { ...message, html: table([...fields, ["Email", "someone@example.net"]]) }), null);
  assert.equal(original("", { ...message, html: table(fields.slice(1)) }), null);
  assert.equal(original("", { ...message, to: { to: ["elsewhere@example.net"] } }), null);
  assert.equal(original("Unrelated ordinary mail", { ...message, sender: "unknown@example.org" }).author, "unknown@example.org");
  const legacy = { sender: "relay-one@forms.example.invalid", subject: 'Sample Portal "Jane West"' };
  const body = "发件人：Jane West" + external + "\n国家：India\n消息正文：\nPlease quote a welding cell.\n--\nWebsite footer";
  assert.equal(original(body, legacy).author, external);
  assert.match(original(body, legacy).text, /Please quote a welding cell/);
  assert.equal(original(body, { ...legacy, kind: "sent" }), null);
  const repeated = body.replace("Jane West" + external, "JaneWestjane.west@fixture.example.org");
  assert.equal(original(repeated, { ...legacy, subject: 'example "Jane"' }).author, "jane.west@fixture.example.org");
  assert.equal(original(repeated.replace("jane.west", "jane.supply"), { ...legacy, subject: 'example "Jane"' }).author, "jane.supply@fixture.example.org");
});

test("historical alias delivery and a short structured project admit the buyer without assigning a salesperson", () => {
  const publicBox = { ...box, email: "info@staff.example.invalid" };
  const channels = reviewChannels([publicBox], []);
  const base = { id:"17", box: publicBox.id, mid:"<case@example.org>", kind:"inbox", at:new Date(proof.at),
    sender:external, subject:"Cargo vans", text:"Our company is preparing. ".repeat(18) + "Please offer us the price for 12 cargo vans.",
    to:{to:["former-desk@staff.example.invalid"]}, html:"" };
  const read = m => {
    const { key, pieces } = extractPieces(m, "archive", publicBox, channels, ownerIdentity([publicBox]));
    return intakeSignals(pieces.map(x => ({ key, peer: x.peer, piece: x.piece })), new Set()).admissions;
  };
  const [late] = read(base);
  assert.equal(late.signal.peer, external);
  assert.equal(late.signal.lane, "");
  assert.equal(read({ ...base, to: { to: ["other@unrelated.example.org"] } }).length, 0);
  const fields = [["Lead ID","12345678-1234-1234-1234-123456789abc"],["Email",external],["Message",
    "Water testing\n\nProject context:\nVehicle type: Bus\nTarget capacity: 300\nProcess scope: Testing"]];
  const form = { ...base, sender:"inquiry@send.primary.example.invalid", subject:"New EXAMPLE inquiry from Fixture", to:{to:[publicBox.email]},
    html:"<h1>New inquiry</h1><table>" + fields.map(([k,v])=>'<tr><th align="left">'+k+'</th><td>'+v+'</td></tr>').join("")+"</table>" };
  assert.equal(read(form)[0]?.signal.peer, external);
  assert.equal(read({ ...form, html:form.html.replace("Water testing","We supply testing equipment. Send us your RFQs.") }).length, 0);
});

test("own domains, exact personal bindings and former/current Chinese legal names",()=>{
  for(const name of [ownName,"EXAMPLE CITY EXAMPLE VEHICLE EQUIPMENT CO.,LTD","示例城示例汽车装备有限公司","示例城示例智能装备股份有限公司"])assert(own.company(name));
  assert(own.address("other@our.example.org"));assert(own.address("rep@staff.example.invalid"));
  assert(own.address("our-private@freemail.example.invalid"));assert(!own.address("other@freemail.example.invalid"));assert(!own.address("writer@notour.example.org"));
});
test("outgoing own signature and French/HTML reply history cannot establish an external company",()=>{
  assert.equal(original("Best regards\n"+ownName,{sender:box.email,kind:"sent",to:{to:[external]}}),null);
  const reply="Thank you.\nRegards\nTeam\nDe : Sales <info@our.example.org>\nEnvoyé : hier\nBest regards\n"+ownName;
  const p=originalParts(reply);assert.equal(signatureCompany(p.original,p.signature,external),null);
  assert.equal(original(reply).company,null);
  assert.equal(original("Thanks\nBest regards\n"+other,{html:"<p>Thanks</p><blockquote><p>Best regards</p><p>"+other+"</p></blockquote>"}).company,null);
  assert.equal(original("Re: project\nFrom: other@example.org\nBest regards\n"+other).company,null);
});
test("internal forward pins the original From, removes outer and nested signatures",()=>{
  const body="Best regards\n"+ownName+"\n-----Original Message-----\nFrom: Buyer <"+external+">\nSubject: Project\n\nPlease quote.\nBest regards\n"+other+"\n> Best regards\n> Older Tools Ltd";
  const v=original(body,{sender:box.email,subject:"Fwd: Project",kind:"sent"});assert.equal(v.author,external);assert.equal(v.occurrence,"转发原发件人");assert.equal(v.company,other);
  const onlyNested=original(body.replace("\nBest regards\n"+other,""),{sender:box.email,subject:"Fwd: Project",kind:"sent"});assert.equal(onlyNested.company,null);
  assert.equal(resolve([v],[],{...row,peers:["different@alpha.example.org"]}).name,null);
});
test("a buyer may mention Example and sign for a different genuine business",()=>{
  const v=original("We need to buy equipment from "+ownName+".\nPurchasing company: "+other+"\nBest regards\n"+other);
  const o=resolve([v]);assert.equal(o.name,other);assert.equal(o.buyer,"来信明确以本机构名义采购");assert(o.companyVerified);
});
test("own name in an existing file is reported, the external evidence and original file stay intact",()=>{
  const v=original("We have a project.\nBest regards\n"+other);
  const r={...row,fields:{company:{value:ownName,proofs:[proof]}}};const o=resolve([v],[],r,[ownName]);
  assert.equal(o.name,other);assert(o.oldOwn && o.storedOwn && !o.companyVerified);assert.equal(o.rejectedProofs[0],proof);assert.equal(r.fields.company.value,ownName);
});
test("official exact-domain legal entity needs attributable mail; mirror copies alone cannot corroborate",()=>{
  const a=original("Following our project."), b=original("Second message.",{mid:"<b@example.org>"});const o=resolve([a,b],[website]);
  assert.equal(o.name,other);assert.equal(o.web.url,website.url);assert.equal(o.proofs.length,2);assert.equal(o.buyer,"采购主体待核实");
  assert.equal(resolve([a,{...a}],[website]).name,null);
  assert.equal(resolve([original("We saw Fixture Engineering at a trade fair.")],[website]).name,null);
  const fake=original("Best regards\nUnrelated Ltd\nsales@elsewhere.example.org");assert.equal(fake.company,null);
  const different=resolve([original("Company: Different Legal Ltd")],[website]);assert(!different.companyVerified);assert(different.conflicts.length);
  const misspelled={...row,peers:["writer@alphaa.example.org"]};assert.equal(resolve([a,b],[website],misspelled).name,null);
});
test("personal mail, internal mail, association, platform, supplier and a named purchaser remain distinct",()=>{
  assert.equal(records({...website,domain:"freemail.example.invalid",url:"https://freemail.example.invalid/about/"}).size,0);
  assert.equal(resolve([original("Please quote",{sender:"other@freemail.example.invalid"})],[website],{...row,peers:["other@freemail.example.invalid"]}).name,null);
  const personal=resolve([original("Hello.\nRegards\nJane West",{sender:"other@freemail.example.invalid"})],[],{...row,peers:["other@freemail.example.invalid"]},["Jane West"]);
  assert.equal(personal.name,null);assert.deepEqual(personal.registered,["Jane West"]);
  assert.equal(resolve([],[],{...row,peers:[box.email]}).type,"我方内部");
  const v=original("Membership renewal.\nBest regards\n"+other),o=resolve([v],[{...website,type:"协会"}]);
  assert.equal(o.type,"协会");assert.equal(o.role,"会务或会员往来");assert.equal(o.companyVerified,false);assert.equal(o.buyer,"采购主体待核实");
  assert.equal(resolve([original("We manufacture industrial products.\nBest regards\n"+other)]).role,"供应方来信");
  assert.equal(resolve([original("We act as a buying agent on behalf of our client.")]).role,"中介或代理来信");
  assert.equal(resolve([],[],{...row,peers:["order-synthetic"]}).role,"平台往来");
});
test("public evidence is local data only, rejects private/credentialed/redirect/foreign URLs, duplicates and missing provenance",()=>{
  for(const e of [{url:"http://alpha.example.org/about/"},{url:"https://u:p@alpha.example.org/about/"},{url:"https://alpha.example.org/?next=https://example.com"},
    {domain:"10.0.0.1",url:"https://10.0.0.1/"},{domain:"alpha.local",url:"https://alpha.local/"},{url:"https://sub.alpha.example.org/about/"},
    {url:"https://alpha.example.org:8000/about/"},{url:"https://alpha.example.org.spoof.invalid/about/"},{checkedAt:""},{basis:""},{excerpt:""}])
    assert.equal(records({...website,...e}).size,0);
  assert.equal(records(website,{...website,name:"Conflicting Ltd"}).size,0);
});
