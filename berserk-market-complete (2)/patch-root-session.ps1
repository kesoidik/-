
$ErrorActionPreference = 'Stop'
$path = Join-Path (Get-Location) 'server.js'
$source = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)

$oldSchema = "  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1']"
$newSchema = "  ['totp_last_counter', 'INTEGER NOT NULL DEFAULT -1'],`r`n  ['root_session_id', 'TEXT']"

if (-not $source.Contains($oldSchema)) {
    throw 'Не найдено место для добавления root_session_id. Файл не изменён.'
}
$source = $source.Replace($oldSchema, $newSchema)

$oldLookup = 'SELECT u.id, u.email, u.role, s.id AS session_id, s.created_at AS session_created_at FROM sessions s'
$newLookup = 'SELECT u.id, u.email, u.role, u.root_session_id, s.id AS session_id, s.created_at AS session_created_at FROM sessions s'

if (-not $source.Contains($oldLookup)) {
    throw 'Не найден запрос getUser. Файл не изменён.'
}
$source = $source.Replace($oldLookup, $newLookup)

$oldAge = @'
  const createdAt = Number(user.session_created_at);
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
'@
$newAge = @'
  if (user.root_session_id && user.session_id === user.root_session_id) return;
  const createdAt = Number(user.session_created_at);
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
'@

if (-not $source.Contains($oldAge)) {
    throw 'Не найден блок проверки возраста сессии. Файл не изменён.'
}
$source = $source.Replace($oldAge, $newAge)

$oldRegister = @'
      db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());
      const created = db.prepare('SELECT id,email,role FROM users WHERE id=?').get(Number(result.lastInsertRowid));
'@
$newRegister = @'
      db.prepare('INSERT INTO sessions(id,token_hash,user_id,expires_at,created_at,device_name,user_agent,ip_address,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(details.id, tokenHash, Number(result.lastInsertRowid), expiresAt, Date.now(), details.deviceName, details.userAgent, details.ipAddress, Date.now());
      db.prepare('UPDATE users SET root_session_id=? WHERE id=? AND root_session_id IS NULL')
        .run(details.id, Number(result.lastInsertRowid));
      const created = db.prepare('SELECT id,email,role FROM users WHERE id=?').get(Number(result.lastInsertRowid));
'@

if (-not $source.Contains($oldRegister)) {
    throw 'Не найден блок создания сессии регистрации. Файл не изменён.'
}
$source = $source.Replace($oldRegister, $newRegister)

[System.IO.File]::WriteAllText($path, $source, [System.Text.UTF8Encoding]::new($false))
Write-Output 'Изменения внесены в server.js'
