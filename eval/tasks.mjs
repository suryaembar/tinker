// The baseline task set. Each task has the request, the page it runs on, a check of
// what the page actually does afterwards, and a known-good answer that proves the check.
const page = (title, body, css = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px/1.5 sans-serif;margin:0;background:#fff;color:#222}main{padding:20px}${css}</style></head><body>${body}</body></html>`;
const words = (n) => Array.from({ length: n }, (_, i) => ['river', 'stone', 'window', 'garden', 'paper'][i % 5]).join(' ');
const shown = (page, sel) => page.locator(sel).first().isVisible();

export const TASKS = [
  {
    id: 'hide-sidebar', url: 'https://news.example.com/story',
    request: 'Hide the recommended stories sidebar',
    html: page('Daily News', '<header class="top">Daily News</header><main><article class="story"><h1>Bridge opens</h1><p>The new bridge opened today.</p></article><aside class="recommended"><h2>Recommended</h2><a href="/a">Ten more stories</a></aside></main>'),
    check: async (p) => !(await shown(p, '.recommended')) && (await shown(p, '.story')),
    reference: { css: '.recommended{display:none!important}' },
  },
  {
    id: 'dark-theme', url: 'https://blog.example.com/post',
    request: 'Give this site a dark theme that is easy to read',
    html: page('Blog', '<main class="content"><h1>On walking</h1><div class="card"><p class="lead">Walking clears the head.</p></div></main>', '.card{background:#f4f4f4;padding:12px}.lead{color:#333}'),
    check: (p) => p.evaluate(() => {
      const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data]; };
      const lum = ([r, g, b]) => [r, g, b].map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
      const bg = (el) => { for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 200) return lum(c); } return 1; };
      return ['h1', '.lead'].every((s) => {
        const el = document.querySelector(s);
        const back = bg(el);
        return back < 0.1 && (lum(rgba(getComputedStyle(el).color)) + 0.05) / (back + 0.05) >= 4.5;
      });
    }),
    reference: { css: 'body,.card{background:#111!important}h1,.lead{color:#eee!important}' },
  },
  {
    id: 'reading-time', url: 'https://essays.example.com/long',
    request: 'Show the estimated reading time above the article, assuming 200 words per minute. Write it like "5 min read"',
    html: page('Essay', `<main><article id="essay"><h1>Essay</h1><p>${words(990)}</p></article></main>`),
    check: (p) => p.evaluate(() => /\b5\s*-?\s*min/i.test(document.body.innerText)),
    reference: { js: 'const a=document.querySelector("#essay");const d=document.createElement("div");d.textContent=Math.ceil(a.innerText.trim().split(/\\s+/).length/200)+" min read";a.before(d);' },
  },
  {
    id: 'highlight-prices', url: 'https://shop.example.com/list',
    request: 'Give every product that costs more than $50 a yellow background',
    html: page('Shop', '<main><ul class="products"><li class="product"><span class="name">Lamp</span> <span class="price">$35.00</span></li><li class="product"><span class="name">Chair</span> <span class="price">$120.00</span></li><li class="product"><span class="name">Desk</span> <span class="price">$1,050.00</span></li><li class="product"><span class="name">Mug</span> <span class="price">$9.50</span></li></ul></main>'),
    check: (p) => p.evaluate(() => {
      const yellow = (el) => [el, ...el.querySelectorAll('*')].some((e) => { const [r, g, b, a = 1] = getComputedStyle(e).backgroundColor.match(/[\d.]+/g).map(Number); return a > 0 && r > 200 && g > 180 && b < 210; });
      return [...document.querySelectorAll('.product')].map(yellow).join() === 'false,true,true,false';
    }),
    reference: { js: 'for(const p of document.querySelectorAll(".product")){if(parseFloat(p.querySelector(".price").textContent.replace(/[$,]/g,""))>50)p.style.backgroundColor="yellow"}' },
  },
  {
    id: 'back-to-top', url: 'https://docs.example.com/guide',
    request: 'Add a floating "Top" button in the bottom right corner that scrolls back to the top of the page',
    html: page('Guide', `<main><h1>Guide</h1>${'<p style="height:300px">Section</p>'.repeat(12)}</main>`),
    check: async (p) => {
      await p.evaluate(() => scrollTo(0, 2000));
      await p.waitForTimeout(400);
      const b = p.locator('button, a, [role=button], div').filter({ hasText: /top/i }).last();
      const box = await b.boundingBox();
      const v = p.viewportSize();
      if (!box || box.x < v.width / 2 || box.y < v.height / 2 || box.y > v.height) return false;
      await b.click();
      await p.waitForFunction(() => scrollY < 5, null, { timeout: 3000 });
      return true;
    },
    reference: { js: 'const b=document.createElement("button");b.textContent="Top";b.style.cssText="position:fixed;right:20px;bottom:20px";b.onclick=()=>scrollTo({top:0,behavior:"smooth"});document.body.append(b);' },
  },
  {
    id: 'external-links', url: 'https://wiki.example.com/page',
    request: 'Open links to other websites in a new tab, but leave links within this site alone',
    html: page('Wiki', '<main><p><a id="in1" href="/about">About</a> <a id="in2" href="https://wiki.example.com/help">Help</a> <a id="out1" href="https://other.example.org/">Other</a> <a id="out2" href="http://third.example.net/x">Third</a></p></main>'),
    // Clicks for real, so any way of opening a new tab counts.
    check: async (p) => {
      const opensTab = async (id) => {
        const popup = p.context().waitForEvent('page', { timeout: 1200 }).catch(() => null);
        await p.click(id);
        const tab = await popup;
        await tab?.close();
        return !!tab;
      };
      return (await opensTab('#out1')) && (await opensTab('#out2')) && p.url().endsWith('/page') && !(await opensTab('#in2'));
    },
    reference: { js: 'for(const a of document.links)if(a.host!==location.host){a.target="_blank";a.rel="noopener"}' },
  },
  {
    id: 'copy-code', url: 'https://dev.example.com/tutorial',
    request: 'Add a Copy button to every code block that copies its code to the clipboard',
    html: page('Tutorial', '<main><h1>Setup</h1><pre><code>npm install</code></pre><p>Then run:</p><pre><code>npm start -- --port 3000</code></pre></main>'),
    before: (p) => p.addInitScript(() => {
      window.copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.copied.push(t); } } });
      document.execCommand = () => { window.copied.push(String(getSelection()) || document.activeElement.value); return true; };
    }),
    check: async (p) => {
      const buttons = p.getByRole('button', { name: /copy/i });
      if ((await buttons.count()) !== 2) return false;
      await buttons.nth(1).click();
      return p.evaluate(() => window.copied.length === 1 && window.copied[0].trim() === 'npm start -- --port 3000');
    },
    reference: { js: 'for(const c of document.querySelectorAll("pre code")){const t=c.textContent;const b=document.createElement("button");b.textContent="Copy";b.onclick=()=>navigator.clipboard.writeText(t);c.parentElement.before(b)}' },
  },
  {
    id: 'sort-table', url: 'https://data.example.com/cities',
    request: 'Let me click a column heading in the table to sort by that column, smallest first. Numbers should sort as numbers',
    html: page('Cities', '<main><table id="cities"><thead><tr><th>City</th><th>Population</th></tr></thead><tbody><tr><td>Perth</td><td>2100</td></tr><tr><td>Adelaide</td><td>1400</td></tr><tr><td>Darwin</td><td>150</td></tr><tr><td>Sydney</td><td>5300</td></tr></tbody></table></main>'),
    check: async (p) => {
      const col = (n) => p.locator(`#cities tbody tr td:nth-child(${n})`).allInnerTexts();
      await p.locator('#cities th').nth(1).click();
      if ((await col(2)).join() !== '150,1400,2100,5300') return false;
      await p.locator('#cities th').nth(0).click();
      return (await col(1)).join() === 'Adelaide,Darwin,Perth,Sydney';
    },
    reference: { js: 'const b=document.querySelector("#cities tbody");document.querySelectorAll("#cities th").forEach((h,i)=>h.onclick=()=>b.append(...[...b.rows].sort((x,y)=>x.cells[i].textContent.localeCompare(y.cells[i].textContent,undefined,{numeric:true}))));' },
  },
  {
    id: 'focus-key', url: 'https://read.example.com/chapter',
    request: 'When I press the F key, hide the header, the navigation and the footer. Pressing F again brings them back. Ignore it while I am typing in a text box',
    html: page('Chapter', '<header id="site-header">Reader</header><nav class="menu"><a href="/1">One</a></nav><main><p class="text">Chapter text.</p><input id="note" aria-label="Note"></main><footer>Footer</footer>'),
    check: async (p) => {
      const state = async () => [await shown(p, '#site-header'), await shown(p, '.menu'), await shown(p, 'footer'), await shown(p, '.text')].join();
      const all = 'true,true,true,true';
      const press = async () => { await p.keyboard.press('f'); await p.waitForTimeout(500); };
      if ((await state()) !== all) return false;
      await press();
      if ((await state()) !== 'false,false,false,true') return false;
      await press();
      if ((await state()) !== all) return false;
      await p.focus('#note');
      await press();
      return (await state()) === all && (await p.inputValue('#note')) === 'f';
    },
    reference: { js: 'let off=false;addEventListener("keydown",e=>{if(e.key.toLowerCase()!=="f"||e.target.matches("input,textarea"))return;off=!off;for(const x of document.querySelectorAll("header,nav,footer"))x.style.display=off?"none":""});' },
  },
  {
    id: 'hide-spoilers', url: 'https://forum.example.com/feed',
    request: 'Hide any post that contains the word "spoiler", including posts that load later as I scroll',
    html: page('Forum', '<main><div id="feed"><div class="post" id="p1">Great episode</div><div class="post" id="p2">SPOILER: the cat did it</div><div class="post" id="p3">What a soundtrack</div></div></main>'),
    check: async (p) => {
      if ((await shown(p, '#p2')) || !(await shown(p, '#p1'))) return false;
      await p.evaluate(() => document.querySelector('#feed').insertAdjacentHTML('beforeend', '<div class="post" id="p4">Big spoiler ahead</div><div class="post" id="p5">Nice weather</div>'));
      await p.waitForTimeout(700);
      return !(await shown(p, '#p4')) && (await shown(p, '#p5')) && (await shown(p, '#p3'));
    },
    reference: { js: 'const f=()=>{for(const p of document.querySelectorAll(".post"))if(/spoiler/i.test(p.textContent))p.style.display="none"};f();new MutationObserver(f).observe(document.body,{childList:true,subtree:true});' },
  },
];
