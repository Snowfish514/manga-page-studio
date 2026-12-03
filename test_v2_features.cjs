/* V2 comprehensive E2E & regression test via headless Edge CDP (zero external deps). */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const URL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const PORT = 9344;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v2-'));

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

const TEST_EXPR = `(async () => {
  const errors = [];
  window.addEventListener('error', e => errors.push(e.message));
  window.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT FAILED: ' + msg); };

  // 1) Regression checks on initial clean page
  assert(document.querySelectorAll('.preset-grid button').length === 6, 'preset-grid must have 6 buttons');
  function exportCanvas() {
    const info = exportInfo();
    const c = document.createElement('canvas');
    c.width = info.wpx; c.height = info.hpx;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.setTransform(info.pxPerMm, 0, 0, info.pxPerMm, 0, 0);
    ctx.fillStyle = S.page.bg; ctx.fillRect(0, 0, S.page.w, S.page.h);
    drawScene(ctx);
    return { c, ctx, info };
  }
  function pxAt(ctx, xMm, yMm, pxPerMm) {
    const d = ctx.getImageData(Math.round(xMm * pxPerMm), Math.round(yMm * pxPerMm), 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  }
  const blankExp = exportCanvas();
  assert(blankExp.c.width === 2150 && blankExp.c.height === 3035, 'B5 300dpi size');
  const pBlank = pxAt(blankExp.ctx, 90, 50, blankExp.info.pxPerMm);
  assert(pBlank[0] === 255 && pBlank[1] === 255 && pBlank[2] === 255, 'empty frame must export pure white');

  // 2) Font groups & custom font snap exclusion
  const totalFonts = FONT_GROUPS.reduce((n, g) => n + g.items.length, 0);
  assert(totalFonts >= 15, 'must provide >=15 CJK fonts, got ' + totalFonts);
  S.customFonts.push({ id: 'f1', name: 'TestFont', family: 'UserFont_f1', url: 'data:font/ttf;base64,AAAA' });
  assert(!dump().includes('base64'), 'dump() must not contain base64');

  // 3) Build rich showcase page with free frames + generated manga-like panel images
  function mkPanelArt(w, h, mode) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, w, h);
    if (mode === 0) { g.addColorStop(0, '#1e2b48'); g.addColorStop(1, '#c86b58'); }
    else if (mode === 1) { g.addColorStop(0, '#3a4b5c'); g.addColorStop(1, '#d8d2c7'); }
    else { g.addColorStop(0, '#111622'); g.addColorStop(1, '#58749c'); }
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    // draw silhouette character shape so filter/tone contrast is super visible
    x.fillStyle = mode === 0 ? '#f7d8c4' : '#e6eef8';
    x.beginPath(); x.arc(w * 0.52, h * 0.44, Math.min(w, h) * 0.22, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#182030';
    x.beginPath(); x.ellipse(w * 0.52, h * 0.85, Math.min(w, h) * 0.3, Math.min(w, h) * 0.26, 0, 0, Math.PI * 2); x.fill();
    x.strokeStyle = '#0e131d'; x.lineWidth = 8;
    x.beginPath(); x.arc(w * 0.52, h * 0.44, Math.min(w, h) * 0.22, 0, Math.PI * 2); x.stroke();
    return c.toDataURL();
  }
  async function addArt(id, w, h, mode) {
    const url = mkPanelArt(w, h, mode);
    const im = new Image();
    await new Promise(r => { im.onload = r; im.src = url; });
    imgCache.set(id, im);
    S.images.push({ id, name: id + '.png', url, w, h });
  }
  await addArt('p1', 1100, 900, 0);
  await addArt('p2', 900, 1100, 1);
  await addArt('p3', 1200, 700, 2);

  applyFreePreset('cascade');
  assert(S.freeFrames.length === 3, 'cascade preset has 3 frames');
  S.freeFrames[0].imgId = 'p1'; S.freeFrames[0].filter = 'bw'; S.freeFrames[0].tone = 'topDark';
  S.freeFrames[1].imgId = 'p2'; S.freeFrames[1].filter = 'sepia'; S.freeFrames[1].tone = 'vignette';
  S.freeFrames[2].imgId = 'p3'; S.freeFrames[2].filter = 'ink'; S.freeFrames[2].tone = 'bottomMist';

  // 4) FX layers (all 5 kinds)
  const fxFocus = makeFx(92, 62, 'focus');
  fxFocus.x = 36; fxFocus.y = 10; fxFocus.w = 138; fxFocus.h = 92; fxFocus.focusPt = { x: 108, y: 52 };
  fxFocus.innerR = 0.42; fxFocus.opacity = 0.72;
  S.elements.push(fxFocus);

  const fxSparkle = makeFx(90, 148, 'sparkle');
  fxSparkle.x = 18; fxSparkle.y = 115; fxSparkle.w = 135; fxSparkle.h = 62;
  fxSparkle.color = '#fff4a8'; fxSparkle.opacity = 0.9;
  S.elements.push(fxSparkle);

  // Also test speed, gloom, halftone rendering without errors on scratch context
  for (const kind of ['speed', 'gloom', 'halftone']) {
    const tmp = makeFx(50, 50, kind);
    const tc = document.createElement('canvas'); tc.width = 200; tc.height = 200;
    drawElement(tc.getContext('2d'), tmp);
  }

  // 5) Balloons (thought, shout, whisper, narration, none) & Borderless + FX presets
  const bThought = makeBalloon(44, 34);
  bThought.shape = 'thought'; bThought.w = 40; bThought.h = 30;
  bThought.text = '「难道说……\\n真的成功了！？」';
  bThought.tail = { x: 84, y: 56 };
  bThought.font = FONT_GROUPS[1].items[0].value;
  S.elements.push(bThought);

  const bNar = makeBalloon(145, 224);
  bNar.shape = 'narration'; bNar.w = 64; bNar.h = 18; bNar.x = 110; bNar.y = 218;
  bNar.vertical = false; bNar.autoSize = false; bNar.size = 3.5;
  bNar.text = '——那一刻，命运开始转动。';
  S.elements.push(bNar);

  // Borderless glow monologue
  const tGlow = makeText(22, 132);
  tGlow.x = 16; tGlow.y = 112; tGlow.w = 24; tGlow.h = 54;
  tGlow.text = '不能退缩！\\n就在这里！';
  tGlow.size = 4.2;
  applyTextPreset(tGlow, 'whisper_noborder');
  S.elements.push(tGlow);

  // Black monologue bar
  const tBlack = makeText(152, 148);
  tBlack.x = 140; tBlack.y = 116; tBlack.w = 22; tBlack.h = 56;
  tBlack.text = '心里其实早已明白';
  tBlack.size = 3.8;
  applyTextPreset(tBlack, 'black_monologue');
  S.elements.push(tBlack);

  // Flame gradient + dual outline + hard shadow + zoom FX
  const tFlame = makeText(84, 198);
  tFlame.x = 42; tFlame.y = 178; tFlame.w = 88; tFlame.h = 44;
  tFlame.text = '轰隆！！';
  tFlame.size = 12;
  applyTextPreset(tFlame, 'sfx_flame');
  S.elements.push(tFlame);

  // Cute pop horizontal wave
  const tCute = makeText(66, 232);
  tCute.x = 38; tCute.y = 220; tCute.w = 62; tCute.h = 18;
  tCute.text = '超厉害的说★';
  tCute.size = 4.8;
  applyTextPreset(tCute, 'cute_pop');
  S.elements.push(tCute);

  // Test all 8 presets apply cleanly
  for (const k of Object.keys(TEXT_PRESETS)) {
    const probe = makeText(40, 40);
    applyTextPreset(probe, k);
    assert(probe.font && probe.color, 'preset applied: ' + k);
  }

  // Test balloon <-> text toggle + z-order + rotated hit test
  const tog = makeBalloon(40, 40);
  S.elements.push(tog);
  const preType = tog.type;
  toggleBorderless(tog);
  assert(tog.type === 'text' && preType === 'balloon', 'toggle to text');
  toggleBorderless(tog);
  assert(tog.type === 'balloon', 'toggle back to balloon');
  sel = { kind: 'el', id: tog.id };
  elOrder('bottom');
  assert(S.elements[0].id === tog.id, 'elOrder bottom');
  elOrder('top');
  assert(S.elements[S.elements.length - 1].id === tog.id, 'elOrder top');
  tog.rot = 45;
  assert(hitElement({ x: tog.x + tog.w / 2, y: tog.y + tog.h / 2 })?.id === tog.id, 'hit rotated center');
  deleteSel(); // remove scratch element before final preview export

  // 6) Verify inline editor open/edit/commit & undo
  sel = { kind: 'el', id: bNar.id };
  openInlineEditor(bNar);
  assert(!$('#inlineEditor').hidden, 'inlineEditor visible');
  $('#inlineInput').value = '——那一刻，命运之轮开始转动。';
  $('#inlineInput').dispatchEvent(new Event('input'));
  closeInlineEditor(true);
  assert($('#inlineEditor').hidden && bNar.text === '——那一刻，命运之轮开始转动。', 'inlineEditor commit works');

  // 7) Verify panel filter changes pixel vs unfiltered
  const panelCell = S.freeFrames[0];
  const origFilter = panelCell.filter;
  const expFiltered = exportCanvas();
  const cBW = pxAt(expFiltered.ctx, 100, 35, expFiltered.info.pxPerMm);
  assert(Math.abs(cBW[0] - cBW[1]) <= 2 && Math.abs(cBW[1] - cBW[2]) <= 2, 'bw filter produces grayscale pixel, got ' + cBW.join(','));
  panelCell.filter = origFilter;

  // 8) Render full showcase PNG and return dataURL + project round-trip check
  refreshAll();
  const finalExp = exportCanvas();
  const previewDataUrl = finalExp.c.toDataURL('image/png');
  const savedJson = JSON.stringify(S);
  const parsed = JSON.parse(savedJson);
  assert(parsed.elements.length === S.elements.length && parsed.freeFrames[0].filter === 'bw' && parsed.freeFrames[0].tone === 'topDark', 'project round-trip preserves new fields');

  // 9) Check element sidebar UI renders cleanly
  sel = { kind: 'el', id: tFlame.id };
  showTab('element');
  assert(document.querySelectorAll('#tabBody select[data-k="font"] option').length >= 15, 'font select has >=15 options');

  return {
    ok: true,
    errors,
    totalFonts,
    exportSize: [finalExp.c.width, finalExp.c.height],
    previewDataUrl
  };
})()`;

(async () => {
  try {
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    const r = await cdp.send('Runtime.evaluate', {
      expression: TEST_EXPR, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: true
    });
    if (r.exceptionDetails) {
      throw new Error('Runtime exception: ' + JSON.stringify(r.exceptionDetails, null, 2));
    }
    const val = r.result.value;
    if (!val || !val.ok) throw new Error('Unexpected result: ' + JSON.stringify(val));
    if (val.errors && val.errors.length) throw new Error('Page errors: ' + JSON.stringify(val.errors));

    const b64 = val.previewDataUrl.split(',')[1];
    fs.writeFileSync(path.join(__dirname, '_v2_preview.png'), Buffer.from(b64, 'base64'));

    // 10) Narrow viewport 480x820 regression check
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const rNarrow = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        fitView();
        setTool('pen');
        return {
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          stageH: document.querySelector('#stage').clientHeight,
          maskBarVisible: !document.querySelector('#maskBar').hidden
        };
      })()`,
      returnByValue: true
    });
    const nv = rNarrow.result.value;
    if (nv.scrollW !== nv.innerW || nv.stageH <= 160 || !nv.maskBarVisible) {
      throw new Error('Narrow viewport regression: ' + JSON.stringify(nv));
    }

    console.log('ALL V2 TESTS PASSED:', JSON.stringify({
      totalFonts: val.totalFonts,
      exportSize: val.exportSize,
      narrowViewport: nv
    }));
    cdp.ws.close();
  } catch (e) {
    console.error('TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
