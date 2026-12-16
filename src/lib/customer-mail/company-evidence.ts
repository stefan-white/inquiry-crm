import { emailAddress } from "./identity";

type Archive = {
  id: bigint;
  sender: string;
  recipients: unknown;
  at: Date;
  subject: string;
  text: string;
  messageId: string;
  bodyKey: string;
};

export function uniqueAddresses(matches: { id: bigint; email: string }[]) {
  const addresses = new Map<string, bigint | null>();
  for (const match of matches) {
    const email = emailAddress(match.email);
    if (!email) continue;
    const previous = addresses.get(email);
    addresses.set(email, previous === undefined || previous === match.id ? match.id : null);
  }
  return addresses;
}

function participants(value: unknown, addresses: Map<string, bigint | null>) {
  const result = new Map<bigint, string>();
  if (!value || typeof value !== "object") return result;
  for (const [field, label] of [["to", "收件"], ["cc", "抄送"]] as const) {
    const list = (value as Record<string, unknown>)[field];
    if (!Array.isArray(list)) continue;
    for (const person of list) {
      if (typeof person?.address !== "string") continue;
      const id = addresses.get(emailAddress(person.address));
      if (id && !result.has(id)) result.set(id, label);
    }
  }
  return result;
}

export function createCompanyReview(addresses: Map<string, bigint | null>) {
  const seen = new Set<string>();
  const history: { id: bigint; customer: bigint; at: Date; prefix: string }[] = [];
  return (rows: Archive[]) => rows.flatMap(row => {
    const sender = emailAddress(row.sender);
    const customer = addresses.get(sender);
    if (!customer) return [];
    const recipients = participants(row.recipients, addresses);
    recipients.delete(customer);
    if (/^<[^<>\s]+@[^<>\s]+>$/.test(row.messageId)) {
      const key = JSON.stringify([row.messageId, row.at, sender, row.subject, row.bodyKey, row.recipients]);
      if (seen.has(key)) return [];
      seen.add(key);
    }
    const body = row.text.replace(/\s+/g, " ").trim();
    const quoted = history.find(previous => previous.at < row.at && recipients.has(previous.customer) &&
      body.indexOf(previous.prefix) > 0);
    if (body.length >= 400) history.push({ id: row.id, at: row.at, customer, prefix: body.slice(0, 400) });
    return recipients.size ? [{
      id: row.id, at: row.at, subject: row.subject, customer, recipients: [...recipients],
      excerpt: body.slice(0, 320), quotedId: quoted?.id,
    }] : [];
  });
}
