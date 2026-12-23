// Who is asking, for sign-in limits. The address of the connection is a fact;
// X-Forwarded-For is a claim that anyone can write, so it counts only when it
// comes from a proxy the operator listed.
import { BlockList, isIP } from "node:net";

/** One spelling for an IPv4 address that arrives inside IPv6. */
export function plainAddress(ip: string | undefined) {
  if (!ip || !isIP(ip)) return null;
  return ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
}

const family = (ip: string) => isIP(ip) === 6 ? "ipv6" as const : "ipv4" as const;

/** Addresses and CIDR ranges, separated by commas. Throws on anything else. */
export function proxyList(value: string | undefined): BlockList | null {
  const parts = (value ?? "").split(",").map(part => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const list = new BlockList();
  for (const part of parts) {
    const [ip, bits, ...rest] = part.split("/");
    const size = isIP(ip) === 6 ? 128 : 32;
    // A range of everyone would hand the limit back to whoever writes the header.
    if (!isIP(ip) || rest.length || (bits !== undefined && (!/^[1-9]\d{0,2}$/.test(bits) || Number(bits) > size))) {
      throw new Error(`DORACK_TRUSTED_PROXIES: "${part}" is not an IP address or a CIDR range such as 192.0.2.0/24.`);
    }
    if (bits === undefined) list.addAddress(ip, family(ip));
    else list.addSubnet(ip, Number(bits), family(ip));
  }
  return list;
}

/** The nearest address that no listed proxy vouches for. */
export function clientAddress(peer: string | undefined, forwarded: string | undefined, proxies: BlockList | null) {
  let at = plainAddress(peer);
  if (!at) return "unknown";
  const hops = forwarded?.split(",") ?? [];
  // Proxies append, so the end of the list is the part the client did not write.
  while (proxies?.check(at, family(at)) && hops.length) {
    const next = plainAddress(hops.pop()!.trim());
    if (!next) break;
    at = next;
  }
  return at;
}

/** What one visitor can hold: an IPv4 address, or a whole IPv6 /64. */
export function visitor(ip: string) {
  if (isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split("%")[0].split("::").map(side => side.split(":").filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map(group => parseInt(group, 16).toString(16)).join(":") + "::/64";
}
