'use strict';

const crypto = require('node:crypto');

function canonicalBalanceAtomic(amountAtomic, decimals) {
  const precision = Number(decimals);
  if (!Number.isInteger(precision) || precision < 0 || precision > 18) throw new RangeError('Unsupported asset precision');
  const amount = BigInt(amountAtomic);
  if (amount < 0n) throw new RangeError('Balance amounts cannot be negative');
  return amount * (10n ** BigInt(18 - precision));
}

function randomIncrementAtomic(decimals) {
  const precision = Number(decimals);
  if (!Number.isInteger(precision) || precision < 4 || precision > 18) throw new RangeError('At least 4 decimal places are required for unique no-memo payments');
  const exclusiveLimit = 10n ** BigInt(precision - 3);
  const bits = (exclusiveLimit - 1n).toString(2).length;
  const byteLength = Math.ceil(bits / 8);
  const excessBits = byteLength * 8 - bits;
  for (let attempt = 0; attempt < 128; attempt++) {
    const bytes = crypto.randomBytes(byteLength);
    if (excessBits) bytes[0] &= 0xff >>> excessBits;
    const candidate = BigInt('0x' + bytes.toString('hex'));
    if (candidate > 0n && candidate < exclusiveLimit) return candidate;
  }
  throw new Error('Unable to generate a unique payment increment');
}

function formatCanonicalBalance(value) {
  const amount = BigInt(value || '0');
  if (amount < 0n) throw new RangeError('Balance amounts cannot be negative');
  const scale = 10n ** 18n;
  const whole = amount / scale;
  const fraction = (amount % scale).toString().padStart(18, '0').replace(/0+$/, '');
  return whole.toString() + (fraction ? '.' + fraction : '');
}

module.exports = { canonicalBalanceAtomic, randomIncrementAtomic, formatCanonicalBalance };
