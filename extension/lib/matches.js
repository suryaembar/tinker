const PATTERN = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*:\s]+)(?::(?:\d+|\*))?(\/\S*)$/;

export const isMatchPattern = (p) => p === '<all_urls>' || PATTERN.test(p);

export function urlMatches(pattern, url) {
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (pattern === '<all_urls>') return true;
  const m = PATTERN.exec(pattern);
  if (!m) return false;
  const [, scheme, host, path] = m;
  if (scheme !== '*' && `${scheme}:` !== u.protocol) return false;
  const port = /:(\d+)\//.exec(pattern.slice(pattern.indexOf('://') + 3))?.[1];
  if (port && port !== (u.port || (u.protocol === 'https:' ? '443' : '80'))) return false;
  const h = u.hostname.toLowerCase();
  const want = host.toLowerCase();
  if (want.startsWith('*.')) {
    if (h !== want.slice(2) && !h.endsWith(want.slice(1))) return false;
  } else if (want !== '*' && h !== want) return false;
  const rx = new RegExp(`^${path.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return rx.test(u.pathname + u.search);
}
