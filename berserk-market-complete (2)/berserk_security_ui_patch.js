'use strict';

// Berserk Market: add the account security/session management interface.
// Place this file next to index.html, app.js, and server.js, then run:
//   node berserk_security_ui_patch.js

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = __dirname;
const appPath = path.join(root, 'app.js');
const htmlPath = path.join(root, 'index.html');
const serverPath = path.join(root, 'server.js');
const marker = 'BERSERK_SECURITY_UI_V1';

function occurrences(source, text) {
  return source.split(text).length - 1;
}

function replaceOnce(source, oldText, newText, label) {
  const count = occurrences(source, oldText);
  if (count !== 1) {
    throw new Error('Не удалось однозначно найти участок «' + label + '» (найдено: ' + count + ', ожидалось: 1). Файлы не изменены.');
  }
  return source.replace(oldText, newText);
}

function backupPath(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return file + '.before-security-ui-' + stamp + '.bak';
}

function writeTemp(file, content) {
  const temp = file + '.security-ui.tmp' + path.extname(file);
  fs.writeFileSync(temp, content, 'utf8');
  return temp;
}

function installPair(appTemp, htmlTemp, appBackup, htmlBackup) {
  const appOld = appPath + '.security-ui.old';
  const htmlOld = htmlPath + '.security-ui.old';
  let appMoved = false;
  let htmlMoved = false;
  try {
    fs.renameSync(appPath, appOld);
    appMoved = true;
    fs.renameSync(htmlPath, htmlOld);
    htmlMoved = true;
    fs.renameSync(appTemp, appPath);
    fs.renameSync(htmlTemp, htmlPath);
    fs.rmSync(appOld, { force: true });
    fs.rmSync(htmlOld, { force: true });
  } catch (error) {
    // Restore both originals if installation of either file fails.
    try { if (fs.existsSync(appOld)) { fs.rmSync(appPath, { force: true }); fs.renameSync(appOld, appPath); } } catch {}
    try { if (fs.existsSync(htmlOld)) { fs.rmSync(htmlPath, { force: true }); fs.renameSync(htmlOld, htmlPath); } } catch {}
    throw error;
  } finally {
    fs.rmSync(appTemp, { force: true });
    fs.rmSync(htmlTemp, { force: true });
  }
}

try {
  for (const file of [appPath, htmlPath, serverPath]) {
    if (!fs.existsSync(file)) throw new Error('Не найден файл ' + path.basename(file) + '. Помести установщик в рабочую папку Berserk Market рядом с файлами проекта.');
  }

  let app = fs.readFileSync(appPath, 'utf8');
  let html = fs.readFileSync(htmlPath, 'utf8');
  const server = fs.readFileSync(serverPath, 'utf8');

  if (app.includes(marker) || html.includes(marker)) {
    throw new Error('Интерфейс безопасности уже установлен. Повторно запускать установщик не нужно.');
  }

  // Do not install UI controls unless the matching server routes are present.
  const requiredRoutes = [
    "if (pathname === '/api/auth/sessions' && method === 'GET')",
    "if (pathname === '/api/auth/sessions/revoke-others' && method === 'POST')",
    "const sessionRevokeMatch = pathname.match"
  ];
  for (const route of requiredRoutes) {
    if (!server.includes(route)) throw new Error('В server.js не найден ожидаемый API-маршрут управления сессиями. Интерфейс не установлен.');
  }

  for (const helper of ['async function apiRequest(', 'function escapeHtml(', 'function showToast(']) {
    if (!app.includes(helper)) throw new Error('В app.js не найдена необходимая функция: ' + helper + '. Файлы не изменены.');
  }

  // Add the visual section immediately before the existing order history.
  const ordersHeading = '          <h3 style="margin:24px 0 12px;">Мои заказы</h3>';
  const securityMarkup = `          <!-- ${marker} -->
          <section id="accountSecurityPanel" style="margin-top:26px;padding-top:22px;border-top:1px solid var(--border, rgba(255,255,255,.12));">
            <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
              <div>
                <h3 style="margin:0 0 6px;">Безопасность аккаунта</h3>
                <p style="color:var(--text-muted);font-size:.88rem;margin:0;">Устройства, на которых выполнен вход в ваш Berserk Market.</p>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" id="securityRefreshBtn" class="btn btn-outline">Обновить</button>
                <button type="button" id="securityRevokeOthersBtn" class="btn btn-outline">Завершить остальные</button>
              </div>
            </div>
            <p id="securitySessionsStatus" role="status" aria-live="polite" style="color:var(--text-muted);font-size:.82rem;margin:12px 0;">Загрузка списка устройств…</p>
            <div id="securitySessionsList" style="display:grid;gap:10px;"></div>
          </section>
`;
  html = replaceOnce(html, ordersHeading, securityMarkup + ordersHeading, 'заголовок истории заказов в index.html');

  // Attach event handlers inside the existing account setup function.
  const accountSetupEnd = "  document.getElementById('accountLogoutBtn')?.addEventListener('click', logout);\n}";
  const accountSetupReplacement = `  document.getElementById('accountLogoutBtn')?.addEventListener('click', logout);
  document.getElementById('securityRefreshBtn')?.addEventListener('click', loadSecuritySessions);
  document.getElementById('securityRevokeOthersBtn')?.addEventListener('click', revokeOtherSecuritySessions);
  document.getElementById('securitySessionsList')?.addEventListener('click', handleSecuritySessionListClick);
}`;
  app = replaceOnce(app, accountSetupEnd, accountSetupReplacement, 'конец setupAccount()');

  // Refresh the session list whenever the account UI is refreshed for an authenticated user.
  const refreshEnd = '  renderMyOrders();\n}\n\nfunction renderMyOrders() {';
  const refreshReplacement = `  renderMyOrders();
  if (currentUser) loadSecuritySessions();
  else {
    const securityList = document.getElementById('securitySessionsList');
    const securityStatus = document.getElementById('securitySessionsStatus');
    if (securityList) securityList.innerHTML = '';
    if (securityStatus) securityStatus.textContent = 'Войдите в аккаунт, чтобы просматривать устройства.';
  }
}

${marker}
let securitySessionsCache = [];

function formatSecurityDate(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Неизвестно';
  return new Date(timestamp).toLocaleString('ru-RU');
}

function getSecurityDeviceLabel(session) {
  const ua = String(session.userAgent || session.deviceName || '');
  if (!ua || ua === 'Unknown device') return 'Неизвестное устройство';
  let platform = 'Устройство';
  if (/Windows/i.test(ua)) platform = 'Windows';
  else if (/Android/i.test(ua)) platform = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) platform = 'iOS';
  else if (/Mac OS|Macintosh/i.test(ua)) platform = 'macOS';
  else if (/Linux/i.test(ua)) platform = 'Linux';
  let browser = 'Браузер не определён';
  let match;
  if ((match = ua.match(/YaBrowser\\/([0-9.]+)/i))) browser = 'Yandex Browser ' + match[1];
  else if ((match = ua.match(/Edg\\/([0-9.]+)/i))) browser = 'Microsoft Edge ' + match[1];
  else if ((match = ua.match(/Firefox\\/([0-9.]+)/i))) browser = 'Firefox ' + match[1];
  else if ((match = ua.match(/Chrome\\/([0-9.]+)/i))) browser = 'Chrome ' + match[1];
  else if (/Safari/i.test(ua)) browser = 'Safari';
  return platform + ' · ' + browser;
}

function renderSecuritySessions(data) {
  const list = document.getElementById('securitySessionsList');
  const status = document.getElementById('securitySessionsStatus');
  const revokeOthersButton = document.getElementById('securityRevokeOthersBtn');
  if (!list) return;
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];
  securitySessionsCache = sessions;
  const otherCount = sessions.filter(session => !session.current).length;
  if (revokeOthersButton) revokeOthersButton.disabled = otherCount === 0;
  if (status) status.textContent = 'Активных сессий: ' + sessions.length + '. Неизвестные устройства можно завершить отдельно.';
  if (!sessions.length) {
    list.innerHTML = '<p class="empty-state">Активных сессий не найдено.</p>';
    return;
  }
  list.innerHTML = sessions.map(session => {
    const label = escapeHtml(getSecurityDeviceLabel(session));
    const created = escapeHtml(formatSecurityDate(session.createdAt));
    const lastSeen = escapeHtml(formatSecurityDate(session.lastSeenAt));
    const ip = session.ipAddress ? '<div style="color:var(--text-muted);font-size:.78rem;margin-top:3px;">IP: ' + escapeHtml(session.ipAddress) + '</div>' : '';
    const currentTag = session.current
      ? '<span style="display:inline-block;color:var(--success, #35c98a);font-size:.78rem;font-weight:600;margin-top:5px;">Текущая сессия</span>'
      : '';
    const revokeButton = session.current
      ? ''
      : '<button type="button" class="btn btn-outline" data-security-revoke="' + escapeHtml(session.id) + '" style="white-space:nowrap;">Завершить</button>';
    return '<article style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;padding:14px;border:1px solid var(--border, rgba(255,255,255,.12));border-radius:12px;background:rgba(255,255,255,.025);">' +
      '<div style="min-width:0;flex:1;"><div style="font-weight:600;overflow-wrap:anywhere;">' + label + '</div>' +
      '<div style="color:var(--text-muted);font-size:.8rem;margin-top:5px;">Вход: ' + created + '</div>' +
      '<div style="color:var(--text-muted);font-size:.8rem;margin-top:3px;">Последняя активность: ' + lastSeen + '</div>' + ip + currentTag + '</div>' +
      (revokeButton ? '<div>' + revokeButton + '</div>' : '') +
      '</article>';
  }).join('');
}

async function loadSecuritySessions() {
  const list = document.getElementById('securitySessionsList');
  const status = document.getElementById('securitySessionsStatus');
  const refreshButton = document.getElementById('securityRefreshBtn');
  if (!list || !currentUser) return;
  if (refreshButton) refreshButton.disabled = true;
  if (status) status.textContent = 'Обновляем список устройств…';
  try {
    const data = await apiRequest('/api/auth/sessions');
    renderSecuritySessions(data);
  } catch (error) {
    if (status) status.textContent = error.message || 'Не удалось загрузить список устройств.';
    list.innerHTML = '<p class="empty-state">Не удалось получить список сессий. Нажмите «Обновить».</p>';
  } finally {
    if (refreshButton) refreshButton.disabled = false;
  }
}

async function handleSecuritySessionListClick(event) {
  const button = event.target.closest('button[data-security-revoke]');
  if (!button) return;
  const sessionId = button.getAttribute('data-security-revoke') || '';
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return;
  if (!window.confirm('Завершить эту сессию? Устройство потеряет доступ к аккаунту.')) return;
  button.disabled = true;
  try {
    await apiRequest('/api/auth/sessions/' + encodeURIComponent(sessionId), { method: 'DELETE' });
    showToast('Сессия завершена.', 'success');
    await loadSecuritySessions();
  } catch (error) {
    button.disabled = false;
    showToast(error.message || 'Не удалось завершить сессию.', 'error');
  }
}

async function revokeOtherSecuritySessions() {
  const button = document.getElementById('securityRevokeOthersBtn');
  if (!window.confirm('Завершить все сессии, кроме текущего устройства?')) return;
  if (button) button.disabled = true;
  try {
    const result = await apiRequest('/api/auth/sessions/revoke-others', { method: 'POST' });
    showToast('Завершено других сессий: ' + Number(result.revoked || 0), 'success');
    await loadSecuritySessions();
  } catch (error) {
    if (button) button.disabled = false;
    showToast(error.message || 'Не удалось завершить остальные сессии.', 'error');
  }
}

function renderMyOrders() {`;
  app = replaceOnce(app, refreshEnd, refreshReplacement, 'конец refreshAccountUI()');

  const appTemp = writeTemp(appPath, app);
  const htmlTemp = writeTemp(htmlPath, html);
  const check = spawnSync(process.execPath, ['--check', appTemp], { encoding: 'utf8' });
  if (check.status !== 0) {
    fs.rmSync(appTemp, { force: true });
    fs.rmSync(htmlTemp, { force: true });
    throw new Error('Проверка app.js не пройдена. Исходные файлы не изменены.\n' + (check.stderr || check.stdout || '')); 
  }

  // Create timestamped backups before replacing either project file.
  const appBackup = backupPath('app.js');
  const htmlBackup = backupPath('index.html');
  fs.copyFileSync(appPath, appBackup, fs.constants.COPYFILE_EXCL);
  try {
    fs.copyFileSync(htmlPath, htmlBackup, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    fs.rmSync(appBackup, { force: true });
    fs.rmSync(appTemp, { force: true });
    fs.rmSync(htmlTemp, { force: true });
    throw error;
  }

  installPair(appTemp, htmlTemp, appBackup, htmlBackup);

  console.log('УСПЕШНО: интерфейс безопасности добавлен в личный кабинет.');
  console.log('Резервная копия app.js: ' + path.basename(appBackup));
  console.log('Резервная копия index.html: ' + path.basename(htmlBackup));
  console.log('Добавлено: список устройств, текущая сессия, даты входа и активности, отзыв отдельной сессии и отзыв остальных сессий.');
  console.log('Проверка app.js прошла успешно. Теперь выполни: node --check app.js');
} catch (error) {
  console.error('\nОШИБКА: ' + error.message);
  process.exitCode = 1;
}
