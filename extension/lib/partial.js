// Best-effort read of a JSON object that is still arriving, for live display only.
// Nothing from here is ever run: the finished text goes through validateReply.
export function parsePartial(text) {
  const closers = [];
  let inString = false;
  let escaped = false;
  for (const c of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') closers.push('}');
    else if (c === '[') closers.push(']');
    else if (c === '}' || c === ']') closers.pop();
  }
  const tail = closers.reverse().join('');
  const base = inString ? text.replace(/\\(u[0-9a-fA-F]{0,3})?$/, (m) => (escaped || m.length > 1 ? '' : m)) : text;
  const tries = inString
    ? [`${base}"${tail}`, `${base}":""${tail}`]
    : [text + tail, text.replace(/,\s*$/, '') + tail, `${text}""${tail}`, `${text}:""${tail}`];
  for (const t of tries) {
    try { return JSON.parse(t); } catch { /* try the next way of closing it */ }
  }
  return null;
}
