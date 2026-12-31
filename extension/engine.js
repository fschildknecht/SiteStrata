// Bewertung: aus gesammelten Signalen werden Belege, aus Belegen eine Sicherheit in Prozent.
// Keine Browser-APIs hier, damit die Logik in Node testbar bleibt.

export const MIN_CONFIDENCE = 40; // darunter wird nichts angezeigt und nichts gezählt
export const MAX_UNVERIFIED = 80; // Obergrenze für Signaturen, die noch niemand an einer echten Seite gesehen hat
export const MAX_CONFIDENCE = 99; // 100 % gibt es nicht: jede Signatur lässt sich fälschen

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 'js.stripe.com/v3' trifft diesen Host, seine Subdomains und Pfade, die so beginnen. */
export function hostPattern(text) {
  const slash = text.indexOf('/');
  const host = slash < 0 ? text : text.slice(0, slash);
  const path = slash < 0 ? '' : text.slice(slash);
  return new RegExp(`^https?://(?:[^/?#@]+\\.)?${escapeRegex(host)}${path ? `(?::\\d+)?${escapeRegex(path)}` : '(?=[/:?#]|$)'}`, 'i');
}

/** Bringt die Kurzform der Regeln in eine einheitliche Form und kompiliert die Muster einmalig. */
export function compileRules(rules) {
  return rules.map((rule) => ({
    ...rule,
    url: (rule.url ?? []).map(([p, w, version]) => ({ re: typeof p === 'string' ? hostPattern(p) : p, w, version })),
    header: (rule.header ?? []).map(([name, re, w]) => ({ name, re, w })),
    meta: (rule.meta ?? []).map(([name, re, w]) => ({ name, re, w })),
    cookie: (rule.cookie ?? []).map(([re, w]) => ({ re, w })),
    title: (rule.title ?? []).map(([re, w]) => ({ re, w })),
    js: (rule.js ?? []).map(([path, w, re]) => ({ path, w, re })),
    css: (rule.css ?? []).map(([name, w, version]) => ({ name, w, version })),
    dom: (rule.dom ?? []).map(([selector, w, attr]) => ({ selector, w, attr })),
    protocol: rule.protocol ?? [],
    implies: rule.implies ?? {},
  }));
}

/** Was die Seite abfragen muss, abgeleitet aus den Regeln. */
export function buildProbes(compiled) {
  const collect = (kind, key) => [...new Set(compiled.flatMap((r) => r[kind].map((x) => x[key])))];
  return {
    js: collect('js', 'path'),
    css: collect('css', 'name'),
    dom: compiled.flatMap((r) => r.dom.map(({ selector, attr }) => ({ selector, attr }))),
    metaNames: collect('meta', 'name'),
    headerNames: collect('header', 'name'),
  };
}

/** Der stärkere von zwei Belegen für dasselbe Signal; eine bekannte Version geht dabei nie verloren. */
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
 * Rückgabe: { [Technologie]: { [Schlüssel]: { kind, signal, value, w, version } } }
 */
export function findEvidence(compiled, signals) {
  const { urls = [], headers = {}, metas = [], cookies = [], js = {}, css = {}, dom = {}, protocol = '', title = '' } = signals;
  const found = {};

  for (const rule of compiled) {
    const add = (kind, signal, w, value = '', version = '') => {
      const key = `${kind}:${signal}`;
      const bucket = (found[rule.name] ??= {});
      bucket[key] = stronger(bucket[key], { kind, signal, value: clip(String(value)), w, version });
    };

    for (const { re, w, version } of rule.url) {
      for (const url of urls) {
        const m = re.exec(url);
        if (m) { add('url', withoutQuery(url), w, '', m[1] ?? version ?? ''); break; }
      }
    }
    for (const { name, re, w } of rule.header) {
      const value = headers[name];
      const m = value !== undefined && re.exec(value);
      if (m) add('header', name, w, value, m[1] ?? '');
    }
    for (const { name, re, w } of rule.meta) {
      for (const meta of metas) {
        const m = meta.name === name && re.exec(meta.content);
        if (m) add('meta', name, w, meta.content, m[1] ?? '');
      }
    }
    for (const { re, w } of rule.cookie) {
      const name = cookies.find((c) => re.test(c));
      if (name) add('cookie', name, w); // nur der Name, nie der Wert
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
  }
  return target;
}

/**
 * Pro Signalart zählt nur der stärkste Beleg (zwei Skripte vom selben Host sind nicht unabhängig).
 * Verschiedene Arten verstärken sich: 1 - (1-a)(1-b)...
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
      // Genaueste Version gewinnt, bei Gleichstand die aus dem stärkeren Beleg.
      const version = evidence.map((e) => e.version).filter(Boolean)
        .reduce((a, b) => (!a || b.split('.').length > a.split('.').length ? b : a), '');
      return { name: rule.name, cat: rule.cat, site: rule.site, version: version.slice(0, 24), confidence, unverified: Boolean(rule.unverified), evidence };
    })
    .filter((t) => t.confidence >= MIN_CONFIDENCE)
    .sort((a, b) => b.confidence - a.confidence || a.name.localeCompare(b.name));
}
