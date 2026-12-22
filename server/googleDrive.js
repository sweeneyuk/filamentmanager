// Google Drive: signing in, and the full copy kept there. The app asks for the drive.file permission,
// which only covers files this app made, so it can never see the rest of the owner's Drive.
const crypto = require('crypto');
const fs = require('fs');
const { pipeline } = require('stream/promises');
const axios = require('axios');
const { writeSafely, setTime } = require('./copyFolder');

const TEST = process.env.FM_GOOGLE_TEST_URL; // a stand-in for Google in the automatic tests
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = TEST ? `${TEST}/token` : 'https://oauth2.googleapis.com/token';
const REVOKE_URL = TEST ? `${TEST}/revoke` : 'https://oauth2.googleapis.com/revoke';
const API = TEST || 'https://www.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';
const ROOT_NAME = 'Filament Manager backup';
const FIELDS = 'id,name,size,modifiedTime,createdTime';

// Long enough for a slow line (50 KB a second), but a dead connection still ends.
const timeFor = (bytes) => Math.min(2 ** 31 - 1, 10 * 60 * 1000 + Math.round(bytes / 50));

const problem = (message) => Object.assign(new Error(message), { friendly: true });
const SIGNED_OUT = 'Google has signed the app out. Connect Google Drive again.';

const reasonOf = (err) => {
  const e = err.response?.data?.error;
  return [e?.errors?.[0]?.reason, e?.status, ...(e?.details || []).map((d) => d.reason)].filter(Boolean).join(' ');
};
const isBusy = (err) => !err.response || err.response.status >= 500 || err.response.status === 429
  || (err.response.status === 403 && /rateLimitExceeded/i.test(reasonOf(err)));

function explain(err) {
  if (!err.isAxiosError && err.name !== 'AbortError' && err.name !== 'TimeoutError') return undefined;
  if (!err.response) return "The app couldn't reach Google Drive.";
  const reason = reasonOf(err);
  if (/storageQuotaExceeded/.test(reason)) return 'Your Google Drive is full.';
  if (/accessNotConfigured|SERVICE_DISABLED/.test(reason)) return "The Google Drive API isn't turned on in your Google project yet.";
  return `Google Drive answered with an error (${err.response.status}${reason ? `, ${reason}` : ''}).`;
}

function createGoogleDrive({ getQuery, runQuery, retryMs = 2000 }) {
  const setting = async (key) => (await getQuery('SELECT value FROM settings WHERE key = ?', [key]))?.value || null;
  const save = (key, value) => (value === null
    ? runQuery('DELETE FROM settings WHERE key = ?', [key])
    : runQuery('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]));
  let access = null; // { token, until, refresh }
  let folders = {}; // 'root' | 'media' | ... -> Drive folder id
  const forget = () => { access = null; folders = {}; };

  const form = (body) => axios.post(TOKEN_URL, new URLSearchParams(body).toString(), { timeout: 30000 });

  /** Saves the registration's codes and returns the Google page to send the browser to. */
  async function startSignIn({ clientId, clientSecret, redirectUri, state, verifier }) {
    if (clientId) await save('drive_client_id', clientId);
    if (clientSecret) await save('drive_client_secret', clientSecret);
    return `${AUTH_URL}?${new URLSearchParams({
      client_id: await setting('drive_client_id'), redirect_uri: redirectUri, response_type: 'code', scope: SCOPE,
      access_type: 'offline', prompt: 'consent', state,
      code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`;
  }

  async function finishSignIn({ code, redirectUri, verifier }) {
    const { data } = await form({
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier,
      client_id: await setting('drive_client_id'), client_secret: await setting('drive_client_secret'),
    });
    // Google lets people untick the permission and still carry on.
    if (!String(data.scope || '').split(' ').includes(SCOPE)) throw problem('The app needs permission to add files to your Google Drive. Connect again and leave that box ticked.');
    if (!data.refresh_token) throw problem('Google did not give lasting access. Connect again.');
    forget();
    await save('drive_refresh_token', data.refresh_token);
  }

  async function signOut() {
    const token = await setting('drive_refresh_token');
    if (token) await axios.post(REVOKE_URL, new URLSearchParams({ token }).toString(), { timeout: 10000 }).catch(() => {});
    forget();
    for (const key of ['drive_refresh_token', 'drive_copy_last']) await save(key, null);
  }

  async function accessToken() {
    const refresh = await setting('drive_refresh_token');
    if (!refresh) throw problem('Google Drive is not connected.');
    if (access?.refresh === refresh && Date.now() < access.until) return access.token;
    try {
      const { data } = await form({
        grant_type: 'refresh_token', refresh_token: refresh,
        client_id: await setting('drive_client_id'), client_secret: await setting('drive_client_secret'),
      });
      access = { token: data.access_token, until: Date.now() + (data.expires_in - 120) * 1000, refresh };
      return access.token;
    } catch (err) {
      if (err.response?.data?.error === 'invalid_grant') throw problem(SIGNED_OUT);
      if (/_client$/.test(err.response?.data?.error)) throw problem("Google no longer accepts the app's client ID and secret. Check them and connect again.");
      throw err;
    }
  }

  // One request to Drive. Waits and tries again when Google is busy or the connection drops.
  async function call(makeRequest) {
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken().catch((err) => { if (err.friendly || attempt >= 4 || !isBusy(err)) throw err; return null; });
      try {
        if (token) {
          const config = await makeRequest();
          return await axios({ timeout: 60000, maxRedirects: 0, ...config, headers: { Authorization: `Bearer ${token}`, ...config.headers } });
        }
      } catch (err) {
        if (err.response?.status === 401 && attempt < 2) access = null;
        else if (err.code === 'ENOENT' || !err.isAxiosError || !isBusy(err) || attempt >= 4) throw err;
      }
      await new Promise((r) => { setTimeout(r, retryMs * 2 ** attempt); });
    }
  }
  const api = (method, url, extra = {}) => call(() => ({ method, url: `${API}${url}`, ...extra })).then((r) => r.data);

  async function search(q) {
    const files = [];
    let pageToken;
    do {
      const page = await api('get', '/drive/v3/files', { params: { q: `${q} and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: 1000, orderBy: 'createdTime', pageToken } });
      files.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  // The backup folder is marked, so it is still found after being renamed or moved in Drive.
  const ROOT_QUERY = "appProperties has { key='fmBackup' and value='current' }";
  async function folderId(name, create) {
    if (folders[name]) return folders[name];
    const parent = name === 'root' ? null : await folderId('root', create);
    if (name !== 'root' && !parent) return null;
    let id = (await search(name === 'root' ? ROOT_QUERY : `name = '${name}' and mimeType = '${FOLDER}' and '${parent}' in parents`))[0]?.id;
    if (!id && create) {
      id = (await api('post', '/drive/v3/files', { data: name === 'root'
        ? { name: ROOT_NAME, mimeType: FOLDER, appProperties: { fmBackup: 'current' } }
        : { name, mimeType: FOLDER, parents: [parent] } })).id;
    }
    if (id) folders[name] = id;
    return id || null;
  }

  // 'media/a/b.jpg' is kept in the folder "media" under the name "a/b.jpg", which Drive allows.
  const split = (rel) => (rel.includes('/') ? [rel.slice(0, rel.indexOf('/')), rel.slice(rel.indexOf('/') + 1)] : ['root', rel]);
  const quote = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const known = new Map(); // path -> Drive file id, filled by list()
  const listed = new Set(); // folders whose files are all in `known`
  async function find(rel) {
    if (known.has(rel)) return known.get(rel);
    const [folder, name] = split(rel);
    if (listed.has(folder)) return null;
    const parent = await folderId(folder);
    return parent ? (await search(`name = '${quote(name)}' and '${parent}' in parents`))[0]?.id || null : null;
  }

  async function upload(rel, { size, mtimeMs }, body) {
    const [folder, name] = split(rel);
    const [parent, id] = [await folderId(folder, true), await find(rel)];
    const metadata = { name, modifiedTime: new Date(mtimeMs).toISOString(), ...(id ? {} : { parents: [parent] }) };
    const { data } = await call(async () => {
      // Each try starts a new upload; Drive only shows the file once all of it has arrived.
      const started = await axios({
        method: id ? 'patch' : 'post', url: `${API}/upload/drive/v3/files${id ? `/${id}` : ''}?uploadType=resumable&fields=${FIELDS}`,
        data: metadata, timeout: 60000, maxRedirects: 0,
        headers: { Authorization: `Bearer ${await accessToken()}`, 'X-Upload-Content-Type': 'application/octet-stream', 'X-Upload-Content-Length': size },
      });
      return {
        method: 'put', url: started.headers.location, data: body(), timeout: 0, signal: AbortSignal.timeout(timeFor(size)), maxBodyLength: Infinity,
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': size },
      };
    });
    known.set(rel, data.id);
  }

  const store = {
    isConnected: async () => !!(await setting('drive_refresh_token')),
    explain,
    list: async (folder) => {
      const parent = await folderId(folder);
      const found = {};
      for (const f of parent ? await search(`'${parent}' in parents`) : []) {
        const rel = `${folder}/${f.name}`;
        known.set(rel, f.id);
        found[rel] = { size: Number(f.size || 0), mtimeMs: Date.parse(f.modifiedTime) };
      }
      listed.add(folder);
      return found;
    },
    put: async (rel, from) => {
      const stats = await fs.promises.stat(from);
      // Never send more than was announced, in case the file is still growing.
      await upload(rel, stats, () => (stats.size ? fs.createReadStream(from, { end: stats.size - 1 }) : Buffer.alloc(0)));
    },
    get: async (rel, to, { size, mtimeMs }) => {
      const id = await find(rel);
      await writeSafely(to, async (part) => {
        const res = await call(() => ({ method: 'get', url: `${API}/drive/v3/files/${id}`, params: { alt: 'media' }, responseType: 'stream', timeout: 0, signal: AbortSignal.timeout(timeFor(size)) }));
        await pipeline(res.data, fs.createWriteStream(part));
        await setTime(part, mtimeMs);
      });
    },
    remove: async (rel) => {
      const id = await find(rel);
      if (id) await api('delete', `/drive/v3/files/${id}`).catch((err) => { if (err.response?.status !== 404) throw err; });
      known.delete(rel);
    },
    readText: async (rel) => {
      const id = await find(rel);
      if (!id) return null;
      return api('get', `/drive/v3/files/${id}`, { params: { alt: 'media' }, responseType: 'text', transformResponse: (d) => d });
    },
    writeText: (rel, text) => {
      const body = Buffer.from(text);
      return upload(rel, { size: body.length, mtimeMs: Date.now() }, () => body);
    },
    setAside: async (label) => {
      await api('patch', `/drive/v3/files/${await folderId('root')}`, { data: { name: `${ROOT_NAME} (${label})`, appProperties: { fmBackup: 'earlier' } } });
      store.refresh();
    },
    // Forget remembered ids, because files can be moved or deleted in Drive between copies.
    refresh: () => { folders = {}; known.clear(); listed.clear(); },
    details: async () => {
      const { user } = await api('get', '/drive/v3/about', { params: { fields: 'user(emailAddress)' } });
      return { account: user?.emailAddress || null };
    },
  };

  return { store, startSignIn, finishSignIn, signOut, hasClient: async () => !!(await setting('drive_client_id')) && !!(await setting('drive_client_secret')) };
}

module.exports = { createGoogleDrive, SCOPE };
