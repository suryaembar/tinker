import { wrapJs, cssToJs } from './script.js';

export async function listCreations() {
  return (await chrome.storage.local.get({ creations: [] })).creations;
}
const save = (creations) => chrome.storage.local.set({ creations });

// Needs the "Allow User Scripts" switch on the extension's details page.
export async function userScriptsReady() {
  try { await chrome.userScripts.getScripts(); return true; } catch { return false; }
}

const scriptsFor = (c) => [
  c.css.trim() && { id: `${c.id}-css`, matches: c.matches, js: [{ code: cssToJs(c.css) }], runAt: 'document_start' },
  c.js.trim() && { id: `${c.id}-js`, matches: c.matches, js: [{ code: wrapJs(c.js) }], runAt: 'document_idle' },
].filter(Boolean);

export async function syncAll() {
  const scripts = (await listCreations()).filter((c) => c.enabled).flatMap(scriptsFor);
  await chrome.userScripts.unregister();
  if (scripts.length) await chrome.userScripts.register(scripts);
}

export async function runOnTab(spec, tabId) {
  const js = [spec.css.trim() && { code: cssToJs(spec.css) }, spec.js.trim() && { code: wrapJs(spec.js) }].filter(Boolean);
  const [result] = await chrome.userScripts.execute({ target: { tabId }, js });
  if (result?.error) throw new Error(result.error);
}

export async function addCreation(spec, request) {
  const item = { ...spec, id: `c${crypto.randomUUID()}`, request, enabled: true, createdAt: Date.now() };
  const before = await listCreations();
  await save([item, ...before]);
  try { await syncAll(); } catch (e) { await save(before); await syncAll().catch(() => {}); throw e; }
  return item;
}
export async function setEnabled(id, enabled) {
  await save((await listCreations()).map((c) => (c.id === id ? { ...c, enabled } : c)));
  await syncAll();
}
export async function removeCreation(id) {
  await save((await listCreations()).filter((c) => c.id !== id));
  await syncAll();
}
