import { RULES } from './rules.js';
import { compileRules, buildProbes, findEvidence, mergeEvidence, evaluate } from './engine.js';
import { collectPage, collectGlobals } from './collect.js';

const compiled = compileRules(RULES);
const probes = buildProbes(compiled);
const headerNames = new Set(probes.headerNames);

// Zustand pro Tab. storage.session liegt nur im Arbeitsspeicher und überlebt den Schlaf des Service Workers.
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
  // Ein bfcache-Dokument behält seine ID, seine URL kann sich per pushState aber geändert haben.
  const docUrl = tab.docUrls[documentId] ?? stripHash(url);
  tab.docUrls[documentId] = docUrl;
  keepNewest(tab.docUrls);
  Object.assign(tab, { documentId, url, docUrl, evidence: {}, results: null, error: null });
  return tab;
}

async function setBadge(tabId, count) {
  try {
    await chrome.action.setBadgeText({ tabId, text: count ? String(count) : '' });
  } catch { /* Tab wurde inzwischen geschlossen */ }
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
  if (tab.documentId !== before || page.documentId !== globals?.documentId) return; // inzwischen weiternavigiert
  if (tab.documentId !== page.documentId) tab = startDocument(tabId, page.documentId, page.result.href);

  const cookies = await chrome.cookies.getAll({ url: page.result.href }).catch(() => []);
  if (getTab(tabId).documentId !== page.documentId) return;

  const signals = {
    ...page.result,
    js: globals.result ?? {},
    cookies: cookies.map((c) => c.name),
    headers: tab.headers[tab.docUrl] ?? {},
  };
  mergeEvidence(tab.evidence, findEvidence(compiled, signals));
  tab.url = page.result.href;
  tab.error = null;
  tab.headersSeen = tab.docUrl in tab.headers;
  tab.results = evaluate(compiled, tab.evidence);
  await Promise.all([save(tabId), setBadge(tabId, tab.results.length)]);
}

/** Plant Scans; ein neuer Aufruf ersetzt noch ausstehende. */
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
      if (headerNames.has(key)) headers[key] = (key in headers ? `${headers[key]}, ` : '') + value.slice(0, 300);
    }
    await ready;
    const tab = getTab(d.tabId);
    const url = stripHash(d.url);
    delete tab.headers[url];
    tab.headers[url] = headers;
    // Einige Seiten merken, damit "Zurück" (bfcache, ohne neue Anfrage) die Header noch kennt.
    keepNewest(tab.headers);
    save(d.tabId);
  },
  { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] },
  ['responseHeaders'],
);

chrome.webNavigation.onCommitted.addListener(async (d) => {
  if (!isMainDocument(d)) return;
  await ready;
  startDocument(d.tabId, d.documentId, d.url);
  save(d.tabId);
  setBadge(d.tabId, 0);
  schedule(d.tabId, 1500); // Sicherheitsnetz für bfcache, wo DOMContentLoaded ausbleibt
});
chrome.webNavigation.onDOMContentLoaded.addListener((d) => isMainDocument(d) && schedule(d.tabId, 0, 2500));
chrome.webNavigation.onCompleted.addListener((d) => isMainDocument(d) && schedule(d.tabId, 0, 3000));
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => isMainDocument(d) && schedule(d.tabId, 800, 3000));

chrome.tabs.onRemoved.addListener(async (tabId) => {
  schedule(tabId);
  timers.delete(tabId);
  await ready;
  tabs.delete(tabId);
  chrome.storage.session.remove(`tab:${tabId}`);
});

// Bereits offene Tabs direkt nach der Installation erfassen.
chrome.runtime.onInstalled.addListener(async () => {
  for (const tab of await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'], discarded: false })) scan(tab.id);
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== 'scan' || sender.id !== chrome.runtime.id) return;
  scan(message.tabId).then(() => reply(true), () => reply(false));
  return true;
});
