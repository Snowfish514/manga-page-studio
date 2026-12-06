/* V9 E2E test: save/export path picker, direct overwrite on repeated project saves, and local server launcher */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SRV_PORT = 14173;
const URL = `http://127.0.0.1:${SRV_PORT}/`;
const CDP_PORT = 9351;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edgeprof-v9-'));

const srv = spawn(process.execPath, [path.join(__dirname, 'server.cjs'), `--port=${SRV_PORT}`, '--no-open'], {
  stdio: 'ignore'
});
const chrome = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run',
  '--remote-debugging-port=' + CDP_PORT,
  '--user-data-dir=' + profile,
  '--window-size=1440,960',
  URL
], { stdio: 'ignore' });

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(URL);
      if (r.ok) return;
    } catch {}
    await sleep(150);
  }
  throw new Error('local server not reachable');
}

async function targets() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await r.json();
      const page = list.find(t => t.type === 'page' && t.url.indexOf(`127.0.0.1:${SRV_PORT}`) >= 0);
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
    await waitServer();
    const page = await targets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
    await sleep(600);

    const res = await evalJs(cdp, `(async () => {
      const assert = (c, m) => { if (!c) throw new Error('ASSERT: ' + m); };
      assert(canUseFilePicker('save') === true, 'canUseFilePicker save must be true on 127.0.0.1');
      assert(canUseFilePicker('open') === true, 'canUseFilePicker open must be true on 127.0.0.1');

      const mockFiles = new Map();
      const saveCalls = [];
      const openCalls = [];
      let cancelNextSave = false;
      let nextSaveNames = ['ep01-ch1.json', 'ep01-ch1-copy.json', 'page01.png', 'page02.png'];

      function makeHandle(name, initialData = null) {
        if (initialData !== null) mockFiles.set(name, initialData);
        return {
          kind: 'file',
          name,
          async queryPermission() { return 'granted'; },
          async requestPermission() { return 'granted'; },
          async getFile() {
            const d = mockFiles.get(name) || '';
            return new File([d], name, { type: name.endsWith('.png') ? 'image/png' : 'application/json' });
          },
          async createWritable() {
            const chunks = [];
            return {
              async write(data) {
                if (typeof data === 'string') chunks.push(new TextEncoder().encode(data));
                else if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
                else chunks.push(new Uint8Array(data));
              },
              async close() {
                const total = chunks.reduce((n, c) => n + c.length, 0);
                const merged = new Uint8Array(total);
                let off = 0;
                for (const c of chunks) { merged.set(c, off); off += c.length; }
                mockFiles.set(name, merged);
              }
            };
          }
        };
      }

      window.showSaveFilePicker = async (opts = {}) => {
        if (cancelNextSave) {
          cancelNextSave = false;
          const err = new Error('User cancelled');
          err.name = 'AbortError';
          throw err;
        }
        const name = nextSaveNames.shift() || opts.suggestedName || 'out.dat';
        saveCalls.push({ suggestedName: opts.suggestedName, startInName: opts.startIn?.name || null, accept: opts.types?.[0]?.accept || null });
        return makeHandle(name);
      };

      const openedHandle = makeHandle('opened-existing.json', JSON.stringify({
        ...defaultState(),
        elements: [Object.assign(makeText(30, 30), { text: '来自已打开工程' })]
      }));
      window.showOpenFilePicker = async (opts = {}) => {
        openCalls.push({ startInName: opts.startIn?.name || null });
        return [openedHandle];
      };

      // 1) First save chooses path via showSaveFilePicker
      const t1 = makeText(45, 45); t1.text = '第一次保存内容';
      S.elements.push(t1);
      const ok1 = await saveProject();
      assert(ok1 === true && saveCalls.length === 1, 'first save calls picker once');
      const badge = document.querySelector('#projFileBadge');
      assert(badge && !badge.hidden && badge.textContent.includes('ep01-ch1.json'), 'badge shows ep01-ch1.json');
      const bytes1 = new TextDecoder().decode(mockFiles.get('ep01-ch1.json'));
      assert(JSON.parse(bytes1).elements[0].text === '第一次保存内容', 'saved JSON written to ep01-ch1.json');

      // 2) Second save on same project MUST NOT re-prompt, overwrites ep01-ch1.json directly
      t1.text = '第二次直接覆盖';
      const ok2 = await saveProject();
      assert(ok2 === true && saveCalls.length === 1, 'second save must NOT call picker again, calls=' + saveCalls.length);
      const bytes2 = new TextDecoder().decode(mockFiles.get('ep01-ch1.json'));
      assert(JSON.parse(bytes2).elements[0].text === '第二次直接覆盖', 'ep01-ch1.json directly overwritten');

      // 3) Save As (Ctrl+Shift+S / saveProject(true)) DOES prompt for new path & rebinds
      t1.text = '另存为版本';
      const ok3 = await saveProject(true);
      assert(ok3 === true && saveCalls.length === 2, 'Save As prompts picker, calls=' + saveCalls.length);
      assert(badge.textContent.includes('ep01-ch1-copy.json'), 'badge rebound to ep01-ch1-copy.json');
      t1.text = '另存后继续覆盖';
      await saveProject();
      assert(saveCalls.length === 2, 'subsequent save overwrites ep01-ch1-copy.json without prompting');
      assert(JSON.parse(new TextDecoder().decode(mockFiles.get('ep01-ch1-copy.json'))).elements[0].text === '另存后继续覆盖', 'new handle overwritten cleanly');

      // 4) Open project binds opened handle, subsequent Ctrl+S overwrites opened-existing.json directly
      await openProject();
      await new Promise(r => setTimeout(r, 150));
      assert(openCalls.length === 1 && currentFileName === 'opened-existing.json', 'opened existing project');
      assert(S.elements[0].text === '来自已打开工程', 'loaded element from opened handle');
      S.elements[0].text = '打开后直接覆盖保存';
      await saveProject();
      assert(saveCalls.length === 2, 'save after openProject does NOT call save picker');
      assert(JSON.parse(new TextDecoder().decode(mockFiles.get('opened-existing.json'))).elements[0].text === '打开后直接覆盖保存', 'opened handle overwritten directly');

      // 5) Export PNG ALWAYS prompts for path on every export
      const exp1 = await exportPNG();
      const exp2 = await exportPNG();
      assert(exp1 === true && exp2 === true, 'both exports succeeded');
      const pngCalls = saveCalls.slice(2);
      assert(pngCalls.length === 2, 'each PNG export called save picker: ' + JSON.stringify(pngCalls));
      assert(pngCalls[0].suggestedName.startsWith('opened-existing-') && pngCalls[0].accept['image/png'], 'PNG picker #1 suggestedName + filter ok');
      assert(pngCalls[1].startInName === 'page01.png', 'PNG picker #2 remembers last export dir/handle');
      const png1 = mockFiles.get('page01.png');
      const png2 = mockFiles.get('page02.png');
      assert(png1 && png1[0] === 0x89 && png1[1] === 0x50 && png1[2] === 0x4E && png1[3] === 0x47, 'valid PNG signature on page01.png');
      assert(png2 && png2.length > 1000, 'valid PNG bytes on page02.png');

      // 6) Cancelling PNG picker returns false cleanly
      cancelNextSave = true;
      const expCanceled = await exportPNG();
      assert(expCanceled === false && saveCalls.length === 4, 'canceled export returns false cleanly');

      return { saveCalls: saveCalls.length, openCalls: openCalls.length, pngSizes: [png1.length, png2.length], badge: badge.textContent };
    })()`);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 480, height: 820, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    const nv = await evalJs(cdp, `(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth, stageH: document.querySelector('#stage').clientHeight }))()`);
    if (nv.scrollW !== nv.innerW || nv.stageH <= 160) throw new Error('Narrow viewport overflow: ' + JSON.stringify(nv));

    console.log('ALL V9 TESTS PASSED:', JSON.stringify({ res, nv }));
    cdp.ws.close();
  } catch (e) {
    console.error('V9 TEST FAILED:', e);
    process.exitCode = 1;
  } finally {
    chrome.kill();
    srv.kill();
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
    setTimeout(() => process.exit(process.exitCode || 0), 300);
  }
})();
