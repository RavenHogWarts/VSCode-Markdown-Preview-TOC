import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { readConfig } from './config';
import { editorHeadings, sectionAt, visibleSectionIds, type EditorHeading } from './editorHeadings';
import { STYLE_NAMES, type EditorHighlight, type EditorUpdate } from '../preview/types';
import { richEditor } from './editorSwitch';

const viewId = 'markdownToc.editor';

function activeTarget() {
  const group = vscode.window.tabGroups.activeTabGroup;
  const tab = group.activeTab;
  if (!tab) return;
  const input = tab.input;
  const rich = input instanceof vscode.TabInputCustom && input.viewType === richEditor;
  if (!rich && !(input instanceof vscode.TabInputText)) return;
  const uri = input.uri.toString();
  const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri);
  if (doc?.languageId !== 'markdown') return;
  const editor = rich ? undefined : vscode.window.visibleTextEditors.find(e =>
    e.document === doc && e.viewColumn === group.viewColumn);
  return { tab, doc, editor, rich, column: group.viewColumn };
}

type Target = NonNullable<ReturnType<typeof activeTarget>>;

export function registerEditorToc(context: vscode.ExtensionContext) {
  let writing = Promise.resolve();
  context.subscriptions.push(
    vscode.commands.registerCommand('markdownToc.cycleStyle', () => {
      const update = writing.then(async () => {
        const cfg = vscode.workspace.getConfiguration('markdownToc');
        const next = (STYLE_NAMES.indexOf(readConfig().style) + 1) % STYLE_NAMES.length;
        const scoped = cfg.inspect('style')?.workspaceValue !== undefined;
        await cfg.update('style', STYLE_NAMES[next], scoped ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global);
      });
      writing = update.catch(() => {});
      return update;
    }),
    vscode.window.registerWebviewViewProvider(viewId, {
      resolveWebviewView(view) { new EditorTocView(view, context.extensionUri); },
    }),
  );
}

class EditorTocView {
  private target?: Target;
  private version = -1;
  private revision = 0;
  private items: EditorHeading[] = [];
  private config = readConfig();
  private ready = false;
  private timer?: ReturnType<typeof setTimeout>;
  private richActive: string | null = null;
  private followCursor = true;
  private lastHighlight = '';
  private lastSelectionAt = 0;

  constructor(private readonly view: vscode.WebviewView, root: vscode.Uri) {
    const web = view.webview;
    const media = vscode.Uri.joinPath(root, 'media');
    web.options = { enableScripts: true, localResourceRoots: [media] };
    const listeners = [
      web.onDidReceiveMessage(msg => {
        if (msg?.type === 'ready') {
          this.ready = true;
          this.schedule();
        } else if (msg?.type === 'jump' && msg.revision === this.revision && typeof msg.id === 'string') {
          void this.jump(msg.id).catch(err => vscode.window.showErrorMessage('Markdown TOC: ' + String(err)));
        }
      }),
      view.onDidChangeVisibility(() => this.schedule()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.checkTarget()),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.checkTarget()),
      vscode.window.onDidChangeActiveTextEditor(() => this.checkTarget()),
      vscode.workspace.onDidOpenTextDocument(() => this.checkTarget()),
      vscode.workspace.onDidChangeTextDocument(e => {
        if (e.contentChanges.length && e.document === this.target?.doc) this.schedule(100);
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration('markdownToc') || e.affectsConfiguration('markdown')) this.schedule();
      }),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor === this.target?.editor) {
          this.followCursor = true;
          this.lastSelectionAt = Date.now();
          this.sendHighlight();
        }
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges(e => {
        if (e.textEditor === this.target?.editor) {
          // A cursor move can also scroll the viewport to bring the cursor into view.
          this.followCursor = Date.now() - this.lastSelectionAt < 100 &&
            e.visibleRanges.some(range => range.contains(e.textEditor.selection.active));
          this.sendHighlight();
        }
      }),
    ];
    view.onDidDispose(() => {
      this.ready = false;
      this.revision++;
      clearTimeout(this.timer);
      listeners.forEach(listener => listener.dispose());
    });
    const uri = (name: string) => web.asWebviewUri(vscode.Uri.joinPath(media, name));
    const nonce = randomUUID();
    web.html = `<!DOCTYPE html><html><head><meta charset="utf-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
      <link rel="stylesheet" href="${uri('toc.css')}"></head>
      <body class="mdtoc-editor"><main id="mdtoc-sidebar"></main>
      <script nonce="${nonce}" src="${uri('editor.js')}"></script></body></html>`;
  }

  private checkTarget() {
    if (!this.ready || !this.view.visible) return;
    const next = activeTarget();
    if (this.target?.tab !== next?.tab || this.target?.editor !== next?.editor || this.target?.doc !== next?.doc) this.schedule();
  }

  private schedule(delay = 0) {
    const revision = ++this.revision;
    clearTimeout(this.timer);
    if (!this.ready || !this.view.visible) return;
    this.timer = setTimeout(() => void this.refresh(revision), delay);
  }

  private async refresh(revision: number) {
    const target = activeTarget();
    if (target?.tab !== this.target?.tab) {
      this.richActive = null;
      this.followCursor = true;
    }
    this.target = target;
    this.version = target?.doc.version ?? -1;
    this.config = readConfig();
    let items: EditorHeading[] = [];
    let error: string | undefined;
    if (target) {
      try {
        const markdown = vscode.extensions.getExtension('vscode.markdown-language-features');
        if (markdown && !markdown.isActive) await markdown.activate();
        if (revision !== this.revision) return;
        const symbols = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[]>(
          'vscode.executeDocumentSymbolProvider', target.doc.uri);
        items = editorHeadings(symbols ?? [], this.config.minDepth, this.config.maxDepth,
          (first, last) => target.doc.getText(new vscode.Range(target.doc.lineAt(first).range.start, target.doc.lineAt(last).range.end)));
      } catch {
        error = 'Could not read Markdown headings.';
      }
    }
    if (revision !== this.revision || target?.tab !== activeTarget()?.tab || (target && target.doc.version !== this.version)) return;
    if (!items.some(item => item.id === this.richActive)) this.richActive = null;
    this.items = items;
    const highlight = this.highlight();
    this.lastHighlight = JSON.stringify(highlight);
    this.post({ type: 'outline', revision, items, config: this.config, resource: target?.doc.uri.toString() ?? '', highlight, error });
  }

  private highlight(): EditorHighlight {
    const editor = this.target?.editor;
    if (!editor) {
      const activeId = this.items.find(i => i.id === this.richActive)?.id ?? null;
      return { activeId, visibleIds: activeId ? [activeId] : [] };
    }
    const ranges = editor.visibleRanges;
    const line = this.followCursor || !this.config.highlightOnScroll
      ? editor.selection.active.line : ranges[0]?.start.line ?? editor.selection.active.line;
    const visible = new Set<string>();
    for (const range of ranges) {
      for (const id of visibleSectionIds(this.items, range.start.line, range.end.line)) visible.add(id);
    }
    return { activeId: this.items[sectionAt(this.items, line)]?.id ?? null, visibleIds: [...visible] };
  }

  private sendHighlight() {
    if (!this.ready || !this.view.visible || this.target?.doc.version !== this.version) return;
    const highlight = this.highlight();
    const serialized = JSON.stringify(highlight);
    if (serialized === this.lastHighlight) return;
    this.lastHighlight = serialized;
    this.post({ type: 'highlight', revision: this.revision, highlight });
  }

  private post(message: EditorUpdate) { void this.view.webview.postMessage(message); }

  private async jump(id: string) {
    const target = activeTarget();
    const item = this.items.find(i => i.id === id);
    if (!target || !item || target.tab !== this.target?.tab || target.doc.version !== this.version) return;
    const version = target.doc.version;
    const line = target.doc.lineAt(item.line);
    const position = line.range.start;
    if (target.rich) {
      await vscode.commands.executeCommand('vscode.openWith', target.doc.uri, richEditor, {
        viewColumn: target.column, selection: line.range, preserveFocus: false,
      });
      if (target.tab === activeTarget()?.tab && target.doc.version === version) {
        this.richActive = id;
        this.sendHighlight();
      }
    } else if (target.editor) {
      const editor = await vscode.window.showTextDocument(target.doc, { viewColumn: target.column, preserveFocus: false });
      if (target.tab !== activeTarget()?.tab || target.doc.version !== version) return;
      editor.selection = new vscode.Selection(position, position);
      editor.revealRange(line.range, vscode.TextEditorRevealType.AtTop);
      this.followCursor = true;
      this.sendHighlight();
    }
  }
}
