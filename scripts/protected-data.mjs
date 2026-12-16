import { fingerprint } from "./operation-policy.mjs";

export const protectedTables = ["users", "customers", "customer_contacts", "customer_activities", "followup_records",
  "leads", "first_contact_tasks", "dossier_handoffs", "mail_rule_reviews"];

export async function protectedDataFingerprint(connection) {
  const tables = {};
  await connection.query("START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY");
  try {
    for (const table of protectedTables) {
      const [rows] = await connection.query("SELECT * FROM `" + table + "` ORDER BY id");
      tables[table] = fingerprint(rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) =>
        [key, value instanceof Date ? value.toISOString() : Buffer.isBuffer(value) ? value.toString("hex") : value]))));
    }
    return { digest: fingerprint(tables), tables };
  } finally { await connection.rollback(); }
}
