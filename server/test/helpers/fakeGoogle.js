// A small stand-in for Google's sign-in and Drive, holding files in memory.
const http = require('node:http');

async function startFakeGoogle() {
  const files = new Map(); // id -> { id, name, mimeType, parents, appProperties, modifiedTime, body }
  const uploads = new Map();
  const g = { files, revoked: false, fail: [], scope: 'https://www.googleapis.com/auth/drive.file', calls: [] };
  let next = 1;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, g.url);
    const send = (status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }); res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data)); };
    g.calls.push(`${req.method} ${url.pathname}`);
    if (url.pathname === '/token') {
      const form = Object.fromEntries(new URLSearchParams(body.toString()));
      g.lastForm = form;
      if (g.revoked || (form.grant_type === 'authorization_code' && form.code !== 'good')) return send(400, { error: 'invalid_grant' });
      return send(200, { access_token: 'at', expires_in: 3600, refresh_token: 'rt', scope: g.scope });
    }
    if (url.pathname === '/revoke') return send(200, {});
    if (req.headers.authorization !== 'Bearer at') return send(401, { error: { errors: [{ reason: 'authError' }] } });
    const failure = g.fail.shift();
    if (failure) return send(failure.status, { error: { errors: [{ reason: failure.reason }] } });
    if (url.pathname === '/drive/v3/about') return send(200, { user: { emailAddress: 'me@example.com' } });

    const save = (id, meta, content) => {
      const f = files.get(id) || { id, createdTime: new Date().toISOString() };
      files.set(id, { ...f, ...meta, ...(content ? { body: content } : {}) });
      return send(200, view(files.get(id)));
    };
    const view = ({ body: b, ...f }) => ({ ...f, ...(b ? { size: String(b.length) } : {}) });
    const [, isUpload, id] = url.pathname.match(/^(\/upload)?\/drive\/v3\/files(?:\/([^/]+))?$/) || [];
    if (url.pathname.startsWith('/session/')) {
      const { id: target, meta, size } = uploads.get(url.pathname);
      if (body.length !== size) return send(400, {});
      return save(target, meta, body);
    }
    if (isUpload) {
      const session = `/session/${next++}`;
      uploads.set(session, { id: id || `f${next++}`, meta: JSON.parse(body), size: Number(req.headers['x-upload-content-length']) });
      return send(200, {}, { Location: g.url + session });
    }
    if (req.method === 'POST') return save(`f${next++}`, JSON.parse(body));
    if (req.method === 'PATCH') return save(id, JSON.parse(body));
    if (req.method === 'DELETE') { files.delete(id); res.writeHead(204); return res.end(); }
    if (id) return url.searchParams.get('alt') === 'media' ? send(200, files.get(id).body, { 'Content-Type': 'application/octet-stream' }) : send(200, view(files.get(id)));
    const q = url.searchParams.get('q');
    const name = q.match(/name = '((?:[^'\\]|\\.)*)'/)?.[1].replace(/\\(.)/g, '$1');
    const parent = q.match(/'([^']+)' in parents/)?.[1];
    const found = [...files.values()].filter((f) => (!name || f.name === name) && (!parent || f.parents?.includes(parent))
      && (!q.includes('appProperties') || f.appProperties?.fmBackup === 'current'));
    const from = Number(url.searchParams.get('pageToken') || 0); // two to a page
    return send(200, { files: found.slice(from, from + 2).map(view), ...(found.length > from + 2 ? { nextPageToken: String(from + 2) } : {}) });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  g.url = `http://127.0.0.1:${server.address().port}`;
  g.stop = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  g.named = (n) => [...files.values()].filter((f) => f.name === n);
  return g;
}

module.exports = { startFakeGoogle };
