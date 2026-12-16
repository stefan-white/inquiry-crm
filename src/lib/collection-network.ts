import { connect } from "node:net";
import { companyNetwork } from "./company-network";

type Endpoint = { imapHost:string; imapPort:number };
const reachable = ({imapHost, imapPort}:Endpoint) => new Promise<boolean>(resolve => {
  // Probe the configured destination only, without sending credentials or mail.
  const socket = connect({host:imapHost,port:imapPort});
  const finish = (ok:boolean) => { clearTimeout(timer); socket.destroy(); resolve(ok); };
  const timer = setTimeout(() => finish(false), 4000);
  socket.once("connect", () => finish(true)).once("error", () => finish(false));
});
export function morningGate(probe = reachable) {
  const cache = new Map<string,{opens:number;ready:boolean;next:number}>();
  return async (boxes:(Endpoint & { id:bigint })[], now:number) => {
    const policy = companyNetwork(now);
    if (!policy.available) return [];
    const key = (b:Endpoint) => JSON.stringify([b.imapHost,b.imapPort]);
    const targets = new Map(boxes.map(b=>[key(b),b]));
    await Promise.all([...targets].map(async ([name,b])=>{
      const prev = cache.get(name);
      if (prev?.opens === policy.opens && (prev.ready || prev.next>now)) return;
      const ready = (!policy.warming && prev?.opens !== policy.opens) || await probe(b).catch(()=>false);
      cache.set(name,{opens:policy.opens,ready,next:now+60000});
    }));
    return boxes.filter(b=>cache.get(key(b))?.ready).map(b=>b.id);
  };
}
