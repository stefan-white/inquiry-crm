"""Run once per interval. Credentials belong in a private service environment."""
import argparse
import datetime
import fcntl
import hashlib
import json
import os
import re
from pathlib import Path
import sqlite3
import sys
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from uuid import UUID


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class SyncError(Exception):
    pass


def scheduled_pause(utc):
    local = utc.astimezone(datetime.timezone(datetime.timedelta(hours=8)))
    value = os.getenv("CRM_NETWORK_WINDOW", "").strip()
    if not value:
        return False
    clock = r"([01][0-9]|2[0-3]):([0-5][0-9])"
    match = re.fullmatch(clock + "-" + clock, value)
    if not match:
        raise SyncError("Invalid CRM_NETWORK_WINDOW")
    h1, m1, h2, m2 = map(int, match.groups())
    start, end = h1 * 60 + m1, h2 * 60 + m2
    if start >= end:
        raise SyncError("Invalid CRM_NETWORK_WINDOW")
    return not start <= local.hour * 60 + local.minute < end


def fetch(url, token, data=None, owner=None):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
    if owner:
        headers["X-Website-Expected-Owner"] = owner
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = Request(url, headers=headers, data=data.encode() if data is not None else None)
    try:
        with build_opener(NoRedirect()).open(req, timeout=30) as res:
            raw = res.read(4_000_001)
            if len(raw) > 4_000_000:
                raise SyncError("response_too_large")
            return res.status, json.loads(raw)
    except HTTPError as err:
        raise SyncError("http_" + str(err.code)) from None
    except (URLError, OSError, ValueError):
        raise SyncError("transport_or_json") from None


def body(row):
    path = row["sourcePath"]
    if not isinstance(path, str) or not path.startswith("/") or path.startswith("//") or any(c in path for c in "\\?#"):
        raise SyncError("invalid_source_path")
    payload = dict(contract="example-site/1", siteKey="primary.example.invalid", source="primary.example.invalid",
                   leadId=str(UUID(row["id"])), submittedAt=row["created_at"], name=row["name"],
                   phone=row["phone"], message=row["message"], submitPath=row["submitPath"],
                   pageUrl="https://primary.example.invalid" + path)
    for key in ("company", "email", "productId", "caseId", "business", "requirementType"):
        if row.get(key):
            payload[key] = row[key]
    return json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def deliver(db, crm, auth, owner, counts, source_id, content):
    try:
        url = crm + "/api/integrations/website/leads"
        status, first = fetch(url, auth, content, owner)
        status2, receipt = fetch(url, auth, content, owner)
        if (status not in (200, 201) or status2 != 200 or receipt.get("created") is not False
                or not all(first.get(k) == receipt.get(k) for k in ("siteKey", "websiteLeadId", "id", "sourceId"))
                or receipt.get("ok") is not True or receipt.get("siteKey") != "primary.example.invalid"
                or receipt.get("websiteLeadId") != source_id or not str(receipt.get("id")).isdigit()
                or not str(receipt.get("sourceId")).isdigit()):
            raise SyncError("receipt_mismatch")
        with db:
            db.execute("UPDATE items SET body=NULL, problem=NULL, crm_id=? WHERE id=?", (receipt["id"], source_id))
        counts["confirmed"] += 1
    except SyncError as err:
        with db:
            db.execute("UPDATE items SET problem=? WHERE id=?", (str(err), source_id))
        counts["failed"] += 1


def run(args):
    dt = datetime.datetime.strptime(args.since, "%Y-%m-%dT%H:%M:%S.%fZ")
    if dt.isoformat(timespec="milliseconds") + "Z" != args.since:
        raise SyncError("use_utc_milliseconds")
    site = os.environ.get("WEBSITE_EXPORT_SOURCE_ORIGIN", "https://primary.example.invalid")
    crm = os.environ.get("WEBSITE_EXPORT_CRM_ORIGIN", "http://127.0.0.1:3000")
    def loopback(url):
        parts = urlsplit(url)
        return (parts.hostname == "127.0.0.1" and parts.scheme == "http"
                and url == "http://" + parts.netloc and parts.username is None)
    if site != "https://primary.example.invalid" and not (args.sandbox and loopback(site)):
        raise SyncError("unapproved_source")
    if not loopback(crm) or (args.sandbox and (site == "https://primary.example.invalid" or urlsplit(crm).port == 3000)):
        raise SyncError("unapproved_destination")
    token = os.environ["WEBSITE_EXPORT_EXPORT_TOKEN"]
    counts = dict(source=0, confirmed=0, previous=0, failed=0, conflicts=0)
    mode = "import" if args.apply else "receipts"
    if args.apply:
        auth, owner = os.environ["WEBSITE_LEAD_INGEST_TOKEN"], os.environ["WEBSITE_LEAD_OWNER_USER_ID"]
        db = sqlite3.connect(args.state)
        db.execute("PRAGMA secure_delete=ON")
        db.execute("CREATE TABLE IF NOT EXISTS identity (binding TEXT NOT NULL PRIMARY KEY)")
        db.execute("CREATE TABLE IF NOT EXISTS items (id TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT, crm_id TEXT, problem TEXT)")
        binding = json.dumps([site, crm, owner, args.since, args.only])
        with db:
            db.execute("INSERT INTO identity SELECT ? WHERE NOT EXISTS (SELECT 1 FROM identity)", (binding,))
        if db.execute("SELECT binding FROM identity").fetchone()[0] != binding:
            raise SyncError("state_binding_mismatch")
    after = ""
    while True:
        query = {"since": args.since, "mode": mode}
        if after:
            query["after"] = after
        _, page = fetch(site + "/api/integrations/crm/inquiries/?" + urlencode(query), token)
        if page.get("site") != "primary.example.invalid" or page.get("version") != 1 or not isinstance(page.get("rows"), list):
            raise SyncError("source_contract")
        rows = page["rows"]
        for row in rows:
            ident = str(UUID(row["id"]))
            if ident <= after:
                raise SyncError("source_order")
            after = ident
            if args.only and ident != args.only:
                continue
            counts["source"] += 1
            if args.apply:
                try:
                    content = body(row)
                except (SyncError, KeyError, TypeError, ValueError):
                    with db:
                        db.execute("INSERT INTO items(id,digest,problem) VALUES(?, ?, ?) ON CONFLICT(id) DO UPDATE SET problem=excluded.problem",
                                   (ident, "", "invalid_source_row"))
                    counts["failed"] += 1
                    continue
                digest = hashlib.sha256(content.encode()).hexdigest()
                with db:
                    db.execute("INSERT OR IGNORE INTO items(id,digest,body) VALUES(?,?,?)", (ident, digest, content))
                    saved, crm_id = db.execute("SELECT digest,crm_id FROM items WHERE id=?", (ident,)).fetchone()
                    if saved != digest:
                        db.execute("UPDATE items SET problem='source_changed' WHERE id=?", (ident,))
                        counts["conflicts"] += 1
                    elif crm_id:
                        counts["previous"] += 1
        if page["next"] is None:
            break
        if not rows or page["next"] != after:
            raise SyncError("source_cursor")
    if args.apply:
        # Commit the frozen payload before sending. A crash or lost HTTP reply replays the same identity.
        for ident, content in db.execute("SELECT id,body FROM items WHERE body IS NOT NULL AND coalesce(problem,'') != 'source_changed' ORDER BY id"):
            deliver(db, crm, auth, owner, counts, ident, content)
        counts["unresolved"] = db.execute("SELECT count(*) FROM items WHERE problem IS NOT NULL OR crm_id IS NULL").fetchone()[0]
        db.close()
    if args.only and counts["source"] != 1:
        raise SyncError("selected_receipt_missing")
    print(json.dumps(counts))
    return int(bool(counts.get("unresolved")))


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", required=True)
    parser.add_argument("--only", type=lambda value: str(UUID(value)), help="Limit this run to one approved submission UUID")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--sandbox", action="store_true")
    parser.add_argument("--state", type=Path)
    args = parser.parse_args()
    if args.apply and not args.state:
        parser.error("--apply requires a private --state file")
    if not args.sandbox and not args.only and scheduled_pause(datetime.datetime.now(datetime.timezone.utc)):
        print(json.dumps({"status": "planned_offline", "resume": os.environ["CRM_NETWORK_WINDOW"].strip()[:5] + " Asia/Shanghai"}))
        sys.exit(0)
    try:
        if args.apply:
            lock = open(str(args.state) + ".lock", "a")
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        sys.exit(run(args))
    except (SyncError, KeyError, ValueError, OSError, sqlite3.Error) as exc:
        print(json.dumps({"error": str(exc) if isinstance(exc, SyncError) else type(exc).__name__}), file=sys.stderr)
        sys.exit(1)
