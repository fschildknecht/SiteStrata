"""Generates extension/networks.js: which IP networks belong to the hosting providers in the rules ("network: [ASN]")?

Source: public routing data from RIPEstat. Run again every few months: npm run networks
"""
import ipaddress, json, re, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
URL = 'https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS{}'


def fetch(asn):
    for attempt in range(3):
        try:
            with urlopen(Request(URL.format(asn), headers={'User-Agent': 'Mozilla/5.0'}), timeout=40) as r:
                return asn, [p['prefix'] for p in json.load(r)['data']['prefixes']]
        except Exception as error:
            last = error
            time.sleep(1 + attempt)
    sys.exit(f'AS{asn}: {last}')


def base36(n):
    digits = ''
    while True:
        n, r = divmod(n, 36)
        digits = '0123456789abcdefghijklmnopqrstuvwxyz'[r] + digits
        if not n:
            return digits


rules = ''.join(p.read_text('utf8') for p in (ROOT / 'extension/rules').glob('*.js'))
asns = sorted({int(n) for group in re.findall(r'network: \[([\d, ]+)\]', rules) for n in group.split(',')})
out, total = {}, 0
with ThreadPoolExecutor(8) as pool:
    for asn, prefixes in pool.map(fetch, asns):
        nets = [ipaddress.ip_network(p) for p in prefixes]
        packed = {}
        for version in (4, 6):
            for net in ipaddress.collapse_addresses(n for n in nets if n.version == version):
                if version == 6 and net.prefixlen > 64:
                    continue
                value = int(net.network_address) >> (32 - net.prefixlen if version == 4 else 128 - net.prefixlen)
                packed.setdefault(f'{version}/{net.prefixlen}', []).append(base36(value))
                total += 1
        if not packed:
            sys.exit(f'AS{asn}: no networks')
        out[asn] = {k: ' '.join(v) for k, v in packed.items()}
(ROOT / 'extension/networks.js').write_text(
    '// Generated with "npm run networks" from RIPEstat. Do not edit by hand.\n'
    '// ASN -> { "IP version/prefix length": network parts in base 36 }\n'
    f'export const NETWORKS = {json.dumps(out, separators=(",", ":"))};\n'.replace('},"', '},\n"'), 'utf8', newline='\n')
print(f'{len(out)} provider networks, {total} prefixes')
