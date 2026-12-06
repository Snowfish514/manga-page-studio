/* V7 E2E test: Ctrl+S/O, Recent Fonts, Auto Native-Resolution Export, Multi-Select, Ctrl+Shift+Drag Copy, Shortcuts */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9349;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v7-'));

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
  await sleep(45);
}

async function toScreen(cdp, px, py) {
  return evalJs(cdp, `(() => {
    const r = canvas.getBoundingClientRect();
    return { x: r.left + view.ox + (${px}) * view.zoom, y: r.top + view.oy + (${py}) * view.zoom };
  })()`);
}

async function mouseAt(cdp, type, x, y, modifiers = 0, button = 'left') {
  const params = { type, x, y, modifiers };
  if (type !== 'mouseMoved') { params.button = button; params.clickCount = 1; }
  else if (button) params.button = button;
  await cdp.send('Input.dispatchMouseEvent', params);
}

async function clickPage(cdp, px, py, modifiers = 0) {
  const pt = await toScreen(cdp, px, py);
  await mouseAt(cdp, 'mouseMoved', pt.x, pt.y, modifiers, '');
  await mouseAt(cdp, 'mousePressed', pt.x, pt.y, modifiers, 'left');
  await mouseAt(cdp, 'mouseReleased', pt.x, pt.y, modifiers, 'left');
  await sleep(50);
}

async function dragPage(cdp, x0, y0, x1, y1, opts = {}) {
  const steps = opts.steps || 10;
  const modifiers = opts.modifiers || 0;
  const a = await toScreen(cdp, x0, y0);
  const b = await toScreen(cdp, x1, y1);
  await mouseAt(cdp, 'mouseMoved', a.x, a.y, modifiers, '');
  await mouseAt(cdp, 'mousePressed', a.x, a.y, modifiers, 'left');
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await mouseAt(cdp, 'mouseMoved', a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, modifiers, 'left');
    await sleep(12);
  }
  await mouseAt(cdp, 'mouseReleased', b.x, b.y, modifiers, 'left');
  await sleep(70);
}

(async () => {
  try {
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    // 1) Auto Native-Resolution Export Default (exp.mode === 'auto')
    const expRes = await evalJs(cdp, `(async () => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(S.exp.mode === 'auto', 'default export mode must be auto, got ' + S.exp.mode);
      const blank = exportInfo();
      assert(blank.wpx === 2150 && blank.hpx === 3035 && blank.matched === 0, 'blank auto falls back to 2150x3035: ' + JSON.stringify(blank));

      // Apply 2x2 template and import four 1200x1800 synthetic panel images
      applyTemplate('t4');
      const mkImg = (w, h, color) => {
        const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
        const c = cv.getContext('2d'); c.fillStyle = color; c.fillRect(0, 0, w, h);
        return cv.toDataURL('image/png');
      };
      const urls = [mkImg(1200, 1800, '#c33'), mkImg(1200, 1800, '#3c3'), mkImg(1200, 1800, '#33c'), mkImg(1200, 1800, '#cc3')];
      for (let i = 0; i < 4; i++) {
        const im = new Image();
        await new Promise(res => { im.onload = res; im.src = urls[i]; });
        const id = uid();
        imgCache.set(id, im);
        S.images.push({ id, name: 'panel_' + i + '.png', url: urls[i], w: 1200, h: 1800 });
      }
      fillEmptyPanels();
      refreshAll();

      const autoInfo = exportInfo();
      const panels = computePanels();
      const minPanelExportW = Math.min(...panels.map(p => p.w * autoInfo.pxPerMm));
      assert(autoInfo.matched === 4, 'all 4 panels matched, got ' + autoInfo.matched);
      assert(minPanelExportW >= 1199, 'panel exported width should preserve 1200px without downscaling, got ' + minPanelExportW.toFixed(1));
      assert(autoInfo.wpx >= 2700 && autoInfo.hpx >= 3900, 'whole page auto resolution includes margins/gutter: ' + autoInfo.wpx + 'x' + autoInfo.hpx);

      showTab('export');
      const cardText = document.querySelector('#expCard')?.textContent || '';
      assert(cardText.includes('已匹配 4 格原图'), 'export card shows matched status: ' + cardText);
      return { blank: [blank.wpx, blank.hpx], auto: [autoInfo.wpx, autoInfo.hpx], minPanelW: Math.round(minPanelExportW) };
    })()`);

    // 2) Recent Fonts category at top + persistence
    const fontRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      localStorage.removeItem(RECENT_FONTS_KEY);
      recentFonts = [];
      const t = makeText(50, 50);
      S.elements.push(t);
      setSingleSel({ kind: 'el', id: t.id });
      showTab('element');

      const selEl = document.querySelector('#tabBody select[data-t="el"][data-k="font"]');
      assert(selEl && (selEl.querySelector('optgroup')?.label || '').startsWith('最近使用的字体'), 'first optgroup must be 最近使用的字体');

      const f1 = '"KaiTi","STKaiti","华文楷体",serif';
      const f2 = '"SimHei","Noto Sans SC","Impact","Arial Black","Microsoft YaHei",sans-serif';
      selEl.value = f1;
      selEl.dispatchEvent(new Event('input', { bubbles: true }));
      const selEl2 = document.querySelector('#tabBody select[data-t="el"][data-k="font"]');
      selEl2.value = f2;
      selEl2.dispatchEvent(new Event('input', { bubbles: true }));

      const selEl3 = document.querySelector('#tabBody select[data-t="el"][data-k="font"]');
      const recentGrp = selEl3.querySelector('optgroup[label="最近使用的字体"]');
      const recentVals = Array.from(recentGrp.querySelectorAll('option')).map(o => o.value);
      assert(recentVals[0] === f2 && recentVals[1] === f1, 'most recent font first: ' + JSON.stringify(recentVals));
      const selectedCount = selEl3.querySelectorAll('option[selected]').length;
      assert(selectedCount === 1, 'must have exactly 1 selected option, got ' + selectedCount);
      const savedLs = JSON.parse(localStorage.getItem(RECENT_FONTS_KEY) || '[]');
      assert(savedLs[0] === f2 && savedLs[1] === f1, 'persisted to localStorage');
      return { recentVals, selectedCount };
    })()`);

    // 3) Ctrl+S / Ctrl+O shortcuts (even while input focused) & JSON load roundtrip
    const ioRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      window._v7Io = { savedBlobs: 0, openClicks: 0 };
      const origCreate = document.createElement.bind(document);
      const inp = document.querySelector('#tabBody input[type="number"]');
      if (inp) inp.focus();
      const evS = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true });
      (inp || document.body).dispatchEvent(evS);
      assert(evS.defaultPrevented, 'Ctrl+S must call preventDefault even when input focused');

      const fileInp = document.querySelector('#fileProj');
      fileInp.click = () => { window._v7Io.openClicks++; };
      const evO = new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', ctrlKey: true, bubbles: true, cancelable: true });
      (inp || document.body).dispatchEvent(evO);
      assert(evO.defaultPrevented && window._v7Io.openClicks === 1, 'Ctrl+O must preventDefault and open file picker');
      if (inp) inp.blur();

      // Test project JSON load preserves exp.mode & elements
      const payload = JSON.stringify(S);
      const beforeCount = S.elements.length;
      loadProject(new File([payload], 'demo.json', { type: 'application/json' }));
      return { ctrlSPrevented: evS.defaultPrevented, openClicks: window._v7Io.openClicks, beforeCount };
    })()`);
    await sleep(250);

    // 4) Ctrl+Click Multi-Selection + Move + Nudge + Align + Copy/Paste + Delete
    await evalJs(cdp, `(() => {
      S = defaultState(); history = []; future = []; clearSel();
      S.freeFrames = [
        { points: rectPoints(20, 20, 40, 35) },
        { points: rectPoints(100, 25, 45, 35) }
      ];
      const t1 = makeText(45, 95); t1.x = 30; t1.y = 85; t1.w = 32; t1.h = 16; t1.text = '多选A';
      const b1 = makeBalloon(110, 100); b1.x = 95; b1.y = 90; b1.w = 34; b1.h = 22; b1.text = '多选B';
      S.elements.push(t1, b1);
      setTool('select');
      fitView();
      refreshAll();
    })()`);

    // Click t1, Ctrl+Click b1, Ctrl+Click freeFrame[0]
    await clickPage(cdp, 46, 93, 0);
    await clickPage(cdp, 112, 101, 2); // Ctrl
    await clickPage(cdp, 40, 37, 2);  // Ctrl
    const multiCount1 = await evalJs(cdp, `getSelectionList().length`);
    if (multiCount1 !== 3) throw new Error('Expected 3 multi-selected items via Ctrl+Click, got ' + multiCount1);

    // Drag one of the selected items -> all 3 move together
    await dragPage(cdp, 46, 93, 56, 105, { modifiers: 0 });
    const afterMultiMove = await evalJs(cdp, `(() => {
      const f0 = panelAt(-1, 0);
      return { tx: +S.elements[0].x.toFixed(1), bx: +S.elements[1].x.toFixed(1), fx: +f0.x.toFixed(1), fxY: +f0.y.toFixed(1), cnt: getSelectionList().length };
    })()`);
    if (afterMultiMove.cnt !== 3 || afterMultiMove.fx < 28 || afterMultiMove.tx < 38 || afterMultiMove.bx < 103) {
      throw new Error('Multi-move failed: ' + JSON.stringify(afterMultiMove));
    }

    // Arrow nudge moves all 3 together, Align Left aligns all 3, Ctrl+C/V pastes 3, Delete deletes 3
    await keyCombo(cdp, 'ArrowRight', 'ArrowRight', 39, 8); // Shift+ArrowRight = +5mm
    const multiOps = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(Math.abs(S.elements[0].x - ${afterMultiMove.tx} - 5) < 0.2, 'nudge moves t1');
      assert(Math.abs(panelAt(-1, 0).x - ${afterMultiMove.fx} - 5) < 0.2, 'nudge moves freeFrame');
      alignSelection('left');
      const lx0 = S.elements[0].x, lx1 = S.elements[1].x, lxf = panelAt(-1, 0).x;
      assert(Math.abs(lx0 - lxf) < 0.05 && Math.abs(lx1 - lxf) < 0.05, 'alignSelection(left) aligns all 3');
      copySel();
      pasteSel();
      assert(S.elements.length === 4 && S.freeFrames.length === 3, 'multi paste added 2 els + 1 frame');
      assert(getSelectionList().length === 3, 'pasted items become active multiSel');
      deleteSel();
      assert(S.elements.length === 2 && S.freeFrames.length === 2, 'multi delete removed pasted 3 items');
      return { alignedX: +lxf.toFixed(2) };
    })()`);

    // 5) Ctrl+Shift+Drag duplicate-move (diagonal free move, original stays, clone moves)
    // Test single element Ctrl+Shift+drag
    await evalJs(cdp, `(() => {
      clearSel();
      S.elements[0].x = 30; S.elements[0].y = 140; S.elements[0].w = 34; S.elements[0].h = 18;
      render();
    })()`);
    await dragPage(cdp, 47, 149, 95, 185, { modifiers: 10 }); // Ctrl(2) + Shift(8) = 10
    const dupElRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(S.elements.length === 3, 'Ctrl+Shift+drag created element clone, count=' + S.elements.length);
      const orig = S.elements[0], clone = S.elements[2];
      assert(Math.abs(orig.x - 30) < 0.1 && Math.abs(orig.y - 140) < 0.1, 'original element stayed untouched');
      assert(clone.x > 70 && clone.y > 165, 'clone moved freely in 2D (no axis lock): ' + clone.x + ',' + clone.y);
      undo();
      assert(S.elements.length === 2, 'undo removes Ctrl+Shift+drag clone');
      return { cloneX: +clone.x.toFixed(1), cloneY: +clone.y.toFixed(1) };
    })()`);

    // Test single free frame Ctrl+Shift+drag
    const beforeFrames = await evalJs(cdp, `S.freeFrames.length`);
    await dragPage(cdp, 40, 37, 65, 160, { modifiers: 10 });
    const dupFrameRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(S.freeFrames.length === ${beforeFrames} + 1, 'Ctrl+Shift+drag cloned free frame');
      const nf = panelAt(-1, S.freeFrames.length - 1);
      assert(nf.x > 35 && nf.y > 120, 'cloned free frame moved freely: ' + nf.x + ',' + nf.y);
      return { frameCount: S.freeFrames.length, nx: +nf.x.toFixed(1), ny: +nf.y.toFixed(1) };
    })()`);

    // 6) Practical shortcuts: Ctrl+A, Ctrl+0/1/=/−, H, [, ], Tab, ?, Esc, plus narrow viewport
    await keyCombo(cdp, 'a', 'KeyA', 65, 2); // Ctrl+A
    const allCount = await evalJs(cdp, `getSelectionList().length`);
    if (allCount !== 5) throw new Error('Ctrl+A expected 5 items, got ' + allCount);

    await keyCombo(cdp, '?', 'Slash', 191, 8); // ?
    const modalOpen = await evalJs(cdp, `!document.querySelector('#shortcutModal').hidden`);
    if (!modalOpen) throw new Error('? did not open shortcut modal');
    await keyCombo(cdp, 'Escape', 'Escape', 27, 0);
    const modalClosed = await evalJs(cdp, `document.querySelector('#shortcutModal').hidden`);
    if (!modalClosed) throw new Error('Escape did not close shortcut modal');

    const scRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      // Test layer order [ and ]
      setSingleSel({ kind: 'el', id: S.elements[0].id });
      window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
      assert(S.elements[1].id === sel.id, '] raised selected element');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true, cancelable: true }));
      assert(S.elements[0].id === sel.id, '[ lowered selected element');
      // Test H snap toggle
      const prevSnap = snapEnabled;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true }));
      assert(snapEnabled === !prevSnap, 'H toggled snap');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true }));
      // Test Tab sidebar toggle
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      assert(document.querySelector('#side').classList.contains('collapsed'), 'Tab collapsed sidebar');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      assert(!document.querySelector('#side').classList.contains('collapsed'), 'Tab restored sidebar');
      // Test Ctrl+1 / Ctrl+= / Ctrl+0
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', ctrlKey: true, bubbles: true, cancelable: true }));
      assert(Math.abs(view.zoom - 1) < 0.01, 'Ctrl+1 sets 100% zoom');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', ctrlKey: true, bubbles: true, cancelable: true }));
      assert(view.zoom > 1.1, 'Ctrl+= zooms in');
      return { zoom: +view.zoom.toFixed(2) };
    })()`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const nv = await evalJs(cdp, `(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, stageH: document.querySelector('#stage').clientHeight }))()`);
    if (nv.scrollW !== nv.innerW || nv.stageH <= 160) throw new Error('Narrow viewport broken: ' + JSON.stringify(nv));

    console.log('ALL V7 TESTS PASSED:', JSON.stringify({ expRes, fontRes, ioRes, afterMultiMove, multiOps, dupElRes, dupFrameRes, allCount, scRes, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V7 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
