// arch-layout.test.mjs — 布局引擎验证（与 client.js archLayout 算法同源的拷贝测试；改布局须同步本文件）
import test from 'node:test';
import assert from 'node:assert/strict';

function archLayout(rs) {
  const pick = (t) => rs.filter((r) => r.type === t);
  const eip = pick('eip')[0]; const elb = pick('elb')[0];
  const ecs = pick('ecs'); const cce = pick('cce')[0];
  const rds = pick('rds')[0]; const dcs = pick('dcs')[0];
  const obs = pick('obs')[0]; const vpc = pick('vpc')[0];
  const layers = [];
  const entry = eip || elb;
  if (entry) layers.push([{ ...entry, cls: 'hl' }]);
  const computeItems = [];
  if (cce) computeItems.push({ ...cce, cls: 'hl' });
  for (const e of ecs) computeItems.push({ ...e, cls: 'hl' });
  if (computeItems.length) layers.push(computeItems);
  const dataItems = [rds, dcs, obs, pick('evs')[0], pick('nat')[0], pick('sg')[0]].filter(Boolean).map((n) => ({ ...n, cls: 'll' }));
  if (dataItems.length) layers.push(dataItems);
  const textW = (s) => String(s || '').length * 11 + 26;
  const GAP_X = 26; const GAP_Y = 54;
  const layerWidths = layers.map((layer) => layer.map((it) => Math.max(textW(it.name), textW(it.spec), 96)));
  const layerTotals = layerWidths.map((ws) => ws.reduce((s, w) => s + w, 0) + Math.max(0, ws.length - 1) * GAP_X);
  const W = Math.max(240, ...layerTotals.map((t) => t + 32));
  const nodes = [];
  let y = 18;
  layers.forEach((layer, li) => {
    const ws = layerWidths[li];
    const total = layerTotals[li];
    let x = (W - total) / 2 + ws[0] / 2;
    layer.forEach((it, i) => {
      nodes.push({ name: it.name, spec: it.spec, count: it.count, cls: it.cls, x, y, w: ws[i] });
      if (i < layer.length - 1) x += ws[i] / 2 + GAP_X + ws[i + 1] / 2;
    });
    y += GAP_Y;
  });
  const H = y + 4;
  return { nodes, W, H: Math.max(H, 96) };
}

const noOverlap = (l) => {
  const byY = {};
  for (const n of l.nodes) (byY[n.y] = byY[n.y] || []).push(n);
  for (const [y, ns] of Object.entries(byY)) {
    for (let i = 1; i < ns.length; i++) {
      const gap = ns[i].x - ns[i - 1].x;
      const need = (ns[i].w + ns[i - 1].w) / 2 + 26;
      assert.ok(gap >= need, `y=${y} 层内重叠：gap=${gap.toFixed(0)} < need=${need.toFixed(0)}`);
    }
  }
};

/** 居中断言：每层节点组的水平中心 ≈ 画布中心（偏差 ≤ 2px）。 */
const layersCentered = (l) => {
  const byY = {};
  for (const n of l.nodes) (byY[n.y] = byY[n.y] || []).push(n);
  for (const ns of Object.values(byY)) {
    const cx = (ns[0].x - ns[0].w / 2 + ns[ns.length - 1].x + ns[ns.length - 1].w / 2) / 2;
    assert.ok(Math.abs(cx - l.W / 2) <= 2, `层未居中：中心 ${cx.toFixed(1)} ≠ 画布中心 ${l.W / 2}`);
  }
};

test('多节点（ELB+ECS×2+RDS+VPC）：全展开、无重叠、每层居中', () => {
  const l = archLayout([
    { type: 'elb', name: '公网负载均衡', spec: '小型 I', count: 1 },
    { type: 'ecs', name: 'Web 节点', spec: '4核8G', count: 2 },
    { type: 'ecs', name: 'Web 节点二', spec: '4核8G', count: 1 },
    { type: 'rds', name: '业务数据库', spec: '主备 4核8G', count: 1 },
    { type: 'vpc', name: '生产网络', spec: '192.168.0.0/16', count: 1 }
  ]);
  assert.equal(l.nodes.length, 4);
  noOverlap(l);
  layersCentered(l);
});

test('固定模板（EIP→ECS→EVS→VPC）：EVS 在图且居中', () => {
  const l = archLayout([
    { type: 'eip', name: '弹性公网IP', spec: '5M' },
    { type: 'ecs', name: 'DeepSeek Harness', spec: '2核4GB' },
    { type: 'evs', name: '系统盘', spec: '40G' },
    { type: 'vpc', name: 'VPC/安全组', spec: '' }
  ]);
  assert.equal(l.nodes.length, 3);
  assert.ok(l.nodes.some((n) => n.name === '系统盘'));
  noOverlap(l);
  layersCentered(l);
});

test('中文长名：宽度自适应、无重叠、居中（防歪斜）', () => {
  const l = archLayout([
    { type: 'eip', name: '弹性公网IP带宽包月计费', spec: '10M' },
    { type: 'ecs', name: '超长名称的云服务器节点一', spec: '8核16G' },
    { type: 'ecs', name: '超长名称的云服务器节点二', spec: '8核16G' },
    { type: 'rds', name: '数据库主备高可用实例', spec: '主备 8核16G' }
  ]);
  noOverlap(l);
  layersCentered(l);
  assert.ok(l.W > 300);
});
