import test from 'node:test';
import assert from 'node:assert/strict';
import { RULES, CATEGORIES } from '../extension/rules.js';
import { compileRules, buildProbes, findEvidence, mergeEvidence, evaluate, combine, hostPattern, MAX_CONFIDENCE } from '../extension/engine.js';

const compiled = compileRules(RULES);
const detect = (signals) => Object.fromEntries(evaluate(compiled, findEvidence(compiled, signals)).map((t) => [t.name, t]));

test('Regelwerk ist in sich stimmig', () => {
  const names = RULES.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, 'doppelte Namen');
  const implied = new Set(RULES.flatMap((r) => Object.keys(r.implies ?? {})));
  const byName = new Map(RULES.map((r) => [r.name, r]));
  for (const name of implied) assert.ok(byName.has(name), `implies unbekannt: ${name}`);
  const visit = (name, path) => {
    assert.ok(!path.includes(name), `Zyklus: ${[...path, name].join(' > ')}`);
    for (const child of Object.keys(byName.get(name).implies ?? {})) visit(child, [...path, name]);
  };
  names.forEach((n) => visit(n, []));
  for (const r of compiled) {
    assert.ok(CATEGORIES[r.cat], `${r.name}: Kategorie`);
    const signals = [...r.url, ...r.header, ...r.meta, ...r.cookie, ...r.title, ...r.js, ...r.css, ...r.dom, ...r.protocol.map(([, w]) => ({ w }))];
    assert.ok(signals.length || implied.has(r.name), `${r.name}: nie erkennbar`);
    for (const s of signals) {
      assert.ok(s.w > 0 && s.w <= 100, `${r.name}: Gewicht`);
      if (s.re) assert.ok(!s.re.global, `${r.name}: /g macht Regex zustandsbehaftet`);
      if (s.name) assert.ok(s.name === s.name.toLowerCase() || r.css.includes(s), `${r.name}: Name klein schreiben`);
    }
  }
});

test('Host-Muster trifft Subdomains, aber keine ähnlichen Hosts oder Parameter', () => {
  const re = hostPattern('js.stripe.com/v3');
  assert.ok(re.test('https://js.stripe.com/v3/'));
  assert.ok(hostPattern('algolia.net').test('https://abc-dsn.algolia.net/1/indexes'));
  assert.ok(!hostPattern('algolia.net').test('https://notalgolia.net/'));
  assert.ok(!hostPattern('algolia.net').test('https://algolia.net.evil.test/'));
  assert.ok(!hostPattern('algolia.net').test('https://x.test/?u=https://algolia.net/'));
});

test('Sicherheit: gleiche Art zählt einmal, verschiedene Arten verstärken, nie 100 %', () => {
  assert.equal(combine([{ kind: 'url', w: 60 }, { kind: 'url', w: 50 }]), 60);
  assert.equal(combine([{ kind: 'url', w: 60 }, { kind: 'js', w: 50 }]), 80);
  assert.equal(combine([{ kind: 'url', w: 99 }, { kind: 'js', w: 99 }]), MAX_CONFIDENCE);
});

test('Next.js mit Version, React als Schlussfolgerung', () => {
  const r = detect({ js: { 'next.version': '16.4.6' }, urls: ['https://a.test/_next/static/chunks/x.js'] });
  assert.equal(r['Next.js'].version, '16.4.6');
  assert.equal(r.React.evidence[0].kind, 'implied');
  assert.ok(r.React.confidence < r['Next.js'].confidence + 1);
});

test('Schwache Einzelhinweise bleiben unter der Anzeigeschwelle', () => {
  assert.equal(detect({ cookies: ['XSRF-TOKEN'] }).Laravel, undefined);
});

test('GA4, OneTrust und Tailwind 4 liefern Versionen', () => {
  const r = detect({
    urls: ['https://www.googletagmanager.com/gtag/js?id=G-ABC', 'https://cdn.cookielaw.org/scripttemplates/202611.1.0/otBannerSdk.js'],
    css: { '--tw-border-style': 'solid' },
  });
  assert.equal(r['Google Analytics'].version, 'GA4');
  assert.equal(r.OneTrust.version, '202611.1.0');
  assert.equal(r['Tailwind CSS'].version, '4');
  assert.ok(!r['Google Analytics'].evidence[0].signal.includes('?'), 'Query-Parameter gehören nicht in Belege');
});

test('Hosting-Panels über Header, Cookie und Titel', () => {
  assert.ok(detect({ headers: { 'x-powered-by': 'PHP/8.3.1, PleskLin' } }).Plesk);
  assert.equal(detect({ headers: { server: 'MiniServ/2.105' } }).Webmin.version, '2.105');
  assert.equal(detect({ title: 'Plesk Obsidian 18.0.70' }).Plesk.version, '18.0.70');
  assert.equal(detect({ title: 'Wie installiere ich Plesk?' }).Plesk, undefined);
});

test('Unbestätigte Signaturen sind gedeckelt', () => {
  const rules = compileRules([{ name: 'X', cat: 'library', site: 'x.test', unverified: true, js: [['x', 97]] }]);
  assert.equal(evaluate(rules, findEvidence(rules, { js: { x: '' } }))[0].confidence, 80);
});

test('Belege mehrerer Scans werden vereint', () => {
  const a = findEvidence(compiled, { cookies: ['_ga'] });
  mergeEvidence(a, findEvidence(compiled, { js: { gaGlobal: '' } }));
  assert.equal(Object.keys(a['Google Analytics']).length, 2);
});

test('1000 URLs werden schnell ausgewertet', () => {
  const urls = Array.from({ length: 1000 }, (_, i) => `https://cdn${i}.example.test/assets/some/long/path/file-${i}.js?v=${i}`);
  findEvidence(compiled, { urls });
  const start = performance.now();
  findEvidence(compiled, { urls });
  const ms = performance.now() - start;
  console.log(`1000 URLs: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 300, `${ms} ms`);
});

test('buildProbes liefert serialisierbare Daten', () => {
  const probes = buildProbes(compiled);
  assert.deepEqual(JSON.parse(JSON.stringify(probes)).js, probes.js);
});
