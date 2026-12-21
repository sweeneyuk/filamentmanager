// Starts the real server on a spare port with its own empty data folder.
const { spawn } = require('node:child_process');
const net = require('node:net');
const fs = require('fs');
const os = require('os');
const path = require('path');

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function startServer(env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fm-live-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '../..'),
    env: { ...process.env, NODE_ENV: 'test', FM_DATA_DIR: dataDir, FM_PORT: String(port), ...env },
  });
  const out = { log: '' };
  child.stdout.on('data', (d) => { out.log += d; });
  child.stderr.on('data', (d) => { out.log += d; });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, url, { token, headers = {}, body } = {}) => {
    const res = await fetch(base + url, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, headers: res.headers, text, json };
  };
  for (let i = 0; ; i++) {
    try { if ((await call('GET', '/api/auth/setup-check')).status === 200) break; } catch { /* not up yet */ }
    if (i > 100) throw new Error(`server did not start:\n${out.log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  const setupCode = async () => {
    for (let i = 0; i < 50; i++) {
      const found = out.log.match(/setup code: (\S+)/);
      if (found) return found[1];
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('no setup code in the log');
  };
  // Creates the first account and returns its login token.
  const setup = async (username = 'owner', password = 'pw') => (
    await call('POST', '/api/auth/setup', { body: { username, password, setup_code: await setupCode() } })
  ).json.token;
  const stop = () => new Promise((resolve) => {
    child.once('exit', () => { fs.rmSync(dataDir, { recursive: true, force: true }); resolve(); });
    child.kill();
  });
  return { base, call, setup, setupCode, stop, child, dataDir, log: () => out.log };
}

module.exports = { startServer, freePort };
