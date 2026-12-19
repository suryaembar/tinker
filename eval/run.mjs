// Runs the baseline tasks on each model and writes results/results.{md,json}.
//   npm run eval                        every model with a key, one run per task
//   npm run eval -- --repeat 3          three runs per task
//   npm run eval -- --model gemini      only models whose id contains "gemini"
//   npm run eval -- --report         rebuild the table from saved results, no model calls
//   npm run eval:check                  prove the checks work, no model needed
import { chromium } from 'playwright';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { TASKS } from './tasks.mjs';
import { generate } from '../extension/lib/generate.js';
import { MODELS, PROVIDERS } from '../extension/lib/providers.js';
import { outlinePage } from '../extension/lib/prompt.js';
import { urlMatches } from '../extension/lib/matches.js';
import { wrapJs, cssToJs } from '../extension/lib/script.js';

const root = new URL('..', import.meta.url);
const { values: args } = parseArgs({ options: { 'self-check': { type: 'boolean' }, report: { type: 'boolean' }, repeat: { type: 'string', default: '1' }, model: { type: 'string', default: '' }, task: { type: 'string', default: '' } } });
if (existsSync(new URL('.env', root))) process.loadEnvFile(new URL('.env', root));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tasks = TASKS.filter((t) => t.id.includes(args.task));
const browser = await chromium.launch();

// Generated code runs in a throwaway context that cannot reach the real network.
async function withPage(task, work) {
  const context = await browser.newContext();
  context.setDefaultTimeout(4000);
  await context.route('**/*', (r) => (r.request().url() === task.url ? r.fulfill({ contentType: 'text/html', body: task.html }) : r.fulfill({ contentType: 'text/html', body: '<p>other page</p>' })));
  const page = await context.newPage();
  try {
    await task.before?.(page);
    await page.goto(task.url);
    return await work(page);
  } finally { await context.close(); }
}

const limit = (promise, ms) => Promise.race([promise, sleep(ms).then(() => { throw new Error('check timed out'); })]);
const behaves = (task, spec) => withPage(task, async (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    const pass = await limit((async () => {
      if (spec.css?.trim()) await page.evaluate(cssToJs(spec.css));
      // "void": the page may keep working after this returns.
      if (spec.js?.trim()) await page.evaluate(`void ${wrapJs(spec.js)}`);
      await page.waitForTimeout(300);
      return task.check(page);
    })(), 20000);
    return { pass: pass === true, why: pass === true ? '' : errors[0] ?? 'the page did not behave as asked' };
  } catch (e) { return { pass: false, why: errors[0] ?? e.message.split('\n')[0] }; }
});

if (args['self-check']) {
  let bad = 0;
  for (const t of tasks) {
    const without = await behaves(t, {});
    const withRef = await behaves(t, t.reference);
    const ok = !without.pass && withRef.pass;
    if (!ok) bad++;
    console.log(`${ok ? 'ok  ' : 'BAD '} ${t.id}  untouched page: ${without.pass ? 'PASS' : 'fail'}, known-good answer: ${withRef.pass ? 'pass' : `FAIL (${withRef.why})`}`);
  }
  await browser.close();
  process.exit(bad ? 1 : 0);
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return !s.length ? NaN : s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
let models = args.report ? [] : MODELS.filter((m) => m.id.includes(args.model));
if (!args.report && (!models.length || !tasks.length)) { console.error('No model or task matches.'); process.exit(1); }
// Models without a key in .env are skipped, so you can start with the keys you have.
const hasKey = (m) => !!process.env[PROVIDERS[m.provider].env]?.trim();
for (const m of models.filter((x) => !hasKey(x))) console.log(`Skipping ${m.label}: no ${PROVIDERS[m.provider].env} in .env`);
models = models.filter(hasKey);
if (!args.report && !models.length) process.exit(1);

// Rate limits and overloads are not the model's fault: wait and ask again, untimed.
async function ask(options) {
  for (let tries = 1; ; tries++) {
    try { return await generate(options); } catch (e) {
      if (![429, 500, 503].includes(e.status) || tries === 5) throw e;
      console.log(`    ${e.message} Waiting ${tries * 20}s…`);
      await sleep(tries * 20000);
    }
  }
}

const rows = [];
for (const model of models) {
  console.log(`\n${model.label}`);
  for (let run = 1; run <= Number(args.repeat); run++) {
    for (const task of tasks) {
      const row = { model: model.id, task: task.id, run };
      try {
        const page = await withPage(task, (p) => p.evaluate(outlinePage));
        const r = await ask({ request: task.request, page, model, apiKey: process.env[PROVIDERS[model.provider].env].trim() });
        let outcome = { pass: false, why: r.errors.join('; ') };
        if (r.ok) outcome = r.spec.matches.some((m) => urlMatches(m, task.url)) ? await behaves(task, r.spec) : { pass: false, why: `does not run on ${task.url}` };
        Object.assign(row, {
          success: outcome.pass, why: outcome.why, jsonFirst: r.attempts[0].jsonOk, validFirst: r.attempts[0].ok, validFinal: r.ok,
          jsonFinal: r.attempts.at(-1).jsonOk, attempts: r.attempts.length, firstErrors: r.attempts[0].errors,
          latencyMs: Math.round(r.latencyMs), firstTextMs: Math.round(r.firstTextMs ?? 0), usage: r.usage, cost: r.cost, spec: r.spec,
        });
      } catch (e) { Object.assign(row, { error: e.message, success: false, why: e.message }); }
      rows.push(row);
      console.log(`  ${row.success ? 'PASS' : 'FAIL'} ${task.id.padEnd(17)} ${row.error ? '' : `${(row.latencyMs / 1000).toFixed(1)}s, ${row.attempts} attempt(s)`} ${row.why}`);
    }
  }
}
await browser.close();

const path = (f) => new URL(`results/${f}`, root);
// Re-running one model keeps the other model's saved rows. A --task run is a spot check and saves nothing.
if (!args.task) {
  const old = existsSync(path('results.json')) ? JSON.parse(readFileSync(path('results.json'))).rows : [];
  const all = [...old.filter((r) => !models.some((m) => m.id === r.model)), ...rows];
  const pct = (xs, f) => `${xs.filter(f).length}/${xs.length} (${Math.round((100 * xs.filter(f).length) / xs.length)}%)`;
  const used = MODELS.filter((m) => all.some((r) => r.model === m.id));
  const line = (m) => {
    const mine = all.filter((r) => r.model === m.id);
    const got = mine.filter((r) => !r.error);
    const sec = (k) => (got.length ? `${(median(got.map((r) => r[k])) / 1000).toFixed(1)}s` : 'n/a');
    const cost = got.length ? got.reduce((s, r) => s + r.cost, 0) / got.length : 0;
    return `| ${m.label}${m === MODELS[0] ? ' (baseline)' : ''} | ${pct(mine, (r) => r.success)} | ${pct(mine, (r) => r.jsonFirst)} | ${pct(mine, (r) => r.jsonFinal)} | ${sec('latencyMs')} | ${got.length ? `${(Math.max(...got.map((r) => r.latencyMs)) / 1000).toFixed(1)}s` : 'n/a'} | ${sec('firstTextMs')} | ${cost ? `$${cost.toFixed(5)}` : '$0'} |`;
  };
  const cell = (m, t) => {
    const xs = all.filter((r) => r.model === m.id && r.task === t.id);
    return xs.length ? `${xs.filter((r) => r.success).length}/${xs.length}` : '–';
  };
  const md = `# Results

Generated by \`npm run eval\` on ${new Date().toLocaleDateString('en-AU', { day: 'numeric', month: 'long', year: 'numeric' })}. ${TASKS.length} tasks, ${Math.max(...all.map((r) => r.run))} run(s) of each per model.

| Model | Task success | Valid JSON, first try | Valid JSON, after retry | Median latency | Slowest | Median time to first text | Avg cost per task |
|---|---|---|---|---|---|---|---|
${used.map(line).join('\n')}

- **Task success:** the generated code ran in a real browser and the page did what was asked.
- **Valid JSON:** the reply parsed and matched the schema. Bad match patterns and code syntax errors also trigger the one retry, but are not counted as invalid JSON.
- **Latency:** request sent to final reply, including the retry. Waiting for rate limits is not included. Runs that ended in an API error count as failures but have no latency.
- **Cost:** paid list price, counting thinking tokens. On Gemini's free tier the actual charge is $0.

## By task

| Task | ${used.map((m) => m.label).join(' | ')} |
|---|${used.map(() => '---').join('|')}|
${TASKS.map((t) => `| ${t.request.replaceAll('|', '\\|')} | ${used.map((m) => cell(m, t)).join(' | ')} |`).join('\n')}
`;
  writeFileSync(path('results.json'), JSON.stringify({ rows: all }, null, 2));
  writeFileSync(path('results.md'), md);
  console.log(`\n${md.split('\n').slice(4, 6 + used.length).join('\n')}\n\nSaved to results/results.md`);
}
