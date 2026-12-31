// Scoring: collected signals become evidence, evidence becomes a confidence in percent.
// No browser APIs in here, so that the logic can be tested in Node.

export const MIN_CONFIDENCE = 40; // anything below is neither shown nor counted
const FOREIGN_IMAGE_WEIGHT = 20;
const ASSET_HEADER_WEIGHT = 85;
const NETWORK_WEIGHT = 90;
const PLANNED_WEIGHT = 65;
const LOGO_GROUP_WEIGHT = 75;
const LOGO_SINGLE_WEIGHT = 30;
const MAX_URLS_PER_TECH = 3;
export const MAX_UNVERIFIED = 80; // cap for signatures nobody has seen on a real site yet
export const MAX_CONFIDENCE = 99; // never 100%: every signature can be faked

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 'js.stripe.com/v3' matches this host, its subdomains and paths starting like this. */
export function hostPattern(text) {
  const slash = text.indexOf('/');
  const host = slash < 0 ? text : text.slice(0, slash);
  const path = slash < 0 ? '' : text.slice(slash);
  return new RegExp(`^https?://(?:[^/?#@]+\\.)?${escapeRegex(host)}${path ? `(?::\\d+)?${escapeRegex(path)}` : '(?=[/:?#]|$)'}`, 'i');
}

/** Expands the shorthand of the rules into a uniform shape and compiles the patterns once. */
export function compileRules(rules) {
  return rules.map((rule) => ({
    ...rule,
    url: (rule.url ?? []).map(([p, w, version]) => ({ re: typeof p === 'string' ? hostPattern(p) : p, w, version, pathOnly: typeof p !== 'string' && !p.source.startsWith('^http') })),
    header: (rule.header ?? []).map(([name, re, w]) => ({ name, re, w })),
    meta: (rule.meta ?? []).map(([name, re, w]) => ({ name, re, w })),
    cookie: (rule.cookie ?? []).map(([re, w]) => ({ re, w })),
    title: (rule.title ?? []).map(([re, w]) => ({ re, w })),
    js: (rule.js ?? []).map(([path, w, re]) => ({ path, w, re })),
    css: (rule.css ?? []).map(([name, w, version]) => ({ name, w, version })),
    dom: (rule.dom ?? []).map(([selector, w, attr]) => ({ selector, w, attr })),
    script: (rule.script ?? []).map(([re, w, label]) => ({ re, w, label })),
    logo: rule.logo ?? [],
    network: rule.network ?? [],
    // Payment scripts usually load at checkout, captchas at the form. Only for these does a host being allowed already count.
    plannedHosts: ['payment', 'security'].includes(rule.cat) ? (rule.url ?? []).filter(([p, w]) => typeof p === 'string' && w >= 90).map(([p]) => p.split('/')[0]) : [],
    protocol: rule.protocol ?? [],
    implies: rule.implies ?? {},
  }));
}

// For these vendors a wildcard such as *.google.com says nothing about the payment service.
const SHARED_DOMAINS = /^(?:google|gstatic|amazon|apple|facebook|microsoft|cloudfront|shopify)\./;

/** Does a CSP entry or preconnect host ('*.stripe.com', 'js.stripe.com') cover the host of the rule? */
export function coversHost(entry, host) {
  const name = entry.toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/[:/].*$/, '');
  if (name.startsWith('*.')) {
    const base = name.slice(2);
    return base.includes('.') && !SHARED_DOMAINS.test(base) && (host === base || host.endsWith(`.${base}`) || base.endsWith(`.${host}`));
  }
  return name === host || name.endsWith(`.${host}`);
}

const LABEL_NOISE = /^(?:icons?|logos?|img|image|svg|png|payments?|pay|pi|method|methods|card|cards|credit|creditcard|badge|accepted|accept|with|by|we|color|colou?red|dark|light|white|black|small|large|mini|flat|round|rounded|footer|brand|brands|fa|fab|zahlung|zahlungsart|zahlungsmethode|zahlen|mit|der|die|\d+x?\d*|x\d+|v\d+|[0-9a-f]{8,})$/;

/**
 * A header can be sent several times, e.g. a proxy adds "Server: Caddy" next to the "Server: nginx" of the app behind it.
 * Every value (one per line, or separated by commas) is checked on its own so that ^ and $ keep working.
 */
function matchHeader(re, header) {
  if (header === undefined) return null;
  for (const line of header.split('\n')) {
    for (const value of new Set([line, ...line.split(/,\s*/)])) {
      const m = re.exec(value);
      if (m) return { value: line, version: m[1] ?? '' };
    }
  }
  return null;
}

/** 'pi-american_express.a1b2c3d4.svg' -> 'americanexpress' */
export function normalizeLabel(label) {
  const words = label.toLowerCase().replace(/\.(?:svg|png|jpe?g|webp|gif|avif)$/, '').split(/[^a-z0-9]+/).filter(Boolean);
  const kept = words.filter((w) => !LABEL_NOISE.test(w));
  // 'apple-pay' must not become 'apple'
  return [kept.join(''), words.join('')];
}

/** What has to be probed in the page, derived from the rules. */
export function buildProbes(compiled) {
  const collect = (kind, key) => [...new Set(compiled.flatMap((r) => r[kind].map((x) => x[key])))];
  return {
    js: collect('js', 'path'),
    css: collect('css', 'name'),
    dom: compiled.flatMap((r) => r.dom.map(({ selector, attr }) => ({ selector, attr }))),
    metaNames: collect('meta', 'name'),
    headerNames: [...collect('header', 'name'), 'content-security-policy'],
    script: compiled.flatMap((r) => r.script.map(({ re }) => ({ source: re.source, flags: re.flags }))),
  };
}

/** The stronger of two pieces of evidence for the same signal; a known version is never lost. */
const stronger = (a, b) => {
  if (!a) return b;
  const [win, lose] = b.w > a.w ? [b, a] : [a, b];
  return { ...win, version: win.version || lose.version };
};

const VERSION = /\d+(?:\.\d+)*(?:-[a-z]+[\w.]*)?/i;
const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const withoutQuery = (url) => clip(url.replace(/[?#].*$/, ''));

/**
 * Signale -> Belege. `signals` darf Teilmengen enthalten.
 * Returns: { [technology]: { [key]: { kind, signal, value, w, version } } }
 */
export function findEvidence(compiled, signals) {
  const { urls = [], headers = {}, metas = [], cookies = [], js = {}, css = {}, dom = {}, protocol = '', title = '', href = '', script = [], labels = [], hints = [], ip = '', asn = null, assetHeaders = {} } = signals;
  const csp = [...new Set((headers['content-security-policy'] ?? '').split(/[\s;,]+/).filter((x) => x.includes('.')))];
  const labelSet = new Map(labels.flatMap((l) => normalizeLabel(l).map((n) => [n, l])));
  const logoHits = new Map(compiled.filter((r) => r.logo.length).map((r) => [r.name, r.logo.find((l) => labelSet.has(l))]).filter(([, l]) => l));
  let scriptIndex = 0;
  const origin = /^https?:\/\/[^/]+/.exec(href)?.[0];
  // An embedded image tells something about its own server, not about this site.
  const isForeignImage = (url) => origin && !url.startsWith(`${origin}/`) && /\.(?:jpe?g|png|gif|webp|avif|svg|ico)(?:[?#]|$)/i.test(url);
  const found = {};

  for (const rule of compiled) {
    const add = (kind, signal, w, value = '', version = '') => {
      const key = `${kind}:${signal}`;
      const bucket = (found[rule.name] ??= {});
      bucket[key] = stronger(bucket[key], { kind, signal, value: clip(String(value)), w, version });
    };

    for (const { re, w, version, pathOnly } of rule.url) {
      for (const url of urls) {
        const m = re.exec(url);
        if (!m) continue;
        const foreign = pathOnly && isForeignImage(url);
        add('url', withoutQuery(url), foreign ? Math.min(w, FOREIGN_IMAGE_WEIGHT) : w, '', m[1] ?? version ?? '');
        if (!foreign) break;
      }
    }
    for (const { w, label } of rule.script) {
      if (script.includes(scriptIndex++)) add('script', label, w); // only that it occurs, never the value
    }
    // A single logo can mean anything, several together are a list of payment methods.
    if (logoHits.has(rule.name)) add('logo', clip(labelSet.get(logoHits.get(rule.name)), 60), logoHits.size > 1 ? LOGO_GROUP_WEIGHT : LOGO_SINGLE_WEIGHT);
    for (const host of rule.plannedHosts) {
      const allowed = csp.find((entry) => coversHost(entry, host));
      if (allowed) add('csp', allowed, PLANNED_WEIGHT);
      const hint = hints.find((entry) => coversHost(entry, host));
      if (hint) add('hint', hint, PLANNED_WEIGHT);
    }
    if (asn && rule.network.includes(asn)) add('ip', ip, NETWORK_WEIGHT, `Network AS${asn}`);
    for (const { name, re, w } of rule.header) {
      const hit = matchHeader(re, headers[name]);
      if (hit) add('header', name, w, hit.value, hit.version);
      const asset = matchHeader(re, assetHeaders[name]);
      if (asset) add('asset', name, Math.min(w, ASSET_HEADER_WEIGHT), asset.value, asset.version);
    }
    for (const { name, re, w } of rule.meta) {
      for (const meta of metas) {
        const m = meta.name === name && re.exec(meta.content);
        if (m) add('meta', name, w, meta.content, m[1] ?? '');
      }
    }
    for (const { re, w } of rule.cookie) {
      const name = cookies.find((c) => re.test(c));
      if (name) add('cookie', name, w); // only the name, never the value
    }
    for (const { re, w } of rule.title) {
      const m = re.exec(title);
      if (m) add('title', title.slice(0, 80), w, '', m[1] ?? '');
    }
    for (const { path, w, re } of rule.js) {
      if (!Object.hasOwn(js, path)) continue;
      const value = js[path];
      const m = value ? (re ?? VERSION).exec(value) : null;
      add('js', path, w, value, m ? (m[1] ?? m[0]) : '');
    }
    for (const { name, w, version } of rule.css) {
      if (css[name]) add('css', name, w, css[name], version ?? '');
    }
    for (const { selector, w, attr } of rule.dom) {
      if (!Object.hasOwn(dom, selector)) continue;
      const value = dom[selector];
      add('dom', selector, w, value, attr ? (VERSION.exec(value)?.[0] ?? '') : '');
    }
    for (const [name, w] of rule.protocol) {
      if (protocol === name) add('protocol', name, w);
    }
  }
  return found;
}

/** Vereint Belege mehrerer Scans desselben Dokuments. */
export function mergeEvidence(target, extra) {
  for (const [tech, items] of Object.entries(extra)) {
    const bucket = (target[tech] ??= {});
    for (const [key, item] of Object.entries(items)) {
      bucket[key] = stronger(bucket[key], item);
    }
    const urls = Object.keys(bucket).filter((key) => bucket[key].kind === 'url');
    urls.sort((a, b) => bucket[b].w - bucket[a].w || Boolean(bucket[b].version) - Boolean(bucket[a].version));
    for (const key of urls.slice(MAX_URLS_PER_TECH)) delete bucket[key];
  }
  return target;
}

/**
 * Only the strongest evidence per kind counts (two scripts from the same host are not independent).
 * Different kinds reinforce each other: 1 - (1-a)(1-b)...
 */
export function combine(evidence) {
  const best = {};
  for (const { kind, w } of evidence) best[kind] = Math.max(best[kind] ?? 0, w);
  const doubt = Object.values(best).reduce((rest, w) => rest * (1 - w / 100), 1);
  return Math.min(MAX_CONFIDENCE, Math.round((1 - doubt) * 100));
}

/** Belege -> sortierte Ergebnisliste inklusive Schlussfolgerungen (Next.js -> React). */
export function evaluate(compiled, found) {
  const parents = {};
  for (const rule of compiled) {
    for (const [child, w] of Object.entries(rule.implies)) (parents[child] ??= []).push([rule.name, w]);
  }
  const unverified = new Set(compiled.filter((r) => r.unverified).map((r) => r.name));
  const memo = new Map();
  const resolve = (name) => {
    if (memo.has(name)) return memo.get(name);
    const evidence = Object.values(found[name] ?? {});
    for (const [parent, w] of parents[name] ?? []) {
      const { confidence } = resolve(parent);
      if (confidence >= MIN_CONFIDENCE) {
        evidence.push({ kind: 'implied', signal: parent, value: '', w: Math.round((confidence * w) / 100), version: '' });
      }
    }
    const result = { confidence: evidence.length ? Math.min(combine(evidence), unverified.has(name) ? MAX_UNVERIFIED : MAX_CONFIDENCE) : 0, evidence };
    memo.set(name, result);
    return result;
  };

  return compiled
    .map((rule) => {
      const { confidence, evidence } = resolve(rule.name);
      evidence.sort((a, b) => b.w - a.w);
      // The most precise version wins; on a tie, the one from the stronger evidence.
      const version = evidence.map((e) => e.version).filter(Boolean)
        .reduce((a, b) => (!a || b.split('.').length > a.split('.').length ? b : a), '');
      return { name: rule.name, cat: rule.cat, site: rule.site, version: version.slice(0, 24), confidence, unverified: Boolean(rule.unverified), evidence };
    })
    .filter((t) => t.confidence >= MIN_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
}

// These sit in front of the actual host and hide it.
const EDGES = new Set(['Cloudflare', 'Fastly', 'Akamai', 'Bunny CDN', 'Gcore', 'CDN77', 'KeyCDN', 'QUIC.cloud', 'Amazon CloudFront', 'Azure Front Door']);
// Speed services that show up in the headers but say nothing about the host.
const NOT_A_HOST = new Set(['NitroPack', 'imgix', 'Cloudinary', 'ImageKit', 'Uploadcare', 'Scene7', 'Cloudflare Images']);

/**
 * Who hosts the page itself? Only the server IP and the page's own headers and cookies count, not embedded files.
 * Returns { host, edge }: technologies or null. A platform named in a header (Vercel) beats the network it runs on (AWS).
 */
export function findHost(results) {
  const own = results.filter((t) => t.cat === 'hosting' && !NOT_A_HOST.has(t.name) && t.evidence.some((e) => ['ip', 'header', 'cookie'].includes(e.kind)));
  const byIp = (t) => t.evidence.some((e) => e.kind === 'ip');
  const edges = own.filter((t) => EDGES.has(t.name));
  const edge = edges.find(byIp) ?? edges[0] ?? null;
  const named = (t) => t.evidence.some((e) => e.kind !== 'ip' && e.kind !== 'implied');
  // Behind a CDN the IP belongs to the CDN, e.g. CloudFront answers from the AWS network.
  const hosts = own.filter((t) => !EDGES.has(t.name) && (!edge || named(t)));
  let host = hosts.find((t) => named(t) && !/^(?:AWS|Amazon) /.test(t.name)) ?? hosts[0] ?? null;
  if (host && /^(?:AWS|Amazon) /.test(host.name)) host = results.find((t) => t.name === 'Amazon Web Services') ?? host;
  return { host, edge };
}
