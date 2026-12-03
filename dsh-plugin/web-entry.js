const solutionIdPattern = /^[a-z0-9][a-z0-9-]{1,63}$/;
const versionPattern = /^\d+\.\d+\.\d+$/;
const privateHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

export function createDeployHandler(connection) {
  return (request, response) => {
    if (request.method !== 'GET') {
      response.writeHead(405, { ...privateHeaders, allow: 'GET' });
      response.end();
      return;
    }

    const { searchParams } = new URL(request.url, 'http://localhost');
    const ids = searchParams.getAll('solution_id');
    const versions = searchParams.getAll('version');
    const regions = searchParams.getAll('region');
    if (ids.length !== 1 || !solutionIdPattern.test(ids[0]) || versions.length > 1 || regions.length > 1 ||
        (versions.length === 1 && (versions[0].length > 48 || !versionPattern.test(versions[0])))) {
      response.writeHead(400, { ...privateHeaders, 'content-type': 'text/plain; charset=utf-8' });
      response.end('方案入口无效，请使用运营发布的方案链接。');
      return;
    }

    const target = new URLSearchParams({ solution_id: ids[0] });
    if (versions.length === 1) target.set('version', versions[0]);
    if (regions.length === 1) target.set('region', regions[0]);
    const location = './?' + target;

    // The host exchanges its launch token only at the root. Keep the two
    // business parameters on its clean redirect without exposing the token.
    const tokens = new URLSearchParams();
    for (const token of searchParams.getAll('token')) tokens.append('token', token);
    const authRequest = { method: request.method, headers: request.headers, url: tokens.size ? '/?' + tokens : '/' };
    const authResponse = {
      writeHead(status, headers) {
        response.writeHead(status, {
          ...headers,
          ...privateHeaders,
          ...(status === 303 ? { location } : {})
        });
      },
      end: (body) => response.end(body)
    };
    if (!connection.authorizeIndex(authRequest, authResponse)) return;
    response.writeHead(303, { ...privateHeaders, location });
    response.end();
  };
}

export function registerDeployRoute(ctx) {
  ctx.inject?.(['webServer', 'connection'], (scope) => {
    if (typeof scope.webServer?.register !== 'function' || typeof scope.connection?.authorizeIndex !== 'function') return;
    scope.effect(() => scope.webServer.register({
      kind: 'exact', path: '/deploy', handler: createDeployHandler(scope.connection)
    }), 'ai-deploy-workbench: GET /deploy');
  });
}
