// Run: node scripts/numbering.check.ts  (the same rules as apps/backend/src/lib/billing.ts)
import assert from 'node:assert/strict';
import { DOC_KINDS, GST_NUMBER_LIMIT, formatNumber, localSeq, offlineSeriesFor, offlineTerminalOf, parseNumber } from '../src/lib/numbering.ts';

assert.deepEqual(DOC_KINDS.map((k) => offlineSeriesFor(k, 3)), ['S03', 'C03', 'D03', 'L03', 'P03']);
assert.equal(offlineSeriesFor('invoice', 12), 'S12');
assert.equal(offlineSeriesFor('proforma', 99), 'P99');
for (const bad of [0, 100, 1.5, NaN, -1]) assert.throws(() => offlineSeriesFor('invoice', bad), /1 to 99/);

assert.equal(formatNumber('S03', '2026-27', 1), 'S03/2026-27/0001');
assert.equal(formatNumber('SKY', '2026-27', 12345), 'SKY/2026-27/12345');
// every offline number fits GST's 16 characters, up to serial 9999
for (const k of DOC_KINDS) assert.ok(formatNumber(offlineSeriesFor(k, 99), '2026-27', 9999).length <= GST_NUMBER_LIMIT);
assert.equal(formatNumber('S03', '2026-27', 1).length, 16);

assert.deepEqual(parseNumber('S03/2026-27/0007'), { series: 'S03', financialYear: '2026-27', seq: 7 });
assert.equal(parseNumber('S03/26-27/0007'), null);
assert.equal(parseNumber('SKY/2026-27/0000'), null);
assert.equal(parseNumber('nonsense'), null);

assert.equal(offlineTerminalOf('S03'), 3);
assert.equal(offlineTerminalOf('SKY'), null); // an online series is not offline
assert.equal(offlineTerminalOf('CN'), null);
assert.equal(offlineTerminalOf('S3'), null);

// offline documents never share a local (financial year, serial) with online ones
assert.equal(localSeq('SKY/2026-27/0001', 1), 1);
assert.equal(localSeq('S03/2026-27/0001', 1), 3_000_001);
assert.notEqual(localSeq('S03/2026-27/0001', 1), localSeq('S04/2026-27/0001', 1));

console.log('numbering checks passed');
