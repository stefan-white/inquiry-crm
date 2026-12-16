import dotenv from "dotenv";
import { pathToFileURL } from "node:url";
import { bindingSql, openReviewDatabase, select } from "../src/lib/customer-mail/store.ts";
import { readVerifiedSales, salesFile } from "../src/lib/customer-mail/reviewed-sales.ts";
import { maintenanceGate } from "./operation-policy.mjs";

// Update blank registration fields from source-checked, privately reviewed local originals.
export async function fillReviewedCustomers(actor, apply = false) {
  if (!/^[1-9]\d*$/.test(actor)) throw Error("Invalid reviewer");
  const sql = await openReviewDatabase();
  try {
    if (!apply) await sql.query("SET SESSION TRANSACTION READ ONLY");
    await sql.beginTransaction();
    const users = await select(sql, "SELECT id FROM users WHERE id=? AND team_role IN ('owner','admin') AND status=1 AND deleted_at IS NULL", [actor]);
    if (users.length !== 1) throw Error("A local operations reviewer is required");
    const boxes = (await select(sql, bindingSql)).filter(b => b.uid === actor);
    const sales = await readVerifiedSales(boxes, sql);
    const counts = { customers: 0, fields: 0, conflicts: 0 };
    const columns = { company: "company_name", contact: "contact_name", country: "country", project: "interested_product" };
    for (const sale of sales.filter(s => s.result === "won" && s.crmId && s.peer)) {
      const [row] = await select(sql, "SELECT email,company_name,contact_name,country,interested_product FROM customers WHERE id=? AND deleted_at IS NULL AND COALESCE(category,'')<>'测试数据'" + (apply ? " FOR UPDATE" : ""), [sale.crmId]);
      if (!row || row.email?.trim().toLowerCase() !== sale.peer) { counts.conflicts++; continue; }
      const fields = Object.entries(columns).filter(([key, column]) => sale[key] && !row[column]?.trim());
      if (!fields.length) continue;
      if (apply) {
        await sql.execute("UPDATE customers SET " + fields.map(([, col]) => col + "=?").join(",") + ",updated_at=CURRENT_TIMESTAMP WHERE id=?",
          [...fields.map(([key]) => sale[key]), sale.crmId]);
      }
      counts.customers++; counts.fields += fields.length;
    }
    if (apply) await sql.commit(); else await sql.rollback();
    return counts;
  } catch (e) { await sql.rollback(); throw e; }
  finally { await sql.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  dotenv.config({ path: [".env.local", ".env"], quiet: true });
  const args = process.argv.slice(2);
  if (args.length < 1 || args.length > 2 || (args[1] && args[1] !== "--apply")) throw Error("Expected reviewer ID and optional --apply");
  const release = args[1] === "--apply" ? await maintenanceGate("reviewed-sales", {
    inputs: [salesFile()], details: { actor: args[0] },
  }) : () => {};
  if (release) {
    try { console.log(JSON.stringify(await fillReviewedCustomers(args[0], args[1] === "--apply"))); }
    finally { release(); }
  }
}
