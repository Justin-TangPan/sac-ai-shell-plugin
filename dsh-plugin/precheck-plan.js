import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import hcl from 'hcl2-parser';

const blocks = (value) => Object.values(value || {}).flatMap((item) => Array.isArray(item) ? item : [item]);

function resolveValue(value, variables) {
  if (typeof value !== 'string') return value;
  const direct = value.match(/^\$\{var\.([A-Za-z_][\w-]*)\}$/);
  if (direct) return variables[direct[1]];
  if (!value.includes('${')) return value;
  let unresolved = false;
  const resolved = value.replace(/\$\{var\.([A-Za-z_][\w-]*)\}/g, (_match, key) => {
    if (!Object.hasOwn(variables, key)) { unresolved = true; return ''; }
    return String(variables[key]);
  });
  return unresolved || /\$\{/.test(resolved) ? undefined : resolved;
}

function resourceCount(body) {
  if (body?.for_each != null) return null;
  if (body?.count == null) return 1;
  return Number.isInteger(body.count) && body.count >= 0 ? body.count : null;
}

/** Derive read-only precheck inputs only from the verified, prepared Terraform file. */
export async function deriveTerraformPrecheckPlan({ workspace, release, config = {} }) {
  const manifest = JSON.parse(await fs.readFile(path.join(workspace, 'solution-manifest.json'), 'utf8'));
  if (manifest.solutionId !== release?.id || manifest.version !== release?.version || manifest.checksum !== release?.checksum) {
    throw new Error('工作区与当前固定方案发布版本不匹配，拒绝执行预检。');
  }
  if (!Array.isArray(manifest.templateFiles) || manifest.templateFiles.length !== 1 || path.basename(manifest.templateFiles[0]) !== manifest.templateFiles[0]) {
    throw new Error('当前预检适配器仅支持单个根模块 Terraform 文件。');
  }
  const templateFile = manifest.templateFiles[0];
  const source = await fs.readFile(path.join(workspace, templateFile), 'utf8');
  const digest = crypto.createHash('sha256').update(source).digest('hex');
  if (digest !== manifest.checksum || digest !== release.checksum) throw new Error('Terraform 模板摘要校验失败，拒绝对已变更文件执行预检。');
  let doc;
  if (templateFile.endsWith('.tf.json')) {
    try { doc = JSON.parse(source); }
    catch { throw new Error('无法解析已发布 Terraform JSON 模板，预检按未知阻断。'); }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('已发布 Terraform JSON 模板根节点无效。');
  } else {
    const [parsed, parseError] = hcl.parseToObject(source);
    if (parseError || !parsed) throw new Error('无法解析已发布 Terraform 模板，预检按未知阻断。');
    doc = parsed;
  }

  const variables = {};
  for (const [key, raw] of Object.entries(doc.variable || {})) {
    const def = blocks({ [key]: raw })[0];
    if (def && Object.hasOwn(def, 'default')) variables[key] = def.default;
  }
  Object.assign(variables, config || {});
  const unknown = [];
  if (Object.keys(doc.module || {}).length) unknown.push('Terraform module 尚未展开，无法完整预检资源清单');
  for (const type of Object.keys(doc.data || {})) {
    if (type !== 'huaweicloud_images_image' && type !== 'huaweicloud_availability_zones') unknown.push(`数据源类型 ${type} 尚无预检映射`);
  }
  const resources = [];
  const supportedTypes = new Set([
    'huaweicloud_compute_instance', 'huaweicloud_vpc', 'huaweicloud_vpc_subnet',
    'huaweicloud_networking_secgroup', 'huaweicloud_networking_secgroup_rule', 'huaweicloud_vpc_eip'
  ]);
  for (const [type, named] of Object.entries(doc.resource || {})) {
    if (!supportedTypes.has(type)) unknown.push(`资源类型 ${type} 尚无预检映射`);
    for (const [name, raw] of Object.entries(named || {})) {
      for (const body of blocks({ [name]: raw })) {
        const count = resourceCount(body);
        if (count == null) unknown.push(`动态资源数量无法静态核实：${type}.${name}`);
        resources.push({ type, name, body, count: count ?? 0 });
      }
    }
  }
  const get = (type, key) => {
    const matches = resources.filter((r) => r.type === type);
    if (!matches.length) return { count: 0 };
    if (matches.length !== 1) { unknown.push(`${type} 存在多个资源块，当前适配器未能安全归并`); return { count: 0 }; }
    const resource = matches[0];
    let value = resolveValue(resource.body[key], variables);
    if (value === undefined && type === 'huaweicloud_vpc_subnet' && key === 'cidr') {
      const vpcResource = resources.find((item) => item.type === 'huaweicloud_vpc');
      if (vpcResource) value = resolveValue(vpcResource.body.cidr, variables);
    }
    if (value === undefined && resource.count > 0) unknown.push(`${type}.${resource.name}.${key} 无法从模板默认值/当前配置确定`);
    return { count: resource.count, [key]: value };
  };

  const ecs = get('huaweicloud_compute_instance', 'flavor_id');
  const ecsName = get('huaweicloud_compute_instance', 'name');
  const vpc = get('huaweicloud_vpc', 'name');
  const vpcCidr = get('huaweicloud_vpc', 'cidr');
  const subnet = get('huaweicloud_vpc_subnet', 'name');
  const subnetCidr = get('huaweicloud_vpc_subnet', 'cidr');
  const securityGroup = get('huaweicloud_networking_secgroup', 'name');
  const eip = get('huaweicloud_vpc_eip', 'charging_mode');
  const eipBody = resources.filter((r) => r.type === 'huaweicloud_vpc_eip');
  let bandwidthSize;
  let chargeMode;
  if (eipBody.length === 1) {
    const bandwidth = blocks({ bandwidth: eipBody[0].body.bandwidth })[0];
    bandwidthSize = resolveValue(bandwidth?.size, variables);
    chargeMode = resolveValue(bandwidth?.charge_mode, variables);
    if (eipBody[0].count > 0 && bandwidthSize === undefined) unknown.push('EIP 带宽大小无法确定');
    if (eipBody[0].count > 0 && chargeMode === undefined) unknown.push('EIP 带宽计费方式无法确定');
  } else if (eipBody.length > 1) unknown.push('模板含多个 EIP 块，当前适配器未能安全归并');

  const imageBlocks = blocks(doc.data?.huaweicloud_images_image);
  if (ecs.count > 0 && imageBlocks.length !== 1) unknown.push('ECS 镜像数据源数量无法唯一确定');
  const imageName = resolveValue(imageBlocks[0]?.name, variables);
  if (ecs.count > 0 && imageName === undefined) unknown.push('ECS 镜像名称/ID无法从模板确定');
  const provider = doc.provider?.huaweicloud;
  const providerBlocks = Array.isArray(provider) ? provider : provider ? [provider] : [];
  const region = resolveValue(providerBlocks[0]?.region, variables);
  if (!region) unknown.push('HuaweiCloud provider 区域未在模板中固定');
  const sgRuleCount = resources.filter((r) => r.type === 'huaweicloud_networking_secgroup_rule')
    .reduce((sum, r) => sum + r.count, 0);

  // Values used in quota, availability, ownership, and conflict checks.
  return {
    region: region || null,
    unknown: [...new Set(unknown)],
    plan: {
      ecs: { count: ecs.count, flavorId: ecs.flavor_id, name: ecsName.name, imageName, sellMode: resolveValue(ecsBodyValue(resources, 'charging_mode'), variables) || 'postPaid' },
      vpc: { count: vpc.count, name: vpc.name, cidr: vpcCidr.cidr },
      subnet: { count: subnet.count, name: subnet.name, cidr: subnetCidr.cidr },
      securityGroup: { count: securityGroup.count, name: securityGroup.name, ruleCount: sgRuleCount },
      eip: { count: eip.count, bandwidthSize: Number.isFinite(Number(bandwidthSize)) ? Number(bandwidthSize) : undefined, chargeMode },
      epsId: release?.epsVar && release.epsVar !== 'none' ? (config?.[release.epsVar] || undefined) : undefined
    }
  };
}

function ecsBodyValue(resources, key) {
  const item = resources.find((r) => r.type === 'huaweicloud_compute_instance');
  return item?.body?.[key];
}
