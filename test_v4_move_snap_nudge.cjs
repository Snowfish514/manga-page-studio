/* V4 E2E test: free-frame move in select mode, Shift axis lock, PPT ratio snap lines & toggle, arrow key nudge */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9346;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v4-'));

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

async function dragPage(cdp, x0, y0, x1, y1, opts = {}) {
  const { steps = 8, modifiers = 0, release = true } = opts;
  const { sx, sy, ex, ey } = await evalJs(cdp, `(([a,b,c,d]) => {
    const rect = canvas.getBoundingClientRect();
    return {
      sx: rect.left + view.ox + a * view.zoom,
      sy: rect.top + view.oy + b * view.zoom,
      ex: rect.left + view.ox + c * view.zoom,
      ey: rect.top + view.oy + d * view.zoom
    };
  })([${x0},${y0},${x1},${y1}])`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy, modifiers });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1, modifiers });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: sx + (ex - sx) * t, y: sy + (ey - sy) * t, button: 'left', modifiers
    });
    await sleep(12);
  }
  if (release) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', clickCount: 1, modifiers });
    await sleep(60);
  }
  return { ex, ey, modifiers };
}

async function keyPress(cdp, key, code, keyCode, modifiers = 0) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers });
  await sleep(30);
}

(async () => {
  try {
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    // 1) Free frame move in select mode (empty + with image) & panImgMode toggle
    await evalJs(cdp, `(async () => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 400;
      const x = c.getContext('2d'); x.fillStyle = '#4e79a7'; x.fillRect(0, 0, 400, 400);
      const url = c.toDataURL();
      const im = new Image(); await new Promise(r => { im.onload = r; im.src = url; });
      imgCache.set('img1', im); S.images.push({ id: 'img1', name: 'img1.png', url, w: 400, h: 400 });
      S.freeFrames = [
        { points: [{x:20,y:20},{x:80,y:20},{x:80,y:70},{x:20,y:70}], imgId: 'img1', fit: 'cover' },
        { points: [{x:20,y:130},{x:80,y:130},{x:80,y:180},{x:20,y:180}] }
      ];
      setTool('select');
      refreshAll();
    })()`);

    // Drag image-filled frame 0 in default select mode
    await dragPage(cdp, 50, 45, 70, 55);
    const moveRes1 = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const f0 = panelAt(-1, 0);
      assert(Math.abs(f0.x - 40) < 0.8 && Math.abs(f0.y - 30) < 0.8, 'select mode moved filled free frame to (40,30), got (' + f0.x + ',' + f0.y + ')');
      assert(!f0.cell.ox, 'did not pan image ox');
      return { x: +f0.x.toFixed(2), y: +f0.y.toFixed(2) };
    })()`);

    // Drag empty frame 1 in select mode
    await dragPage(cdp, 50, 155, 65, 165);
    await evalJs(cdp, `(() => {
      const f1 = panelAt(-1, 1);
      if (Math.abs(f1.x - 35) >= 0.8 || Math.abs(f1.y - 140) >= 0.8) throw new Error('empty frame move failed');
    })()`);

    // Enable panImgMode -> dragging frame 0 pans image ox instead of moving frame
    await evalJs(cdp, `(() => {
      selectPanel(panelAt(-1, 0));
      document.querySelector('[data-act="togglePanImg"]').click();
    })()`);
    await dragPage(cdp, 70, 55, 82, 59);
    const panRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const f0 = panelAt(-1, 0);
      assert(Math.abs(f0.x - 40) < 0.5, 'panImgMode keeps frame stationary');
      assert(Math.abs(f0.cell.ox - 12) < 0.8, 'panImgMode shifts ox by ~12, got ' + f0.cell.ox);
      document.querySelector('[data-act="togglePanImg"]').click();
      return { ox: +f0.cell.ox.toFixed(2) };
    })()`);

    // 2) Shift axis lock (modifiers: 8) on vertex, edge, and frame move
    await dragPage(cdp, 40, 30, 64, 37, { modifiers: 8 }); // Shift vertex (40,30) -> horizontal lock
    const shiftVert = await evalJs(cdp, `(() => {
      const pt = S.freeFrames[0].points[0];
      if (Math.abs(pt.y - 30) > 0.01 || Math.abs(pt.x - 64) > 1.5) throw new Error('Shift vertex lock failed: ' + JSON.stringify(pt));
      return { x: +pt.x.toFixed(2), y: +pt.y.toFixed(2) };
    })()`);

    // Shift edge drag on right edge (100, 55) with (+6, +22) -> wait right edge is at x=100, y=30..80 -> midpoint (100, 55)
    await dragPage(cdp, 100, 55, 106, 81, { modifiers: 8 });
    const shiftEdge = await evalJs(cdp, `(() => {
      const p1 = S.freeFrames[0].points[1];
      if (Math.abs(p1.x - 100) > 0.01 || Math.abs(p1.y - 46) > 4) {
        // Wait: (106-100=6, 81-55=26) -> axis='y', dy=26 -> p1.y = 30+26=56, p1.x stays 100!
        if (Math.abs(p1.x - 100) > 0.01 || Math.abs(p1.y - 56) > 1.5) throw new Error('Shift edge lock failed: ' + JSON.stringify(p1));
      }
      return { x: +p1.x.toFixed(2), y: +p1.y.toFixed(2) };
    })()`);

    // Restore clean rectangle and test Shift whole-frame move (+22, +6)
    await evalJs(cdp, `(() => {
      S.freeFrames[0].points = [{x:20,y:20},{x:80,y:20},{x:80,y:70},{x:20,y:70}];
      selectPanel(panelAt(-1, 0));
      refreshAll();
    })()`);
    await dragPage(cdp, 50, 45, 72, 51, { modifiers: 8 });
    const shiftMove = await evalJs(cdp, `(() => {
      const f0 = panelAt(-1, 0);
      if (Math.abs(f0.y - 20) > 0.01 || Math.abs(f0.x - 42) > 1.5) throw new Error('Shift frame move failed: ' + f0.x + ',' + f0.y);
      return { x: +f0.x.toFixed(2), y: +f0.y.toFixed(2) };
    })()`);

    // 3) PPT ratio snap lines + toggle + screenshot
    // Page is 182x257, margins=12 -> safe zone x: 12..170 (center=91), y: 12..245 (center=128.5)
    // f0 is w=60, h=50 at (42,20), center at (72,45). Drag center from (72,45) to (90.2, 127.8) -> should snap to (91, 128.5)!
    const held = await dragPage(cdp, 72, 45, 90.2, 127.8, { release: false });
    await sleep(60);
    const snapCheck = await evalJs(cdp, `(() => {
      const f0 = panelAt(-1, 0);
      const cx = f0.x + f0.w / 2, cy = f0.y + f0.h / 2;
      const hasX = snapLines.some(s => s.axis === 'x' && s.kind === 'ratio' && s.label === '50%');
      const hasY = snapLines.some(s => s.axis === 'y' && s.kind === 'ratio' && s.label === '50%');
      if (!hasX || !hasY || Math.abs(cx - 91) > 0.1 || Math.abs(cy - 128.5) > 0.1) {
        throw new Error('PPT 50% snap failed: cx=' + cx + ' cy=' + cy + ' lines=' + JSON.stringify(snapLines));
      }
      return { cx: +cx.toFixed(2), cy: +cy.toFixed(2), snapLines };
    })()`);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, '_v4_snap_preview.png'), Buffer.from(shot.data, 'base64'));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: held.ex, y: held.ey, button: 'left', clickCount: 1 });
    await sleep(60);

    // Turn off #btnSnapToggle and verify no snapping
    await evalJs(cdp, `document.querySelector('#btnSnapToggle').click()`);
    const heldOff = await dragPage(cdp, 91, 128.5, 90.0, 127.4, { release: false });
    await sleep(60);
    await evalJs(cdp, `(() => {
      if (snapLines.length !== 0) throw new Error('snapLines should be empty when snap disabled');
      const f0 = panelAt(-1, 0);
      const cx = f0.x + f0.w / 2;
      if (Math.abs(cx - 91) < 0.2) throw new Error('should not snap to 91 when disabled, got ' + cx);
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: heldOff.ex, y: heldOff.ey, button: 'left', clickCount: 1 });
    await sleep(60);
    await evalJs(cdp, `document.querySelector('#btnSnapToggle').click()`);

    // 4) Arrow key nudge + step sizes + undo grouping
    await evalJs(cdp, `(() => {
      S.freeFrames[0].points = [{x:30,y:40},{x:90,y:40},{x:90,y:90},{x:30,y:90}];
      selectPanel(panelAt(-1, 0));
      refreshAll();
    })()`);
    await keyPress(cdp, 'ArrowRight', 'ArrowRight', 39, 0);      // +0.5 x
    await keyPress(cdp, 'ArrowDown', 'ArrowDown', 40, 8);        // Shift: +5 y
    await keyPress(cdp, 'ArrowLeft', 'ArrowLeft', 37, 1);        // Alt: -0.1 x
    const nudgeFrameRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const f0 = panelAt(-1, 0);
      assert(Math.abs(f0.x - 30.4) < 0.01 && Math.abs(f0.y - 45.0) < 0.01, 'frame nudge expected (30.4,45), got ' + f0.x + ',' + f0.y);
      undo();
      const fBack = panelAt(-1, 0);
      assert(Math.abs(fBack.x - 30) < 0.01 && Math.abs(fBack.y - 40) < 0.01, 'single undo reverts whole nudge burst');
      return { x: +f0.x.toFixed(2), y: +f0.y.toFixed(2) };
    })()`);

    // Balloon nudge (including tail)
    await evalJs(cdp, `(() => {
      const b = makeBalloon(60, 60); b.tail = { x: 70, y: 95 };
      S.elements.push(b); sel = { kind: 'el', id: b.id }; refreshAll();
    })()`);
    await keyPress(cdp, 'ArrowRight', 'ArrowRight', 39, 8); // Shift: +5 x
    const nudgeElRes = await evalJs(cdp, `(() => {
      const el = getSelEl();
      if (Math.abs(el.x - 48) > 0.01 || Math.abs(el.tail.x - 75) > 0.01) throw new Error('el nudge failed');
      return { x: el.x, tailX: el.tail.x };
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

    console.log('ALL V4 TESTS PASSED:', JSON.stringify({ moveRes1, panRes, shiftVert, shiftEdge, shiftMove, snapCheck, nudgeFrameRes, nudgeElRes, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V4 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
