import { RULES } from './rules.js';
import { compileRules, buildProbes, findEvidence, mergeEvidence, evaluate } from './engine.js';
import { findNetwork } from './network-lookup.js';
import { collectPage, collectGlobals } from './collect.js';

const compiled = compileRules(RULES);
const probes = buildProbes(compiled);
const headerNames = new Set(probes.headerNames);

// State per tab. storage.session lives in memory only and survives the service worker going to sleep.
const tabs = new Map();
const timers = new Map();
const ready = chrome.storage.session.get(null).then((all) => {
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith('tab:') && !tabs.has(Number(key.slice(4)))) tabs.set(Number(key.slice(4)), value);
  }
});

const getTab = (tabId) => {
  if (!tabs.has(tabId)) tabs.set(tabId, { documentId: null, url: '', docUrl: '', headers: {}, docUrls: {}, evidence: {}, results: null, error: null });
  return tabs.get(tabId);
};
const save = (tabId) => chrome.storage.session.set({ [`tab:${tabId}`]: tabs.get(tabId) }).catch(() => {});
const keepNewest = (map) => { for (const old of Object.keys(map).slice(0, -8)) delete map[old]; };
const stripHash = (url) => url.split('#')[0];

function startDocument(tabId, documentId, url) {
  const tab = getTab(tabId);
  // A bfcache document keeps its ID, but its URL may have changed through pushState.
  const docUrl = tab.docUrls[documentId] ?? stripHash(url);
  tab.docUrls[documentId] = docUrl;
  keepNewest(tab.docUrls);
  Object.assign(tab, { documentId, url, docUrl, evidence: {}, results: null, error: null });
  return tab;
}

async function setBadge(tabId, count) {
  try {
    await chrome.action.setBadgeText({ tabId, text: count ? String(count) : '' });
  } catch { /* the tab has been closed in the meantime */ }
}
chrome.action.setBadgeBackgroundColor({ color: '#2F6699' });
chrome.action.setBadgeTextColor({ color: '#FFFFFF' });

async function scan(tabId) {
  await ready;
  const before = getTab(tabId).documentId;
  const target = { tabId, frameIds: [0] };
  let page, globals;
  try {
    [[page], [globals]] = await Promise.all([
      chrome.scripting.executeScript({ target, func: collectPage, args: [probes] }),
      chrome.scripting.executeScript({ target, world: 'MAIN', func: collectGlobals, args: [probes.js] }),
    ]);
  } catch (error) {
    const tab = getTab(tabId);
    if (tab.documentId === before && !tab.results) {
      tab.error = String(error?.message ?? error);
      await save(tabId);
    }
    return;
  }
  if (!page?.result) return;

  let tab = getTab(tabId);
  if (tab.documentId !== before || page.documentId !== globals?.documentId) return; // navigated on in the meantime
  if (tab.documentId !== page.documentId) tab = startDocument(tabId, page.documentId, page.result.href);

  const cookies = await chrome.cookies.getAll({ url: page.result.href }).catch(() => []);
  if (getTab(tabId).documentId !== page.documentId) return;

  const signals = {
    ...page.result,
    js: globals.result ?? {},
    cookies: cookies.map((c) => c.name),
    headers: { ...tab.headers[tab.docUrl] },
    assetHeaders: assetHeadersOf(tabId, page.documentId),
    urls: [...new Set([...page.result.urls, ...takeRequests(tabId, page.documentId)])],
  };
  if (tab.auth?.[tab.docUrl]) signals.headers['www-authenticate'] = tab.auth[tab.docUrl];
  signals.ip = signals.headers[':ip'] ?? '';
  signals.asn = findNetwork(signals.ip);
  signals.headers['content-security-policy'] = `${signals.headers['content-security-policy'] ?? ''} ${page.result.metaCsp}`;
  mergeEvidence(tab.evidence, findEvidence(compiled, signals));
  tab.url = page.result.href;
  tab.error = null;
  tab.headersSeen = tab.docUrl in tab.headers;
  tab.results = evaluate(compiled, tab.evidence);
  await Promise.all([save(tabId), setBadge(tabId, tab.results.length)]);
}

// Requests observed continuously: this also catches scripts that only load after a click on "Buy".
const requests = new Map();
const ASSET_HEADERS = new Set(['server', 'via', 'x-powered-by']);
function takeRequests(tabId, documentId) {
  const entry = requests.get(tabId);
  if (entry?.documentId !== documentId) return [];
  const urls = [...entry.urls];
  entry.urls.clear();
  return urls;
}
function assetHeadersOf(tabId, documentId) {
  const entry = requests.get(tabId);
  if (entry?.documentId !== documentId) return {};
  return Object.fromEntries(Object.entries(entry.headers).map(([name, values]) => [name, values.join('\n')]));
}

async function evaluateRequests(tabId) {
  await ready;
  const tab = getTab(tabId);
  if (!tab.results) return; // the first scan picks up the requests itself
  const urls = takeRequests(tabId, tab.documentId);
  if (!urls.length) return;
  const assetHeaders = assetHeadersOf(tabId, tab.documentId);
  const known = Object.keys(tab.evidence).length;
  mergeEvidence(tab.evidence, findEvidence(compiled, { urls, assetHeaders, href: tab.url }));
  if (Object.keys(tab.evidence).length === known) return;
  tab.results = evaluate(compiled, tab.evidence);
  await Promise.all([save(tabId), setBadge(tabId, tab.results.length)]);
  schedule(tabId, 1200); // found something new: read version and globals
}

chrome.webRequest.onResponseStarted.addListener(
  (d) => {
    const isFrame = d.type === 'sub_frame';
    // Only what the page itself loads. Content of foreign iframes says nothing about it.
    if (d.tabId < 0 || (isFrame ? d.parentFrameId : d.frameId) !== 0) return;
    const documentId = isFrame ? d.parentDocumentId : d.documentId;
    let entry = requests.get(d.tabId);
    if (entry?.documentId !== documentId) {
      clearTimeout(entry?.timer);
      entry = { documentId, urls: new Set(), headers: {}, timer: null };
      requests.set(d.tabId, entry);
    }
    // The site's own files often come from a different server than the page itself.
    if (!isFrame && d.initiator && d.url.startsWith(`${d.initiator}/`)) {
      for (const { name, value } of d.responseHeaders ?? []) {
        const key = name.toLowerCase();
        if (!ASSET_HEADERS.has(key) || !value) continue;
        const values = (entry.headers[key] ??= []);
        if (values.length < 5 && !values.includes(value)) values.push(value.slice(0, 200));
      }
    }
    if (d.type === 'image' || d.type === 'font') return;
    if (entry.urls.size < 1000) entry.urls.add(d.url.slice(0, 400));
    entry.timer ??= setTimeout(() => { entry.timer = null; evaluateRequests(d.tabId); }, 700);
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['script', 'sub_frame', 'xmlhttprequest', 'stylesheet', 'image', 'font'] },
  ['responseHeaders'],
);

/** Schedules scans; a new call replaces pending ones. */
function schedule(tabId, ...delays) {
  for (const t of timers.get(tabId) ?? []) clearTimeout(t);
  timers.set(tabId, delays.map((ms) => setTimeout(() => scan(tabId), ms)));
}

const isMainDocument = (d) => d.tabId >= 0 && d.frameId === 0 && d.documentLifecycle !== 'prerender';

chrome.webRequest.onResponseStarted.addListener(
  async (d) => {
    if (d.tabId < 0) return;
    const headers = {};
    for (const { name, value = '' } of d.responseHeaders ?? []) {
      const key = name.toLowerCase();
      if (headerNames.has(key)) headers[key] = (key in headers ? `${headers[key]}\n` : '') + value.slice(0, key === 'content-security-policy' ? 12000 : 300);
    }
    if (d.ip) headers[':ip'] = d.ip;
    await ready;
    const tab = getTab(d.tabId);
    const url = stripHash(d.url);
    delete tab.headers[url];
    tab.headers[url] = headers;
    // Remember a few pages so that "Back" (bfcache, no new request) still knows the headers.
    keepNewest(tab.headers);
    save(d.tabId);
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['responseHeaders'],
);

// Browser login (Basic, NTLM ...): remember only the scheme, never credentials.
chrome.webRequest.onAuthRequired.addListener(
  async (d) => {
    if (d.tabId < 0 || d.isProxy) return;
    await ready;
    const { auth = {} } = getTab(d.tabId);
    auth[stripHash(d.url)] = d.scheme;
    keepNewest(auth);
    getTab(d.tabId).auth = auth;
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
);

chrome.webNavigation.onCommitted.addListener(async (d) => {
  if (!isMainDocument(d)) return;
  await ready;
  startDocument(d.tabId, d.documentId, d.url);
  save(d.tabId);
  setBadge(d.tabId, 0);
  schedule(d.tabId, 1500); // safety net for bfcache, where DOMContentLoaded does not fire
});
chrome.webNavigation.onDOMContentLoaded.addListener((d) => isMainDocument(d) && schedule(d.tabId, 0, 2500));
chrome.webNavigation.onCompleted.addListener((d) => isMainDocument(d) && schedule(d.tabId, 0, 3000));
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => isMainDocument(d) && schedule(d.tabId, 800, 3000));

chrome.tabs.onRemoved.addListener(async (tabId) => {
  schedule(tabId);
  timers.delete(tabId);
  clearTimeout(requests.get(tabId)?.timer);
  requests.delete(tabId);
  await ready;
  tabs.delete(tabId);
  chrome.storage.session.remove(`tab:${tabId}`);
});

// Cover tabs that are already open right after installation.
chrome.runtime.onInstalled.addListener(async () => {
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'], discarded: false })) scan(tab.id);
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== 'scan' || sender.id !== chrome.runtime.id) return;
  scan(message.tabId).then(() => reply(true), () => reply(false));
  return true;
});
