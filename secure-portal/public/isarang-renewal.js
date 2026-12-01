(() => {
  'use strict';

  function estimateInitials(ctx, estimateDays = 30, overrides = {}) {
    estimateDays = Number(estimateDays);
    if (![30, 90].includes(estimateDays)) throw Error('추정 기준은 30일 또는 90일이어야 합니다.');

    const totalKeys = new Set();
    const days = new Set();
    for (const row of ctx.outpatientRecords || []) {
      if (!row.id || !row.date) continue;
      totalKeys.add(row.id + '|' + row.date);
      days.add(row.date);
    }
    const matched = new Map();
    for (const event of ctx.allInitialEvents || []) {
      const key = event.id + '|' + event.date;
      if (totalKeys.has(key) && !matched.has(key)) matched.set(key, event);
    }

    const dailyAverage = days.size ? matched.size / days.size : 0;
    const chartDistance = dailyAverage * estimateDays;
    const maxByDate = new Map();
    const chartNumber = id => {
      const chart = String(id ?? '').trim().replace(/\.0$/, '');
      return /^\d+$/.test(chart) && Number.isSafeInteger(Number(chart)) ? Number(chart) : NaN;
    };
    for (const event of matched.values()) {
      const number = chartNumber(event.id);
      if (Number.isFinite(number)) maxByDate.set(event.date, Math.max(maxByDate.get(event.date) ?? 0, number));
    }

    let nonNumeric = 0, estimatedNinety = 0, manualCount = 0;
    const events = [...matched.values()].map(event => {
      const number = chartNumber(event.id);
      if (!Number.isFinite(number)) nonNumeric++;
      const estimate = Number.isFinite(number) && number <= maxByDate.get(event.date) - chartDistance ? '90초진' : '초진';
      if (estimate === '90초진') estimatedNinety++;
      const override = overrides[event.id + '__' + event.date];
      const manual = ['초진', '90초진', '재진'].includes(override);
      if (manual) manualCount++;
      return {...event, finalClass: manual ? override : estimate};
    }).filter(event => event.finalClass === '초진' || event.finalClass === '90초진');

    return {events, estimateDays, dailyAverage, chartDistance, clinicDays: days.size, initialCount: matched.size, nonNumeric, estimatedNinety, manualCount};
  }

  window.JinsulIsarangRenewal = {estimateInitials};
})();
