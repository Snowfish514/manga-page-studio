/* V8 E2E test: named local textbox / character presets (save, persist across reload/new page, spawn, apply, update, import/delete) */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9350;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v8-'));

const chrome = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--remote-debugging-port=' + PORT,
  '--user-data-dir=' + profile,
  '--window-size=1440,960',
  URL
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function targets() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page' && t.url.indexOf('index.html') >= 0);
      if (page && page.webSocketDebuggerUrl) return page;
    } catch {}
    await sleep(200);
  }
  throw new Error('devtools not reachable');
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onopen = () => resolve({ send, ws });
    ws.onerror = e => reject(e);
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
      }
    };
    function send(method, params) {
      const mid = ++id;
      ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      return new Promise((res, rej) => pending.set(mid, { res, rej }));
    }
  });
}

async function evalJs(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
  });
  if (r.exceptionDetails) throw new Error('Runtime exception: ' + JSON.stringify(r.exceptionDetails, null, 2));
  return r.result.value;
}

(async () => {
  try {
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    // 1) Save character balloon preset via button & borderless monologue preset via Enter
    const saveRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      localStorage.removeItem(CUSTOM_PRESETS_KEY);
      customPresets = [];

      const b = makeBalloon(60, 70);
      b.shape = 'cloud'; b.fill = '#fff5f8'; b.stroke = '#d6336c'; b.strokeW = 0.7;
      b.color = '#7a1c42'; b.font = KAITI_FONT; b.size = 4.2; b.outlineW = 0.5; b.outlineColor = '#ffffff';
      b.w = 42; b.h = 30; b.tail = { x: 65, y: 112 };
      S.elements.push(b);
      setSingleSel({ kind: 'el', id: b.id });
      showTab('element');

      const nameInput = document.querySelector('#customPresetName');
      assert(!!nameInput, '#customPresetName input rendered');
      nameInput.value = '女主气泡';
      document.querySelector('[data-act="saveCustomPreset"]').click();
      assert(customPresets.length === 1 && customPresets[0].name === '女主气泡', 'saved 女主气泡');

      const t = makeText(120, 90);
      t.vertical = true; t.vDir = 'rtl'; t.backdrop = 'black'; t.backdropPad = 2.4;
      t.color = '#f0f4f8'; t.font = SFX_FONT; t.size = 4.8; t.bold = true; t.w = 24; t.h = 54;
      S.elements.push(t);
      setSingleSel({ kind: 'el', id: t.id });
      showTab('element');

      const nameInput2 = document.querySelector('#customPresetName');
      nameInput2.value = '反派独白';
      nameInput2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert(customPresets.length === 2 && customPresets[0].name === '反派独白', 'Enter saved 反派独白 at top');

      const stored = JSON.parse(localStorage.getItem(CUSTOM_PRESETS_KEY) || '[]');
      assert(stored.length === 2, 'persisted 2 presets in localStorage');
      return { names: customPresets.map(p => p.name) };
    })()`);

    // 2) Reload page (simulate opening on a brand new page/session) and verify presets remain & can be spawned
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(700);

    const spawnAndApplyRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(customPresets.length === 2, 'reloaded page restored 2 custom presets, got ' + customPresets.length);
      assert(S.elements.length === 0, 'fresh page starts with 0 elements');
      showTab('element');

      const hero = customPresets.find(p => p.name === '女主气泡');
      const villain = customPresets.find(p => p.name === '反派独白');
      assert(hero && villain, 'both presets found after reload');

      // Spawn 女主气泡 directly on the empty page via sidebar button
      const spawnBtn = document.querySelector('[data-act="spawnCustomPreset"][data-id="' + hero.id + '"]');
      assert(!!spawnBtn, 'spawn button visible on empty page');
      spawnBtn.click();
      assert(S.elements.length === 1, 'spawned 1 balloon');
      const spawned = S.elements[0];
      assert(spawned.type === 'balloon' && spawned.shape === 'cloud', 'spawned balloon shape cloud');
      assert(spawned.fill === '#fff5f8' && spawned.stroke === '#d6336c' && spawned.color === '#7a1c42', 'spawned colors preserved');
      assert(Math.abs(spawned.w - 42) < 0.05 && Math.abs(spawned.h - 30) < 0.05, 'spawned dimensions preserved');
      assert(!!spawned.tail, 'spawned balloon recreated tail');

      // Create another balloon with custom text and apply 反派独白 to it (text & x/y must stay!)
      const target = makeBalloon(45, 55);
      target.text = '台词保留测试';
      target.x = 31; target.y = 44;
      S.elements.push(target);
      setSingleSel({ kind: 'el', id: target.id });
      showTab('element');

      const applyBtn = document.querySelector('[data-act="applyCustomPreset"][data-id="' + villain.id + '"]');
      assert(!!applyBtn, 'apply button rendered when element selected');
      applyBtn.click();
      assert(target.type === 'text' && target.backdrop === 'black' && target.vDir === 'rtl', 'applied borderless black monologue style');
      assert(target.color === '#f0f4f8' && target.bold === true && !target.shape, 'cleared balloon shape on text preset');
      assert(target.text === '台词保留测试' && target.x === 31 && target.y === 44, 'preserved text and position');

      // Also spawn while a panel is selected (available on new pages with panel picked)
      selectPanel(panelAt(0, 0));
      const panelSpawnBtn = document.querySelector('[data-act="spawnCustomPreset"][data-id="' + hero.id + '"]');
      assert(!!panelSpawnBtn, 'custom preset list accessible while panel selected');

      // Updating existing preset by same name overwrites instead of duplicating
      setSingleSel({ kind: 'el', id: target.id });
      showTab('element');
      target.color = '#ffaa00';
      document.querySelector('#customPresetName').value = '反派独白';
      document.querySelector('[data-act="saveCustomPreset"]').click();
      assert(customPresets.length === 2, 'overwrite same name keeps count at 2');
      assert(customPresets.find(p => p.name === '反派独白').style.color === '#ffaa00', 'updated color saved');
      return { spawnedShape: spawned.shape, targetType: target.type, updatedColor: customPresets[0].style.color };
    })()`);

    // 3) Import JSON + XSS-safe name escape + Delete button
    const importDelRes = await evalJs(cdp, `(async () => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const payload = JSON.stringify([
        { name: '<旁白>测试', type: 'text', style: { font: KAITI_FONT, size: 3.6, color: '#223344', backdrop: 'glow' } }
      ]);
      importCustomPresets(new File([payload], 'presets.json', { type: 'application/json' }));
      await new Promise(r => setTimeout(r, 120));
      assert(customPresets.length === 3, 'imported preset added, count=' + customPresets.length);
      const imp = customPresets.find(p => p.name === '<旁白>测试');
      assert(!!imp && !document.querySelector('.cp-list 旁白'), 'imported name escaped cleanly');

      const delBtn = document.querySelector('[data-act="delCustomPreset"][data-id="' + imp.id + '"]');
      assert(!!delBtn, 'delete button present');
      delBtn.click();
      assert(customPresets.length === 2, 'deleted imported preset, count=' + customPresets.length);
      return { remaining: customPresets.map(p => p.name) };
    })()`);

    // 4) Narrow viewport check
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const nv = await evalJs(cdp, `(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, stageH: document.querySelector('#stage').clientHeight }))()`);
    if (nv.scrollW !== nv.innerW || nv.stageH <= 160) throw new Error('Narrow viewport overflow: ' + JSON.stringify(nv));

    console.log('ALL V8 TESTS PASSED:', JSON.stringify({ saveRes, spawnAndApplyRes, importDelRes, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V8 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
