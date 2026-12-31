"""Fetches the vendor's website icon for technologies without a free icon.

Only needed during development: python scripts/fetch-favicons.py   (requires Pillow and Node)
Result: extension/icons/tech/<name>.webp, then run "npm run icons".
Existing files are left unchanged.
"""
import io, json, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin
from urllib.request import Request, urlopen

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'extension/icons/tech'
SIZE = 40
# Sites whose icon does not belong to the technology itself, and sites that must not be contacted.
SHARED = re.compile(r'^(github\.com|developer\.mozilla\.org|developer\.chrome\.com|web\.dev|rfc-editor\.org|learn\.microsoft\.com|angular\.dev|(?:[\w-]+\.)*(?:readthedocs\.io|wordpress\.com|baidu\.com|bdstatic\.com|archive\.org))')


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.found = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        rel = (a.get('rel') or '').lower()
        if tag == 'link' and a.get('href') and 'icon' in rel and 'mask' not in rel:
            size = re.match(r'(\d+)', a.get('sizes') or '')
            self.found.append((int(size[1]) if size else (180 if 'apple' in rel else 32), a['href']))


def get(url, limit):
    with urlopen(Request(url, headers={'User-Agent': 'Mozilla/5.0', 'Accept': '*/*'}), timeout=8) as r:
        return r.geturl(), r.read(limit)


def decode(data):
    image = Image.open(io.BytesIO(data))
    if image.format == 'ICO':
        image.size = max(image.ico.sizes())
    image = image.convert('RGBA')
    box = image.getchannel('A').getbbox()
    if not box or min(image.size) < 16 or len(image.getcolors(1 << 24)) < 2:
        raise ValueError('empty or too small')
    image = image.crop(box)
    image.thumbnail((SIZE, SIZE), Image.LANCZOS)
    canvas = Image.new('RGBA', (SIZE, SIZE))
    canvas.paste(image, ((SIZE - image.width) // 2, (SIZE - image.height) // 2))
    return canvas


def fetch(entry):
    name, site, slug = entry
    host = site.split('/')[0]
    candidates = []
    for start in dict.fromkeys([f'https://{site}', f'https://{host}', f'https://www.{host}']):
        try:
            base, html = get(start, 600_000)
            parser = Links()
            parser.feed(html.decode('utf-8', 'replace'))
            # just above the target size is sharpest, too small ones last
            links = sorted(parser.found, key=lambda x: (x[0] < SIZE, abs(x[0] - SIZE)))
            candidates += [urljoin(base, href) for _, href in links] + [urljoin(base, '/favicon.ico')]
            break
        except Exception:
            continue
    candidates.append(f'https://{host}/favicon.ico')
    for url in list(dict.fromkeys(candidates))[:8]:
        try:
            decode(get(url, 2_000_000)[1]).save(OUT / f'{slug}.webp', quality=88, method=6)
            return name, True
        except Exception:
            continue
    return name, False


if __name__ == '__main__':
    OUT.mkdir(parents=True, exist_ok=True)
    listing = subprocess.run(['node', str(ROOT / 'scripts/build-icons.js'), '--missing'], capture_output=True, text=True, encoding='utf-8', check=True)
    todo = [e for e in json.loads(listing.stdout) if not SHARED.match(e[1])]
    with ThreadPoolExecutor(24) as pool:
        results = list(pool.map(fetch, todo))
    print(f'{sum(ok for _, ok in results)} of {len(results)} fetched. Failed: {", ".join(n for n, ok in results if not ok)}')
