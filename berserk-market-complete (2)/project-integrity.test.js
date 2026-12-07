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
  assert.ok(html.includes('src="app.js?v=20261207-account-sections"'), 'frontend script cache version must match current release');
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

test('native deposit wallets are validated with their recipient address for every supported network', () => {
  const server = read('server.js');
  const start = server.indexOf('function cleanDepositWallets(raw) {');
  const end = server.indexOf('\nfunction randomOrderId()', start);
  assert.ok(start >= 0 && end > start, 'cleanDepositWallets must be available for regression testing');
  const source = server.slice(start, end).trim();
  const calls = [];
  const cleanDepositWallets = new vm.Script('(' + source + ')', { filename: 'cleanDepositWallets' })
    .runInNewContext({
      DEPOSIT_NETWORKS: ['SOL', 'ETH', 'BNB', 'TRX', 'TON', 'BASE'],
      DEPOSIT_ASSETS: ['USDT', 'USDC', 'GRAM', 'TON', 'SOL', 'ETH', 'BNB', 'TRX'],
      validateWallet: (address, network) => address === 'wallet-' + network,
      isValidDepositWalletConfig: (network, asset, wallet) => {
        assert.equal(wallet.address, 'wallet-' + network,
          'recipient address must be passed to isValidDepositWalletConfig for ' + network + ':' + asset);
        calls.push(network + ':' + asset);
        return true;
      }
    });
  const pairs = [
    ['TON', 'GRAM'], ['TON', 'TON'], ['SOL', 'SOL'], ['TRX', 'TRX'],
    ['ETH', 'ETH'], ['BNB', 'BNB'], ['BASE', 'ETH']
  ];
  const cleaned = cleanDepositWallets(pairs.map(([network, asset]) => ({
    network, asset, address: 'wallet-' + network
  })));
  assert.equal(cleaned.length, pairs.length);
  assert.deepEqual(calls, pairs.map(([network, asset]) => network + ':' + asset));
});

test('account dashboard is organized into accessible independent sections', () => {
  const html = read('index.html');
  const app = read('app.js');
  const expected = ['overview','deposits','profile','security','sessions','activity','orders'];
  const panels = [...html.matchAll(/data-account-panel="([^"]+)"/g)].map(match => match[1]);
  const nav = [...html.matchAll(/class="account-nav-button[^"]*" data-account-tab="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(panels, expected, 'account panels must remain in the agreed order');
  assert.deepEqual(nav, expected, 'every account panel must have one sidebar navigation item');
  assert.ok(html.includes('class="account-workspace"'), 'account layout must use the section workspace');
  assert.ok(html.includes('class="account-sidebar"'), 'account sidebar must be present');
  assert.ok(html.includes('data-account-tab="deposits"'), 'overview shortcuts must open their target section');
  assert.ok(html.includes('id="accountSessionsPanel"'), 'sessions must have a separate panel');
  assert.ok(html.includes('id="accountActivityPanel"'), 'security history must have a separate panel');
  assert.ok(app.includes('function setAccountTab(tab)'), 'account tab switching handler must exist');
  assert.ok(app.includes("setAccountTab(currentUser ? activeAccountTab : 'overview')"), 'account navigation must initialize on login');
});
