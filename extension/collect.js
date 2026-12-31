// These functions are injected into the page via chrome.scripting.
// They must be self-contained: no access to imports or outer variables.

/** Isolierte Umgebung: DOM, Meta-Tags, geladene URLs, CSS-Variablen, Protokoll. */
export function collectPage({ dom, css, metaNames, script }) {
  const urls = new Set();
  const addUrl = (u) => {
    if (u && urls.size < 1000 && /^https?:/.test(u)) urls.add(u.slice(0, 400));
  };
  for (const el of document.querySelectorAll('script[src], iframe[src]')) addUrl(el.src);
  for (const el of document.querySelectorAll('link[href]')) {
    // preconnect/dns-prefetch/canonical do not prove usage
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

  const hints = [...document.querySelectorAll('link[rel~="preconnect"][href], link[rel~="dns-prefetch"][href]')].slice(0, 60).map((el) => el.href);
  const metaCsp = document.querySelector('meta[http-equiv="content-security-policy" i]')?.content ?? '';

  // Inline code: only which pattern occurs is returned, never the content.
  const code = [];
  for (let size = 0, i = 0; i < document.scripts.length && size < 800000; i++) {
    const text = document.scripts[i].src ? '' : document.scripts[i].textContent.slice(0, 400000);
    if (text) { code.push(text); size += text.length; }
  }
  const scriptHits = [];
  script.forEach(({ source, flags }, i) => {
    const re = new RegExp(source, flags);
    if (code.some((text) => re.test(text))) scriptHits.push(i);
  });

  // Labels and file names of small graphics: they reveal payment logos.
  const labels = new Set();
  const addLabel = (s) => { if (s && s.length < 80 && labels.size < 1500) labels.add(s.trim()); };
  const fileName = (u) => (u && !u.startsWith('data:') ? u.split(/[?#]/)[0].split('/').pop() : '');
  for (const el of document.querySelectorAll('img')) {
    for (const s of [el.alt, el.title, fileName(el.getAttribute('src')), fileName(el.dataset.src)]) addLabel(s);
  }
  for (const el of document.querySelectorAll('svg')) {
    for (const s of [el.getAttribute('aria-label'), el.getAttribute('aria-labelledby'), el.id, el.querySelector('title')?.textContent]) addLabel(s);
  }
  for (const el of document.querySelectorAll('svg use')) addLabel((el.getAttribute('href') || el.getAttribute('xlink:href') || '').split('#').pop());
  for (const el of document.querySelectorAll('[class*="payment" i] *, [class*="zahlung" i] *')) {
    if (el.children.length === 0 && el.textContent.length < 40) addLabel(el.textContent);
    addLabel(el.getAttribute('aria-label') || el.getAttribute('title'));
    if (typeof el.className === 'string') el.className.split(/\s+/).forEach(addLabel);
  }

  return {
    hints,
    metaCsp,
    script: scriptHits,
    labels: [...labels],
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
 * Environment of the page: global variables.
 * 'a.b.c' = path, 'name*' = prefix of a global, '$name' = special check below.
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
      // <div id="Stripe"> creates window.Stripe: that is no evidence.
      if (value instanceof Element || value instanceof HTMLCollection || (value && value.window === value)) continue;
      for (let i = 1; i < parts.length && value != null; i++) value = value[parts[i]];
      if (value !== undefined && value !== null && value !== false) hits[path] = describe(value);
    } catch { /* getters of the page may throw */ }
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
  } catch { /* see above */ }
  return hits;
}
