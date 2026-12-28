// Minimal Chrome DevTools Protocol driver (Chrome for Testing, Node's built-in WebSocket; no dependency).
// Same driver as tests/e2e/evolution-v2.mjs, parameterised by base URL, for scripts that drive the app.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CHROME = process.env.CHROME_BIN
  || `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1259/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;

export async function launch() {
  const dir = mkdtempSync(path.join(tmpdir(), "pios-cdp-"));
  const proc = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((res, rej) => {
    let buf = "";
    proc.stderr.on("data", (d) => { buf += d; const m = buf.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); });
    setTimeout(() => rej(new Error("chrome did not start")), 15000);
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const pending = new Map();
  const listeners = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { const { res, rej } = pending.get(msg.id); pending.delete(msg.id); if (msg.error) rej(new Error(msg.error.message)); else res(msg.result); }
    else for (const l of listeners) l(msg);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); setTimeout(() => { if (pending.delete(i)) rej(new Error(`no answer from the browser in 20s: ${method} ${String(params.expression ?? params.url ?? "").slice(0, 160)}`)); }, 20_000).unref(); ws.send(JSON.stringify({ id: i, method, params, sessionId })); });
  const close = () => { try { ws.close(); } catch {} proc.kill(); setTimeout(() => rmSync(dir, { recursive: true, force: true }), 500); };
  return { send, listeners, close };
}

export async function newPage(b, { mobile = false } = {}) {
  const { browserContextId } = await b.send("Target.createBrowserContext");
  const { targetId } = await b.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
  const s = (m, p) => b.send(m, p, sessionId);
  await s("Page.enable"); await s("Runtime.enable");
  const metrics = mobile ? { width: 390, height: 844, deviceScaleFactor: 2, mobile: true } : { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false };
  await s("Emulation.setDeviceMetricsOverride", metrics);
  const evaluate = async (expr) => (await s("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result.value;
  const settle = async () => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate("document.readyState === 'complete' && !document.querySelector('[aria-busy=true], .skeleton')")) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    await new Promise((r) => setTimeout(r, 300));
  };
  const goto = async (url) => {
    const loaded = new Promise((r) => b.listeners.push((m) => m.sessionId === sessionId && m.method === "Page.loadEventFired" && r()));
    await s("Page.navigate", { url });
    await loaded; await settle();
  };
  const shot = async (file) => {
    const h = Math.min(await evaluate("document.documentElement.scrollHeight"), 16000);
    await s("Emulation.setDeviceMetricsOverride", { ...metrics, height: h });
    await new Promise((r) => setTimeout(r, 300));
    const { data } = await s("Page.captureScreenshot", { format: "png" });
    writeFileSync(file, Buffer.from(data, "base64"));
    await s("Emulation.setDeviceMetricsOverride", metrics);
  };
  return { evaluate, goto, settle, shot, close: () => b.send("Target.disposeBrowserContext", { browserContextId }) };
}

export async function signIn(p, base, email, password) {
  await p.goto(`${base}/ar/sign-in`);
  await p.evaluate(`(() => {
    const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
    set(document.querySelector('input[name=email]'), ${JSON.stringify(email)});
    set(document.querySelector('input[name=password]'), ${JSON.stringify(password)});
    document.querySelector('form button[type=submit]').click();
  })()`);
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (!(await p.evaluate("location.pathname")).includes("sign-in")) break;
  }
  await p.settle();
  if ((await p.evaluate("location.pathname")).includes("sign-in")) throw new Error(`sign-in failed for ${email}`);
}
