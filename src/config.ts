import * as vscode from 'vscode';
import { normalizeStyle, type MdtocConfig } from '../preview/types';

export function readConfig(): MdtocConfig {
  const cfg = vscode.workspace.getConfiguration('markdownToc');
  return {
    enabled:           cfg.get('enabled', true),
    width:             cfg.get('sidebarWidth', 260),
    position:          cfg.get('sidebarPosition', 'left'),
    defaultCollapsed:  cfg.get('defaultCollapsed', false),
    minDepth:          cfg.get('minDepth', 2),
    maxDepth:          cfg.get('maxDepth', 6),
    highlightOnScroll: cfg.get('highlightOnScroll', true),
    autoExpandDepth:   cfg.get('autoExpandDepth', 3),
    style:             normalizeStyle(cfg.get('style')),
  };
}
