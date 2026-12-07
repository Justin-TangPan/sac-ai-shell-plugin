import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createDeployHandler } from '../web-entry.js';

test('GET /deploy preserves the pinned asset through host authentication', async (t) => {
  const authorizeIndex = (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.searchParams.get('token') === 'local-launch') {
      assert.equal(url.pathname, '/');
      assert.equal(url.searchParams.has('solution_id'), false);
      response.writeHead(303, { location: './', 'set-cookie': 'session=authenticated; HttpOnly' });
      response.end();
      return false;
    }
    if (request.headers.cookie === 'session=authenticated') return true;
    response.writeHead(401);
    response.end('unauthorized');
    return false;
  };
  const server = createServer(createDeployHandler({ authorizeIndex }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = (query, options) => fetch(`${origin}/deploy${query}`, { redirect: 'manual', ...options });

  const rejected = await call('?solution_id=hermes-agent');
  assert.equal(rejected.status, 401);
  assert.equal(rejected.headers.get('location'), null);
  const accepted = await call('?solution_id=hermes-agent&version=1.0.0&token=local-launch&dsh_session_id=other');
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get('location'), './?solution_id=hermes-agent&version=1.0.0');
  assert.match(accepted.headers.get('set-cookie'), /HttpOnly/);
  assert.equal(accepted.headers.get('referrer-policy'), 'no-referrer');

  const latest = await call('?solution_id=hermes-agent', { headers: { cookie: 'session=authenticated' } });
  assert.equal(latest.headers.get('location'), './?solution_id=hermes-agent');
  assert.equal((await call('?solution_id=aa&solution_id=bb')).status, 400);
  assert.equal((await call('?solution_id=aa&version=')).status, 400);
  assert.equal((await call('?solution_id=aa', { method: 'POST' })).status, 405);
});
