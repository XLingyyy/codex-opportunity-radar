function ipv4Number(host: string) {
  return host.split('.').reduce((address, byte) => address * 256 + Number(byte), 0);
}
const reservedIPv4 = (
  [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.88.99.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const
).map(([address, prefix]) => ({
  network: ipv4Number(address) >>> (32 - prefix),
  shift: 32 - prefix,
}));

// WHATWG URL normalizes alternate IPv4 spellings and compresses IPv6 before these checks.
function publicHost(host: string) {
  if (host.startsWith('[')) {
    const [first, second] = host
      .slice(1, -1)
      .split(':')
      .map((word) => parseInt(word || '0', 16));
    return (
      first! >= 0x2000 &&
      first! < 0x4000 &&
      first !== 0x2002 &&
      !(first === 0x2001 && (second! < 0x200 || second === 0xdb8))
    );
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const value = ipv4Number(host);
    return !reservedIPv4.some(({ network, shift }) => value >>> shift === network);
  }
  return (
    host.includes('.') &&
    !/(?:^|\.)(?:localhost|localdomain|local|internal|intranet|lan|home|corp|home\.arpa)$/.test(
      host,
    )
  );
}

export function publicPageUrl(raw: string, localHost?: string): boolean {
  if (!/^https?:\/\//i.test(raw) || /[\\\u0000-\u0020]/u.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.username || url.password || host === localHost?.toLowerCase() || !publicHost(host))
    return false;
  const secret =
    /token|signature|password|passwd|secret|credential|api[_-]?key|access[_-]?key|^(?:key|auth|authorization|code|sig|session|sessionid|jwt|awsaccesskeyid)$/i;
  return [url.searchParams, new URLSearchParams(url.hash.slice(1))].every((params) =>
    [...params.keys()].every((key) => !secret.test(key)),
  );
}

export function canonicalSource(raw: string) {
  const url = new URL(raw);
  url.hash = '';
  for (const key of [...url.searchParams.keys()])
    if (/^utm_(source|medium|campaign|term|content|id)$|^(gclid|fbclid)$/i.test(key))
      url.searchParams.delete(key);
  url.search = url.searchParams.toString();
  return url.href;
}

export function excerptKey(page: string, excerpt: string) {
  return JSON.stringify([canonicalSource(page), excerpt]);
}
