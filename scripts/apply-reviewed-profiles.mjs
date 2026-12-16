// Apply only blank registry fields whose exact correspondent, owner scope and sealed originals still match.
import dotenv from "dotenv";
import { pathToFileURL } from "node:url";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { bindingSql, openReviewDatabase, select } from "../src/lib/customer-mail/store.ts";
import { readProfileFacts } from "../src/lib/customer-mail/reviewed-profiles.ts";
import { marketName } from "../src/lib/customers/markets.ts";
import { maintenanceGate } from "./operation-policy.mjs";

const id = z.string().regex(/^[1-9]\d*$/);
export async function applyReviewedProfiles(actor, input, apply = false) {
  if (!id.safeParse(actor).success) throw Error("Invalid operations user");
  const changes = z.array(z.object({id, field:z.enum(["country","company_name"]), peer:z.email(), value:z.string().min(1).max(255)})).parse(input);
  const db = await openReviewDatabase();
  try {
    if (!apply) await db.query("SET SESSION TRANSACTION READ ONLY");
    await db.beginTransaction();
    const allowed = await select(db,"SELECT id FROM users WHERE id=? AND status=1 AND deleted_at IS NULL AND team_role IN ('owner','admin')",[actor]);
    if (allowed.length !== 1) throw Error("Invalid operations user");
    const facts = await readProfileFacts((await select(db,bindingSql)).filter(b => b.uid === actor), db);
    let changed = 0;
    for (const c of changes) {
      const rows = await select(db, `SELECT CAST(c.id AS CHAR) id,c.${c.field} existing FROM customers c
        WHERE c.deleted_at IS NULL AND COALESCE(c.category,'')<>'测试数据' AND
        (LOWER(TRIM(c.email))=? OR EXISTS(SELECT 1 FROM customer_contacts p WHERE p.customer_id=c.id AND p.deleted_at IS NULL
          AND LOWER(TRIM(p.email))=?)) ORDER BY c.id` + (apply ? " FOR UPDATE" : ""), [c.peer,c.peer]);
      if (rows.length !== 1 || rows[0].id !== c.id) throw Error("Contact identity changed: " + c.id);
      const field = c.field === "country" ? "country" : "company";
      if (!facts.get(c.peer)?.some(f => f.field === field && (field === "country" ? marketName(f.value) : f.value) === c.value)) {
        throw Error("Original evidence unavailable: " + c.id);
      }
      if (rows[0].existing === c.value) continue;
      if (rows[0].existing?.trim()) throw Error("Existing field changed: " + c.id);
      if (apply) {
        const [result] = await db.execute(`UPDATE customers SET ${c.field}=?,updated_at=CURRENT_TIMESTAMP WHERE id=?
          AND COALESCE(TRIM(${c.field}),'')=''`, [c.value,c.id]);
        if (result.affectedRows !== 1) throw Error("Concurrent update");
      }
      changed++;
    }
    if (apply) await db.commit(); else await db.rollback();
    return { applied: apply, fields: changed };
  } catch (e) { await db.rollback(); throw e; }
  finally { await db.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [actor, plan, mode, ...extra] = process.argv.slice(2);
  if (!plan || (mode && mode !== "--apply") || extra.length) throw Error("Expected operator ID, local review plan and optional --apply");
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const release = mode === "--apply" ? await maintenanceGate("reviewed-profiles", { inputs: [plan], details: { actor } }) : () => {};
  if (release) {
    try { console.log(JSON.stringify(await applyReviewedProfiles(actor, JSON.parse(await readFile(plan, "utf8")), mode === "--apply"))); }
    finally { release(); }
  }
}
