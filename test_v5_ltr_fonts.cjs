/* V5 E2E test: vertical LTR default + toggle, 43-font catalog, and cloud font rendering */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9347;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v5-'));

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

    // 1) Verify vertical LTR default & RTL toggle by pixel inspection
    const dirRes = await evalJs(cdp, `(() => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      function sampleColHalves(vDir) {
        const c = document.createElement('canvas'); c.width = 240; c.height = 160;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 240, 160);
        const el = makeText(20, 20);
        el.x = 20; el.y = 20; el.w = 200; el.h = 120;
        el.vertical = true; el.size = 44; el.lineHeight = 1.6;
        el.text = '一\\n二二'; // col 1 has 1 char ('一'), col 2 has 2 chars ('二二')
        if (vDir) el.vDir = vDir;
        drawElement(ctx, el);
        const countInk = (x0, x1) => {
          const d = ctx.getImageData(x0, 0, x1 - x0, 160).data;
          let n = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i] < 200) n++;
          return n;
        };
        return { left: countInk(0, 120), right: countInk(120, 240) };
      }
      const ltr = sampleColHalves();
      assert(ltr.right > ltr.left * 1.4, 'default vertical must put col 1 on left and col 2 (heavier) on right: ' + JSON.stringify(ltr));
      const rtl = sampleColHalves('rtl');
      assert(rtl.left > rtl.right * 1.4, 'rtl toggle must put col 2 (heavier) on left: ' + JSON.stringify(rtl));

      // Verify sidebar vDir button toggles el.vDir
      const t = makeText(40, 40); t.vertical = true;
      S.elements.push(t); sel = { kind: 'el', id: t.id }; showTab('element');
      const btn = document.querySelector('[data-act="vDir"]');
      assert(btn && btn.textContent.includes('左→右'), 'sidebar shows 左→右');
      btn.click();
      assert(t.vDir === 'rtl' && document.querySelector('[data-act="vDir"]').textContent.includes('右→左'), 'clicking toggles to 右→左');
      deleteSel();
      return { ltr, rtl };
    })()`);

    // 2) Verify 43-font catalog & load cloud fonts for showcase preview
    const fontRes = await evalJs(cdp, `(async () => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      const total = FONT_GROUPS.reduce((n, g) => n + g.items.length, 0);
      assert(total === 43, 'expected 43 fonts, got ' + total);
      const t0 = makeText(40, 40);
      S.elements.push(t0); sel = { kind: 'el', id: t0.id }; showTab('element');
      assert(document.querySelectorAll('#tabBody select[data-k="font"] option').length === 43, 'select has 43 options');
      S.elements = []; sel = null;

      // Build multi-font showcase page (vertical LTR + cloud fonts)
      applyTemplate('one');
      const samples = [
        { text: '第一列在左\\n第二列在右', font: '"LXGW WenKai","KaiTi",serif', x: 18, y: 18, w: 62, h: 68, vertical: true, size: 7.2, backdrop: 'glow', color: '#1a2332' },
        { text: '得意黑\\n潮酷标题', font: '"Smiley Sans Oblique","Noto Sans SC",sans-serif', x: 96, y: 18, w: 68, h: 68, vertical: true, size: 9, color: '#2b58e8', outlineW: 0.6, outlineColor: '#ffffff' },
        { text: '站酷快乐体！！', font: '"ZCOOL KuaiLe","YouYuan",sans-serif', x: 18, y: 96, w: 146, h: 24, vertical: false, size: 11, color: '#ff428e', outlineW: 0.7, outlineColor: '#ffffff' },
        { text: '一刀两断', font: '"Ma Shan Zheng","STXingkai",cursive', x: 18, y: 128, w: 68, h: 98, vertical: true, size: 17, color: '#111111', shadowOn: true, shadowColor: '#c82820', shadowDx: 1.0, shadowDy: 1.0 },
        { text: '轰隆！！', font: '"Dela Gothic One","SimHei",sans-serif', x: 96, y: 128, w: 68, h: 52, vertical: true, size: 14, color: '#ff2b1a', color2: '#ffe14d', gradOn: true, outlineW: 0.7, outlineColor: '#111111', outline2W: 0.5, outline2Color: '#ffffff' },
        { text: 'RAMPART立体', font: '"Rampart One","SimHei",sans-serif', x: 96, y: 188, w: 72, h: 36, vertical: false, size: 8.5, color: '#111111' },
      ];
      for (const s of samples) {
        const el = makeText(s.x, s.y);
        Object.assign(el, s);
        S.elements.push(el);
      }
      const results = await Promise.all(samples.map(s => ensureWebFont(s.font, s.text, true).then(ok => ({ fam: firstFontName(s.font), ok }))));
      refreshAll();
      const info = exportInfo();
      const c = document.createElement('canvas');
      c.width = Math.round(info.wpx * 0.5); c.height = Math.round(info.hpx * 0.5);
      const ctx = c.getContext('2d');
      ctx.setTransform(info.pxPerMm * 0.5, 0, 0, info.pxPerMm * 0.5, 0, 0);
      drawScene(ctx);
      return { total, results, previewDataUrl: c.toDataURL('image/png') };
    })()`);

    fs.writeFileSync(path.join(__dirname, '_v5_fonts_preview.png'), Buffer.from(fontRes.previewDataUrl.split(',')[1], 'base64'));
    console.log('ALL V5 TESTS PASSED:', JSON.stringify({ dirRes, total: fontRes.total, loadedFonts: fontRes.results }));
    cdp.ws.close();
  } catch (e) {
    console.error('V5 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
