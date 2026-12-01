import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Script } from 'node:vm';

const script = new Script(await readFile(new URL('../client.js', import.meta.url), 'utf8'));
const resolved = { ok: true, solutionId: 'hermes-agent', version: '1.2.0', panelToken: 'test-token', workspacePath: '/solutions' };

function fixture({ release = resolved, failedEntries = 0 } = {}) {
  const calls = [];
  const opened = [];
  const alerts = [];
  let created = 0;
  let panelOpens = 0;
  let prompts = 0;
  let activeSession = null;
  const history = {
    state: { hostState: 'preserved' },
    replaceState(next) { this.state = next; }
  };
  const sessions = {
    async create() { return { id: `session-${++created}` }; },
    retain() { return { ready: Promise.resolve({ session: { async prompt() { prompts++; return { ok: true }; } } }), release() {} }; }
  };
  const ctx = {
    sessions,
    workspaces: { async create({ path }) { assert.equal(path, "/solutions"); return { workspaceId: "solutions" }; } },
    uiWorkspace: { openSession(id) { opened.push(id); activeSession = id; } },
    uiSession: { adapter: { current: { get value() { return { key: activeSession }; } } } },
    slots: { inject(_name, fn) { fn(); }, register() {} },
    inject(keys, fn) {
      if (keys.includes('sidebarRight')) fn({ sidebarRight: { openTab() { panelOpens++; } } });
    },
    effect(fn) { fn(); }
  };
  const fetch = async (input, init = {}) => {
    const url = new URL(input, 'http://localhost');
    const params = init.body ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
    calls.push([init.method ?? 'GET', params]);
    const result = params.action === 'resolveentry' ? release
      : params.action === 'get' ? { ok: true, panelToken: 'test-token' }
      : failedEntries-- > 0 ? { ok: false, error: { message: '绑定暂时失败' } }
      : { ok: true, created: !params.resume };
    return { ok: true, async json() { return result; } };
  };
  async function launch(query) {
    const react = { Component: class {}, createElement() {}, useState() {}, useEffect() {}, useMemo() {} };
    const window = {
      history,
      location: { href: `http://localhost/${query}` },
      alert: (message) => alerts.push(message),
      __ModuleLoader__: { load: ({ factory }) => factory(() => react).apply(ctx) }
    };
    const document = { createElement: () => ({}), head: { append() {} } };
    script.runInNewContext({ window, document, fetch, URL, URLSearchParams });
    await setImmediate();
  }
  return { launch, calls, opened, alerts, history, get created() { return created; }, get panelOpens() { return panelOpens; }, get prompts() { return prompts; } };
}

test('普通浏览器访问保留 AI Shell 的普通会话入口', async () => {
  const client = fixture();
  await client.launch('');
  assert.deepEqual(client.calls, []);
  assert.equal(client.created, 0);
  assert.equal(client.panelOpens, 0);
});

test('不可用的发布版本明确提示且不创建空会话', async () => {
  const client = fixture({ release: { ok: false, error: { message: '方案已下线' } } });
  await client.launch('?solution_id=hermes-agent&version=0.1.0');
  assert.deepEqual(client.calls, [['GET', { action: 'resolveentry', solution_id: 'hermes-agent', version: '0.1.0' }]]);
  assert.deepEqual(client.alerts, ['方案已下线']);
  assert.equal(client.created, 0);
});

test('无版本链接绑定解析后的版本，刷新恢复，重新访问创建独立草稿', async () => {
  const client = fixture();
  const link = '?solution_id=hermes-agent&dsh_session_id=external-session';
  await client.launch(link);
  await client.launch(link);
  client.history.state = {};
  await client.launch(link);
  assert.deepEqual(client.calls, [
    ['GET', { action: 'resolveentry', solution_id: 'hermes-agent' }],
    ['POST', { action: 'entry', solution_id: 'hermes-agent', dsh: 'session-1', version: '1.2.0' }],
    ['GET', { action: 'get', dsh: 'session-1' }],
    ['POST', { action: 'entry', solution_id: 'hermes-agent', dsh: 'session-1', version: '1.2.0', resume: true }],
    ['GET', { action: 'resolveentry', solution_id: 'hermes-agent' }],
    ['POST', { action: 'entry', solution_id: 'hermes-agent', dsh: 'session-2', version: '1.2.0' }]
  ]);
  assert.deepEqual(client.opened, ['session-1', 'session-1', 'session-2']);
  assert.deepEqual(client.alerts, []);
  assert.equal(client.created, 2);
  assert.equal(client.panelOpens, 3);
  assert.equal(client.prompts, 2);
});

test('首次绑定失败后刷新仍使用原会话和已固定版本重试', async () => {
  const client = fixture({ failedEntries: 1 });
  const link = '?solution_id=hermes-agent';
  await client.launch(link);
  assert.equal(client.history.state.hostState, 'preserved');
  assert.deepEqual(client.opened, []);
  await client.launch(link);
  assert.deepEqual(client.alerts, ['绑定暂时失败']);
  assert.equal(client.created, 1);
  assert.deepEqual(client.calls.slice(2), [
    ['GET', { action: 'resolveentry', solution_id: 'hermes-agent', version: '1.2.0' }],
    ['POST', { action: 'entry', solution_id: 'hermes-agent', dsh: 'session-1', version: '1.2.0' }]
  ]);
  assert.deepEqual(client.opened, ['session-1']);
});
