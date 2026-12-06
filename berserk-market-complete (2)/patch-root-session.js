
'use strict';

const fs = require('node:fs');

const file = 'server.js';
let source = fs.readFileSync(file, 'utf8');
const original = source;

function replaceExactly(oldText, newText, description) {
  const first = source.indexOf(oldText);

  if (
    first === -1 ||
    source.indexOf(oldText, first + oldText.length) !== -1
  ) {
    throw new Error(
      'Не найдено уникальное место: ' + description +
      '. server.js не изменён.'
    );
  }

  source =
    source.slice(0, first) +
    newText +
    source.slice(first + oldText.length);
}

// 1. Add root_session_id to the users table migration.
replaceExactly(
  "  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1']",
  "  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1'],\n  ['root_session_id', 'TEXT']",
  'users schema'
);

// 2. Load root_session_id for the current session.
replaceExactly(
  'SELECT u.id, u.email, u.role, s.id AS session_id, s.created_at AS session_created_at FROM sessions s',
  'SELECT u.id, u.email, u.role, u.root_session_id, s.id AS session_id, s.created_at AS session_created_at FROM sessions s',
  'getUser query'
);

// 3. Root session bypasses only the session-age waiting periods.
replaceExactly(
  '  const createdAt = Number(user.session_created_at);',
  '  if (user.root_session_id && user.session_id === user.root_session_id) return;\n  const createdAt = Number(user.session_created_at);',
  'session age check'
);

// 4. Assign the root session only during account registration.
// The conditional update prevents replacing an existing root session.
replaceExactly(
  "      const created = db.prepare('SELECT id,email,role FROM users WHERE id=?').get(Number(result.lastInsertRowid));",
  "      db.prepare('UPDATE users SET root_session_id=? WHERE id=? AND root_session_id IS NULL').run(details.id, Number(result.lastInsertRowid));\n      const created = db.prepare('SELECT id,email,role FROM users WHERE id=?').get(Number(result.lastInsertRowid));",
  'registration root session assignment'
);

// Final safety check.
if (source === original) {
  throw new Error('Изменения отсутствуют. Файл не записан.');
}

const backup = 'server.js.before-root-session';

if (fs.existsSync(backup)) {
  throw new Error(
    'Файл ' + backup + ' уже существует. Ничего не записано.'
  );
}

// Create backup before modifying server.js.
fs.copyFileSync(file, backup);
fs.writeFileSync(file, source, 'utf8');

console.log('SUCCESS: root session changes installed.');
console.log('Backup created: ' + backup);
console.log('Existing accounts are not automatically assigned a root session.');
