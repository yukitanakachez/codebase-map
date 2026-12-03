import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totalPrice } from '../src/lib/price.js';

test('totalPrice adds up the items', () => {
  assert.equal(totalPrice([{ price: 1.5, qty: 2 }]), 3);
});
