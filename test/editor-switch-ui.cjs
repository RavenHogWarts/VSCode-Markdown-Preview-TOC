const { chromium } = require('playwright-core');
const { setTimeout: wait } = require('node:timers/promises');

let page;
async function handle(action, name) {
  if (!page) {
    const browser = await chromium.connectOverCDP(process.env.MDTOC_TEST_ENDPOINT, { noDefaults: true });
    page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('workbench'));
    page.setDefaultTimeout(6000);
  }
  const button = label => page.locator('.part.editor').getByRole('button', { name: label, exact: true }).first();
  if (action === 'click') return button(name).click();
  if (action === 'enabled') return button(name).isEnabled();
  if (action === 'heading') {
    const end = Date.now() + 10000;
    while (Date.now() < end) {
      for (const frame of page.frames()) {
        if (await frame.getByRole('heading', { name, exact: true }).count().catch(() => 0)) return;
      }
      await wait(100);
    }
    throw new Error('Preview did not display ' + name);
  }
  for (const label of ['Text Editor', 'Markdown Preview', 'Markdown Editor']) {
    await button(label).waitFor({ state: action === 'visible' ? 'visible' : 'detached' });
  }
}

process.on('message', async ({ action, name }) => {
  try { process.send({ value: await handle(action, name) }); }
  catch (error) { process.send({ error: String(error) }); }
});
