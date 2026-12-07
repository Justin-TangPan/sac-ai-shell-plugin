// obs-store.js — 客户 OBS 持久化层（本地兜底双写，纯 ESM，仅 node:fs/path/crypto）。
//
// 语义（需求 §9 / solution-persistence）：
//   · 双写：所有 put 先落本地（快速、必成），再尽力推 OBS；推送失败不抛错、不阻断，记录 lastError。
//   · 读以本地为准：OBS 仅在本地缺失时回源（回源内容写回本地缓存，etag 一并收敛）。
//   · 模式探测：ensureBucket() 时 cloud 不可用 / 探测失败 → mode='local'（纯本地兜底，不触云）。
//   · 并发控制：索引写入走乐观锁。OBS 侧 If-Match=expectedEtag（expectedEtag===null 表示新建，
//     用 If-None-Match:'*'）；412/CONFLICT → VERSION_CONFLICT，且本地已写入的内容回滚，绝不覆盖他人更新。
//     本地侧用同名 .etag 文件记录版本，实现同样语义（<file>.etag 存版本串，缺省回退内容 md5）。
//   · 敏感数据：本层不触碰任何凭证；AK/SK 等密钥一律不进入 OBS 业务文件（由独立凭证机制保管）。
//
// 键约定：saveText/loadText/listPrefix/getIndex/putIndex 的 key/name 均相对 prefix
//   （如 'sessions/index.json'）；OBS 实际对象键 = '<prefix>/<key>'。snapshotState 返回的 keys
//   为相对桶根的全键（需求 §9 目录规范）。本地目录按同构镜像：<localDir>/<key>，版本文件 <localDir>/<key>.etag。
//
// 目录规范（§9，桶根相对）：
//   <prefix>/metadata/version.json
//   <prefix>/sessions/index.json                <prefix>/sessions/{session_id}/session.json
//   <prefix>/designs/index.json                 <prefix>/designs/{design_id}/design.json + terraform.tf
//   <prefix>/solutions/index.json               <prefix>/solutions/{instance_id}/manifest.json
//
// cloud 适配器契约（由 cloudapi.js 实现；测试注入内存 mock，全部返回 {ok,...} 形状）：
//   obsHeadBucket({ bucket })
//     → { ok:true } | { ok:false, status:404, ... }   404=桶不存在；其余失败视为云不可用 → 本地兜底
//   obsGetObject({ bucket, key })
//     → { ok:true, body, etag } | { ok:false, status:404, ... }
//     兼容读取 body/text/content；etag 缺省时本地以内容 md5 兜底。
//   obsPutObject({ bucket, key, body, ifMatch?, ifNoneMatch? })
//     → { ok:true, etag } | { ok:false, status:412, ... }   412=条件不满足（版本冲突/已存在）
//   obsListObjects({ bucket, prefix, marker? })
//     → { ok:true, objects:[{ key, etag, lastModified }], nextMarker?, truncated? }
//     兼容 contents 数组与 Key/ETag/LastModified 大小写字段。
//   412/404 识别兼容常见拼写（PreconditionFailed / VERSION_CONFLICT / NoSuchBucket / NoSuchKey …）。
//
// 返回形状：除 mode() 外全部为 {ok:true,...} / {ok:false,error:{code,message}}。
//   mode() 为纯取值（不会失败），直接返回 'obs' | 'local'（ensureBucket 探测后有效）。
//   lastError() → {ok:true, lastError:{at,op,key,code,status,message}|null}（调试面板用）。
// 错误码：BUCKET_NOT_FOUND / VERSION_CONFLICT / NOT_FOUND / BAD_ARG / CORRUPT_JSON /
//         CORRUPT_INDEX / LOCAL_WRITE_FAILED / SNAPSHOT_FAILED / OBS_READ_FAILED。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const nowIso = () => new Date().toISOString();
const md5hex = (s) => crypto.createHash('md5').update(String(s), 'utf8').digest('hex');

/** 键安全校验：相对键，禁绝对路径/回溯/反斜杠/NUL；返回规范化键或 null。 */
function safeKey(key) {
  if (typeof key !== 'string' || !key.length) return null;
  if (key.startsWith('/') || key.includes('\\') || key.includes('\0')) return null;
  const parts = key.split('/').filter((p) => p.length);
  if (!parts.length || parts.some((p) => p === '.' || p === '..')) return null;
  return parts.join('/');
}

// ---------- 云返回形状识别 ----------
const codeOf = (res) => String(res?.error?.code ?? res?.error?.Code ?? res?.code ?? res?.Code ?? '');
const statusOf = (res) => {
  const s = res?.status ?? res?.httpCode ?? res?.statusCode;
  return s == null ? null : Number(s);
};
function is404(res) {
  if (statusOf(res) === 404) return true;
  const c = codeOf(res).toLowerCase();
  return c.includes('404') || c.includes('nosuch') || c.includes('not_found') || c.includes('notfound');
}
function is412(res) {
  if (statusOf(res) === 412) return true;
  const c = codeOf(res).toLowerCase();
  return c.includes('412') || c === 'version_conflict' || c === 'conflict' || c.includes('precondition');
}
function failReason(res) {
  if (!res) return '未知错误';
  return res.error?.message ?? res.message ?? res.error?.code ?? res.code ?? res.thrown
    ?? (res.unavailable ? '云适配器不可用' : `HTTP ${statusOf(res) ?? '未知'}`);
}

export function createObsStore({ cloud, bucket, prefix = 'solution-workbench', localDir } = {}) {
  const pfx = safeKey(prefix || 'solution-workbench') || 'solution-workbench';
  const dir = localDir ? path.resolve(String(localDir)) : null;

  let storeMode = 'local'; // ensureBucket 探测后可翻转为 'obs'
  let _lastError = null;

  const needDir = () => (dir ? null : { ok: false, error: { code: 'BAD_ARG', message: '缺少 localDir 本地兜底目录' } });
  const fullKey = (k) => `${pfx}/${k}`;
  const localFile = (k) => path.join(dir, ...k.split('/'));
  const etagFile = (k) => localFile(k) + '.etag';

  function recordError(op, key, res) {
    _lastError = {
      at: nowIso(), op, key,
      code: res?.error?.code ?? res?.code ?? (res?.unavailable ? 'CLOUD_UNAVAILABLE' : null),
      status: statusOf(res),
      message: failReason(res)
    };
  }

  // ---------- 本地读写（原子写 + .etag 版本文件） ----------
  function readLocal(k) {
    let text;
    try { text = fs.readFileSync(localFile(k), 'utf8'); } catch { return { exists: false, text: null, etag: null }; }
    let etag = null;
    try { etag = fs.readFileSync(etagFile(k), 'utf8').trim() || null; } catch { /* 缺版本文件 */ }
    if (!etag) etag = md5hex(text); // 兜底：按内容推导
    return { exists: true, text, etag };
  }
  function writeLocal(k, text, etag) {
    const f = localFile(k);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = f + '.tmp';
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, f);
    if (etag != null) fs.writeFileSync(etagFile(k), etag, 'utf8');
    return etag;
  }
  function setLocalEtag(k, etag) {
    fs.mkdirSync(path.dirname(localFile(k)), { recursive: true });
    fs.writeFileSync(etagFile(k), etag, 'utf8');
  }
  function removeLocal(k) {
    for (const f of [localFile(k), localFile(k) + '.tmp', etagFile(k)]) {
      try { fs.unlinkSync(f); } catch { /* 尽力而为 */ }
    }
  }
  function snapshotLocal(k) {
    const f = localFile(k);
    const ef = etagFile(k);
    let existed = false;
    try { existed = fs.statSync(f).isFile(); } catch { /* 不存在 */ }
    return {
      existed,
      main: existed ? fs.readFileSync(f) : null,
      etag: (() => { try { return fs.readFileSync(ef); } catch { return null; } })()
    };
  }
  function rollbackLocal(k, prev) {
    if (prev.existed) {
      fs.mkdirSync(path.dirname(localFile(k)), { recursive: true });
      fs.writeFileSync(localFile(k), prev.main);
      if (prev.etag != null) fs.writeFileSync(etagFile(k), prev.etag);
      else { try { fs.unlinkSync(etagFile(k)); } catch { /* 无版本文件可清 */ } }
    } else {
      removeLocal(k);
    }
  }
  /** 本地目录扫描（listPrefix 的本地实现；排除 .etag / .tmp）。 */
  function scanLocal(prefixKey) {
    const out = [];
    const base = prefixKey ? path.join(dir, ...prefixKey.split('/')) : dir;
    let st;
    try { st = fs.statSync(base); } catch { return out; }
    if (!st.isDirectory()) return out;
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (e.isFile() && !e.name.endsWith('.etag') && !e.name.endsWith('.tmp')) {
          const rel = path.relative(base, p).split(path.sep).join('/');
          const key = prefixKey ? `${prefixKey}/${rel}` : rel;
          let etag = null;
          try { etag = fs.readFileSync(p + '.etag', 'utf8').trim() || null; } catch { /* 缺版本文件 */ }
          if (etag == null) { try { etag = md5hex(fs.readFileSync(p, 'utf8')); } catch { /* 忽略 */ } }
          let lastModified = null;
          try { lastModified = fs.statSync(p).mtime.toISOString(); } catch { /* 忽略 */ }
          out.push({ key, etag, lastModified });
        }
      }
    };
    walk(base);
    out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return out;
  }

  // ---------- 云调用（尽力而为：失败记录 lastError，绝不抛出） ----------
  async function pushText(k, text, pre = {}) {
    if (storeMode !== 'obs' || !cloud || typeof cloud.obsPutObject !== 'function') return { pushed: false };
    let res;
    try { res = await cloud.obsPutObject({ bucket, key: fullKey(k), body: text, ...pre }); }
    catch (e) { res = { ok: false, thrown: String(e?.message || e) }; }
    if (res && res.ok === true) {
      const et = typeof res.etag === 'string' && res.etag.length ? res.etag : null;
      return { pushed: true, etag: et };
    }
    recordError('obsPutObject', fullKey(k), res);
    return { pushed: false, conflict: is412(res) };
  }
  /** OBS 前缀列举（带 marker 分页）；失败返回 null（调用方回退本地扫描）。 */
  async function listObs(prefixKey) {
    const objects = [];
    const prefix = fullKey(prefixKey ? `${prefixKey}/` : '');
    let marker = null;
    const seenMarkers = new Set();
    for (let page = 0; page < 20; page++) {
      let res;
      try { res = await cloud.obsListObjects({ bucket, prefix, marker }); }
      catch (e) { res = { ok: false, thrown: String(e?.message || e) }; }
      if (!res || res.ok !== true) { recordError('obsListObjects', prefix, res); return null; }
      const rows = Array.isArray(res.objects) ? res.objects : Array.isArray(res.contents) ? res.contents : [];
      for (const o of rows) {
        const fk = String(o?.key ?? o?.Key ?? '');
        if (!fk.startsWith(prefix)) continue;
        const key = fk.slice(pfx.length + 1);
        if (safeKey(key) !== key) continue;
        objects.push({
          key,
          etag: o.etag ?? o.ETag ?? null,
          lastModified: o.lastModified ?? o.LastModified ?? null
        });
      }
      if (res.truncated !== true) return objects;
      marker = res.nextMarker ?? res.NextMarker ?? null;
      if (!marker || seenMarkers.has(marker)) break;
      seenMarkers.add(marker);
    }
    recordError('obsListObjects', prefix, { code: 'OBS_LIST_INCOMPLETE', message: 'OBS 列表分页未结束，无法确认清单完整。' });
    return null;
  }

  // ---------- 模式探测 ----------
  async function ensureBucket() {
    if (!cloud || typeof cloud.obsHeadBucket !== 'function' || !bucket) {
      storeMode = 'local';
      return { ok: true, mode: 'local', bucket: bucket ?? null, note: '云适配器或专用桶未配置，已启用本地兜底模式' };
    }
    let res;
    try { res = await cloud.obsHeadBucket({ bucket }); }
    catch (e) { res = { ok: false, thrown: String(e?.message || e) }; }
    if (res && res.ok === true) {
      storeMode = 'obs';
      return { ok: true, mode: 'obs', bucket, note: '专用桶可访问：本地 + OBS 双写，读以本地为准' };
    }
    recordError('obsHeadBucket', bucket, res);
    storeMode = 'local';
    if (is404(res)) {
      return { ok: false, mode: 'local', bucket, error: { code: 'BUCKET_NOT_FOUND', message: '专用桶不存在，将在读写模式下自动创建' } };
    }
    return { ok: true, mode: 'local', bucket, note: `OBS 探测不可用（${failReason(res)}），已启用本地兜底` };
  }

  // ---------- 基础读写 ----------
  async function saveText(key, text) {
    const bad = needDir(); if (bad) return bad;
    const k = safeKey(key);
    if (!k) return { ok: false, error: { code: 'BAD_ARG', message: `非法对象键：${String(key)}` } };
    const body = typeof text === 'string' ? text : text == null ? '' : String(text);
    let etag;
    try { etag = writeLocal(k, body, md5hex(body)); }
    catch (e) { return { ok: false, error: { code: 'LOCAL_WRITE_FAILED', message: `本地写入失败：${e?.message || e}` } }; }
    const push = await pushText(k, body, {});
    if (push.pushed && push.etag && push.etag !== etag) {
      try { setLocalEtag(k, push.etag); etag = push.etag; } catch { /* 收敛失败不影响结果 */ }
    }
    return { ok: true, key: fullKey(k), etag, pushed: !!push.pushed };
  }

  async function loadText(key) {
    const bad = needDir(); if (bad) return bad;
    const k = safeKey(key);
    if (!k) return { ok: false, error: { code: 'BAD_ARG', message: `非法对象键：${String(key)}` } };
    const loc = readLocal(k);
    if (loc.exists) return { ok: true, text: loc.text, etag: loc.etag, source: 'local' };
    if (storeMode === 'obs' && cloud) {
      let res;
      try { res = await cloud.obsGetObject({ bucket, key: fullKey(k) }); }
      catch (e) { res = { ok: false, thrown: String(e?.message || e) }; }
      if (res && res.ok === true) {
        const raw = res.body ?? res.text ?? res.content;
        const body = Buffer.isBuffer(raw) ? raw.toString('utf8') : raw == null ? '' : String(raw);
        const et = typeof res.etag === 'string' && res.etag.length ? res.etag : null;
        const latest = readLocal(k);
        if (latest.exists) return { ok: true, text: latest.text, etag: latest.etag, source: 'local' };
        try { writeLocal(k, body, et || md5hex(body)); } catch { /* 回源缓存失败不影响本次读取 */ }
        return { ok: true, text: body, etag: et, source: 'obs' };
      }
      if (!is404(res)) {
        recordError('obsGetObject', fullKey(k), res);
        return { ok: false, error: { code: 'OBS_READ_FAILED', message: '无法从客户 OBS 核实该对象。' } };
      }
    }
    return { ok: false, error: { code: 'NOT_FOUND', message: `对象不存在：${fullKey(k)}` } };
  }

  async function listPrefix(prefixKey) {
    const bad = needDir(); if (bad) return bad;
    let pk = '';
    if (prefixKey != null && String(prefixKey).length) {
      pk = safeKey(String(prefixKey));
      if (!pk) return { ok: false, error: { code: 'BAD_ARG', message: `非法前缀：${String(prefixKey)}` } };
    }
    if (storeMode === 'obs' && cloud && typeof cloud.obsListObjects === 'function') {
      const obs = await listObs(pk);
      if (obs) return { ok: true, objects: obs, source: 'obs', complete: true };
    }
    return { ok: true, objects: scanLocal(pk), source: 'local', complete: !cloud || !bucket };
  }

  // ---------- 索引（JSON + etag 乐观锁） ----------
  async function getIndex(name) {
    const k = safeKey(name);
    if (!k) return { ok: false, error: { code: 'BAD_ARG', message: `非法对象键：${String(name)}` } };
    const r = await loadText(k);
    if (!r.ok) {
      if (r.error && r.error.code === 'NOT_FOUND') return { ok: true, data: null, etag: null, missing: true };
      return r;
    }
    try {
      return { ok: true, data: JSON.parse(r.text), etag: r.etag ?? null, source: r.source };
    } catch {
      return { ok: false, error: { code: 'CORRUPT_JSON', message: `索引内容不是合法 JSON：${fullKey(k)}` } };
    }
  }

  async function putIndex(name, obj, opts = {}) {
    const bad = needDir(); if (bad) return bad;
    const { expectedEtag } = opts || {};
    const k = safeKey(name);
    if (!k) return { ok: false, error: { code: 'BAD_ARG', message: `非法对象键：${String(name)}` } };
    if (obj === undefined) return { ok: false, error: { code: 'BAD_ARG', message: '索引内容缺失' } };
    const text = JSON.stringify(obj, null, 2) + '\n';
    // —— 本地乐观锁守卫（.etag 版本文件）——
    const loc = readLocal(k);
    if (expectedEtag === null) {
      if (loc.exists) return { ok: false, error: { code: 'VERSION_CONFLICT', message: '版本冲突：另一通道已更新，请刷新后重试' } };
    } else if (expectedEtag !== undefined) {
      const cur = loc.exists ? loc.etag : null;
      if (cur !== expectedEtag) return { ok: false, error: { code: 'VERSION_CONFLICT', message: '版本冲突：另一通道已更新，请刷新后重试' } };
    }
    // —— 先落本地（快速、必成）——
    const prev = snapshotLocal(k);
    const localEtag = md5hex(text);
    try { writeLocal(k, text, localEtag); }
    catch (e) { return { ok: false, error: { code: 'LOCAL_WRITE_FAILED', message: `本地写入失败：${e?.message || e}` } }; }
    // —— 再尽力推 OBS：If-Match=expectedEtag；null 新建用 If-None-Match:'*' ——
    const pre = {};
    if (expectedEtag === null) pre.ifNoneMatch = '*';
    else if (expectedEtag !== undefined) pre.ifMatch = expectedEtag;
    const push = await pushText(k, text, pre);
    if (push.conflict) {
      // OBS 显示他人已更新：回滚本地写入，如实报冲突，绝不覆盖他人更新。
      try { rollbackLocal(k, prev); } catch { /* 回滚尽力而为 */ }
      return { ok: false, error: { code: 'VERSION_CONFLICT', message: '版本冲突：另一通道已更新，请刷新后重试' } };
    }
    let etag = localEtag;
    if (push.pushed && push.etag) {
      etag = push.etag;
      if (etag !== localEtag) { try { setLocalEtag(k, etag); } catch { /* 收敛失败不影响结果 */ } }
    }
    return { ok: true, key: fullKey(k), etag, pushed: !!push.pushed };
  }

  // ---------- 业务封装（§9 目录规范） ----------
  function pickDefined(src, keys) {
    const out = {};
    for (const kk of keys) { const v = src?.[kk]; if (v !== undefined) out[kk] = v; }
    return out;
  }
  function sessionEntry(s) {
    return { id: String(s.id), ...pickDefined(s, ['name', 'solutionId', 'solutionName', 'stage', 'status', 'archived', 'createdAt', 'updatedAt']) };
  }
  function designEntry(d) {
    const e = { id: String(d.id), ...pickDefined(d, ['name', 'region', 'solutionId', 'templateHash', 'createdAt', 'updatedAt']) };
    if (d?.price && d.price.total !== undefined) e.priceTotal = d.price.total;
    return e;
  }
  function instanceEntry(m) {
    const e = { id: String(m.id), ...pickDefined(m, ['name', 'solutionId', 'solutionName', 'spec', 'region', 'state', 'accessUrl', 'enterpriseProjectId', 'stackId', 'updatedAt']) };
    if (e.name === undefined && m.label !== undefined) e.name = String(m.label);
    return e;
  }

  /** 索引数组批量 upsert（乐观锁 + 冲突重读合并重试，不覆盖他人更新）。 */
  async function upsertIndexMany(name, entries) {
    const k = safeKey(name);
    if (!k) return { ok: false, error: { code: 'BAD_ARG', message: `非法对象键：${String(name)}` } };
    const rows = (entries || []).filter((e) => e && e.id != null);
    if (!rows.length) return { ok: true, skipped: true };
    for (let attempt = 0; attempt < 4; attempt++) {
      const idx = await getIndex(k);
      if (!idx.ok) return idx;
      let arr = idx.data;
      if (arr == null) arr = [];
      else if (!Array.isArray(arr)) return { ok: false, error: { code: 'CORRUPT_INDEX', message: `索引不是数组：${fullKey(k)}` } };
      const next = [...arr];
      for (const row of rows) {
        const id = String(row.id);
        const i = next.findIndex((x) => String(x?.id) === id);
        if (i >= 0) next[i] = { ...row };
        else next.push({ ...row });
      }
      const r = await putIndex(k, next, { expectedEtag: idx.etag });
      if (r.ok) return r;
      if (r.error && r.error.code === 'VERSION_CONFLICT' && attempt < 3) continue; // 重读合并重试
      return r;
    }
    return { ok: false, error: { code: 'VERSION_CONFLICT', message: '版本冲突：另一通道已更新，请刷新后重试' } };
  }

  async function putSession(session) {
    const bad = needDir(); if (bad) return bad;
    if (!session || typeof session !== 'object' || session.id == null) {
      return { ok: false, error: { code: 'BAD_ARG', message: '会话缺少 id' } };
    }
    const sid = String(session.id);
    const keys = [];
    const r1 = await saveText(`sessions/${sid}/session.json`, JSON.stringify(session, null, 2) + '\n');
    if (!r1.ok) return r1;
    keys.push(r1.key);
    const r2 = await upsertIndexMany('sessions/index.json', [sessionEntry(session)]);
    if (!r2.ok) return r2;
    if (r2.key) keys.push(r2.key);
    return { ok: true, id: sid, keys };
  }

  async function putDesign(design) {
    const bad = needDir(); if (bad) return bad;
    if (!design || typeof design !== 'object' || design.id == null) {
      return { ok: false, error: { code: 'BAD_ARG', message: '方案缺少 id' } };
    }
    const did = String(design.id);
    const keys = [];
    const r1 = await saveText(`designs/${did}/design.json`, JSON.stringify(design, null, 2) + '\n');
    if (!r1.ok) return r1;
    keys.push(r1.key);
    const tf = design.terraformText ?? design.terraform; // 模板快照（TF-08 存档）
    if (typeof tf === 'string') {
      const r2 = await saveText(`designs/${did}/terraform.tf`, tf);
      if (!r2.ok) return r2;
      keys.push(r2.key);
    }
    const r3 = await upsertIndexMany('designs/index.json', [designEntry(design)]);
    if (!r3.ok) return r3;
    if (r3.key) keys.push(r3.key);
    return { ok: true, id: did, keys };
  }

  async function putInstance(instance, extra) {
    const bad = needDir(); if (bad) return bad;
    if (!instance || typeof instance !== 'object' || instance.id == null) {
      return { ok: false, error: { code: 'BAD_ARG', message: '实例缺少 id' } };
    }
    const iid = String(instance.id);
    const manifest = { ...instance, ...(extra && typeof extra === 'object' ? extra : {}), id: iid };
    const keys = [];
    const r1 = await saveText(`solutions/${iid}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
    if (!r1.ok) return r1;
    keys.push(r1.key);
    const r2 = await upsertIndexMany('solutions/index.json', [instanceEntry(manifest)]);
    if (!r2.ok) return r2;
    if (r2.key) keys.push(r2.key);
    return { ok: true, id: iid, keys };
  }

  /**
   * 全量快照：按 §9 目录规范把引擎状态落盘（本地 + OBS 双写）。
   * stateDoc 兼容引擎 persist 文档形状（conversations/sessions、designs、instances 皆可）。
   * instanceSummary：传数组 → 作为 solutions/index.json 的行来源；传对象 → 作为各 manifest 的公共 extra；
   * 缺省 → 索引行由 manifest 派生。
   */
  async function snapshotState(stateDoc, instanceSummary) {
    const bad = needDir(); if (bad) return bad;
    const doc = stateDoc && typeof stateDoc === 'object' ? stateDoc : {};
    const keys = [];
    const errs = [];
    const track = (r) => { if (r && r.ok) { if (r.key) keys.push(r.key); } else errs.push(r); return r; };

    // 1) 版本标记
    const versionDoc = { schema: 'solution-workbench-state', version: 1, savedAt: nowIso(), mode: storeMode, bucket: bucket ?? null, prefix: pfx };
    track(await saveText('metadata/version.json', JSON.stringify(versionDoc, null, 2) + '\n'));

    // 2) 会话：session.json 整体写 + 索引批量 upsert
    const sessions = Array.isArray(doc.sessions) ? doc.sessions : Array.isArray(doc.conversations) ? doc.conversations : [];
    const sEntries = [];
    for (const s of sessions) {
      if (!s || s.id == null) continue;
      const r = track(await saveText(`sessions/${String(s.id)}/session.json`, JSON.stringify(s, null, 2) + '\n'));
      if (r.ok) sEntries.push(sessionEntry(s));
    }
    if (sEntries.length) track(await upsertIndexMany('sessions/index.json', sEntries));

    // 3) 方案：design.json + terraform.tf 模板快照 + 索引
    const designs = Array.isArray(doc.designs) ? doc.designs : [];
    const dEntries = [];
    for (const d of designs) {
      if (!d || d.id == null) continue;
      const r1 = track(await saveText(`designs/${String(d.id)}/design.json`, JSON.stringify(d, null, 2) + '\n'));
      if (!r1.ok) continue;
      const tf = d.terraformText ?? d.terraform;
      if (typeof tf === 'string') track(await saveText(`designs/${String(d.id)}/terraform.tf`, tf));
      dEntries.push(designEntry(d));
    }
    if (dEntries.length) track(await upsertIndexMany('designs/index.json', dEntries));

    // 4) 实例：manifest（含 enterpriseProjectId/stackId/resourceIds/状态）+ 索引
    const instances = Array.isArray(doc.instances) ? doc.instances : [];
    const extras = instanceSummary && !Array.isArray(instanceSummary) && typeof instanceSummary === 'object' ? instanceSummary : null;
    const iEntries = [];
    for (const inst of instances) {
      if (!inst || inst.id == null) continue;
      const manifest = extras ? { ...inst, ...extras } : { ...inst };
      const r = track(await saveText(`solutions/${String(inst.id)}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n'));
      if (r.ok) iEntries.push(instanceEntry(manifest));
    }
    let idxRows = null;
    if (Array.isArray(instanceSummary)) idxRows = instanceSummary.filter((x) => x && x.id != null).map((x) => instanceEntry({ ...x }));
    const rows = idxRows || iEntries;
    if (rows.length) track(await upsertIndexMany('solutions/index.json', rows));

    if (errs.length) {
      return { ok: false, keys, error: { code: 'SNAPSHOT_FAILED', message: `快照部分失败：${errs[0]?.error?.message || errs[0]?.error?.code || '未知错误'}` } };
    }
    return { ok: true, keys, mode: storeMode, counts: { sessions: sEntries.length, designs: dEntries.length, solutions: rows.length } };
  }

  /**
   * 恢复：本地优先读索引；索引缺失且 mode='obs' 时按目录 list 回源加载全文
   * （OBS 只承担索引/文档回源，真实资源状态以 RFS State 为准，本层不替代）。
   * complete 仅描述本次读取范围，sources 标明集合来自缓存还是 OBS。
   */
  async function recover() {
    const bad = needDir(); if (bad) return bad;
    const warnings = [];
    const sources = {};
    if (cloud && bucket && storeMode !== 'obs') {
      warnings.push({ code: 'OBS_NOT_AVAILABLE', collection: null });
    }
    const collect = async (indexName, docPattern) => {
      const collection = indexName.split('/')[0];
      const idx = await getIndex(indexName);
      if (idx.ok && Array.isArray(idx.data) && idx.data.every((row) => row?.id != null)) {
        sources[collection] = idx.source;
        return idx.data;
      }
      if (!idx.ok || !idx.missing) warnings.push({ code: idx.error?.code || 'CORRUPT_INDEX', collection });
      const r = await listPrefix(collection);
      sources[collection] = r.source;
      if (!r.complete && storeMode === 'obs') warnings.push({ code: 'OBS_LIST_INCOMPLETE', collection });
      const rows = [];
      for (const o of r.objects || []) {
        const match = docPattern.exec(o.key);
        if (!match) continue;
        const lr = await loadText(o.key);
        if (!lr.ok) {
          warnings.push({ code: lr.error.code, collection });
          continue;
        }
        try {
          const row = JSON.parse(lr.text);
          if (row?.id == null || String(row.id) !== match[1]) throw new Error('ID mismatch');
          rows.push(row);
        } catch {
          warnings.push({ code: 'CORRUPT_DOCUMENT', collection });
        }
      }
      return rows;
    };
    const sessions = await collect('sessions/index.json', /^sessions\/([^/]+)\/session\.json$/);
    const designs = await collect('designs/index.json', /^designs\/([^/]+)\/design\.json$/);
    const solutions = await collect('solutions/index.json', /^solutions\/([^/]+)\/manifest\.json$/);
    return { ok: true, mode: storeMode, complete: warnings.length === 0, sources, warnings, sessions, designs, solutions };
  }

  return {
    mode: () => storeMode,
    ensureBucket,
    saveText, loadText, listPrefix,
    getIndex, putIndex,
    putSession, putDesign, putInstance,
    snapshotState, recover,
    lastError: () => ({ ok: true, lastError: _lastError })
  };
}
