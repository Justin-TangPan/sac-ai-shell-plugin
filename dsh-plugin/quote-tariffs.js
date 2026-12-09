const BASE = 'https://portal.huaweicloud.com/api/calculator/rest/cbc/portalcalculatornodeservice/v4/api/productInfo';
const validAmount = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;

function findPlan(spec, mode, usageFactor, unit) {
  return (spec?.planList || []).find((plan) => String(plan?.billingMode || '').toLowerCase() === mode
    && (!usageFactor || String(plan?.usageFactor || '').toLowerCase() === usageFactor)
    && (!unit || plan?.measureUnit === unit)
    && validAmount(plan?.amount));
}

async function productCatalog(product, region, fetchImpl) {
  const query = new URLSearchParams({ urlPath: product, tag: 'general.online.portal', region, tab: 'calc', sign: 'common' });
  const response = await fetchImpl(`${BASE}?${query}`, { headers: { accept: 'application/json', 'user-agent': 'sac-ai-shell/1.0' } });
  if (!response.ok) throw new Error(`华为云价格计算器 ${product} 返回 HTTP ${response.status}`);
  const payload = await response.json();
  const specs = Object.values(payload?.product || {}).flat().filter((item) => item && typeof item === 'object');
  if (!specs.length) throw new Error(`华为云价格计算器未返回 ${product} 规格`);
  return specs;
}

/** Public catalog tariffs. These are not an account-specific order quote. */
export async function lookupTemplateTariffs({ region, flavorId, systemDiskSize, billingMode, eipType = '5_bgp', diskType = 'GPSSD', fetchImpl = fetch } = {}) {
  if (!/^[a-z]{2}-[a-z]+-\d+$/.test(region || '') || !/^[\w.-]+$/.test(flavorId || '')
    || !Number.isInteger(Number(systemDiskSize)) || Number(systemDiskSize) <= 0) {
    throw new Error('价格查询缺少有效区域、ECS 规格或系统盘容量');
  }
  const mode = billingMode === 'postPaid' ? 'ondemand' : billingMode === 'prePaid' ? 'monthly' : null;
  if (!mode) throw new Error('价格查询不支持当前计费模式');
  if (eipType !== '5_bgp' || diskType !== 'GPSSD') throw new Error('当前模板的公网 IP 或系统盘类型未建立价格映射');
  const [ecs, evs, eip] = await Promise.all([
    productCatalog('ecs', region, fetchImpl), productCatalog('evs', region, fetchImpl), productCatalog('eip', region, fetchImpl)
  ]);
  const ecsSpec = ecs.find((spec) => spec.resourceSpecCode === `${flavorId}.linux`);
  const diskSpec = evs.find((spec) => spec.resourceSpecCode === diskType);
  const trafficSpec = eip.find((spec) => spec.resourceSpecCode === '12_bgp');
  const ecsPlan = findPlan(ecsSpec, mode, mode === 'ondemand' ? 'duration' : null, mode === 'ondemand' ? 4 : null);
  const diskPlan = findPlan(diskSpec, mode, mode === 'ondemand' ? 'duration' : null, mode === 'ondemand' ? 4 : null);
  const trafficPlan = findPlan(trafficSpec, 'ondemand', 'upflow', 10);
  if (!ecsPlan || !diskPlan || !trafficPlan) {
    throw new Error('价格计算器未返回当前 ECS、系统盘或出云流量的完整单位价格');
  }
  const diskSize = Number(systemDiskSize);
  const ecsPrice = Number(ecsPlan.amount);
  const diskPrice = Number(diskPlan.amount) * diskSize;
  const total = ecsPrice + diskPrice;
  return {
    source: 'huawei-public-calculator', currency: 'CNY', region, billingMode,
    period: mode === 'ondemand' ? 'hour' : 'month',
    resource: { total, ecs: ecsPrice, systemDisk: diskPrice, systemDiskSize: diskSize },
    traffic: { perGb: Number(trafficPlan.amount), direction: 'outbound', eipType },
    note: '华为云公开价参考；实际成交价、优惠、EIP 其他费用及账单以华为云订单为准。出云流量按实际用量另计。',
    fetchedAt: new Date().toISOString()
  };
}
