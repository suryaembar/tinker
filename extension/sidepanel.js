import { generate } from './lib/generate.js';
import { MODELS, PROVIDERS, getModel } from './lib/providers.js';
import { parsePartial } from './lib/partial.js';
import { riskFlags } from './lib/validate.js';
import { outlinePage } from './lib/prompt.js';
import { urlMatches } from './lib/matches.js';
import { extensionFiles, zip } from './lib/export.js';
import { listCreations, addCreation, setEnabled, removeCreation, runOnTab, userScriptsReady, syncAll } from './lib/installer.js';

const $ = (id) => document.getElementById(id);
let draft = null; // { spec, request, tried: tab id it was tried on }
let running = null; // AbortController while generating

const say = (text) => { $('status').textContent = text; };
const fail = (text) => { $('error').textContent = text ?? ''; };

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab && /^https?:/.test(tab.url ?? '') ? tab : null;
}

async function refreshPage() {
  const tab = await currentTab();
  $('page-row').hidden = !tab;
  if (tab) $('page-host').textContent = new URL(tab.url).hostname;
}

// Asks for Chrome's switch only once there is something to run, then watches for it.
let setupTimer = 0;
async function refreshSetup() {
  clearTimeout(setupTimer);
  const ready = await userScriptsReady();
  const wasAsking = !$('setup').hidden;
  $('setup').hidden = ready || !(draft || !$('library').hidden);
  $('draft-actions').hidden = !draft || !ready;
  if (ready && wasAsking) await syncAll();
  clearTimeout(setupTimer);
  if (!$('setup').hidden) setupTimer = setTimeout(refreshSetup, 1000);
}

// The key field shows only when the picked model's provider has no working key.
const CHANGE_KEY = 'change-key';
const provider = () => getModel($('model').value).provider;
const savedKey = async () => (await chrome.storage.local.get({ keys: {} })).keys[provider()];
async function refreshKey() {
  const { name, keyUrl } = PROVIDERS[provider()];
  $('key-label').textContent = `${name} API key`;
  $('key-link').href = keyUrl;
  $('key-form').hidden = !!(await savedKey());
  return $('key-form').hidden;
}
function askForKey() {
  $('key-form').hidden = false;
  $('api-key').focus();
}

const IDEAS = ['Show the reading time on articles', 'Give this site a dark theme', 'Add a button that jumps to the top'];
function refreshIdeas() {
  $('ideas').hidden = !!(running || draft || $('request').value || !$('library').hidden);
  $('create').disabled = !$('request').value.trim();
}

function clearDraft() {
  draft = null;
  $('draft-code').textContent = '';
  $('draft').hidden = true;
}

// "https://*.example.com/*" reads as "example.com".
function places(matches) {
  if (matches.some((m) => /^(<all_urls>|[^/]+:\/\/\*\/)/.test(m))) return 'Runs on every site';
  const names = matches.map((m) => m.replace(/^[^/]+:\/\/(\*\.)?/, '').replace(/\/\*?$/, '')).filter(Boolean);
  return names.length ? `Runs on ${[...new Set(names)].join(', ')}` : '';
}

const codeOf = (s) => [s.css && `/* CSS */\n${s.css}`, s.js && `// JavaScript\n${s.js}`].filter(Boolean).join('\n\n');

function showDraft(spec, { streaming }) {
  const first = $('draft').hidden;
  $('draft').hidden = false;
  if (first || !streaming) $('draft-details').open = streaming;
  $('discard').hidden = streaming;
  $('draft-name').textContent = spec.name ?? '';
  $('draft-description').textContent = spec.description ?? '';
  $('draft-matches').textContent = Array.isArray(spec.matches) ? places(spec.matches) : '';
  const code = $('draft-code');
  const pinned = code.scrollHeight - code.scrollTop - code.clientHeight < 30;
  code.textContent = codeOf(spec);
  if (streaming && pinned) code.scrollTop = code.scrollHeight;
  const flags = streaming ? [] : riskFlags(spec);
  $('draft-flags').hidden = !flags.length;
  $('draft-flags').replaceChildren(...flags.map((f) => Object.assign(document.createElement('li'), { textContent: f })));
}

// Draw at most once per frame, however fast text arrives.
let pendingText = null;
let frame = 0;
function drawSoon(text) {
  pendingText = text;
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    const partial = parsePartial(pendingText);
    if (partial && running) showDraft(partial, { streaming: true });
  });
}

const money = (n) => (n === 0 ? 'free' : `$${n.toFixed(4)}`);

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (running) return;
  const request = $('request').value.trim();
  if (!request) return;
  if (!(await refreshKey())) return askForKey();
  if (running) return;
  running = new AbortController();
  clearDraft();
  fail(null);
  refreshIdeas();
  refreshSetup();
  $('create').hidden = true;
  $('model').disabled = true;
  $('stop').hidden = false;
  try {
    const tab = $('use-page').checked ? await currentTab() : null;
    let page = null;
    if (tab) {
      say('Reading the page…');
      try {
        [{ result: page }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: outlinePage });
      } catch { page = { url: tab.url.split(/[?#]/)[0], title: tab.title ?? '', outline: '(Chrome does not allow reading this page)' }; }
    }
    const model = getModel($('model').value);
    const apiKey = await savedKey();
    const result = await generate({
      request, page, model, apiKey, signal: running.signal,
      onEvent: (e) => {
        if (e.type === 'start') say(e.attempt === 1 ? 'Waiting for the model…' : 'Fixing it…');
        if (e.type === 'text') { say(e.attempt === 1 ? 'Writing…' : 'Rewriting…'); drawSoon(e.text); }
      },
    });
    running = null;
    const seconds = (result.latencyMs / 1000).toFixed(1);
    if (result.ok) {
      draft = { spec: result.spec, request, tried: null };
      showDraft(result.spec, { streaming: false });
      await refreshSetup();
      const tokens = (result.usage.input + result.usage.output).toLocaleString();
      say(`Ready in ${seconds}s${result.attempts.length > 1 ? ', fixed on retry' : ''} · ${tokens} tokens · ${money(result.cost)}`);
    } else {
      say('');
      clearDraft();
      fail(`That didn't work, even after a retry. Try rewording it or switching model.\n${result.errors.join('\n')}`);
    }
  } catch (e) {
    clearDraft();
    say('');
    if (e.name !== 'AbortError') fail(e.message);
    if ([401, 403].includes(e.status) || /api key/i.test(e.message)) askForKey();
  } finally {
    running = null;
    $('create').hidden = false;
    $('model').disabled = false;
    $('stop').hidden = true;
    refreshIdeas();
  }
});
$('stop').addEventListener('click', () => running?.abort());
$('request').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) $('form').requestSubmit();
});

const covers = (spec, tab) => tab && spec.matches.some((m) => urlMatches(m, tab.url));

async function act(button, work) {
  button.disabled = true;
  fail(null);
  try { await work(); } catch (e) { fail(e.message); } finally { button.disabled = false; }
}

$('try').addEventListener('click', () => act($('try'), async () => {
  const tab = await currentTab();
  if (!covers(draft.spec, tab)) return say('Open a page it runs on, then try again.');
  await runOnTab(draft.spec, tab.id);
  draft.tried = tab.id;
  say('Running. Reload the page to undo it.');
}));
$('add').addEventListener('click', () => act($('add'), async () => {
  const { spec, request, tried } = draft;
  await addCreation(spec, request);
  clearDraft();
  $('request').value = '';
  say(`Added ${spec.name}`);
  await renderList();
  const tab = await currentTab();
  if (covers(spec, tab) && tried !== tab.id) await runOnTab(spec, tab.id);
}));
$('discard').addEventListener('click', () => {
  clearDraft();
  say('');
  refreshIdeas();
  refreshSetup();
  $('request').focus();
});

function download(c) {
  const url = URL.createObjectURL(zip(extensionFiles(c)));
  const name = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'extension';
  Object.assign(document.createElement('a'), { href: url, download: `${name}.zip` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function renderList() {
  const items = await listCreations();
  $('library').hidden = !items.length;
  const make = (tag, props) => Object.assign(document.createElement(tag), props);
  const button = (label, name, onClick) => {
    const b = make('button', { className: 'text', textContent: label });
    b.setAttribute('aria-label', `${label} ${name}`);
    b.addEventListener('click', () => act(b, () => onClick(b)));
    return b;
  };
  $('list').replaceChildren(...items.map((c) => {
    const toggle = make('input', { type: 'checkbox', checked: c.enabled });
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', c.name);
    toggle.addEventListener('change', () => act(toggle, async () => {
      await setEnabled(c.id, toggle.checked);
      say(`${c.name} is ${toggle.checked ? 'on' : 'off'}. Reload the page to see it.`);
    }));
    const bar = make('div', { className: 'bar' });
    bar.append(button('Download', c.name, () => download(c)), button('Delete', c.name, async (b) => {
      if (!b.classList.contains('danger')) { // first press asks, second press deletes
        b.classList.add('danger');
        b.textContent = 'Delete for good?';
        b.setAttribute('aria-label', `Delete ${c.name} for good?`);
        return;
      }
      await removeCreation(c.id);
      say(`Deleted ${c.name}`);
      await renderList();
    }));
    const details = make('details', {});
    details.append(make('summary', { textContent: c.name }), make('p', { textContent: c.description }), make('p', { className: 'hint', textContent: places(c.matches) }), bar);
    const li = make('li', {});
    li.append(details, toggle);
    return li;
  }));
  refreshIdeas();
  await refreshSetup();
}

$('request').addEventListener('input', refreshIdeas);
$('ideas').replaceChildren(...IDEAS.map((text) => {
  const li = document.createElement('li');
  const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
  b.addEventListener('click', () => { $('request').value = text; refreshIdeas(); $('request').focus(); });
  li.append(b);
  return li;
}));
$('key-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const { keys } = await chrome.storage.local.get({ keys: {} });
  await chrome.storage.local.set({ keys: { ...keys, [provider()]: $('api-key').value.trim() } });
  $('api-key').value = '';
  fail(null);
  await refreshKey();
  $('request').focus();
});
let picked; // the model in use; "Change API key…" is an action, not a model
$('model').addEventListener('change', async () => {
  if ($('model').value === CHANGE_KEY) {
    $('model').value = picked;
    return askForKey();
  }
  picked = $('model').value;
  fail(null);
  $('api-key').value = '';
  await chrome.storage.local.set({ model: picked });
  await refreshKey();
});
$('open-details').addEventListener('click', () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }));
chrome.tabs.onActivated.addListener(refreshPage);
chrome.tabs.onUpdated.addListener((_, info) => { if (info.url || info.status === 'complete') refreshPage(); });
addEventListener('focus', refreshSetup);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshSetup(); });

$('model').replaceChildren(...MODELS.map((m) => new Option(m.label, m.id)), document.createElement('hr'), new Option('Change API key…', CHANGE_KEY));
picked = getModel((await chrome.storage.local.get('model')).model).id;
$('model').value = picked;
await Promise.all([refreshPage(), refreshKey(), renderList()]);
$('request').focus();
