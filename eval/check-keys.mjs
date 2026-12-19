// Sends one tiny request per model to prove each key works. Never prints a key.
import { existsSync } from 'node:fs';
import { MODELS, PROVIDERS, streamReply, costOf } from '../extension/lib/providers.js';

const env = new URL('../.env', import.meta.url);
if (existsSync(env)) process.loadEnvFile(env);
for (const model of MODELS) {
  const { env: name } = PROVIDERS[model.provider];
  const apiKey = process.env[name]?.trim();
  if (!apiKey) { console.log(`--   ${model.label}: ${name} is blank`); continue; }
  try {
    const r = await streamReply({ model, system: 'Make a tiny browser extension.', messages: [{ role: 'user', content: 'Make links red on https://example.com' }], apiKey, onText() {} });
    console.log(`ok   ${model.label}: replied, $${costOf(model, r.usage).toFixed(5)}`);
  } catch (e) { console.log(`FAIL ${model.label}: ${e.message}`); }
}
