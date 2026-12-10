import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

const PRIVATE_V4 = [
  /^0\./, /^10\./, /^127\./, /^169\.254\./, /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./
];

function privateAddress(address) {
  if (net.isIPv4(address)) return PRIVATE_V4.some((pattern) => pattern.test(address));
  if (net.isIPv6(address)) {
    const normalized = address.toLowerCase();
    return normalized === '::1' || normalized.startsWith('fe80:')
      || normalized.startsWith('fc') || normalized.startsWith('fd');
  }
  return false;
}

async function assertPublicEndpoint(url, allowPrivateHosts) {
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('应用地址不是可信的 HTTP/HTTPS 地址。');
  }
  if (allowPrivateHosts) return;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const rows = await dns.lookup(host, { all: true, verbatim: true });
  if (!rows.length || rows.some((row) => privateAddress(row.address))) {
    throw new Error('应用地址解析到本机或私有网络，已阻止健康探测。');
  }
}

function requestOnce(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const started = Date.now();
    const request = transport.request(url, {
      method: 'GET',
      timeout: timeoutMs,
      rejectUnauthorized: false,
      headers: {
        'User-Agent': 'SAC-Instance-Health/1.0',
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8'
      }
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        if (size >= 65536) return;
        const next = chunk.subarray(0, 65536 - size);
        chunks.push(next);
        size += next.length;
      });
      response.on('end', () => resolve({
        status: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
        latencyMs: Date.now() - started,
        url: url.href
      }));
    });
    request.on('timeout', () => request.destroy(new Error('连接超时')));
    request.on('error', reject);
    request.end();
  });
}

export async function probeApplicationEndpoint(rawUrl, {
  timeoutMs = 8000,
  allowPrivateHosts = false,
  maxRedirects = 2
} = {}) {
  let url;
  try { url = new URL(String(rawUrl || '')); } catch {
    return { status: 'unknown', reachable: false, reason: '没有可用的应用访问地址。' };
  }
  try {
    await assertPublicEndpoint(url, allowPrivateHosts);
    let response = await requestOnce(url, timeoutMs);
    if (response.status === 400 && /plain http request was sent to https port/i.test(response.body)
        && url.protocol === 'http:') {
      url.protocol = 'https:';
      response = await requestOnce(url, timeoutMs);
    }
    for (let index = 0; index < maxRedirects && [301, 302, 303, 307, 308].includes(response.status); index++) {
      const location = response.headers.location;
      if (!location) break;
      url = new URL(location, url);
      await assertPublicEndpoint(url, allowPrivateHosts);
      response = await requestOnce(url, timeoutMs);
    }
    const server = String(response.headers.server || '');
    if (response.status >= 500) {
      return {
        status: 'fail', reachable: true, httpStatus: response.status,
        effectiveUrl: response.url, latencyMs: response.latencyMs,
        reason: `应用入口返回 HTTP ${response.status}${server ? `（${server}）` : ''}，上游应用暂不可用。`
      };
    }
    if ((response.status >= 200 && response.status < 400) || response.status === 401 || response.status === 403) {
      return {
        status: 'pass', reachable: true, httpStatus: response.status,
        effectiveUrl: response.url, latencyMs: response.latencyMs,
        reason: `应用端口可访问，HTTP ${response.status}。`
      };
    }
    return {
      status: 'unknown', reachable: true, httpStatus: response.status,
      effectiveUrl: response.url, latencyMs: response.latencyMs,
      reason: `应用端口可访问，但返回 HTTP ${response.status}，业务就绪状态待确认。`
    };
  } catch (error) {
    return {
      status: 'fail', reachable: false, effectiveUrl: url.href,
      reason: `应用入口不可访问：${error?.message || error}`
    };
  }
}

export function summarizeCesMetric(result, metricName) {
  if (!result?.ok) return { metric: metricName, status: 'unknown', points: [], reason: result?.error?.message || '指标查询失败' };
  const metric = result.data?.metric_data?.[0] || {};
  const points = (metric.datapoints || []).map((point) => ({
    at: point.timestamp == null ? null : new Date(Number(point.timestamp)).toISOString(),
    value: Number.isFinite(Number(point.average)) ? Number(point.average) : null
  })).filter((point) => point.value != null);
  if (!points.length) return { metric: metricName, status: 'unknown', points: [], reason: 'CES 未返回可用数据' };
  const values = points.map((point) => point.value);
  return {
    metric: metricName,
    status: 'pass',
    unit: metric.unit || '%',
    latest: values.at(-1),
    average: Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2)),
    points
  };
}
