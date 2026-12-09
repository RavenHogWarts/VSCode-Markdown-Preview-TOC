// Launch only a disposable VS Code profile. Run pnpm build before this test.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const executable = process.env.VSCODE_EXECUTABLE_PATH ?? '/Applications/Visual Studio Code.app/Contents/MacOS/Code';
const temp = await mkdtemp(join(tmpdir(), 'mdtoc-test-'));
try {
  const workspace = join(temp, 'workspace');
  const data = join(temp, 'profile');
  await mkdir(workspace);
  await mkdir(join(data, 'User'), { recursive: true });
  await writeFile(join(data, 'User', 'settings.json'), JSON.stringify({
    'workbench.startupEditor': 'none', 'telemetry.telemetryLevel': 'off', 'extensions.autoUpdate': false,
    'chat.disableAIFeatures': true, 'update.mode': 'none',
  }));

  // The extension host connects Playwright only to this test window.
  const portProbe = createServer().listen(0, '127.0.0.1');
  await once(portProbe, 'listening');
  const port = portProbe.address().port;
  portProbe.close();
  await once(portProbe, 'close');
  for (const phase of (process.env.MDTOC_SWITCH_ONLY ? ['switch'] : ['switch', 'edit', 'reopen'])) {
    const child = spawn(executable, [
      '--new-window', '--disable-extensions', '--disable-updates', '--disable-workspace-trust',
      '--skip-welcome', '--skip-release-notes', '--user-data-dir=' + data, '--extensions-dir=' + join(temp, 'extensions'),
      '--extensionDevelopmentPath=' + resolve('.'), '--extensionTestsPath=' + resolve('test/editor-host.cjs'),
      '--remote-debugging-port=' + port, workspace,
    ], { stdio: 'inherit', env: { ...process.env, MDTOC_TEST_PHASE: phase, MDTOC_TEST_NODE: process.execPath, MDTOC_TEST_ENDPOINT: 'http://127.0.0.1:' + port } });
    const timeout = setTimeout(() => child.kill(), 90000);
    try {
      const [code] = await once(child, 'exit');
      if (code !== 0) {
        process.exitCode = code ?? 1;
        break;
      }
    } finally {
      clearTimeout(timeout);
    }
  }
} finally {
  await rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
