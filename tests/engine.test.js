import test from 'node:test';
import assert from 'node:assert/strict';
import { RULES, CATEGORIES } from '../extension/rules.js';
import { findNetwork } from '../extension/network-lookup.js';
import { compileRules, buildProbes, findEvidence, mergeEvidence, evaluate, combine, hostPattern, coversHost, normalizeLabel, findHost, MAX_CONFIDENCE } from '../extension/engine.js';

const compiled = compileRules(RULES);
const detect = (signals) => Object.fromEntries(evaluate(compiled, findEvidence(compiled, signals)).map((t) => [t.name, t]));

test('Rule set is consistent', () => {
  const names = RULES.map((r) => r.name);
  assert.equal(new Set(names).size, names.length, 'duplicate names');
  const implied = new Set(RULES.flatMap((r) => Object.keys(r.implies ?? {})));
  const byName = new Map(RULES.map((r) => [r.name, r]));
  for (const name of implied) assert.ok(byName.has(name), `implies unknown: ${name}`);
  const visit = (name, path) => {
    assert.ok(!path.includes(name), `cycle: ${[...path, name].join(' > ')}`);
    for (const child of Object.keys(byName.get(name).implies ?? {})) visit(child, [...path, name]);
  };
  names.forEach((n) => visit(n, []));
  for (const r of compiled) {
    assert.ok(CATEGORIES[r.cat], `${r.name}: category`);
    const signals = [...r.url, ...r.header, ...r.meta, ...r.cookie, ...r.title, ...r.js, ...r.css, ...r.dom, ...r.script, ...r.network.map(() => ({ w: 90 })), ...r.logo.map(() => ({ w: 50 })), ...r.protocol.map(([, w]) => ({ w }))];
    assert.ok(signals.length || implied.has(r.name), `${r.name}: can never be detected`);
    for (const s of signals) {
      assert.ok(s.w > 0 && s.w <= 100, `${r.name}: weight`);
      if (s.re) assert.ok(!s.re.global, `${r.name}: /g makes the regex stateful`);
      if (s.name) assert.ok(s.name === s.name.toLowerCase() || r.css.includes(s), `${r.name}: name must be lower case`);
    }
  }
});

test('Host pattern matches subdomains, but no similar hosts or parameters', () => {
  const re = hostPattern('js.stripe.com/v3');
  assert.ok(re.test('https://js.stripe.com/v3/'));
  assert.ok(hostPattern('algolia.net').test('https://abc-dsn.algolia.net/1/indexes'));
  assert.ok(!hostPattern('algolia.net').test('https://notalgolia.net/'));
  assert.ok(!hostPattern('algolia.net').test('https://algolia.net.evil.test/'));
  assert.ok(!hostPattern('algolia.net').test('https://x.test/?u=https://algolia.net/'));
});

test('Confidence: same kind counts once, different kinds reinforce, never 100%', () => {
  assert.equal(combine([{ kind: 'url', w: 60 }, { kind: 'url', w: 50 }]), 60);
  assert.equal(combine([{ kind: 'url', w: 60 }, { kind: 'js', w: 50 }]), 80);
  assert.equal(combine([{ kind: 'url', w: 99 }, { kind: 'js', w: 99 }]), MAX_CONFIDENCE);
});

test('Next.js with version, React inferred', () => {
  const r = detect({ js: { 'next.version': '16.4.6' }, urls: ['https://a.test/_next/static/chunks/x.js'] });
  assert.equal(r['Next.js'].version, '16.4.6');
  assert.equal(r.React.evidence[0].kind, 'implied');
  assert.ok(r.React.confidence < r['Next.js'].confidence + 1);
});

test('Weak single hints stay below the display threshold', () => {
  assert.equal(detect({ cookies: ['XSRF-TOKEN'] }).Laravel, undefined);
});

test('GA4, OneTrust and Tailwind 4 yield versions', () => {
  const r = detect({
    urls: ['https://www.googletagmanager.com/gtag/js?id=G-ABC', 'https://cdn.cookielaw.org/scripttemplates/202611.1.0/otBannerSdk.js'],
    css: { '--tw-border-style': 'solid' },
  });
  assert.equal(r['Google Analytics'].version, 'GA4');
  assert.equal(r.OneTrust.version, '202611.1.0');
  assert.equal(r['Tailwind CSS'].version, '4');
  assert.ok(!r['Google Analytics'].evidence[0].signal.includes('?'), 'query parameters do not belong in evidence');
});

test('Hosting panels via header, cookie and title', () => {
  assert.ok(detect({ headers: { 'x-powered-by': 'PHP/8.3.1, PleskLin' } }).Plesk);
  assert.equal(detect({ headers: { server: 'MiniServ/2.105' } }).Webmin.version, '2.105');
  assert.equal(detect({ title: 'Plesk Obsidian 18.0.70' }).Plesk.version, '18.0.70');
  assert.equal(detect({ title: 'How do I install Plesk?' }).Plesk, undefined);
});

test('Unverified signatures are capped', () => {
  const rules = compileRules([{ name: 'X', cat: 'library', site: 'x.test', unverified: true, js: [['x', 97]] }]);
  assert.equal(evaluate(rules, findEvidence(rules, { js: { x: '' } }))[0].confidence, 80);
});

test('Foreign images do not prove a CMS, foreign scripts do', () => {
  const href = 'https://www.a.test/de';
  assert.equal(detect({ href, urls: ['https://news.a.test/wp-content/uploads/x.jpg'] }).WordPress, undefined);
  assert.ok(detect({ href, urls: ['https://news.a.test/wp-content/uploads/x.jpg', 'https://cdn.test/wp-content/plugins/x/y.js'] }).WordPress);
  assert.ok(detect({ href, urls: ['https://www.a.test/wp-content/uploads/x.jpg'] }).WordPress);
});

test('Payment providers before checkout: CSP, preconnect, inline code', () => {
  assert.equal(detect({ headers: { 'content-security-policy': "script-src 'self' https://*.stripe.com" } }).Stripe.confidence, 65);
  assert.equal(detect({ hints: ['https://js.stripe.com/'] }).Stripe.evidence[0].kind, 'hint');
  assert.ok(coversHost('https://js.stripe.com', 'js.stripe.com'));
  assert.ok(!coversHost('*.google.com', 'pay.google.com'));
  assert.ok(!coversHost('*.com', 'js.stripe.com'));
  const index = compiled.flatMap((r) => r.script.map(() => r.name)).indexOf('Stripe');
  const stripe = detect({ script: [index] }).Stripe;
  assert.ok(stripe.confidence > 90);
  assert.ok(!detect({ headers: { 'content-security-policy': 'https://www.googletagmanager.com' } })['Google Tag Manager'], 'applies to payments and security only');
});

test('Payment logos only count as a group', () => {
  assert.ok(normalizeLabel('pi-american_express.svg').includes('americanexpress'));
  assert.ok(normalizeLabel('apple-pay').includes('applepay'));
  const rules = compileRules([{ name: 'Visa', cat: 'payment', site: 'v.test', logo: ['visa'] }, { name: 'Square', cat: 'payment', site: 's.test', logo: ['square'] }]);
  const run = (labels) => evaluate(rules, findEvidence(rules, { labels }));
  assert.equal(run(['square.png']).length, 0);
  assert.equal(run(['square.png', 'Visa Logo']).length, 2);
});

test('Hosting provider via the server IP', () => {
  assert.equal(findNetwork('217.26.48.170'), 29097); // Hostpoint
  assert.equal(findNetwork('149.126.4.102'), 47302); // cyon
  assert.equal(findNetwork('2606:4700::6810:84e5'), 13335); // Cloudflare, IPv6
  for (const ip of ['192.168.1.1', '127.0.0.1', '::1', '', undefined, 'broken', '1:2']) assert.equal(findNetwork(ip), null);
  assert.equal(detect({ ip: '217.26.48.170', asn: 29097 }).Hostpoint.confidence, 90);
});

test('Hosting line: host, platform, CDN in front', () => {
  const at = (signals) => { const { host, edge } = findHost(Object.values(detect(signals))); return [host?.name, edge?.name]; };
  assert.deepEqual(at({ ip: '217.26.48.170', asn: 29097 }), ['Hostpoint', undefined]);
  assert.deepEqual(at({ ip: '1.1.1.1', asn: 13335, headers: { server: 'cloudflare' } }), [undefined, 'Cloudflare']);
  assert.deepEqual(at({ ip: '76.76.21.21', asn: 16509, headers: { server: 'Vercel' } }), ['Vercel', undefined]);
  assert.deepEqual(at({ ip: '3.1.1.1', asn: 16509 }), ['Amazon Web Services', undefined]);
  assert.deepEqual(at({ ip: '3.1.1.1', asn: 16509, headers: { via: '1.1 abc.cloudfront.net (CloudFront)', 'x-amz-cf-id': 'x' } }), [undefined, 'Amazon CloudFront']);
  assert.deepEqual(at({ ip: '9.9.9.9', urls: ['https://cdn.jsdelivr.net/npm/x', 'https://x.s3.amazonaws.com/a.js'] }), [undefined, undefined]);
});

test('Web servers: repeated headers, proxies and asset headers', () => {
  const proxied = detect({ headers: { server: 'nginx/1.27.3\nCaddy' } });
  assert.ok(proxied.Caddy && proxied.Nginx);
  assert.equal(proxied.Nginx.version, '1.27.3');
  assert.ok(detect({ headers: { via: '1.1 Caddy' } }).Caddy);
  assert.ok(detect({ headers: { server: 'FrankenPHP Caddy' } }).FrankenPHP);
  assert.equal(detect({ assetHeaders: { server: 'Caddy' } }).Caddy.confidence, 85);
  for (const [server, name, version] of [['lighttpd/2.0.0', 'lighttpd', '2.0.0'], ['Microsoft-HTTPAPI/2.0', 'Microsoft HTTPAPI', '2.0'], ['WebLogic Server 14.1', 'Oracle WebLogic Server', '14.1'],
    ['SimpleHTTP/0.6 Python/3.12.1', 'SimpleHTTP', '0.6'], ['Jetty(12.0.5)', 'Jetty', '12.0.5'], ['Apache/2.4.62 (Debian)', 'Apache', '2.4.62'], ['Hiawatha v11.6', 'Hiawatha', '11.6']]) {
    assert.equal(detect({ headers: { server } })[name]?.version, version, server);
  }
});

test('Evidence of several scans is merged', () => {
  const a = findEvidence(compiled, { cookies: ['_ga'] });
  mergeEvidence(a, findEvidence(compiled, { js: { gaGlobal: '' } }));
  assert.equal(Object.keys(a['Google Analytics']).length, 2);
});

test('1000 URLs are evaluated quickly', () => {
  const urls = Array.from({ length: 1000 }, (_, i) => `https://cdn${i}.example.test/assets/some/long/path/file-${i}.js?v=${i}`);
  findEvidence(compiled, { urls });
  const start = performance.now();
  findEvidence(compiled, { urls });
  const ms = performance.now() - start;
  console.log(`1000 URLs: ${ms.toFixed(1)} ms`);
  assert.ok(ms < 300, `${ms} ms`);
});

test('buildProbes returns serializable data', () => {
  const probes = buildProbes(compiled);
  assert.deepEqual(JSON.parse(JSON.stringify(probes)).js, probes.js);
});
