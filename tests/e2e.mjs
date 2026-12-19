// Drives the real extension in Chromium, with the model's replies faked.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ext = fileURLToPath(new URL('../extension', import.meta.url));
const shots = process.env.SHOTS;
const server = createServer((q, s) => {
  // A strict CSP, to prove creations still work on locked-down sites.
  s.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'" });
  s.end('<title>Daily News</title><header>Daily News</header><main><h1>Bridge opens</h1><p>It opened today.</p></main><aside class="recommended">Recommended</aside>');
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const site = `http://127.0.0.1:${server.address().port}/`;

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'tinker-e2e-')), {
  channel: 'chromium', headless: true, viewport: { width: 400, height: 760 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const problems = [];

  const panel = await ctx.newPage();
  panel.on('pageerror', (e) => problems.push(e.message));
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.waitForFunction(() => document.querySelector('#model').options.length === 3);
  await panel.locator('#key-form').waitFor();
  await panel.locator('#ideas').waitFor();
  assert.equal(await panel.locator('#setup').isHidden(), true);
  if (shots) await panel.screenshot({ path: `${shots}/1-first-open.png` });
  await panel.fill('#api-key', 'test');
  await panel.click('#key-form button');
  await panel.locator('#key-form').waitFor({ state: 'hidden' });
  await panel.selectOption('#model', 'change-key');
  await panel.locator('#key-form').waitFor();
  assert.equal(await panel.locator('#model').inputValue(), 'gemini-3.8-flash');
  await panel.selectOption('#model', 'gpt-6-luna');
  await panel.waitForFunction(() => document.querySelector('#key-label').textContent === 'OpenAI API key' && !document.querySelector('#key-form').hidden);
  await panel.selectOption('#model', 'gemini-3.8-flash');
  await panel.locator('#key-form').waitFor({ state: 'hidden' });
  await panel.reload();
  await panel.waitForFunction(() => document.querySelector('#model').value);
  console.log('ok  asks once for a key per provider, and it can be changed later');

  const web = await ctx.newPage();
  await web.goto(site);
  await web.bringToFront(); // the panel reads the active tab
  // Clicks from inside the panel, so the website stays the active tab.
  const click = (sel) => panel.evaluate((s) => document.querySelector(s).click(), sel);
  const status = (rx, timeout = 10000) => panel.waitForFunction((s) => new RegExp(s).test(document.querySelector('#status').textContent), rx.source, { timeout, polling: 100 });

  {
    const spec = { name: 'Quiet News', description: 'Hides the recommended stories.', matches: ['http://127.0.0.1/*'], css: '.recommended { display: none !important; }', js: 'document.querySelector("h1").textContent += " (tidied)";' };
    // The fake runs inside the panel so that text really arrives in pieces.
    await panel.evaluate((good) => {
      window.bodies = [];
      const replies = [JSON.stringify({ ...good, matches: ['not a pattern'] }), JSON.stringify(good)];
      window.fetch = async (_, init) => {
        window.bodies.push(JSON.parse(init.body));
        const text = replies.shift();
        const pieces = text.match(/[^]{1,12}/g);
        return new Response(new ReadableStream({
          async start(c) {
            for (const [i, t] of pieces.entries()) {
              c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] }, ...(i === pieces.length - 1 && { finishReason: 'STOP' }) }], usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 120 } })}\n\n`));
              await new Promise((r) => setTimeout(r, 40));
            }
            c.close();
          },
        }));
      };
      window.seen = new Set();
      new MutationObserver(() => window.seen.add(document.querySelector('#draft-code').textContent)).observe(document.querySelector('#draft-code'), { childList: true, characterData: true, subtree: true });
      document.querySelector('#request').value = 'Hide the recommended section';
      document.querySelector('#request').dispatchEvent(new Event('input'));
    }, spec);
    await click('#create');
    await status(/Ready/);
    // Background tabs do not paint, so streaming is only checked when frames ran.
    const bodies = await panel.evaluate(() => window.bodies);
    assert.equal(bodies.length, 2);
    assert.match(bodies[0].contents[0].parts[0].text, /aside\.recommended/);
    assert.match(bodies[1].contents.at(-1).parts[0].text, /not a valid Chrome match pattern/);
    assert.match(await panel.locator('#status').textContent(), /fixed on retry/);
    console.log('ok  sends the page outline, rejects a bad reply, fixes it on the one retry');
  }

  await panel.locator('#setup').waitFor();
  assert.equal(await panel.locator('#draft-actions').isHidden(), true);
  if (shots) await panel.screenshot({ path: `${shots}/2-switch.png` });
  const settings = await ctx.newPage();
  await settings.goto('chrome://extensions');
  await settings.evaluate((extensionId) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId, userScriptsAccess: true }), id);
  await settings.close();
  await web.bringToFront();
  await panel.locator('#draft-actions').waitFor({ timeout: 8000 });
  assert.equal(await panel.locator('#setup').isHidden(), true);
  console.log('ok  asks for the Allow User Scripts switch only when needed, and notices it by itself');
  if (shots) await panel.screenshot({ path: `${shots}/3-ready.png` });
  await click('#try');
  await status(/Running\./);
  await web.waitForFunction(() => getComputedStyle(document.querySelector('.recommended')).display === 'none');
  console.log('ok  Try runs it on the page, under a strict CSP');
  await web.reload();
  assert.equal(await web.locator('.recommended').isVisible(), true);

  await click('#add');
  await status(/Added/);
  await web.reload();
  await web.waitForFunction(() => getComputedStyle(document.querySelector('.recommended')).display === 'none');
  console.log('ok  Add keeps it running after a reload');
  if (shots) await panel.screenshot({ path: `${shots}/4-library.png` });

  await click('#list input');
  await status(/is off/);
  await web.reload();
  assert.equal(await web.locator('.recommended').isVisible(), true);
  console.log('ok  switching it off stops it');

  const del = '#list .text:last-child';
  await click(del);
  assert.equal(await panel.locator('#list li').count(), 1);
  if (shots) { await click('#list summary'); await panel.screenshot({ path: `${shots}/5-delete.png` }); }
  await click(del);
  await status(/Deleted/);
  assert.equal(await panel.locator('#list li').count(), 0);
  console.log('ok  Delete asks first');

  {
    // Foreground run, where frames paint: the code must appear in stages.
    await panel.bringToFront();
    const midway = shots && panel.waitForFunction(() => document.querySelector('#draft-code').textContent.length > 120, null, { polling: 30 }).then(() => panel.screenshot({ path: `${shots}/6-streaming.png` }));
    const stages = await panel.evaluate(async () => {
      window.seen.clear();
      const real = window.fetch;
      const text = JSON.stringify({ name: 'Stream test', description: 'Shows streaming.', matches: ['*://*/*'], css: 'p { color: red; }\n'.repeat(12), js: '' });
      window.fetch = async () => new Response(new ReadableStream({ async start(c) {
        for (const t of text.match(/[^]{1,20}/g)) { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: t }] } }] })}\n\n`)); await new Promise((r) => setTimeout(r, 40)); }
        c.enqueue(new TextEncoder().encode('data: {"candidates":[{"finishReason":"STOP"}]}\n\n')); c.close();
      } }));
      document.querySelector('#request').value = 'x';
      document.querySelector('#request').dispatchEvent(new Event('input'));
      document.querySelector('#create').click();
      await new Promise((r) => { const t = setInterval(() => { if (/Ready/.test(document.querySelector('#status').textContent)) { clearInterval(t); r(); } }, 50); });
      window.fetch = real;
      return window.seen.size;
    });
    await midway;
    if (shots) {
      await panel.emulateMedia({ colorScheme: 'dark' });
      await panel.setViewportSize({ width: 300, height: 760 });
      await panel.screenshot({ path: `${shots}/7-dark-narrow.png` });
    }
    assert.ok(stages > 4, `only ${stages} stages`);
    console.log(`ok  code appears while it arrives (${stages} visible stages)`);
  }
  assert.deepEqual(problems, []);
} finally { await ctx.close(); server.close(); }
