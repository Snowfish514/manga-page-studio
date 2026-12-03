/* V6 E2E test: copy / cut / paste for text boxes, balloons, free frames, and grid panels */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9348;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v6-'));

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

async function keyCombo(cdp, key, code, keyCode, modifiers = 2) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  await sleep(40);
}

(async () => {
  try {
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    // 1) Copy & paste text box + balloon via Ctrl+C / Ctrl+V & sidebar buttons
    await evalJs(cdp, `(() => {
      const t = makeText(40, 40);
      t.text = '无框对白测试'; t.backdrop = 'glow'; t.outlineW = 0.6; t.color = '#d82020';
      S.elements.push(t);
      const b = makeBalloon(90, 80);
      b.text = '气泡台词'; b.tail = { x: 96, y: 112 };
      S.elements.push(b);
      sel = { kind: 'el', id: t.id };
      refreshAll();
    })()`);

    // Ensure focus is NOT on textarea before Ctrl+C / Ctrl+V
    await evalJs(cdp, `document.activeElement?.blur()`);
    await keyCombo(cdp, 'c', 'KeyC', 67, 2); // Ctrl+C
    await keyCombo(cdp, 'v', 'KeyV', 86, 2); // Ctrl+V (paste 1)
    await keyCombo(cdp, 'v', 'KeyV', 86, 2); // Ctrl+V (paste 2)

    const elRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(S.elements.length === 4, 'expected 4 elements, got ' + S.elements.length);
      const orig = S.elements[0], p1 = S.elements[2], p2 = S.elements[3];
      assert(p1.id !== orig.id && p2.id !== p1.id, 'unique ids');
      assert(p1.text === '无框对白测试' && p1.backdrop === 'glow' && p1.color === '#d82020', 'styles preserved');
      assert(Math.abs(p1.x - (orig.x + 6)) < 0.01 && Math.abs(p2.x - (orig.x + 12)) < 0.01, 'staggered paste offsets');
      undo();
      assert(S.elements.length === 3, 'undo reverts single paste');
      // Now test balloon copy/paste via sidebar buttons
      sel = { kind: 'el', id: S.elements[1].id };
      refreshAll();
      document.querySelector('[data-act="copySel"]').click();
      document.querySelector('[data-act="pasteSel"]').click();
      assert(S.elements.length === 4, 'balloon pasted');
      const bp = S.elements[3];
      assert(bp.type === 'balloon' && bp.tail && Math.abs(bp.tail.x - (S.elements[1].tail.x + 6)) < 0.01, 'balloon tail shifted');
      return { elCount: S.elements.length };
    })()`);

    // 2) Copy & paste regular grid panel (auto-converts to freeFrames) + undo back to grid
    await evalJs(cdp, `(() => {
      selectPanel(panelAt(0, 0));
      document.activeElement?.blur();
    })()`);
    await keyCombo(cdp, 'c', 'KeyC', 67, 2);
    await keyCombo(cdp, 'v', 'KeyV', 86, 2);
    const gridCopyRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(Array.isArray(S.freeFrames) && S.freeFrames.length === 4, 'grid converted (3) + pasted (1) = 4');
      const f0 = panelAt(-1, 0), f3 = panelAt(-1, 3);
      assert(Math.abs(f3.w - f0.w) < 0.01 && Math.abs(f3.h - f0.h) < 0.01, 'pasted grid panel keeps dimensions');
      assert(Math.abs(f3.x - (f0.x + 6)) < 0.01, 'pasted grid panel offset +6');
      undo();
      assert(!S.freeFrames, 'undo reverts to regular grid');
      return { restoredGrid: !S.freeFrames };
    })()`);

    // 3) Copy & cut & paste free frame with image + filter
    await evalJs(cdp, `(async () => {
      const c = document.createElement('canvas'); c.width = 300; c.height = 300;
      c.getContext('2d').fillRect(0, 0, 300, 300);
      const url = c.toDataURL();
      const im = new Image(); await new Promise(r => { im.onload = r; im.src = url; });
      imgCache.set('pimg', im); S.images.push({ id: 'pimg', name: 'p.png', url, w: 300, h: 300 });
      S.freeFrames = [{ points: [{x:20,y:20},{x:80,y:20},{x:80,y:70},{x:20,y:70}], imgId: 'pimg', filter: 'bw', tone: 'topDark' }];
      selectPanel(panelAt(-1, 0));
      refreshAll();
      document.activeElement?.blur();
    })()`);
    await keyCombo(cdp, 'c', 'KeyC', 67, 2);
    await keyCombo(cdp, 'v', 'KeyV', 86, 2);
    await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(S.freeFrames.length === 2, 'free frame pasted');
      const f1 = S.freeFrames[1];
      assert(f1.imgId === 'pimg' && f1.filter === 'bw' && f1.tone === 'topDark', 'image & filter & tone preserved');
    })()`);
    // Cut frame 1 and paste it back
    await keyCombo(cdp, 'x', 'KeyX', 88, 2);
    await evalJs(cdp, `(() => {
      if (S.freeFrames.length !== 1) throw new Error('Ctrl+X should delete cut frame');
    })()`);
    await keyCombo(cdp, 'v', 'KeyV', 86, 2);
    await evalJs(cdp, `(() => {
      if (S.freeFrames.length !== 2) throw new Error('Ctrl+V should restore cut frame');
    })()`);

    // 4) Verify Ctrl+C / Ctrl+V inside textarea does NOT duplicate canvas element
    const inputGuardRes = await evalJs(cdp, `(() => {
      sel = { kind: 'el', id: S.elements[0].id };
      showTab('element');
      const ta = document.querySelector('#tabBody textarea[data-k="text"]');
      ta.focus();
      return S.elements.length;
    })()`);
    await keyCombo(cdp, 'v', 'KeyV', 86, 2);
    await evalJs(cdp, `(() => {
      if (S.elements.length !== ${inputGuardRes}) throw new Error('Ctrl+V in textarea must not paste canvas elements');
    })()`);

    // 5) Narrow viewport 480x820 check
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const nv = await evalJs(cdp, `(() => ({
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
      stageH: document.querySelector('#stage').clientHeight
    }))()`);
    if (nv.scrollW !== nv.innerW || nv.stageH <= 160) {
      throw new Error('Narrow viewport overflow: ' + JSON.stringify(nv));
    }

    console.log('ALL V6 TESTS PASSED:', JSON.stringify({ elRes, gridCopyRes, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V6 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
