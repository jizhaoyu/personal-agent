const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const electronBin = require('electron');
const native = process.env.LOOMA_NATIVE_TEST === '1';
const adjacentRoot = path.resolve(__dirname, '..');
const rootDir = process.env.LOOMA_SOURCE_ROOT
  || (fs.existsSync(path.join(adjacentRoot, 'src/services/androidBridge.ts')) ? adjacentRoot : process.cwd());

function loadTsModule(relPath) {
  const compiledAdjacent = path.join(adjacentRoot, relPath.replace(/\.ts$/, '.js'));
  if (fs.existsSync(compiledAdjacent)) {
    return require(compiledAdjacent);
  }
  const ts = require('typescript');
  const fullPath = path.join(rootDir, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    fileName: fullPath,
  }).outputText;
  const mod = { exports: {} };
  const resolvedRequire = id => {
    if (id.startsWith('.')) {
      const candidate = path.resolve(path.dirname(fullPath), id);
      if (fs.existsSync(candidate)) return require(candidate);
      if (fs.existsSync(`${candidate}.ts`)) return loadTsModule(path.relative(rootDir, `${candidate}.ts`));
    }
    return require(id);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled);
  fn(mod.exports, resolvedRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

test('MCP server aligns with v5 revisions/dueAt, strips internalContext, gates life space, and filters before limit', { skip: !native }, async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'looma-mcp-opt-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const testDb = path.join(tmpDir, 'test.sqlite');
  const { createPersistence } = require(path.join(rootDir, 'electron/persistence.cjs'));
  const store = await createPersistence({ filePath: testDb });
  await store.request({
    op: 'transaction',
    space: 'work',
    id: 'seed-work',
    mutations: [
      {
        kind: 'engagement',
        id: 'eng-1',
        before: null,
        after: {
          id: 'eng-1',
          clientName: '李总',
          title: '私有化项目',
          budgetAmount: 500000,
          stage: '商务谈判',
          internalContext: '底线价格42万绝不能外泄',
          shareableSummary: '下周完成架构评审',
          nextAction: '发送方案',
          updatedAt: 1000,
        },
      },
      {
        kind: 'memory',
        id: 'mem-legacy-active',
        before: null,
        after: { id: 'mem-legacy-active', mode: 'work', category: 'business', fact: '客户偏好周二对齐', createdAt: 10, importance: 5 },
      },
      {
        kind: 'memory',
        id: 'mem-retracted',
        before: null,
        after: { id: 'mem-retracted', mode: 'work', category: 'business', fact: '已作废旧规则', createdAt: 20, importance: 5, status: 'retracted' },
      },
      {
        kind: 'condition',
        id: 'cond-1',
        before: null,
        after: {
          id: 'cond-1',
          space: 'work',
          engagementId: 'eng-1',
          conditionKind: 'manual_confirm',
          conditionText: '收到李总确认函',
          actionTitle: '安排实施排期',
          sourceMessageId: 'msg-1',
          status: 'watching',
          revision: 1,
          createdAt: 100,
          updatedAt: 100,
        },
      },
    ],
  });
  await store.request({
    op: 'transaction',
    space: 'life',
    id: 'seed-life',
    mutations: [
      { kind: 'memory', id: 'life-mem-1', before: null, after: { id: 'life-mem-1', mode: 'life', category: 'habit', fact: '每天喝水8杯', createdAt: 100, importance: 4 } },
    ],
  });
  store.close();

  const child = spawn(electronBin, [path.join(rootDir, 'electron/mcp-server.cjs'), '--db-path', testDb], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  t.after(() => { if (!child.killed) child.kill(); });

  let seq = 1;
  const pending = new Map();
  let buf = '';
  child.stdout.on('data', chunk => {
    buf += chunk.toString();
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = seq++;
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });

  await call('initialize', { protocolVersion: '2024-11-05', clientInfo: { name: 't', version: '1' } });
  const tools = await call('tools/list');
  assert.equal(tools.tools.length, 7);
  const resources = await call('resources/list');
  assert.equal(resources.resources.length, 4);

  const engRes = await call('tools/call', { name: 'looma_get_engagements', arguments: {} });
  const engPayload = JSON.parse(engRes.content[0].text);
  assert.equal(engPayload.engagements.length, 1);
  assert.equal('internalContext' in engPayload.engagements[0], false);

  const lifeBlocked = await call('tools/call', { name: 'looma_get_memories', arguments: { space: 'life' } });
  assert.equal(lifeBlocked.isError, true);
  assert.match(lifeBlocked.content[0].text, /memoryModelEnabled/);

  const workMem = await call('tools/call', { name: 'looma_get_memories', arguments: { space: 'work', limit: 1 } });
  const workMemPayload = JSON.parse(workMem.content[0].text);
  assert.equal(workMemPayload.memories.length, 1);
  assert.equal(workMemPayload.memories[0].id, 'mem-legacy-active');

  const condSearch = await call('tools/call', { name: 'looma_search_records', arguments: { space: 'work', kind: 'condition', query: '实施排期' } });
  const condPayload = JSON.parse(condSearch.content[0].text);
  assert.equal(condPayload.count, 1);
  assert.equal(condPayload.items[0].id, 'cond-1');

  const badTarget = await call('tools/call', {
    name: 'looma_propose_action',
    arguments: { sourceText: '测试不存在项目', proposedTask: { title: '跟进', engagementId: 'missing-id' } },
  });
  assert.equal(badTarget.isError, true);

  const proposeRes = await call('tools/call', {
    name: 'looma_propose_action',
    arguments: {
      sourceText: '李总确认下周二前给终版',
      proposedTask: { title: '发终版给李总', deadline: '2026-11-10', priority: 'high', engagementId: 'eng-1' },
    },
  });
  assert.equal(Boolean(proposeRes.isError), false);
  const staged = JSON.parse(proposeRes.content[0].text);
  assert.equal(staged.baseRevision, 1);

  const duplicateDraft = await call('tools/call', {
    name: 'looma_propose_action',
    arguments: { sourceText: '第二条提案', proposedTask: { title: '不应覆盖' } },
  });
  assert.equal(duplicateDraft.isError, true);

  // Verify the staged MCP proposal can actually be committed by the human via commitCapture!
  child.stdin.end();
  await new Promise(resolve => child.once('exit', resolve));
  const reopened = await createPersistence({ filePath: testDb });
  try {
    const draft = await reopened.request({ op: 'get', space: 'work', kind: 'capture_draft', id: 'active-work' });
    assert.equal(draft.proposal.baseRevision, 1);
    assert.equal(draft.proposal.operations[0].after.dueAt, '2026-11-10T09:00:00+08:00');
    const commitRes = await reopened.request({
      op: 'commitCapture',
      space: 'work',
      draftSessionId: draft.sessionId,
      proposal: draft.proposal,
      confirmedAt: Date.now(),
    });
    assert.equal(commitRes.ok, true, commitRes.error);
  } finally {
    reopened.close();
  }
});

test('Electron store:request skips todoDesktop.runExclusive for reads and non-todo writes while preserving exclusivity for todo/settings', async () => {
  const handlers = new Map();
  let runExclusiveCalls = 0;
  let window;
  class TestWindow extends EventEmitter {
    constructor() {
      super(); window = this;
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: { url: '' }, setWindowOpenHandler() {},
        isDestroyed: () => false, isCrashed: () => false, isLoading: () => false, send() {},
      });
    }
    loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    isDestroyed() { return false; } isMinimized() { return false; }
    setContentProtection() {} close() {}
    static getAllWindows() { return [window]; }
  }
  const electron = {
    app: { isPackaged: false, getPath: () => '/test', whenReady: () => Promise.resolve(), on() {}, quit() {}, setAppUserModelId() {} },
    BrowserWindow: TestWindow,
    ipcMain: { handle: (channel, cb) => handlers.set(channel, cb) },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 1024 } }) },
    Notification: { isSupported: () => true },
    globalShortcut: { register: () => true, unregisterAll() {} },
    dialog: { showMessageBox: async () => ({ response: 0 }) },
  };
  vm.runInNewContext(fs.readFileSync(path.join(rootDir, 'electron/main.cjs'), 'utf8'), {
    require: name => name === 'electron' ? electron
      : name === './persistence.cjs' ? { createPersistence: async () => ({ request: async cmd => ({ ok: true, op: cmd.op }), close() {} }) }
        : name === './desktop-services.cjs' ? { ...require(path.join(rootDir, 'electron/desktop-services.cjs')), createDesktopServices: () => ({}) }
          : name.endsWith('todo-desktop.cjs') ? { createTodoDesktop: async () => ({
            request: async () => ({ ok: true }), stop() {}, refresh: async () => {},
            runExclusive: fn => { runExclusiveCalls++; return fn(); },
          }) } : require(name),
    __dirname: path.join(rootDir, 'electron'),
    process: { env: { NODE_ENV: 'production' }, platform: 'win32' },
    console,
  });
  await new Promise(resolve => setImmediate(resolve));
  const trusted = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const storeHandler = handlers.get('store:request');

  await storeHandler(trusted, { op: 'list', space: 'work', kind: 'task' });
  await storeHandler(trusted, { op: 'getMany', space: 'work', kind: 'message', ids: ['m1'] });
  await storeHandler(trusted, { op: 'transaction', space: 'work', id: 'tx-1', mutations: [{ kind: 'task', id: 't1', before: null, after: {} }] });
  assert.equal(runExclusiveCalls, 0);

  await storeHandler(trusted, { op: 'settings', patch: { remindersEnabled: true } });
  await storeHandler(trusted, { op: 'transaction', space: 'work', id: 'tx-2', mutations: [{ kind: 'todo', id: 'td-1', before: null, after: {} }] });
  assert.equal(runExclusiveCalls, 2);
});

test('desktop-services preserves existing encrypted credential on transient safeStorage unavailability and caps streamed update manifests', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'looma-sec-opt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { createDesktopServices, validateEndpoint, validateModelContent } = require(path.join(rootDir, 'electron/desktop-services.cjs'));

  assert.throws(() => validateEndpoint('https://169.254.169.254/latest'));
  assert.throws(() => validateEndpoint('https://0.0.0.0/v1'));
  assert.throws(() => validateEndpoint('https://api.example.test/v1\x00'));
  assert.throws(() => validateModelContent(JSON.stringify({ engagements: [{ clientName: '   ', title: '官网' }], tasks: [], warnings: [] })));

  let encryptionReady = true;
  const service = createDesktopServices({
    userDataPath: dir,
    safeStorage: {
      isEncryptionAvailable: () => encryptionReady,
      encryptString: v => Buffer.from(`enc:${v}`),
      decryptString: b => b.toString().replace(/^enc:/, ''),
    },
    updateFetchImpl: async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (sent) return { done: true };
              sent = true;
              return { done: false, value: new Uint8Array(300000).fill(65) };
            },
            async cancel() {},
          };
        },
      },
    }),
  });

  await service.saveModelConnection({ apiBaseUrl: 'https://api.example.test/v1', modelName: 'm1', apiKey: 'sk-keep-me', enabled: true });
  const credFile = path.join(dir, 'looma-model-connection.json');
  assert.equal(fs.existsSync(credFile), true);
  const originalContent = fs.readFileSync(credFile, 'utf8');

  encryptionReady = false;
  const tempStatus = await service.saveModelConnection({ apiBaseUrl: 'https://api.example.test/v1', modelName: 'm1', apiKey: 'sk-temp', enabled: true });
  assert.equal(tempStatus.persistent, false);
  assert.equal(fs.existsSync(credFile), true);
  assert.equal(fs.readFileSync(credFile, 'utf8'), originalContent);

  const oversizedUpdate = await service.checkForUpdates();
  assert.equal(oversizedUpdate.status, 'error');
  assert.match(oversizedUpdate.message, /大小限制/);

  const redirectService = createDesktopServices({
    userDataPath: dir,
    safeStorage: { isEncryptionAvailable: () => false },
    updateFetchImpl: async () => ({
      ok: false,
      status: 302,
      headers: { get: name => (name.toLowerCase() === 'location' ? 'https://evil.test/steal' : null) },
    }),
  });
  const redirectRes = await redirectService.checkForUpdates();
  assert.equal(redirectRes.status, 'error');
  assert.match(redirectRes.message, /不受信任/);
});

test('SQLite persistence supports getMany, relatedIds, indexed dueOnly tasks, and Repository eliminates N+1 calls', { skip: !native }, async t => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'looma-batch-opt-'));
  const { createPersistence } = require(path.join(rootDir, 'electron/persistence.cjs'));
  const store = await createPersistence({ filePath: path.join(tmpDir, 'batch.sqlite') });
  t.after(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  const { DEFAULT_PUBLIC_SETTINGS } = await import(pathToFileURL(path.join(rootDir, 'shared/persistence-core.mjs')).href);
  const emptyBase = () => ({ revision: 0, messages: [], memories: [], journals: [], customCards: [], events: [], processedProposalIds: [] });
  await store.request({
    op: 'migrate',
    fingerprint: 'test-seed',
    snapshot: {
      schemaVersion: 3,
      snapshotRevision: 0,
      activeMode: 'work',
      settings: { ...DEFAULT_PUBLIC_SETTINGS },
      partitions: {
        life: {
          ...emptyBase(),
          wallet: { monthlyBudget: 5000, wishTitle: '心愿', wishTarget: 1000, wishSaved: 0, entries: [] },
          rpg: { energy: 80, waterCups: 0, weightKg: 0, targetWeightKg: 0, streakDays: 0, moodBuff: '未记录' },
          persons: [],
        },
        work: { ...emptyBase(), engagements: [], tasks: [] },
      },
    },
  });

  let ops = [];
  const trackedBackend = {
    async request(cmd) {
      ops.push(cmd.op);
      return store.request(cmd);
    },
  };
  const { createRepository } = loadTsModule('src/persistence/repository.ts');
  const repo = createRepository(trackedBackend, () => { throw new Error('unexpected legacy read'); }, () => undefined);
  await repo.initialize();

  await repo.transaction('work', [
    { kind: 'engagement', id: 'p1', before: null, after: { id: 'p1', clientName: '张总', title: '官网', stage: '需求确认', internalContext: '', shareableSummary: '', nextAction: '', updatedAt: 10 } },
    { kind: 'task', id: 't1', before: null, after: { id: 't1', engagementId: 'p1', title: '发原型', assignee: '我', deadline: '今天', dueAt: '2020-01-01T01:00:00Z', priority: 'high', done: false } },
    { kind: 'task', id: 't2', before: null, after: { id: 't2', engagementId: 'p1', title: '已完成', assignee: '我', deadline: '今天', dueAt: '2020-01-01T01:00:00Z', priority: 'low', done: true } },
  ], { event: false });

  const due = await store.request({ op: 'list', space: 'work', kind: 'task', dueOnly: true, limit: 10 });
  assert.deepEqual(due.items.map(i => i.id), ['t1']);
  assert.equal((await store.request({ op: 'stats', space: 'work' })).dueTasks, 1);

  ops = [];
  await repo.saveMessages(Array.from({ length: 12 }, (_, i) => ({ id: `m-${i}`, role: 'user', content: `msg ${i}`, timestamp: 100 + i })), 'work');
  assert.equal(ops.filter(o => o === 'get').length, 0);
  assert.equal(ops.filter(o => o === 'getMany').length, 1);

  ops = [];
  const ctx = await repo.getParseContext('张总 官网', 'p1');
  assert.equal(ctx.tasks.length, 2);
  assert.equal(ops.filter(o => o === 'list').length <= 6, true);
});

test('Android Java security & performance hardening invariants hold and syncMemoryAuthorization bridges cleanly', () => {
  const { installAndroidBridge } = loadTsModule('src/services/androidBridge.ts');
  let memAuth = false;
  const win = { LoomaAndroid: { setMemoryModelEnabled: v => { memAuth = !!v; } } };
  assert.equal(installAndroidBridge(win), true);
  win.electronAPI.syncMemoryAuthorization(true);
  assert.equal(memAuth, true);

  const mainJava = fs.readFileSync(path.join(rootDir, 'android/app/src/main/java/com/looma/agent/MainActivity.java'), 'utf8');
  const bridgeJava = fs.readFileSync(path.join(rootDir, 'android/app/src/main/java/com/looma/agent/LoomaBridge.java'), 'utf8');
  const vaultJava = fs.readFileSync(path.join(rootDir, 'android/app/src/main/java/com/looma/agent/KeyStoreVault.java'), 'utf8');
  const schedJava = fs.readFileSync(path.join(rootDir, 'android/app/src/main/java/com/looma/agent/TodoScheduler.java'), 'utf8');
  const netXml = fs.readFileSync(path.join(rootDir, 'android/app/src/main/res/xml/network_security_config.xml'), 'utf8');

  assert.match(mainJava, /setAllowFileAccess\(false\)/);
  assert.match(mainJava, /shouldInterceptRequest/);
  assert.match(mainJava, /reconcileAsync\(this\)/);
  assert.match(mainJava, /ioExecutor\.execute/);
  assert.match(bridgeJava, /validateModelContent/);
  assert.match(bridgeJava, /publicContext/);
  assert.match(bridgeJava, /isMemoryModelEnabled/);
  assert.match(bridgeJava, /日常记账/);
  assert.match(vaultJava, /!readApiKey\(\)\.trim\(\)\.isEmpty\(\)/);
  assert.match(schedJava, /reconcileAsync/);
  assert.match(netXml, />::1</);
});
