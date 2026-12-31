// Diese Funktionen werden per chrome.scripting in die Seite injiziert.
// Sie müssen eigenständig sein: kein Zugriff auf Importe oder äussere Variablen.

/** Isolierte Umgebung: DOM, Meta-Tags, geladene URLs, CSS-Variablen, Protokoll. */
export function collectPage({ dom, css, metaNames }) {
  const urls = new Set();
  const addUrl = (u) => {
    if (u && urls.size < 1000 && /^https?:/.test(u)) urls.add(u.slice(0, 400));
  };
  for (const el of document.querySelectorAll('script[src], iframe[src]')) addUrl(el.src);
  for (const el of document.querySelectorAll('link[href]')) {
    // preconnect/dns-prefetch/canonical belegen keine Nutzung
    if (/stylesheet|preload|modulepreload|icon/i.test(el.rel)) addUrl(el.href);
  }
  for (const entry of performance.getEntriesByType('resource')) addUrl(entry.name);

  const wanted = new Set(metaNames);
  const metas = [];
  for (const el of document.querySelectorAll('meta[content]')) {
    const name = (el.getAttribute('name') || el.getAttribute('property') || '').toLowerCase();
    if (wanted.has(name) && metas.length < 50) metas.push({ name, content: el.content.slice(0, 200) });
  }

  const domHits = {};
  for (const { selector, attr } of dom) {
    const el = document.querySelector(selector);
    if (el) domHits[selector] = attr ? (el.getAttribute(attr) || '').slice(0, 200) : '';
  }

  const cssHits = {};
  const styles = [document.body, document.documentElement].filter(Boolean).map((el) => getComputedStyle(el));
  for (const name of css) {
    for (const style of styles) {
      const value = style.getPropertyValue(name).trim();
      if (value) { cssHits[name] = value.slice(0, 80); break; }
    }
  }

  return {
    href: location.href,
    title: document.title.trim().slice(0, 200),
    urls: [...urls],
    metas,
    dom: domHits,
    css: cssHits,
    protocol: performance.getEntriesByType('navigation')[0]?.nextHopProtocol ?? '',
  };
}

/**
 * Umgebung der Seite: globale Variablen.
 * 'a.b.c' = Pfad, 'name*' = Präfix eines Globals, '$name' = Spezialprüfung unten.
 */
export function collectGlobals(paths) {
  const hits = {};
  const describe = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, 100) : '');
  let names;

  for (const path of paths) {
    if (path[0] === '$') continue;
    try {
      if (path.endsWith('*')) {
        names ??= Object.getOwnPropertyNames(window);
        if (names.some((n) => n.startsWith(path.slice(0, -1)))) hits[path] = '';
        continue;
      }
      const parts = path.split('.');
      let value = window[parts[0]];
      // <div id="Stripe"> erzeugt window.Stripe: das ist kein Beleg.
      if (value instanceof Element || value instanceof HTMLCollection || (value && value.window === value)) continue;
      for (let i = 1; i < parts.length && value != null; i++) value = value[parts[i]];
      if (value !== undefined && value !== null && value !== false) hits[path] = describe(value);
    } catch { /* Getter der Seite dürfen fehlschlagen */ }
  }

  // Frameworks ohne Globals hinterlassen Spuren direkt an DOM-Knoten.
  try {
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.currentNode, i = 0; el && i < 3000; el = walker.nextNode(), i++) {
      if (el.__vue_app__ && !('$vue3' in hits)) {
        hits.$vue3 = describe(el.__vue_app__.version);
        const nuxt = el.__vue_app__.$nuxt?.versions?.nuxt;
        if (nuxt) hits.$nuxt = describe(nuxt);
      }
      if (el.__vue__ && !('$vue2' in hits)) hits.$vue2 = describe(el.__vue__.$root?.constructor?.version);
      if (!('$react' in hits)) {
        for (const key of Object.keys(el)) {
          if (/^(__reactFiber\$|__reactContainer\$|__reactInternalInstance\$|_reactRootContainer$)/.test(key)) {
            hits.$react = '';
            break;
          }
        }
      }
    }
  } catch { /* siehe oben */ }
  return hits;
}
