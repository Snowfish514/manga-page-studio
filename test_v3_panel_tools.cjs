/* V3 E2E test: panel resolution, simplified ratios, edge dragging, and auto-fit */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9345;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v3-'));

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

async function dragPage(cdp, x0, y0, x1, y1, steps = 8) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: `(([a,b,c,d]) => {
      const rect = canvas.getBoundingClientRect();
      return {
        sx: rect.left + view.ox + a * view.zoom,
        sy: rect.top + view.oy + b * view.zoom,
        ex: rect.left + view.ox + c * view.zoom,
        ey: rect.top + view.oy + d * view.zoom
      };
    })([${x0},${y0},${x1},${y1}])`,
    returnByValue: true
  });
  const { sx, sy, ex, ey } = r.result.value;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1 });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved', x: sx + (ex - sx) * t, y: sy + (ey - sy) * t, button: 'left'
    });
    await sleep(12);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ex, y: ey, button: 'left', clickCount: 1 });
  await sleep(60);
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

    // 1) Test concrete pixel resolution & undo back to grid
    const res1 = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      selectPanel(panelAt(0, 0));
      document.querySelector('#panelPxW').value = '1024';
      document.querySelector('#panelPxH').value = '768';
      document.querySelector('[data-act="applyPanelPx"]').click();
      assert(Array.isArray(S.freeFrames), 'concrete px converts to freeFrames');
      const info = panelPixelInfo(selectedPanel());
      assert(Math.abs(info.pxW - 1024) <= 1 && Math.abs(info.pxH - 768) <= 1, 'pixel info matches 1024x768, got ' + info.pxW + 'x' + info.pxH);
      assert(info.ratio.label === '4:3', 'simplified ratio 4:3, got ' + info.ratio.label);
      undo();
      assert(!S.freeFrames, 'undo restores regular grid');
      return { pxW: info.pxW, pxH: info.pxH, ratio: info.ratio.label };
    })()`);

    // 2) Test simplified ratio in regular grid mode (keeps grid)
    const res2 = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      selectPanel(panelAt(0, 0));
      document.querySelector('#panelRatioW').value = '16';
      document.querySelector('#panelRatioH').value = '9';
      document.querySelector('[data-act="applyPanelRatio"]').click();
      assert(!S.freeFrames, '16:9 on row0 keeps regular grid');
      const p = selectedPanel();
      const ar = p.w / p.h;
      assert(Math.abs(ar - 16 / 9) < 0.015, 'grid row0 ratio matches 16:9, got ' + ar.toFixed(3));
      return { gridAr: +ar.toFixed(3) };
    })()`);

    // 3) Drag grid row divider and col divider with real mouse events
    const gridCoords = await evalJs(cdp, `(() => {
      const ps = computePanels();
      const r0 = ps.find(q => q.r === 0);
      const r1c0 = ps.find(q => q.r === 1 && q.c === 0);
      const r1c1 = ps.find(q => q.r === 1 && q.c === 1);
      return {
        rowMidX: r0.x + r0.w / 2,
        rowMidY: (r0.y + r0.h + r1c0.y) / 2,
        h0: r0.h, h1: r1c0.h,
        colMidX: (r1c0.x + r1c0.w + r1c1.x) / 2,
        colMidY: r1c0.y + r1c0.h / 2,
        w0: r1c0.w, w1: r1c1.w
      };
    })()`);

    await dragPage(cdp, gridCoords.rowMidX, gridCoords.rowMidY, gridCoords.rowMidX, gridCoords.rowMidY + 20);
    await dragPage(cdp, gridCoords.colMidX, gridCoords.colMidY, gridCoords.colMidX + 15, gridCoords.colMidY);

    const gridAfter = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const ps = computePanels();
      const r0 = ps.find(q => q.r === 0);
      const r1c0 = ps.find(q => q.r === 1 && q.c === 0);
      const r1c1 = ps.find(q => q.r === 1 && q.c === 1);
      assert(r0.h > ${gridCoords.h0} + 15 && r1c0.h < ${gridCoords.h1} - 15, 'row divider drag changed row heights');
      assert(Math.abs((r0.h + r1c0.h) - (${gridCoords.h0} + ${gridCoords.h1})) < 0.2, 'total row height conserved');
      assert(r1c0.w > ${gridCoords.w0} + 10 && r1c1.w < ${gridCoords.w1} - 10, 'col divider drag changed col widths');
      assert(Math.abs((r1c0.w + r1c1.w) - (${gridCoords.w0} + ${gridCoords.w1})) < 0.2, 'total col width conserved');
      return { h0: +r0.h.toFixed(2), h1: +r1c0.h.toFixed(2), w0: +r1c0.w.toFixed(2), w1: +r1c1.w.toFixed(2) };
    })()`);

    // 4) Test one-click adaptive fill in grid mode & single-panel fitPanelToImage
    const fitRes = await evalJs(cdp, `(async () => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      function mkArt(w, h, color) {
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, w, h);
        x.strokeStyle = '#111'; x.lineWidth = 24; x.strokeRect(12, 12, w - 24, h - 24);
        return c.toDataURL();
      }
      async function addArt(id, w, h, color) {
        const url = mkArt(w, h, color);
        const im = new Image(); await new Promise(r => { im.onload = r; im.src = url; });
        imgCache.set(id, im); S.images.push({ id, name: id + '.png', url, w, h });
      }
      await addArt('a1', 1600, 900, '#4e79a7');
      await addArt('a2', 900, 1200, '#f28e2b');
      await addArt('a3', 1000, 1000, '#59a14f');
      // Add intentional pan/zoom offset so autoFitAll resets it
      S.rows[0].cells[0].ox = 18; S.rows[0].cells[0].zoom = 1.6;
      document.querySelector('[data-act="autoFitAll"]').click();
      const ps = computePanels();
      assert(ps.every(q => q.cell.imgId && q.cell.fit === 'cover' && q.cell.zoom === 1 && q.cell.ox === 0 && q.cell.oy === 0), 'autoFitAll filled & centered all panels');
      assert(Math.abs(S.rows[1].cells[0].w / S.rows[1].cells[1].w - (1000/1000) / (900/1200)) < 0.01, 'autoFitAll weighted row1 cells by image aspect');
      const maxCrop = Math.max(...ps.map(q => panelStats(q).crop));

      selectPanel(panelAt(1, 0));
      document.querySelector('[data-act="fitPanelToImg"]').click();
      const crop1 = panelStats(selectedPanel()).crop;
      assert(crop1 === 0, 'fitPanelToImg yields 0% crop, got ' + crop1);
      return { maxCrop, crop1 };
    })()`);

    // 5) Free frame edge drag vs vertex drag + simplified ratio preset
    await evalJs(cdp, `(() => {
      S.freeFrames = [
        { points: [{x:20,y:20},{x:100,y:20},{x:100,y:90},{x:20,y:90}], imgId: 'a1', fit: 'cover' },
        { points: [{x:20,y:98},{x:162,y:98},{x:162,y:236},{x:20,y:236}], imgId: 'a2', fit: 'cover' }
      ];
      setTool('select');
      selectPanel(panelAt(-1, 0));
    })()`);
    // Drag right edge (x=100, y=55) to (x=122, y=55)
    await dragPage(cdp, 100, 55, 122, 55);
    const freeEdgeRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const pts = S.freeFrames[0].points;
      assert(Math.abs(pts[1].x - 122) < 1.5 && Math.abs(pts[2].x - 122) < 1.5, 'right edge moved to ~122');
      assert(Math.abs(pts[0].x - 20) < 0.1 && Math.abs(pts[3].x - 20) < 0.1, 'left edge untouched');
      // Switch to frame tool and drag top-left vertex (20, 20) -> (28, 28)
      setTool('frame');
      return { rightX: +pts[1].x.toFixed(1) };
    })()`);
    await dragPage(cdp, 20, 20, 28, 28);
    await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const pts = S.freeFrames[0].points;
      assert(pts[0].x > 25 && pts[0].y > 25 && Math.abs(pts[3].x - 20) < 0.1, 'vertex drag still moves single corner only');
      setTool('select');
      selectPanel(panelAt(-1, 0));
      document.querySelector('[data-act="panelRatioPreset"][data-v="16:9"]').click();
      const p = selectedPanel();
      assert(Math.abs(p.w / p.h - 16 / 9) < 0.015, 'free frame 16:9 preset works');
    })()`);

    // Screenshot for visual inspection of panel resolution card + edge midpoint handles
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(__dirname, '_v3_ui_preview.png'), Buffer.from(shot.data, 'base64'));

    // 6) Narrow viewport 480x820 check with resolution card open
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

    console.log('ALL V3 TESTS PASSED:', JSON.stringify({ res1, res2, gridAfter, fitRes, freeEdgeRes, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V3 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
