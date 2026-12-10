import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupTemplateTariffs } from '../quote-tariffs.js';

const fetchImpl = async (url) => {
  const product = new URL(url).searchParams.get('urlPath');
  const specs = {
    ecs: [{ resourceSpecCode: 'x1.4u.8g.linux', planList: [
      { billingMode: 'ONDEMAND', amount: 0.45, usageFactor: 'duration', measureUnit: 4 },
      { billingMode: 'MONTHLY', amount: 216 }
    ] }],
    evs: [{ resourceSpecCode: 'GPSSD', planList: [
      { billingMode: 'ONDEMAND', amount: 0.00097, usageFactor: 'duration', measureUnit: 4 },
      { billingMode: 'MONTHLY', amount: 0.7 }
    ] }],
    eip: [{ resourceSpecCode: '12_bgp', planList: [
      { billingMode: 'ONDEMAND', amount: 0.8, usageFactor: 'upflow', measureUnit: 10 },
      { billingMode: 'ONDEMAND', amount: 0, usageFactor: 'downflow', measureUnit: 10 }
    ] }]
  };
  return { ok: true, json: async () => ({ product: { sample: specs[product] } }) };
};

test('postpaid tariff uses hourly ECS and disk, with outbound GB separate', async () => {
  const result = await lookupTemplateTariffs({ region: 'cn-north-4', flavorId: 'x1.4u.8g', systemDiskSize: 40, billingMode: 'postPaid', fetchImpl });
  assert.equal(result.period, 'hour');
  assert.equal(result.resource.total, 0.4888);
  assert.equal(result.traffic.perGb, 0.8);
});

test('prepaid tariff uses monthly ECS and disk while EIP stays metered', async () => {
  const result = await lookupTemplateTariffs({ region: 'cn-north-4', flavorId: 'x1.4u.8g', systemDiskSize: 40, billingMode: 'prePaid', fetchImpl });
  assert.equal(result.period, 'month');
  assert.equal(result.resource.total, 244);
  assert.equal(result.traffic.perGb, 0.8);
});

test('missing tariff is not inferred', async () => {
  await assert.rejects(lookupTemplateTariffs({ region: 'cn-north-4', flavorId: 'unknown', systemDiskSize: 40, billingMode: 'postPaid', fetchImpl }), /完整单位价格/);
});
