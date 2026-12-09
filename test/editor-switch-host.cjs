const assert = require('node:assert/strict');
const vscode = require('vscode');

exports.run = async function (until, workspace) {
  // Drive both hosts with the project's Playwright on the launcher's Node runtime.
  const { fork } = require('node:child_process');
  const { once } = require('node:events');
  const driver = fork(require.resolve('./editor-switch-ui.cjs'), [], { execPath: process.env.MDTOC_TEST_NODE });
  async function ui(action, name) {
    const reply = once(driver, 'message');
    driver.send({ action, name });
    const [result] = await reply;
    if (result.error) throw new Error(result.error);
    return result.value;
  }
  try {
    await testSwitch(ui, until, workspace);
  } finally {
    driver.kill();
  }
};

async function testSwitch(ui, until, workspace) {
  const command = (id, ...args) => vscode.commands.executeCommand(id, ...args);
  const groups = vscode.window.tabGroups;
  const active = () => groups.activeTabGroup.activeTab;
  const text = 'Text Editor', preview = 'Markdown Preview', rich = 'Markdown Editor';
  const viewType = { [preview]: 'vscode.markdown.preview.editor', [rich]: 'vscode.markdown.editor' };
  const hasRich = vscode.extensions.getExtension('vscode.markdown-language-features').packageJSON
    .contributes.customEditors.some(e => e.viewType === viewType[rich]);
  const docUri = vscode.Uri.joinPath(workspace, 'switch.md');
  const disk = Array.from({ length: 250 }, (_, i) => '## Line ' + i).join('\n');
  await vscode.workspace.fs.writeFile(docUri, Buffer.from(disk));
  const doc = await vscode.workspace.openTextDocument(docUri);
  const source = await vscode.window.showTextDocument(doc, { preview: false });
  const group = groups.activeTabGroup;
  async function current(name, uri = docUri, expectedGroup = group) {
    await until(() => {
      const input = active()?.input;
      return groups.activeTabGroup === expectedGroup && input?.uri?.toString() === uri.toString() &&
        (name === text ? input instanceof vscode.TabInputText : input.viewType === viewType[name]);
    }, name + ' active in column ' + expectedGroup.viewColumn);
  }
  const buttons = () => ui('visible');
  await buttons();
  assert.equal(await ui('enabled', rich), hasRich);
  if (!hasRich) {
    const original = active();
    await command('markdownPreviewToc.switchToRich');
    assert.equal(active(), original);
  }
  const config = vscode.workspace.getConfiguration('markdownPreviewToc');
  await config.update('showEditorSwitchButtons', false, vscode.ConfigurationTarget.Workspace);
  await ui('hidden');
  await config.update('showEditorSwitchButtons', true, vscode.ConfigurationTarget.Workspace);
  await buttons();
  await source.edit(b => b.insert(new vscode.Position(0, 0), '# Unsaved\n'));
  const dirtySwitch = Number(vscode.version.split('.')[1]) >= 120;
  if (!dirtySwitch) {
    await command('markdownPreviewToc.switchToPreview');
    await current(text);
    assert.equal(doc.isDirty, true);
    assert.equal(Buffer.from(await vscode.workspace.fs.readFile(docUri)).toString(), disk);
    await doc.save();
  }
  source.selection = new vscode.Selection(102, 1, 103, 4);
  source.revealRange(doc.lineAt(94).range, vscode.TextEditorRevealType.AtTop);
  await until(() => source.visibleRanges[0]?.contains(source.selection.active), 'source viewport');
  const initialTop = source.visibleRanges[0].start.line;
  const count = group.tabs.length;
  for (const mode of (hasRich ? [text, preview, rich, text, rich, preview, text] : [text, preview, text])) {
    await ui('click', mode);
    await current(mode);
    await buttons();
    const instance = active();
    await ui('click', mode);
    assert.equal(active(), instance);
    assert.equal(group.tabs.length, count);
    assert.equal(doc.isDirty, dirtySwitch);
    assert.equal(doc.lineAt(0).text, '# Unsaved');
  }
  const restored = vscode.window.activeTextEditor;
  assert.ok(restored.selection.isEqual(new vscode.Selection(102, 1, 103, 4)), 'restore text selection: ' + restored.selection);
  assert.ok(Math.abs(restored.visibleRanges[0].start.line - initialTop) <= 2, 'restore source viewport');
  assert.equal(Buffer.from(await vscode.workspace.fs.readFile(docUri)).toString(), dirtySwitch ? disk : doc.getText());
  await Promise.all([command('markdownPreviewToc.switchToPreview'), command('markdownPreviewToc.switchToPreview')]);
  await current(preview);
  assert.equal(group.tabs.length, count);
  await ui('click', text);
  await current(text);

  // A dynamic preview follows the newly focused same-name file in another folder.
  await command('markdown.showPreviewToSide');
  await until(() => active()?.input instanceof vscode.TabInputWebview, 'side preview');
  const side = groups.activeTabGroup;
  const dynamic = active();
  await buttons();
  await ui('click', preview);
  assert.equal(active(), dynamic);
  const otherUri = vscode.Uri.joinPath(workspace, 'other', 'switch.md');
  await vscode.workspace.fs.writeFile(otherUri, Buffer.from('# Followed file'));
  const other = await vscode.workspace.openTextDocument(otherUri);
  await vscode.window.showTextDocument(other, { viewColumn: group.viewColumn, preview: false });
  await ui('heading', 'Followed file');
  await command('workbench.action.focusSecondEditorGroup');
  await until(() => active() === dynamic, 'focus preview');
  const sourceTabs = [...group.tabs];
  await ui('click', hasRich ? rich : text);
  await current(hasRich ? rich : text, otherUri, side);
  await until(() => !side.tabs.includes(dynamic), 'old preview closed');
  assert.deepEqual([...group.tabs], sourceTabs);
  assert.equal(side.tabs.length, 1);
  await ui('click', text);
  await current(text, otherUri, side);

  // In-place dynamic preview with an existing source tab must reuse that tab.
  await command('markdown.showPreview');
  await until(() => active()?.input instanceof vscode.TabInputWebview, 'in-place dynamic preview');
  await ui('click', text);
  await current(text, otherUri, side);
  await until(() => side.tabs.length === 1, 'existing source reused');
  const plainUri = vscode.Uri.joinPath(workspace, 'plain.txt');
  await vscode.workspace.fs.writeFile(plainUri, Buffer.from('Plain text'));
  await vscode.window.showTextDocument(plainUri);
  await ui('hidden');
  if (hasRich) {
    await command('vscode.openWith', plainUri, viewType[rich], { viewColumn: side.viewColumn });
    await current(rich, plainUri, side);
    await ui('hidden');
  }
  await command('vscode.diff', docUri, otherUri, 'Markdown diff');
  await until(() => active()?.input instanceof vscode.TabInputTextDiff, 'Markdown diff');
  await ui('hidden');
  console.log('Verified Markdown editor switch buttons and dynamic preview on VS Code ' + vscode.version);
}
