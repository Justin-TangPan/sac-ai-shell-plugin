import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudApi } from '../cloudapi.js';
import { commercialFlavor, intersectSaleableFlavors, templateAcceptsFlavor } from '../saleable-flavors.js';

const flavor = (id, extra = {}) => ({ id, vcpus: '4', ram: 8192, os_extra_specs: { 'cond:operation:status': 'normal', ...extra } });

test('template validation and billing constraints exclude unsuitable flavors', () => {
  assert.equal(templateAcceptsFlavor('x1.4u.8g'), true);
  assert.equal(templateAcceptsFlavor('c7.xlarge.2'), true);
  assert.equal(templateAcceptsFlavor('s6.large.2'), false);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:charge': 'period' }), 'postPaid'), false);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:charge': 'period' }), 'prePaid'), true);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:status': 'sellout' }), 'prePaid'), false);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:status': 'obt' }), 'prePaid'), false);
  assert.equal(commercialFlavor({ ...flavor('x1.4u.8g'), 'os-flavor-access:is_public': false }, 'postPaid'), false);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:status': 'abandon', 'cond:operation:az': 'cn-north-4a(normal),cn-north-4b(sellout)' }), 'postPaid', 'cn-north-4a'), true);
  assert.equal(commercialFlavor(flavor('x1.4u.8g', { 'cond:operation:status': 'abandon', 'cond:operation:az': 'cn-north-4a(normal),cn-north-4b(sellout)' }), 'postPaid', 'cn-north-4b'), false);
});

test('only flavors commercially present in every AZ are offered', () => {
  const options = intersectSaleableFlavors([
    [flavor('x1.4u.8g'), flavor('c7.xlarge.2')],
    [flavor('x1.4u.8g'), flavor('c7.xlarge.2', { 'cond:operation:status': 'sellout' })]
  ], 'postPaid');
  assert.deepEqual(options.map((x) => x.id), ['x1.4u.8g']);
  assert.match(options[0].label, /4 核 \/ 8 GB/);
});

test('cloud API queries account AZs and all flavor pages through native read bridge', async () => {
  const urls = [];
  const cloud = createCloudApi({
    region: 'cn-north-4',
    nativeProjects: async () => [{ name: 'cn-north-4', id: 'p1' }],
    nativeRequest: async ({ url }) => {
      urls.push(url);
      if (url.endsWith('/availability-zones')) return { status: 200, body: { availability_zones: [
        { availability_zone_id: 'cn-north-4a', type: 'Center' },
        { availability_zone_id: 'cn-north-4b', type: 'Center', mode: 'shared' },
        { availability_zone_id: 'cn-north-4d', type: 'Center', mode: 'dedicated' }
      ] } };
      if (url.endsWith('/os-availability-zone')) return { status: 200, body: { availabilityZoneInfo: [
        { zoneName: 'cn-north-4b', zoneState: { available: true } },
        { zoneName: 'cn-north-4a', zoneState: { available: true } }
      ] } };
      return { status: 200, body: { flavors: [flavor('x1.4u.8g')] } };
    }
  });
  await cloud.discoverProject('cn-north-4');
  const result = await cloud.listSaleableFlavors({ billingMode: 'postPaid' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.options.map((x) => x.id), ['x1.4u.8g']);
  assert.equal(urls.length, 3);
  assert.match(urls[1], /os-availability-zone/);
  assert.match(urls[2], /availability_zone=cn-north-4a/);
  assert.equal(result.evidence.targetAz, 'cn-north-4a');
});

test('AZ lookup failure cannot produce an unverified static list', async () => {
  const cloud = createCloudApi({ projectId: 'p1', nativeRequest: async () => ({ status: 403, body: {} }) });
  const result = await cloud.listSaleableFlavors();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'HTTP_403');
});
