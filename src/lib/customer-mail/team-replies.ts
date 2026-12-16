import { emailAddress, forwarded, type reviewChannels } from "./identity";

type Channels = ReturnType<typeof reviewChannels>;
export type Letter = {
  id: string; box: string; mailbox: string; kind: "sent" | "inbox"; at: Date; sender: string;
  mid: string; subject: string; recipient: string; parent: string; cc: number; body: string;
  to?: string[]; copied?: string[];
};
const clean = (s: string) => s.replace(/\s+/g, " ").trim();
export const topic = (s: string) => clean(s).replace(/^(?:(?:re|fw|fwd|答复|回复|转发)\s*[:：]\s*)+/i, "").toLowerCase();
const single = <T>(rows: T[]) => rows.length === 1 ? rows[0] : undefined;

export function relay(m: Letter, channels: Channels) {
  return m.kind === "sent" && m.mailbox === m.sender && m.cc === 0 && forwarded.test(m.subject) &&
    channels.publicBoxes.has(m.sender) && channels.owners.has(m.recipient);
}
export function upstream(m: Letter, channels: Channels) {
  return m.kind === "sent" && m.mailbox === m.sender && m.cc === 0 && forwarded.test(m.subject) &&
    channels.lanes.has(m.sender) && channels.publicBoxes.has(m.recipient);
}

// Only compare the first quoted header. An older request may appear verbatim deeper in the same thread.
function quotes(outer: Letter, inner: Letter, full: boolean) {
  const body = clean(outer.body), original = clean(inner.body);
  if (original.length < 160) return false;
  const header = body.match(/\bFrom[:：]?\s+[^<>]{0,180}<([^<>]+)>\s+Date[:：]?\s+.{1,70}?\sTo[:：]?\s+[^<>]{0,180}<([^<>]+)>.{0,900}?\sSubject[:：]?\s+/i);
  if (!header || header.index! > 1200 || emailAddress(header[1]) !== inner.sender ||
      emailAddress(header[2]) !== inner.recipient) return false;
  const quoted = body.slice(header.index! + header[0].length);
  const subject = clean(inner.subject);
  if (!quoted.startsWith(subject)) return false;
  const text = quoted.slice(subject.length).trimStart();
  return full ? text === original : text.startsWith(original.slice(0, 160));
}

function mirrored(sent: Letter, letters: Letter[]) {
  const copies = letters.filter(x => x.kind === "inbox" && x.mailbox === sent.recipient && x.mid === sent.mid);
  const copy = single(copies);
  return copy && copy.sender === sent.sender && copy.recipient === sent.recipient && copy.cc === 0 &&
    copy.subject === sent.subject && +copy.at === +sent.at && copy.body === sent.body ? copy : undefined;
}

// A previous correspondent can be another person explicitly included in the
// original envelope. Never use these historical participants for assignment.
function earlierMessages(start: Letter, letters: Letter[], channels: Channels) {
  const people = new Set([start.sender, ...(start.copied ?? [])].filter(x => emailAddress(x) && !channels.internal(x)));
  const external = (s:string) => people.has(s);
  const history: Letter[] = [];
  let current = start;
  while (current.parent && /^<[^<>\s]+@[^<>\s]+>$/.test(current.parent)) {
    const parent = single(letters.filter(x => x.box === start.box && x.mid === current.parent));
    if (!parent || !parent.body || parent.at >= current.at || parent.mailbox !== start.mailbox ||
        topic(parent.subject) !== topic(start.subject) || forwarded.test(parent.subject)) break;
    const to = parent.to ?? [parent.recipient];
    const copy = parent.copied ?? [];
    const sent = parent.kind === "sent" && parent.sender === start.mailbox && to.length === 1 && external(to[0]);
    const received = parent.kind === "inbox" && external(parent.sender) && to.includes(start.mailbox) &&
      to.every(x => x === start.mailbox || external(x));
    if ((!sent && !received) || !copy.every(external)) break;
    const visible = new Set([parent.sender, ...to, ...copy]);
    if (!visible.has(current.sender)) break;
    history.push(parent);
    current = parent;
  }
  return history.reverse();
}

export function teamReplies(letters: Letter[], channels: Channels) {
  const valid = letters.filter(x => x.mid && x.body && x.at && emailAddress(x.sender) &&
    emailAddress(x.recipient) && topic(x.subject));
  const results = [];
  for (const op of valid.filter(x => relay(x, channels))) {
    const rows = valid.filter(x => topic(x.subject) === topic(op.subject));
    const managed = mirrored(op, rows);
    if (!managed) continue;
    const handoff = single(rows.filter(x => upstream(x, channels) && x.recipient === op.sender &&
      x.sender !== op.recipient && x.at < op.at && quotes(op, x, true)));
    if (!handoff) continue;
    const copied = mirrored(handoff, rows);
    if (!copied || copied.box !== op.box) continue;
    const local = rows.filter(x => x.box === handoff.box && x.mailbox === handoff.mailbox && !forwarded.test(x.subject));
    const incoming = single(local.filter(x => x.kind === "inbox" && x.recipient === handoff.sender &&
      !channels.internal(x.sender) && x.at < handoff.at && quotes(handoff, x, false)));
    if (!incoming || local.filter(x => x.mid === incoming.mid).length !== 1) continue;
    const peer = incoming.sender;
    const direct = (x: Letter) => x.kind === "sent" && x.sender === handoff.sender && x.recipient === peer;
    const replies = local.filter(x => direct(x) && x.at > op.at && quotes(x, incoming, false) &&
      (!x.parent || x.parent === incoming.mid));
    const answer = single(replies.filter(x => !!x.parent)) ?? single(replies);
    if (!answer || local.filter(x => x.mid === answer.mid).length !== 1) continue;
    const chain = [answer];
    const seen = new Map([[answer.mid, answer]]);
    if (answer.parent) {
      for (const x of local.toSorted((a,b) => +a.at - +b.at)) {
        const parent = seen.get(x.parent);
        if (!parent || x.at <= parent.at || local.filter(y => y.mid === x.mid).length !== 1) continue;
        if (!direct(x) && !(x.kind === "inbox" && x.sender === peer && x.recipient === handoff.sender)) continue;
        chain.push(x);
        seen.set(x.mid, x);
      }
    }
    const history = earlierMessages(incoming, letters, channels);
    results.push({ incoming, handoff, copied, op, managed, answer, chain, history, confirmed: !!answer.parent });
  }
  return results.sort((a,b) => +b.op.at - +a.op.at);
}
