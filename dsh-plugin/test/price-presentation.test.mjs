import test from 'node:test';
import assert from 'node:assert/strict';
import { presentQuote } from '../price-presentation.js';

test('postpaid uses an explicit hourly price and per GB tariff', () => {
  const actual = presentQuote({ billingMode: 'postPaid', quote: { totalHourly: 0.274, totalMonthly: 200 }, traffic: { perGb: 0.8 } });
  assert.equal(actual.summary, '¥0.274 /小时 + ¥0.80 /GB');
  assert.equal(actual.monthlyReference, '¥200.00 /月（参考估算，非小时单价）');
  assert.equal(actual.complete, true);
});

test('prepaid retains monthly units and separately shows metered traffic', () => {
  const actual = presentQuote({ billingMode: 'prePaid', quote: { totalMonthly: 265.6, period: 'month' }, traffic: { perGb: 0.8 } });
  assert.equal(actual.summary, '¥265.60 /月 + ¥0.80 /GB');
  assert.equal(actual.complete, true);
});

test('a monthly quote does not become an hourly price', () => {
  const actual = presentQuote({ billingMode: 'postPaid', quote: { totalMonthly: 265.6, period: 'month' } });
  assert.equal(actual.summary, '小时资源单价待查询 + 流量单价待查询');
  assert.equal(actual.monthlyReference, '¥265.60 /月（参考估算，非小时单价）');
  assert.equal(actual.complete, false);
});

test('an unlabelled total and unlabelled traffic amount are not tariffs', () => {
  const actual = presentQuote({ billingMode: 'prePaid', quote: { total: 500 }, traffic: { amount: 0.8 } });
  assert.equal(actual.complete, false);
  assert.deepEqual(actual.missing, ['resource-unit-price', 'traffic-unit-price']);
});

test('small system disk charges retain four decimal places', () => {
  const actual = presentQuote({ billingMode: 'postPaid', quote: { totalHourly: 0.4888 }, traffic: { perGb: 0.8 } });
  assert.equal(actual.summary, '¥0.4888 /小时 + ¥0.80 /GB');
});
