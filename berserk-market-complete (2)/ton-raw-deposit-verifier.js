'use strict';

const { Cell } = require('@ton/core');

function tonHashToHex(value) {
  const raw = String(value || '').trim();
  if (/^[a-f0-9]{64}$/i.test(raw)) return raw.toLowerCase();
  if (!/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(raw)) return null;
  try {
    const bytes = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return bytes.length === 32 ? bytes.toString('hex') : null;
  } catch {
    return null;
  }
}

function decodeTonTextComment(message) {
  const body = message?.msg_data?.body
    || message?.message_content?.body
    || message?.body;
  if (typeof body !== 'string' || !body.trim() || body.length > 20000) return null;
  try {
    const bytes = Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (!bytes.length) return null;
    const cells = Cell.fromBoc(bytes);
    if (cells.length !== 1) return null;
    const slice = cells[0].beginParse();
    if (slice.remainingBits < 32 || slice.loadUint(32) !== 0) return null;
    const comment = slice.loadStringTail();
    return typeof comment === 'string' ? comment : null;
  } catch {
    return null;
  }
}

function decodeJettonTransferNotification(message) {
  const body = message?.msg_data?.body
    || message?.message_content?.body
    || message?.body;
  if (typeof body !== 'string' || !body.trim() || body.length > 20000) return null;
  try {
    const cells = Cell.fromBoc(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
    if (cells.length !== 1) return null;
    const slice = cells[0].beginParse();
    if (slice.remainingBits < 32 || slice.loadUint(32) !== 0x7362d09c) return null;
    const queryId = slice.loadUintBig(64);
    const amount = slice.loadCoins();
    const sender = slice.loadAddress();
    const payloadIsRef = slice.loadBit();
    const payload = payloadIsRef ? slice.loadRef().beginParse() : slice;
    if (payload.remainingBits < 32 || payload.loadUint(32) !== 0) return null;
    const memo = payload.loadStringTail();
    if (!sender || typeof memo !== 'string') return null;
    return { queryId: queryId.toString(), amount: amount.toString(), sender: sender.toRawString(), memo };
  } catch {
    return null;
  }
}

function accountAddress(transaction) {
  const candidates = [
    transaction?.account,
    transaction?.address?.account_address,
    transaction?.address?.address,
    transaction?.address,
    transaction?.account_address
  ];
  return candidates.find(value => typeof value === 'string' && value.trim()) || null;
}

function successfulOrdinaryTransaction(transaction) {
  const description = transaction?.description;
  const compute = description?.compute_ph;
  const action = description?.action;
  return description?.aborted === false
    && compute?.skipped === false
    && compute?.success === true
    && action?.success === true;
}

function decimalToAtomic(value, decimals = 9) {
  const match = String(value).match(/^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,9}))?$/);
  if (!match) throw new Error('invalid decimal amount');
  const fraction = (match[2] || '').padEnd(decimals, '0');
  return BigInt(match[1]) * (10n ** BigInt(decimals)) + BigInt(fraction || '0');
}

function verifyNativeGramTrace(trace, deposit, canonicalizeAddress) {
  const traceState = trace?.trace_state || trace?.trace_info?.trace_state;
  const pendingMessages = trace?.trace_info?.pending_messages ?? trace?.pending_messages ?? 0;
  if (!trace || traceState !== 'complete' || trace.is_incomplete === true
      || trace.emulated === true || Number(pendingMessages) !== 0 || trace.warning) {
    return { verified: false, reason: 'trace_incomplete' };
  }

  const transactions = trace.transactions;
  if (!transactions || typeof transactions !== 'object' || Array.isArray(transactions)) {
    return { verified: false, reason: 'transactions_missing' };
  }

  const submittedHash = tonHashToHex(deposit?.tx_hash);
  const expectedAddress = canonicalizeAddress(deposit?.wallet_address);
  if (!submittedHash || !expectedAddress || !deposit?.memo) {
    return { verified: false, reason: 'deposit_data_invalid' };
  }

  let amountAtomic;
  let minTime;
  try {
    amountAtomic = decimalToAtomic(deposit.payment_amount || deposit.amount, 9);
    minTime = Math.floor(Number(deposit.created_at) / 1000) - 60;
    if (amountAtomic <= 0n || !Number.isFinite(minTime)) throw new Error('invalid deposit');
  } catch {
    return { verified: false, reason: 'deposit_data_invalid' };
  }

  const entries = Object.entries(transactions);
  const senderEntry = entries.find(([key, tx]) =>
    tonHashToHex(key) === submittedHash || tonHashToHex(tx?.hash) === submittedHash
  );
  if (!senderEntry) return { verified: false, reason: 'submitted_transaction_missing' };

  const [senderKey, senderTx] = senderEntry;
  const senderHash = tonHashToHex(senderTx?.hash || senderKey);
  const senderAddress = canonicalizeAddress(accountAddress(senderTx) || '');
  const senderTime = Number(senderTx?.utime ?? senderTx?.now ?? 0);
  if (!senderHash || senderHash !== submittedHash || !senderAddress || !successfulOrdinaryTransaction(senderTx)
      || !Number.isFinite(senderTime) || senderTime < minTime) {
    return { verified: false, reason: 'sender_transaction_not_successful' };
  }

  const outboundMessages = Array.isArray(senderTx.out_msgs) ? senderTx.out_msgs : [];
  for (const outbound of outboundMessages) {
    const messageHash = tonHashToHex(outbound?.hash);
    const source = canonicalizeAddress(outbound?.source || '');
    const destination = canonicalizeAddress(outbound?.destination || '');
    if (!messageHash || source !== senderAddress || destination !== expectedAddress
        || String(outbound?.value ?? '') !== amountAtomic.toString()
        || outbound?.bounced === true
        || (outbound?.msg_type && outbound.msg_type !== 'int_msg')
        || decodeTonTextComment(outbound) !== String(deposit.memo)) {
      continue;
    }

    const recipientEntry = entries.find(([, tx]) => {
      const incoming = tx?.in_msg;
      return canonicalizeAddress(accountAddress(tx) || '') === expectedAddress
        && tonHashToHex(incoming?.hash) === messageHash;
    });
    if (!recipientEntry) continue;

    const [, recipientTx] = recipientEntry;
    const incoming = recipientTx.in_msg;
    const recipientTime = Number(recipientTx?.utime ?? recipientTx?.now ?? 0);
    const recipientHash = tonHashToHex(recipientTx?.hash || recipientEntry[0]);
    if (!recipientHash || !successfulOrdinaryTransaction(recipientTx)
        || !Number.isFinite(recipientTime) || recipientTime < senderTime
        || incoming?.bounced === true
        || canonicalizeAddress(incoming?.source || '') !== senderAddress
        || canonicalizeAddress(incoming?.destination || '') !== expectedAddress
        || String(incoming?.value ?? '') !== amountAtomic.toString()
        || decodeTonTextComment(incoming) !== String(deposit.memo)) {
      continue;
    }

    return {
      verified: true,
      senderTransactionHash: senderHash,
      recipientTransactionHash: recipientHash
    };
  }

  return { verified: false, reason: 'matching_successful_transfer_not_found' };
}

module.exports = { tonHashToHex, decodeTonTextComment, decodeJettonTransferNotification, successfulOrdinaryTransaction, decimalToAtomic, verifyNativeGramTrace };
