import { SYSTEM, userMessage, retryMessage } from './prompt.js';
import { validateReply } from './validate.js';
import { streamReply, costOf } from './providers.js';

export const MAX_ATTEMPTS = 2; // the first try, plus one retry that includes the errors

// Streams a reply, validates it, and retries once with the error message.
// onEvent gets { type: 'start' | 'text' | 'invalid', attempt, ... }.
export async function generate({ request, page, model, apiKey, signal, onEvent = () => {}, stream = streamReply }) {
  const messages = [{ role: 'user', content: userMessage(request, page) }];
  const attempts = [];
  const started = performance.now();
  let firstTextMs = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    onEvent({ type: 'start', attempt });
    const reply = await stream({
      model, system: SYSTEM, messages, apiKey, signal,
      onText: (text) => {
        firstTextMs ??= performance.now() - started;
        onEvent({ type: 'text', attempt, text });
      },
    });
    const check = validateReply(reply.text, reply);
    attempts.push({ text: reply.text, usage: reply.usage, ok: check.ok, jsonOk: check.jsonOk, errors: check.errors });
    if (check.ok || attempt === MAX_ATTEMPTS) {
      const usage = attempts.reduce((a, t) => ({ input: a.input + t.usage.input, output: a.output + t.usage.output }), { input: 0, output: 0 });
      return {
        ok: check.ok, spec: check.ok ? check.value : null, errors: check.errors, attempts, usage,
        cost: costOf(model, usage), latencyMs: performance.now() - started, firstTextMs,
      };
    }
    onEvent({ type: 'invalid', attempt, errors: check.errors });
    messages.push({ role: 'assistant', content: reply.text || '(empty reply)' }, { role: 'user', content: retryMessage(check.errors) });
  }
}
