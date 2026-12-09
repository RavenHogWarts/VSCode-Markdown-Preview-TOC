// Run via VS Code --extensionTestsPath in a disposable workspace and profile.
// The launcher supplies the localhost DevTools endpoint of that test window.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');

async function until(check, description) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  throw new Error('Timed out: ' + description);
}

exports.run = async function () {
  const workspace = vscode.workspace.workspaceFolders[0].uri;
  if (process.env.MDTOC_TEST_PHASE === 'switch') {
    await require('./editor-switch-host.cjs').run(until, workspace);
    return;
  }
  const { chromium } = require('playwright-core');
  const browser = await chromium.connectOverCDP(process.env.MDTOC_TEST_ENDPOINT);
  const page = await until(() => browser.contexts().flatMap(c => c.pages()).find(p => p.url().includes('workbench')), 'test workbench');
  const command = (id, ...args) => vscode.commands.executeCommand(id, ...args);
  const frameWith = selector => until(async () => {
    for (const frame of page.frames()) {
      if (await frame.locator(selector).count().catch(() => 0)) return frame;
    }
  }, selector);
  const uri = vscode.Uri.joinPath(workspace, 'outline.md');
  if (process.env.MDTOC_TEST_PHASE === 'reopen') {
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await command('markdownToc.editor.focus');
    await frameWith('body.mdtoc-editor.mdtoc-style-starlight .mdtoc-rail');
    assert.equal(vscode.workspace.getConfiguration('markdownToc').inspect('style').globalValue, 'starlight');
    await command('markdown.showPreviewToSide');
    await frameWith('body.mdtoc-style-starlight .markdown-body');
    console.log('Verified both styles after restarting VS Code.');
    return;
  }
  const gap = Array.from({ length: 75 }, (_, i) => 'Paragraph ' + i + '.\n').join('\n');
  const text = ['# Title', 'Setext heading', '---', '#### Child', '~~~', '## Ignore', '~~~',
    '## Duplicate', gap, '## Duplicate', 'Destination paragraph.', '### Destination child', gap].join('\n');
  await vscode.workspace.fs.writeFile(uri, Buffer.from(text));
  await command('markdownToc.editor.focus');
  const doc = await vscode.workspace.openTextDocument(uri);
  const editor = await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  const sidebar = await frameWith('body.mdtoc-editor');
  const row = name => sidebar.locator('.mdtoc-item').filter({ has: sidebar.getByText(name, { exact: true }) });
  const search = sidebar.getByRole('button', { name: 'Search headings' });
  const filter = sidebar.getByRole('textbox', { name: 'Filter headings' });
  await until(async () => await row('Duplicate').count() === 2, 'two duplicate headings');
  const config = vscode.workspace.getConfiguration('markdownToc');
  await config.update('style', 'pill ', vscode.ConfigurationTarget.Workspace);
  await config.update('minDepth', 1, vscode.ConfigurationTarget.Workspace);
  await row('Title').waitFor(); // A fresh outline rendered with the malformed setting.
  assert.ok(await sidebar.locator('body.mdtoc-style-indented').count());
  await config.update('minDepth', undefined, vscode.ConfigurationTarget.Workspace);
  await row('Title').waitFor({ state: 'detached' });
  await config.update('style', undefined, vscode.ConfigurationTarget.Workspace);
  assert.equal(await row('Ignore').count(), 0);
  assert.equal(await row('Title').count(), 0);
  await sidebar.getByRole('button', { name: 'Collapse all' }).click();
  assert.equal(await row('Child').count(), 0);
  await search.click();
  assert.ok(await filter.evaluate(el => el === document.activeElement));
  const initialLine = editor.selection.active.line;
  await filter.fill('  ATION CH  ');
  await row('Destination child').waitFor();
  assert.deepEqual(await sidebar.locator('.mdtoc-text').allTextContents(), ['Duplicate', 'Destination child']);
  assert.equal(await row('Duplicate').getByRole('button').count(), 0);
  assert.equal(editor.selection.active.line, initialLine);
  await filter.fill('ation  ch');
  await sidebar.getByText('No matching headings').waitFor();
  await filter.fill('   ');
  await until(async () => await row('Duplicate').count() === 2, 'blank filter restores outline');
  assert.equal(await row('Destination child').count(), 0);
  await filter.fill('ation ch');
  await row('Destination child').press('Enter');
  await until(() => editor.selection.active.line === doc.getText().split('\n').indexOf('### Destination child'), 'filtered source jump');
  await filter.press('Escape');
  assert.ok(await search.evaluate(el => el === document.activeElement));
  assert.equal(await row('Child').count(), 0);
  await sidebar.getByRole('button', { name: 'Expand all' }).click();
  await row('Child').waitFor();

  assert.equal(await row('Setext heading').count(), 1);
  editor.selection = new vscode.Selection(3, 0, 3, 0);
  await until(async () => await row('Child').getAttribute('aria-current') === 'location', 'cursor follow');
  editor.revealRange(doc.lineAt(100).range, vscode.TextEditorRevealType.AtTop);
  await until(async () => await row('Duplicate').first().getAttribute('aria-current') === 'location', 'scroll follow');

  const lastDuplicate = () => doc.getText().split('\n').lastIndexOf('## Duplicate');
  await row('Duplicate').last().click();
  await until(() => vscode.window.activeTextEditor === editor && editor.selection.active.line === lastDuplicate(), 'source jump');
  await editor.edit(b => b.insert(new vscode.Position(0, 0), '## Unsaved\n'));
  await row('Unsaved').waitFor();
  await row('Duplicate').last().click();
  await until(() => editor.selection.active.line === lastDuplicate(), 'source position after unsaved edit');
  await doc.save();

  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  await command('markdown.showPreviewToSide');
  const styleButton = part => page.locator('.part.' + part).getByRole('button', { name: /Cycle Style/i });
  await styleButton('editor').first().click();
  await frameWith('body.mdtoc-style-pill .markdown-body');
  await styleButton('sidebar').first().click();
  await frameWith('body.mdtoc-style-starlight .markdown-body');
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  await sidebar.locator('body.mdtoc-style-starlight .mdtoc-rail').waitFor();
  assert.equal(vscode.workspace.getConfiguration('markdownToc').get('style'), 'starlight');
  console.log('Verified persisted style and live native preview / editor synchronization.');

  await search.click();
  await filter.fill('duplicate');
  const header = sidebar.locator('#mdtoc-header');
  // Exercise the real toolbar at a narrow width under all three TOC styles.
  await sidebar.locator('#mdtoc-sidebar').evaluate(el => { el.style.width = '180px'; });
  for (const style of ['indented', 'pill', 'starlight']) {
    await command('markdownToc.cycleStyle');
    await sidebar.locator('body.mdtoc-style-' + style).getByRole('textbox', { name: 'Filter headings' }).waitFor();
    assert.ok(await header.evaluate(el => el.scrollWidth <= el.clientWidth));
    assert.ok((await filter.boundingBox()).width > 0);
    assert.equal(await row('Duplicate').count(), 2);
  }
  await sidebar.locator('.mdtoc-rail').waitFor();
  await sidebar.locator('#mdtoc-sidebar').evaluate(el => el.style.removeProperty('width'));
  await command('vscode.openWith', uri, 'vscode.markdown.editor', { viewColumn: vscode.ViewColumn.Two });
  await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input.viewType === 'vscode.markdown.editor', 'rich editor');
  const rich = await frameWith('body > #editor');
  await until(async () => (await rich.locator('body').innerText()).includes('Duplicate'), 'rich document ready');
  const editing = rich.getByRole('switch', { name: 'Editing mode' });
  if (await editing.getAttribute('aria-checked') === 'false') await editing.click();
  await until(async () => await editing.getAttribute('aria-checked') === 'true', 'rich editing enabled');
  await until(async () => !await row('Duplicate').last().getAttribute('aria-current'), 'fresh rich outline');
  assert.equal(await filter.inputValue(), 'duplicate');
  await row('Duplicate').last().click();
  await until(async () => await row('Duplicate').last().getAttribute('aria-current') === 'location', 'rich selection acknowledged');
  assert.equal(vscode.window.tabGroups.activeTabGroup.viewColumn, vscode.ViewColumn.Two);
  assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.viewType, 'vscode.markdown.editor');
  await sidebar.getByRole('button', { name: 'Close search' }).click();
  await row('Duplicate').last().getByRole('button').click();
  const insert = new vscode.WorkspaceEdit();
  insert.insert(uri, new vscode.Position(0, 0), '## Duplicate\nInserted section.\n');
  assert.ok(await vscode.workspace.applyEdit(insert));
  await until(async () => await row('Duplicate').count() === 3, 'inserted duplicate');
  assert.equal(await row('Duplicate').last().getAttribute('aria-current'), 'location');
  assert.equal(await row('Duplicate').last().getByRole('button').getAttribute('aria-expanded'), 'false');
  assert.equal(await row('Duplicate').nth(1).getAttribute('aria-current'), null);
  await search.click();
  await filter.fill('duplicate');
  await row('Duplicate').last().click();
  // Typing at the restored focus must edit the second heading in this document.
  const expectedLine = lastDuplicate();
  await until(async () => await rich.evaluate(() => document.hasFocus() && !!document.querySelector('.md-focused')), 'rich editor focus');

  await page.keyboard.type('X');
  await until(() => doc.lineAt(expectedLine).text.includes('X'), 'typing at the rich jump destination');
  assert.equal(doc.getText().split('## Duplicate').length, 3);
  await until(async () => await row('Duplicate').count() === 2, 'live rich edit reflected in outline');
  assert.equal(await filter.inputValue(), 'duplicate');
  assert.equal(await sidebar.getByText('Setext heading', { exact: true }).count(), 0);
  const richEdit = doc.getText();
  await command('markdownPreviewToc.switchToPreview');
  await until(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input.viewType === 'vscode.markdown.preview.editor', 'preview after rich edit');
  await command('markdownPreviewToc.switchToText');
  await until(() => vscode.window.activeTextEditor?.document === doc && vscode.window.activeTextEditor?.viewColumn === vscode.ViewColumn.Two, 'source after rich edit');
  assert.equal(doc.getText(), richEdit);
  assert.equal(doc.isDirty, true);
  assert.notEqual(Buffer.from(await vscode.workspace.fs.readFile(uri)).toString(), richEdit);
  await doc.save();
  console.log('Verified live symbols, unsaved edits, collapse, source and rich-editor split navigation.');

  const nextDoc = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'Body only' });
  await vscode.window.showTextDocument(nextDoc);
  await until(async () => await sidebar.locator('.mdtoc-empty').count() > 0, 'empty Markdown outline');
  await search.waitFor();
  assert.equal(await filter.count(), 0);
  const next = await vscode.window.showTextDocument(nextDoc);
  await next.edit(edit => edit.insert(new vscode.Position(0, 0), '## New file\n'));
  await vscode.window.showTextDocument(doc, vscode.ViewColumn.One);
  await row('Setext heading').waitFor();
  assert.equal(await row('New file').count(), 0);
  await row('Setext heading').click();
  await until(() => vscode.window.activeTextEditor?.document === doc && editor.selection.active.line === doc.getText().split('\n').indexOf('Setext heading'), 'jump after rapid file switch');
  // Collapsing a unique branch must not affect a different one that later becomes unique.
  const branch = '## Same\n### Child\n';
  const single = await vscode.workspace.openTextDocument({ language: 'markdown', content: branch });
  const singleEditor = await vscode.window.showTextDocument(single);
  await row('Same').getByRole('button').click();
  await until(async () => await row('Same').getByRole('button').getAttribute('aria-expanded') === 'false', 'unique branch collapsed');
  await singleEditor.edit(b => b.insert(new vscode.Position(0, 0), branch));
  await until(async () => await row('Same').count() === 2, 'two same-name branches');
  await singleEditor.edit(b => b.delete(new vscode.Range(2, 0, 4, 0)));
  await until(async () => await row('Same').count() === 1, 'only the inserted branch remains');
  assert.equal(await row('Same').getByRole('button').getAttribute('aria-expanded'), 'true');

  const other = await vscode.workspace.openTextDocument({ language: 'plaintext', content: 'no headings' });
  await vscode.window.showTextDocument(other);
  await sidebar.getByText('Open a Markdown editor to see its headings.').waitFor();
};
