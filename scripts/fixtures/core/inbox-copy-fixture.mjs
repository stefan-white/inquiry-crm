import assert from "node:assert/strict";
import { inboxCopies, inboxCopyCandidates } from "../../../src/lib/customer-mail/inbox-copy.ts";
import { saveInboxRenderings } from "../../inbox-render-evidence.mjs";
import { folderBodyComparison } from "../../../src/lib/customer-mail/folder-body.ts";

export async function inboxCopyFixture(sql, box, passed) {
  const [[db]] = await sql.query("SELECT DATABASE() name");
  assert.match(db.name, /^crm_session_mail_[a-f0-9]+$/);
  const id = String(box.id), owner = String(box.userId);
  const mid = "bdab0000-abcd-1234-0000-ffffffffffff-0";
  const html = "<p>Conveyor 1200 mm</p>";
  for(const [text,body,archived,markup,expected] of [
    ["hello",html,"hello",html,"exact"],
    [null,null,"","", "different"],
    ["ok",html+"\n","ok",html,"newline"],
    ["ok",html,"ok",html+"\n","newline"],
    [null,html,"other text",html+"\n","extraText"],
    ["ok",html,"OK",html+"\n","different"],
    ["ok",html,"ok",html+"\n\n","different"],
    ["ok",html,"ok",html+" ","different"],
    ["ok",html,"ok",html.replace("1200","1201")+"\n","different"],
    ["ok",html,"ok",html.replace(" ","\n")+"\n","different"],
    ["ok","","ok","\n","different"],
  ]) {
    const [[row]]=await sql.query("SELECT "+folderBodyComparison+" AS verdict FROM (SELECT ? text_content, ? html_content) m "+
      "CROSS JOIN (SELECT ? AS text, ? AS html) a",[text,body,archived,markup]);
    assert.equal(row.verdict,expected);
  }
  passed("other-folder evidence distinguishes one final newline and a secondary plain-text body from changed specifications");
  const to = JSON.stringify([{address:box.email}]);
  await sql.beginTransaction();
  try {
    await sql.query("UPDATE mail_accounts SET uid_validity=734,archive_generation=0 WHERE id=?",[id]);
    const insert = async key => {
      const [result] = await sql.query(
        "INSERT INTO mail_messages (user_id,account_id,message_id,uid,from_address,to_address,cc_address,subject," +
        "text_content,html_content,received_at,updated_at) VALUES (?,?,?,910522,'sample@fixture.invalid',?,'[]','Conveyor',?,?,'2025-12-01',NOW())",
        [owner,id,key,to,key===mid?"Conveyor":"Conveyor 1200 mm",html]);
      return String(result.insertId);
    };
    const bare = await insert(mid), wrapped = await insert("<"+mid+">");
    const [archive] = await sql.query(
      "INSERT INTO mail_folder_messages (user_id,account_id,connection_version,folder_key,folder,kind,validity,uid," +
      "message_id,subject,sender,recipients,occurred_at,text,html) VALUES (?,?,0,SHA2('INBOX',256),'INBOX','inbox',734,910522," +
      "?,'Conveyor','sample@fixture.invalid',?,'2025-12-01','Conveyor',?)",
      [owner,id,mid,JSON.stringify({to:JSON.parse(to),cc:[]}),html]);
    const row = {id:wrapped,box:id,uid:910522,mid:"<"+mid+">",state:"eligible"};
    const verify = async () => (await inboxCopies(sql,[row])).get(wrapped);
    const accepted = await verify();
    assert.equal(accepted?.mid,mid);
    assert.deepEqual(JSON.parse(accepted.stamp).slice(1,5),[910522,"734",bare,String(archive.insertId)]);
    for (const change of [
      ["UPDATE mail_accounts SET uid_validity=735 WHERE id=?",id],
      ["UPDATE mail_accounts SET archive_generation=1 WHERE id=?",id],
      ["UPDATE mail_folder_messages SET html='other' WHERE id=?",archive.insertId],
      ["UPDATE mail_folder_messages SET folder='Trash' WHERE id=?",archive.insertId],
      ["UPDATE mail_folder_messages SET attachment_count=1 WHERE id=?",archive.insertId],
      ["UPDATE mail_messages SET subject='Other' WHERE id=?",bare],
      ["UPDATE mail_messages SET received_at='2025-12-02' WHERE id=?",wrapped],
      ["UPDATE mail_messages SET to_address='[]' WHERE id=?",wrapped],
      ["UPDATE mail_messages SET uid=910521 WHERE id=?",bare],
      ["UPDATE mail_messages SET deleted_at=NOW() WHERE id=?",bare],
    ]) {
      await sql.query("SAVEPOINT copy_check");
      await sql.query(change[0],[change[1]]);
      assert.equal(await verify(),undefined,change[0]);
      await sql.query("ROLLBACK TO SAVEPOINT copy_check");
    }
    assert.deepEqual(await verify(),accepted);
    await sql.query("SAVEPOINT rendered");
    await sql.query("UPDATE mail_messages SET text_content='',html_content='<p>��</p>' WHERE id=?",[wrapped]);
    await sql.query("UPDATE mail_messages SET html_content='<p>图</p>' WHERE id=?",[bare]);
    await sql.query("UPDATE mail_folder_messages SET html='<p>图</p>' WHERE id=?",[archive.insertId]);
    assert.equal(await verify(),undefined);
    const pair=(await inboxCopyCandidates(sql,[row])).get(wrapped);
    assert.ok(pair && !pair.exactHtml && pair.bindingDigest);
    const proof={wrappedId:wrapped,originalId:bare,archiveId:pair.archive,bindingDigest:pair.bindingDigest,
      sourceDigest:"b".repeat(64),fallbackMatches:true};
    await saveInboxRenderings(sql,[proof]);
    await saveInboxRenderings(sql,[proof]);
    await assert.rejects(saveInboxRenderings(sql,[{...proof,sourceDigest:"c".repeat(64)}]),/conflicting_receipt/);
    assert.match((await verify()).stamp,/verified-render-v1/);
    for (const id of [bare,wrapped]) {
      await sql.query("SAVEPOINT spam_mark");
      await sql.query("INSERT INTO mail_rule_reviews (user_id,message_id,review_level,priority,category,hit_rules,updated_at) "+
        "VALUES (?,?,'manual','low','spam',JSON_ARRAY('manual_spam'),NOW())",[owner,id]);
      assert.equal(await verify(),undefined);
      await sql.query("ROLLBACK TO SAVEPOINT spam_mark");
      assert.match((await verify()).stamp,/verified-render-v1/);
    }
    for(const [query,id] of [
      ["UPDATE mail_accounts SET connection_version=connection_version+1 WHERE id=?",box.id],
      ["UPDATE mail_accounts SET uid_validity=731 WHERE id=?",box.id],
      ["UPDATE mail_messages SET html_content='<p>���</p>' WHERE id=?",wrapped],
      ["UPDATE mail_folder_messages SET text='changed' WHERE id=?",archive.insertId],
      ["UPDATE inbox_render_evidence SET verified_at=DATE_ADD(UTC_TIMESTAMP(),INTERVAL 1 DAY) WHERE wrapped_id=?",wrapped],
      ["DELETE FROM inbox_render_evidence WHERE wrapped_id=?",wrapped],
    ]){
      await sql.query("SAVEPOINT tamper");
      await sql.query(query,[id]);assert.equal(await verify(),undefined,query);
      await sql.query("ROLLBACK TO SAVEPOINT tamper");
    }
    await sql.query("ROLLBACK TO SAVEPOINT rendered");
    passed("a fresh binding and intact archived rendering are mandatory for an inbox rendering receipt");
    await insert("<third@fixture.invalid>");
    assert.equal(await verify(),undefined);
  } finally {
    await sql.rollback();
  }
  passed("legacy envelope copies require one current UID pair, archive and exact HTML");
}
