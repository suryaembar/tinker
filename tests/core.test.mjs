import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateReply, riskFlags } from '../extension/lib/validate.js';
import { generate } from '../extension/lib/generate.js';
import { parsePartial } from '../extension/lib/partial.js';
import { urlMatches, isMatchPattern } from '../extension/lib/matches.js';
import { streamReply, getModel, costOf } from '../extension/lib/providers.js';
import { schemaForModel } from '../extension/lib/schema.js';
import { zip, extensionFiles } from '../extension/lib/export.js';

const good = { name: 'Big text', description: 'Makes text bigger.', matches: ['https://example.com/*'], css: 'p{font-size:2em}', js: '' };
const json = (o = {}) => JSON.stringify({ ...good, ...o });
const gem = getModel('gemini-3.8-flash');
const gpt = getModel('gpt-6-luna');

test('validation accepts a good reply and names each problem', () => {
  assert.equal(validateReply(json()).ok, true);
  const bad = (text, rx) => { const r = validateReply(text); assert.equal(r.ok, false); assert.match(r.errors.join('\n'), rx); return r; };
  assert.equal(bad('{"name":', /Not valid JSON/).jsonOk, false);
  assert.equal(bad(JSON.stringify({ ...good, css: undefined }), /css is missing/).jsonOk, false);
  bad(json({ extra: 1 }), /extra is not an allowed field/);
  bad(JSON.stringify(good).replace('{', '{"__proto__":1,'), /not an allowed field/);
  bad(json({ matches: 'x' }), /matches must be array/);
  bad(json({ css: ' ' }), /both empty/);
  assert.equal(bad(json({ matches: ['example.com'] }), /match pattern/).jsonOk, true);
  bad(json({ js: 'const a = ;' }), /syntax error/);
  assert.match(validateReply('{', { truncated: true }).errors[0], /cut off/);
  assert.equal(validateReply(json({ js: 'if (!x) return; await 1;' })).ok, true);
});

const fake = (...replies) => {
  const calls = [];
  return { calls, stream: async (o) => { calls.push(structuredClone(o.messages)); const text = replies.shift(); o.onText(text); return { text, truncated: false, usage: { input: 10, output: 5 } }; } };
};
test('retries once, sending the validation error back', async () => {
  const f = fake('nope', json());
  const r = await generate({ request: 'x', model: gem, stream: f.stream });
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1][1].content, 'nope');
  assert.match(f.calls[1][2].content, /Not valid JSON/);
  assert.deepEqual(r.usage, { input: 20, output: 10 });
});
test('never tries a third time, and does not retry a good reply', async () => {
  const f = fake('a', 'b', json());
  const r = await generate({ request: 'x', model: gem, stream: f.stream });
  assert.equal(r.ok, false); assert.equal(r.spec, null); assert.equal(f.calls.length, 2);
  const g = fake(json());
  await generate({ request: 'x', model: gem, stream: g.stream });
  assert.equal(g.calls.length, 1);
});

test('partial JSON is readable at almost every cut point and never throws', () => {
  const full = JSON.stringify({ ...good, js: 'const s = "a\\n\\"b\\" {[é";\nrun();' }).replace('é', '\\u00e9');
  let readable = 0;
  for (let i = 1; i <= full.length; i++) if (parsePartial(full.slice(0, i))) readable++;
  assert.ok(readable / full.length > 0.9, `${readable}/${full.length}`);
  assert.equal(parsePartial('{"name":"Bi').name, 'Bi');
});

test('match patterns', () => {
  for (const p of ['*://*/*', 'https://*.a.com/x*', '<all_urls>', 'http://localhost:3000/*']) assert.ok(isMatchPattern(p), p);
  for (const p of ['a.com', 'https://a.com', 'https://*a.com/*', 'ftp://a.com/*']) assert.ok(!isMatchPattern(p), p);
  assert.ok(urlMatches('https://*.a.com/*', 'https://a.com/'));
  assert.ok(urlMatches('*://*/*', 'http://b.com/q?x=1'));
  assert.ok(!urlMatches('https://*.a.com/*', 'https://nota.com/'));
  assert.ok(!urlMatches('https://a.com/blog/*', 'https://a.com/'));
});

// Serves a body split into tiny chunks, cutting through lines and multi-byte characters.
const withFetch = async (text, run, status = 200) => {
  const real = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url, init, body: JSON.parse(init.body) };
    const bytes = new TextEncoder().encode(text);
    return new Response(new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 3) c.enqueue(bytes.slice(i, i + 3)); c.close(); } }), { status });
  };
  try { return { result: await run(), sent }; } finally { globalThis.fetch = real; }
};
const ask = (model, seen = []) => streamReply({ model, system: 's', messages: [{ role: 'user', content: 'u' }], apiKey: 'k', onText: (t) => seen.push(t) });

test('Gemini stream: joins chunks, drops thoughts, counts thinking tokens', async () => {
  const ev = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
  const seen = [];
  const { result, sent } = await withFetch(
    ev({ candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: '{"é' }] } }] })
    + ev({ candidates: [{ content: { parts: [{ text: '":1}' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3, thoughtsTokenCount: 2 } }), () => ask(gem, seen));
  assert.equal(result.text, '{"é":1}');
  assert.deepEqual(seen, ['{"é', '{"é":1}']);
  assert.deepEqual(result.usage, { input: 7, output: 5 });
  assert.ok(!sent.url.includes('key='));
  assert.equal(sent.body.generationConfig.responseMimeType, 'application/json');
});
const gptEnd = (o = {}, type = 'response.completed') => `data: ${JSON.stringify({ type, response: { usage: { input_tokens: 4, output_tokens: 6 }, ...o } })}\n\n`;
const gptText = (delta) => `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta })}\n\n`;
test('GPT stream: joins deltas, sends a strict schema, reports truncation', async () => {
  const { result, sent } = await withFetch(gptText('{"é') + gptText('":1}') + gptEnd(), () => ask(gpt));
  assert.deepEqual(result, { text: '{"é":1}', truncated: false, usage: { input: 4, output: 6 } });
  assert.equal(sent.body.text.format.strict, true);
  assert.equal(sent.body.store, false);
  assert.ok(!('propertyOrdering' in sent.body.text.format.schema));
  const cut = await withFetch(gptText('{') + gptEnd({ incomplete_details: { reason: 'max_output_tokens' } }, 'response.incomplete'), () => ask(gpt));
  assert.equal(cut.result.truncated, true);
  await assert.rejects(withFetch(gptText('{'), () => ask(gpt)), /dropped/);
  await assert.rejects(withFetch(`data: ${JSON.stringify({ type: 'response.refusal.done', refusal: 'no' })}\n\n`, () => ask(gpt)), /declined/);
});
test('provider errors are readable, and dropped streams are not mistaken for replies', async () => {
  await assert.rejects(withFetch('{}', () => ask(gem), 429), /free-tier limit/);
  await assert.rejects(withFetch('{"error":{"message":"Incorrect API key"}}', () => ask(gpt), 401), /Incorrect API key/);
  await assert.rejects(withFetch('data: {"candidates":[{"content":{"parts":[{"text":"{"}]}}]}\n\n', () => ask(gem)), /dropped/);
});

test('cost follows the price change on 1 January 2027', () => {
  const u = { input: 1e6, output: 1e6 };
  assert.equal(costOf(gem, u, Date.UTC(2026, 11, 19)), 4.5);
  assert.equal(costOf(gem, u, Date.UTC(2027, 0, 2)), 9);
  assert.equal(costOf(gpt, u), 0.6);
});
test('model schema has no length limits', () => assert.ok(!/(min|max)Length/.test(JSON.stringify(schemaForModel()))));
test('risk flags', () => {
  assert.equal(riskFlags({ js: 'fetch("/x", {body: document.cookie})' }).length, 2);
  assert.deepEqual(riskFlags({ js: 'document.body.remove()' }), []);
});
test('export is a real zip with a loadable manifest', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'tinker-')), 'x.zip');
  writeFileSync(file, Buffer.from(await zip(extensionFiles({ ...good, js: 'alert("é")' })).arrayBuffer()));
  assert.match(execFileSync('unzip', ['-t', file]).toString(), /No errors/);
  const m = JSON.parse(execFileSync('unzip', ['-p', file, 'manifest.json']));
  assert.deepEqual(m.content_scripts[0].js, ['content.js']);
});
