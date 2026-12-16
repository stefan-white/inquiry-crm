import { readProfileFacts } from "./reviewed-profiles";
import { inboxCopies } from "./inbox-copy";
import { copyKey, extractPieces, groupBucket } from "./classify";
import {
  businessDomain,
  type Channels,
  emailAddress,
  envelope,
  ownerIdentity,
  plainMail,
  type ReviewUser,
} from "./identity";
import type { FileValues, Finding, MailSource, Original, ReviewBox } from "./types";
import { createConnection } from "mysql2";
import mysql, { type Connection, type RowDataPacket } from "mysql2/promise";
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const currentInbox = `m.deleted_at IS NULL AND (b.archive_generation=0 OR m.source_archive_generation=b.archive_generation OR EXISTS
  (SELECT 1 FROM mail_folder_messages a WHERE a.account_id=b.id AND a.user_id=b.user_id
   AND a.connection_version=b.archive_generation AND a.kind='inbox' AND BINARY a.message_id=BINARY m.message_id
   AND BINARY LOWER(TRIM(a.sender))=BINARY LOWER(TRIM(m.from_address)) AND a.occurred_at=m.received_at))`;

type FileRef = { id: string; title: string };

type DirectoryAddress = { email: string; name: string; files: FileRef[] };

type DirectoryEvidence = DirectoryAddress & {
  id: number;
  date: string;
  declaration: boolean;
  detail?: string;
  label?: string;
  supporting?: number[];
};

type DirectoryCompany = {
  name: string;
  people: { key: number; addresses: DirectoryEvidence[] }[];
  check: DirectoryEvidence[];
  project: DirectoryEvidence[];
};

type Review = {
  company: string;
  proofs: {
    id: number;
    seal: string;
    person?: number;
    declaration?: boolean;
    reviewAlias?: boolean;
    name?: string;
  }[];
};

// Review names and receipt pointers are private instance data, never bundled with the app.
const manifest = z.array(
  z.object({
    company: z.string().min(1),
    proofs: z.array(
      z.object({
        id: z.number().int().positive(),
        seal: z.string().regex(/^[0-9a-f]{64}$/),
        name: z.string().optional(),
        person: z.number().int().positive().optional(),
        declaration: z.boolean().optional(),
        reviewAlias: z.boolean().optional(),
      }),
    ),
  }),
);

async function loadReviews(viewer: bigint): Promise<Review[] | null> {
  try {
    return manifest.parse(
      JSON.parse(
        await readFile(join(process.cwd(), ".local", "company-directory", "review-" + viewer + ".json"), "utf8"),
      ),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

const receipt = z.object({
  id: z.number().int().positive(),
  seal: z.string().regex(/^[0-9a-f]{64}$/),
});

const roundSchema = z.array(
  z.object({
    email: z.string().email(),
    company: z.string().min(1).optional(),
    projectOnly: z.boolean().optional(),
    name: z.string().optional(),
    label: z
      .enum(["本人自述", "原信署名", "同事介绍", "询盘转交", "署名交叉核对", "本人转发的原信", "附件列名", "项目往来"])
      .optional(),
    note: z.string().min(1),
    refs: z.array(receipt).min(1),
    // Required originals for a positive attachment-based finding. Kept outside the web root.
    documents: z
      .array(
        z.object({
          mailId: z.number().int().positive(),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
        }),
      )
      .min(1)
      .optional(),
  }),
);

type FollowupReview = z.infer<typeof roundSchema>[number];

async function readRound(uid: bigint) {
  try {
    return roundSchema.parse(
      JSON.parse(
        await readFile(join(process.cwd(), ".local", "company-directory", "followup-" + uid + ".json"), "utf8"),
      ),
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

const directorySealQuery = `SELECT a.id,a.sender,a.kind,a.occurred_at AS stamp,
      SHA2(CONCAT(LOWER(TRIM(a.sender)),CHAR(10),a.message_id,CHAR(10),a.text,CHAR(10),a.html),256) AS seal,
      SHA2(CONCAT_WS(CHAR(10),a.user_id,a.account_id,a.connection_version,LOWER(TRIM(a.sender)),a.message_id,a.subject,CAST(a.recipients AS CHAR),a.text,a.html),256) AS threadSeal
    FROM mail_folder_messages a JOIN mail_accounts b ON b.id=a.account_id AND b.user_id=a.user_id
      AND b.archive_generation=a.connection_version AND b.deleted_at IS NULL`;

type DirectorySeal = {
  id: bigint | string;
  sender: string;
  kind: string;
  stamp: Date;
  seal: string;
  threadSeal: string;
};

async function verifyCompanyDirectory(
  viewer: bigint,
  files: { id: bigint; customerName: string; contactName: string | null; email: string | null }[],
  contacts: { customerId: bigint; email: string | null; name: string }[],
  fetchSeals: (ids: number[]) => Promise<DirectorySeal[]>,
  suppliedReviews?: Review[],
  suppliedRound?: FollowupReview[],
) {
  const loaded = suppliedReviews ?? (await loadReviews(viewer));
  const reviews = loaded ?? [];
  const round = suppliedRound ?? (suppliedReviews ? [] : await readRound(viewer));
  const byId = new Map(files.map((f) => [f.id, { id: String(f.id), title: f.customerName }]));
  const addresses = new Map<string, DirectoryAddress>();
  function add(id: bigint, raw: string | null, name: string | null) {
    const email = raw?.toLowerCase().trim(),
      file = byId.get(id);
    if (!file || !email || !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email)) return;
    const a = addresses.get(email) ?? { email, name: "", files: [] };
    if (!a.name && name && !name.includes("@")) a.name = name;
    if (!a.files.some((f) => f.id === file.id)) a.files.push(file);
    addresses.set(email, a);
  }
  files.forEach((f) => add(f.id, f.email, f.contactName));
  contacts.forEach((c) => add(c.customerId, c.email, c.name));
  const ids = [
    ...new Set([
      ...reviews.flatMap((r) => r.proofs.map((p) => p.id)),
      ...round.flatMap((r) => r.refs.map((v) => v.id)),
    ]),
  ];
  const sources = ids.length && addresses.size ? await fetchSeals(ids) : [];
  const source = new Map(sources.map((s) => [Number(s.id), s]));
  const companies: DirectoryCompany[] = [];
  const affiliation = new Map<string, string[]>();
  for (const r of reviews) {
    const persons = new Map<number, DirectoryEvidence[]>(),
      check: DirectoryEvidence[] = [];
    for (const p of r.proofs) {
      const s = source.get(p.id),
        a = s && addresses.get(s.sender.trim().toLowerCase());
      if (!s || s.kind === "sent" || s.seal !== p.seal || !a) continue;
      const e = {
        ...a,
        name: p.name || a.name,
        id: p.id,
        date: s.stamp.toISOString(),
        declaration: !!p.declaration,
      };
      if (p.reviewAlias) {
        check.push(e);
        continue;
      }
      const k = p.person ?? p.id;
      persons.set(k, [...(persons.get(k) ?? []), e]);
      affiliation.set(a.email, [...(affiliation.get(a.email) ?? []), r.company]);
    }
    if (persons.size)
      companies.push({
        name: r.company,
        people: [...persons].map(([key, addresses]) => ({ key, addresses })),
        check,
        project: [],
      });
  }
  async function originalsMatch(row: FollowupReview) {
    if (row.label !== "附件列名") return true;
    if (!row.documents?.length) return false;
    for (const doc of row.documents) {
      if (!row.refs.some((ref) => ref.id === doc.mailId)) return false;
      try {
        const bytes = await readFile(
          join(process.cwd(), ".local", "company-directory", "attachments-" + viewer, doc.sha256),
        );
        if (createHash("sha256").update(bytes).digest("hex") !== doc.sha256) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  const findings = new Map<string, { note: string; refs: number[] }>();
  for (const row of round) {
    const a = addresses.get(row.email.toLowerCase());
    if (!a) continue;
    const anchor = source.get(row.refs[0].id);
    if (
      !anchor ||
      anchor.kind === "sent" ||
      !row.refs.every((ref) => source.get(ref.id)?.threadSeal === ref.seal) ||
      !(await originalsMatch(row))
    ) {
      findings.set(a.email, {
        note: "上次复核的原信、附件或邮箱绑定已变化，需重新核对后才能采用原结论。",
        refs: [],
      });
      continue;
    }
    if (!row.company || !row.label) {
      findings.set(a.email, {
        note: row.note,
        refs: row.refs.map((r) => r.id),
      });
      continue;
    }
    let company = companies.find((c) => c.name === row.company);
    if (!company) {
      company = { name: row.company, people: [], check: [], project: [] };
      companies.push(company);
    }
    if (company.people.some((p) => p.addresses.some((v) => v.email === a.email))) continue;
    const evidence: DirectoryEvidence = {
      ...a,
      name: row.name || a.name,
      id: Number(anchor.id),
      date: anchor.stamp.toISOString(),
      declaration: false,
      label: row.label,
      detail: row.note,
      supporting: row.refs.slice(1).map((r) => r.id),
    };
    if (row.projectOnly) {
      company.project.push(evidence);
      findings.set(a.email, {
        note: row.note,
        refs: row.refs.map((r) => r.id),
      });
      continue;
    }
    // One original may introduce several people. The address, not the original's ID, identifies the new node.
    company.people.push({
      key: -(round.indexOf(row) + 1),
      addresses: [evidence],
    });
    affiliation.set(a.email, [...(affiliation.get(a.email) ?? []), row.company]);
  }
  companies.sort((a, b) => b.people.length - a.people.length || a.name.localeCompare(b.name, "en"));
  const byDomain = new Map<string, DirectoryAddress[]>();
  for (const a of addresses.values()) {
    const d = businessDomain(a.email);
    if (d) byDomain.set(d, [...(byDomain.get(d) ?? []), a]);
  }
  // Distinct, already-identified entities that share a domain need no further assignment.
  const pending = [...byDomain]
    .filter(([, members]) => members.length >= 2 && members.some((a) => !affiliation.has(a.email)))
    .map(([domain, as]) => ({
      domain,
      addresses: as.map((a) => ({
        ...a,
        companies: affiliation.get(a.email) ?? [],
        finding: findings.get(a.email),
      })),
    }))
    .sort((a, b) => a.domain.localeCompare(b.domain));
  return {
    reviewed: loaded !== null,
    files: files.length,
    addresses: addresses.size,
    companies,
    pending,
  };
}

export const bindingSql =
  "SELECT CAST(b.id AS CHAR) id,CAST(b.user_id AS CHAR) uid,LOWER(TRIM(b.email)) email,b.archive_generation generation FROM mail_accounts b JOIN users u ON u.id=b.user_id AND u.deleted_at IS NULL WHERE b.deleted_at IS NULL ORDER BY b.id";

type FileRow = FileValues & { email: string | null; customerName: string };

export async function readDirectory(db: Connection, boxes: ReviewBox[], users: ReviewUser[]) {
  const files = await select<FileRow>(
    db,
    `SELECT CAST(c.id AS CHAR) id,c.customer_name customerName,c.email,c.contact_name contact,c.company_name company,
    c.country,c.interested_product equipment,c.status deal,c.followup_status follow,NULL summary,u.email owner
    FROM customers c LEFT JOIN users u ON u.id=c.owner_id AND u.deleted_at IS NULL
    WHERE c.deleted_at IS NULL AND COALESCE(c.category,'')<>'测试数据' ORDER BY c.id`,
  );
  const contacts = await select<{ customerId: string; email: string; name: string }>(
    db,
    "SELECT CAST(customer_id AS CHAR) customerId,email,name FROM customer_contacts WHERE deleted_at IS NULL AND email IS NOT NULL",
  );
  const filesById = new Map(files.map((f) => [f.id, f]));
  const targets = new Map<string, Set<string>>();
  function attach(email: string | null, id: string) {
    const address = emailAddress(email || "");
    if (!address || !filesById.has(id)) return;
    const ids = targets.get(address) ?? new Set();
    ids.add(id);
    targets.set(address, ids);
  }
  files.forEach((f) => attach(f.email, f.id));
  contacts.forEach((c) => attach(c.email, c.customerId));
  const known = new Map<string, Finding[]>(),
    disputed = new Set<string>();
  const refs = new Map<string, string>();
  for (const uid of new Set(boxes.map((b) => b.uid))) {
    if (!users.some((u) => u.id === uid)) continue;
    const directory = await verifyCompanyDirectory(
      BigInt(uid),
      files.map((f) => ({
        id: BigInt(f.id),
        customerName: f.customerName,
        email: f.email,
        contactName: f.contact,
      })),
      contacts.map((c) => ({ ...c, customerId: BigInt(c.customerId) })),
      async (ids) => {
        const seals = await select<DirectorySeal & { box: string }>(
          db,
          directorySealQuery.replace("SELECT a.id,", "SELECT CAST(a.account_id AS CHAR) box,a.id,") +
            " WHERE a.user_id=? AND a.kind IN ('inbox','custom','archive','sent') AND a.id IN (" +
            ids.map(() => "?").join(",") +
            ")",
          [uid, ...ids],
        );
        seals.forEach((s) => refs.set(String(s.id), s.box));
        return seals;
      },
    );
    for (const c of directory.companies) {
      for (const a of c.people.flatMap((p) => p.addresses)) {
        const found = known.get(a.email) ?? [];
        found.push({
          value: c.name,
          basis: "已核实通讯录",
          proofs: [a.id, ...(a.supporting ?? [])].map((id) => ({
            at: a.date,
            refs: [{ source: "archive", id: String(id), box: refs.get(String(id))! }],
          })),
        });
        known.set(a.email, found);
      }
      for (const a of [...c.check, ...c.project]) disputed.add(a.email);
    }
    for (const group of directory.pending)
      for (const a of group.addresses) if (a.finding && !a.companies.length) disputed.add(a.email);
  }
  const reviewedLinks = new Map<string, string>();
  const profileFacts = await readProfileFacts(boxes, db);
  for (const [peer, facts] of profileFacts) {
    const link = facts.find(f => f.field === "registration");
    const ids = targets.get(peer);
    if (link && ids?.size === 1 && ids.has(link.value)) reviewedLinks.set(peer, link.value);
  }
  return { targets, filesById, known, disputed, reviewedLinks };
}

export type DirectoryFacts = Awaited<ReturnType<typeof readDirectory>>;

export const readReviewUsers = (db: Connection) =>
  select<ReviewUser>(
    db,
    "SELECT CAST(id AS CHAR) id,LOWER(TRIM(email)) email,team_role role FROM users WHERE deleted_at IS NULL AND status=1",
  );

function localDatabase() {
  const url = new URL(process.env.DATABASE_URL || "about:blank");
  if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || !/^\/[\w-]+$/.test(url.pathname)) {
    throw Error("客户邮件档案仅支持本机数据库");
  }
  return url;
}

export function localFolder() {
  const database = localDatabase();
  const scope = createHash("sha256")
    .update((database.port || "3306") + database.pathname)
    .digest("hex")
    .slice(0, 20);
  return join(process.cwd(), ".local", "mail-auto-review", scope);
}

export const storePath = () => join(localFolder(), "operations", "dossiers.sqlite");

export const inquiryReceiptDate = "COALESCE(json_extract(data,'$.businessReceivedAt'),at)";

export function operationsStore(readOnly = false) {
  const path = storePath();
  if (!readOnly) {
    mkdirSync(join(localFolder(), "operations"), { mode: 0o700, recursive: true });
    try {
      closeSync(openSync(path, "wx", 0o600));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  if (!existsSync(path)) return null;
  const stats = lstatSync(path);
  if (!stats.isFile() || stats.mode & 0o077) throw Error("private store required");
  const database = new DatabaseSync(path, { readOnly });
  database.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
  if (!readOnly) database.exec(schema);
  return database;
}

// Existing site/fetch tables are intentionally neither dropped nor rewritten. They are historical
// evidence only; the simplified runtime never schedules or performs website requests.
const schema = [
  "PRAGMA journal_mode=WAL",
  "PRAGMA synchronous=FULL",
  "CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY,v TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS sources(src TEXT,id INTEGER,box TEXT,stamp TEXT,mkey TEXT,disposition TEXT,PRIMARY KEY(src,id))",
  "CREATE INDEX IF NOT EXISTS by_message ON sources(mkey)",
  "CREATE TABLE IF NOT EXISTS evidence(src TEXT,id INTEGER,bucket TEXT,peer TEXT,mkey TEXT,at TEXT,kind TEXT,lane TEXT,data TEXT," +
    "PRIMARY KEY(src,id,peer,kind,lane),FOREIGN KEY(src,id) REFERENCES sources(src,id) ON DELETE CASCADE)",
  "CREATE INDEX IF NOT EXISTS evidence_message ON evidence(mkey)",
  "CREATE INDEX IF NOT EXISTS inquiry_by_date ON evidence(at) WHERE kind IN ('public','in','context','forward')",
  "CREATE INDEX IF NOT EXISTS projection_clock_dates ON evidence(at,bucket)",
  "CREATE INDEX IF NOT EXISTS evidence_registered_files ON evidence(bucket) WHERE json_array_length(data,'$.signal.fileIds')>0",
  "CREATE INDEX IF NOT EXISTS bucket_evidence ON evidence(bucket,peer,at)",
  "CREATE INDEX IF NOT EXISTS inquiry_rule_candidates ON evidence(at) WHERE json_extract(data,'$.buyerRequest') IS NOT NULL",
  `CREATE INDEX IF NOT EXISTS inquiry_rule_receipt_dates ON evidence(${inquiryReceiptDate}) WHERE json_extract(data,'$.buyerRequest') IS NOT NULL`,
  "CREATE TABLE IF NOT EXISTS work(bucket TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'pending',error TEXT DEFAULT '',due INTEGER DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS work_ready_buckets ON work(bucket,due) WHERE status IN ('pending','failed')",
  "CREATE TABLE IF NOT EXISTS dossiers(id TEXT PRIMARY KEY,bucket TEXT,title TEXT,state TEXT,latest TEXT,updated TEXT,summary TEXT)",
  "CREATE INDEX IF NOT EXISTS recent_dossiers ON dossiers(latest DESC,id)",
  "CREATE INDEX IF NOT EXISTS bucket_dossiers ON dossiers(bucket)",
  "CREATE TABLE IF NOT EXISTS membership(dossier TEXT,peer TEXT,PRIMARY KEY(dossier,peer), FOREIGN KEY(dossier) REFERENCES dossiers(id) ON DELETE CASCADE)",
].join(";\n");

export function atomic<T>(database: DatabaseSync, operation: () => T) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = operation();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function setting(database: DatabaseSync, key: string) {
  return String(database.prepare("SELECT v FROM meta WHERE k=?").get(key)?.v ?? "");
}

export function setSetting(database: DatabaseSync, key: string, value: string) {
  database.prepare("INSERT OR REPLACE INTO meta VALUES(?,?)").run(key, value);
}

function dirty(database: DatabaseSync, bucket: string) {
  database
    .prepare("INSERT INTO work(bucket) VALUES(?) ON CONFLICT(bucket) DO UPDATE SET status='pending',due=0,error=''")
    .run(bucket);
}

function breakdown(database: DatabaseSync, sql: string) {
  return Object.fromEntries(
    database
      .prepare(sql)
      .all()
      .map((row) => [String(row.k), Number(row.n)]),
  ) as Record<string, number>;
}

export function operationsStats(database: DatabaseSync) {
  const sources = breakdown(database, "SELECT src k,count(*) n FROM sources GROUP BY src");
  const eligible = database.prepare("SELECT count(*) n,count(DISTINCT mkey) u FROM sources WHERE mkey<>''").get()!;
  return {
    sources,
    disposition: breakdown(database, "SELECT disposition k,count(*) n FROM sources GROUP BY disposition"),
    uniqueMessages: Number(eligible.u),
    mirrorCopies: Number(eligible.n) - Number(eligible.u),
    peers: Number(database.prepare("SELECT count(DISTINCT peer) n FROM evidence").get()!.n),
    queue: breakdown(database, "SELECT status k,count(*) n FROM work GROUP BY status"),
    dossiers: breakdown(database, "SELECT state k,count(*) n FROM dossiers GROUP BY state"),
    checkpoints: { inbox: setting(database, "cursor:inbox"), archive: setting(database, "cursor:archive") },
    updated: setting(database, "updated"),
  };
}

type Meta = {
  id: string;
  box: string;
  generation: number;
  state: string;
  kind: string;
  revision: string;
  receipt: string | null;
  triage: string | null;
  mid?: string;
  uid?: number;
};

const tables = { inbox: "mail_messages", archive: "mail_folder_messages" };

const joins = " LEFT JOIN mail_accounts b ON b.id=m.account_id AND b.user_id=m.user_id AND b.deleted_at IS NULL ";

export const sourceColumns: Record<MailSource, string> = {
  archive:
    "m.kind,m.sender,m.subject,m.message_id mid,m.occurred_at at,IF(m.kind='inbox',m.mailbox_at,NULL) deliveredAt," +
    "m.recipients AS \u0060to\u0060,LEFT(m.text,16000) text,LEFT(m.html,28000) html",
  inbox:
    "'inbox' kind,m.from_address sender,m.from_name name,m.subject,m.message_id mid,m.received_at at,m.delivery_at deliveredAt," +
    "m.to_address AS \u0060to\u0060,m.cc_address cc,LEFT(m.text_content,16000) text,LEFT(m.html_content,28000) html",
};

const manifests: Record<MailSource, string> = {
  archive:
    "m.kind,CAST(m.connection_version AS CHAR) revision,CAST(IF(m.kind='inbox',m.mailbox_at,NULL) AS CHAR) receipt," +
    "NULL triage,CASE WHEN b.id IS NULL OR m.connection_version<>b.archive_generation THEN 'stale_binding' " +
    "WHEN m.kind NOT IN ('inbox','sent','custom','archive') THEN 'excluded_folder' ELSE 'eligible' END state FROM mail_folder_messages m" +
    joins,
  inbox:
    "'inbox' kind,m.message_id mid,m.uid,CAST(m.updated_at AS CHAR) revision,CAST(m.delivery_at AS CHAR) receipt,t.kind triage,CASE WHEN b.id IS NULL OR NOT (" +
    currentInbox +
    ") THEN 'stale_or_deleted' " +
    "WHEN COALESCE(JSON_CONTAINS(r.hit_rules,'\"manual_spam\"'),0)=1 THEN 'spam' ELSE 'eligible' END state FROM mail_messages m" +
    joins +
    " LEFT JOIN mail_rule_reviews r ON r.message_id=m.id AND r.user_id=m.user_id LEFT JOIN mail_triage t ON t.message_id=m.id AND t.generation=b.archive_generation AND t.user_id=m.user_id AND t.account_id=m.account_id ",
};

const sourceIds = "CAST(m.id AS CHAR) id,CAST(m.account_id AS CHAR) box,";

function removeSource(db: DatabaseSync, src: MailSource, id: string) {
  for (const r of db
    .prepare("SELECT DISTINCT bucket FROM evidence WHERE mkey=(SELECT mkey FROM sources WHERE src=? AND id=?)")
    .all(src, id))
    dirty(db, String(r.bucket));
  db.prepare("DELETE FROM sources WHERE src=? AND id=?").run(src, id);
}

// The high-water cursor and all source/evidence rows commit together. A bounded rolling ID/stamp
// reconciliation also catches out-of-order MySQL commits, later spam marks, deletion and rebinding.
export async function ingestPage(
  db: DatabaseSync,
  sql: Connection,
  src: MailSource,
  boxes: ReviewBox[],
  channels: Channels,
  maximum: number,
  audit = false,
  crashBeforeCommit?: () => void,
) {
  const ck = (audit ? "audit:" : "cursor:") + src,
    start = Number(setting(db, ck) || 0);
  const rows = await select<Meta>(
    sql,
    "SELECT " +
      sourceIds +
      "COALESCE(b.archive_generation,-1) generation," +
      manifests[src] +
      " WHERE m.id>? AND m.id<=? ORDER BY m.id LIMIT 300",
    [start, maximum],
  );
  const end = rows.length ? Number(rows.at(-1)!.id) : Math.max(start, maximum);
  const old = db.prepare("SELECT id,stamp FROM sources WHERE src=? AND id>? AND id<=?").all(src, start, end);
  const existing = new Map(old.map((r) => [String(r.id), String(r.stamp)]));
  const scope = setting(db, "scope");
  const copies = src === "inbox" ? await inboxCopies(sql, rows) : undefined;
  const stamps = new Map(
    rows.map((r) => [r.id, JSON.stringify([scope, r.box, r.generation, r.state, r.kind, r.revision, r.triage,
      ...(r.receipt ? [r.receipt] : []), ...(copies?.has(r.id) ? [copies.get(r.id)!.stamp] : [])])]),
  );
  const changed = rows.filter((r) => existing.get(r.id) !== stamps.get(r.id)),
    wanted = changed.filter((r) => r.state === "eligible" || r.state === "spam").map((r) => r.id);
  const messages = wanted.length
    ? await select<Original>(
        sql,
        "SELECT " +
          sourceIds +
          sourceColumns[src] +
          " FROM " +
          tables[src] +
          " m WHERE m.id IN (" +
          wanted.map(() => "?").join(",") +
          ")",
        wanted,
      )
    : [];
  const bindings = new Map(boxes.map((b) => [b.id, b])),
    own = ownerIdentity(boxes);
  const data = new Map(messages.map((m) => [m.id, m]));
  const save = db.prepare("INSERT INTO sources VALUES(?,?,?,?,?,?)"),
    add = db.prepare("INSERT OR IGNORE INTO evidence VALUES(?,?,?,?,?,?,?,?,?)");
  return atomic(db, () => {
    if (Number(setting(db, ck) || 0) !== start) return { changed: 0, done: false };
    const buckets = new Set<string>();
    for (const id of existing.keys()) if (!stamps.has(id)) removeSource(db, src, id);
    for (const r of changed) {
      removeSource(db, src, r.id);
      const box = bindings.get(r.box),
        m = data.get(r.id);
      let disposition = r.state,
        key = "",
        pieces: ReturnType<typeof extractPieces>["pieces"] = [];
      if (m && box && r.state === "spam") {
        key = copyKey(m, emailAddress(m.sender), plainMail(m), envelope(m, src).to);
      } else if (m && box) {
        m.triage = r.triage ?? undefined;
        const parsed = extractPieces(m, src, box, channels, own, copies?.get(r.id)?.mid);
        key = parsed.key;
        pieces = parsed.pieces;
        disposition = pieces.length ? "represented" : "no_external_business_peer";
      }
      save.run(src, r.id, r.box, stamps.get(r.id)!, key, disposition);
      const deliveredAt = m?.deliveredAt instanceof Date && Number.isFinite(+m.deliveredAt) ? m.deliveredAt.toISOString() : undefined;
      if (disposition === "spam")
        for (const old of db.prepare("SELECT DISTINCT bucket FROM evidence WHERE mkey=?").all(key))
          buckets.add(String(old.bucket));
      for (const item of pieces) {
        const bucket = groupBucket(item.peer);
        buckets.add(bucket);
        const author = item.piece.author;
        const receipt = author && author.occurrence !== "转发原发件人" && item.piece.signal?.kind !== "forward" ? deliveredAt : undefined;
        add.run(
          src,
          r.id,
          bucket,
          item.peer,
          key,
          item.piece.proof.at,
          item.kind,
          item.lane,
          JSON.stringify(receipt ? { ...item.piece, businessReceivedAt: receipt } : item.piece),
        );
      }
    }
    for (const b of buckets) dirty(db, b);
    const done = end >= maximum || !rows.length;
    setSetting(db, ck, String(audit && done ? 0 : end));
    if (changed.length) setSetting(db, "updated", new Date().toISOString());
    crashBeforeCommit?.();
    return { changed: changed.length, done };
  });
}

export async function highWater(sql: Connection, src: MailSource) {
  const rows = await select<{ id: number }>(sql, "SELECT COALESCE(MAX(id),0) id FROM " + tables[src]);
  return Number(rows[0].id);
}

export const visibleEvidence =
  "NOT EXISTS (SELECT 1 FROM sources blocked WHERE blocked.mkey=e.mkey AND blocked.disposition='spam')";

function reviewDatabaseOptions() {
  const url = localDatabase();
  return {
    host: url.hostname,
    port: Number(url.port) || 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.slice(1),
    timezone: "Z",
    supportBigNumbers: true,
    bigNumberStrings: true,
  };
}

export function openReviewDatabase() {
  return mysql.createConnection(reviewDatabaseOptions());
}

export function openStreamingReviewDatabase() {
  return createConnection(reviewDatabaseOptions());
}

export async function select<T>(database: Connection, sql: string, args: (string | number)[] = []) {
  const [rows] = await database.query<RowDataPacket[]>(sql, args);
  return rows as T[];
}
