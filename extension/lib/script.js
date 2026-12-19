// Turns a validated spec into the code that actually runs. The wrapper gives each
// creation its own scope and allows top-level await and return.
export const wrapJs = (js) => `(async () => {\n${js}\n})().catch((e) => console.error('[Tinker]', e));`;

// A constructed stylesheet still applies on sites whose CSP blocks inline <style>.
export const cssToJs = (css) => `(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(${JSON.stringify(css)});
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
})();`;
