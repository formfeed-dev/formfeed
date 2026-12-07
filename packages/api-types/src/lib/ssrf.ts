/**
 * Static SSRF host rules of spec 07 §2.1, shared by the gateway (request validation), the
 * render-worker (sub-resource interception, webhook dispatch) and the CDN Worker. Dependency-free
 * so it runs on Cloudflare Workers; the worker adds DNS resolution on top (`render/ssrf.ts`).
 *
 * Blocked: private, loopback, link-local, metadata, CGNAT, benchmarking, multicast, reserved and
 * unspecified addresses (IPv4 and IPv6, including IPv4-mapped and NAT64 forms); `localhost`,
 * `*.internal`, `*.fly.dev`, `*.localhost`, `*.local` and the cloud metadata host names.
 */

const blockedSuffixes = ['.internal', '.fly.dev', '.localhost', '.local'];
const blockedHosts = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

/** Dotted-quad only; decimal, octal and hex shorthands are refused (getaddrinfo would accept them). */
export function parseIpv4(text: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** Expands an IPv6 literal to eight 16-bit groups; accepts an embedded IPv4 tail. */
export function parseIpv6(text: string): number[] | null {
  let s = text.toLowerCase();
  const zone = s.indexOf('%');
  if (zone >= 0) s = s.slice(0, zone);
  if (!/^[0-9a-f:.]+$/.test(s) || s.split('::').length > 2) return null;
  // embedded IPv4 (::ffff:1.2.3.4)
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const v4 = parseIpv4(s.slice(lastColon + 1));
    if (!v4) return null;
    s =
      s.slice(0, lastColon + 1) +
      ((v4[0]! << 8) | v4[1]!).toString(16) +
      ':' +
      ((v4[2]! << 8) | v4[3]!).toString(16);
  }
  const [head, tail] = s.split('::');
  const headGroups = head ? head.split(':') : [];
  const tailGroups = tail ? tail.split(':') : [];
  if (s.includes('::')) {
    const fill = 8 - headGroups.length - tailGroups.length;
    if (fill < 1) return null;
    const groups = [...headGroups, ...Array<string>(fill).fill('0'), ...tailGroups];
    return toGroups(groups);
  }
  return headGroups.length === 8 ? toGroups(headGroups) : null;
}

function toGroups(groups: string[]): number[] | null {
  const out: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    out.push(parseInt(g, 16));
  }
  return out;
}

function ipv4IsPrivate(p: number[]): boolean {
  const [a, b] = p as [number, number];
  return (
    a === 0 || // this network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 169 && b === 254) || // link-local and cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && p[2] === 0) || // IETF protocol assignments
    (a === 192 && b === 0 && p[2] === 2) || // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && p[2] === 100) || // TEST-NET-2
    (a === 203 && b === 0 && p[2] === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

function ipv6IsPrivate(g: number[]): boolean {
  const first = g[0]!;
  const isZeroPrefix = g.slice(0, 5).every((x) => x === 0);
  if (isZeroPrefix && g[5] === 0xffff) return ipv4IsPrivate(groupsToIpv4(g[6]!, g[7]!)); // IPv4-mapped
  if (isZeroPrefix && g[5] === 0) return true; // :: and ::1 (and deprecated IPv4-compatible)
  if (first === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0))
    return ipv4IsPrivate(groupsToIpv4(g[6]!, g[7]!)); // NAT64 well-known prefix
  if ((first & 0xfe00) === 0xfc00) return true; // ULA fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (first === 0x2002) return ipv4IsPrivate(groupsToIpv4(g[1]!, g[2]!)); // 6to4 carries an IPv4
  return false;
}

function groupsToIpv4(hi: number, lo: number): number[] {
  return [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
}

/** True for any address that must never be fetched; unparseable input counts as private. */
export function isPrivateAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return ipv4IsPrivate(v4);
  const v6 = parseIpv6(address);
  if (v6) return ipv6IsPrivate(v6);
  return true;
}

/** True when a host name is refused before any DNS lookup. */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (host === '' || blockedHosts.has(host)) return true;
  if (blockedSuffixes.some((s) => host.endsWith(s))) return true;
  const literal = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (parseIpv4(literal) || parseIpv6(literal)) return isPrivateAddress(literal);
  // numeric shorthands (2130706433, 0x7f000001, 0177.0.0.1, 127.1) reach loopback through getaddrinfo
  if (/^[0-9a-fx.]+$/i.test(literal) && /\d/.test(literal)) return true;
  return false;
}

export interface UrlPolicy {
  /** Allowed URL schemes; defaults to https only. */
  schemes?: readonly string[];
}

/** Checks a customer-supplied URL (URL-to-PDF source, webhook target) against the static rules. */
export function checkPublicUrl(
  input: string,
  policy: UrlPolicy = {},
): { ok: true; url: URL } | { ok: false; reason: string } {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { ok: false, reason: 'not a valid URL' };
  }
  const schemes = policy.schemes ?? ['https:'];
  if (!schemes.includes(url.protocol)) return { ok: false, reason: `scheme must be ${schemes.join(' or ')}` };
  if (url.username || url.password) return { ok: false, reason: 'credentials in the URL are not allowed' };
  if (isBlockedHost(url.hostname)) return { ok: false, reason: 'host is private or internal' };
  return { ok: true, url };
}
