import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';

import { probeApplicationEndpoint, summarizeCesMetric } from '../instance-diagnostics.js';

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try { await run(`http://127.0.0.1:${port}/`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('application probe distinguishes healthy, unavailable and unsafe endpoints', async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<title>ready</title>');
  }, async (url) => {
    const result = await probeApplicationEndpoint(url, { allowPrivateHosts: true });
    assert.equal(result.status, 'pass');
    assert.equal(result.httpStatus, 200);
  });
  await withServer((_request, response) => {
    response.writeHead(502, { Server: 'nginx/1.18.0' });
    response.end('bad gateway');
  }, async (url) => {
    const result = await probeApplicationEndpoint(url, { allowPrivateHosts: true });
    assert.equal(result.status, 'fail');
    assert.match(result.reason, /HTTP 502/);
  });
  const blocked = await probeApplicationEndpoint('http://127.0.0.1:9/');
  assert.equal(blocked.status, 'fail');
  assert.match(blocked.reason, /私有网络/);
});

test('CES metric summaries retain real points and never invent missing data', () => {
  const result = summarizeCesMetric({
    ok: true,
    data: { metric_data: [{ unit: '%', datapoints: [
      { timestamp: 1, average: 12.5 },
      { timestamp: 2, average: 17.5 }
    ] }] }
  }, 'cpu_util');
  assert.equal(result.status, 'pass');
  assert.equal(result.latest, 17.5);
  assert.equal(result.average, 15);
  assert.equal(result.points.length, 2);

  const missing = summarizeCesMetric({ ok: true, data: { metric_data: [] } }, 'memory_util');
  assert.equal(missing.status, 'unknown');
  assert.deepEqual(missing.points, []);
});
