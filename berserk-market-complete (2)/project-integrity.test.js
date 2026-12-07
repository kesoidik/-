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
  assert.ok(html.includes('src="app.js?v=20261207-short-copy-six-blocks"'), 'frontend script cache version must match current release');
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


test('deposit creation, hash submission and verification do not ask for password or 2FA', () => {
  const server = read('server.js');
  const app = read('app.js');
  const start = server.indexOf('// BERSERK_DEPOSITS_V2:');
  const end = server.indexOf('// BERSERK_EMAIL_CHANGE_V1:', start);
  assert.ok(start >= 0 && end > start, 'deposit handlers must remain isolated');
  const handlers = server.slice(start, end);
  assert.ok(!handlers.includes('consumeTotpOrRecoveryCode'), 'deposit flows must not require TOTP');
  assert.ok(!handlers.includes('verifyPassword('), 'deposit flows must not request the account password');
  assert.ok(server.includes('const rootPasskeyCount = rootSession && mutatingMethod'), 'root WebAuthn must depend on registered passkeys');
  assert.ok(server.includes('if (rootPasskeyCount > 0) {'), 'root WebAuthn must run only when a passkey exists');
  assert.ok(server.includes('if (!passkeys.length) return sendJson(res, 200, { required: false });'),
    'the server must report that WebAuthn is optional when no key is registered');
  assert.ok(app.includes('if (challengeData.required === false) return null;'),
    'the browser must skip WebAuthn when no key is registered');
  assert.ok(app.includes("if (proof) headers['X-BM-Passkey-Proof']"),
    'the browser must send passkey proof only when required');
});

test('native GRAM is separate from the TON network and legacy TON balance', () => {
  const server = read('server.js');
  const app = read('app.js');
  const html = read('index.html');
  assert.ok(server.includes("const DEPOSIT_ASSETS = ['USDT', 'USDC', 'GRAM', 'TON', 'SOL', 'ETH', 'BNB', 'TRX'];"));
  assert.ok(server.includes("const creditedAsset = deposit.asset === 'GRAM' ? 'GRAM' : 'TON';"),
    'native GRAM deposits must credit GRAM and legacy TON deposits must remain TON');
  assert.ok(app.includes('function depositNetworkLabel(network) { return network; }'));
  assert.ok(app.includes('function depositAssetLabel(asset) { return asset; }'));
  assert.ok(app.includes("GRAM: 'GRAM', TON: 'TON'"), 'balance labels must distinguish GRAM and TON');
  assert.ok(html.includes('value="GRAM">GRAM (нативный)</option>'));
  assert.ok(html.includes('value="TON">TON</option>'), 'TON is the network name, not the native asset label');
});

test('stablecoin deposit pairs are restricted to official token contracts and decimals', () => {
  const server = read('server.js');
  const app = read('app.js');
  const contracts = [
    "'TON:USDT': { address: 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs', decimals: 6 }",
    "'SOL:USDT': { address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', decimals: 6 }",
    "'SOL:USDC': { address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6 }",
    "'TRX:USDT': { address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', decimals: 6 }",
    "'ETH:USDT': { address: '0xdac17f958d2ee523a2206206994597c13d831ec7', decimals: 6 }",
    "'ETH:USDC': { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', decimals: 6 }",
    "'BASE:USDC': { address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', decimals: 6 }"
  ];
  for (const contract of contracts) {
    assert.ok(server.includes(contract), 'server is missing official token config: ' + contract);
    const address = contract.match(/address: '([^']+)'/)?.[1];
    assert.ok(address && app.includes("'" + address + "'"),
      'admin UI is missing the server-approved contract address: ' + contract);
  }
  assert.ok(!server.includes("'BNB:USDT'"));
  assert.ok(!server.includes("'BNB:USDC'"));
  assert.ok(!server.includes("'BASE:USDT'"));
  assert.ok(!server.includes("'TON:USDC'"));
  assert.ok(server.includes('return tokenAddressValid && officialTokenConfigMatches(network, asset, wallet?.tokenAddress, wallet?.decimals);'));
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
        assert.equal(wallet.address, 'wallet-' + network, 'recipient address missing for ' + network + ':' + asset);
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

test('2FA input fields and passkey recovery stay optional when 2FA is disabled', () => {
  const html = read('index.html');
  const app = read('app.js');
  const server = read('server.js');
  for (const id of ['accountEmailChangeTotp','accountPasswordTotp','accountLoginLockTotpCode','sessionRenewalTotpCode']) {
    const field = html.match(new RegExp('<input[^>]*id="' + id + '"[^>]*>'));
    assert.ok(field, 'missing optional 2FA field ' + id);
    assert.match(field[0], /data-totp-optional/);
    assert.match(field[0], /hidden/);
  }
  assert.ok(app.includes('function renderOptionalTotpInputs(enabled)'), 'optional fields must follow actual 2FA state');
  assert.ok(app.includes('if (currentStatus.totpEnabled) {'), 'passkey recovery prompts for a code only when 2FA is enabled');
  assert.ok(server.includes('if (Number(account.totp_enabled) === 1 && !consumeTotpOrRecoveryCode'), 'passkey recovery verifies a code only when 2FA is enabled');
  assert.ok(!server.includes('Для безопасного восстановления сначала должна быть включена двухфакторная аутентификация'));
});


test('HTML escaping safely converts numeric and nullable values', () => {
  const app = read('app.js');
  const start = app.indexOf('function escapeHtml(str) {');
  const end = app.indexOf('\n}', start) + 2;
  assert.ok(start >= 0 && end > start, 'escapeHtml helper must exist');
  const escapeHtml = new vm.Script('(' + app.slice(start, end) + ')').runInNewContext();
  assert.equal(escapeHtml(9), '9');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml('<GRAM & TON>'), '&lt;GRAM &amp; TON&gt;');
});

test('updates preserve the existing SQLite database and owner identity', () => {
  const server = read('server.js');
  const gitignore = read('.gitignore');
  assert.ok(server.includes("const DATA_DIR = path.join(ROOT, 'data');"));
  assert.ok(server.includes("new DatabaseSync(path.join(DATA_DIR, 'berserk-market.sqlite'))"));
  const ignored = gitignore.split(String.fromCharCode(10)).map(line => line.trim());
  assert.ok(ignored.includes('.env'));
  assert.ok(ignored.includes('data/'));
  const start = server.indexOf('function bootstrapOwnerAccount() {');
  const end = server.indexOf('bootstrapOwnerAccount();', start);
  assert.ok(start >= 0 && end > start, 'owner bootstrap must remain explicit and stable');
  const bootstrap = server.slice(start, end);
  assert.ok(bootstrap.includes("SELECT value FROM settings WHERE key=?"), 'owner ID must come from persisted settings');
  assert.ok(bootstrap.includes("run('ownerUserId', String(OWNER_USER_ID))"), 'owner ID must remain persisted');
  assert.ok(!bootstrap.includes('DELETE FROM users'), 'updates must not delete user accounts');
  assert.ok(!bootstrap.includes('UPDATE users SET password_hash'), 'updates must not overwrite an existing owner password');
});
