// cloudapi.js — 华为云 API 集成层（SDK-HMAC-SHA256 签名 + 只读查询 + OBS 对象读写 + P3 真实预检）。
import { intersectSaleableFlavors } from './saleable-flavors.js';
// 凭据边界：AK/SK 经 getCredentials 注入，仅 Host 进程内存使用；不进入 Prompt/日志/业务文件（TF-01 红线）。
// 返回契约：统一 {ok:true,...} / {ok:false,error:{code,message}}。
// 预检三态：{ok:true,status:'pass'|'fail'|'unknown',item,api,evidence:{...},reason?}——unknown 必须阻断部署（红线）。
// 接口契约与判定规则依据：docs/engineering/p3-precheck-mapping.md（2026-11-30 实测版）。
import crypto from 'node:crypto';

const sha256hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s, 'utf8').digest('hex');

/** RFC3986 编码（保留 ! ' ( ) * ——华为云签名规范）。 */
function encRfc3986(s) {
  return encodeURIComponent(String(s))
    .replace(/!/g, '%21').replace(/'/g, '%27').replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\*/g, '%2A');
}

/** 华为云 SDK-HMAC-SHA256 纯签名函数（可独立测试）。
 * 规范串：METHOD\nURI\nQueryString\nCanonicalHeaders\nSignedHeaders\nhex(sha256(body))
 * StringToSign：'SDK-HMAC-SHA256'\nX-Sdk-Date\nhex(sha256(CanonicalRequest))
 * Authorization：SDK-HMAC-SHA256 Access=..., SignedHeaders=..., Signature=...
 */
export function huaweiSign({ method, url, headers = {}, body = '', ak, sk, securityToken, date }) {
  const u = new URL(url);
  const hdrs = { ...headers };
  const xSdkDate = formatDate(date || new Date());
  hdrs['host'] = u.host;
  hdrs['x-sdk-date'] = xSdkDate;
  if (securityToken) hdrs['x-security-token'] = securityToken;
  if ((body !== '' && body != null) && !hdrs['content-type']) hdrs['content-type'] = 'application/json';
  const lower = {};
  for (const [k, v] of Object.entries(hdrs)) lower[k.toLowerCase()] = String(v).trim();
  const names = Object.keys(lower).sort();
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]}\n`).join('');
  const signedHeaders = names.join(';');
  const qs = u.searchParams ? [...u.searchParams.entries()] : [];
  void qs; // 查询串在下述 path 提取中处理
  const query = u.search.startsWith('?') ? u.search.slice(1) : '';
  const canonicalQuery = query
    .split('&').filter(Boolean)
    .map((kv) => { const i = kv.indexOf('='); return i === -1 ? [kv, ''] : [kv.slice(0, i), kv.slice(i + 1)]; })
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${encRfc3986(decodeURIComponent(k))}=${encRfc3986(decodeURIComponent(v))}`)
    .join('&');
  const encodedPathSegments = u.pathname
    .split('/')
    .filter(Boolean)
    .map((seg) => encRfc3986(decodeURIComponent(seg)));
  const canonicalUri = u.pathname === '/' || encodedPathSegments.length === 0
    ? '/'
    : '/' + encodedPathSegments.join('/') + '/';
  const payload = body == null ? '' : String(body);
  const canonicalRequest = [
    String(method).toUpperCase(), canonicalUri, canonicalQuery,
    canonicalHeaders, signedHeaders, sha256hex(payload)
  ].join('\n');
  const stringToSign = ['SDK-HMAC-SHA256', xSdkDate, sha256hex(canonicalRequest)].join('\n');
  const signature = hmac(sk, stringToSign);
  return {
    authorization: `SDK-HMAC-SHA256 Access=${ak}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    xSdkDate, signedHeaders,
    canonicalRequest // 供测试断言
  };
}

function formatDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

/** IPv4 CIDR 工具（仅 v4；用于名称/CIDR 冲突核对）。 */
function ipV4ToInt(ip) {
  const m = String(ip).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255)) return null;
  return ((o[0] << 24) | (o[1] << 16) | (o[2] << 8) | o[3]) >>> 0;
}
export function parseCidrV4(cidr) {
  const m = String(cidr || '').match(/^([\d.]+)\/(\d{1,2})$/);
  if (!m) return null;
  const base = ipV4ToInt(m[1]);
  const prefix = Number(m[2]);
  if (base == null || prefix > 32) return null;
  const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
  return { base: (base & mask) >>> 0, mask, prefix };
}
export function cidrV4Overlap(a, b) {
  const x = parseCidrV4(a), y = parseCidrV4(b);
  if (!x || !y) return null; // 无法解析 → 调用方按 unknown 处理
  return (x.base & y.mask) === (y.base & x.mask);
}

/** Flexus 云服务器 X 实例规格 ID 命名规则 x1.?u.?g（如 x1.2u.4g）；其可售性不走 ECS flavor-sell-policies 通道。 */
const FLEXUS_X_FLAVOR = /^x\d+\.\d+u\.\d+g$/i;
const isFlexusXFlavor = (id) => FLEXUS_X_FLAVOR.test(String(id || ''));

/** 工厂：所有方法共享凭据解析/超时/错误封装。 */
export function createCloudApi({ getCredentials, region = 'cn-north-4', projectId = null, fetchImpl = null, now = null, timeoutMs = 10000, nativeRequest = null, nativeProjects = null, nativeDomainId = null } = {}) {
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  let cachedProjectId = projectId;
  let cachedDomainId = null;

  const credError = () => ({ ok: false, error: { code: 'CREDENTIALS_UNAVAILABLE', message: '未检测到华为云凭据（getCredentials 未返回 AK/SK）' } });

  async function call(method, url, { body = '', headers = {}, obsHeaders = {} } = {}) {
    // 预检优先委派给 AI Shell 原生签名工具。只允许 GET；无静默回退，桥不可用必须呈现 unknown。
    if (nativeRequest) {
      if (String(method).toUpperCase() !== 'GET') return { ok: false, error: { code: 'NATIVE_READ_ONLY', message: '原生预检桥只允许 GET' } };
      try {
        const response = await nativeRequest({ method: 'GET', url, headers });
        const status = Number(response?.status);
        const text = typeof response?.body === 'string' ? response.body : JSON.stringify(response?.body ?? '');
        if (!Number.isFinite(status)) return { ok: false, error: { code: 'NATIVE_RESPONSE_INVALID', message: 'AI Shell 原生 API 未返回 HTTP 状态码' } };
        if (status < 200 || status >= 300) return { ok: false, status, text, error: { code: `HTTP_${status}`, message: `AI Shell 原生 API 返回 HTTP ${status}` } };
        return { ok: true, status, text, headers: { get: (name) => response?.headers?.[String(name).toLowerCase()] || null } };
      } catch (error) {
        return { ok: false, error: { code: 'NATIVE_API_ERROR', message: String(error?.message || error).slice(0, 200) } };
      }
    }
    if (!doFetch) return { ok: false, error: { code: 'NO_FETCH', message: '运行时无 fetch 实现' } };
    let creds;
    try { creds = await getCredentials?.(); } catch { creds = null; }
    if (!creds?.ak || !creds?.sk) return credError();
    const date = now ? now() : new Date();
    const signed = huaweiSign({
      method, url, headers: { ...headers, ...obsHeaders }, body,
      ak: creds.ak, sk: creds.sk, securityToken: creds.securityToken, date
    });
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch { /* ignore */ } }, timeoutMs) : null;
    let res;
    try {
      res = await doFetch(url, {
        method,
        headers: {
          ...headers, ...obsHeaders,
          'x-sdk-date': signed.xSdkDate,
          'Authorization': signed.authorization,
          ...(creds.securityToken ? { 'X-Security-Token': creds.securityToken, 'x-security-token': creds.securityToken } : {})
        },
        body: body || undefined,
        signal: ctrl?.signal
      });
    } catch (e) {
      return { ok: false, error: { code: 'NETWORK', message: `请求失败：${e?.message || e}` } };
    } finally { if (timer) clearTimeout(timer); }
    const text = await res.text().catch(() => '');
    if (res.status === 412) return { ok: false, error: { code: 'CONFLICT', message: '条件写入冲突（版本不一致）' }, status: 412, text };
    if (!res.ok) return { ok: false, error: { code: `HTTP_${res.status}`, message: `HTTP ${res.status}：${text.slice(0, 300)}` }, status: res.status, text };
    return { ok: true, status: res.status, text, headers: res.headers };
  }

  // ===== P3 预检辅助（工厂级；三态判定与证据组装） =====
  const isoNow = () => (now ? now() : new Date()).toISOString();
  const reqId = (r) => r?.headers?.get?.('x-request-id') || null;
  const tri = (item, api, status, extra = {}, supplemental = {}) => {
    const metadata = { ...extra, ...supplemental };
    return ({
    ok: true, status, item, api,
    evidence: { api, checked_at: isoNow(), ...(metadata.evidence || {}) },
    ...(metadata.reason ? { reason: metadata.reason } : {}),
    ...(metadata.advice ? { advice: metadata.advice } : {}),
    ...(metadata.summary ? { summary: metadata.summary } : {})
    });
  };
  const asUnknown = (item, api, r) => tri(item, api, 'unknown', {
    reason: r?.error ? `${r.error.code}：${r.error.message}`.slice(0, 200) : '通道失败',
    evidence: { http_status: r?.status || null, request_id: reqId(r) || null }
  });
  const fits = (need, quota) => {
    const limit = quota?.max ?? quota?.quota;
    if (limit == null) return null;
    if (limit === -1) return true;
    return (quota?.used == null ? 0 : quota.used) + need <= limit;
  };

  /** v1 列表分页聚合（marker=最后一条 id；上限 50 页防失控）。 */
  async function listAll(buildUrl, arrayKey) {
    const out = [];
    let marker = '';
    for (let i = 0; i < 50; i++) {
      const r = await call('GET', buildUrl(marker));
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const arr = data[arrayKey] || [];
        out.push(...arr);
        if (arr.length < 1000) return { ok: true, items: out, requestId: reqId(r) };
        marker = arr[arr.length - 1]?.id || '';
        if (!marker) return { ok: true, items: out, requestId: reqId(r) };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `列表响应解析失败：${e?.message || e}` } };
      }
    }
    return { ok: false, error: { code: 'PAGE_LIMIT', message: '分页超过 50 页，中止聚合（结果不可信，按 unknown 处理）' } };
  }

  return {
    /** 调试/连接测试：仅检查凭据可解析（不发网络）。 */
    async ping() {
      let creds = null;
      try { creds = await getCredentials?.(); } catch { creds = null; }
      return { ok: true, hasCredentials: !!(creds?.ak && creds?.sk), region };
    },

    /** IAM：按区域名解析 projectId（签名请求 GET /v3/projects?name=）。 */
    async discoverProject(regionName) {
      if (nativeProjects) {
        try {
          const projects = await nativeProjects();
          const proj = projects?.find((p) => p.name === (regionName || region) && p.enabled !== false);
          if (!proj?.id) return { ok: false, error: { code: 'PROJECT_NOT_FOUND', message: `AI Shell 原生认证未返回已启用的区域项目 ${regionName || region}` } };
          cachedProjectId = proj.id;
          return { ok: true, projectId: proj.id, name: proj.name, source: 'aishell__auth' };
        } catch (error) {
          return { ok: false, error: { code: 'NATIVE_AUTH_ERROR', message: String(error?.message || error).slice(0, 200) } };
        }
      }
      const url = `https://iam.myhuaweicloud.com/v3/projects?name=${encodeURIComponent(regionName || region)}`;
      const r = await call('GET', url);
      if (!r.ok) return r;
      try {
        const arr = JSON.parse(r.text).projects || [];
        const proj = arr[0];
        if (!proj?.id) return { ok: false, error: { code: 'PROJECT_NOT_FOUND', message: `区域 ${regionName || region} 未返回项目` } };
        cachedProjectId = proj.id;
        return { ok: true, projectId: proj.id };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `IAM 响应解析失败：${e?.message || e}` } };
      }
    },

    /** IAM：当前凭据可访问的项目清单（KeystoneListAuthProjects，实测 AK/SK 可用）。 */
    async iamAuthProjects() {
      if (nativeProjects) {
        try {
          const projects = await nativeProjects();
          return { ok: true, projects: (projects || []).map((p) => ({ id: p.id, name: p.name, enabled: p.enabled !== false })) };
        } catch (error) {
          return { ok: false, error: { code: 'NATIVE_AUTH_ERROR', message: String(error?.message || error).slice(0, 200) } };
        }
      }
      const r = await call('GET', 'https://iam.myhuaweicloud.com/v3/auth/projects');
      if (!r.ok) return r;
      try {
        const arr = JSON.parse(r.text).projects || [];
        return { ok: true, projects: arr.map((p) => ({ id: p.id, name: p.name, enabled: !!p.enabled })) };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `IAM auth/projects 解析失败：${e?.message || e}` } };
      }
    },

    /** EPS：企业项目列表（只读）。
     * 事实（华为云官方 ListEnterpriseProject）：X-Auth-Token 为可选；AK/SK 调用需域级上下文
     * X-Domain-Id。若上层已从 aishell__auth 解析出 domainId，则透传该请求头；否则仍返回
     * EPS_DOMAIN_CONTEXT_REQUIRED，调用方必须按 unknown 处理，禁止伪造列表。 */
    async epsList() {
      let domainId = cachedDomainId;
      if (!domainId && nativeDomainId) {
        try {
          const value = await nativeDomainId();
          if (value) { domainId = value; cachedDomainId = value; }
        } catch { domainId = null; }
      }
      const headers = domainId ? { 'X-Domain-Id': domainId } : {};
      const r = await call('GET', 'https://eps.myhuaweicloud.com/v1.0/enterprise-projects?status=1', { headers });
      if (!r.ok) {
        if ((r.error?.code === 'HTTP_401' || r.status === 401) && !domainId) {
          return { ok: false, status: 401, error: { code: 'EPS_DOMAIN_CONTEXT_REQUIRED', message: '华为云 ListEnterpriseProject 的 AK/SK 调用需要域级上下文 X-Domain-Id；当前未解析到受支持的域级上下文，未注入该请求头。通道接通前企业项目预检按 unknown 处理，不据此判断用户权限不足。' } };
        }
        return r;
      }
      try {
        const data = JSON.parse(r.text);
        const projects = (data.enterprise_projects || []).map((p) => ({ id: p.id, name: p.name, status: p.status }));
        return { ok: true, projects };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `EPS 响应解析失败：${e?.message || e}` } };
      }
    },

    /** BSS 询价（尽力构造通行格式；接口字段未联调前允许失败，不虚构价格）。 */
    async bssPriceEstimate(items) {
      const body = JSON.stringify({
        product_list: (items || []).map((it) => ({
          product_spec_desc: { region: it.region || region, product_id: it.productId || '', spec: it.spec || '' },
          amount: it.amount || 1
        }))
      });
      const r = await call('POST', 'https://bss.myhuaweicloud.com/v2.0/orders/price', { body, headers: { 'content-type': 'application/json' } });
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const totals = data?.official_website_amount ?? data?.totals?.total ?? null;
        if (totals == null) return { ok: false, error: { code: 'PRICE_UNPARSED', message: 'BSS 响应未含可识别金额', text: r.text.slice(0, 300) } };
        return { ok: true, total: String(totals), currency: data.currency || 'CNY' };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `BSS 响应解析失败：${e?.message || e}` } };
      }
    },

    /** Huawei Cloud calculator live price adapter for fixed-solution quotes. */
    async calculatorPrice({ product, region: regionName, resourceSpecCode, site = 'china' } = {}) {
      if (!doFetch) return { ok: false, error: { code: 'NO_FETCH', message: '运行时无 fetch 实现' } };
      const rn = regionName || region;
      if (!rn || !product || !resourceSpecCode) return { ok: false, error: { code: 'CALC_INPUT_REQUIRED', message: '计算器询价缺少 product/region/resourceSpecCode' } };
      const base = site === 'intl'
        ? 'https://portal-intl.huaweicloud.com/api/calculator/rest/cbc/portalcalculatornodeservice/v4/api/productInfo'
        : 'https://portal.huaweicloud.com/api/calculator/rest/cbc/portalcalculatornodeservice/v4/api/productInfo';
      const query = new URLSearchParams({
        urlPath: product,
        tag: 'general.online.portal',
        region: rn,
        tab: 'calc',
        sign: 'common'
      });
      let res;
      try {
        res = await doFetch(`${base}?${query}`, {
          headers: { accept: 'application/json', 'user-agent': 'sac-ai-shell/1.0' }
        });
      } catch (error) {
        return { ok: false, error: { code: 'CALC_FETCH_FAILED', message: String(error?.message || error).slice(0, 200) } };
      }
      if (!res.ok) return { ok: false, error: { code: `CALC_HTTP_${res.status}`, message: `华为云价格计算器返回 HTTP ${res.status}` } };
      let data;
      try { data = await res.json(); } catch (error) {
        return { ok: false, error: { code: 'CALC_PARSE_ERROR', message: `价格计算器响应解析失败：${error?.message || error}` } };
      }
      const specs = Object.values(data?.product || {}).flat();
      const target = specs.find((x) => x?.resourceSpecCode === resourceSpecCode)
        || specs.find((x) => String(x?.resourceSpecCode || '').startsWith(`${resourceSpecCode}.`));
      if (!target) return { ok: false, error: { code: 'CALC_SPEC_NOT_FOUND', message: `价格计算器未返回 ${product} ${resourceSpecCode}` } };
      const plans = Array.isArray(target.planList) ? target.planList : [];
      const monthly = plans.find((x) => String(x?.billingMode || '').toUpperCase() === 'MONTHLY' && x?.amount != null && Number(x.amount) !== 0);
      const ondemand = plans.find((x) => String(x?.billingMode || '').toUpperCase() === 'ONDEMAND' && x?.amount != null && Number(x.amount) !== 0);
      const amount = monthly ? Number(monthly.amount) : (ondemand ? Number(ondemand.amount) * 730 : null);
      if (!Number.isFinite(amount)) return { ok: false, error: { code: 'CALC_PRICE_UNPARSED', message: `价格计算器未返回 ${target.resourceSpecCode} 的可用价格` } };
      return { ok: true, amount, currency: 'CNY', resourceSpecCode: target.resourceSpecCode, mode: monthly ? 'monthly' : 'ondemand' };
    },

    async calculatorQuote(items) {
      const rows = [];
      let total = 0;
      for (const it of items || []) {
        let req = null;
        let multiplier = 1;
        if (it.type === 'ecs') req = { product: 'ecs', resourceSpecCode: `${String(it.spec || '').replace(/\.linux$/, '')}.linux` };
        else if (it.type === 'evs') {
          const gb = Number(String(it.spec || '').replace(/[^0-9.]/g, ''));
          req = { product: 'evs', resourceSpecCode: 'SAS' };
          multiplier = Number.isFinite(gb) && gb > 0 ? gb : 1;
        } else if (it.type === 'eip') req = { product: 'eip', resourceSpecCode: '5_bgp' };
        if (!req) return { ok: false, error: { code: 'CALC_UNSUPPORTED_ITEM', message: `询价项 ${it.type} 尚无计算器映射` } };
        const price = await this.calculatorPrice({ ...req, region: it.region || region });
        if (!price.ok) return price;
        const amount = Number((price.amount * multiplier).toFixed(2));
        total += amount;
        rows.push({ type: it.type, name: it.name, amount, currency: price.currency, resourceSpecCode: price.resourceSpecCode, mode: price.mode });
      }
      return { ok: true, total: total.toFixed(2), currency: 'CNY', items: rows };
    },

    /** ECS 配额查询（region 端点）。
     * 缺陷修正（P3 映射 2026-11-30）：原路径 /v1.1/{pid}/cloudservers/quotas 实测 404 不存在；
     * 改用 ShowServerLimits（GET /v1/{pid}/cloudservers/limits），返回归一化配额摘要。 */
    async ecsQuotas({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      const r = await call('GET', `https://ecs.${rn}.myhuaweicloud.com/v1/${pj}/cloudservers/limits`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const a = data.absolute || {};
        return {
          ok: true,
          quotas: {
            instances: { used: a.totalInstancesUsed, max: a.maxTotalInstances },
            cores: { used: a.totalCoresUsed, max: a.maxTotalCores },
            // Huawei Cloud's ShowServerLimits API preserves the RAM acronym casing.
            ramMB: { used: a.totalRAMUsed, max: a.maxTotalRAMSize },
            floatingIps: { used: a.totalFloatingIpsUsed, max: a.maxTotalFloatingIps },
            keypairs: { used: null, max: a.maxTotalKeypairs }
          },
          absolute: a
        };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `配额响应解析失败：${e?.message || e}` } };
      }
    },

    /** VPC/EIP 等 19 类配额（vpc 端点 GET /v1/{pid}/quotas；可选 type 过滤）。 */
    async vpcQuotasV1({ region: regionName, projectId: pid, type } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      const q = type ? `?type=${encodeURIComponent(type)}` : '';
      const r = await call('GET', `https://vpc.${rn}.myhuaweicloud.com/v1/${pj}/quotas${q}`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const resources = data.quotas?.resources || [];
        return { ok: true, resources: resources.map((x) => ({ type: x.type, used: x.used, quota: x.quota })) };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `配额响应解析失败：${e?.message || e}` } };
      }
    },

    /** VPC v3 细分配额（GET /v3/{pid}/vpc/quotas；quota=-1 表示该细项未上线，不作判定依据）。 */
    async vpcQuotasV3({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      const r = await call('GET', `https://vpc.${rn}.myhuaweicloud.com/v3/${pj}/vpc/quotas`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        return { ok: true, quota: data.quota || {} };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `配额响应解析失败：${e?.message || e}` } };
      }
    },

    /** IMS 镜像配额（GET /v1/cloudimages/quota，无项目段；公共镜像仅参考）。 */
    async imsImageQuota({ region: regionName } = {}) {
      const rn = regionName || region;
      const r = await call('GET', `https://ims.${rn}.myhuaweicloud.com/v1/cloudimages/quota`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const res = (data.quotas?.resources || []).find((x) => x.type === 'image') || null;
        return { ok: true, image: res ? { used: res.used, quota: res.quota } : null };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `镜像配额解析失败：${e?.message || e}` } };
      }
    },

    /** EIP 带宽档位（GET /v3/{pid}/eip/eip-bandwidth-limits，vpc 端点）。 */
    async eipBandwidthLimits({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      const r = await call('GET', `https://vpc.${rn}.myhuaweicloud.com/v3/${pj}/eip/eip-bandwidth-limits`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const limits = (data.eip_bandwidth_limits || []).map((x) => ({ chargeMode: x.charge_mode, min: x.min_size, max: x.max_size }));
        return { ok: true, limits };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `带宽限制解析失败：${e?.message || e}` } };
      }
    },

    /** Only return template-compatible commercially offered flavors in the AZ
     * selected by Terraform availability_zones.names[0]. The provider orders
     * available AZ names alphanumerically. */
    async listSaleableFlavors({ region: regionName, projectId: pid, billingMode = 'postPaid' } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      if (!['postPaid', 'prePaid'].includes(billingMode)) return { ok: false, error: { code: 'BILLING_MODE_INVALID', message: '仅支持按需或包年包月计费' } };
      const endpoint = `https://ecs.${rn}.myhuaweicloud.com`;
      const azResponse = await call('GET', `${endpoint}/v1/${pj}/availability-zones`);
      if (!azResponse.ok) return { ok: false, error: azResponse.error, status: azResponse.status };
      let zones;
      let zoneKinds = [];
      let rawZoneCount = 0;
      try {
        const rows = JSON.parse(azResponse.text).availability_zones;
        if (!Array.isArray(rows)) throw new Error('缺少 availability_zones');
        rawZoneCount = rows.length;
        zoneKinds = [...new Set(rows.map((x) => `${String(x?.type || 'unknown')}/${String(x?.mode || 'unknown')}`))].slice(0, 8);
        // Some regions omit `mode` entirely. Keep central AZs with shared or
        // unspecified mode, then verify the provider's first available AZ.
        zones = rows.filter((x) => x?.availability_zone_id && x.type === 'Center' && (x.mode === 'shared' || x.mode == null)).map((x) => x.availability_zone_id);
      } catch (error) { return { ok: false, error: { code: 'AZ_PARSE_ERROR', message: String(error.message).slice(0, 160) } }; }
      if (!zones.length) return { ok: false, error: { code: 'AZ_UNVERIFIED', message: '未取得可核验的共享中心可用区', evidence: { rawZoneCount, zoneKinds } } };
      if (zones.length > 12) return { ok: false, error: { code: 'AZ_LIMIT', message: '可用区过多，无法安全验证所有可用区' } };
      const novaResponse = await call('GET', `${endpoint}/v2.1/${pj}/os-availability-zone`);
      if (!novaResponse.ok) return { ok: false, error: novaResponse.error, status: novaResponse.status };
      let targetAz;
      try {
        const rows = JSON.parse(novaResponse.text).availabilityZoneInfo;
        if (!Array.isArray(rows)) throw new Error('缺少 availabilityZoneInfo');
        targetAz = rows.filter((x) => x?.zoneState?.available === true && typeof x.zoneName === 'string')
          .map((x) => x.zoneName).sort()[0];
      } catch (error) { return { ok: false, error: { code: 'NOVA_AZ_PARSE_ERROR', message: String(error.message).slice(0, 160) } }; }
      if (!targetAz || !zones.includes(targetAz)) return { ok: false, error: { code: 'TEMPLATE_AZ_UNVERIFIED', message: 'Terraform 首选可用区无法与 ECS 中心可用区核对。' } };
      zones = [targetAz];
      const azResults = [];
      for (const az of zones) {
        const rows = [];
        let marker = '';
        for (let page = 0; page < 20; page++) {
          const query = new URLSearchParams({ availability_zone: az, limit: '1000' });
          if (marker) query.set('marker', marker);
          const response = await call('GET', `${endpoint}/v1/${pj}/cloudservers/flavors?${query}`);
          if (!response.ok) return { ok: false, error: response.error, status: response.status, az };
          let items;
          try {
            items = JSON.parse(response.text).flavors;
            if (!Array.isArray(items)) throw new Error('缺少 flavors');
          } catch (error) { return { ok: false, error: { code: 'FLAVOR_PARSE_ERROR', message: String(error.message).slice(0, 160) }, az }; }
          rows.push(...items);
          if (items.length < 1000) break;
          marker = String(items.at(-1)?.id || '');
          if (!marker || page === 19) return { ok: false, error: { code: 'FLAVOR_PAGE_LIMIT', message: '规格分页无法完整读取' }, az };
        }
        azResults.push(rows);
      }
      return { ok: true, region: rn, projectId: pj, billingMode, zones,
        options: intersectSaleableFlavors(azResults, billingMode, zones), checkedAt: isoNow(),
        evidence: { api: 'ECS List AZs + Nova List AZs + List Flavor Details and Extended Information', targetAz, azCount: zones.length } };
    },

    /** ECS 规格可售（ListFlavors 确认存在；ListFlavorSellPolicies 仅适用于竞价计费规格策略）。
     * 官方 ListFlavorSellPolicies：该接口仅适用于竞价计费规格策略，postPaid/prePaid 参数暂不支持，
     * 因此 postPaid/prePaid 下无法用该通道判定在售；本方法返回 available=null（unknown）并置
     * sellModeUnsupported=true，只保留 ListFlavors 得到的 exists/coresPer/ramGBPer 事实，不推断售罄。 */
    async flavorSellable({ region: regionName, projectId: pid, flavorId, sellMode = 'postPaid', availabilityZoneId = null } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      if (!flavorId) return { ok: false, error: { code: 'PARAM_REQUIRED', message: '缺少 flavorId' } };
      const r1 = await call('GET', `https://ecs.${rn}.myhuaweicloud.com/v1/${pj}/cloudservers/flavors?flavor_id=${encodeURIComponent(flavorId)}`);
      if (!r1.ok) return { ok: false, error: r1.error, status: r1.status };
      let flavors = [];
      try { flavors = JSON.parse(r1.text).flavors || []; } catch { return { ok: false, error: { code: 'PARSE_ERROR', message: '规格列表解析失败' } }; }
      if (!flavors.length) return { ok: false, error: { code: 'FLAVOR_NOT_FOUND', message: `规格 ${flavorId} 不存在（未按 AZ 细分）` } };
      const coresPer = Number(flavors[0].vcpus);
      const ramMBPer = Number(flavors[0].ram ?? flavors[0].memory);
      const sellModeUnsupported = ['postPaid', 'prePaid'].includes(String(sellMode));
      return { ok: true, exists: true, available: null, sellModeUnsupported,
        sellabilityReason: sellModeUnsupported
          ? `ListFlavorSellPolicies 接口仅适用于竞价计费规格策略，${sellMode} 参数暂不支持；无法通过该通道判定规格在售或售罄。`
          : '本规格未通过受支持的销售策略通道核验，可售性未知。',
        policies: null, azScoped: !!availabilityZoneId,
        flexusX: isFlexusXFlavor(flavorId),
        coresPer: Number.isFinite(coresPer) && coresPer > 0 ? coresPer : null,
        ramGBPer: Number.isFinite(ramMBPer) && ramMBPer > 0 ? ramMBPer / 1024 : null };
    },

    /** 镜像可用（ListImages：gold + 已注册 + active，按名称匹配）。 */
    async imageUsable({ region: regionName, imageName, imageId = null } = {}) {
      const rn = regionName || region;
      if (!imageName && !imageId) return { ok: false, error: { code: 'PARAM_REQUIRED', message: '缺少 imageName 或 imageId' } };
      const qs = imageId
        ? `?id=${encodeURIComponent(imageId)}&__isregistered=true&limit=100`
        : `?name=${encodeURIComponent(imageName)}&__imagetype=gold&__isregistered=true&limit=100`;
      const r = await call('GET', `https://ims.${rn}.myhuaweicloud.com/v2/cloudimages${qs}`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const images = data.images || [];
        const match = imageId ? images[0] : images.find((im) => im.name === imageName && im.status === 'active');
        return { ok: true, found: !!match, image: match ? { id: match.id, name: match.name, status: match.status, minDisk: match.min_disk } : null, candidates: images.length };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `镜像列表解析失败：${e?.message || e}` } };
      }
    },

    /** 名称/CIDR 冲突核对用的只读列表（vpc 端点，分页聚合）。 */
    async listVpcsAll({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      return listAll((marker) => `https://vpc.${rn}.myhuaweicloud.com/v1/${pj}/vpcs?limit=1000${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`, 'vpcs');
    },

    async listSubnetsAll({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      return listAll((marker) => `https://vpc.${rn}.myhuaweicloud.com/v1/${pj}/subnets?limit=1000${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`, 'subnets');
    },

    async listSecurityGroupsAll({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      return listAll((marker) => `https://vpc.${rn}.myhuaweicloud.com/v1/${pj}/security-groups?limit=1000${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`, 'security_groups');
    },

    async listPublicipsAll({ region: regionName, projectId: pid } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      return listAll((marker) => `https://vpc.${rn}.myhuaweicloud.com/v1/${pj}/publicips?limit=1000${marker ? `&marker=${encodeURIComponent(marker)}` : ''}`, 'publicips');
    },

    /** ECS 名称冲突核对（ListCloudServers detail?name=，服务端模糊过滤；name 必填）。 */
    async listServersByName({ region: regionName, projectId: pid, name } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      if (!name) return { ok: false, error: { code: 'PARAM_REQUIRED', message: '缺少 name' } };
      const r = await call('GET', `https://ecs.${rn}.myhuaweicloud.com/v1.1/${pj}/cloudservers/detail?name=${encodeURIComponent(name)}&limit=100`);
      if (!r.ok) return r;
      try {
        const data = JSON.parse(r.text);
        const servers = (data.servers || []).map((s) => ({ id: s.id, name: s.name, status: s.status }));
        return { ok: true, servers };
      } catch (e) {
        return { ok: false, error: { code: 'PARSE_ERROR', message: `服务器列表解析失败：${e?.message || e}` } };
      }
    },

    async ecsMetricData({
      region: regionName, projectId: pid, instanceId, metricName,
      period = 300, from = Date.now() - 60 * 60 * 1000, to = Date.now()
    } = {}) {
      const rn = regionName || region;
      const pj = pid || cachedProjectId;
      if (!pj) return { ok: false, error: { code: 'PROJECT_REQUIRED', message: '缺少 projectId（先 discoverProject）' } };
      if (!instanceId || !metricName) return { ok: false, error: { code: 'PARAM_REQUIRED', message: '缺少实例 ID 或指标名称' } };
      const query = new URLSearchParams({
        namespace: 'SYS.ECS',
        metric_name: metricName,
        'dim.0': `instance_id,${instanceId}`,
        period: String(period),
        filter: 'average',
        from: String(from),
        to: String(to)
      });
      const r = await call('GET', `https://ces.${rn}.myhuaweicloud.com/V1.0/${pj}/metric-data?${query}`);
      if (!r.ok) return r;
      try { return { ok: true, data: JSON.parse(r.text) }; }
      catch (error) { return { ok: false, error: { code: 'PARSE_ERROR', message: `CES 指标解析失败：${error?.message || error}` } }; }
    },

    /** P3 聚合预检：一次跑全量检查项，返回 {items, allKnown, allPass}。
     * plan 形状（调用方从发布资产与模板默认值组装，未提供的项按 unknown 处理，不猜）：
     * {
     *   ecs: { count, flavorId, coresPer, ramGBPer, imageName },
     *   vpc: { count, name, cidr }, subnet: { count, name, cidr },
     *   securityGroup: { count, name, ruleCount },
     *   eip: { count, bandwidthSize, chargeMode },
     *   epsId: null | string
     * }
     * epsAcknowledged=true：用户显式接受未指定 EPS ID 时的账号默认项目（过渡声明，
     * 不等同于 EPS 范围/权限核验；证据中记录未核验状态，直至 Host Token 通道接通）。 */
    async runPrechecks({ region: regionName, projectId: pid, plan = {}, epsAcknowledged = false, scope = 'full' } = {}) {
      const rn = regionName || region;
      const items = [];
      let pj = pid || cachedProjectId;

      // ① 项目发现。AK/SK 对 /v3/projects?name= 在不同凭据/租户下可能 401；
      // 回退到 KeystoneListAuthProjects（映射实测 AK/SK 可用），必须精确命中区域名，不能猜项目。
      let discoveredViaAuthList = false;
      let projectResolutionError = null;
      if (!pj) {
        const d = await this.discoverProject(rn);
        if (d.ok) {
          pj = d.projectId;
          discoveredViaAuthList = d.source === 'aishell__auth';
        } else {
          const auth = await this.iamAuthProjects();
          const match = auth.ok && auth.projects.find((p) => p.name === rn && p.enabled);
          if (match?.id) {
            pj = match.id;
            discoveredViaAuthList = true;
          } else {
            const reason = auth.ok
              ? `项目发现失败（${d.error?.code || 'unknown'}），当前凭据可访问项目中未找到已启用的 ${rn}`
              : `项目发现失败（${d.error?.code || 'unknown'}）；授权项目清单失败（${auth.error?.code || 'unknown'}）`;
            items.push(tri('iam_project', 'GET /v3/projects + GET /v3/auth/projects', 'unknown', { reason, evidence: { discovery_error: d.error?.code || null, auth_projects_error: auth.ok ? null : auth.error?.code || null } }));
            projectResolutionError = reason;
          }
        }
      }
      if (pj) items.push(tri('iam_project', discoveredViaAuthList ? 'GET /v3/auth/projects (region exact match)' : 'GET /v3/projects', 'pass', {
        summary: { project_id: pj, region: rn, discovery_method: discoveredViaAuthList ? 'auth_projects_exact_region_match' : 'project_discovery' }
      }));

      // ② 凭据可访问范围
      const auth = await this.iamAuthProjects();
      if (!auth.ok) items.push(asUnknown('iam_auth_scope', 'GET /v3/auth/projects', auth));
      else {
        const hit = auth.projects.some((p) => p.name === rn);
        items.push(tri('iam_auth_scope', 'GET /v3/auth/projects', hit ? 'pass' : 'fail', hit ? {} : {
          reason: `当前凭据可访问项目中不含 ${rn}`,
          advice: '检查账号权限或切换区域'
        }));
      }

      // ③ ECS 配额：规格尺寸先从华为云规格详情读取；未知尺寸不能当作 0。
      let flavorResult = null;
      if (plan.ecs?.count > 0 && plan.ecs?.flavorId) {
        flavorResult = await this.flavorSellable({ region: rn, projectId: pj, flavorId: plan.ecs.flavorId, sellMode: plan.ecs.sellMode || 'postPaid' });
      }
      const eq = await this.ecsQuotas({ region: rn, projectId: pj });
      if (!eq.ok) items.push(asUnknown('ecs_quota', 'GET /v1/{pid}/cloudservers/limits', eq));
      else {
        const needInst = plan.ecs?.count ?? 0;
        const coresPer = plan.ecs?.coresPer ?? flavorResult?.coresPer;
        const ramGBPer = plan.ecs?.ramGBPer ?? flavorResult?.ramGBPer;
        const dimensionsKnown = needInst === 0 || (Number.isFinite(Number(coresPer)) && Number(coresPer) > 0
          && Number.isFinite(Number(ramGBPer)) && Number(ramGBPer) > 0);
        if (!dimensionsKnown) {
          items.push(tri('ecs_quota', 'GET /v1/{pid}/cloudservers/limits + flavor details', 'unknown', {
            reason: '无法从华为云规格详情核实本次 ECS 的 vCPU/内存需求，不能按 0 计算配额。'
          }));
        } else {
          const needCores = needInst * Number(coresPer || 0);
          const needRamMB = needInst * Number(ramGBPer || 0) * 1024;
          const checks = [fits(needInst, eq.quotas.instances), fits(needCores, eq.quotas.cores), fits(needRamMB, eq.quotas.ramMB)];
          const bad = checks.filter((c) => c === false);
          const unknownQuota = checks.some((c) => c == null);
          items.push(tri('ecs_quota', 'GET /v1/{pid}/cloudservers/limits', bad.length ? 'fail' : (unknownQuota ? 'unknown' : 'pass'), bad.length ? {
            reason: 'ECS 实例/核/内存配额不足',
            advice: '请前往华为云工单系统提交配额提升申请，审批通过后重新预检'
          } : unknownQuota ? {
            reason: 'ECS 配额响应缺少实例、vCPU 或内存上限字段，无法确认本次需求是否有余量。',
            advice: '核实 ShowServerLimits 响应字段映射或通过 AI Shell 原生配额通道补齐证据'
          } : {}, { summary: { instances: eq.quotas.instances, cores: eq.quotas.cores, ramMB: eq.quotas.ramMB, need: { instances: needInst, cores: needCores, ramMB: needRamMB } } }));
        }
      }

      // ④ VPC 族配额（v1）
      const vq = await this.vpcQuotasV1({ region: rn, projectId: pj });
      if (!vq.ok) items.push(asUnknown('vpc_quota', 'GET /v1/{pid}/quotas', vq));
      else {
        const byType = Object.fromEntries(vq.resources.map((x) => [x.type, x]));
        const needs = [
          ['vpc', plan.vpc?.count ?? 0],
          ['subnet', plan.subnet?.count ?? 0],
          ['securityGroup', plan.securityGroup?.count ?? 0],
          ['securityGroupRule', plan.securityGroup?.ruleCount ?? 0],
          ['publicIp', plan.eip?.count ?? 0]
        ];
        const bad = []; const summary = {};
        for (const [type, need] of needs) {
          const r = byType[type];
          summary[type] = r ? { used: r.used, quota: r.quota, need } : { need, absent: true };
          if (!r) bad.push(`${type} 配额字段缺失（未知）`);
          else if (fits(need, r) === false) bad.push(`${type} 配额不足（used=${r.used}, quota=${r.quota}, need=${need}）`);
        }
        const unknownHits = bad.filter((b) => b.includes('字段缺失'));
        items.push(tri('vpc_quota', 'GET /v1/{pid}/quotas', unknownHits.length ? 'unknown' : (bad.length ? 'fail' : 'pass'), bad.length ? { reason: bad.join('；') } : {}, { summary }));
      }

      // ⑤ VPC v3 细分（仅对 -1 以外的确定不足判 fail）
      const vq3 = await this.vpcQuotasV3({ region: rn, projectId: pj });
      if (!vq3.ok) items.push(asUnknown('vpc_quota_v3', 'GET /v3/{pid}/vpc/quotas', vq3));
      else {
        const ruleQuota = vq3.quota?.security_group_rule;
        const needRules = plan.securityGroup?.ruleCount ?? 0;
        const v3fail = typeof ruleQuota === 'number' && ruleQuota !== -1 && needRules > ruleQuota;
        items.push(tri('vpc_quota_v3', 'GET /v3/{pid}/vpc/quotas', v3fail ? 'fail' : 'pass', v3fail ? { reason: `安全组规则数 ${needRules} 超出配额 ${ruleQuota}` } : {}, { summary: { security_group_rule: ruleQuota, vpc: vq3.quota?.vpc, virsubnet: vq3.quota?.virsubnet } }));
      }

      // ⑥ IMS 镜像配额（公共镜像参考项）
      const iq = await this.imsImageQuota({ region: rn });
      if (!iq.ok) items.push(asUnknown('ims_image_quota', 'GET /v1/cloudimages/quota', iq));
      else items.push(tri('ims_image_quota', 'GET /v1/cloudimages/quota', 'pass', {}, { summary: iq.image || {} }));

      // ⑦ 规格可售：ListFlavorSellPolicies 仅适用于竞价计费规格策略，postPaid/prePaid 不支持，
      // 因此该通道下可售性恒为 unknown，不得据此推断 pass 或售罄。
      if (scope !== 'quota' && plan.ecs?.flavorId) {
        const fs = flavorResult || await this.flavorSellable({ region: rn, projectId: pj, flavorId: plan.ecs.flavorId, sellMode: plan.ecs.sellMode || 'postPaid' });
        if (!fs.ok) items.push(asUnknown('flavor_sellable', 'GET /v1/{pid}/cloudservers/flavors', fs));
        else items.push(tri('flavor_sellable', 'GET /v1/{pid}/cloudservers/flavors', 'unknown', {
          reason: fs.flexusX
            ? `规格 ${plan.ecs.flavorId} 为 Flexus X 实例，其可售性不走 ECS flavor-sell-policies 通道；需经 aishell__lookup_specs 或 Flexus 商品目录按可用区与计费模式核验。`
            : (fs.sellabilityReason || `规格 ${plan.ecs.flavorId} 已在 ECS 规格目录中，但当前计费模式 ${plan.ecs.sellMode || 'postPaid'} 无法经由受支持的可售通道判定，可售性未知。`),
          advice: fs.flexusX ? '通过 aishell__lookup_specs 或 Flexus 商品目录核验可购性；核实前保持部署阻断' : '通过该规格所属产品线的官方目录或销售接口核实可购性；核实前保持部署阻断'
        }, { summary: { flavor: plan.ecs.flavorId, exists: fs.exists, available: null, sellModeUnsupported: !!fs.sellModeUnsupported, flexusX: !!fs.flexusX, azScoped: false } }));
      } else if (scope !== 'quota') {
        items.push(tri('flavor_sellable', 'GET /v1/{pid}/cloudservers/flavor-sell-policies', 'unknown', { reason: '未提供规格（flavorId），无法核对可售性' }));
      }

      // ⑧ 镜像可用
      if (scope !== 'quota' && (plan.ecs?.imageName || plan.ecs?.imageId)) {
        const iu = await this.imageUsable({ region: rn, imageName: plan.ecs.imageName, imageId: plan.ecs.imageId });
        if (!iu.ok) items.push(asUnknown('image_usable', 'GET /v2/cloudimages', iu));
        else items.push(tri('image_usable', 'GET /v2/cloudimages', iu.found ? 'pass' : 'fail', iu.found ? {} : {
          reason: `镜像 ${plan.ecs.imageName || plan.ecs.imageId} 不存在或非 active`,
          advice: '确认镜像名称或改用固定镜像 ID'
        }, { summary: iu.image || { candidates: iu.candidates } }));
      } else if (scope !== 'quota') {
        items.push(tri('image_usable', 'GET /v2/cloudimages', 'unknown', { reason: '未提供镜像（imageName/imageId），无法核对可用性' }));
      }

      // ⑨ EIP 带宽档位
      if (plan.eip?.bandwidthSize != null) {
        const bl = await this.eipBandwidthLimits({ region: rn, projectId: pj });
        if (!bl.ok) items.push(asUnknown('eip_bandwidth_limit', 'GET /v3/{pid}/eip/eip-bandwidth-limits', bl));
        else {
          const mode = plan.eip.chargeMode || 'traffic';
          const lim = bl.limits.find((l) => l.chargeMode === mode);
          if (!lim) items.push(tri('eip_bandwidth_limit', 'GET /v3/{pid}/eip/eip-bandwidth-limits', 'unknown', { reason: `未返回 ${mode} 计费档位` }));
          else {
            const okSize = plan.eip.bandwidthSize >= lim.min && plan.eip.bandwidthSize <= lim.max;
            items.push(tri('eip_bandwidth_limit', 'GET /v3/{pid}/eip/eip-bandwidth-limits', okSize ? 'pass' : 'fail', okSize ? {} : {
              reason: `带宽 ${plan.eip.bandwidthSize} 不在 ${mode} 档位 [${lim.min}, ${lim.max}]`,
              advice: '调整带宽或计费模式后重新预检'
            }, { summary: { chargeMode: mode, min: lim.min, max: lim.max, size: plan.eip.bandwidthSize } }));
          }
        }
      } else {
        items.push(tri('eip_bandwidth_limit', 'GET /v3/{pid}/eip/eip-bandwidth-limits', 'unknown', { reason: '未提供带宽大小，无法核对档位' }));
      }

      if (scope === 'quota') {
        const allKnown = items.every((x) => x.status !== 'unknown');
        const allPass = allKnown && items.every((x) => x.status === 'pass');
        return { items, allKnown, allPass, scope, region: rn, projectId: pj || null, projectResolutionError };
      }

      // ⑩ 名称冲突（未提供名称 → unknown，不猜）
      const hasNames = plan.vpc?.name || plan.subnet?.name || plan.securityGroup?.name || plan.ecs?.name;
      if (!hasNames) {
        items.push(tri('name_conflict', 'GET /v1/{pid}/vpcs|subnets|security-groups|cloudservers/detail', 'unknown', { reason: '未提供资源名称清单，无法核对名称冲突' }));
      } else {
        const [vpcs, subnets, sgs] = await Promise.all([
          this.listVpcsAll({ region: rn, projectId: pj }),
          this.listSubnetsAll({ region: rn, projectId: pj }),
          this.listSecurityGroupsAll({ region: rn, projectId: pj })
        ]);
        if (!vpcs.ok || !subnets.ok || !sgs.ok) {
          items.push(asUnknown('name_conflict', 'GET /v1/{pid}/vpcs|subnets|security-groups', !vpcs.ok ? vpcs : (!subnets.ok ? subnets : sgs)));
        } else {
          const hits = [];
          if (plan.vpc?.name && vpcs.items.some((x) => x.name === plan.vpc.name)) hits.push(`VPC 同名：${plan.vpc.name}`);
          if (plan.subnet?.name && subnets.items.some((x) => x.name === plan.subnet.name)) hits.push(`子网同名：${plan.subnet.name}`);
          if (plan.securityGroup?.name && sgs.items.some((x) => x.name === plan.securityGroup.name)) hits.push(`安全组同名：${plan.securityGroup.name}`);
          let serverLookupFailed = false;
          if (plan.ecs?.name) {
            const sv = await this.listServersByName({ region: rn, projectId: pj, name: plan.ecs.name });
            if (!sv.ok) serverLookupFailed = true;
            else if (sv.servers.some((s) => s.name === plan.ecs.name)) hits.push(`云服务器同名：${plan.ecs.name}`);
          }
          items.push(tri('name_conflict', 'GET /v1/{pid}/vpcs|subnets|security-groups|cloudservers/detail', serverLookupFailed ? 'unknown' : (hits.length ? 'fail' : 'pass'), serverLookupFailed ? { reason: 'ECS 名称核对通道失败，无法确认服务器是否重名。' } : (hits.length ? { reason: hits.join('；'), advice: '修改资源名称后重新预检' } : {}), { summary: { vpcs: vpcs.items.length, subnets: subnets.items.length, sgs: sgs.items.length } }));
        }
      }

      // ⑪ CIDR 冲突（跨 VPC 同段也算风险；未提供 → unknown）
      const hasCidrs = plan.vpc?.cidr || plan.subnet?.cidr;
      if (!hasCidrs) {
        items.push(tri('cidr_conflict', 'GET /v1/{pid}/vpcs|subnets', 'unknown', { reason: '未提供网段清单，无法核对 CIDR 冲突' }));
      } else {
        const [vpcs, subnets] = await Promise.all([
          this.listVpcsAll({ region: rn, projectId: pj }),
          this.listSubnetsAll({ region: rn, projectId: pj })
        ]);
        if (!vpcs.ok || !subnets.ok) {
          items.push(asUnknown('cidr_conflict', 'GET /v1/{pid}/vpcs|subnets', !vpcs.ok ? vpcs : subnets));
        } else {
          const hits = [];
          for (const v of vpcs.items) {
            if (plan.vpc?.cidr && cidrV4Overlap(plan.vpc.cidr, v.cidr) === true) hits.push(`VPC 网段重叠：${v.name}(${v.cidr})`);
            if (plan.subnet?.cidr && cidrV4Overlap(plan.subnet.cidr, v.cidr) === true) hits.push(`子网与现有 VPC 重叠：${v.name}(${v.cidr})`);
          }
          for (const s of subnets.items) {
            if (plan.subnet?.cidr && cidrV4Overlap(plan.subnet.cidr, s.cidr) === true) hits.push(`子网网段重叠（含跨 VPC）：${s.name}(${s.cidr})`);
          }
          items.push(tri('cidr_conflict', 'GET /v1/{pid}/vpcs|subnets', hits.length ? 'fail' : 'pass', hits.length ? { reason: hits.join('；'), advice: '更换网段或架构审查既有网络后重新预检' } : {}, { summary: { vpcs: vpcs.items.length, subnets: subnets.items.length } }));
        }
      }

      // ⑫ EPS 归属（缺域级上下文/X-Domain-Id → unknown；用户显式确认默认项目可过渡降级为 pass+声明）
      const eps = await this.epsList();
      if (eps.ok) {
        const want = plan.epsId || null;
        const hit = want ? eps.projects.some((p) => p.id === want) : true;
        items.push(tri('eps_scope', 'GET /v1.0/enterprise-projects', hit ? 'pass' : 'fail', hit ? {} : { reason: `企业项目 ${want} 不存在或已停用` }, { summary: { projects: eps.projects.length, selected: want } }));
      } else if (eps.error?.code === 'EPS_DOMAIN_CONTEXT_REQUIRED' && epsAcknowledged && !plan.epsId) {
        items.push(tri('eps_scope', '(declared) 默认企业项目', 'pass', {}, {
          summary: { declaration: '用户显式确认接受 Terraform 未指定 enterprise_project_id 时的账号默认项目。该声明不证明实际 EPS ID、权限或资源归属；EPS 域级/Token 通道接通后须复核。' }
        }));
      } else {
        items.push(asUnknown('eps_scope', 'GET /v1.0/enterprise-projects', eps));
      }

      const allKnown = items.every((x) => x.status !== 'unknown');
      const allPass = allKnown && items.every((x) => x.status === 'pass');
      return { items, allKnown, allPass, region: rn, projectId: pj || null, projectResolutionError };
    },

    /** OBS：桶探测。 */
    async obsHeadBucket(bucket) {
      if (bucket && typeof bucket === 'object') ({ bucket } = bucket);
      const rn = region;
      const r = await call('HEAD', `https://${bucket}.obs.${rn}.myhuaweicloud.com/`);
      if (!r.ok && r.error?.code === 'HTTP_404') return { ok: false, error: { code: 'BUCKET_NOT_FOUND', message: `桶 ${bucket} 不存在` } };
      return r.ok ? { ok: true, bucket } : r;
    },

    /** OBS：GET 对象。 */
    async obsGetObject(bucket, key) {
      if (bucket && typeof bucket === 'object') ({ bucket, key } = bucket);
      const rn = region;
      const r = await call('GET', `https://${bucket}.obs.${rn}.myhuaweicloud.com/${key.split('/').map(encodeURIComponent).join('/')}`);
      if (!r.ok && r.error?.code === 'HTTP_404') return { ok: false, error: { code: 'OBJECT_NOT_FOUND', message: `对象 ${key} 不存在` } };
      if (!r.ok) return r;
      return { ok: true, text: r.text, etag: r.headers?.get?.('etag') || null };
    },

    /** OBS：PUT 对象（支持 If-Match / If-None-Match 条件写）。 */
    async obsPutObject(bucket, key, content, { ifMatch, ifNoneMatch } = {}) {
      if (bucket && typeof bucket === 'object') ({ bucket, key, body: content, ifMatch, ifNoneMatch } = bucket);
      const rn = region;
      const obsHeaders = {};
      if (ifMatch) obsHeaders['if-match'] = ifMatch;
      if (ifNoneMatch) obsHeaders['if-none-match'] = ifNoneMatch;
      const r = await call('PUT', `https://${bucket}.obs.${rn}.myhuaweicloud.com/${key.split('/').map(encodeURIComponent).join('/')}`,
        { body: content, headers: { 'content-type': 'application/json; charset=utf-8' }, obsHeaders });
      if (!r.ok) return r;
      return { ok: true, etag: r.headers?.get?.('etag') || null };
    },

    /** OBS：LIST 对象（正则解析 ListObjectsResult XML）。 */
    async obsListObjects(bucket, prefixKey, marker) {
      if (bucket && typeof bucket === 'object') ({ bucket, prefix: prefixKey, marker } = bucket);
      const rn = region;
      const query = new URLSearchParams({ 'max-keys': '1000' });
      if (prefixKey) query.set('prefix', prefixKey);
      if (marker) query.set('marker', marker);
      const r = await call('GET', `https://${bucket}.obs.${rn}.myhuaweicloud.com/?${query}`);
      if (!r.ok) return r;
      if (!/<List(?:Bucket|Objects)Result(?:\s|>)/.test(r.text)) {
        return { ok: false, error: { code: 'OBS_LIST_INVALID', message: 'OBS 列表响应格式无法识别。' } };
      }
      const decodeXml = (value) => value?.replace(/&(amp|lt|gt|quot|apos);/g, (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]);
      const objects = [];
      const re = /<Contents>([\s\S]*?)<\/Contents>/g;
      let m;
      while ((m = re.exec(r.text)) !== null) {
        const blk = m[1];
        const k = decodeXml(blk.match(/<Key>([\s\S]*?)<\/Key>/)?.[1]);
        const etag = decodeXml(blk.match(/<ETag>([\s\S]*?)<\/ETag>/)?.[1]);
        const lm = blk.match(/<LastModified>([\s\S]*?)<\/LastModified>/)?.[1];
        if (k) objects.push({ key: k, etag: etag || null, lastModified: lm || null });
      }
      const truncated = /^true$/i.test(r.text.match(/<IsTruncated>\s*(\w+)\s*<\/IsTruncated>/)?.[1] || '');
      const nextMarker = truncated ? decodeXml(r.text.match(/<NextMarker>([\s\S]*?)<\/NextMarker>/)?.[1]) || objects.at(-1)?.key || null : null;
      return { ok: true, objects, truncated, nextMarker };
    }
  };
}
