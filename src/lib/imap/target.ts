import { Resolver, lookup } from "node:dns/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

// Validate at configuration time AND pin the verified numeric address for each new socket.
const denied = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0",8],["10.0.0.0",8],["100.64.0.0",10],["127.0.0.0",8],["169.254.0.0",16],
  ["172.16.0.0",12],["192.0.0.0",24],["192.0.2.0",24],["192.31.196.0",24],["192.52.193.0",24],
  ["192.88.99.0",24],["192.168.0.0",16],["192.175.48.0",24],["198.18.0.0",15],["198.51.100.0",24],
  ["203.0.113.0",24],["224.0.0.0",4],["240.0.0.0",4],
] as const) denied.addSubnet(network,bits,"ipv4");
for (const [network,bits] of [["2001::",23],["2001:db8::",32],["2002::",16],["3fff::",20],["2620:4f:8000::",48]] as const)
  denied.addSubnet(network,bits,"ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::",3,"ipv6");
export function publicAddress(address: string) {
  const v=isIP(address);
  if (!v || address.includes("%")) return false;
  return v===4 ? !denied.check(address,"ipv4") : globalV6.check(address,"ipv6") && !denied.check(address,"ipv6");
}
const blocked = () => new Error("IMAP 地址不在允许的网络范围，或无法安全解析");
type Resolve = (host: string) => Promise<{address: string}[]>;
// These provider endpoints are used by the local collector. Resolve them independently
// of the system proxy's DNS when the operator supplies recursive DNS servers.
const providerHosts = new Set(["imap.qiye.163.com.", "imaphz.qiye.163.com.", "imap.mxhichina.com."]);
const encryptedResolvers = [
  { name: "cloudflare", address: "1.1.1.1", servername: "cloudflare-dns.com", path: "/dns-query" },
  { name: "google", address: "8.8.8.8", servername: "dns.google", path: "/resolve" },
];

async function encryptedAddressLookup(host: string, endpoint: typeof encryptedResolvers[number]) {
  const query = new URLSearchParams({ name: host, type: "A" });
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = https.get({
      hostname: endpoint.address, servername: endpoint.servername, rejectUnauthorized: true, agent: false,
      path: `${endpoint.path}?${query}`, headers: { host: endpoint.servername, accept: "application/dns-json" },
      signal: AbortSignal.timeout(3000),
    }, resolve);
    request.once("error", reject);
  });
  try {
    if (response.statusCode !== 200) return [];
    let bytes = 0;
    const chunks: Buffer[] = [];
    for await (const chunk of response) {
      const part = Buffer.from(chunk);
      bytes += part.length;
      if (bytes > 16_384) return [];
      chunks.push(part);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      Status: number; TC?: boolean; Question?: { name: string; type: number }[]; Answer?: { type: number; data: string }[];
    };
    if (result.Status !== 0 || result.TC || result.Question?.length !== 1 ||
        result.Question[0].name.toLowerCase().replace(/\.$/, "") !== host.slice(0, -1) ||
        result.Question[0].type !== 1 || !Array.isArray(result.Answer)) return [];
    const answers = result.Answer.filter(answer => answer.type === 1);
    return answers.every(answer => isIP(answer.data) === 4 && publicAddress(answer.data))
      ? answers.map(answer => ({ address: answer.data })) : [];
  } finally {
    response.destroy();
  }
}

async function resolveConventionalMailHost(host: string) {
  const servers = process.env.CRM_IMAP_PROVIDER_DNS?.split(",").map(s => s.trim()).filter(Boolean);
  if (servers?.length && providerHosts.has(host)) {
    const resolver = new Resolver({ timeout: 1600, tries: 1 });
    resolver.setServers(servers);
    // Connect only to a returned A record, with the original TLS server name.
    // imapTarget applies the same public-address check to every result.
    const addresses = await resolver.resolve4(host).catch(() => []);
    if (addresses.length) return addresses.map(address => ({address}));
  }
  return lookup(host, {all:true});
}

async function resolveMailHost(host: string) {
  const conventional = await resolveConventionalMailHost(host).catch(() => []);
  if (conventional.length && conventional.every(({ address }) => publicAddress(address))) return conventional;
  if (!providerHosts.has(host)) return conventional;
  const enabled = new Set(process.env.CRM_IMAP_PROVIDER_DOH?.split(",").map(name => name.trim().toLowerCase()));
  for (const endpoint of encryptedResolvers.filter(resolver => enabled.has(resolver.name))) {
    const addresses = await encryptedAddressLookup(host, endpoint).catch(() => []);
    if (addresses.length) return addresses;
  }
  return conventional;
}

export async function imapTarget(input: string, port: number, resolve: Resolve = resolveMailHost) {
  const host = input.trim().toLowerCase().replace(/\.$/,""), family = isIP(host);
  if (host.includes("%") || !Number.isInteger(port) || port < 1 || port > 65535) throw blocked();
  if (!family && (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/.test(host)
      || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(host))) throw blocked();
  const addresses = family ? [{address:host}] : await resolve(host+".").catch(() => {throw blocked()});
  // An exception binds a literal endpoint, never all addresses behind a user-controlled hostname.
  const exceptions = (process.env.CRM_IMAP_ALLOWED_ENDPOINTS ?? "").split(",").map(s=>s.trim());
  if (!addresses.length || addresses.some(({address})=>{
    const v=isIP(address);
    if (!v || address.includes("%")) return true;
    if (family && exceptions.includes(v===6 ? "["+address+"]:"+port : address+":"+port)) return false;
    return !publicAddress(address);
  })) throw blocked();
  return {host:addresses[0].address, servername:family ? undefined : host};
}
