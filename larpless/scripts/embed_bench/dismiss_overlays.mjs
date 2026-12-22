// Dismiss cookie / consent / donation overlays in the bench Chrome tab.
// Walks frames, clicks in the page, then a CDP mouse click. Prints only a short status.
const port = process.argv[2] || '9223';

const dismissJs = `(() => {
  const labels = [
    'accept all cookies', 'accept all', 'i accept', 'i agree', 'yes, i agree',
    'allow all', 'got it', 'got it!', 'remind me later', 'strictly necessary only', 'reject all', 'reject',
    'i do not agree', 'decline all', 'decline', 'rechazarlas todas'
  ];
  const norm = (s) => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase();
  const collect = (root, out) => {
    root.querySelectorAll('button, [role="button"], a, input[type="button"], input[type="submit"], tp-yt-paper-button, yt-button-shape, ytd-button-renderer').forEach((el) => out.push(el));
    root.querySelectorAll('ytd-consent-bump-v2-lightbox, ytd-popup-container, tp-yt-paper-dialog, yt-button-renderer, ytd-button-renderer').forEach((host) => {
      if (host.shadowRoot) collect(host.shadowRoot, out);
    });
  };
  const nodes = [];
  collect(document, nodes);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 8 && r.height > 8;
  };
  const fire = (el) => {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.click();
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    const r = el.getBoundingClientRect();
    return { status: 'clicked', x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  for (const want of labels) {
    for (const el of nodes) {
      const t = norm(el.innerText || el.textContent || el.value || el.getAttribute('aria-label') || '');
      if (!t || !visible(el)) continue;
      if (t === want || t.startsWith(want)) return fire(el);
    }
  }
    const dialog = document.querySelector('ytd-consent-bump-v2-lightbox, tp-yt-paper-dialog, [aria-modal="true"]');
  if (dialog) {
    dialog.scrollTop = dialog.scrollHeight;
    if (dialog.shadowRoot) {
      const inner = dialog.shadowRoot.querySelector('#dialog, .scrollable, [dialog], tp-yt-paper-dialog');
      if (inner) inner.scrollTop = inner.scrollHeight;
    }
  }
  return { status: 'none', x: 0, y: 0 };
})()`;

function collectFrames(node, out = []) {
  if (node?.frame?.id) out.push(node.frame.id);
  for (const child of node?.childFrames || []) collectFrames(child, out);
  return out;
}

const CDP_TIMEOUT_MS = 15000;

async function withCdp(wsUrl, fn) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('cdp-open-timeout')), CDP_TIMEOUT_MS);
    ws.addEventListener('open', () => { clearTimeout(t); resolve(); });
    ws.addEventListener('error', (err) => { clearTimeout(t); reject(err); });
  });
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const thisId = ++id;
    const t = setTimeout(() => {
      ws.removeEventListener('message', onMsg);
      reject(new Error('cdp-timeout'));
    }, CDP_TIMEOUT_MS);
    const onMsg = (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString());
      if (msg.id === thisId) {
        clearTimeout(t);
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id: thisId, method, params }));
  });
  try {
    return await fn(send);
  } finally {
    ws.close();
  }
}

async function clickAt(send, x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

let page;
try {
  const tabs = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json());
  page = tabs.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url && !t.url.startsWith('chrome'));
} catch {
  console.log('cdp-failed');
  process.exit(0);
}
if (!page) {
  console.log('no-page');
  process.exit(0);
}

try {
  const status = await withCdp(page.webSocketDebuggerUrl, async (send) => {
    await send('Page.bringToFront');
    await send('Page.enable');
    await send('Runtime.enable');
    if (/youtube\.com/i.test(page.url || '')) {
      await send('Network.enable');
      const cookies = [
        { name: 'CONSENT', value: 'YES+', domain: '.youtube.com', path: '/', url: 'https://www.youtube.com/' },
        { name: 'SOCS', value: 'CAISNQgDEitib3FfaWRlbnRpdHlmcm9udGVuZHVpc2VydmVyXzIwMjQwMzE5LjA1X3AwGgJlbiACGgYIgJnSrwY', domain: '.youtube.com', path: '/', url: 'https://www.youtube.com/' },
      ];
      for (const c of cookies) await send('Network.setCookie', c);
      const consent = await send('Runtime.evaluate', {
        expression: '(/Before you continue to YouTube/i.test(document.body ? document.body.innerText : ""))',
        returnByValue: true,
      });
      if (consent?.result?.value) {
        await send('Page.reload', { ignoreCache: true });
        await new Promise((resolve) => setTimeout(resolve, 3500));
        return 'youtube-consent';
      }
    }
    const tryEval = async (contextId) => {
      const result = await send('Runtime.evaluate', {
        expression: dismissJs,
        contextId,
        returnByValue: true,
      });
      return result?.result?.value;
    };
    const { frameTree } = await send('Page.getFrameTree');
    for (const frameId of collectFrames(frameTree)) {
      try {
        const { executionContextId } = await send('Page.createIsolatedWorld', {
          frameId,
          worldName: 'larpless-bench-dismiss',
        });
        const value = await tryEval(executionContextId);
        if (value?.status === 'clicked') {
          await clickAt(send, value.x, value.y);
          return 'clicked';
        }
      } catch {}
    }
    const fallback = await send('Runtime.evaluate', { expression: dismissJs, returnByValue: true });
    let value = fallback?.result?.value;
    if (value?.status === 'clicked') {
      await clickAt(send, value.x, value.y);
      return 'clicked';
    }
    return value?.status || 'none';
  });
  console.log(status);
} catch {
  console.log('cdp-failed');
}
process.exit(0);
