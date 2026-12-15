import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fromInrPaise, inrPaise } from '../src/modules/payments/payment-money.js';

test('INR provider conversion rounds six-place invoice amounts once, half up', () => {
  assert.equal(inrPaise('7.123456'), 712);
  assert.equal(inrPaise('7.125000'), 713);
  assert.equal(inrPaise('0.005000'), 1);
  assert.equal(fromInrPaise(713).toFixed(2), '7.13');
  assert.throws(() => inrPaise('0.000001'));
  assert.throws(() => inrPaise('-1'));
  assert.throws(() => fromInrPaise(1.5));
});
