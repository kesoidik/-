#!/usr/bin/env node
'use strict';

// Berserk Market: browser-connection tracking installer.
// Run from the project directory: node install-browser-clients.js

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = process.cwd();
const SERVER = path.join(ROOT, 'server.js');
const APP = path.join(ROOT, 'app.js');

function fail(message) {
  console.error('ERROR: ' + message);
  process.exit(1);
}
if (!fs.existsSync(SERVER) || !fs.existsSync(APP)) {
  fail('Не найдены server.js и app.js. Запусти скрипт из папки проекта Berserk Market.');
}

let server = fs.readFileSync(SERVER, 'utf8').replace(/\r\n/g, '\n');
let app = fs.readFileSync(APP, 'utf8').replace(/\r\n/g, '\n');

if (server.includes('BERSERK_BROWSER_CLIENTS_V1') || app.includes('BERSERK_BROWSER_CLIENTS_UI_V1')) {
  fail('Похоже, учёт браузерных подключений уже установлена. Файлы не изменены.');
}

function replaceExactlyOnce(source, oldText, newText, label) {
  const first = source.indexOf(oldText);
  if (first < 0) fail('Не найден ожидаемый участок: ' + label + '. Файлы не изменены.');
  if (source.indexOf(oldText, first + oldText.length) >= 0) {
    fail('Найдено несколько совпадений участка: ' + label + '. Файлы не изменены.');
  }
  return source.slice(0, first) + newText + source.slice(first + oldText.length);
}

// 1) Merge pending browser-cookie headers with existing auth cookies.
const oldSendJson = `function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}`;
const newSendJson = `function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  const responseHeaders = { ...headers };
  const suppliedCookies = responseHeaders['Set-Cookie'];
  delete responseHeaders['Set-Cookie'];
  const pendingCookies = Array.isArray(res.__bmSetCookies) ? res.__bmSetCookies : [];
  const cookieHeaders = [
    ...pendingCookies,
    ...(Array.isArray(suppliedCookies) ? suppliedCookies : (suppliedCookies ? [suppliedCookies] : []))
  ];
  if (cookieHeaders.length) responseHeaders['Set-Cookie'] = cookieHeaders;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...responseHeaders });
  res.end(body);
}`;
server = replaceExactlyOnce(server, oldSendJson, newSendJson, 'sendJson');

// 2) Add a separate, random, HttpOnly browser marker cookie.
const oldSessionCookie = `function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return \`bm_session=\${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=\${maxAge}\${secure ? '; Secure' : ''}\`;
}`;
const newSessionCookie = oldSessionCookie + `

// BERSERK_BROWSER_CLIENTS_V1: a browser marker is for connection recognition only,
// never an authentication credential or a replacement for bm_session.
function browserClientCookie(token, maxAge = 365 * 86400) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return \`bm_client=\${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=\${maxAge}\${secure ? '; Secure' : ''}\`;
}`;
server = replaceExactlyOnce(server, oldSessionCookie, newSessionCookie, 'sessionCookie');

// 3) Additive database migration. Existing accounts/sessions are preserved.
const oldSessionIndex = `db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');`;
const newSessionIndex = oldSessionIndex + `
// BERSERK_BROWSER_CLIENTS_V1: one session may be observed from several browsers.
db.exec(\`
  CREATE TABLE IF NOT EXISTS session_clients (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_hash TEXT NOT NULL,
    device_name TEXT NOT NULL DEFAULT 'Unknown device',
    user_agent TEXT NOT NULL DEFAULT '',
    ip_address TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    UNIQUE(session_id, client_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_session_clients_user_session
    ON session_clients(user_id, session_id);
\`);`;
server = replaceExactlyOnce(server, oldSessionIndex, newSessionIndex, 'sessions indexes');

// 4) Recognize/create a browser connection on the first authenticated API request.
const oldRouteStart = `  const pathname = url.pathname;
  const user = getUser(req);
  if (method !== 'GET' && req.headers.origin) {`;
const newRouteStart = `  const pathname = url.pathname;
  const user = getUser(req);

  // BERSERK_BROWSER_CLIENTS_V1: bm_client identifies a browser connection only.
  // Copying bm_session alone into another browser creates a separate connection record.
  if (user) {
    let browserClientToken = cookieValue(req, 'bm_client');
    if (!/^[A-Za-z0-9_-]{43}$/.test(browserClientToken)) {
      browserClientToken = crypto.randomBytes(32).toString('base64url');
      res.__bmSetCookies = [browserClientCookie(browserClientToken)];
    }
    const browserClientHash = hashToken(browserClientToken);
    const browserNow = Date.now();
    const details = sessionDetails(req);
    const knownClient = db.prepare('SELECT id FROM session_clients WHERE session_id=? AND client_hash=?')
      .get(user.session_id, browserClientHash);
    if (knownClient) {
      db.prepare('UPDATE session_clients SET last_seen_at=?, device_name=?, user_agent=?, ip_address=? WHERE id=? AND last_seen_at<?')
        .run(browserNow, details.deviceName, details.userAgent, details.ipAddress, knownClient.id, browserNow - 60_000);
    } else {
      db.prepare('INSERT INTO session_clients(id,session_id,user_id,client_hash,device_name,user_agent,ip_address,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, user.session_id, user.id, browserClientHash, details.deviceName, details.userAgent, details.ipAddress, browserNow, browserNow);
    }
    req.bmClientHash = browserClientHash;
  }

  if (method !== 'GET' && req.headers.origin) {`;
server = replaceExactlyOnce(server, oldRouteStart, newRouteStart, 'routeApi authenticated-user setup');

// 5) Return browser connections nested under each parent account session.
const oldSessionsGet = `  if (pathname === '/api/auth/sessions' && method === 'GET') {
    requireAuth(user);
    const now = Date.now();
    const rows = db.prepare('SELECT id, device_name, user_agent, ip_address, created_at, last_seen_at, expires_at FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY COALESCE(last_seen_at, created_at) DESC')
      .all(user.id, now);
    const sessions = rows.map(row => ({
      id: row.id,
      deviceName: row.device_name,
      userAgent: row.user_agent,
      ipAddress: row.ip_address,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      current: row.id === user.session_id
    }));
    return sendJson(res, 200, { currentSessionId: user.session_id, sessions });
  }`;
const newSessionsGet = `  if (pathname === '/api/auth/sessions' && method === 'GET') {
    requireAuth(user);
    const now = Date.now();
    const rows = db.prepare('SELECT id, device_name, user_agent, ip_address, created_at, last_seen_at, expires_at FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY COALESCE(last_seen_at, created_at) DESC')
      .all(user.id, now);
    const clientRows = db.prepare(\`
      SELECT sc.id, sc.session_id, sc.device_name, sc.user_agent, sc.ip_address,
             sc.created_at, sc.last_seen_at, sc.client_hash
      FROM session_clients sc
      JOIN sessions s ON s.id=sc.session_id
      WHERE sc.user_id=? AND s.revoked_at IS NULL AND s.expires_at>?
      ORDER BY COALESCE(sc.last_seen_at, sc.created_at) DESC
    \`).all(user.id, now);
    const clientsBySession = new Map();
    for (const client of clientRows) {
      if (!clientsBySession.has(client.session_id)) clientsBySession.set(client.session_id, []);
      clientsBySession.get(client.session_id).push({
        id: client.id,
        deviceName: client.device_name,
        userAgent: client.user_agent,
        ipAddress: client.ip_address,
        createdAt: client.created_at,
        lastSeenAt: client.last_seen_at,
        current: client.client_hash === req.bmClientHash
      });
    }
    const sessions = rows.map(row => ({
      id: row.id,
      deviceName: row.device_name,
      userAgent: row.user_agent,
      ipAddress: row.ip_address,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      current: row.id === user.session_id,
      clients: clientsBySession.get(row.id) || []
    }));
    return sendJson(res, 200, { currentSessionId: user.session_id, sessions });
  }`;
server = replaceExactlyOnce(server, oldSessionsGet, newSessionsGet, 'sessions GET endpoint');

// 6) Render each browser connection and make the consequence of revocation explicit.
const appStart = app.indexOf('function renderSecuritySessions(data) {');
const appEndMarker = '\n\nasync function loadSecuritySessions() {';
const appEnd = app.indexOf(appEndMarker, appStart);
if (appStart < 0 || appEnd < 0) fail('Не найден блок renderSecuritySessions в app.js. Файлы не изменены.');
const newRender = `// BERSERK_BROWSER_CLIENTS_UI_V1
function renderSecuritySessions(data) {
  const list = document.getElementById('securitySessionsList');
  const status = document.getElementById('securitySessionsStatus');
  const revokeOthersButton = document.getElementById('securityRevokeOthersBtn');
  if (!list) return;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  securitySessionsCache = sessions;
  const otherSessionCount = sessions.filter(session => !session.current).length;
  const connectionCount = sessions.reduce((sum, session) => sum + (Array.isArray(session.clients) ? session.clients.length : 0), 0);
  if (revokeOthersButton) revokeOthersButton.disabled = otherSessionCount === 0;
  if (status) {
    status.textContent = 'Активных сессий: ' + sessions.length + '. Обнаружено браузерных подключений: ' + connectionCount +
      '. Если несколько браузеров используют один токен, завершение подключения завершит всю общую сессию.';
  }
  if (!sessions.length) {
    list.innerHTML = '<p class="empty-state">Активных сессий не найдено.</p>';
    return;
  }
  list.innerHTML = sessions.map(session => {
    const created = escapeHtml(formatSecurityDate(session.createdAt));
    const currentTag = session.current
      ? '<span style="display:inline-block;color:var(--success, #35c98a);font-size:.78rem;font-weight:600;margin-top:5px;">Текущая сессия</span>'
      : '';
    const clients = Array.isArray(session.clients) ? session.clients : [];
    const clientsMarkup = clients.length
      ? '<div style="display:grid;gap:9px;margin-top:12px;">' + clients.map(client => {
          const label = escapeHtml(getSecurityDeviceLabel(client));
          const firstSeen = escapeHtml(formatSecurityDate(client.createdAt));
          const lastSeen = escapeHtml(formatSecurityDate(client.lastSeenAt));
          const ip = client.ipAddress
            ? '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">IP: ' + escapeHtml(client.ipAddress) + '</div>'
            : '';
          const clientCurrent = client.current
            ? '<span style="display:inline-block;color:var(--success, #35c98a);font-size:.76rem;font-weight:600;margin-top:4px;">Этот браузер</span>'
            : '<span style="display:inline-block;color:var(--text-muted);font-size:.76rem;margin-top:4px;">Другое подключение</span>';
          const revokeButton = client.current ? '' :
            '<button type="button" class="btn btn-outline" data-security-revoke="' + escapeHtml(session.id) +
            '" data-security-client="' + escapeHtml(client.id) +
            '" style="white-space:nowrap;margin-top:7px;">Завершить всю сессию</button>';
          return '<div style="padding:10px;border:1px solid var(--border, rgba(255,255,255,.1));border-radius:9px;background:rgba(255,255,255,.02);">' +
            '<div style="font-weight:600;overflow-wrap:anywhere;">' + label + '</div>' +
            '<div style="color:var(--text-muted);font-size:.76rem;margin-top:4px;">Подключение обнаружено: ' + firstSeen + '</div>' +
            '<div style="color:var(--text-muted);font-size:.76rem;margin-top:3px;">Последняя активность: ' + lastSeen + '</div>' +
            ip + clientCurrent + (revokeButton ? '<div>' + revokeButton + '</div>' : '') +
            '</div>';
        }).join('') + '</div>'
      : '<div style="color:var(--text-muted);font-size:.8rem;margin-top:8px;">' +
        escapeHtml(getSecurityDeviceLabel(session)) +
        (session.ipAddress ? ' · IP: ' + escapeHtml(session.ipAddress) : '') +
        '<br>Последняя активность: ' + escapeHtml(formatSecurityDate(session.lastSeenAt)) +
        '</div>' +
        (!session.current ? '<button type="button" class="btn btn-outline" data-security-revoke="' + escapeHtml(session.id) +
          '" style="white-space:nowrap;margin-top:8px;">Завершить сессию</button>' : '');
    return '<article style="padding:14px;border:1px solid var(--border, rgba(255,255,255,.12));border-radius:12px;background:rgba(255,255,255,.025);">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap;">' +
      '<div style="font-weight:600;">Сессия · вход ' + created + '</div>' + currentTag + '</div>' +
      clientsMarkup +
      '</article>';
  }).join('');
}`;
app = app.slice(0, appStart) + newRender + app.slice(appEnd);

// 7) Confirm that the user understands a shared-token revoke ends every browser using it.
const oldRevokeHandler = `  const sessionId = button.getAttribute('data-security-revoke') || '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  if (!window.confirm('Завершить эту сессию? Устройство потеряет доступ к аккаунту.')) return;
  button.disabled = true;
  try {
    await apiRequest('/api/auth/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    showToast('Сессия завершена.', 'success');
    await loadSecuritySessions();`;
const newRevokeHandler = `  const sessionId = button.getAttribute('data-security-revoke') || '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  const wasCurrentSession = securitySessionsCache.some(session => session.id === sessionId && session.current);
  const confirmation = button.hasAttribute('data-security-client')
    ? 'Завершить всю сессию, в которой обнаружено это браузерное подключение? Все браузеры с тем же токеном, включая текущий, потеряют доступ.'
    : 'Завершить эту сессию? Все браузеры, использующие её токен, потеряют доступ.';
  if (!window.confirm(confirmation)) return;
  button.disabled = true;
  try {
    await apiRequest('/api/auth/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    if (wasCurrentSession) {
      await logout();
      return;
    }
    showToast('Сессия завершена. Все подключения с её токеном потеряли доступ.', 'success');
    await loadSecuritySessions();`;
app = replaceExactlyOnce(app, oldRevokeHandler, newRevokeHandler, 'session revoke click handler');

const oldRevokeOthersConfirm = `  if (!window.confirm('Завершить все сессии, кроме текущего устройства?')) return;`;
const newRevokeOthersConfirm = `  if (!window.confirm('Завершить все остальные сессии? Браузеры, использующие текущую сессию и её токен, останутся подключёнными.')) return;`;
app = replaceExactlyOnce(app, oldRevokeOthersConfirm, newRevokeOthersConfirm, 'revoke-others confirmation');

// Validate that all expected replacements were made before touching project files.
if (!server.includes('BERSERK_BROWSER_CLIENTS_V1') ||
    !app.includes('BERSERK_BROWSER_CLIENTS_UI_V1') ||
    !server.includes('CREATE TABLE IF NOT EXISTS session_clients')) {
  fail('Внутренняя проверка патча не пройдена. Файлы не изменены.');
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const serverBackup = SERVER + '.before-browser-clients-' + stamp + '.bak';
const appBackup = APP + '.before-browser-clients-' + stamp + '.bak';

try {
  fs.copyFileSync(SERVER, serverBackup, fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(APP, appBackup, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(SERVER, server, 'utf8');
  fs.writeFileSync(APP, app, 'utf8');
} catch (error) {
  // Restore originals if a write fails after backups were created.
  try { if (fs.existsSync(serverBackup)) fs.copyFileSync(serverBackup, SERVER); } catch {}
  try { if (fs.existsSync(appBackup)) fs.copyFileSync(appBackup, APP); } catch {}
  fail('Не удалось записать изменения; исходники восстановлены из резервных копий. ' + error.message);
}

console.log('SUCCESS: учёт браузерных подключений установлен.');
console.log('Backups:');
console.log('  ' + path.basename(serverBackup));
console.log('  ' + path.basename(appBackup));
console.log('Далее проверь синтаксис: node --check server.js && node --check app.js');
console.log('Затем перезапусти Berserk Market.');
