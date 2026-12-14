const RESOURCE_META = {
  huaweicloud_vpc: { label: '虚拟私有云 VPC', purpose: '隔离本方案的云网络' },
  huaweicloud_vpc_subnet: { label: 'VPC 子网', purpose: '为云服务器提供私有网络地址' },
  huaweicloud_networking_secgroup: { label: '云服务器安全组', purpose: '控制云服务器网络访问' },
  huaweicloud_networking_secgroup_rule: { label: '安全组规则', purpose: '按固定模板设置允许的网络流量' },
  huaweicloud_vpc_eip: { label: '弹性公网 IP（EIP）', purpose: '供受控 Cloud Shell SSH 隧道连接' },
  huaweicloud_compute_instance: { label: '云服务器（Flexus X）', purpose: '运行 Hermes Agent 应用' }
};

const FIELD_META = {
  ecs_flavor: ['云服务器规格', (value) => value ? `${value}（Flexus X）` : '未设置'],
  ecs_flavor_id: ['云服务器规格', (value) => value ? `${value}（Flexus X）` : '未设置'],
  system_disk_size: ['系统盘容量', (value) => value == null || value === '' ? '未设置' : `${value} GB`],
  bandwidth_size: ['EIP 带宽上限', (value) => value == null || value === '' ? '未设置' : `${value} Mbit/s`],
  charging_mode: ['计费模式', (value) => ({ postPaid: '按需计费', prePaid: '包年包月' }[value] || String(value ?? '未设置'))],
  charging_unit: ['订购周期单位', (value) => ({ month: '月', year: '年' }[value] || String(value ?? '未设置'))],
  charging_period: ['订购周期', (value, config, defaults) => {
    if (value == null || value === '') return '未设置';
    const unit = config.charging_unit ?? defaults.charging_unit ?? 'month';
    return `${value}${unit === 'year' ? ' 年' : ' 个月'}`;
  }],
  admin_password: ['实例登录密码', (value) => value ? '已设置（敏感值不展示）' : '必填，尚未设置']
};

export function formatPublishedOptionLabel(key, value, config = {}, defaults = {}) {
  const raw = String(value ?? '');
  if (key === 'charging_mode') return ({ postPaid: '按需计费', prePaid: '包年包月' }[raw] || raw);
  if (key === 'charging_unit') return ({ month: '月', year: '年' }[raw] || raw);
  if (key === 'system_disk_size') return raw ? `${raw} GB` : '未设置';
  if (key === 'bandwidth_size') return raw ? `${raw} Mbit/s` : '未设置';
  if (key === 'charging_period') {
    const unit = (key === 'charging_unit' ? raw : null) || config.charging_unit || defaults.charging_unit || 'month';
    return raw ? `${raw}${unit === 'year' ? ' 年' : ' 个月'}` : '未设置';
  }
  if (key === 'ecs_flavor' || key === 'ecs_flavor_id' || key === 'flavor_id') return raw ? `${raw}（Flexus X）` : '未设置';
  return raw;
}

export function formatPublishedOptionDisplay(key, value, field = {}, config = {}, defaults = {}) {
  const label = formatPublishedOptionLabel(key, value, config, defaults);
  const isDefault = String(field.default) === String(value);
  const inactiveByBilling = key === 'charging_unit' && config.charging_mode === 'postPaid';
  if (isDefault && inactiveByBilling) return `${label}（默认，按需计费时不生效）`;
  if (isDefault) return `${label}（默认）`;
  if (inactiveByBilling) return `${label}（按需计费时不生效）`;
  return label;
}

export function buildDeploymentCheckSummary({ schema = {}, config = {}, validation = null, evidence = null, epsAcknowledged = false, checking = false } = {}) {
  const missing = Object.entries(schema).filter(([key, field]) => field?.required === true
    && field?.type !== 'secret'
    && (config[key] == null || String(config[key]).trim() === '')).map(([key, field]) => field?.label || (key === 'admin_password' ? '实例登录密码' : key));
  const checks = evidence?.prechecks || null;
  const quotaOnly = checks?.scope === 'quota';
  const epsDeclaredOnly = checks?.epsDeclarationOnly === true;
  const evidenceStale = evidence?.prechecksStale === true || (evidence?.plan?.saved === true && evidence?.plan?.current !== true);
  const hasFailedChecks = !!checks?.failItems?.length;
  const failed = hasFailedChecks || (!quotaOnly && !!checks && !epsDeclaredOnly && !validation?.ok && Array.isArray(validation?.errors) && validation.errors.length > 0);
  const hasUnknownChecks = !!checks && (!checks.allKnown || !!checks.unknownItems?.length);
  let status = '未开始';
  if (checking) status = '检查中';
  else if (failed || hasFailedChecks) status = '未通过';
  else if (evidenceStale || (checks && (quotaOnly ? hasUnknownChecks : (epsDeclaredOnly || hasUnknownChecks || !epsAcknowledged || checks.epsVerified !== true)))) status = '待确认';
  else if (quotaOnly ? (checks?.allKnown === true && checks?.allPass === true && !hasUnknownChecks) : (checks?.allKnown && checks?.allPass && checks?.epsVerified === true && validation?.ok === true && !missing.length)) status = '通过';

  const requiredText = missing.length ? `待填写：${missing.join('、')}` : '必填参数已填写';
  const capacityText = evidenceStale ? '配置或证据已变化，需重新检查' : !checks ? '尚未检查配额与规格' : hasFailedChecks ? `未通过：${checks.failItems.join('、')}` : hasUnknownChecks ? `待确认：${checks.unknownItems.join('、')}` : '已完成只读检查';
  const epsText = epsDeclaredOnly ? '已选择账号默认企业项目作为交付方式；EPS 权限与资源归属尚未核验' : checks?.unknownItems?.includes('eps_scope') ? 'EPS 权限与归属待确认' : !epsAcknowledged ? '请选择交付方式：接受账号默认企业项目，或选择已有/新建项目（后者需产品裁决并接通 EPS 域级通道）' : '账号默认企业项目已确认；EPS 真实 ID、权限与归属待只读预检核验';
  const planText = evidence?.plan?.current ? '部署清单已与当前配置匹配' : '部署清单待生成或配置已变化';
  const quoteText = evidence?.quote?.complete ? '真实报价已获取' : '尚未获取真实报价';
  const canContinue = status === '通过' && validation?.ok === true && missing.length === 0 && evidence?.plan?.current === true && evidence?.quote?.complete === true
    && (quotaOnly || (checks?.epsDeclarationOnly !== true && checks?.epsVerified === true));
  const nextAction = quotaOnly && status === '通过'
    ? (missing.length ? `配额检查已通过。仍需填写：${missing.join('、')}；再生成部署清单和报价后才能部署。` : '配额检查已通过。请继续生成部署清单和报价。')
    : missing.length ? requiredText : evidenceStale ? '配置已变化，重新运行只读预检并生成当前部署清单。' : !epsAcknowledged ? '请先确认 EPS 交付方式：接受账号默认企业项目，或按产品裁决选择已有/新建项目并接通 EPS 域级通道。' : epsDeclaredOnly ? '已选择账号默认企业项目；EPS 真实 ID、权限与资源归属尚未核验，实际部署门槛待产品裁决或只读 EPS 通道接通。' : status === '通过' ? '检查已通过，可查看部署清单与费用。' : status === '未通过' ? '修正未通过项后重新运行只读预检。' : '运行只读预检；此操作不会创建云资源。';
  return { status, missing, requiredText, capacityText, epsText, planText, quoteText, nextAction, canContinue, epsAcknowledged };
}

const RESOURCE_DETAILS = {
  huaweicloud_vpc: '独立 VPC 网络',
  huaweicloud_vpc_subnet: 'VPC 内子网',
  huaweicloud_networking_secgroup: '绑定到云服务器的安全组',
  huaweicloud_networking_secgroup_rule: '固定模板中的一条安全组规则',
  huaweicloud_vpc_eip: '固定模板中的一个 EIP',
  huaweicloud_compute_instance: 'Flexus X 云服务器；系统盘按下方模板配置内嵌创建'
};

function addressLabel(resource, index) {
  const meta = RESOURCE_META[resource.type];
  if (resource.type === 'huaweicloud_networking_secgroup_rule') {
    return resource.address.endsWith('.allow_ping') ? '安全组规则：ICMP' : resource.address.endsWith('.cloud_shell') ? '安全组规则：Cloud Shell SSH' : `安全组规则 ${index + 1}`;
  }
  return meta?.label || resource.type || `模板资源 ${index + 1}`;
}

export function buildPublishedPlanModel(view) {
  const solution = view?.solution || {};
  const plan = solution.plan || { resources: [], requiredVariables: [], outputs: [] };
  const resources = Array.isArray(plan.resources) ? plan.resources : [];
  const schema = view?.schema || {};
  const defaults = view?.defaults || {};
  const config = view?.config || {};
  const addressById = new Map(resources.map((resource) => [resource.address, resource]));
  const graphNodes = resources.map((resource, index) => ({
    address: resource.address,
    type: resource.type,
    label: addressLabel(resource, index),
    purpose: RESOURCE_META[resource.type]?.purpose || '固定 Terraform 模板资源',
    dependencies: Array.isArray(resource.dependsOn) ? resource.dependsOn.filter((address) => addressById.has(address)) : [],
    technicalDependencies: Array.isArray(resource.dependsOn) ? resource.dependsOn : [],
    index
  }));
  const graphEdges = graphNodes.flatMap((node) => node.dependencies.map((address) => ({ from: address, to: node.address })));

  const layers = [];
  const placed = new Set();
  let pending = [...graphNodes];
  let guard = 0;
  while (pending.length && guard++ <= graphNodes.length) {
    const eligible = pending.filter((node) => node.dependencies.every((address) => placed.has(address)));
    const layer = eligible.length ? eligible : pending;
    layers.push(layer);
    for (const node of layer) placed.add(node.address);
    pending = pending.filter((node) => !placed.has(node.address));
  }
  const positionedNodes = layers.flatMap((layer, column) => layer.map((node, row) => ({
    ...node, x: 30 + column * 250, y: 30 + row * 100
  })));

  const inventory = graphNodes.map((node) => ({
    label: node.label,
    purpose: node.purpose,
    quantity: '1 项（固定模板）',
    address: node.address,
    dependencies: node.technicalDependencies
  }));
  if (schema.system_disk_size) inventory.push({
    label: '云服务器系统盘',
    purpose: '为 ECS 提供系统存储；随云服务器创建和删除',
    quantity: 'ECS 内嵌配置，不是独立 Terraform 资源',
    address: null,
    dependencies: []
  });

  const configuration = Object.entries(schema).map(([key, field]) => {
    const [label, format] = FIELD_META[key] || [key, (value) => value == null || value === '' ? '未设置' : String(value)];
    const defaultValue = Object.hasOwn(defaults, key) ? defaults[key] : field.default;
    const currentValue = Object.hasOwn(config, key) ? config[key] : defaultValue;
    const isRequired = field.required === true;
    const isMissing = isRequired && (currentValue == null || currentValue === '');
    const currentText = isMissing ? '必填，尚未设置' : format(currentValue, config, defaults);
    const defaultText = defaultValue == null || defaultValue === ''
      ? (isRequired ? '无默认值' : '未设置')
      : format(defaultValue, defaults, defaults);
    const changed = !isMissing && currentValue !== defaultValue;
    const options = Array.isArray(field.options) ? field.options : [];
    return {
      key, label,
      value: changed ? `当前：${currentText}；模板默认：${defaultText}` : (isMissing ? currentText : `默认：${defaultText}`),
      required: isRequired,
      missing: isMissing,
      help: key === 'admin_password' ? '实例登录密码只用于创建或重置服务器密码，不回显、不记录到日志或输出。' : (field.label || ''),
      options: options.length ? options.map((option) => format(option, defaults, defaults)).join('、') : '',
      address: key === 'system_disk_size' ? 'huaweicloud_compute_instance.compute_instance' : null
    };
  });
  const enterpriseProject = plan.enterpriseProject;
  if (enterpriseProject?.declared && !Object.hasOwn(schema, enterpriseProject.variable)) {
    const defaultText = enterpriseProject.sensitive
      ? '敏感默认值不展示'
      : enterpriseProject.hasDefault
        ? (enterpriseProject.defaultValue === null ? 'null' : String(enterpriseProject.defaultValue))
        : '未设置';
    configuration.push({
      key: enterpriseProject.variable,
      label: '企业项目归属',
      value: `模板变量 ${enterpriseProject.variable} 已声明；Terraform 默认值：${defaultText}。`,
      required: false,
      missing: false,
      help: [
        '当前发布参数白名单未开放该变量，工作台暂不能选择或注入目标企业项目。',
        enterpriseProject.description || '',
        'EPS 查询不可用时，默认项目声明不代表实际 EPS ID、权限或资源归属已核验。'
      ].filter(Boolean).join(' '),
      options: '',
      address: null,
      unavailable: true
    });
  }

  const accessFlow = [
    { label: '用户 / Cloud Shell', detail: '从受控 Cloud Shell 发起 SSH 隧道', managed: false },
    { label: '弹性公网 IP（EIP）', detail: 'SSH 来源受模板安全组限制', managed: true, type: 'huaweicloud_vpc_eip' },
    { label: '云服务器（Flexus X）', detail: '模板创建的 ECS 与系统盘', managed: true, type: 'huaweicloud_compute_instance' },
    { label: 'Hermes Agent', detail: '运行在 ECS 内的应用，不是独立云资源', managed: false },
    { label: '应用侧模型服务', detail: '用户在应用内配置；Terraform 模板不创建', managed: false }
  ];

  return {
    name: solution.name || '已发布方案',
    description: solution.description || solution.summary || '',
    version: solution.assetVersion || '未知',
    previewOnly: !!solution.previewOnly,
    usage: solution.usage || '',
    resources: graphNodes,
    positionedNodes,
    graphEdges,
    inventory,
    configuration,
    accessFlow,
    outputs: Array.isArray(plan.outputs) ? plan.outputs : [],
    requiredVariables: Array.isArray(plan.requiredVariables) ? plan.requiredVariables : []
  };
}
