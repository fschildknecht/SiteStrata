// Maps a server IP to its network operator locally. No outside request.
import { NETWORKS } from './networks.js';

let table = null; // 'version/length/network part' -> ASN, built on the first lookup
let lengths = null;

function load() {
  table = new Map();
  lengths = { 4: new Set(), 6: new Set() };
  for (const [asn, groups] of Object.entries(NETWORKS)) {
    for (const [group, values] of Object.entries(groups)) {
      const [version, length] = group.split('/').map(Number);
      lengths[version].add(length);
      for (const value of values.split(' ')) table.set(`${group}/${value}`, Number(asn));
    }
  }
  for (const v of [4, 6]) lengths[v] = [...lengths[v]].sort((a, b) => b - a); // most specific network first
}

/** IPv4 as 32 bits, for IPv6 the upper 64 bits; null for invalid input. */
function parse(ip) {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) return { version: 4, bits: 32, value: v4.slice(1).reduce((n, part) => (n << 8n) | BigInt(part), 0n) };
  const [head, tail] = ip.replace(/^\[|\]$/g, '').split('::');
  if (!ip.includes(':')) return null;
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const parts = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  if (parts.length !== 8 || parts.some((p) => !/^[0-9a-f]{1,4}$/i.test(p))) return null;
  return { version: 6, bits: 64, value: parts.slice(0, 4).reduce((n, part) => (n << 16n) | BigInt(`0x${part}`), 0n) };
}

export function findNetwork(ip) {
  const address = ip && parse(ip);
  if (!address) return null;
  if (!table) load();
  for (const length of lengths[address.version]) {
    const asn = table.get(`${address.version}/${length}/${(address.value >> BigInt(address.bits - length)).toString(36)}`);
    if (asn) return asn;
  }
  return null;
}
