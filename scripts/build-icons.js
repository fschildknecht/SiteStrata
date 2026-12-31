// Erzeugt extension/icons.js aus simple-icons (CC0), nur für die in rules.js genannten Icons.
import { readFileSync, writeFileSync } from 'node:fs';
import { RULES } from '../extension/rules.js';

const dir = new URL('../node_modules/simple-icons/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('data/simple-icons.json', dir), 'utf8'));
const hexBySlug = new Map(meta.map((i) => [i.slug, i.hex]));
const icons = {};
const missing = [];
for (const { name, icon } of RULES) {
  if (!icon) continue;
  try {
    const path = /<path d="([^"]+)"/.exec(readFileSync(new URL(`icons/${icon}.svg`, dir), 'utf8'))[1];
    icons[name] = [hexBySlug.get(icon) ?? '000000', path];
  } catch { missing.push(`${name} (${icon})`); }
}
writeFileSync(new URL('../extension/icons.js', import.meta.url),
  `// Generiert mit "npm run icons" aus simple-icons (CC0). Nicht von Hand ändern.\nexport const ICONS = ${JSON.stringify(icons, null, 1)};\n`);
console.log(`${Object.keys(icons).length} Icons geschrieben. Ohne Icon: ${missing.join(', ') || 'keine'}`);
