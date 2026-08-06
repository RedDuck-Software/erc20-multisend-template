import { strict as assert } from 'node:assert';
import { parseRecipients, dedupeRows } from '../src/lib/csv.js';

const noHeader = parseRecipients(
  '0x0000000000000000000000000000000000000000,1.5',
  18,
);
assert.equal(noHeader.rows.length, 1);
assert.equal(noHeader.errors.length, 0);
assert.equal(noHeader.total, 1_500_000_000_000_000_000n);

const withHeader = parseRecipients(
  [
    'recipient,amount',
    '0x1111111111111111111111111111111111111111,2',
  ].join('\n'),
  18,
);
assert.equal(withHeader.rows.length, 1);
assert.equal(withHeader.errors.length, 1);
assert.match(withHeader.errors[0], /Line 1: invalid recipient address/);
assert.equal(withHeader.total, 2_000_000_000_000_000_000n);

const wideExport = parseRecipients(
  [
    'Timestamp,Name,Last name,Email,Wallet?,Lead ID,ETH address,tokens to transfer',
    'now,A,B,a@example.com,true,1,0x2222222222222222222222222222222222222222,3',
  ].join('\n'),
  6,
);
assert.equal(wideExport.rows.length, 0);
assert.equal(wideExport.errors.length, 2);
assert.match(wideExport.errors[0], /Line 1: expected address,amount/);
assert.match(wideExport.errors[1], /Line 2: expected address,amount/);
assert.equal(wideExport.total, 0n);

const extraColumn = parseRecipients(
  '0x2222222222222222222222222222222222222222,3,note',
  6,
);
assert.equal(extraColumn.rows.length, 0);
assert.equal(extraColumn.errors.length, 1);
assert.match(extraColumn.errors[0], /Line 1: expected address,amount/);

const duplicates = parseRecipients(
  [
    '0x3333333333333333333333333333333333333333,1',
    '0x3333333333333333333333333333333333333333,2',
  ].join('\n'),
  18,
);
assert.equal(duplicates.duplicates.length, 1);
assert.equal(dedupeRows(duplicates.rows).length, 1);

console.log('Smoke tests passed');
