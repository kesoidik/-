'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Tiny .env reader (no extra runtime dependencies required).
const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
  for (const rawLine of fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index < 1) continue;
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^([\"'])(.*)\1$/, '$2');
    if (!process.env[key]) process.env[key] = value;
  }
}

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const OWNER_EMAIL = String(process.env.OWNER_EMAIL || '').trim().toLowerCase();
const OWNER_PASSWORD = String(process.env.OWNER_PASSWORD || '');
const SESSION_DAYS = 30;
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const DEFAULT_TON_ADDRESS = 'UQAk6xAouiQGBkqE1t5roCbOQ8rMsomlhl9ekKQiTkpjn2Oy';
const NETWORKS = ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'];
const DEFAULT_PRODUCTS = [
  { id: 1, title: 'CS2 Prime Status Account', price: 1890, category: 'accounts', description: 'Полный прайм-статус, 5+ лет, чистая история. Мгновенная доставка после оплаты.', image: '', active: true },
  { id: 2, title: 'Steam Gift — Elden Ring', price: 2499, category: 'games', description: 'Лицензионный ключ Elden Ring (Steam). Регион: Россия + СНГ.', image: '', active: true },
  { id: 3, title: 'Discord Nitro 1 месяц', price: 399, category: 'keys', description: 'Подарочный код Discord Nitro Classic на 1 месяц.', image: '', active: true },
  { id: 4, title: 'Valorant VP 5350', price: 3200, category: 'other', description: 'Пополнение Valorant Points на аккаунт. Безопасно, через официальный магазин.', image: '', active: true },
  { id: 5, title: 'Telegram Stars', price: 1.5, category: 'telegram', description: 'Подарочные Telegram Stars. Укажите количество и username получателя.', image: '', active: true, special: 'stars' },
  { id: 6, title: 'Telegram Premium', price: 1290, category: 'telegram', description: 'Подписка Telegram Premium. Выберите срок: 3, 6, 12 или 24 месяца.', image: '', active: true, special: 'premium' },
  { id: 7, title: 'USDT', price: 0, priceTon: 5, category: 'crypto', description: 'Покупка USDT от $500. Чем больше сумма — тем выгоднее курс в TON.', image: '', active: true, networks: [...NETWORKS], special: 'usdt' }
];

const db = new DatabaseSync(path.join(DATA_DIR, 'berserk-market.sqlite'));
let OWNER_USER_ID = 0;
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,
    data TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    guest_token_hash TEXT,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
  CREATE INDEX IF NOT EXISTS idx_orders_guest_token_hash ON orders(guest_token_hash);
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// BERSERK_SESSION_MANAGEMENT_V1: extend sessions without deleting existing rows.
const sessionColumnNames = new Set(db.prepare('PRAGMA table_info(sessions)').all().map(column => column.name));
const sessionColumnDefinitions = [
  ['id', 'TEXT'],
  ['device_name', "TEXT NOT NULL DEFAULT 'Unknown device'"],
  ['user_agent', "TEXT NOT NULL DEFAULT ''"],
  ['ip_address', "TEXT NOT NULL DEFAULT ''"],
  ['last_seen_at', 'INTEGER'],
  ['revoked_at', 'INTEGER']
];
for (const [columnName, definition] of sessionColumnDefinitions) {
  if (!sessionColumnNames.has(columnName)) {
    db.exec('ALTER TABLE sessions ADD COLUMN ' + columnName + ' ' + definition);
  }
}
const sessionsNeedingId = db.prepare("SELECT token_hash, created_at FROM sessions WHERE id IS NULL OR id = ''").all();
const assignLegacySessionId = db.prepare('UPDATE sessions SET id=?, last_seen_at=COALESCE(last_seen_at, created_at) WHERE token_hash=?');
for (const row of sessionsNeedingId) assignLegacySessionId.run(crypto.randomUUID(), row.token_hash);
db.prepare('UPDATE sessions SET last_seen_at=created_at WHERE last_seen_at IS NULL').run();
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_id ON sessions(id)');
db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id)');
// BERSERK_BROWSER_CLIENTS_V1: one session may be observed from several browsers.
db.exec(`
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
`);
// BERSERK_ACCOUNT_IDENTITY_V1: additive account profile fields; users.id remains immutable.
const userColumnNames = new Set(db.prepare('PRAGMA table_info(users)').all().map(column => column.name));
const userColumnDefinitions = [
  ['backup_email', 'TEXT'],
  ['backup_email_verified_at', 'INTEGER'],
  ['email_verified_at', 'INTEGER'],
  ['password_changed_at', 'INTEGER'],
  ['email_changed_at', 'INTEGER'],
  ['backup_email_changed_at', 'INTEGER'],
  ['login_locked', 'INTEGER NOT NULL DEFAULT 0'],
  ['totp_secret_enc', 'TEXT'],
  ['totp_pending_secret_enc', 'TEXT'],
  ['totp_pending_expires_at', 'INTEGER'],
  ['totp_enabled', 'INTEGER NOT NULL DEFAULT 0'],
  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1'],
  ['root_session_id', 'TEXT'],
  ['root_client_hash', 'TEXT']
];
for (const [columnName, definition] of userColumnDefinitions) {
  if (!userColumnNames.has(columnName)) {
    db.exec('ALTER TABLE users ADD COLUMN ' + columnName + ' ' + definition);
  }
}

// BERSERK_ROOT_CLIENT_BINDING_V1: preserve the first known browser connection for legacy root sessions.
// A session token copied without its original bm_client marker must never inherit root-session exemptions.
db.prepare(`
  UPDATE users
  SET root_client_hash = (
    SELECT sc.client_hash
    FROM session_clients sc
    WHERE sc.user_id = users.id AND sc.session_id = users.root_session_id
    ORDER BY sc.created_at ASC, sc.id ASC
    LIMIT 1
  )
  WHERE root_session_id IS NOT NULL AND (root_client_hash IS NULL OR root_client_hash = '')
`).run();

db.exec(`
  CREATE TABLE IF NOT EXISTS root_webauthn_credentials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    root_session_id TEXT NOT NULL,
    credential_id TEXT NOT NULL UNIQUE,
    public_key_b64 TEXT NOT NULL,
    counter INTEGER NOT NULL DEFAULT 0,
    transports_json TEXT NOT NULL DEFAULT '[]',
    device_type TEXT NOT NULL,
    backed_up INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_root_webauthn_user_session
    ON root_webauthn_credentials(user_id, root_session_id);
  CREATE TABLE IF NOT EXISTS root_browser_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    root_session_id TEXT NOT NULL,
    client_hash TEXT NOT NULL,
    public_key_jwk TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_used_at INTEGER,
    UNIQUE(user_id, root_session_id)
  );
  CREATE TABLE IF NOT EXISTS root_webauthn_challenges (
    challenge_id TEXT PRIMARY KEY,
    challenge TEXT NOT NULL,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    client_hash TEXT NOT NULL,
    purpose TEXT NOT NULL,
    scope TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_root_webauthn_challenges_expiry
    ON root_webauthn_challenges(expires_at);
  CREATE TABLE IF NOT EXISTS root_webauthn_proofs (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    client_hash TEXT NOT NULL,
    scope TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_root_webauthn_proofs_expiry
    ON root_webauthn_proofs(expires_at);
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS totp_recovery_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(user_id, code_hash)
  );
  CREATE INDEX IF NOT EXISTS idx_totp_recovery_user ON totp_recovery_codes(user_id);
  CREATE TABLE IF NOT EXISTS auth_challenges (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_challenges_expiry ON auth_challenges(expires_at);
`);
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_backup_email_unique ON users(LOWER(backup_email)) WHERE backup_email IS NOT NULL AND backup_email <> ''");

// Upgrade databases created by earlier authenticated-only versions.
// A guest order has no user_id; its private browser token is stored as a hash only.
const orderColumns = db.prepare('PRAGMA table_info(orders)').all();
const userIdColumn = orderColumns.find(column => column.name === 'user_id');
if ((userIdColumn && Number(userIdColumn.notnull) === 1) || !orderColumns.some(column => column.name === 'guest_token_hash')) {
  db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;');
  try {
    db.exec(`
      CREATE TABLE orders_migrated (
        id TEXT PRIMARY KEY,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        guest_token_hash TEXT,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO orders_migrated(id,user_id,guest_token_hash,data,created_at)
        SELECT id,user_id,NULL,data,created_at FROM orders;
      DROP TABLE orders;
      ALTER TABLE orders_migrated RENAME TO orders;
      CREATE INDEX IF NOT EXISTS idx_orders_user_id ON orders(user_id);
      CREATE INDEX IF NOT EXISTS idx_orders_guest_token_hash ON orders(guest_token_hash);
    `);
    db.exec('COMMIT;');
  } catch (error) {
    db.exec('ROLLBACK;');
    throw error;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

if (db.prepare('SELECT COUNT(*) AS n FROM products').get().n === 0) {
  const insert = db.prepare('INSERT INTO products(id, data, updated_at) VALUES (?, ?, ?)');
  const now = Date.now();
  for (const product of DEFAULT_PRODUCTS) insert.run(product.id, JSON.stringify(product), now);
}
if (!db.prepare('SELECT value FROM settings WHERE key = ?').get('tonAddress')) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run('tonAddress', DEFAULT_TON_ADDRESS);
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.webm': 'video/webm', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
const rateBuckets = new Map();
let rateCleanupCounter = 0;

function sendJson(res, status, payload, headers = {}) {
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
}
function readBody(req, maxBytes = 4 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = ''; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) { reject(Object.assign(new Error('Слишком большой запрос'), { status: 413 })); req.destroy(); return; }
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function safeEqual(a, b) {
  const aa = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${digest}`;
}
function verifyPassword(password, stored) {
  const [salt, digest] = String(stored || '').split(':');
  if (!salt || !digest) return false;
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  return safeEqual(candidate, digest);
}
// BERSERK_TOTP_V1: RFC 6238 TOTP with encrypted-at-rest secrets and one-time recovery codes.
function totpEncryptionKey() {
  const key = Buffer.from(String(process.env.TOTP_ENCRYPTION_KEY || ''), 'base64');
  if (key.length !== 32) throw new Error('TOTP_ENCRYPTION_KEY is missing or invalid in .env');
  return key;
}
function encryptTotpSecret(secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', totpEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(secret), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join(':');
}
function decryptTotpSecret(payload) {
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Invalid encrypted TOTP secret');
  const decipher = crypto.createDecipheriv('aes-256-gcm', totpEncryptionKey(), Buffer.from(parts[1], 'base64url'));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8');
}
function base32Encode(buffer) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}
function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = String(input || '').toUpperCase().replace(/[=\s-]/g, '');
  let bits = 0;
  let value = 0;
  const output = [];
  for (const character of clean) {
    const index = alphabet.indexOf(character);
    if (index < 0) throw new Error('Invalid Base32 TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}
function matchingTotpCounter(secret, code, now = Date.now(), lastCounter = -1) {
  const supplied = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(supplied)) return null;
  const current = Math.floor(Number(now) / 30000);
  for (const counter of [current - 1, current, current + 1]) {
    if (counter < 0 || counter <= Number(lastCounter)) continue;
    const message = Buffer.alloc(8);
    message.writeBigUInt64BE(BigInt(counter));
    const digest = crypto.createHmac('sha1', secret).update(message).digest();
    const offset = digest[digest.length - 1] & 15;
    const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
    const expected = String(binary % 1000000).padStart(6, '0');
    if (safeEqual(supplied, expected)) return counter;
  }
  return null;
}
function consumeTotpCode(userId, code) {
  const row = db.prepare('SELECT totp_secret_enc, totp_last_counter FROM users WHERE id=? AND totp_enabled=1').get(userId);
  if (!row || !row.totp_secret_enc) return false;
  let counter;
  try { counter = matchingTotpCounter(base32Decode(decryptTotpSecret(row.totp_secret_enc)), code, Date.now(), row.totp_last_counter); }
  catch { return false; }
  if (counter == null) return false;
  const result = db.prepare('UPDATE users SET totp_last_counter=? WHERE id=? AND totp_enabled=1 AND totp_last_counter<?')
    .run(counter, userId, counter);
  return result.changes === 1;
}
function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}
function consumeRecoveryCode(userId, code) {
  const normalized = normalizeRecoveryCode(code);
  if (!/^[A-F0-9]{20}$/.test(normalized)) return false;
  const result = db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=? AND code_hash=?')
    .run(userId, hashToken(normalized));
  return result.changes === 1;
}
function consumeTotpOrRecoveryCode(userId, code) {
  if (consumeTotpCode(userId, code)) return 'totp';
  if (consumeRecoveryCode(userId, code)) return 'recovery';
  return '';
}

// Create or repair the configured owner account exactly once per database.
// The password is immediately converted to a scrypt hash; it is never stored in SQLite as plaintext.
function bootstrapOwnerAccount() {
  const storedOwner = db.prepare('SELECT value FROM settings WHERE key=?').get('ownerUserId');
  let ownerId = Number(storedOwner?.value || 0);
  let owner = ownerId ? db.prepare('SELECT id,email FROM users WHERE id=?').get(ownerId) : null;

  // A configured owner ID must never silently point to a missing account or be replaced.
  if (ownerId && !owner) throw new Error('Сохранённый ID владельца не найден в таблице users. Требуется ручная проверка базы данных.');

  // First bootstrap only: find the configured owner by email or create that account.
  // After ownerUserId is saved, email and password may change without changing account identity.
  if (!owner) {
    if (!OWNER_EMAIL) return;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(OWNER_EMAIL)) {
      throw new Error('OWNER_EMAIL в .env имеет некорректный формат');
    }
    owner = db.prepare('SELECT id,email FROM users WHERE email=?').get(OWNER_EMAIL);
    if (owner) {
      ownerId = Number(owner.id);
    } else {
      if (OWNER_PASSWORD.length < 10 || OWNER_PASSWORD.length > 200) {
        throw new Error('Для первоначального создания владельца OWNER_PASSWORD должен содержать от 10 до 200 символов');
      }
      const result = db.prepare('INSERT INTO users(email,password_hash,role,created_at) VALUES(?,?,?,?)')
        .run(OWNER_EMAIL, hashPassword(OWNER_PASSWORD), 'admin', Date.now());
      ownerId = Number(result.lastInsertRowid);
    }
  }

  if (!Number.isSafeInteger(ownerId) || ownerId < 1) throw new Error('Не удалось определить постоянный ID владельца');
  OWNER_USER_ID = ownerId;
  db.prepare("UPDATE users SET role='admin' WHERE id=?").run(OWNER_USER_ID);
  db.prepare("UPDATE users SET role='customer' WHERE role='admin' AND id<>?").run(OWNER_USER_ID);
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('ownerUserId', String(OWNER_USER_ID));
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('ownerBootstrapCompleted', '1');
  console.log(`Аккаунт владельца проверен: ID ${OWNER_USER_ID}`);
}
bootstrapOwnerAccount();
function cookieValue(req, name) {
  const cookies = String(req.headers.cookie || '').split(';');
  for (const item of cookies) {
    const index = item.indexOf('=');
    if (index < 0) continue;
    if (item.slice(0, index).trim() === name) {
      try { return decodeURIComponent(item.slice(index + 1).trim()); }
      catch { return ''; }
    }
  }
  return '';
}
function sessionCookie(token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return `bm_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

// BERSERK_BROWSER_CLIENTS_V1: a browser marker is for connection recognition only,
// never an authentication credential or a replacement for bm_session.
function browserClientCookie(token, maxAge = 365 * 86400) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return `bm_client=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function guestCookie(token, maxAge = 365 * 86400) {
  const secure = process.env.NODE_ENV === 'production' || process.env.COOKIE_SECURE === 'true';
  return `bm_guest=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function guestTokenHash(req) {
  const token = cookieValue(req, 'bm_guest');
  return token ? hashToken(token) : '';
}
function createGuestToken() {
  return crypto.randomBytes(32).toString('base64url');
}
function linkGuestOrdersToUser(req, userId) {
  const hash = guestTokenHash(req);
  if (!hash) return;
  db.prepare('UPDATE orders SET user_id=?, guest_token_hash=NULL WHERE guest_token_hash=?').run(userId, hash);
}
function publicUser(user) {
  return user ? {
    id: user.id,
    accountId: `BM-${String(user.id).padStart(8, '0')}`,
    email: user.email,
    role: user.role,
    isAdmin: user.role === 'admin'
  } : null;
}
function sessionDetails(req) {
  const userAgent = String(req.headers['user-agent'] || 'Unknown browser').slice(0, 512);
  const ipAddress = String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
  return {
    id: crypto.randomUUID(),
    deviceName: userAgent.slice(0, 160) || 'Unknown device',
    userAgent,
    ipAddress
  };
}

function getUser(req) {
  const token = cookieValue(req, 'bm_session');
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare(`SELECT u.id, u.email, u.role, u.root_session_id, u.root_client_hash, s.id AS session_id, s.created_at AS session_created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>? AND s.revoked_at IS NULL`).get(tokenHash, Date.now());
  if (!row) return null;
  // Only the configured owner email can retain the administrator role.
  // Matching email alone must never silently elevate an existing customer account.
  const validAdminRole = row.role === 'admin' && Number(row.id) === OWNER_USER_ID;
  const effectiveRole = validAdminRole ? 'admin' : 'customer';
  if (row.role !== effectiveRole) db.prepare('UPDATE users SET role=? WHERE id=?').run(effectiveRole, row.id);
  row.role = effectiveRole;
  const now = Date.now();
  db.prepare('UPDATE sessions SET last_seen_at=? WHERE id=? AND (last_seen_at IS NULL OR last_seen_at<?)')
    .run(now, row.session_id, now - 60_000);
  return row;
}
function requireAuth(user) {
  if (!user) throw Object.assign(new Error('Войдите в аккаунт'), { status: 401, sessionInvalid: true });
}
let rootWebAuthnModulePromise;
async function getRootWebAuthnModule() {
  if (!rootWebAuthnModulePromise) rootWebAuthnModulePromise = import('@simplewebauthn/server');
  return rootWebAuthnModulePromise;
}
function getRootWebAuthnContext(req) {
  const forwardedProto = req.headers['x-forwarded-proto'];
  const protocol = forwardedProto
    ? String(forwardedProto).split(',')[0].trim()
    : (req.socket?.encrypted || process.env.NODE_ENV === 'production' ? 'https' : 'http');
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const expectedOrigin = String(process.env.WEBAUTHN_ORIGIN || (host ? protocol + '://' + host : '')).replace(/\/+$/, '');
  const requestOrigin = String(req.headers.origin || '');
  if (!expectedOrigin || !requestOrigin || requestOrigin !== expectedOrigin) {
    throw Object.assign(new Error('WebAuthn разрешён только с основного адреса сайта. Проверьте WEBAUTHN_ORIGIN.'), { status: 403 });
  }
  let rpID;
  try { rpID = String(process.env.WEBAUTHN_RP_ID || new URL(expectedOrigin).hostname).trim().toLowerCase(); }
  catch { throw Object.assign(new Error('Некорректная настройка WEBAUTHN_ORIGIN.'), { status: 500 }); }
  if (!rpID) throw Object.assign(new Error('Не удалось определить WebAuthn RP ID.'), { status: 500 });
  return { expectedOrigin, rpID };
}
function saveRootWebAuthnChallenge(user, req, purpose, scope, challenge) {
  const now = Date.now();
  db.prepare('DELETE FROM root_webauthn_challenges WHERE expires_at<=?').run(now);
  const challengeId = crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO root_webauthn_challenges(challenge_id,challenge,user_id,session_id,client_hash,purpose,scope,expires_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(challengeId, challenge, user.id, user.session_id, req.bmClientHash || '', purpose, scope || '', now + 2 * 60 * 1000);
  return challengeId;
}
function readJsonArray(value) {
  try { const parsed = JSON.parse(String(value || '[]')); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}
async function requireSessionAge(req, user, minimumAgeMs, message) {
  requireAuth(user);
  const isRootSession = Boolean(user.root_session_id && user.session_id === user.root_session_id);
  const rootClientMatches = Boolean(user.root_client_hash && user.client_hash && user.client_hash === user.root_client_hash);

  if (isRootSession && rootClientMatches) {
    const credential = db.prepare('SELECT credential_id, transports_json, device_type, backed_up FROM root_webauthn_credentials WHERE user_id=? AND root_session_id=?')
      .get(user.id, user.root_session_id);
    const browserKey = db.prepare('SELECT public_key_jwk FROM root_browser_keys WHERE user_id=? AND root_session_id=? AND client_hash=?')
      .get(user.id, user.root_session_id, user.client_hash);
    if (!credential || !browserKey || credential.device_type !== 'singleDevice' || Number(credential.backed_up) !== 0) {
      throw Object.assign(new Error('Для корневой сессии требуется зарегистрировать несинхронизируемый ключ устройства в разделе «Безопасность аккаунта». Без подтверждения ключом корневые ограничения не обходятся.'), { status: 403, rootWebAuthnSetupRequired: true });
    }

    const scope = String(req.method || 'GET').toUpperCase() + ':' + String(req.url || '').split('?')[0];
    const proofToken = String(req.headers['x-bm-root-proof'] || '');
    if (/^[A-Za-z0-9_-]{43}$/.test(proofToken)) {
      const proofHash = hashToken(proofToken);
      const proof = db.prepare('SELECT token_hash FROM root_webauthn_proofs WHERE token_hash=? AND user_id=? AND session_id=? AND client_hash=? AND scope=? AND expires_at>? AND used_at IS NULL')
        .get(proofHash, user.id, user.session_id, user.client_hash, scope, Date.now());
      if (proof) {
        const used = db.prepare('UPDATE root_webauthn_proofs SET used_at=? WHERE token_hash=? AND used_at IS NULL AND expires_at>?')
          .run(Date.now(), proofHash, Date.now());
        if (used.changes) return;
      }
    }

    const { generateAuthenticationOptions } = await getRootWebAuthnModule();
    const { rpID } = getRootWebAuthnContext(req);
    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: [{ id: credential.credential_id, transports: readJsonArray(credential.transports_json) }],
      userVerification: 'required'
    });
    const challengeId = saveRootWebAuthnChallenge(user, req, 'assert', scope, options.challenge);
    throw Object.assign(new Error('Подтвердите корневую сессию с помощью ключа устройства.'), {
      status: 428,
      rootWebAuthnRequired: true,
      rootWebAuthn: { challengeId, options, browserChallenge: options.challenge }
    });
  }

  // A different browser sharing a root session gets its own waiting period,
  // measured from when this browser marker was first seen, not from the old session login.
  const createdAt = isRootSession ? Number(user.client_created_at) : Number(user.session_created_at);
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    throw Object.assign(new Error('Не удалось проверить возраст подключения. Повторите вход.'), { status: 403 });
  }
  const remainingMs = minimumAgeMs - (Date.now() - createdAt);
  if (remainingMs > 0) {
    const remainingMinutes = Math.ceil(remainingMs / 60000);
    throw Object.assign(new Error(`${message} Осталось примерно ${remainingMinutes} мин.`), { status: 403 });
  }
}

async function requireAdmin(req, user) {
  requireAuth(user);
  if (user.role !== 'admin') throw Object.assign(new Error('Доступ разрешён только владельцу сайта'), { status: 403 });
  await requireSessionAge(req, user, 7 * 24 * 60 * 60 * 1000,
    'Административные действия с нового подключения доступны через 7 дней после его обнаружения.');
}

function normalizeRateLimitIp(value) {
  const ip = String(value || '').trim();
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
const TRUSTED_PROXY_IPS = new Set(
  String(process.env.TRUSTED_PROXY_IPS || '')
    .split(',')
    .map(normalizeRateLimitIp)
    .filter(Boolean)
);
function getRateLimitClientIp(req) {
  const remoteIp = normalizeRateLimitIp(req.socket?.remoteAddress || 'unknown');
  if (!TRUSTED_PROXY_IPS.has(remoteIp)) return remoteIp;

  // Only trust forwarded addresses when the direct TCP peer is explicitly trusted.
  // Walk the proxy chain from right to left until the first untrusted address.
  const forwarded = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map(normalizeRateLimitIp)
    .filter(Boolean);
  let clientIp = remoteIp;
  for (let i = forwarded.length - 1; i >= 0 && TRUSTED_PROXY_IPS.has(clientIp); i--) {
    clientIp = forwarded[i];
  }
  return clientIp || remoteIp;
}
function checkRateLimit(req, key, max = 12, windowMs = 10 * 60 * 1000) {
  const ip = getRateLimitClientIp(req);
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  let bucket = rateBuckets.get(bucketKey);
  if (!bucket || now >= bucket.resetAt) bucket = { start: now, count: 0, resetAt: now + windowMs };
  bucket.count++;
  rateBuckets.set(bucketKey, bucket);

  // Periodically remove expired entries so one-off IPs do not accumulate forever.
  rateCleanupCounter++;
  if (rateCleanupCounter >= 128 || rateBuckets.size > 5000) {
    rateCleanupCounter = 0;
    for (const [storedKey, storedBucket] of rateBuckets) {
      if (now >= storedBucket.resetAt) rateBuckets.delete(storedKey);
    }
  }

  if (bucket.count > max) throw Object.assign(new Error('\u0421\u043b\u0438\u0448\u043a\u043e\u043c \u043c\u043d\u043e\u0433\u043e \u043f\u043e\u043f\u044b\u0442\u043e\u043a. \u041f\u043e\u043f\u0440\u043e\u0431\u0443\u0439\u0442\u0435 \u043f\u043e\u0437\u0436\u0435.'), { status: 429 });
}
function validateWallet(value, network) {
  const wallet = String(value || '').trim();
  if (!wallet || wallet.length > 128) return false;
  if (network === 'ETH' || network === 'BNB' || network === 'BASE') return /^0x[a-fA-F0-9]{40}$/.test(wallet);
  if (network === 'TRX') return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(wallet);
  if (network === 'TON') return /^(?:[UE]Q[A-Za-z0-9_-]{46}|0:[a-fA-F0-9]{64})$/.test(wallet);
  if (network === 'SOL') {
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return false;
    const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const ch of wallet) { const d = alphabet.indexOf(ch); if (d < 0) return false; n = n * 58n + BigInt(d); }
    let bytes = 0; while (n > 0n) { n >>= 8n; bytes++; }
    for (const ch of wallet) { if (ch !== '1') break; bytes++; }
    return bytes === 32;
  }
  return false;
}
function cleanProduct(raw, id) {
  if (!raw || typeof raw !== 'object') throw Object.assign(new Error('Некорректное объявление'), { status: 400 });
  const title = String(raw.title || '').trim().slice(0, 120);
  const category = String(raw.category || 'other');
  const price = Number(raw.price);
  if (!title || !Number.isFinite(price) || price < 0 || !['games', 'accounts', 'keys', 'telegram', 'crypto', 'other'].includes(category)) {
    throw Object.assign(new Error('Проверьте название, категорию и цену'), { status: 400 });
  }
  const networks = [...new Set((Array.isArray(raw.networks) ? raw.networks : []).filter(n => NETWORKS.includes(n)))];
  const priceTon = raw.priceTon == null || raw.priceTon === '' ? null : Number(raw.priceTon);
  if (category === 'crypto' && networks.length === 0 && raw.special !== 'usdt') throw Object.assign(new Error('Для крипто-объявления выберите сеть'), { status: 400 });
  if (category === 'crypto' && raw.special !== 'usdt' && !(priceTon > 0)) throw Object.assign(new Error('Укажите цену в TON больше нуля'), { status: 400 });
  const image = typeof raw.image === 'string' ? raw.image.slice(0, 2_500_000) : '';
  return { ...raw, id, title, price, priceTon, category, networks: category === 'crypto' ? networks : [], active: raw.active !== false, description: String(raw.description || '').slice(0, 4000), image };
}
function getProduct(id) {
  const row = db.prepare('SELECT data FROM products WHERE id=?').get(Number(id));
  return row ? JSON.parse(row.data) : null;
}
function saveProduct(product) {
  db.prepare('INSERT INTO products(id,data,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
    .run(product.id, JSON.stringify(product), Date.now());
}
function listProducts(includeHidden = false) {
  const rows = db.prepare('SELECT data FROM products ORDER BY id ASC').all();
  return rows.map(r => JSON.parse(r.data)).filter(p => includeHidden || p.active);
}
function getTonAddress() {
  return db.prepare('SELECT value FROM settings WHERE key=?').get('tonAddress')?.value || DEFAULT_TON_ADDRESS;
}
function randomOrderId() { return `ORD-${crypto.randomBytes(7).toString('hex').toUpperCase()}`; }
function randomMemo() { return crypto.randomBytes(8).toString('hex').toUpperCase(); }
function getOrder(id) {
  const row = db.prepare('SELECT o.data, u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.id=?').get(id);
  if (!row) return null;
  return { ...JSON.parse(row.data), buyerEmail: row.buyer_email || '' };
}
function saveOrder(order, userId, guestHash = null) {
  db.prepare('INSERT INTO orders(id,user_id,guest_token_hash,data,created_at) VALUES(?,?,?,?,?)')
    .run(order.id, userId || null, guestHash || null, JSON.stringify(order), order.createdAt);
}
function updateOrder(order) {
  db.prepare('UPDATE orders SET data=? WHERE id=?').run(JSON.stringify(order), order.id);
}
function orderBelongsTo(orderId, user, guestHash = '') {
  const row = db.prepare('SELECT user_id, guest_token_hash FROM orders WHERE id=?').get(orderId);
  if (!row) return false;
  if (user?.role === 'admin') return true;
  if (user && row.user_id === user.id) return true;
  return !!guestHash && !!row.guest_token_hash && safeEqual(row.guest_token_hash, guestHash);
}
function getContactLinks() {
  const raw = db.prepare('SELECT value FROM settings WHERE key=?').get('contactLinks')?.value;
  try { return Array.isArray(JSON.parse(raw || '[]')) ? JSON.parse(raw || '[]') : []; }
  catch { return []; }
}
function cleanContactLinks(raw) {
  if (!Array.isArray(raw)) throw Object.assign(new Error('Список ссылок для связи должен быть массивом'), { status: 400 });
  if (raw.length > 12) throw Object.assign(new Error('Можно добавить не более 12 ссылок'), { status: 400 });
  const result = [];
  for (const item of raw) {
    const label = String(item?.label || '').trim().slice(0, 40);
    const urlValue = String(item?.url || '').trim().slice(0, 500);
    if (!label || !urlValue) continue;
    let parsed;
    try { parsed = new URL(urlValue); } catch { throw Object.assign(new Error(`Некорректная ссылка: ${label}`), { status: 400 }); }
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(parsed.protocol)) {
      throw Object.assign(new Error(`Недопустимый протокол ссылки: ${label}`), { status: 400 });
    }
    if (['https:', 'http:'].includes(parsed.protocol) && !parsed.hostname) {
      throw Object.assign(new Error(`В ссылке «${label}» отсутствует домен`), { status: 400 });
    }
    result.push({ label, url: urlValue });
  }
  return result;
}
function extractComment(inMsg) {
  const decoded = inMsg?.decoded_body || inMsg?.decodedBody || {};
  if (typeof decoded.comment === 'string') return decoded.comment.trim();
  if (typeof decoded.text === 'string') return decoded.text.trim();
  const mc = inMsg?.message_content || inMsg?.messageContent;
  if (mc?.decoded && typeof mc.decoded.comment === 'string') return mc.decoded.comment.trim();
  return '';
}
async function verifyTonOrder(order) {
  if (order.status === 'paid' || order.status === 'usdt_sent') return order;
  const tonAddress = getTonAddress();
  if (!validateWallet(tonAddress, 'TON')) throw Object.assign(new Error('В настройках сервера некорректный TON-адрес'), { status: 500 });
  const url = `https://tonapi.io/v2/blockchain/accounts/${encodeURIComponent(tonAddress)}/transactions?limit=100`;
  const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Object.assign(new Error(`TON API вернул ${response.status}`), { status: 502 });
  const data = await response.json();
  const txs = Array.isArray(data.transactions) ? data.transactions : (Array.isArray(data) ? data : []);
  const expectedNano = BigInt(Math.round(Number(order.tonAmount) * 1e9));
  const minTime = Math.floor(Number(order.createdAt) / 1000) - 30;
  for (const tx of txs) {
    const utime = Number(tx.utime || tx.now || 0);
    if (utime < minTime || tx.success === false || tx.aborted === true) continue;
    const inMsg = tx.in_msg || tx.inMsg;
    if (!inMsg) continue;
    let value;
    try { value = BigInt(inMsg.value || inMsg.amount || 0); } catch { continue; }
    if (value !== expectedNano) continue;
    if (String(extractComment(inMsg)).trim().toUpperCase() !== String(order.memo).trim().toUpperCase()) continue;
    const hash = tx.hash || tx.transaction_id?.hash || String(utime);
    const duplicate = db.prepare("SELECT id FROM orders WHERE id<>? AND json_extract(data, '$.txHash')=?").get(order.id, hash);
    if (duplicate) continue;
    order.status = 'paid';
    order.paidAt = Date.now();
    order.txHash = hash;
    updateOrder(order);
    return { ...order, verifiedByServer: true };
  }
  return { ...order, verifiedByServer: true };
}

async function routeApi(req, res, url) {
  const method = req.method || 'GET';
  const pathname = url.pathname;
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
    const knownClient = db.prepare('SELECT id, created_at FROM session_clients WHERE session_id=? AND client_hash=?')
      .get(user.session_id, browserClientHash);
    if (knownClient) {
      db.prepare('UPDATE session_clients SET last_seen_at=?, device_name=?, user_agent=?, ip_address=? WHERE id=? AND last_seen_at<?')
        .run(browserNow, details.deviceName, details.userAgent, details.ipAddress, knownClient.id, browserNow - 60_000);
    } else {
      db.prepare('INSERT INTO session_clients(id,session_id,user_id,client_hash,device_name,user_agent,ip_address,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, user.session_id, user.id, browserClientHash, details.deviceName, details.userAgent, details.ipAddress, browserNow, browserNow);
    }
    req.bmClientHash = browserClientHash;
    user.client_hash = browserClientHash;
    user.client_created_at = knownClient ? Number(knownClient.created_at) : browserNow;
  }

  if (method !== 'GET' && req.headers.origin) {
    const forwardedProto = req.headers['x-forwarded-proto'];
    const proto = forwardedProto ? String(forwardedProto).split(',')[0] : (process.env.NODE_ENV === 'production' ? 'https' : 'http');
    const expectedOrigin = `${proto}://${req.headers.host}`;
    if (req.headers.origin !== expectedOrigin) return sendJson(res, 403, { error: 'Запрос с другого источника запрещён' });
  }

  if (pathname === '/api/health' && method === 'GET') return sendJson(res, 200, { ok: true, database: 'sqlite' });

  if (pathname === '/api/auth/me' && method === 'GET') return sendJson(res, 200, { user: publicUser(user) });

    // BERSERK_SESSION_RENEWAL_V1: extend the same active session without resetting its security age.
  if (pathname === '/api/auth/session-renewal' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT created_at, expires_at FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?')
      .get(user.session_id, user.id, Date.now());
    if (!row) return sendJson(res, 401, { error: 'Текущая сессия завершена или истекла. Войдите заново.', sessionInvalid: true });
    const now = Date.now();
    return sendJson(res, 200, {
      sessionCreatedAt: row.created_at,
      expiresAt: row.expires_at,
      remainingMs: Math.max(0, Number(row.expires_at) - now)
    });
  }
  if (pathname === '/api/auth/session-renewal' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'session-renewal', 5);
    const body = await readBody(req, 16_000);
    const password = String(body.password || '');
    const credential = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!credential || !verifyPassword(password, credential.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль. Сессия не продлена.' });
    }
    if (Number(credential.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Для продления сессии требуется актуальный код 2FA или резервный код.' });
    }

    const oldToken = cookieValue(req, 'bm_session');
    if (!oldToken) return sendJson(res, 401, { error: 'Токен текущей сессии не найден. Войдите заново.' });
    const oldTokenHash = hashToken(oldToken);
    const newToken = crypto.randomBytes(32).toString('base64url');
    const newTokenHash = hashToken(newToken);
    const now = Date.now();
    const expiresAt = now + SESSION_DAYS * 86400000;

    // Rotate the bearer token in the existing row. Deliberately do NOT change created_at:
    // the two-hour and seven-day security restrictions continue from the original login.
    const result = db.prepare('UPDATE sessions SET token_hash=?, expires_at=?, last_seen_at=? WHERE id=? AND user_id=? AND token_hash=? AND revoked_at IS NULL AND expires_at>?')
      .run(newTokenHash, expiresAt, now, user.session_id, user.id, oldTokenHash, now);
    if (!result.changes) return sendJson(res, 409, { error: 'Сессия уже изменилась или истекла. Войдите заново.' });

    return sendJson(res, 200, { ok: true, expiresAt, sessionId: user.session_id }, {
      'Set-Cookie': sessionCookie(newToken, SESSION_DAYS * 86400)
    });
  }
  // BERSERK_TOTP_V1: setup is initiated from an already authenticated session; the secret is shown only once.
  if (pathname === '/api/auth/root-webauthn/status' && method === 'GET') {
    requireAuth(user);
    const credential = user.root_session_id && user.session_id === user.root_session_id
      ? db.prepare('SELECT device_type, backed_up, created_at, last_used_at FROM root_webauthn_credentials WHERE user_id=? AND root_session_id=?').get(user.id, user.root_session_id)
      : null;
    const browserKey = user.root_session_id && user.session_id === user.root_session_id
      ? db.prepare('SELECT created_at, last_used_at FROM root_browser_keys WHERE user_id=? AND root_session_id=? AND client_hash=?').get(user.id, user.root_session_id, req.bmClientHash || '')
      : null;
    const credentialRegistered = Boolean(credential && credential.device_type === 'singleDevice' && Number(credential.backed_up) === 0);
    const browserKeyRegistered = Boolean(browserKey);
    return sendJson(res, 200, {
      isRootSession: Boolean(user.root_session_id && user.session_id === user.root_session_id),
      rootClientKnown: Boolean(user.root_client_hash),
      currentBrowserIsRoot: Boolean(user.root_client_hash && user.client_hash === user.root_client_hash),
      credentialRegistered,
      browserKeyRegistered,
      registered: credentialRegistered && browserKeyRegistered,
      createdAt: credential?.created_at || null,
      lastUsedAt: credential?.last_used_at || null
    });
  }

  if (pathname === '/api/auth/root-webauthn/profile/rotate' && method === 'POST') {
    requireAuth(user);
    if (!user.root_session_id || user.session_id !== user.root_session_id ||
        !user.root_client_hash || user.root_client_hash !== req.bmClientHash) {
      return sendJson(res, 403, { error: 'Перевыпустить маркер можно только для текущего исходного подключения корневой сессии.' });
    }
    const credential = db.prepare('SELECT id FROM root_webauthn_credentials WHERE user_id=? AND root_session_id=?')
      .get(user.id, user.root_session_id);
    const browserKey = db.prepare('SELECT id FROM root_browser_keys WHERE user_id=? AND root_session_id=? AND client_hash=?')
      .get(user.id, user.root_session_id, req.bmClientHash);
    if (!credential || !browserKey) {
      return sendJson(res, 409, { error: 'Корневые ключи ещё не зарегистрированы. Перевыпуск маркера недоступен.' });
    }
    const newToken = crypto.randomBytes(32).toString('base64url');
    const newHash = hashToken(newToken);
    const details = sessionDetails(req);
    const now = Date.now();
    db.prepare('INSERT INTO session_clients(id,session_id,user_id,client_hash,device_name,user_agent,ip_address,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(details.id, user.session_id, user.id, newHash, details.deviceName, details.userAgent, details.ipAddress, now, now);
    return sendJson(res, 200, { ok: true, demotedToOrdinaryBrowser: true }, {
      'Set-Cookie': browserClientCookie(newToken)
    });
  }

  if (pathname === '/api/auth/root-webauthn/register/options' && method === 'POST') {
    requireAuth(user);
    if (!user.root_session_id || user.session_id !== user.root_session_id) {
      return sendJson(res, 403, { error: 'Ключ корневой сессии можно зарегистрировать только из первоначальной сессии аккаунта.' });
    }
    const body = await readBody(req, 12_000);
    const account = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !verifyPassword(String(body.password || ''), account.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль.' });
    }
    if (Number(account.totp_enabled) !== 1) {
      return sendJson(res, 403, { error: 'Сначала включите двухфакторную аутентификацию (TOTP). Регистрация корневого ключа доступна только с включённой 2FA.' });
    }
    if (!consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Введите актуальный код 2FA или один резервный код для регистрации корневого ключа.' });
    }
    if (!user.root_client_hash || user.root_client_hash !== req.bmClientHash) {
      return sendJson(res, 403, { error: 'Не удалось надёжно определить исходный браузер корневой сессии. Регистрация ключа из этого подключения запрещена; корневые привилегии остаются отключёнными.' });
    }
    checkRateLimit(req, 'root-webauthn-register', 5);
    const { generateRegistrationOptions } = await getRootWebAuthnModule();
    const { rpID } = getRootWebAuthnContext(req);
    const options = await generateRegistrationOptions({
      rpName: 'Berserk Market',
      rpID,
      userID: new Uint8Array(Buffer.from(String(user.id), 'utf8')),
      userName: user.email,
      userDisplayName: 'BM-' + String(user.id).padStart(8, '0'),
      attestationType: 'none',
      authenticatorSelection: {
        residentKey: 'discouraged',
        userVerification: 'required'
      },
      preferredAuthenticatorType: 'localDevice',
      supportedAlgorithmIDs: [-7, -257]
    });
    const challengeId = saveRootWebAuthnChallenge(user, req, 'register', '', options.challenge);
    return sendJson(res, 200, { challengeId, options });
  }

  if (pathname === '/api/auth/root-webauthn/register/verify' && method === 'POST') {
    requireAuth(user);
    if (!user.root_session_id || user.session_id !== user.root_session_id) {
      return sendJson(res, 403, { error: 'Регистрация ключа разрешена только в корневой сессии.' });
    }
    const body = await readBody(req, 24_000);
    const challengeId = String(body.challengeId || '');
    if (!/^[A-Za-z0-9_-]{32}$/.test(challengeId)) return sendJson(res, 400, { error: 'Некорректный запрос регистрации ключа.' });
    const challenge = db.prepare(`SELECT challenge, client_hash FROM root_webauthn_challenges
      WHERE challenge_id=? AND user_id=? AND session_id=? AND purpose='register' AND expires_at>?`)
      .get(challengeId, user.id, user.session_id, Date.now());
    if (!challenge || challenge.client_hash !== req.bmClientHash) {
      return sendJson(res, 400, { error: 'Запрос регистрации ключа истёк или принадлежит другому браузеру. Начните заново.' });
    }
    db.prepare('DELETE FROM root_webauthn_challenges WHERE challenge_id=?').run(challengeId);
    try {
      const { verifyRegistrationResponse } = await getRootWebAuthnModule();
      const { expectedOrigin, rpID } = getRootWebAuthnContext(req);
      const verification = await verifyRegistrationResponse({
        response: body.credential,
        expectedChallenge: challenge.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        requireUserVerification: true,
        supportedAlgorithmIDs: [-7, -257]
      });
      if (!verification.verified || !verification.registrationInfo) {
        return sendJson(res, 400, { error: 'Ключ устройства не прошёл криптографическую проверку.' });
      }
      const info = verification.registrationInfo;
      if (info.credentialDeviceType !== 'singleDevice' || info.credentialBackedUp) {
        return sendJson(res, 400, { error: 'Этот ключ можно синхронизировать между устройствами. Нужен несинхронизируемый ключ устройства или FIDO2-ключ.' });
      }
      const credential = info.credential;
      const browserPublicKeyJwk = body.browserPublicKeyJwk;
      if (!browserPublicKeyJwk || browserPublicKeyJwk.kty !== 'EC' || browserPublicKeyJwk.crv !== 'P-256' ||
          !/^[A-Za-z0-9_-]{43}$/.test(String(browserPublicKeyJwk.x || '')) ||
          !/^[A-Za-z0-9_-]{43}$/.test(String(browserPublicKeyJwk.y || ''))) {
        return sendJson(res, 400, { error: 'Не передан корректный публичный ключ этого браузерного профиля.' });
      }
      try { crypto.createPublicKey({ key: browserPublicKeyJwk, format: 'jwk' }); }
      catch { return sendJson(res, 400, { error: 'Публичный ключ браузерного профиля не прошёл проверку формата.' }); }

      const now = Date.now();
      db.exec('BEGIN');
      try {
        db.prepare('DELETE FROM root_webauthn_credentials WHERE user_id=? AND root_session_id=?')
          .run(user.id, user.root_session_id);
        db.prepare(`INSERT INTO root_webauthn_credentials
          (user_id,root_session_id,credential_id,public_key_b64,counter,transports_json,device_type,backed_up,created_at)
          VALUES(?,?,?,?,?,?,?,?,?)`)
          .run(user.id, user.root_session_id, credential.id, Buffer.from(credential.publicKey).toString('base64url'),
            Number(credential.counter || 0), JSON.stringify(credential.transports || []),
            info.credentialDeviceType, info.credentialBackedUp ? 1 : 0, now);
        db.prepare('DELETE FROM root_browser_keys WHERE user_id=? AND root_session_id=?')
          .run(user.id, user.root_session_id);
        db.prepare('INSERT INTO root_browser_keys(user_id,root_session_id,client_hash,public_key_jwk,created_at) VALUES(?,?,?,?,?)')
          .run(user.id, user.root_session_id, req.bmClientHash, JSON.stringify(browserPublicKeyJwk), now);
        db.prepare('UPDATE users SET root_client_hash=? WHERE id=? AND root_session_id=?')
          .run(req.bmClientHash, user.id, user.root_session_id);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return sendJson(res, 200, { ok: true, registered: true, browserKeyRegistered: true, deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp });
    } catch (error) {
      return sendJson(res, 400, { error: 'Не удалось проверить ключ устройства: ' + String(error.message || 'ошибка WebAuthn').slice(0, 180) });
    }
  }

  if (pathname === '/api/auth/root-webauthn/assert' && method === 'POST') {
    requireAuth(user);
    const body = await readBody(req, 24_000);
    const challengeId = String(body.challengeId || '');
    if (!/^[A-Za-z0-9_-]{32}$/.test(challengeId)) return sendJson(res, 400, { error: 'Некорректный запрос подтверждения ключом.' });
    const challenge = db.prepare(`SELECT challenge, client_hash, scope FROM root_webauthn_challenges
      WHERE challenge_id=? AND user_id=? AND session_id=? AND purpose='assert' AND expires_at>?`)
      .get(challengeId, user.id, user.session_id, Date.now());
    if (!challenge || challenge.client_hash !== req.bmClientHash || !user.root_session_id || user.session_id !== user.root_session_id ||
        !user.root_client_hash || user.root_client_hash !== req.bmClientHash) {
      return sendJson(res, 400, { error: 'Запрос подтверждения истёк или принадлежит другому браузеру.' });
    }
    db.prepare('DELETE FROM root_webauthn_challenges WHERE challenge_id=?').run(challengeId);
    const credential = db.prepare(`SELECT credential_id, public_key_b64, counter, transports_json, device_type, backed_up
      FROM root_webauthn_credentials WHERE user_id=? AND root_session_id=?`).get(user.id, user.root_session_id);
    const browserKey = db.prepare('SELECT public_key_jwk FROM root_browser_keys WHERE user_id=? AND root_session_id=? AND client_hash=?')
      .get(user.id, user.root_session_id, req.bmClientHash);
    if (!credential || !browserKey || credential.device_type !== 'singleDevice' || Number(credential.backed_up) !== 0) {
      return sendJson(res, 403, { error: 'Ключ корневой сессии не зарегистрирован или не подходит.' });
    }
    try {
      const { verifyAuthenticationResponse } = await getRootWebAuthnModule();
      const { expectedOrigin, rpID } = getRootWebAuthnContext(req);
      if (!body.credential || body.credential.id !== credential.credential_id) {
        return sendJson(res, 401, { error: 'Использован неизвестный ключ устройства.' });
      }
      const verification = await verifyAuthenticationResponse({
        response: body.credential,
        expectedChallenge: challenge.challenge,
        expectedOrigin,
        expectedRPID: rpID,
        credential: {
          id: credential.credential_id,
          publicKey: new Uint8Array(Buffer.from(credential.public_key_b64, 'base64url')),
          counter: Number(credential.counter || 0),
          transports: readJsonArray(credential.transports_json)
        },
        requireUserVerification: true
      });
      if (!verification.verified) return sendJson(res, 401, { error: 'Подтверждение ключом устройства не прошло проверку.' });
      const browserSignature = String(body.browserSignature || '');
      if (!/^[A-Za-z0-9_-]{86}$/.test(browserSignature)) {
        return sendJson(res, 401, { error: 'Подпись исходного браузерного профиля отсутствует или некорректна.' });
      }
      const browserPublicKey = crypto.createPublicKey({ key: JSON.parse(browserKey.public_key_jwk), format: 'jwk' });
      const browserSignatureValid = crypto.verify(
        'sha256',
        Buffer.from(challenge.challenge, 'base64url'),
        { key: browserPublicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(browserSignature, 'base64url')
      );
      if (!browserSignatureValid) return sendJson(res, 401, { error: 'Этот браузерный профиль не зарегистрирован как исходный.' });
      const usedAt = Date.now();
      db.prepare('UPDATE root_webauthn_credentials SET counter=?, last_used_at=? WHERE user_id=? AND root_session_id=?')
        .run(Number(verification.authenticationInfo.newCounter || 0), usedAt, user.id, user.root_session_id);
      db.prepare('UPDATE root_browser_keys SET last_used_at=? WHERE user_id=? AND root_session_id=? AND client_hash=?')
        .run(usedAt, user.id, user.root_session_id, req.bmClientHash);
      const proofToken = crypto.randomBytes(32).toString('base64url');
      db.prepare('DELETE FROM root_webauthn_proofs WHERE expires_at<=? OR used_at IS NOT NULL').run(Date.now());
      db.prepare('INSERT INTO root_webauthn_proofs(token_hash,user_id,session_id,client_hash,scope,expires_at,used_at) VALUES(?,?,?,?,?,?,NULL)')
        .run(hashToken(proofToken), user.id, user.session_id, req.bmClientHash, challenge.scope, Date.now() + 60_000);
      return sendJson(res, 200, { ok: true, proof: proofToken });
    } catch (error) {
      return sendJson(res, 400, { error: 'Не удалось проверить ключ устройства: ' + String(error.message || 'ошибка WebAuthn').slice(0, 180) });
    }
  }

  if (pathname === '/api/auth/2fa/status' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT totp_enabled FROM users WHERE id=?').get(user.id);
    const remaining = db.prepare('SELECT COUNT(*) AS count FROM totp_recovery_codes WHERE user_id=?').get(user.id).count;
    return sendJson(res, 200, { enabled: Number(row?.totp_enabled || 0) === 1, recoveryCodesRemaining: Number(remaining) });
  }
  if (pathname === '/api/auth/2fa/setup' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'totp-setup', 5);
    const body = await readBody(req, 16_000);
    const account = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || !verifyPassword(String(body.password || ''), account.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    }
    if (Number(account.totp_enabled) === 1) return sendJson(res, 409, { error: '2FA уже включена. Сначала отключите её с подтверждением.' });
    const secret = base32Encode(crypto.randomBytes(20));
    const expiresAt = Date.now() + 10 * 60 * 1000;
    db.prepare('UPDATE users SET totp_pending_secret_enc=?, totp_pending_expires_at=? WHERE id=? AND totp_enabled=0')
      .run(encryptTotpSecret(secret), expiresAt, user.id);
    const label = encodeURIComponent(`Berserk Market:${user.email}`);
    const issuer = encodeURIComponent('Berserk Market');
    const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    return sendJson(res, 200, { secret, otpauthUri, expiresAt, digits: 6, period: 30 });
  }
  if (pathname === '/api/auth/2fa/confirm' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'totp-confirm', 8);
    const body = await readBody(req, 8_000);
    const pending = db.prepare('SELECT totp_pending_secret_enc, totp_pending_expires_at, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!pending || Number(pending.totp_enabled) === 1 || !pending.totp_pending_secret_enc || Number(pending.totp_pending_expires_at) < Date.now()) {
      return sendJson(res, 409, { error: 'Настройка 2FA отсутствует или истекла. Начните её заново.' });
    }
    let secret;
    let counter;
    try {
      secret = decryptTotpSecret(pending.totp_pending_secret_enc);
      counter = matchingTotpCounter(base32Decode(secret), body.code, Date.now(), -1);
    } catch { counter = null; }
    if (counter == null) return sendJson(res, 400, { error: 'Неверный код. Проверьте время на телефоне и попробуйте снова.' });
    const recoveryCodes = Array.from({ length: 10 }, () => crypto.randomBytes(10).toString('hex').toUpperCase());
    db.exec('BEGIN IMMEDIATE');
    try {
      const update = db.prepare('UPDATE users SET totp_secret_enc=totp_pending_secret_enc, totp_pending_secret_enc=NULL, totp_pending_expires_at=NULL, totp_enabled=1, totp_last_counter=? WHERE id=? AND totp_enabled=0 AND totp_pending_secret_enc=?')
        .run(counter, user.id, pending.totp_pending_secret_enc);
      if (!update.changes) throw new Error('TOTP setup state changed; retry setup');
      db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=?').run(user.id);
      const insert = db.prepare('INSERT INTO totp_recovery_codes(user_id,code_hash,created_at) VALUES(?,?,?)');
      for (const code of recoveryCodes) insert.run(user.id, hashToken(code), Date.now());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return sendJson(res, 200, { ok: true, enabled: true, recoveryCodes });
  }
  if (pathname === '/api/auth/2fa/disable' && method === 'POST') {
    requireAuth(user);
    await requireSessionAge(req, user, 7 * 24 * 60 * 60 * 1000, 'Отключать 2FA можно через 7 дней после входа с этого устройства.');
    checkRateLimit(req, 'totp-disable', 5);
    const body = await readBody(req, 8_000);
    const account = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!account || Number(account.totp_enabled) !== 1) return sendJson(res, 409, { error: 'Двухфакторная аутентификация не включена.' });
    if (!verifyPassword(String(body.password || ''), account.password_hash)) return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    if (!consumeTotpOrRecoveryCode(user.id, body.code)) return sendJson(res, 401, { error: 'Неверный код 2FA или резервный код' });
    db.prepare('UPDATE users SET totp_secret_enc=NULL, totp_pending_secret_enc=NULL, totp_pending_expires_at=NULL, totp_enabled=0, totp_last_counter=-1 WHERE id=?').run(user.id);
    db.prepare('DELETE FROM totp_recovery_codes WHERE user_id=?').run(user.id);
    return sendJson(res, 200, { ok: true, enabled: false });
  }
  // BERSERK_LOGIN_LOCK_V1: block only future logins for this account; existing sessions remain active.
  if (pathname === '/api/auth/login-lock' && method === 'GET') {
    requireAuth(user);
    const row = db.prepare('SELECT login_locked FROM users WHERE id=?').get(user.id);
    return sendJson(res, 200, { loginLocked: Number(row?.login_locked || 0) === 1 });
  }
  if (pathname === '/api/auth/login-lock' && method === 'POST') {
    requireAuth(user);
    checkRateLimit(req, 'login-lock', 8);
    const body = await readBody(req, 16_000);
    if (typeof body.enabled !== 'boolean') return sendJson(res, 400, { error: 'Некорректное значение настройки входа' });
    const password = String(body.password || '');
    const row = db.prepare('SELECT password_hash, totp_enabled FROM users WHERE id=?').get(user.id);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return sendJson(res, 401, { error: 'Неверный текущий пароль' });
    }
    if (Number(row.totp_enabled) === 1 && !consumeTotpOrRecoveryCode(user.id, body.totpCode)) {
      return sendJson(res, 401, { error: 'Для изменения настройки требуется актуальный код 2FA или резервный код.' });
    }
    db.prepare('UPDATE users SET login_locked=? WHERE id=?').run(body.enabled ? 1 : 0, user.id);
    return sendJson(res, 200, { ok: true, loginLocked: body.enabled });
  }
// BERSERK_SESSION_MANAGEMENT_V1: authenticated device/session management.
  if (pathname === '/api/auth/sessions' && method === 'GET') {
    requireAuth(user);
    const now = Date.now();
    const rows = db.prepare('SELECT id, device_name, user_agent, ip_address, created_at, last_seen_at, expires_at FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>? ORDER BY COALESCE(last_seen_at, created_at) DESC')
      .all(user.id, now);
    const clientRows = db.prepare(`
      SELECT sc.id, sc.session_id, sc.device_name, sc.user_agent, sc.ip_address,
             sc.created_at, sc.last_seen_at, sc.client_hash
      FROM session_clients sc
      JOIN sessions s ON s.id=sc.session_id
      WHERE sc.user_id=? AND s.revoked_at IS NULL AND s.expires_at>?
      ORDER BY COALESCE(sc.last_seen_at, sc.created_at) DESC
    `).all(user.id, now);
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
  }

  if (pathname === '/api/auth/sessions/revoke-others' && method === 'POST') {
    await requireSessionAge(req, user, 7 * 24 * 60 * 60 * 1000, 'Завершать остальные сессии можно через 7 дней после входа с этого устройства.');
    const result = db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>? AND revoked_at IS NULL')
      .run(Date.now(), user.id, user.session_id);
    return sendJson(res, 200, { ok: true, revoked: result.changes });
  }

  const sessionRevokeMatch = pathname.match(/^\/api\/auth\/sessions\/([0-9a-f-]{36})$/i);
  if (sessionRevokeMatch && method === 'DELETE') {
    requireAuth(user);
    const sessionId = sessionRevokeMatch[1];
    if (sessionId !== user.session_id) {
      await requireSessionAge(req, user, 7 * 24 * 60 * 60 * 1000, 'Завершать другие сессии можно через 7 дней после входа с этого устройства.');
    } else if (Number(user.id) === OWNER_USER_ID) {
      const activeCount = db.prepare('SELECT COUNT(*) AS count FROM sessions WHERE user_id=? AND revoked_at IS NULL AND expires_at>?')
        .get(user.id, Date.now()).count;
      if (Number(activeCount) <= 1) {
        return sendJson(res, 409, { error: 'Нельзя завершить последнюю активную сессию владельца через список устройств. Сначала войдите на другом устройстве. Обычный выход из аккаунта остаётся доступен.' });
      }
    }
    const result = db.prepare('UPDATE sessions SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL')
      .run(Date.now(), sessionId, user.id);
    if (!result.changes) return sendJson(res, 404, { error: 'Сессия не найдена или уже завершена' });
    const headers = sessionId === user.session_id ? { 'Set-Cookie': sessionCookie('', 0) } : {};
    return sendJson(res, 200, { ok: true }, headers);
  }

  if (pathname === '/api/auth/register' && method === 'POST') {
    checkRateLimit(req, 'register', 6);
    const body = await readBody(req, 16_000);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return sendJson(res, 400, { error: 'Введите корректный email' });
    if (password.length < 10 || password.length > 200) return sendJson(res, 400, { error: 'Пароль должен содержать минимум 10 символов' });
    if (!OWNER_USER_ID && OWNER_EMAIL && email === OWNER_EMAIL) {
      return sendJson(res, 403, { error: 'Аккаунт владельца уже создаётся сервером. Войдите с настроенными данными.' });
    }
    const role = 'customer';
    try {
      const result = db.prepare('INSERT INTO users(email,password_hash,role,created_at) VALUES(?,?,?,?)').run(email, hashPassword(password), role, Date.now());
      const token = crypto.randomBytes(32).toString('base64url');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const expiresAt = Date.now() + SESSION_DAYS * 86400000;
      const details = sessionDetails(req);
      db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());
      const browserClientToken = crypto.randomBytes(32).toString('base64url');
      const browserClientHash = hashToken(browserClientToken);
      db.prepare('UPDATE users SET root_session_id=?, root_client_hash=? WHERE id=? AND root_session_id IS NULL')
        .run(details.id, browserClientHash, Number(result.lastInsertRowid));
      const created = db.prepare('SELECT id,email,role FROM users WHERE id=?').get(Number(result.lastInsertRowid));
      linkGuestOrdersToUser(req, created.id);
      return sendJson(res, 201, { user: publicUser(created) }, {
        'Set-Cookie': [sessionCookie(token, SESSION_DAYS * 86400), browserClientCookie(browserClientToken)]
      });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return sendJson(res, 409, { error: 'Аккаунт с таким email уже существует' });
      throw e;
    }
  }
  if (pathname === '/api/auth/login' && method === 'POST') {
    checkRateLimit(req, 'login', 12);
    const body = await readBody(req, 16_000);
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const row = db.prepare('SELECT id,email,password_hash,role,login_locked,totp_enabled FROM users WHERE email=?').get(email);
    if (!row || !verifyPassword(password, row.password_hash)) return sendJson(res, 401, { error: 'Неверный email или пароль' });
    if (Number(row.login_locked) === 1) return sendJson(res, 403, { error: 'Новые входы в этот аккаунт запрещены. Используйте уже открытую сессию, чтобы изменить настройку.' });
    if (Number(row.totp_enabled) === 1) {
      db.prepare('DELETE FROM auth_challenges WHERE expires_at<=?').run(Date.now());
      const challengeToken = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO auth_challenges(token_hash,user_id,expires_at,attempts,created_at) VALUES(?,?,?,?,?)')
        .run(hashToken(challengeToken), row.id, Date.now() + 5 * 60 * 1000, 0, Date.now());
      return sendJson(res, 200, { twoFactorRequired: true, challengeToken, expiresIn: 300 });
    }
    const role = Number(row.id) === OWNER_USER_ID ? 'admin' : 'customer';
    if (row.role !== role) db.prepare('UPDATE users SET role=? WHERE id=?').run(role, row.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const expiresAt = Date.now() + SESSION_DAYS * 86400000;
    const details = sessionDetails(req);
    db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(details.id, tokenHash, row.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());
    linkGuestOrdersToUser(req, row.id);
    return sendJson(res, 200, { user: publicUser({ ...row, role }) }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (pathname === '/api/auth/login/2fa' && method === 'POST') {
    checkRateLimit(req, 'login-2fa', 12);
    const body = await readBody(req, 8_000);
    const challengeToken = String(body.challengeToken || '');
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(challengeToken)) return sendJson(res, 400, { error: 'Некорректный запрос подтверждения 2FA' });
    const challengeHash = hashToken(challengeToken);
    const challenge = db.prepare('SELECT user_id, expires_at, attempts FROM auth_challenges WHERE token_hash=?').get(challengeHash);
    if (!challenge || Number(challenge.expires_at) <= Date.now() || Number(challenge.attempts) >= 5) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Запрос подтверждения истёк. Войдите заново.' });
    }
    const attemptUpdate = db.prepare('UPDATE auth_challenges SET attempts=attempts+1 WHERE token_hash=? AND attempts<5 AND expires_at>?')
      .run(challengeHash, Date.now());
    if (!attemptUpdate.changes) return sendJson(res, 429, { error: 'Слишком много попыток. Войдите заново.' });
    const account = db.prepare('SELECT id,email,role,login_locked,totp_enabled FROM users WHERE id=?').get(challenge.user_id);
    if (!account || Number(account.totp_enabled) !== 1) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Подтверждение 2FA больше недоступно. Войдите заново.' });
    }
    if (Number(account.login_locked) === 1) {
      db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 403, { error: 'Новые входы в этот аккаунт запрещены.' });
    }
    if (!consumeTotpOrRecoveryCode(account.id, body.code)) {
      const current = db.prepare('SELECT attempts FROM auth_challenges WHERE token_hash=?').get(challengeHash);
      if (!current || Number(current.attempts) >= 5) db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
      return sendJson(res, 401, { error: 'Неверный код 2FA или резервный код.' });
    }
    db.prepare('DELETE FROM auth_challenges WHERE token_hash=?').run(challengeHash);
    const role = Number(account.id) === OWNER_USER_ID ? 'admin' : 'customer';
    if (account.role !== role) db.prepare('UPDATE users SET role=? WHERE id=?').run(role, account.id);
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = Date.now() + SESSION_DAYS * 86400000;
    const details = sessionDetails(req);
    db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(details.id, hashToken(token), account.id, expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());
    linkGuestOrdersToUser(req, account.id);
    return sendJson(res, 200, { user: publicUser({ ...account, role }) }, { 'Set-Cookie': sessionCookie(token, SESSION_DAYS * 86400) });
  }
  if (pathname === '/api/auth/logout' && method === 'POST') {
    const token = cookieValue(req, 'bm_session');
    if (token) db.prepare('UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(Date.now(), hashToken(token));
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }

  if (pathname === '/api/products' && method === 'GET') {
    if (user?.role === 'admin') await requireAdmin(req, user);
    return sendJson(res, 200, { products: listProducts(user?.role === 'admin') });
  }
  if (pathname === '/api/products' && method === 'POST') {
    await requireAdmin(req, user);
    const body = await readBody(req);
    const maxId = db.prepare('SELECT COALESCE(MAX(id),0) AS id FROM products').get().id;
    const product = cleanProduct(body.product, maxId + 1);
    saveProduct(product);
    return sendJson(res, 201, { product });
  }
  if (pathname === '/api/products/import' && method === 'PUT') {
    await requireAdmin(req, user);
    const body = await readBody(req);
    if (!Array.isArray(body.products) || body.products.length > 500) return sendJson(res, 400, { error: 'Неверный список товаров' });
    const tx = db.prepare('INSERT INTO products(id,data,updated_at) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at');
    const now = Date.now();
    db.exec('BEGIN');
    try {
      for (const raw of body.products) {
        const id = Number(raw.id);
        if (!Number.isSafeInteger(id) || id < 1) continue;
        const p = cleanProduct(raw, id);
        tx.run(id, JSON.stringify(p), now);
      }
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return sendJson(res, 200, { products: listProducts(true) });
  }
  const productMatch = pathname.match(/^\/api\/products\/(\d+)$/);
  if (productMatch && method === 'PUT') {
    await requireAdmin(req, user);
    const id = Number(productMatch[1]);
    if (!getProduct(id)) return sendJson(res, 404, { error: 'Объявление не найдено' });
    const body = await readBody(req);
    const product = cleanProduct(body.product, id);
    saveProduct(product);
    return sendJson(res, 200, { product });
  }
  if (productMatch && method === 'DELETE') {
    await requireAdmin(req, user);
    const id = Number(productMatch[1]);
    db.prepare('DELETE FROM products WHERE id=?').run(id);
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === '/api/settings' && method === 'GET') return sendJson(res, 200, { tonAddress: getTonAddress(), contactLinks: getContactLinks() });
  if (pathname === '/api/settings' && method === 'PUT') {
    await requireAdmin(req, user);
    const body = await readBody(req, 32_000);
    const tonAddress = String(body.tonAddress || getTonAddress()).trim();
    if (!validateWallet(tonAddress, 'TON')) return sendJson(res, 400, { error: 'Некорректный TON-адрес' });
    const saveSetting = db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
    saveSetting.run('tonAddress', tonAddress);
    let contactLinks = getContactLinks();
    if (Object.hasOwn(body, 'contactLinks')) {
      try { contactLinks = cleanContactLinks(body.contactLinks); }
      catch (error) { return sendJson(res, error.status || 400, { error: error.message }); }
      saveSetting.run('contactLinks', JSON.stringify(contactLinks));
    }
    return sendJson(res, 200, { tonAddress, contactLinks });
  }

  if (pathname === '/api/orders' && method === 'GET') {
    if (user?.role === 'admin') await requireAdmin(req, user);
    const guestHash = guestTokenHash(req);
    let rows;
    if (user?.role === 'admin') {
      rows = db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC').all();
    } else if (user) {
      rows = guestHash
        ? db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.user_id=? OR o.guest_token_hash=? ORDER BY o.created_at DESC').all(user.id, guestHash)
        : db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.user_id=? ORDER BY o.created_at DESC').all(user.id);
    } else if (guestHash) {
      rows = db.prepare('SELECT o.id,o.data,o.user_id,u.email AS buyer_email FROM orders o LEFT JOIN users u ON u.id=o.user_id WHERE o.guest_token_hash=? ORDER BY o.created_at DESC').all(guestHash);
    } else rows = [];
    const result = rows.map(r => ({ ...JSON.parse(r.data), buyerEmail: r.buyer_email || '' }));
    return sendJson(res, 200, { orders: result });
  }
  if (pathname === '/api/orders' && method === 'POST') {
    // New authenticated sessions cannot create account-linked purchases for two hours.
    // Guest checkout is intentionally unaffected after logout.
    if (user) await requireSessionAge(req, user, 2 * 60 * 60 * 1000, 'Покупки из аккаунта будут доступны через 2 часа после входа с этого устройства.');
    const body = await readBody(req, 16_000);
    const type = String(body.type || '');
    const network = String(body.network || '');
    const wallet = String(body.wallet || '').trim();
    const buyerContact = String(body.buyerContact || '').trim().slice(0, 120);
    if (buyerContact.length < 3) return sendJson(res, 400, { error: 'Укажите контакт для связи (Telegram, email или телефон)' });
    let guestHash = null;
    let guestSetCookie = '';
    if (!user) {
      let guestToken = cookieValue(req, 'bm_guest');
      if (!guestToken || guestToken.length < 32) {
        guestToken = createGuestToken();
        guestSetCookie = guestCookie(guestToken);
      }
      guestHash = hashToken(guestToken);
    }
    const orderHeaders = guestSetCookie ? { 'Set-Cookie': guestSetCookie } : {};
    if (type === 'usdt' || type === 'crypto_product') {
      if (!NETWORKS.includes(network)) return sendJson(res, 400, { error: 'Неизвестная сеть' });
      if (!validateWallet(wallet, network)) return sendJson(res, 400, { error: `Некорректный адрес сети ${network}` });
    }
    let tonAmount; let extra = {};
    if (type === 'usdt') {
      const usd = Number(body.usd);
      if (!Number.isFinite(usd) || usd < 500 || usd > 1_000_000) return sendJson(res, 400, { error: 'Минимальная сумма USDT — $500' });
      const usdtProduct = db.prepare("SELECT data FROM products WHERE json_extract(data,'$.special')='usdt'").get();
      const usdtListing = usdtProduct ? JSON.parse(usdtProduct.data) : null;
      const allowed = usdtListing?.networks || NETWORKS;
      if (!allowed.includes(network)) return sendJson(res, 400, { error: 'Эта сеть недоступна для объявления USDT' });
      tonAmount = Math.round((2.5 + 0.005 * usd) * 100) / 100;
      extra = { usd: Math.round(usd) };
    } else if (type === 'crypto_product') {
      const product = getProduct(Number(body.productId));
      if (!product || !product.active || product.category !== 'crypto' || product.special === 'usdt') return sendJson(res, 404, { error: 'Крипто-объявление не найдено' });
      if (!Array.isArray(product.networks) || !product.networks.includes(network)) return sendJson(res, 400, { error: 'Эта сеть не разрешена для объявления' });
      if (!(Number(product.priceTon) > 0)) return sendJson(res, 400, { error: 'Для объявления не задана цена в TON' });
      tonAmount = Number(product.priceTon);
      extra = { productId: product.id, productTitle: product.title };
    } else if (type === 'service') {
      const product = getProduct(Number(body.productId));
      if (!product || !product.active || product.category === 'crypto') return sendJson(res, 404, { error: 'Товар или услуга не найдены' });
      const username = String(body.username || '').trim().replace(/^@/, '').slice(0, 32);
      if (product.special === 'stars') {
        const quantity = Number(body.quantity);
        if (!Number.isInteger(quantity) || quantity < 50 || quantity > 10000) return sendJson(res, 400, { error: 'Количество Stars должно быть от 50 до 10 000' });
        if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(username)) return sendJson(res, 400, { error: 'Некорректный Telegram username' });
        extra = { productId: product.id, productTitle: product.title, username, quantity, details: `${quantity} Stars → @${username}`, rubAmount: Math.round(quantity * 1.5) };
      } else if (product.special === 'premium') {
        const months = Number(body.months);
        const premiumPrices = { 3: 1290, 6: 1790, 12: 2990, 24: 5500 };
        if (!Object.hasOwn(premiumPrices, months)) return sendJson(res, 400, { error: 'Выберите срок Premium: 3, 6, 12 или 24 месяца' });
        if (!/^[a-zA-Z][a-zA-Z0-9_]{4,31}$/.test(username)) return sendJson(res, 400, { error: 'Некорректный Telegram username' });
        extra = { productId: product.id, productTitle: product.title, username, months, details: `Telegram Premium ${months} мес. → @${username}`, rubAmount: premiumPrices[months] };
      } else {
        const details = String(body.details || 'Покупатель просит связаться для оформления заказа').trim().slice(0, 1000);
        extra = { productId: product.id, productTitle: product.title, details, rubAmount: Number(product.price) || null };
      }
      const serviceOrder = {
        id: randomOrderId(), type: 'service', ...extra, buyerContact, network: '—', wallet: username ? `@${username}` : '—',
        tonAmount: null, memo: null, status: 'new', createdAt: Date.now(), paidAt: null, txHash: null, note: ''
      };
      saveOrder(serviceOrder, user?.id || null, guestHash);
      return sendJson(res, 201, { order: { ...serviceOrder, buyerEmail: user?.email || '' } }, orderHeaders);
    } else {
      return sendJson(res, 400, { error: 'Этот тип заказа пока не поддерживается' });
    }
    const order = {
      id: randomOrderId(), type, ...extra, buyerContact, network, wallet, tonAmount, memo: randomMemo(),
      status: 'awaiting_payment', createdAt: Date.now(), paidAt: null, txHash: null, note: ''
    };
    saveOrder(order, user?.id || null, guestHash);
    return sendJson(res, 201, { order: { ...order, buyerEmail: user?.email || '' }, tonAddress: getTonAddress(), contactLinks: getContactLinks() }, orderHeaders);
  }
  const orderMatch = pathname.match(/^\/api\/orders\/([A-Z0-9-]+)(?:\/(check-payment|fulfill|complete))?$/i);
  if (orderMatch) {
    const orderId = orderMatch[1];
    const action = orderMatch[2] || '';
    const order = getOrder(orderId);
    if (!order) return sendJson(res, 404, { error: 'Заказ не найден' });
    if (user?.role === 'admin' && (method === 'GET' || action === 'check-payment' || method === 'PATCH')) {
      await requireAdmin(req, user);
    }
    if (!orderBelongsTo(orderId, user, guestTokenHash(req))) return sendJson(res, 403, { error: 'Нет доступа к этому заказу' });
    if (method === 'GET' && !action) return sendJson(res, 200, { order });
    if (method === 'POST' && action === 'check-payment') {
      if (!['usdt', 'crypto_product'].includes(order.type) || !['awaiting_payment', 'paid', 'usdt_sent'].includes(order.status)) return sendJson(res, 409, { error: 'Для этого заказа проверка TON не применяется' });
      checkRateLimit(req, `toncheck-${orderId}`, 12, 60_000);
      try {
        const verified = await verifyTonOrder(order);
        return sendJson(res, 200, { order: verified });
      } catch (e) {
        return sendJson(res, e.status || 502, { error: e.message || 'Не удалось проверить платёж' });
      }
    }
    if (method === 'POST' && action === 'complete') {
      await requireAdmin(req, user);
      if (order.type !== 'service' || order.status !== 'new') return sendJson(res, 409, { error: 'Эту заявку нельзя завершить в текущем статусе' });
      order.status = 'completed';
      order.fulfilledAt = Date.now();
      updateOrder(order);
      return sendJson(res, 200, { order });
    }
    if (method === 'POST' && action === 'fulfill') {
      await requireAdmin(req, user);
      if (order.status !== 'paid') return sendJson(res, 409, { error: 'Сначала необходимо подтвердить оплату' });
      order.status = 'usdt_sent';
      order.fulfilledAt = Date.now();
      updateOrder(order);
      return sendJson(res, 200, { order });
    }
    if (method === 'PATCH' && !action) {
      const body = await readBody(req, 16_000);
      if (body.status === 'cancelled' && order.status === 'awaiting_payment') {
        order.status = 'cancelled'; updateOrder(order); return sendJson(res, 200, { order });
      }
      if (body.status === 'usdt_sent') {
        await requireAdmin(req, user);
        if (order.status !== 'paid') return sendJson(res, 409, { error: 'Нельзя выдать токен до подтверждения оплаты' });
        order.status = 'usdt_sent'; order.fulfilledAt = Date.now(); updateOrder(order); return sendJson(res, 200, { order });
      }
      return sendJson(res, 403, { error: 'Недопустимое изменение заказа' });
    }
  }

  return sendJson(res, 404, { error: 'API маршрут не найден' });
}

function serveStatic(req, res, url) {
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad request');
  }

  // Reject Windows path separators and NUL bytes before resolving a file path.
  // Encoded backslashes can otherwise bypass a slash-based allow-list on Windows.
  if (pathname.includes('\\') || pathname.includes('\0')) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }
  if (pathname === '/') pathname = '/index.html';

  const segments = pathname.split('/').slice(1);
  if (segments.some(part => part === '.' || part === '..' || part.startsWith('.'))) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  // Only public frontend files may be served.
  const isPublicRootFile = ['/index.html', '/app.js', '/style.css'].includes(pathname);
  const isPublicAsset = pathname.startsWith('/assets/') && segments.length > 1;
  if (!isPublicRootFile && !isPublicAsset) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  const fullPath = path.resolve(ROOT, `.${pathname}`);
  const relativePath = path.relative(ROOT, fullPath);
  if (!relativePath || relativePath === '..' || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
    return res.end('Not found');
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(fullPath).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'X-Frame-Options': 'DENY',
      'Cache-Control': path.extname(fullPath).toLowerCase() === '.html' ? 'no-cache' : 'public, max-age=3600'
    });
    res.end(data);
  });
}
const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname.startsWith('/api/')) await routeApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (error) {
    // Drain any request body left unread when an age gate returns a WebAuthn challenge.
    if (typeof req.resume === 'function') req.resume();
    if (!res.headersSent) sendJson(res, error.status || 500, {
      error: error.status ? error.message : 'Внутренняя ошибка сервера',
      ...(error.sessionInvalid ? { sessionInvalid: true } : {}),
      ...(error.rootWebAuthnRequired ? { rootWebAuthnRequired: true, rootWebAuthn: error.rootWebAuthn } : {}),
      ...(error.rootWebAuthnSetupRequired ? { rootWebAuthnSetupRequired: true } : {})
    });
    else res.end();
    if (!error.status) console.error(error);
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Berserk Market работает: http://localhost:${PORT}`);
  if (!OWNER_EMAIL) console.warn('ВНИМАНИЕ: OWNER_EMAIL не задан. Админ-аккаунт не будет назначен. Заполните .env / переменные окружения.');
  if (!OWNER_PASSWORD) console.warn('ВНИМАНИЕ: OWNER_PASSWORD не задан. Аккаунт владельца не будет автоматически создан. Заполните .env.');
});

process.on('SIGINT', () => { db.close(); process.exit(0); });
process.on('SIGTERM', () => { db.close(); process.exit(0); });
