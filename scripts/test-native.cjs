const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const files = [
  'persistence.test.cjs',
  'persistence-v5.test.cjs',
  'project-continuation-native.test.cjs',
  'todo-desktop.test.cjs',
  ...(fs.existsSync(path.join(root, 'tests', 'platform-optimizations.test.cjs')) ? ['platform-optimizations.test.cjs'] : []),
].map(file => path.join(root, 'tests', file));
const result = spawnSync(require('electron'), ['--test', ...files], {
  cwd: root, stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LOOMA_NATIVE_TEST: '1', LOOMA_SOURCE_ROOT: root },
});
process.exitCode = result.status ?? 1;
