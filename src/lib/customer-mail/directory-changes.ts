import type { DatabaseSync } from "node:sqlite";
import { digest, groupBucket } from "./classify";
import { atomic, setting, setSetting, type DirectoryFacts } from "./store";
import type { WebEntity } from "./identity";

type FileSnapshot = { hash: string; buckets: string[] };
type Snapshot = { evidence: string; files: Record<string, FileSnapshot> };

function snapshot(directory: DirectoryFacts, evidence: string): Snapshot {
  const peersByFile = new Map<string, Set<string>>();
  for (const [peer, ids] of directory.targets) {
    for (const id of ids) {
      const set = peersByFile.get(id) ?? new Set<string>();
      // A contact can move between two addresses in the same bucket. Hash
      // addresses separately from buckets to retain that change.
      set.add(peer);
      peersByFile.set(id, set);
    }
  }
  const files: Record<string, FileSnapshot> = {};
  for (const [id, file] of directory.filesById) {
    const peers = [...(peersByFile.get(id) ?? [])].sort();
    files[id] = {
      hash: digest(JSON.stringify([file, peers])),
      buckets: [...new Set(peers.map(groupBucket))],
    };
  }
  return { evidence, files };
}

export function refreshDirectoryWork(
  db: DatabaseSync,
  directory: DirectoryFacts,
  manual: Map<string, WebEntity>,
) {
  const targets = [...directory.targets].map(([key, values]) => [
    key,
    [...values],
  ]);
  // Preserve the old digest so a current projection can adopt the snapshot on upgrade without replay.
  const version = digest(
    JSON.stringify([
      "customer-mail-v1",
      targets,
      [...directory.filesById],
      [...directory.known],
      [...directory.reviewedLinks],
      [...manual],
    ]),
  );
  const disputed = digest(JSON.stringify([...directory.disputed].sort()));
  const previousVersion = setting(db, "directory");
  const previousDisputed = setting(db, "directory-disputed");
  if (version === previousVersion && disputed === previousDisputed) return;
  const next = snapshot(
    directory,
    digest(
      JSON.stringify([
        [...directory.known],
        [...directory.reviewedLinks],
        [...manual],
        disputed,
      ]),
    ),
  );
  const saved = setting(db, "directory-files-v1");
  const previous: Snapshot | null = saved ? JSON.parse(saved) : null;
  atomic(db, () => {
    if (previous && previous.evidence === next.evidence) {
      const changed = new Set<string>();
      const affected = new Set<string>();
      for (const id of new Set([
        ...Object.keys(previous.files),
        ...Object.keys(next.files),
      ])) {
        const before = previous.files[id],
          after = next.files[id];
        if (before?.hash === after?.hash) continue;
        changed.add(id);
        for (const bucket of [
          ...(before?.buckets ?? []),
          ...(after?.buckets ?? []),
        ])
          affected.add(bucket);
      }
      // Older projected evidence can cite a registry ID independently of its current email.
      if (changed.size) {
        const rows = db
          .prepare(
            `SELECT DISTINCT e.bucket FROM evidence e JOIN json_each(e.data,'$.signal.fileIds') ref
          WHERE json_array_length(e.data,'$.signal.fileIds')>0 AND CAST(ref.value AS TEXT) IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify([...changed]));
        for (const row of rows) affected.add(String(row.bucket));
      }
      const dirty = db.prepare(
        "UPDATE work SET status='pending',due=0,error='' WHERE bucket=?",
      );
      for (const bucket of affected) dirty.run(bucket);
    } else if (previous || version !== previousVersion) {
      db.exec("UPDATE work SET status='pending',due=0,error=''");
    } else {
      // Legacy stores had no record of previous disputes. A removed dispute can
      // change the company conclusion only when a sender supplied a company.
      db.exec(
        "UPDATE work SET status='pending',due=0,error='' WHERE bucket IN (SELECT DISTINCT bucket FROM evidence WHERE json_type(data,'$.signal.facts.company')='text')",
      );
      // Newly disputed groups can also have older verified directory facts.
      const dirty = db.prepare(
        "UPDATE work SET status='pending',due=0,error='' WHERE bucket=?",
      );
      for (const peer of directory.disputed) dirty.run(groupBucket(peer));
    }
    setSetting(db, "directory", version);
    setSetting(db, "directory-disputed", disputed);
    setSetting(db, "directory-files-v1", JSON.stringify(next));
  });
}
