// A quote can contain a monthly estimate even when the selected ECS is
// postpaid. Never turn that estimate into an hourly tariff by dividing by a
// nominal number of hours: actual usage and discounts are not linear.
const money = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
};

const priceText = (value) => {
  const number = money(value);
  if (number === null) return null;
  const digits = Math.abs(number * 100 - Math.round(number * 100)) < 1e-7 ? 2
    : Math.abs(number * 1000 - Math.round(number * 1000)) < 1e-7 ? 3 : 4;
  return `¥${number.toFixed(digits)}`;
};

export function billingPeriod(mode) {
  if (['postPaid', 'ondemand', 'onDemand', '按需计费', '按需'].includes(mode)) return 'hour';
  if (['prePaid', 'monthly', '包年包月', '包月计费', '包月'].includes(mode)) return 'month';
  return null;
}

const explicitResourcePrice = (quote, period) => {
  if (!quote) return null;
  if (period === 'hour') {
    const direct = money(quote.totalHourly ?? quote.hourly);
    if (direct !== null) return direct;
    if (['hour', 'hourly', '小时'].includes(quote.period) || /(?:元\s*\/\s*小时|元\/h)/.test(quote.unit || '')) return money(quote.total);
  }
  if (period === 'month') {
    const direct = money(quote.totalMonthly ?? quote.monthly);
    if (direct !== null) return direct;
    if (['month', 'monthly', '月'].includes(quote.period) || /(?:元\s*\/\s*月|元\s*\/\s*1个月)/.test(quote.unit || '')) return money(quote.total);
  }
  return null;
};

const explicitTrafficPrice = (traffic, quote) => {
  const source = traffic || quote?.traffic;
  if (!source) return null;
  const direct = money(source.perGb ?? source.pricePerGB);
  if (direct !== null) return direct;
  if (['GB', 'gb', '元/GB', 'CNY/GB'].includes(source.unit)) return money(source.unitPrice ?? source.amount);
  return null;
};

/** Display prices only when their original billing units are known. */
export function presentQuote({ billingMode, quote, traffic } = {}) {
  const period = billingPeriod(billingMode);
  const amount = explicitResourcePrice(quote, period);
  const perGb = explicitTrafficPrice(traffic, quote);
  const monthlyReference = period === 'hour' ? money(quote?.totalMonthly ?? quote?.monthly) : null;
  const resource = amount === null ? null : `${priceText(amount)} /${period === 'hour' ? '小时' : '月'}`;
  const trafficText = perGb === null ? null : `${priceText(perGb)} /GB`;
  return {
    period,
    resource,
    traffic: trafficText,
    summary: `${resource || (period === 'hour' ? '小时资源单价待查询' : '月度资源价格待查询')} + ${trafficText || '流量单价待查询'}`,
    monthlyReference: monthlyReference === null ? null : `${priceText(monthlyReference)} /月（参考估算，非小时单价）`,
    complete: !!period && amount !== null && perGb !== null,
    missing: [...(amount === null ? ['resource-unit-price'] : []), ...(perGb === null ? ['traffic-unit-price'] : [])]
  };
}
