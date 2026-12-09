import * as vscode from 'vscode';

const text = 'default';
const preview = 'vscode.markdown.preview.editor';
export const richEditor = 'vscode.markdown.editor';
type Mode = typeof text | typeof preview | typeof richEditor;

function fileInput(tab: vscode.Tab | undefined) {
  const input = tab?.input;
  if (input instanceof vscode.TabInputText) return { mode: text, uri: input.uri };
  if (input instanceof vscode.TabInputCustom && (input.viewType === preview || input.viewType === richEditor)) {
    return { mode: input.viewType, uri: input.uri };
  }
}

function isDynamicPreview(tab: vscode.Tab) {
  const input = tab.input;
  return input instanceof vscode.TabInputWebview &&
    (input.viewType === 'markdown.preview' || input.viewType === 'mainThreadWebview-markdown.preview');
}

const activeGroup = () => vscode.window.tabGroups.activeTabGroup;

function matches(tab: vscode.Tab | undefined, uri: vscode.Uri, mode: Mode) {
  const file = fileInput(tab);
  return file?.mode === mode && file.uri.toString() === uri.toString();
}

async function leaveDynamicPreview(tab: vscode.Tab, mode: Mode) {
  const group = tab.group;
  const originalTabs = new Set(vscode.window.tabGroups.all.flatMap(g => g.tabs));
  // A dynamic preview can follow another file. Only its owner knows the current URI.
  const source = await vscode.commands.executeCommand<vscode.TextEditor | undefined>('markdown.showSource');
  const editor = vscode.window.activeTextEditor;
  if (!source || !editor || source.document.uri.toString() !== editor.document.uri.toString() ||
      editor.document.languageId !== 'markdown' || !group.tabs.includes(tab)) return;

  const uri = editor.document.uri;
  const key = uri.toString();
  const sourceTab = activeGroup().activeTab;
  if (!sourceTab || fileInput(sourceTab)?.uri.toString() !== key) return;
  if (sourceTab.group !== group && group.activeTab !== tab) return;

  // Prefer an existing text tab in the preview group so switching to rich text
  // replaces it as well. Otherwise open the target in the preview's group.
  const localText = group.tabs.find(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === key);
  if (mode === text || localText) {
    if (sourceTab !== localText) await vscode.window.showTextDocument(editor.document, { viewColumn: group.viewColumn, preview: false });
    if (activeGroup() !== group || fileInput(group.activeTab)?.uri.toString() !== key) return;
    if (mode !== text) await vscode.commands.executeCommand('reopenActiveEditorWith', mode);
  } else {
    await vscode.commands.executeCommand('vscode.openWith', uri, mode, { viewColumn: group.viewColumn, preview: false });
  }

  if (activeGroup() !== group || !matches(group.activeTab, uri, mode)) return;
  if (group.tabs.includes(tab)) await vscode.window.tabGroups.close(tab, true);
  // showSource may have opened a temporary source tab in the original source group.
  if (sourceTab.group !== group && !originalTabs.has(sourceTab) && sourceTab.group.tabs.includes(sourceTab) &&
      activeGroup() === group && matches(group.activeTab, uri, mode)) {
    await vscode.window.tabGroups.close(sourceTab, true);
  }
}

export function registerEditorSwitch(context: vscode.ExtensionContext) {
  const hasRichEditor = () => !!vscode.extensions.getExtension('vscode.markdown-language-features')
    ?.packageJSON.contributes?.customEditors?.some((entry: { viewType: string }) => entry.viewType === richEditor);
  const updateCapability = () => vscode.commands.executeCommand('setContext', 'markdownPreviewToc.hasMarkdownEditor', hasRichEditor());
  void updateCapability();
  context.subscriptions.push(vscode.extensions.onDidChange(updateCapability));

  const canReopen = vscode.commands.getCommands(true).then(ids => ids.includes('reopenActiveEditorWith'));
  // VS Code 1.120 added forceReplaceDirty for editors sharing a text working copy.
  const [major, minor] = vscode.version.split('.').map(Number);
  const canReopenDirty = major > 1 || minor >= 120;
  const switching = new Set<vscode.TabGroup>();
  function register(name: string, mode: Mode) {
    return vscode.commands.registerCommand('markdownPreviewToc.switchTo' + name, async (resource?: vscode.Uri) => {
      const group = activeGroup();
      const tab = group.activeTab;
      if (!tab || switching.has(group) || (mode === richEditor && !hasRichEditor())) return;
      const file = fileInput(tab);
      if (file) {
        if (file.mode === mode || (resource && file.uri.toString() !== resource.toString())) return;
        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === file.uri.toString());
        if (doc?.languageId !== 'markdown') return;
      } else if (!isDynamicPreview(tab) || mode === preview) return;

      switching.add(group);
      try {
        if (file) {
          const reopen = await canReopen;
          if (activeGroup() !== group || group.activeTab !== tab) return;
          if (tab.isDirty && !canReopenDirty && !(reopen && file.uri.scheme === 'untitled')) {
            void vscode.window.showInformationMessage('Save the file before switching editors in this version of VS Code.');
            return;
          }
          if (reopen) {
            await vscode.commands.executeCommand('reopenActiveEditorWith', mode);
          } else {
            // Old workbenches only provide openWith. Verify the replacement before closing the original.
            await vscode.commands.executeCommand('vscode.openWith', file.uri, mode, { viewColumn: group.viewColumn, preview: false });
            if (activeGroup() === group && matches(group.activeTab, file.uri, mode) && group.tabs.includes(tab) && !tab.isDirty) {
              await vscode.window.tabGroups.close(tab, true);
            }
          }
        } else {
          await leaveDynamicPreview(tab, mode);
        }
      } catch (error) {
        void vscode.window.showWarningMessage('Could not switch Markdown editor: ' + String(error));
      } finally {
        switching.delete(group);
      }
    });
  }
  context.subscriptions.push(register('Text', text), register('Preview', preview), register('Rich', richEditor));
}
