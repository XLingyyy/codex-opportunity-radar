import { isIP, BlockList } from 'node:net';
import { hostname } from 'node:os';

const private4 = new BlockList();
for (const [ip, bits] of [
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
] as const)
  private4.addSubnet(ip, bits, 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const special6 = new BlockList();
special6.addSubnet('2001::', 23, 'ipv6');
special6.addSubnet('2001:db8::', 32, 'ipv6');
special6.addSubnet('2002::', 16, 'ipv6');

export function publicSourceUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (
    !/^https?:\/\//i.test(raw) ||
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[\\\u0000-\u0020]/u.test(raw)
  )
    return false;
  const host = url.hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '');
  switch (isIP(host)) {
    case 4:
      if (private4.check(host, 'ipv4')) return false;
      break;
    case 6:
      if (!global6.check(host, 'ipv6') || special6.check(host, 'ipv6')) return false;
      break;
    default:
      if (
        !host.includes('.') ||
        host === hostname().toLowerCase() ||
        /(?:^|\.)(?:localhost|localdomain|local|internal|intranet|lan|home|corp|home\.arpa)$/.test(
          host,
        )
      )
        return false;
  }
  const secret =
    /token|signature|password|passwd|secret|credential|api[_-]?key|access[_-]?key|^(?:key|auth|authorization|code|sig|session|sessionid|jwt|awsaccesskeyid)$/i;
  return [url.searchParams, new URLSearchParams(url.hash.slice(1))].every((params) =>
    [...params.keys()].every((key) => !secret.test(key)),
  );
}
