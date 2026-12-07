'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');

test('server and browser application parse as JavaScript', () => {
  for (const file of ['server.js','app.js','ton-raw-deposit-verifier.js']) assert.doesNotThrow(() => new vm.Script(read(file), { filename: file }));
});
test('HTML loads frontend assets and has unique static IDs', () => {
  const html = read('index.html');
  assert.ok(html.includes('<html lang="ru">'));
  assert.ok(html.includes('src="app.js?v=20261207-audit-fixes"'), 'frontend script cache version must match current release');
  assert.ok(html.includes('href="style.css'));
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
  for (const id of ['depositAssetSelect','depositNetworkSelect','accountDepositBalances','cryptoExchangeSettings']) assert.ok(ids.includes(id), 'missing HTML id ' + id);
  assert.equal(ids.length, new Set(ids).size, 'HTML contains duplicate id attributes');
});

test('deposit and admin endpoints remain wired to the frontend', () => {
  const server = read('server.js'), app = read('app.js');
  for (const route of ['/api/deposits','/api/admin/deposits','/api/admin/users','/api/admin/audit']) {
    assert.ok(server.includes(route), 'missing server route ' + route);
    assert.ok(app.includes(route), 'missing frontend call ' + route);
  }
  assert.ok(app.includes('function depositNetworkLabel(network)'), 'missing GRAM display-label helper');
  assert.ok(app.includes('const ownOrders = orders;'), 'order history must use server-scoped user_id results');
  assert.ok(server.includes('CREATE UNIQUE INDEX IF NOT EXISTS idx_deposit_payment_amount_unique'), 'deposit amount index must be idempotent');
  assert.ok(server.includes('users_primary_email_not_backup_insert'), 'primary and backup emails must not overlap');
  assert.ok(server.includes('Buffer.concat(chunks).toString(\'utf8\')'), 'request readers must decode complete UTF-8 buffers');
  assert.ok(server.includes('BEGIN IMMEDIATE'), 'deposit allocation must be serialized');
  assert.match(app, /data-deposit-verify/);
});
