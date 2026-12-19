import { schemaForModel } from './schema.js';

// USD per 1M tokens, from each provider's pricing page, checked 2026-12-19.
// Gemini Flash doubles on 1 January 2027.
const flash = (now) => (now < Date.UTC(2027, 0, 1) ? { in: 0.75, out: 3.75 } : { in: 1.5, out: 7.5 });
export const MODELS = [
  { id: 'gemini-3.8-flash', provider: 'gemini', label: 'Gemini 3.8 Flash', price: flash },
  { id: 'gpt-6-luna', provider: 'openai', label: 'GPT-6 Luna', price: () => ({ in: 0.1, out: 0.5 }) },
];
export const PROVIDERS = {
  gemini: { name: 'Gemini', keyUrl: 'https://aistudio.google.com/apikey', env: 'GEMINI_API_KEY' },
  openai: { name: 'OpenAI', keyUrl: 'https://platform.openai.com/api-keys', env: 'OPENAI_API_KEY' },
};
export const getModel = (id) => MODELS.find((m) => m.id === id) ?? MODELS[0];

export function costOf(model, usage, now = Date.now()) {
  const p = model.price(now);
  return (usage.input * p.in + usage.output * p.out) / 1e6;
}

export class ProviderError extends Error {
  constructor(message, status) { super(message); this.name = 'ProviderError'; this.status = status; }
}

// Yields complete lines from a streaming body, whatever the chunk boundaries.
export async function* readLines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = done ? '' : lines.pop();
      yield* lines;
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function failure(res, hints) {
  const raw = await res.text().catch(() => '');
  let detail = raw;
  try { const j = JSON.parse(raw); detail = j.error?.message ?? j.error ?? raw; } catch { /* plain text */ }
  return new ProviderError(hints[res.status] ?? `${res.status}: ${String(detail).slice(0, 300)}`, res.status);
}

async function gemini({ model, system, messages, apiKey, signal, onText }) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model.id}:streamGenerateContent?alt=sse`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: schemaForModel(undefined, { ordering: true }),
        maxOutputTokens: 8192,
        thinkingConfig: { thinkingLevel: 'LOW' },
      },
    }),
  });
  if (!res.ok) {
    throw await failure(res, {
      429: 'Gemini free-tier limit reached. Wait a minute, or switch model.',
      503: 'Gemini is overloaded right now. Try again shortly.',
    });
  }
  let text = '';
  let finish = null;
  let meta = {};
  for await (const line of readLines(res.body)) {
    if (!line.startsWith('data:')) continue;
    const event = JSON.parse(line.slice(5));
    if (event.error) throw new ProviderError(event.error.message, event.error.code);
    if (event.promptFeedback?.blockReason) throw new ProviderError(`Gemini blocked this request (${event.promptFeedback.blockReason}).`, 400);
    if (event.usageMetadata) meta = event.usageMetadata;
    const candidate = event.candidates?.[0];
    if (candidate?.finishReason) finish = candidate.finishReason;
    const delta = (candidate?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? '').join('');
    if (delta) { text += delta; onText(text); }
  }
  if (!finish) throw new ProviderError('The connection to Gemini dropped before the reply finished.', 0);
  return {
    text, truncated: finish === 'MAX_TOKENS',
    // Thinking tokens are billed as output.
    usage: { input: meta.promptTokenCount ?? 0, output: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0) },
  };
}

async function openai({ model, system, messages, apiKey, signal, onText }) {
  const res = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model: model.id, stream: true, store: false, instructions: system,
      input: messages.map(({ role, content }) => ({ role, content })),
      text: { format: { type: 'json_schema', name: 'extension', strict: true, schema: schemaForModel() } },
      max_output_tokens: 8192,
      reasoning: { effort: 'low' },
    }),
  });
  if (!res.ok) throw await failure(res, { 503: 'OpenAI is overloaded right now. Try again shortly.' });
  let text = '';
  let final = null;
  for await (const line of readLines(res.body)) {
    if (!line.startsWith('data:') || line.includes('[DONE]') && line.length < 16) continue;
    const event = JSON.parse(line.slice(5));
    if (event.type === 'response.output_text.delta') { text += event.delta; onText(text); }
    if (event.type === 'response.refusal.done') throw new ProviderError(`GPT declined this request: ${event.refusal}`, 400);
    if (event.type === 'error') throw new ProviderError(event.message ?? event.error?.message ?? 'OpenAI returned an error.', 500);
    if (event.type === 'response.failed') throw new ProviderError(event.response.error?.message ?? 'OpenAI could not finish the reply.', 500);
    if (event.type === 'response.completed' || event.type === 'response.incomplete') final = event.response;
  }
  if (!final) throw new ProviderError('The connection to OpenAI dropped before the reply finished.', 0);
  const reason = final.incomplete_details?.reason;
  if (reason && reason !== 'max_output_tokens') throw new ProviderError(`OpenAI stopped the reply early (${reason}).`, 400);
  // output_tokens already includes reasoning tokens.
  return { text, truncated: !!reason, usage: { input: final.usage?.input_tokens ?? 0, output: final.usage?.output_tokens ?? 0 } };
}

export async function streamReply(opts) {
  const { provider } = opts.model;
  if (!opts.apiKey) throw new ProviderError(`Add your ${PROVIDERS[provider].name} API key first.`, 401);
  return { gemini, openai }[provider](opts);
}
