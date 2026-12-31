import { RULES, CATEGORIES } from './rules.js';
import { findHost } from './engine.js';
import { ICONS } from './icons.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

const KINDS = {
  url: 'Loaded file', header: 'HTTP header', meta: 'Meta tag', cookie: 'Cookie', title: 'Page title', ip: 'Server IP address', asset: 'HTTP header of the site\'s own files', script: 'Code in the page', logo: 'Payment logo on the page',
  csp: 'Allowed by the server (Content-Security-Policy)', hint: 'Prepared connection (preconnect)', js: 'JavaScript variable',
  css: 'CSS variable', dom: 'HTML element', protocol: 'Transfer protocol', implied: 'Implied by',
};
const PROBES = {
  $react: 'React internals on DOM nodes (__reactFiber$)', $vue3: 'Vue app on DOM nodes (__vue_app__)',
  $vue2: 'Vue instance on DOM nodes (__vue__)', $nuxt: 'Nuxt instance in the Vue app ($nuxt.versions)',
};
const LEVELS = { 3: 'Certain', 2: 'Likely', 1: 'Possible' };
const level = (confidence) => (confidence >= 90 ? 3 : confidence >= 65 ? 2 : 1);

const params = new URLSearchParams(location.search);
const tabId = params.has('tab') ? Number(params.get('tab')) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
const key = `tab:${tabId}`;
const open = new Set();
let state = null;
let rendered = '';

function icon({ name, cat }) {
  const entry = ICONS[name] ?? ICONS[`category:${cat}`];
  if (typeof entry === 'string') {
    if (!entry.startsWith('lucide-')) return el('img', { className: 'icon logo', src: `icons/tech/${entry}`, alt: '' });
    const symbol = el('span', { className: 'icon symbol', ariaHidden: 'true' });
    symbol.style.maskImage = `url("icons/tech/${entry}")`;
    return symbol;
  }
  const [hex, path] = entry;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const brightness = (r * 299 + g * 587 + b * 114) / 255000;
  // Very dark or light brand colors would be invisible in one of the themes: use the text color instead.
  if (brightness > 0.2 && brightness < 0.85) svg.style.setProperty('--brand', `#${hex}`);
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  shape.setAttribute('d', path);
  svg.append(shape);
  return svg;
}

function explanation({ confidence, unverified, evidence }) {
  const kinds = new Set(evidence.map((e) => e.kind)).size;
  const basis = kinds > 1 ? `${kinds} different kinds of evidence support each other.`
    : evidence[0].kind === 'implied' ? 'Not seen directly, only inferred from other findings.'
      : 'Based on a single kind of evidence.';
  return `${LEVELS[level(confidence)]}, ${confidence}%. ${basis}${unverified ? ' This signature has not been confirmed on a real site yet, so it is capped at 80%.' : ''}`;
}

function details(tech) {
  const items = tech.evidence.map((e) => {
    const signal = PROBES[e.signal] ?? e.signal;
    return el('li', {},
      el('div', {}, el('span', { className: 'kind', textContent: KINDS[e.kind] }), el('code', { textContent: e.value ? `${signal}: ${e.value}` : signal })),
      el('span', { className: 'percent', textContent: `${e.w}%`, title: 'Confidence if this were the only evidence' }));
  });
  return el('div', { className: 'why' },
    el('p', { textContent: explanation(tech) }),
    el('ul', {}, ...items),
    el('a', { href: `https://${tech.site}`, target: '_blank', rel: 'noreferrer', textContent: `${tech.name} website` }));
}

function row(tech) {
  const n = level(tech.confidence);
  const name = el('span', { className: 'name', textContent: tech.name });
  if (tech.version) name.append(el('span', { className: 'version', textContent: tech.version }));
  const button = el('button', { type: 'button', className: 'row', title: `${LEVELS[n]}: show evidence` },
    icon(tech), name,
    el('span', { className: `strata l${n}`, ariaHidden: 'true' }, el('i'), el('i'), el('i')),
    el('span', { className: 'percent', textContent: `${tech.confidence}%` }));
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

function hosting() {
  const ip = state.headers?.[state.docUrl]?.[':ip'] ?? '';
  const { host, edge } = findHost(state.results);
  const local = /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|169\.254\.|\[?(?:::1|f[cd]|fe80))/i.test(ip);
  const where = ip && `Server IP ${ip}`;
  if (host) return { name: host.name, tech: host, confidence: host.confidence, note: [edge && `behind ${edge.name}`, !edge && where].filter(Boolean).join(', '), ip, edge };
  if (edge) return { name: 'Hidden', tech: edge, note: `${edge.name} sits in front of the server, so the actual host is not visible.`, ip, edge };
  if (local) return { name: 'Local network', note: where, ip };
  if (ip) return { name: 'Unknown provider', note: where, ip, lookup: true };
  return { name: 'Not known yet', note: 'Reload the page to read the server address.', ip };
}

function renderHosting() {
  const { name, tech, confidence, note, ip, lookup } = hosting();
  const small = el('small', { textContent: note });
  if (lookup) small.append(' · ', el('a', { href: `https://stat.ripe.net/${encodeURIComponent(ip)}`, target: '_blank', rel: 'noreferrer', textContent: 'look up at RIPE' }));
  $('hosting').hidden = false;
  $('hosting').replaceChildren(icon(tech ?? { name: '', cat: 'hosting' }), el('div', {}, 'Hosting: ', el('b', { textContent: name }), small),
    ...(confidence ? [el('span', { className: 'percent', textContent: `${confidence}%` })] : []));
}

function render() {
  const fingerprint = JSON.stringify([state?.url, state?.results, state?.error, state?.headersSeen, state?.docUrl]);
  if (fingerprint === rendered) return; // do not rebuild open rows and focus without a reason
  rendered = fingerprint;

  const results = state?.results;
  $('copy').hidden = !results?.length;
  if (results) renderHosting(); else $('hosting').hidden = true;
  $('notice').hidden = !results || state.headersSeen;
  if (state?.url) { try { $('host').textContent = new URL(state.url).hostname || 'SiteStrata'; } catch { /* keep the title */ } }

  if (!results) {
    $('summary').textContent = state?.error ? 'Analysis not possible' : 'Reading page …';
    $('list').replaceChildren(...(state?.error
      ? [el('p', { className: 'message', textContent: 'The browser does not allow extensions on this page. This applies to internal pages, error pages, the Web Store and local files. Open a regular website and try again there.' })] : []));
    return;
  }

  $('notice').firstElementChild.textContent = 'This tab was already open. The HTTP headers for server and CDN are still missing.';
  const sure = results.filter((t) => level(t.confidence) === 3).length;
  $('summary').textContent = results.length ? `${results.length} detected, ${sure} of them certain` : 'Nothing detected';
  if (!results.length) {
    $('list').replaceChildren(el('p', { className: 'message', textContent: `None of the ${RULES.length} known technologies left a trace here.` }));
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
  const { name, edge, ip } = hosting();
  const host = { provider: ['Hidden', 'Unknown provider', 'Not known yet'].includes(name) ? null : name, behind: edge?.name ?? null, ip: ip || null };
  let label = 'Copied';
  try {
    await navigator.clipboard.writeText(JSON.stringify({ url: state.url, hosting: host, technologies }, null, 2));
  } catch { label = 'Failed'; }
  $('copy').textContent = label;
  setTimeout(() => { $('copy').textContent = 'Copy JSON'; }, 1500);
});

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes[key]?.newValue) { state = changes[key].newValue; render(); }
});
state = (await chrome.storage.session.get(key))[key] ?? null;
render();
chrome.runtime.sendMessage({ type: 'scan', tabId }).catch(() => {});
