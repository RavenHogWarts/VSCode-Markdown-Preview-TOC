// Run against the installed native Markdown renderer and Chromium. The fixture
// supplies the workbench's per-panel state bridge, including on document reload.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const require = createRequire(import.meta.url);

const media = process.env.VSCODE_MARKDOWN_MEDIA ??
  '/Applications/Visual Studio Code.app/Contents/Resources/app/extensions/markdown-language-features/media';
const chrome = process.env.CHROMIUM_EXECUTABLE_PATH ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath(),
].find(existsSync);

async function configRenderer() {
  const { outputFiles } = await build({
    entryPoints: ['src/extension.ts'], write: false, bundle: true,
    format: 'cjs', platform: 'node', external: ['vscode'],
  });
  const module = { exports: {} };
  const vscode = { version: '1.85.0', extensions: { getExtension() {}, onDidChange() {} },
    commands: { registerCommand() {}, executeCommand() {}, getCommands: async () => [] }, window: { registerWebviewViewProvider() {} }, workspace: {
    onDidChangeConfiguration() {},
    getConfiguration: () => ({ get: (_, fallback) => fallback }),
  } };
  runInNewContext(outputFiles[0].text, {
    module, exports: module.exports,
    require: name => name === 'vscode' ? vscode : require(name),
  });
  const md = { core: { ruler: { before() {} } }, renderer: { rules: {} } };
  module.exports.activate({ subscriptions: [] }).extendMarkdownIt(md);
  return provider => md.renderer.rules.mdtoc_config([], 0, {}, { resourceProvider: provider });
}

test('rendered config isolates previews of the same resource and survives native refresh', async () => {
  const render = await configRenderer();
  const panel = {};
  assert.equal(render(panel), render(panel));
  assert.notEqual(render(panel), render({}));
  assert.notEqual(render(undefined), render(undefined));
  assert.notEqual(render('unknown'), render('unknown'));
});

const attr = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const headings = Array.from({ length: 120 }, (_, i) =>
  `<h2 class="code-line" data-line="${3*i}" id="h${i}">Section ${i}</h2>` +
  `<p class="code-line" data-line="${3*i+1}">${'A paragraph that wraps across lines. '.repeat(60)}</p>`
).join('');

const browserOptions = {
  skip: !chrome || !existsSync(join(media, 'index.js'))
    ? 'Set CHROMIUM_EXECUTABLE_PATH and VSCODE_MARKDOWN_MEDIA for the browser regression' : false,
  timeout: 45000,
};

async function openFixture(t) {
  const render = await configRenderer();
  const panels = { A: {}, B: {}, nested: {} };
  const { outputFiles } = await build({
    entryPoints: ['preview/toc.tsx'], write: false, bundle: true, jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const inlineBody = !readFileSync(join(media, 'index.js'), 'utf8').includes('data-initial-md-content');
  const browser = await chromium.launch({ executablePath: chrome });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://mdtoc.test/**', route => {
    const url = new URL(route.request().url());
    const file = url.pathname.slice(1);
    if (file === 'toc.js') return route.fulfill({ contentType: 'text/javascript', body: outputFiles[0].text });
    if (file === 'toc.css') return route.fulfill({ path: 'media/toc.css' });
    if (['index.js', 'pre.js', 'markdown.css'].includes(file)) return route.fulfill({ path: join(media, file) });
    const id = url.searchParams.get('panel');
    const source = 'file:///same.md';
    const nested = id === 'nested';
    const config = nested ? render(panels[id]).replace('autoExpandDepth&quot;:3', 'autoExpandDepth&quot;:0') : render(panels[id]);
    const outline = nested ? '<h2 id="intro">Introduction</h2><p style="height:100vh">Intro</p><h2 id="parent">Parent</h2>' + headings.replaceAll('<h2 ', '<h3 ').replaceAll('</h2>', '</h3>') : headings;
    const long = '超长目录标题'.repeat(12) + ' multi word title '.repeat(5) + 'VeryLongIdentifier'.repeat(6);
    const content = '<div class="markdown-body">' + config.replace('width&quot;:260', 'width&quot;:' + (url.searchParams.has('changed') ? 310 : 260)) +
      (id === 'layout' ? '<h2 id="parent">' + long + '</h2><h6 id="nested">' + long + '</h6>' : '') + outline + '</div>';
    const settings = { source, line: 0, scrollEditorWithPreview: true, scrollPreviewWithEditor: true };
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head>
      <meta id="vscode-markdown-preview-data" data-settings="${attr(JSON.stringify(settings))}" data-state="${attr(JSON.stringify({ resource: source }))}"
        data-strings="{}" data-initial-md-content="${attr(content)}">
      <link rel="stylesheet" href="/markdown.css"><link rel="stylesheet" href="/toc.css">
      <script>const key = 'host:${id}'; window.acquireVsCodeApi = () => ({
        getState: () => JSON.parse(sessionStorage.getItem(key)),
        setState: value => sessionStorage.setItem(key, JSON.stringify(value)), postMessage() {}
      })</script><script src="/pre.js"></script><script src="/index.js"></script>
      </head><body class="vscode-body">${inlineBody ? content : ''}<script src="/toc.js"></script></body></html>` });
  });
  return { page, errors };
}

test('native body and independent sidebar positions survive preview recreation and passive refresh', browserOptions, async t => {
  const { page, errors } = await openFixture(t);
  const open = async panel => {
    await page.goto('http://mdtoc.test/?panel=' + panel);
    await page.waitForSelector('.mdtoc-item.active');
  };
  const position = () => page.evaluate(() => [scrollY, document.querySelector('#mdtoc-list').scrollTop]);
  const scrollSidebar = async top => {
    await page.evaluate(y => { document.querySelector('#mdtoc-list').scrollTop = y; }, top);
    await page.waitForFunction(y => Object.keys(sessionStorage).some(key =>
      key.endsWith(':sidebar') && Number(sessionStorage[key]) === y), top);
  };

  await open('A');
  await page.locator('[data-target="h15"]').click();
  await page.waitForFunction(() => Math.abs(document.getElementById('h15').getBoundingClientRect().top - 16) < 2);
  // Place the reading viewport inside a long section far from the clicked heading.
  await page.evaluate(() => window.scrollTo(0, document.getElementById('h85').offsetTop + 215));
  await page.waitForSelector('[data-target="h85"].active');
  await page.waitForFunction(() => JSON.parse(sessionStorage.getItem('host:A')).scrollProgress > 0.6);
  await scrollSidebar(620);
  const original = await position();
  await open('B');
  assert.equal((await position())[1], 0);
  await scrollSidebar(1250);
  await open('A');
  await page.waitForSelector('[data-target="h85"].active');
  assert.deepEqual(await position(), original);

  // The native Markdown update replaces heading DOM, including its observer targets.
  await page.evaluate(() => window.postMessage({
    type: 'updateContent', source: 'file:///same.md',
    content: document.querySelector('.markdown-body').outerHTML.replaceAll('Section ', 'Updated section '),
  }, '*'));
  await page.waitForFunction(() => document.querySelector('[data-target="h85"]').title === 'Updated section 85');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // Explicit observation window for delayed jumps after refresh/focus.
  await page.waitForTimeout(800);
  assert.deepEqual(await position(), original);
  await page.mouse.move(750, 380);
  await page.mouse.wheel(0, 1000);
  await page.waitForFunction(() => {
    const row = document.querySelector('.mdtoc-item.active');
    const nav = row.closest('nav');
    const r = row.getBoundingClientRect(), n = nav.getBoundingClientRect();
    return row.dataset.target !== 'h85' && r.top >= n.top - 1 && r.bottom <= n.bottom + 1;
  });
  await open('B');
  assert.equal((await position())[1], 1250);
  await scrollSidebar(0);
  await page.reload();
  await page.waitForSelector('.mdtoc-item.active');
  assert.equal((await position())[1], 0);
  // Leaving in the middle of an explicit animated jump must stop at the
  // current viewport, even if this document stays alive in the background.
  await page.evaluate(() => document.querySelector('[data-target="h95"]').click());
  await page.waitForFunction(() => scrollY > 100 && document.getElementById('h95').getBoundingClientRect().top > innerHeight);
  const interrupted = await page.evaluate(async () => {
    window.dispatchEvent(new Event('blur'));
    // Chromium may already have submitted a compositor frame at cancellation.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (document.getElementById('h95').getBoundingClientRect().top < innerHeight) {
      throw new Error('The interrupted animation reached its target');
    }
    return scrollY;
  });
  await page.waitForTimeout(800);
  assert.equal((await position())[0], interrupted);
  // The saved sidebar offset may exceed the height of the initially collapsed tree.
  await open('nested');
  await page.evaluate(() => window.scrollTo(0, document.getElementById('h85').offsetTop + 200));
  await page.waitForSelector('[data-target="h85"].active');
  await scrollSidebar(740);
  await page.reload();
  await page.waitForSelector('[data-target="h85"].active');
  assert.equal((await position())[1], 740);
  assert.deepEqual(errors, []);
});

test('resizing, wrapping and drawer navigation in the rendered preview', browserOptions, async t => {
  const { page, errors } = await openFixture(t);
  const handle = page.getByRole('separator', { name: '调整目录宽度' });
  const width = () => page.locator('#mdtoc-sidebar').evaluate(el => el.offsetWidth);
  const drag = async (dx, cancel = false) => {
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 100);
    await page.mouse.down();
    await page.mouse.move(x + dx, 100);
    if (cancel) await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await page.mouse.up();
  };
  await page.goto('http://mdtoc.test/?panel=layout');
  await handle.waitFor();
  await drag(80);
  assert.equal(await width(), 340);
  await drag(60, true);
  assert.equal(await width(), 340);
  await page.reload();
  await handle.waitFor();
  assert.equal(await width(), 340);
  await page.getByRole('button', { name: '靠右显示' }).click();
  await drag(-250);
  assert.equal(await width(), 480);
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.markdown-body')).marginRight === '480px');
  await page.setViewportSize({ width: 410, height: 700 });
  const fab = page.getByRole('button', { name: '展开目录' });
  await fab.click();
  await handle.waitFor();
  assert.equal(await width(), 378);
  // Wait for the drawer to finish sliding in before grabbing its inner edge.
  await page.waitForFunction(() => document.querySelector('#mdtoc-sidebar').getBoundingClientRect().left === 32);
  await page.setViewportSize({ width: 200, height: 700 });
  await page.waitForFunction(() => document.querySelector('#mdtoc-sidebar').offsetWidth === 168);
  await page.setViewportSize({ width: 410, height: 700 });
  await page.waitForFunction(() => document.querySelector('#mdtoc-sidebar').offsetWidth === 378);
  await drag(220);
  assert.equal(await width(), 180);
  await handle.press('ArrowLeft');
  assert.equal(await width(), 188);
  assert.equal(await page.locator('.markdown-body').evaluate(el => getComputedStyle(el).marginRight), '0px');
  const parent = page.locator('[data-target="parent"]');
  const nested = page.locator('[data-target="nested"]');
  for (let i = 0; i < 3; i++) {
    for (const row of [parent, nested]) {
      const fits = await row.locator('.mdtoc-text').evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects());
        const box = el.getBoundingClientRect();
        return lines.length > 1 && lines.every(line => line.right <= box.right + 1 && line.left >= box.left - 1);
      });
      assert.ok(fits);
    }
    if (i === 2) {
      await page.waitForFunction(() => {
        const track = document.querySelector('.mdtoc-rail-track');
        const last = document.querySelector('#mdtoc-list .mdtoc-item:last-of-type');
        if (!track || !last) return false;
        const end = track.getPointAtLength(track.getTotalLength());
        return Math.abs(end.y - last.offsetTop - last.offsetHeight) < 1;
      });
    }
    if (i < 2) {
      const next = ['pill', 'starlight'][i];
      await page.evaluate(style => {
        const content = document.querySelector('.markdown-body').cloneNode(true);
        const meta = content.querySelector('#mdtoc-config');
        meta.dataset.config = JSON.stringify({ ...JSON.parse(meta.dataset.config), style });
        window.postMessage({ type: 'updateContent', source: 'file:///same.md', content: content.outerHTML }, '*');
      }, next);
      await page.waitForSelector('body.mdtoc-style-' + next);
    }
  }
  await parent.locator('.mdtoc-toggle').click();
  assert.equal(await nested.count(), 0);
  await parent.locator('.mdtoc-toggle').click();
  await nested.locator('.mdtoc-text').click({ position: { x: 6, y: 38 } });
  await page.waitForFunction(() => Math.abs(document.querySelector('h6#nested').getBoundingClientRect().top - 16) < 2);
  await page.getByRole('button', { name: '折叠目录', exact: true }).last().click();
  await fab.click();
  assert.equal(await width(), 188);
  await page.setViewportSize({ width: 1000, height: 700 });
  await handle.waitFor();
  assert.equal(await width(), 188);
  await page.goto('http://mdtoc.test/?panel=layout&changed');
  await handle.waitFor();
  assert.equal(await width(), 310);
  assert.deepEqual(errors, []);
});
