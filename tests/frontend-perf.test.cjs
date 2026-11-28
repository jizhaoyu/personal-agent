const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');

const ROOT = process.cwd();

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadTsModule(relPath, extraGlobals = {}, extraDeps = {}) {
  const filename = path.join(ROOT, relPath);
  const code = fs.readFileSync(filename, 'utf8');
  const transpiled = ts.transpileModule(code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.React,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;

  const module = { exports: {} };
  const requireFn = dep => {
    if (dep in extraDeps) return extraDeps[dep];
    if (dep === 'react') return extraGlobals.__reactHooks || React;
    if (dep === 'lucide-react') return new Proxy({}, { get: () => () => null });
    if (dep.endsWith('.css')) return {};
    if (dep === '../i18n') {
      const dir = path.join(ROOT, 'src/i18n');
      const cache = {};
      const loadI18n = modName => {
        if (cache[modName]) return cache[modName];
        const f = path.join(dir, `${modName}.ts`);
        const mod = { exports: {} };
        cache[modName] = mod.exports;
        const out = ts.transpileModule(fs.readFileSync(f, 'utf8'), {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
          fileName: f,
        }).outputText;
        vm.runInNewContext(out, {
          module: mod,
          exports: mod.exports,
          Intl,
          console,
          get window() { return globalThis.window; },
          get document() { return globalThis.document; },
          get localStorage() { return globalThis.localStorage; },
          require: d => d === 'react' ? (extraGlobals.__reactHooks || React) : d.startsWith('./') ? loadI18n(d.slice(2)) : require(d),
        }, { filename: f });
        return (cache[modName] = mod.exports);
      };
      return loadI18n('index');
    }
    throw new Error(`Unexpected dependency ${dep}`);
  };

  vm.runInNewContext(transpiled, {
    module,
    exports: module.exports,
    console,
    Date,
    Intl,
    Math,
    Number,
    String,
    Array,
    Object,
    Promise,
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    ...extraGlobals,
    require: requireFn,
  }, { filename });

  return module.exports;
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, predicate);
      if (hit) return hit;
    }
    return null;
  }
  if (predicate(node)) return node;
  if (node.props && 'children' in node.props) {
    return find(node.props.children, predicate);
  }
  return null;
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'object' && node.props && 'children' in node.props) {
    return textContent(node.props.children);
  }
  return '';
}

test('dead assets, html2canvas, unused i18n keys, and CSS duplication remain removed', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src/assets/looma-wallpaper.jpg')), false);

  const alignmentSrc = readSrc('src/components/AlignmentModal.tsx');
  assert.doesNotMatch(alignmentSrc, /html2canvas/);
  assert.match(alignmentSrc, /renderAlignmentCardPng/);
  assert.match(alignmentSrc, /useModalFocus/);

  const cssSrc = readSrc('src/index.css');
  assert.doesNotMatch(cssSrc, /--bg-canvas/);
  assert.equal((cssSrc.match(/\.update-dot\s*\{/g) || []).length, 1);
  assert.match(cssSrc, /--on-accent:\s*#FFFCF6/);

  const checkinsCss = readSrc('src/components/checkins.css');
  assert.match(checkinsCss, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

  for (const localeFile of ['src/i18n/zh.ts', 'src/i18n/en.ts']) {
    const dict = readSrc(localeFile);
    assert.doesNotMatch(dict, /attachmentAlt:/);
    assert.doesNotMatch(dict, /crmTotalValue:/);
    assert.doesNotMatch(dict, /crmDealBudget:/);
    assert.doesNotMatch(dict, /posterBudgetValue:/);
    assert.match(dict, /errInvalidCustomValue:/);
    assert.match(dict, /deleteEntryAuditSource:/);
    assert.match(dict, /deletePersonAuditSource:/);
    assert.match(dict, /fallbackAllowedClientProject:/);
  }
});

test('App.tsx lazy-loads heavy workspace panels and removes root keystroke sync', () => {
  const appSrc = readSrc('src/App.tsx');
  assert.match(appSrc, /const TodoPanel = lazy\(/);
  assert.match(appSrc, /const Companion = lazy\(/);
  assert.doesNotMatch(appSrc, /lifeDraftRef\.current\s*=\s*lifeDraft/);
  assert.doesNotMatch(appSrc, /<div className="life-panel" key=\{lifeTab\}>/);
  assert.doesNotMatch(appSrc, /<a className="wordmark"/);
  assert.match(appSrc, /<span className="wordmark">looma<\/span>/);
});

test('AlignmentCanvas wraps mixed CJK/Latin lines and renders HiDPI PNG card', async () => {
  const { wrapCanvasLines, renderAlignmentCardPng } = loadTsModule('src/components/AlignmentCanvas.tsx');
  const lines = wrapCanvasLines(s => s.length * 10, 'Client Alpha 项目同步第一行\n\nSecond line with long-summary-text', 120);
  assert.ok(lines.includes(''), 'preserves empty lines');
  assert.ok(lines.every(line => line.length * 10 <= 120), 'wraps lines within maxWidth');

  const drawCalls = [];
  let createdCanvas = null;
  const makeCtx = targetCanvas => ({
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textBaseline: 'alphabetic',
    scale(sx, sy) { drawCalls.push(['scale', sx, sy]); },
    measureText(s) { return { width: s.length * 8 }; },
    fillRect(x, y, w, h) { drawCalls.push(['fillRect', x, y, w, h]); },
    beginPath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    fillText(text, x, y) { drawCalls.push(['fillText', text, x, y, targetCanvas.width]); },
  });

  const stubDoc = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        width: 0,
        height: 0,
        getContext(kind) {
          assert.equal(kind, '2d');
          return makeCtx(canvas);
        },
        toDataURL(mime) {
          assert.equal(mime, 'image/png');
          return 'data:image/png;mock';
        },
      };
      createdCanvas = canvas;
      return canvas;
    },
  };

  const mod = loadTsModule('src/components/AlignmentCanvas.tsx', { document: stubDoc, window: {} });
  const dataUrl = await mod.renderAlignmentCardPng({
    brandSub: 'Communication notes',
    bodyText: 'Project: Launch\nSummary: Ready for Friday',
    footerText: 'Draft · Pending client confirmation',
  });

  assert.equal(dataUrl, 'data:image/png;mock');
  assert.equal(createdCanvas.width, 1200, 'applies default scale 2 on 600px card');
  assert.ok(drawCalls.some(c => c[0] === 'scale' && c[1] === 2 && c[2] === 2));
  assert.ok(drawCalls.some(c => c[0] === 'fillText' && c[1] === 'LOOMA'));
  assert.ok(drawCalls.some(c => c[0] === 'fillText' && c[1] === 'Draft · Pending client confirmation'));
  void renderAlignmentCardPng;
});

test('useModalFocus filters only visible enabled focusable controls', () => {
  const { getFocusableElements } = loadTsModule('src/components/useModalFocus.tsx');
  const visibleBtn = {
    hasAttribute: () => false,
    getAttribute: () => null,
    closest: () => null,
    parentElement: null,
  };
  const hiddenBtn = {
    hasAttribute: attr => attr === 'hidden',
    getAttribute: () => null,
    closest: () => ({}),
    parentElement: null,
  };
  const container = {
    querySelectorAll() {
      return [hiddenBtn, visibleBtn];
    },
  };

  assert.deepEqual(getFocusableElements(container), [visibleBtn]);
  assert.equal(getFocusableElements(null).length, 0);
});

test('ChatPill keeps keystroke edits local while debouncing and flushes before send', async () => {
  const states = [];
  const refs = [];
  let si = 0;
  let ri = 0;
  const hooks = {
    ...React,
    useState(init) {
      const idx = si++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], v => { states[idx] = typeof v === 'function' ? v(states[idx]) : v; }];
    },
    useRef(init) {
      const idx = ri++;
      return (refs[idx] ||= { current: init });
    },
    useEffect() {},
  };

  const draftChanges = [];
  const sent = [];
  const timers = [];
  const cleared = [];

  const { ChatPill } = loadTsModule(
    'src/components/ChatPill.tsx',
    {
      __reactHooks: hooks,
      window: {},
      setTimeout(fn, ms) { const id = timers.length + 1; timers.push({ id, fn, ms }); return id; },
      clearTimeout(id) { cleared.push(id); },
    },
    { './Companion': { Character: () => null } },
  );

  const props = {
    messages: [],
    settings: { personaName: 'Looma' },
    mode: 'life',
    isLoading: false,
    draftText: '',
    onDraftTextChange: (text, expected) => draftChanges.push([text, expected]),
    onSendMessage: async text => { sent.push(text); },
    onInspectMutation: () => {},
    onOpenCards: () => {},
  };

  const render = () => { si = 0; ri = 0; return ChatPill(props); };
  let tree = render();
  find(tree, n => n.type === 'textarea').props.onChange({ target: { value: '买菜花了28元' } });
  tree = render();
  assert.equal(find(tree, n => n.type === 'textarea').props.value, '买菜花了28元');
  assert.equal(draftChanges.length, 0, 'does not emit parent draft update immediately on keystroke');
  assert.equal(timers.length, 1);

  await find(tree, n => n.type === 'button' && n.props['aria-label'] === '发送文字记录').props.onClick();
  assert.deepEqual(sent, ['买菜花了28元']);
  assert.ok(cleared.includes(1));
  assert.deepEqual(draftChanges, [['买菜花了28元', undefined], ['', '买菜花了28元']]);
});

test('LivingCardsBoard shows explicit error on invalid custom metric input', () => {
  const states = [];
  const refs = [];
  let si = 0;
  let ri = 0;
  const hooks = {
    ...React,
    useState(init) {
      const idx = si++;
      if (!(idx in states)) states[idx] = typeof init === 'function' ? init() : init;
      return [states[idx], v => { states[idx] = typeof v === 'function' ? v(states[idx]) : v; }];
    },
    useRef(init) {
      const idx = ri++;
      return (refs[idx] ||= { current: init });
    },
    useEffect() {},
  };

  const customCard = {
    id: 'c1',
    title: '喝水',
    icon: '💧',
    metricValue: 2,
    metricTarget: 8,
    unit: '杯',
    cardKind: 'metric',
  };

  const { LivingCardsBoard } = loadTsModule(
    'src/components/LivingCardsBoard.tsx',
    { __reactHooks: hooks, window: {} },
    {
      '../persistence/repository': {
        Repository: {
          getCurrent: () => ({
            partitions: {
              life: {
                wallet: { monthlyBudget: 3000, wishTitle: '旅行', wishTarget: 1000, wishSaved: 0, entries: [] },
                persons: [],
                customCards: [customCard],
              },
            },
          }),
          subscribe: () => () => {},
        },
      },
    },
  );

  const props = { mode: 'life', highlightedCard: 'custom', onCompanionToast: () => {} };
  const render = () => { si = 0; ri = 0; return LivingCardsBoard(props); };
  let tree = render();
  find(tree, n => n.type === 'button' && n.props['aria-label']?.includes('喝水')).props.onClick();
  tree = render();
  find(tree, n => n.type === 'input' && n.props['aria-label'] === '当前进度值').props.onChange({ target: { value: '-5' } });
  tree = render();
  find(tree, n => n.type === 'button' && textContent(n).includes('保存')).props.onClick();
  tree = render();
  const alertNode = find(tree, n => n.props?.role === 'alert');
  assert.ok(alertNode, 'renders validation alert instead of failing silently');
  assert.match(textContent(alertNode), /非负数字|non-negative/i);
});

test('TodoPanel and CheckinBoard pause background intervals when document is hidden', () => {
  const todoSrc = readSrc('src/components/TodoPanel.tsx');
  const checkinSrc = readSrc('src/components/CheckinBoard.tsx');
  for (const src of [todoSrc, checkinSrc]) {
    assert.match(src, /document\.hidden/);
    assert.match(src, /visibilitychange/);
    assert.match(src, /clearInterval/);
  }
});
