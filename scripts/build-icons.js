// Erzeugt extension/icons.js. Quellen in dieser Reihenfolge:
//   1. "icon" of the rule: 'slug' = simple-icons (CC0), 'logos:slug' = gilbarbara/logos (CC0), 'devicon:slug' = devicon (MIT),
//      'lucide:slug' = neutral symbol from Lucide (ISC), shown in the text color
//   2. extension/icons/tech/<name>.webp, fetched with scripts/fetch-favicons.py
// Anything without either gets the symbol of its category in the popup.
// With --missing: only prints the technologies without an icon as JSON.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { RULES } from '../extension/rules.js';

const root = new URL('../', import.meta.url);
const tech = new URL('extension/icons/tech/', root);
const json = (path) => JSON.parse(readFileSync(new URL(`node_modules/${path}`, root), 'utf8'));
const hexBySlug = new Map(json('simple-icons/data/simple-icons.json').map((i) => [i.slug, i.hex]));
const sets = { logos: json('@iconify-json/logos/icons.json'), devicon: json('@iconify-json/devicon/icons.json'), lucide: json('@iconify-json/lucide/icons.json') };
const CATEGORY_ICONS = {
  framework: 'blocks', cms: 'layout-template', shop: 'shopping-cart', ui: 'palette', library: 'package', backend: 'code-xml', server: 'server', hosting: 'cloud',
  panel: 'sliders-horizontal', build: 'hammer', analytics: 'chart-column', tags: 'tags', consent: 'cookie', ads: 'megaphone', payment: 'credit-card', search: 'search',
  media: 'play', marketing: 'message-circle', security: 'shield', monitoring: 'activity', standard: 'file-check',
};
const slugify = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const listOnly = process.argv.includes('--missing');
mkdirSync(tech, { recursive: true });
if (!listOnly) for (const f of readdirSync(tech)) if (f.endsWith('.svg')) rmSync(new URL(f, tech));

const icons = {};
const missing = [];
const broken = [];
for (const { name, site, icon } of [...RULES, ...Object.entries(CATEGORY_ICONS).map(([cat, key]) => ({ name: `category:${cat}`, icon: `lucide:${key}` }))]) {
  if (icon?.includes(':')) {
    const [set, key] = icon.split(':');
    const data = sets[set]?.icons[key];
    if (data) {
      const file = `${set}-${key}.svg`;
      const [w, h] = [data.width ?? sets[set].width ?? 16, data.height ?? sets[set].height ?? 16];
      if (!listOnly) writeFileSync(new URL(file, tech), `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${w} ${h}">${data.body}</svg>\n`);
      icons[name] = file;
      continue;
    }
    broken.push(`${name} (${icon})`);
  } else if (icon) {
    const file = new URL(`node_modules/simple-icons/icons/${icon}.svg`, root);
    if (existsSync(file)) {
      icons[name] = [hexBySlug.get(icon) ?? '000000', /<path d="([^"]+)"/.exec(readFileSync(file, 'utf8'))[1]];
      continue;
    }
    broken.push(`${name} (${icon})`);
  }
  if (existsSync(new URL(`${slugify(name)}.webp`, tech))) icons[name] = `${slugify(name)}.webp`;
  else missing.push([name, site, slugify(name)]);
}

if (listOnly) {
  console.log(JSON.stringify(missing));
} else {
  writeFileSync(new URL('extension/icons.js', root),
    `// Generated with "npm run icons". Do not edit by hand.\n// Array = [color, SVG path], string = file in icons/tech/\nexport const ICONS = ${JSON.stringify(icons, null, 1)};\n`);
  console.log(`${RULES.length - missing.length} of ${RULES.length} with an icon.`);
  if (broken.length) console.log(`Unknown icon name: ${broken.join(', ')}`);
  console.log(`Category symbol: ${missing.map(([n]) => n).join(', ') || 'none'}`);
}
