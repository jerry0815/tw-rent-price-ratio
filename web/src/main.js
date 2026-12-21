import './style.css';

const TRACK_LABELS = {
  all_lvr: '全體實價租賃',
  market_only: '一般市場（排除社宅）',
  social_housing: '社宅包租代管',
  moi_subsidy: '內政部租金補貼統計',
};

const CONF_LABELS = {
  high: '高信賴',
  medium: '中信賴',
  low: '樣本少',
};

const DEFAULT_COMPARE_IDS = [
  '臺北市_大安區',
  '新竹縣_竹北市',
  '臺中市_西屯區',
  '高雄市_左營區',
];

const state = {
  data: null,
  mapSvg: null,
  track: 'all_lvr',
  metric: 'gross_yield_pct', // 'gross_yield_pct' | 'price_to_rent_years'
  region: 'all',
  btype: 'all',
  age: 'all',
  confidence: 'high',
  selectedCity: null,
  search: '',
  sort: 'yield_desc',
  compareIds: [...DEFAULT_COMPARE_IDS],
};

function fmtWan(ntd) {
  return (ntd / 10000).toFixed(1);
}

function fmtInt(n) {
  return Number(n).toLocaleString('zh-TW');
}

function getMetricsForItem(item) {
  const { track, btype, age } = state;
  if (btype !== 'all') {
    return item.by_btype?.[btype]?.[track] || null;
  }
  if (age !== 'all') {
    return item.by_age?.[age]?.[track] || null;
  }
  return item.tracks?.[track] || null;
}

function passesConfidence(m) {
  if (!m) return false;
  if (state.confidence === 'high') return m.confidence === 'high';
  if (state.confidence === 'medium') return m.confidence === 'high' || m.confidence === 'medium';
  return true;
}

/**
 * Cartographic diverging scale:
 * Higher yield (or lower P/R years) -> deep jade teal (#0f766e)
 * Mid (~2.4%..3.2%) -> warm sand/amber (#d9a441)
 * Lower yield (or higher P/R years) -> muted terracotta (#c2410c)
 */
function yieldToColor(yieldPct) {
  if (yieldPct == null || Number.isNaN(yieldPct)) return '#e5e2db';
  const t = Math.max(0, Math.min(1, (yieldPct - 1.6) / 2.6));
  const stops = [
    [194, 65, 12],   // 1.6% terracotta
    [224, 145, 58],  // 2.25% warm ochre
    [217, 198, 132], // 2.9% sand
    [79, 168, 152],  // 3.55% seafoam teal
    [15, 118, 110],  // 4.2%+ deep jade
  ];
  const scaled = t * (stops.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(stops.length - 1, lo + 1);
  const f = scaled - lo;
  const r = Math.round(stops[lo][0] + (stops[hi][0] - stops[lo][0]) * f);
  const g = Math.round(stops[lo][1] + (stops[hi][1] - stops[lo][1]) * f);
  const b = Math.round(stops[lo][2] + (stops[hi][2] - stops[lo][2]) * f);
  return `rgb(${r}, ${g}, ${b})`;
}

function yieldBadgeStyle(yieldPct) {
  if (yieldPct >= 3.2) return 'background:#e6f4f2;color:#0f766e;';
  if (yieldPct >= 2.3) return 'background:#fef3c7;color:#92400e;';
  return 'background:#ffedd5;color:#9a3412;';
}

function getFilteredDistricts() {
  const { data, region, selectedCity, search } = state;
  const q = search.trim().toLowerCase();
  const list = [];
  for (const d of data.districts) {
    if (region !== 'all' && d.region !== region) continue;
    if (selectedCity && d.city !== selectedCity) continue;
    if (q && !(d.city + d.district).toLowerCase().includes(q)) continue;
    const m = getMetricsForItem(d);
    if (!passesConfidence(m)) continue;
    list.push({ ...d, m });
  }
  const sortFns = {
    yield_desc: (a, b) => b.m.gross_yield_pct - a.m.gross_yield_pct,
    yield_asc: (a, b) => a.m.gross_yield_pct - b.m.gross_yield_pct,
    sale_desc: (a, b) => b.m.sale_unit_median - a.m.sale_unit_median,
    sale_asc: (a, b) => a.m.sale_unit_median - b.m.sale_unit_median,
    rent_desc: (a, b) => b.m.rent_unit_median - a.m.rent_unit_median,
    samples_desc: (a, b) => (b.m.sale_count + b.m.rent_count) - (a.m.sale_count + a.m.rent_count),
  };
  list.sort(sortFns[state.sort] || sortFns.yield_desc);
  return list;
}

function medianOf(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function renderHeaderMeta() {
  const meta = state.data.metadata;
  document.getElementById('meta-seasons').textContent = `涵蓋期別：${meta.seasons.join(' / ')}`;
  document.getElementById('meta-samples').textContent =
    `有效住宅樣本：買賣 ${fmtInt(meta.clean_sale_rows)} 筆・租賃 ${fmtInt(meta.clean_rent_rows)} 筆`;
}

function renderKpis(filteredDistricts) {
  let summaryMetrics = null;
  let scopeLabel = '全台灣';

  if (state.selectedCity) {
    const county = state.data.counties.find((c) => c.city === state.selectedCity);
    summaryMetrics = county ? getMetricsForItem(county) : null;
    scopeLabel = state.selectedCity;
  } else if (state.region === 'all' && state.btype === 'all' && state.age === 'all') {
    summaryMetrics = state.data.national.tracks[state.track];
  } else if (filteredDistricts.length > 0) {
    const medSale = medianOf(filteredDistricts.map((d) => d.m.sale_unit_median));
    const medRent = medianOf(filteredDistricts.map((d) => d.m.rent_unit_median));
    const y = (medRent * 12 / medSale) * 100;
    summaryMetrics = {
      gross_yield_pct: Number(y.toFixed(2)),
      price_to_rent_years: Number((medSale / (medRent * 12)).toFixed(1)),
      sale_unit_median: Math.round(medSale),
      rent_unit_median: Math.round(medRent),
      sale_count: filteredDistricts.reduce((s, d) => s + d.m.sale_count, 0),
      rent_count: filteredDistricts.reduce((s, d) => s + d.m.rent_count, 0),
    };
    scopeLabel = state.region === 'all' ? '已篩選行政區' : `${state.region}地區`;
  }

  const elYield = document.getElementById('kpi-yield');
  const elPr = document.getElementById('kpi-pr');
  const elSale = document.getElementById('kpi-sale');
  const elRent = document.getElementById('kpi-rent');

  if (!summaryMetrics) {
    elYield.textContent = '--';
    elPr.textContent = '--';
    elSale.textContent = '--';
    elRent.textContent = '--';
    return;
  }

  elYield.textContent = `${summaryMetrics.gross_yield_pct.toFixed(2)}%`;
  elPr.textContent = `${summaryMetrics.price_to_rent_years.toFixed(1)} 年`;
  elSale.textContent = `${fmtWan(summaryMetrics.sale_unit_median)} 萬/坪`;
  elRent.textContent = `${fmtInt(summaryMetrics.rent_unit_median)} 元/坪`;

  const subTag = `${scopeLabel}・${TRACK_LABELS[state.track]}`;
  document.getElementById('kpi-yield-sub').textContent = subTag;
  document.getElementById('kpi-pr-sub').textContent = `相當於租金回本約 ${Math.round(summaryMetrics.price_to_rent_years)} 年`;
  document.getElementById('kpi-sale-sub').textContent = `有效買賣 ${fmtInt(summaryMetrics.sale_count)} 筆`;
  document.getElementById('kpi-rent-sub').textContent = `有效租賃 ${fmtInt(summaryMetrics.rent_count)} 筆`;

  // Active city banner
  const banner = document.getElementById('active-city-banner');
  if (state.selectedCity) {
    banner.classList.remove('hidden');
    document.getElementById('active-city-name').textContent = state.selectedCity;
    document.getElementById('active-city-stats').textContent =
      `投報率 ${summaryMetrics.gross_yield_pct.toFixed(2)}%｜房價 ${fmtWan(summaryMetrics.sale_unit_median)} 萬/坪｜租金 ${fmtInt(summaryMetrics.rent_unit_median)} 元/坪`;
  } else {
    banner.classList.add('hidden');
  }
}

function renderMap() {
  const svg = document.getElementById('taiwan-map');
  const tooltip = document.getElementById('map-tooltip');
  const legend = document.getElementById('map-legend');
  const countyLookup = new Map(state.data.counties.map((c) => [c.city, c]));

  legend.innerHTML =
    state.metric === 'gross_yield_pct'
      ? `<span>1.6%</span><span class="legend-bar" style="background:linear-gradient(90deg,#c2410c,#e0913a,#d9c684,#4fa898,#0f766e)"></span><span>4.2%+</span>`
      : `<span>62年</span><span class="legend-bar" style="background:linear-gradient(90deg,#c2410c,#e0913a,#d9c684,#4fa898,#0f766e)"></span><span>24年</span>`;

  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  // Offshore inset frames
  for (const box of state.mapSvg.insets) {
    const rect = document.createElementNS(ns, 'rect');
    rect.setAttribute('x', box.x);
    rect.setAttribute('y', box.y);
    rect.setAttribute('width', box.w);
    rect.setAttribute('height', box.h);
    rect.setAttribute('rx', '6');
    rect.setAttribute('class', 'inset-box');
    svg.appendChild(rect);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', box.x + 6);
    lbl.setAttribute('y', box.y + 14);
    lbl.setAttribute('class', 'inset-label');
    lbl.textContent = box.label;
    svg.appendChild(lbl);
  }

  for (const shape of state.mapSvg.counties) {
    const county = countyLookup.get(shape.city);
    const m = county ? getMetricsForItem(county) : null;
    const regionMatch = state.region === 'all' || county?.region === state.region;

    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', shape.d);
    path.setAttribute('fill', m ? yieldToColor(m.gross_yield_pct) : '#e5e2db');
    let cls = 'county-shape';
    if (state.selectedCity === shape.city) cls += ' selected';
    else if (!regionMatch || (state.selectedCity && state.selectedCity !== shape.city)) cls += ' dimmed';
    path.setAttribute('class', cls);
    path.dataset.city = shape.city;

    path.addEventListener('mousemove', (ev) => {
      const rect = svg.parentElement.getBoundingClientRect();
      tooltip.classList.remove('hidden');
      tooltip.innerHTML = m
        ? `<div class="tooltip-title">${shape.city}（${county.region}）</div>
           <div class="tooltip-row"><span>毛租金投報率</span><strong class="mono">${m.gross_yield_pct.toFixed(2)}%</strong></div>
           <div class="tooltip-row"><span>房價租金比</span><strong class="mono">${m.price_to_rent_years.toFixed(1)} 年</strong></div>
           <div class="tooltip-row"><span>買賣中位數</span><strong class="mono">${fmtWan(m.sale_unit_median)} 萬/坪</strong></div>
           <div class="tooltip-row"><span>月租金中位數</span><strong class="mono">${fmtInt(m.rent_unit_median)} 元/坪</strong></div>
           <div class="tooltip-row"><span>有效樣本</span><strong class="mono">${fmtInt(m.sale_count)} / ${fmtInt(m.rent_count)}</strong></div>`
        : `<div class="tooltip-title">${shape.city}</div><div>此篩選條件下樣本不足</div>`;

      const left = Math.min(rect.width - 205, Math.max(8, ev.clientX - rect.left + 14));
      const top = Math.min(rect.height - 135, Math.max(8, ev.clientY - rect.top - 12));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });

    path.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    path.addEventListener('click', () => {
      state.selectedCity = state.selectedCity === shape.city ? null : shape.city;
      renderAll();
    });

    svg.appendChild(path);
  }
}

function renderScatter(filteredDistricts) {
  const svg = document.getElementById('scatter-svg');
  const tooltip = document.getElementById('scatter-tooltip');
  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  const W = 640;
  const H = 330;
  const pad = { top: 20, right: 24, bottom: 42, left: 56 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  if (!filteredDistricts.length) {
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', W / 2);
    t.setAttribute('y', H / 2);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('fill', '#787f89');
    t.textContent = '目前篩選條件無符合之行政區，請放寬信賴度或屋型篩選';
    svg.appendChild(t);
    return;
  }

  const maxSaleWan = Math.max(50, Math.ceil(Math.max(...filteredDistricts.map((d) => d.m.sale_unit_median / 10000)) / 10) * 10);
  const maxRent = Math.max(1200, Math.ceil(Math.max(...filteredDistricts.map((d) => d.m.rent_unit_median)) / 200) * 200);

  const sx = (saleWan) => pad.left + (saleWan / maxSaleWan) * plotW;
  const sy = (rent) => pad.top + plotH - (rent / maxRent) * plotH;

  // Background grid
  const xTicks = 5;
  for (let i = 0; i <= xTicks; i++) {
    const val = (maxSaleWan / xTicks) * i;
    const x = sx(val);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', x);
    line.setAttribute('x2', x);
    line.setAttribute('y1', pad.top);
    line.setAttribute('y2', pad.top + plotH);
    line.setAttribute('stroke', '#edeae2');
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', x);
    lbl.setAttribute('y', H - 18);
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('font-size', '11');
    lbl.setAttribute('fill', '#787f89');
    lbl.textContent = `${Math.round(val)}萬`;
    svg.appendChild(lbl);
  }

  const yTicks = 4;
  for (let i = 0; i <= yTicks; i++) {
    const val = (maxRent / yTicks) * i;
    const y = sy(val);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', pad.left + plotW);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#edeae2');
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', pad.left - 8);
    lbl.setAttribute('y', y + 4);
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('font-size', '11');
    lbl.setAttribute('fill', '#787f89');
    lbl.textContent = `${Math.round(val)}`;
    svg.appendChild(lbl);
  }

  // Iso-yield reference lines: rent = (yield% / 100) * saleWan * 10000 / 12
  for (const yPct of [2, 3, 4, 5]) {
    const rentAtMaxX = (yPct / 100) * maxSaleWan * 10000 / 12;
    let endSaleWan = maxSaleWan;
    let endRent = rentAtMaxX;
    if (endRent > maxRent) {
      endRent = maxRent;
      endSaleWan = (maxRent * 12) / (yPct * 100);
    }
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', sx(0));
    line.setAttribute('y1', sy(0));
    line.setAttribute('x2', sx(endSaleWan));
    line.setAttribute('y2', sy(endRent));
    line.setAttribute('stroke', '#b7b0a3');
    line.setAttribute('stroke-dasharray', '4 4');
    line.setAttribute('stroke-width', '1');
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', Math.min(pad.left + plotW - 4, sx(endSaleWan) - 4));
    lbl.setAttribute('y', Math.max(pad.top + 12, sy(endRent) + 12));
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('font-size', '10.5');
    lbl.setAttribute('font-weight', '600');
    lbl.setAttribute('fill', '#787f89');
    lbl.textContent = `${yPct}%`;
    svg.appendChild(lbl);
  }

  // Axis titles
  const xTitle = document.createElementNS(ns, 'text');
  xTitle.setAttribute('x', pad.left + plotW / 2);
  xTitle.setAttribute('y', H - 2);
  xTitle.setAttribute('text-anchor', 'middle');
  xTitle.setAttribute('font-size', '11.5');
  xTitle.setAttribute('fill', '#535962');
  xTitle.textContent = '買賣單價中位數（萬元 / 坪，已拆算車位）';
  svg.appendChild(xTitle);

  const yTitle = document.createElementNS(ns, 'text');
  yTitle.setAttribute('x', 14);
  yTitle.setAttribute('y', pad.top + plotH / 2);
  yTitle.setAttribute('text-anchor', 'middle');
  yTitle.setAttribute('font-size', '11.5');
  yTitle.setAttribute('fill', '#535962');
  yTitle.setAttribute('transform', `rotate(-90 14 ${pad.top + plotH / 2})`);
  yTitle.textContent = '月租金單價（元 / 坪）';
  svg.appendChild(yTitle);

  // Dots
  for (const d of filteredDistricts) {
    const cx = sx(d.m.sale_unit_median / 10000);
    const cy = sy(d.m.rent_unit_median);
    const isCompared = state.compareIds.includes(d.id);
    const radius = isCompared ? 6.5 : Math.min(6, Math.max(3.2, Math.sqrt(d.m.rent_count) * 0.16));

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    dot.setAttribute('r', radius);
    dot.setAttribute('fill', yieldToColor(d.m.gross_yield_pct));
    dot.setAttribute('fill-opacity', isCompared ? '0.98' : '0.82');
    dot.setAttribute('stroke', isCompared ? '#17191c' : '#ffffff');
    dot.setAttribute('stroke-width', isCompared ? '2' : '1');
    dot.setAttribute('class', 'scatter-dot');

    dot.addEventListener('mousemove', (ev) => {
      const rect = svg.parentElement.getBoundingClientRect();
      tooltip.classList.remove('hidden');
      tooltip.innerHTML = `
        <div class="tooltip-title">${d.city} ${d.district}</div>
        <div class="tooltip-row"><span>毛租金投報率</span><strong class="mono">${d.m.gross_yield_pct.toFixed(2)}%</strong></div>
        <div class="tooltip-row"><span>房價租金比</span><strong class="mono">${d.m.price_to_rent_years.toFixed(1)} 年</strong></div>
        <div class="tooltip-row"><span>買賣中位數</span><strong class="mono">${fmtWan(d.m.sale_unit_median)} 萬/坪</strong></div>
        <div class="tooltip-row"><span>租金中位數</span><strong class="mono">${fmtInt(d.m.rent_unit_median)} 元/坪</strong></div>
        <div style="margin-top:4px;font-size:11px;color:#94a3b8;">點擊可加入/移除地區 PK 比較</div>`;
      const left = Math.min(rect.width - 205, Math.max(8, ev.clientX - rect.left + 12));
      const top = Math.min(rect.height - 135, Math.max(8, ev.clientY - rect.top - 12));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });
    dot.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    dot.addEventListener('click', () => toggleCompare(d.id));

    svg.appendChild(dot);

    if (isCompared) {
      const tag = document.createElementNS(ns, 'text');
      tag.setAttribute('x', cx + 8);
      tag.setAttribute('y', cy + 4);
      tag.setAttribute('font-size', '11');
      tag.setAttribute('font-weight', '700');
      tag.setAttribute('fill', '#17191c');
      tag.textContent = d.district;
      svg.appendChild(tag);
    }
  }
}

function renderTrend() {
  const svg = document.getElementById('trend-svg');
  const title = document.getElementById('trend-title');
  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  let trend = state.data.national.trend;
  let scopeName = '全台灣';
  if (state.selectedCity) {
    const c = state.data.counties.find((x) => x.city === state.selectedCity);
    if (c && c.trend && c.trend.length) {
      trend = c.trend;
      scopeName = state.selectedCity;
    }
  }
  title.textContent = `近四季毛租金投報率走勢（${scopeName}）`;

  if (!trend || trend.length < 2) {
    return;
  }

  const W = 640;
  const H = 175;
  const pad = { top: 20, right: 34, bottom: 32, left: 48 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = [];
  for (const pt of trend) {
    if (pt.yield_all != null) vals.push(pt.yield_all);
    if (pt.yield_market != null) vals.push(pt.yield_market);
  }
  const minY = Math.max(0, Math.floor((Math.min(...vals) - 0.3) * 2) / 2);
  const maxY = Math.ceil((Math.max(...vals) + 0.3) * 2) / 2;

  const sx = (idx) => pad.left + (idx / (trend.length - 1)) * plotW;
  const sy = (v) => pad.top + plotH - ((v - minY) / Math.max(0.5, maxY - minY)) * plotH;

  // Horizontal guides
  for (let i = 0; i <= 3; i++) {
    const val = minY + ((maxY - minY) / 3) * i;
    const y = sy(val);
    const line = document.createElementNS(ns, 'line');
    line.setAttribute('x1', pad.left);
    line.setAttribute('x2', pad.left + plotW);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#edeae2');
    svg.appendChild(line);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', pad.left - 8);
    lbl.setAttribute('y', y + 4);
    lbl.setAttribute('text-anchor', 'end');
    lbl.setAttribute('font-size', '11');
    lbl.setAttribute('fill', '#787f89');
    lbl.textContent = `${val.toFixed(1)}%`;
    svg.appendChild(lbl);
  }

  const drawSeries = (key, color, dyLabel) => {
    const pts = trend
      .map((pt, idx) => (pt[key] != null ? { x: sx(idx), y: sy(pt[key]), v: pt[key], s: pt.season } : null))
      .filter(Boolean);
    if (pts.length < 2) return;

    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', color);
    poly.setAttribute('stroke-width', '2.4');
    poly.setAttribute('points', pts.map((p) => `${p.x},${p.y}`).join(' '));
    svg.appendChild(poly);

    for (const p of pts) {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', p.x);
      c.setAttribute('cy', p.y);
      c.setAttribute('r', '4');
      c.setAttribute('fill', '#ffffff');
      c.setAttribute('stroke', color);
      c.setAttribute('stroke-width', '2.2');
      svg.appendChild(c);

      const lbl = document.createElementNS(ns, 'text');
      lbl.setAttribute('x', p.x);
      lbl.setAttribute('y', p.y + dyLabel);
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('font-size', '11');
      lbl.setAttribute('font-weight', '600');
      lbl.setAttribute('fill', color);
      lbl.textContent = `${p.v.toFixed(2)}%`;
      svg.appendChild(lbl);
    }
  };

  drawSeries('yield_market', '#b45309', -9);
  drawSeries('yield_all', '#0f766e', 16);

  trend.forEach((pt, idx) => {
    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', sx(idx));
    lbl.setAttribute('y', H - 8);
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('font-size', '11.5');
    lbl.setAttribute('fill', '#535962');
    lbl.textContent = pt.season;
    svg.appendChild(lbl);
  });
}

function renderCountyBars() {
  const container = document.getElementById('county-bars');
  const rows = state.data.counties
    .filter((c) => state.region === 'all' || c.region === state.region)
    .map((c) => ({ ...c, m: getMetricsForItem(c) }))
    .filter((c) => c.m);

  rows.sort((a, b) =>
    state.metric === 'gross_yield_pct'
      ? b.m.gross_yield_pct - a.m.gross_yield_pct
      : a.m.price_to_rent_years - b.m.price_to_rent_years
  );

  const maxVal = Math.max(
    1,
    ...rows.map((r) => (state.metric === 'gross_yield_pct' ? r.m.gross_yield_pct : r.m.price_to_rent_years))
  );

  container.innerHTML = rows
    .map((r) => {
      const primaryVal = state.metric === 'gross_yield_pct' ? r.m.gross_yield_pct : r.m.price_to_rent_years;
      const pct = Math.min(100, (primaryVal / maxVal) * 100);
      const selectedCls = state.selectedCity === r.city ? 'selected' : '';
      const displayMain =
        state.metric === 'gross_yield_pct'
          ? `${r.m.gross_yield_pct.toFixed(2)}%`
          : `${r.m.price_to_rent_years.toFixed(1)}年`;
      return `
        <div class="bar-row ${selectedCls}" data-city="${r.city}">
          <span class="bar-city">${r.city}</span>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${yieldToColor(r.m.gross_yield_pct)};"></div>
          </div>
          <span class="bar-val mono">${displayMain}</span>
          <span class="bar-sub mono">${fmtWan(r.m.sale_unit_median)}萬/${fmtInt(r.m.rent_unit_median)}</span>
        </div>`;
    })
    .join('');

  container.querySelectorAll('.bar-row').forEach((el) => {
    el.addEventListener('click', () => {
      const city = el.dataset.city;
      state.selectedCity = state.selectedCity === city ? null : city;
      renderAll();
    });
  });
}

function toggleCompare(id) {
  const idx = state.compareIds.indexOf(id);
  if (idx >= 0) {
    state.compareIds.splice(idx, 1);
  } else {
    if (state.compareIds.length >= 4) state.compareIds.shift();
    state.compareIds.push(id);
  }
  renderAll();
}

function renderCompareCards() {
  const box = document.getElementById('compare-cards');
  const lookup = new Map(state.data.districts.map((d) => [d.id, d]));

  if (!state.compareIds.length) {
    box.innerHTML = `<div style="grid-column:1/-1;color:var(--ink-muted);padding:16px;text-align:center;">請於散佈圖或下方表格點擊「+ 比較」加入最多 4 個行政區並列比較。</div>`;
  } else {
    box.innerHTML = state.compareIds
      .map((id) => {
        const d = lookup.get(id);
        if (!d) return '';
        const m = getMetricsForItem(d) || d.tracks.all_lvr;
        if (!m) return '';
        const est30PriceWan = ((m.sale_unit_median * 30) / 10000).toFixed(0);
        const est30Rent = fmtInt(m.rent_unit_median * 30);
        const mkt = d.tracks.market_only;
        return `
          <div class="compare-card">
            <div class="compare-head">
              <span class="compare-name">${d.city} ${d.district}</span>
              <button type="button" class="compare-remove" data-remove="${id}" title="移除">✕</button>
            </div>
            <div class="compare-metric-main">
              <span class="compare-yield mono">${m.gross_yield_pct.toFixed(2)}%</span>
              <span class="compare-pr mono">${m.price_to_rent_years.toFixed(1)} 年回本</span>
            </div>
            <div class="compare-kv">
              <div><span>買賣單價</span><strong>${fmtWan(m.sale_unit_median)} 萬/坪</strong></div>
              <div><span>月租金單價</span><strong>${fmtInt(m.rent_unit_median)} 元/坪</strong></div>
              <div><span>試算 30 坪總價</span><strong>${est30PriceWan} 萬</strong></div>
              <div><span>試算 30 坪月租</span><strong>$${est30Rent}</strong></div>
              <div><span>市場投報(排社宅)</span><strong>${mkt ? mkt.gross_yield_pct.toFixed(2) + '%' : 'N/A'}</strong></div>
              <div><span>樣本(買/租)</span><strong>${m.sale_count}/${m.rent_count}</strong></div>
            </div>
          </div>`;
      })
      .join('');

    box.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => toggleCompare(btn.dataset.remove));
    });
  }

  // MOI 115H1 benchmark box
  const bench = state.data.metadata.moi_115h1_benchmarks;
  const benchBox = document.getElementById('moi-benchmark-box');
  benchBox.innerHTML = `
    <h3>內政部租金補貼統計基準對照（${bench.period}）</h3>
    <div>全國不分類月租總價中位數 <strong>$${fmtInt(bench.national_total_rent_median)}</strong>；官方 115 年上半年首度發布之獨立套房單價最高前三區：</div>
    <div class="moi-benchmark-chips">
      <span class="bench-chip">大安區 2,175 元/坪</span>
      <span class="bench-chip">內湖區 2,070 元/坪</span>
      <span class="bench-chip">松山區 2,013 元/坪</span>
      <span class="bench-chip">北市整戶中位 $21,000</span>
      <span class="bench-chip">新北整戶中位 $18,000</span>
    </div>`;
}

function openDetailModal(d) {
  const modal = document.getElementById('detail-modal');
  document.getElementById('detail-region').textContent = `${d.region}地區・${d.city}`;
  document.getElementById('detail-title').textContent = `${d.city} ${d.district}`;

  const tracksHtml = ['all_lvr', 'market_only', 'social_housing', 'moi_subsidy']
    .map((tr) => {
      const m = d.tracks[tr];
      if (!m) return '';
      return `
        <div class="detail-stat">
          <span>${TRACK_LABELS[tr]}</span>
          <strong class="mono" style="color:var(--accent)">${m.gross_yield_pct.toFixed(2)}% / ${m.price_to_rent_years.toFixed(1)}年</strong>
          <span class="mono">租 ${fmtInt(m.rent_unit_median)} 元/坪 (Q25 ${fmtInt(m.rent_unit_q25)}–Q75 ${fmtInt(m.rent_unit_q75)})</span>
          <span class="mono">樣本：買 ${m.sale_count} / 租 ${m.rent_count}</span>
        </div>`;
    })
    .filter(Boolean)
    .join('');

  const mCur = getMetricsForItem(d) || d.tracks.all_lvr;
  const btypeRows = Object.entries(d.by_btype || {})
    .map(([bt, trMap]) => {
      const m = trMap[state.track] || trMap.all_lvr;
      if (!m) return '';
      return `<tr>
        <td>${bt}</td>
        <td class="num mono">${m.gross_yield_pct.toFixed(2)}%</td>
        <td class="num mono">${m.price_to_rent_years.toFixed(1)} 年</td>
        <td class="num mono">${fmtWan(m.sale_unit_median)} 萬/坪</td>
        <td class="num mono">${fmtInt(m.rent_unit_median)} 元/坪</td>
        <td class="num mono">${m.sale_count} / ${m.rent_count}</td>
      </tr>`;
    })
    .filter(Boolean)
    .join('');

  const ageRows = Object.entries(d.by_age || {})
    .map(([ag, trMap]) => {
      const m = trMap[state.track] || trMap.all_lvr;
      if (!m) return '';
      return `<tr>
        <td>${ag}</td>
        <td class="num mono">${m.gross_yield_pct.toFixed(2)}%</td>
        <td class="num mono">${m.price_to_rent_years.toFixed(1)} 年</td>
        <td class="num mono">${fmtWan(m.sale_unit_median)} 萬/坪</td>
        <td class="num mono">${fmtInt(m.rent_unit_median)} 元/坪</td>
        <td class="num mono">${m.sale_count} / ${m.rent_count}</td>
      </tr>`;
    })
    .filter(Boolean)
    .join('');

  document.getElementById('detail-body').innerHTML = `
    <div class="detail-section">
      <h4>買賣單價四分位數（每坪純住宅）</h4>
      <div class="detail-grid-3">
        <div class="detail-stat"><span>25 分位 (Q25)</span><strong class="mono">${fmtWan(mCur.sale_unit_q25)} 萬/坪</strong></div>
        <div class="detail-stat"><span>中位數 (Median)</span><strong class="mono">${fmtWan(mCur.sale_unit_median)} 萬/坪</strong></div>
        <div class="detail-stat"><span>75 分位 (Q75)</span><strong class="mono">${fmtWan(mCur.sale_unit_q75)} 萬/坪</strong></div>
      </div>
    </div>
    <div class="detail-section">
      <h4>多軌租金口徑對照</h4>
      <div class="detail-grid-3">${tracksHtml}</div>
    </div>
    ${btypeRows ? `
    <div class="detail-section">
      <h4>依建物型態拆解（${TRACK_LABELS[state.track]}）</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>建物型態</th><th class="num">投報率</th><th class="num">回本年數</th><th class="num">房價單價</th><th class="num">租金單價</th><th class="num">樣本(買/租)</th></tr></thead>
          <tbody>${btypeRows}</tbody>
        </table>
      </div>
    </div>` : ''}
    ${ageRows ? `
    <div class="detail-section">
      <h4>依屋齡拆解（${TRACK_LABELS[state.track]}）</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>屋齡分組</th><th class="num">投報率</th><th class="num">回本年數</th><th class="num">房價單價</th><th class="num">租金單價</th><th class="num">樣本(買/租)</th></tr></thead>
          <tbody>${ageRows}</tbody>
        </table>
      </div>
    </div>` : ''}`;

  modal.classList.remove('hidden');
}

function renderTable(filteredDistricts) {
  const tbody = document.getElementById('district-tbody');
  document.getElementById('table-count').textContent = `${filteredDistricts.length} 區`;

  if (!filteredDistricts.length) {
    tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;padding:28px;color:var(--ink-muted);">查無符合篩選條件的行政區，請調整搜尋字詞或放寬樣本信賴度。</td></tr>`;
    return;
  }

  tbody.innerHTML = filteredDistricts
    .map((d, idx) => {
      const m = d.m;
      const inCompare = state.compareIds.includes(d.id);
      return `
        <tr data-id="${d.id}">
          <td class="mono">${idx + 1}</td>
          <td><strong>${d.city}</strong> ${d.district}</td>
          <td class="num"><span class="yield-badge mono" style="${yieldBadgeStyle(m.gross_yield_pct)}">${m.gross_yield_pct.toFixed(2)}%</span></td>
          <td class="num mono">${m.price_to_rent_years.toFixed(1)} 年</td>
          <td class="num mono">${fmtWan(m.sale_unit_median)}</td>
          <td class="num mono">${fmtInt(m.rent_unit_median)}</td>
          <td class="num mono">${fmtInt(m.sale_count)} / ${fmtInt(m.rent_count)}</td>
          <td><span class="conf-pill conf-${m.confidence}">${CONF_LABELS[m.confidence]}</span></td>
          <td class="center"><button type="button" class="pk-btn ${inCompare ? 'in-compare' : ''}" data-pk="${d.id}">${inCompare ? '已加入' : '+ 比較'}</button></td>
        </tr>`;
    })
    .join('');

  const byId = new Map(filteredDistricts.map((d) => [d.id, d]));
  tbody.querySelectorAll('tr[data-id]').forEach((tr) => {
    tr.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-pk]')) return;
      const d = byId.get(tr.dataset.id);
      if (d) openDetailModal(d);
    });
  });

  tbody.querySelectorAll('[data-pk]').forEach((btn) => {
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      toggleCompare(btn.dataset.pk);
    });
  });
}

function exportFilteredCsv(filteredDistricts) {
  const headers = ['排名', '縣市', '行政區', '區域', '租金口徑', '毛租金投報率(%)', '房價租金比(年)', '買賣中位數(元/坪)', '租金中位數(元/坪/月)', '買賣樣本數', '租賃樣本數', '信賴度'];
  const lines = [headers.join(',')];
  filteredDistricts.forEach((d, idx) => {
    const m = d.m;
    lines.push([
      idx + 1,
      d.city,
      d.district,
      d.region,
      TRACK_LABELS[state.track],
      m.gross_yield_pct.toFixed(2),
      m.price_to_rent_years.toFixed(1),
      m.sale_unit_median,
      m.rent_unit_median,
      m.sale_count,
      m.rent_count,
      CONF_LABELS[m.confidence],
    ].join(','));
  });
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tw_rent_price_ratio_${state.track}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function renderAll() {
  const filtered = getFilteredDistricts();
  renderKpis(filtered);
  renderMap();
  renderScatter(filtered);
  renderTrend();
  renderCountyBars();
  renderCompareCards();
  renderTable(filtered);
}

function bindEvents() {
  document.querySelectorAll('#track-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#track-segmented .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.track = btn.dataset.track;
      renderAll();
    });
  });

  document.querySelectorAll('#metric-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#metric-segmented .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.metric = btn.dataset.metric;
      renderAll();
    });
  });

  document.getElementById('filter-region').addEventListener('change', (e) => {
    state.region = e.target.value;
    state.selectedCity = null;
    renderAll();
  });

  document.getElementById('filter-btype').addEventListener('change', (e) => {
    state.btype = e.target.value;
    if (state.btype !== 'all') {
      state.age = 'all';
      document.getElementById('filter-age').value = 'all';
    }
    renderAll();
  });

  document.getElementById('filter-age').addEventListener('change', (e) => {
    state.age = e.target.value;
    if (state.age !== 'all') {
      state.btype = 'all';
      document.getElementById('filter-btype').value = 'all';
    }
    renderAll();
  });

  document.getElementById('filter-confidence').addEventListener('change', (e) => {
    state.confidence = e.target.value;
    renderAll();
  });

  document.getElementById('clear-city-btn').addEventListener('click', () => {
    state.selectedCity = null;
    renderAll();
  });

  document.getElementById('district-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderAll();
  });

  document.getElementById('sort-select').addEventListener('change', (e) => {
    state.sort = e.target.value;
    renderAll();
  });

  document.getElementById('reset-compare-btn').addEventListener('click', () => {
    state.compareIds = [...DEFAULT_COMPARE_IDS];
    renderAll();
  });

  document.getElementById('export-csv-btn').addEventListener('click', () => {
    exportFilteredCsv(getFilteredDistricts());
  });

  const modal = document.getElementById('detail-modal');
  document.getElementById('close-modal-btn').addEventListener('click', () => modal.classList.add('hidden'));
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.add('hidden');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') modal.classList.add('hidden');
  });
}

async function init() {
  bindEvents();
  const [summaryRes, mapRes] = await Promise.all([
    fetch('./data/summary.json'),
    fetch('./data/tw_county_svg.json'),
  ]);
  state.data = await summaryRes.json();
  state.mapSvg = await mapRes.json();
  renderHeaderMeta();
  renderAll();
}

init().catch((err) => {
  console.error(err);
  document.getElementById('meta-seasons').textContent = '資料載入失敗，請確認已執行 pipeline/run_all.py';
});
