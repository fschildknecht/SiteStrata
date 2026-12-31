import { RULES, CATEGORIES } from './rules.js';
import { ICONS } from './icons.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const KINDS = {
  url: 'Geladene Datei', header: 'HTTP-Header', meta: 'Meta-Tag', cookie: 'Cookie', title: 'Seitentitel', js: 'JavaScript-Variable',
  css: 'CSS-Variable', dom: 'HTML-Element', protocol: 'Übertragungsprotokoll', implied: 'Folgt aus',
};
const PROBES = {
  $react: 'React-Interna an DOM-Knoten (__reactFiber$)', $vue3: 'Vue-App an DOM-Knoten (__vue_app__)',
  $vue2: 'Vue-Instanz an DOM-Knoten (__vue__)', $nuxt: 'Nuxt-Instanz in der Vue-App ($nuxt.versions)',
};
const LEVELS = { 3: 'Sicher', 2: 'Wahrscheinlich', 1: 'Möglich' };
const level = (confidence) => (confidence >= 90 ? 3 : confidence >= 65 ? 2 : 1);

const params = new URLSearchParams(location.search);
const tabId = params.has('tab') ? Number(params.get('tab')) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
const key = `tab:${tabId}`;
const open = new Set();
let state = null;
let rendered = '';

function icon(name) {
  const entry = ICONS[name];
  if (!entry) return el('span', { className: 'initial', textContent: name[0], ariaHidden: 'true' });
  const [hex, path] = entry;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const brightness = (r * 299 + g * 587 + b * 114) / 255000;
  // Sehr dunkle oder helle Markenfarben wären in einem der Themes unsichtbar: dann Textfarbe.
  if (brightness > 0.2 && brightness < 0.85) svg.style.setProperty('--brand', `#${hex}`);
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function explanation({ confidence, unverified, evidence }) {
  const kinds = new Set(evidence.map((e) => e.kind)).size;
  const basis = kinds > 1 ? `${kinds} verschiedene Arten von Hinweisen stützen sich gegenseitig.`
    : evidence[0].kind === 'implied' ? 'Nicht direkt gesehen, nur aus anderen Funden abgeleitet.'
      : 'Beruht auf einer einzigen Art von Hinweis.';
  return `${LEVELS[level(confidence)]}, ${confidence} %. ${basis}${unverified ? ' Diese Signatur ist noch an keiner echten Seite bestätigt, deshalb höchstens 80 %.' : ''}`;
}

function details(tech) {
  const items = tech.evidence.map((e) => {
    const signal = PROBES[e.signal] ?? e.signal;
    return el('li', {},
      el('div', {}, el('span', { className: 'kind', textContent: KINDS[e.kind] }), el('code', { textContent: e.value ? `${signal}: ${e.value}` : signal })),
      el('span', { className: 'percent', textContent: `${e.w} %`, title: 'So sicher wäre dieser Hinweis allein' }));
  });
  return el('div', { className: 'why' },
    el('p', { textContent: explanation(tech) }),
    el('ul', {}, ...items),
    el('a', { href: `https://${tech.site}`, target: '_blank', rel: 'noreferrer', textContent: `Website von ${tech.name}` }));
}

function row(tech) {
  const n = level(tech.confidence);
  const name = el('span', { className: 'name', textContent: tech.name });
  if (tech.version) name.append(el('span', { className: 'version', textContent: tech.version }));
  const button = el('button', { type: 'button', className: 'row', title: `${LEVELS[n]}: Begründung anzeigen` },
    icon(tech.name), name,
    el('span', { className: `strata l${n}`, ariaHidden: 'true' }, el('i'), el('i'), el('i')),
    el('span', { className: 'percent', textContent: `${tech.confidence} %` }));
  const wrap = el('div', {}, button);
  const sync = () => {
    const isOpen = open.has(tech.name);
    button.setAttribute('aria-expanded', String(isOpen));
    wrap.querySelector('.why')?.remove();
    if (isOpen) wrap.append(details(tech));
  };
  button.addEventListener('click', () => {
    if (!open.delete(tech.name)) open.add(tech.name);
    sync();
  });
  sync();
  return wrap;
}

function render() {
  const fingerprint = JSON.stringify([state?.url, state?.results, state?.error, state?.headersSeen]);
  if (fingerprint === rendered) return; // offene Zeilen und Fokus nicht grundlos neu aufbauen
  rendered = fingerprint;

  const results = state?.results;
  $('copy').hidden = !results?.length;
  $('notice').hidden = !results || state.headersSeen;
  if (state?.url) { try { $('host').textContent = new URL(state.url).hostname || 'SiteStrata'; } catch { /* Titel bleibt */ } }

  if (!results) {
    $('summary').textContent = state?.error ? 'Keine Analyse möglich' : 'Seite wird gelesen …';
    $('list').replaceChildren(...(state?.error
      ? [el('p', { className: 'message', textContent: 'Der Browser erlaubt Erweiterungen auf dieser Seite nicht. Das gilt für interne Seiten, Fehlerseiten, den Web Store und lokale Dateien. Öffne eine normale Website und versuche es dort.' })] : []));
    return;
  }

  $('notice').firstElementChild.textContent = 'Dieser Tab war schon offen. Für Server und CDN fehlen noch die HTTP-Header.';
  const sure = results.filter((t) => level(t.confidence) === 3).length;
  $('summary').textContent = results.length ? `${results.length} erkannt, davon ${sure} sicher` : 'Nichts erkannt';
  if (!results.length) {
    $('list').replaceChildren(el('p', { className: 'message', textContent: `Keine der ${RULES.length} bekannten Technologien hat hier Spuren hinterlassen.` }));
    return;
  }
  $('list').replaceChildren(...Object.entries(CATEGORIES).flatMap(([cat, label]) => {
    const group = results.filter((t) => t.cat === cat);
    return group.length ? [el('section', {}, el('h2', { textContent: label }), ...group.map(row))] : [];
  }));
}

$('reload').addEventListener('click', () => chrome.tabs.reload(tabId));
$('copy').addEventListener('click', async () => {
  const technologies = state.results.map(({ name, cat, version, confidence, evidence }) => ({
    name, category: CATEGORIES[cat], version: version || null, confidence,
    evidence: evidence.map(({ kind, signal, value, w }) => ({ kind, signal, value: value || undefined, weight: w })),
  }));
  let label = 'Kopiert';
  try {
    await navigator.clipboard.writeText(JSON.stringify({ url: state.url, technologies }, null, 2));
  } catch { label = 'Fehlgeschlagen'; }
  $('copy').textContent = label;
  setTimeout(() => { $('copy').textContent = 'JSON kopieren'; }, 1500);
});

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[key]?.newValue) { state = changes[key].newValue; render(); }
});
state = (await chrome.storage.session.get(key))[key] ?? null;
render();
chrome.runtime.sendMessage({ type: 'scan', tabId }).catch(() => {});
