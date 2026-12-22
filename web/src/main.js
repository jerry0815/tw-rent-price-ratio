import './style.css';
import { simulateBuyVsRent } from './buyVsRent.js';

const TRACK_LABELS = {
  all_lvr: '全體實價租賃',
  market_only: '一般市場（排除社宅）',
  social_housing: '社宅包租代管',
  moi_subsidy: '國土署租金補貼統計',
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

const DEFAULT_SIM_PARAMS = {
  ping: 30,
  downPct: 20,
  mortgageRate: 2.32,
  loanYears: 30,
  investReturn: 6.0,
  rentGrowth: 1.5,
  priceGrowth: 2.0,
};

const state = {
  data: null,
  mapSvg: null,
  track: 'all_lvr',
  yieldMode: 'gross', // 'gross' | 'net'
  vacancyMonths: 1.0,
  expensePct: 10,
  metric: 'gross_yield_pct', // 'gross_yield_pct' | 'price_to_rent_years'
  region: 'all',
  btype: 'all',
  age: 'all',
  area: 'all',
  confidence: 'high',
  selectedCity: null,
  search: '',
  sort: 'yield_desc',
  compareIds: [...DEFAULT_COMPARE_IDS],
  healthCheck: null, // { districtId, saleWan, rent }
  simDistrictId: '臺北市_大安區',
  simCustom: null, // { priceWan, rent } when user edits inputs directly
};

// ---------------- Utility Helpers ----------------

function fmtWan(ntd) {
  if (ntd == null || !Number.isFinite(ntd)) return '--';
  return (ntd / 10000).toFixed(1);
}

function fmtInt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '--';
  return Number(n).toLocaleString('zh-TW');
}

function normalizeQuery(str) {
  return (str || '').trim().toLowerCase().replace(/台/g, '臺');
}

function getNetFactor() {
  if (state.yieldMode !== 'net') return 1.0;
  const effMonths = Math.max(1, 12 - Math.min(11, Math.max(0, state.vacancyMonths)));
  const effKeep = Math.max(0.1, 1 - Math.min(90, Math.max(0, state.expensePct)) / 100);
  return (effMonths / 12) * effKeep;
}

function yieldModeLabel() {
  return state.yieldMode === 'net' ? '估算淨投報率' : '毛租金投報率';
}

function applyYieldMode(raw) {
  if (!raw || !raw.sale_unit_median || !raw.rent_unit_median) return null;
  const factor = getNetFactor();
  const activeYield = (raw.rent_unit_median * 12 * factor / raw.sale_unit_median) * 100;
  const activePr = raw.sale_unit_median / (raw.rent_unit_median * 12 * factor);
  if (!Number.isFinite(activeYield) || !Number.isFinite(activePr)) return null;
  return {
    ...raw,
    active_yield_pct: Number(activeYield.toFixed(2)),
    active_pr_years: Number(activePr.toFixed(1)),
  };
}

function getMetricsForItem(item) {
  if (!item) return null;
  const { track, btype, age, area } = state;
  let raw = null;

  // MOI subsidy track is district/county-level aggregate (not split by LVR btype/age/area)
  if (track === 'moi_subsidy') {
    raw = item.tracks?.moi_subsidy || null;
  } else if (btype !== 'all') {
    raw = item.by_btype?.[btype]?.[track] || null;
  } else if (age !== 'all' && area !== 'all') {
    raw = item.by_age_area?.[`${age}|${area}`]?.[track] || null;
  } else if (age !== 'all') {
    raw = item.by_age?.[age]?.[track] || null;
  } else if (area !== 'all') {
    raw = item.by_area?.[area]?.[track] || null;
  } else {
    raw = item.tracks?.[track] || null;
  }
  return applyYieldMode(raw);
}

function passesConfidence(m) {
  if (!m) return false;
  // For MOI subsidy track, official MOI release threshold is >=40 contracts; allow display smoothly
  if (state.track === 'moi_subsidy') return true;
  if (state.confidence === 'high') return m.confidence === 'high';
  if (state.confidence === 'medium') return m.confidence === 'high' || m.confidence === 'medium';
  return true;
}

function yieldToColor(yieldPct) {
  if (yieldPct == null || Number.isNaN(yieldPct)) return '#e5e2db';
  const scaleMin = state.yieldMode === 'net' ? 1.3 : 1.6;
  const scaleSpan = state.yieldMode === 'net' ? 2.2 : 2.6;
  const t = Math.max(0, Math.min(1, (yieldPct - scaleMin) / scaleSpan));
  const stops = [
    [194, 65, 12],
    [224, 145, 58],
    [217, 198, 132],
    [79, 168, 152],
    [15, 118, 110],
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
  const hiThr = state.yieldMode === 'net' ? 2.6 : 3.2;
  const midThr = state.yieldMode === 'net' ? 1.9 : 2.3;
  if (yieldPct >= hiThr) return 'background:#e6f4f2;color:#0f766e;';
  if (yieldPct >= midThr) return 'background:#fef3c7;color:#92400e;';
  return 'background:#ffedd5;color:#9a3412;';
}

function medianOf(arr) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// ---------------- Task 3: Bidirectional URL Query Sync ----------------

function readStateFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const validTracks = new Set(['all_lvr', 'market_only', 'social_housing', 'moi_subsidy']);
  const validMetrics = new Set(['gross_yield_pct', 'price_to_rent_years']);
  const validRegions = new Set(['all', '北部', '中部', '南部', '東部', '離島']);
  const validBtypes = new Set(['all', '電梯大樓/華廈', '公寓', '透天厝', '套房']);
  const validAges = new Set(['all', '10年內', '10–30年', '30年以上']);
  const validAreas = new Set(['all', '15坪以下', '15–30坪', '30坪以上']);
  const validConf = new Set(['high', 'medium', 'all']);
  const validSorts = new Set(['yield_desc', 'yield_asc', 'sale_desc', 'sale_asc', 'rent_desc', 'samples_desc']);

  if (validTracks.has(params.get('track'))) state.track = params.get('track');
  if (params.get('ymode') === 'net') state.yieldMode = 'net';
  if (params.get('vac') !== null) {
    const v = parseFloat(params.get('vac'));
    if (Number.isFinite(v) && v >= 0 && v <= 4) state.vacancyMonths = v;
  }
  if (params.get('exp') !== null) {
    const v = parseFloat(params.get('exp'));
    if (Number.isFinite(v) && v >= 0 && v <= 40) state.expensePct = v;
  }
  if (validMetrics.has(params.get('metric'))) state.metric = params.get('metric');
  if (validRegions.has(params.get('region'))) state.region = params.get('region');
  if (validBtypes.has(params.get('btype'))) state.btype = params.get('btype');
  if (validAges.has(params.get('age'))) state.age = params.get('age');
  if (validAreas.has(params.get('area'))) state.area = params.get('area');
  if (validConf.has(params.get('conf'))) state.confidence = params.get('conf');
  if (validSorts.has(params.get('sort'))) state.sort = params.get('sort');
  if (params.get('city')) state.selectedCity = params.get('city');
  if (params.get('q')) state.search = params.get('q');
  if (params.get('pk') !== null) {
    const ids = params.get('pk').split(',').map((s) => s.trim()).filter(Boolean);
    state.compareIds = ids.slice(0, 4);
  }
}

function syncUrlFromState() {
  const params = new URLSearchParams();
  if (state.track !== 'all_lvr') params.set('track', state.track);
  if (state.yieldMode !== 'gross') {
    params.set('ymode', state.yieldMode);
    params.set('vac', String(state.vacancyMonths));
    params.set('exp', String(state.expensePct));
  }
  if (state.metric !== 'gross_yield_pct') params.set('metric', state.metric);
  if (state.region !== 'all') params.set('region', state.region);
  if (state.selectedCity) params.set('city', state.selectedCity);
  if (state.btype !== 'all') params.set('btype', state.btype);
  if (state.age !== 'all') params.set('age', state.age);
  if (state.area !== 'all') params.set('area', state.area);
  if (state.confidence !== 'high') params.set('conf', state.confidence);
  if (state.search.trim()) params.set('q', state.search.trim());
  if (state.sort !== 'yield_desc') params.set('sort', state.sort);

  const defaultPkKey = DEFAULT_COMPARE_IDS.join(',');
  const curPkKey = state.compareIds.join(',');
  if (curPkKey !== defaultPkKey) {
    params.set('pk', curPkKey);
  }

  const qs = params.toString();
  const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, '', nextUrl);
}

function syncControlsFromState() {
  document.querySelectorAll('#track-segmented .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.track === state.track);
  });
  document.querySelectorAll('#yield-mode-segmented .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.ymode === state.yieldMode);
  });
  document.querySelectorAll('#metric-segmented .seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.metric === state.metric);
  });
  document.getElementById('filter-region').value = state.region;
  document.getElementById('filter-btype').value = state.btype;
  document.getElementById('filter-age').value = state.age;
  document.getElementById('filter-area').value = state.area;
  document.getElementById('filter-confidence').value = state.confidence;
  document.getElementById('district-search').value = state.search;
  document.getElementById('clear-search-btn').classList.toggle('hidden', !state.search);
  document.getElementById('sort-select').value = state.sort;
  document.getElementById('net-vacancy').value = state.vacancyMonths;
  document.getElementById('net-expense').value = state.expensePct;

  const netBar = document.getElementById('net-yield-bar');
  netBar.classList.toggle('hidden', state.yieldMode !== 'net');
  const effPct = (getNetFactor() * 100).toFixed(1);
  document.getElementById('net-factor-badge').textContent =
    `有效淨租金係數 ${effPct}%（空置 ${state.vacancyMonths} 月・折損 ${state.expensePct}%）`;
}

// ---------------- Data Filtering ----------------

function getFilteredDistricts() {
  const { data, region, selectedCity, search, track } = state;
  const q = normalizeQuery(search);
  const list = [];

  for (const d of data.districts) {
    if (region !== 'all' && d.region !== region) continue;
    if (selectedCity && d.city !== selectedCity) continue;
    if (q) {
      const hay = normalizeQuery(`${d.city}${d.district} ${d.city} ${d.district}`);
      if (!hay.includes(q)) continue;
    }
    const m = getMetricsForItem(d);
    if (track === 'moi_subsidy') {
      // Gracefully retain districts (with m = null -> N/A) in table if searching/city-focused, or prioritize ones with data
      list.push({ ...d, m });
      continue;
    }
    if (!passesConfidence(m)) continue;
    list.push({ ...d, m });
  }

  const sortFns = {
    yield_desc: (a, b) => (b.m?.active_yield_pct ?? -1) - (a.m?.active_yield_pct ?? -1),
    yield_asc: (a, b) => (a.m?.active_yield_pct ?? 999) - (b.m?.active_yield_pct ?? 999),
    sale_desc: (a, b) => (b.m?.sale_unit_median ?? -1) - (a.m?.sale_unit_median ?? -1),
    sale_asc: (a, b) => (a.m?.sale_unit_median ?? 9e9) - (b.m?.sale_unit_median ?? 9e9),
    rent_desc: (a, b) => (b.m?.rent_unit_median ?? -1) - (a.m?.rent_unit_median ?? -1),
    samples_desc: (a, b) =>
      ((b.m?.sale_count || 0) + (b.m?.rent_count || 0)) - ((a.m?.sale_count || 0) + (a.m?.rent_count || 0)),
  };
  list.sort(sortFns[state.sort] || sortFns.yield_desc);
  return list;
}

// ---------------- Rendering ----------------

function renderHeaderMeta() {
  const meta = state.data.metadata;
  document.getElementById('meta-period').textContent = `資料期間：${meta.data_period || meta.seasons.join(' / ')}`;
  document.getElementById('meta-updated').textContent = `最後更新：${meta.last_updated || meta.generated_at}`;
  document.getElementById('meta-samples').textContent =
    `有效住宅：買賣 ${fmtInt(meta.clean_sale_rows)}・租賃 ${fmtInt(meta.clean_rent_rows)} 筆`;
}

function renderMoiTrackBanner() {
  const banner = document.getElementById('moi-track-banner');
  const txt = document.getElementById('moi-track-banner-text');
  if (state.track !== 'moi_subsidy') {
    banner.classList.add('hidden');
    return;
  }
  const loaded = state.data.metadata.moi_subsidy_districts_loaded || 0;
  const localCount = state.data.metadata.moi_subsidy_local_imported || 0;
  banner.classList.remove('hidden');
  txt.innerHTML = localCount > 0
    ? `<strong>國土署租金補貼統計口徑</strong>：已載入本地匯入之內政部表三資料共 <strong>${loaded}</strong> 個行政區；未涵蓋之行政區於表格與圖表中以 <code>N/A</code> 呈現。`
    : `<strong>國土署租金補貼統計口徑</strong>：目前已內建官方 115 年上半年公開之 <strong>${loaded}</strong> 個重點行政區單價基準（大安／內湖／松山／中山／南港），其餘行政區優雅降級顯示 <code>N/A</code>；於台灣本機將完整表三 PDF 放入 <code>data/raw/moi_rent_stats/</code> 並執行管線即可擴充至全台近 300 區。`;
}

function renderKpis(filteredDistricts) {
  const validDistricts = filteredDistricts.filter((d) => d.m);
  let summaryMetrics = null;
  let scopeLabel = '全台灣';

  if (state.selectedCity) {
    const county = state.data.counties.find((c) => c.city === state.selectedCity);
    summaryMetrics = county ? getMetricsForItem(county) : null;
    scopeLabel = state.selectedCity;
  } else if (state.region === 'all' && state.btype === 'all' && state.age === 'all' && state.area === 'all') {
    summaryMetrics = applyYieldMode(state.data.national.tracks[state.track]);
  } else if (validDistricts.length > 0) {
    const medSale = medianOf(validDistricts.map((d) => d.m.sale_unit_median));
    const medRent = medianOf(validDistricts.map((d) => d.m.rent_unit_median));
    summaryMetrics = applyYieldMode({
      sale_unit_median: Math.round(medSale),
      rent_unit_median: Math.round(medRent),
      sale_count: validDistricts.reduce((s, d) => s + d.m.sale_count, 0),
      rent_count: validDistricts.reduce((s, d) => s + d.m.rent_count, 0),
    });
    scopeLabel = state.region === 'all' ? '已篩選行政區' : `${state.region}地區`;
  }

  document.getElementById('kpi-yield-label').textContent = `篩選範圍${yieldModeLabel()}中位數`;
  document.getElementById('kpi-pr-label').textContent =
    state.yieldMode === 'net' ? '淨房價租金比（淨回本年數）' : '房價租金比（回本年數）';
  document.getElementById('th-yield').textContent = yieldModeLabel();
  document.getElementById('scatter-title').textContent =
    `房價單價 vs. 租金單價 ${yieldModeLabel()}等值線圖`;

  const elYield = document.getElementById('kpi-yield');
  const elPr = document.getElementById('kpi-pr');
  const elSale = document.getElementById('kpi-sale');
  const elRent = document.getElementById('kpi-rent');

  if (!summaryMetrics) {
    elYield.textContent = 'N/A';
    elPr.textContent = 'N/A';
    elSale.textContent = 'N/A';
    elRent.textContent = 'N/A';
    document.getElementById('kpi-yield-sub').textContent = `${scopeLabel}・目前篩選條件樣本不足或無補貼單價資料`;
    document.getElementById('kpi-pr-sub').textContent = '請切換租賃口徑或放寬屋齡／坪數條件';
    document.getElementById('kpi-sale-sub').textContent = '--';
    document.getElementById('kpi-rent-sub').textContent = '--';
  } else {
    elYield.textContent = `${summaryMetrics.active_yield_pct.toFixed(2)}%`;
    elPr.textContent = `${summaryMetrics.active_pr_years.toFixed(1)} 年`;
    elSale.textContent = `${fmtWan(summaryMetrics.sale_unit_median)} 萬/坪`;
    elRent.textContent = `${fmtInt(summaryMetrics.rent_unit_median)} 元/坪`;

    const sliceParts = [scopeLabel, TRACK_LABELS[state.track]];
    if (state.btype !== 'all') sliceParts.push(state.btype);
    if (state.age !== 'all') sliceParts.push(`屋齡${state.age}`);
    if (state.area !== 'all') sliceParts.push(state.area);
    document.getElementById('kpi-yield-sub').textContent = sliceParts.join('・');
    document.getElementById('kpi-pr-sub').textContent =
      state.yieldMode === 'net'
        ? `扣除空置與折損後約 ${Math.round(summaryMetrics.active_pr_years)} 年回本`
        : `相當於租金回本約 ${Math.round(summaryMetrics.active_pr_years)} 年`;
    document.getElementById('kpi-sale-sub').textContent = `有效買賣 ${fmtInt(summaryMetrics.sale_count)} 筆`;
    document.getElementById('kpi-rent-sub').textContent =
      summaryMetrics.source_note || `有效租賃 ${fmtInt(summaryMetrics.rent_count)} 筆`;
  }

  const banner = document.getElementById('active-city-banner');
  if (state.selectedCity) {
    banner.classList.remove('hidden');
    document.getElementById('active-city-name').textContent = state.selectedCity;
    document.getElementById('active-city-stats').textContent = summaryMetrics
      ? `${yieldModeLabel()} ${summaryMetrics.active_yield_pct.toFixed(2)}%｜房價 ${fmtWan(summaryMetrics.sale_unit_median)} 萬/坪｜租金 ${fmtInt(summaryMetrics.rent_unit_median)} 元/坪`
      : '此條件下無足夠資料';
  } else {
    banner.classList.add('hidden');
  }
}

function renderMap() {
  const svg = document.getElementById('taiwan-map');
  const tooltip = document.getElementById('map-tooltip');
  const legend = document.getElementById('map-legend');
  const countyLookup = new Map(state.data.counties.map((c) => [c.city, c]));

  const loTxt = state.yieldMode === 'net' ? '1.3%' : '1.6%';
  const hiTxt = state.yieldMode === 'net' ? '3.5%+' : '4.2%+';
  legend.innerHTML =
    state.metric === 'gross_yield_pct'
      ? `<span>${loTxt}</span><span class="legend-bar" style="background:linear-gradient(90deg,#c2410c,#e0913a,#d9c684,#4fa898,#0f766e)"></span><span>${hiTxt}</span>`
      : `<span>高年數</span><span class="legend-bar" style="background:linear-gradient(90deg,#c2410c,#e0913a,#d9c684,#4fa898,#0f766e)"></span><span>低年數</span>`;

  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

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
    path.setAttribute('fill', m ? yieldToColor(m.active_yield_pct) : '#e5e2db');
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
           <div class="tooltip-row"><span>${yieldModeLabel()}</span><strong class="mono">${m.active_yield_pct.toFixed(2)}%</strong></div>
           <div class="tooltip-row"><span>房價租金比</span><strong class="mono">${m.active_pr_years.toFixed(1)} 年</strong></div>
           <div class="tooltip-row"><span>買賣中位數</span><strong class="mono">${fmtWan(m.sale_unit_median)} 萬/坪</strong></div>
           <div class="tooltip-row"><span>月租金中位數</span><strong class="mono">${fmtInt(m.rent_unit_median)} 元/坪</strong></div>
           <div class="tooltip-row"><span>有效樣本</span><strong class="mono">${fmtInt(m.sale_count)} / ${fmtInt(m.rent_count)}</strong></div>`
        : `<div class="tooltip-title">${shape.city}</div><div>此篩選條件下無資料 (N/A)</div>`;

      const left = Math.min(rect.width - 210, Math.max(8, ev.clientX - rect.left + 14));
      const top = Math.min(rect.height - 140, Math.max(8, ev.clientY - rect.top - 12));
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

  const valid = filteredDistricts.filter((d) => d.m);
  const W = 640;
  const H = 325;
  const pad = { top: 20, right: 26, bottom: 42, left: 56 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  if (!valid.length && !state.healthCheck) {
    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', W / 2);
    t.setAttribute('y', H / 2);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('fill', '#787f89');
    t.textContent = '目前篩選條件無符合之行政區，請放寬信賴度或切換租賃口徑';
    svg.appendChild(t);
    return;
  }

  const allSaleWans = valid.map((d) => d.m.sale_unit_median / 10000);
  const allRents = valid.map((d) => d.m.rent_unit_median);
  if (state.healthCheck) {
    allSaleWans.push(state.healthCheck.saleWan);
    allRents.push(state.healthCheck.rent);
  }

  const maxSaleWan = Math.max(50, Math.ceil(Math.max(...allSaleWans, 50) / 10) * 10);
  const maxRent = Math.max(1200, Math.ceil(Math.max(...allRents, 1200) / 200) * 200);

  const sx = (saleWan) => pad.left + (saleWan / maxSaleWan) * plotW;
  const sy = (rent) => pad.top + plotH - (rent / maxRent) * plotH;

  // Grid lines
  for (let i = 0; i <= 5; i++) {
    const val = (maxSaleWan / 5) * i;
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

  for (let i = 0; i <= 4; i++) {
    const val = (maxRent / 4) * i;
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

  // Iso-yield reference lines adjusted for Gross or Net mode
  const factor = getNetFactor();
  const isoLevels = state.yieldMode === 'net' ? [1.5, 2, 3, 4] : [2, 3, 4, 5];
  for (const yPct of isoLevels) {
    let endSaleWan = maxSaleWan;
    let endRent = ((yPct / 100) * maxSaleWan * 10000) / (12 * factor);
    if (endRent > maxRent) {
      endRent = maxRent;
      endSaleWan = (maxRent * 12 * factor) / (yPct * 100);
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
    lbl.textContent = `${state.yieldMode === 'net' ? '淨' : ''}${yPct}%`;
    svg.appendChild(lbl);
  }

  // Axis labels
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

  // District dots
  for (const d of valid) {
    const cx = sx(d.m.sale_unit_median / 10000);
    const cy = sy(d.m.rent_unit_median);
    const isCompared = state.compareIds.includes(d.id);
    const isHcTarget = state.healthCheck?.districtId === d.id;
    const radius = isHcTarget ? 7 : isCompared ? 6.2 : Math.min(5.8, Math.max(3.2, Math.sqrt(d.m.rent_count) * 0.16));

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    dot.setAttribute('r', radius);
    dot.setAttribute('fill', yieldToColor(d.m.active_yield_pct));
    dot.setAttribute('fill-opacity', isCompared || isHcTarget ? '0.98' : '0.82');
    dot.setAttribute('stroke', isHcTarget ? '#be123c' : isCompared ? '#17191c' : '#ffffff');
    dot.setAttribute('stroke-width', isHcTarget ? '2.4' : isCompared ? '2' : '1');
    dot.setAttribute('class', 'scatter-dot');

    dot.addEventListener('mousemove', (ev) => {
      const rect = svg.parentElement.getBoundingClientRect();
      tooltip.classList.remove('hidden');
      tooltip.innerHTML = `
        <div class="tooltip-title">${d.city} ${d.district}</div>
        <div class="tooltip-row"><span>${yieldModeLabel()}</span><strong class="mono">${d.m.active_yield_pct.toFixed(2)}%</strong></div>
        <div class="tooltip-row"><span>房價租金比</span><strong class="mono">${d.m.active_pr_years.toFixed(1)} 年</strong></div>
        <div class="tooltip-row"><span>買賣中位數</span><strong class="mono">${fmtWan(d.m.sale_unit_median)} 萬/坪</strong></div>
        <div class="tooltip-row"><span>租金中位數</span><strong class="mono">${fmtInt(d.m.rent_unit_median)} 元/坪</strong></div>
        <div style="margin-top:4px;font-size:11px;color:#94a3b8;">點擊可加入／移除地區 PK 比較</div>`;
      const left = Math.min(rect.width - 210, Math.max(8, ev.clientX - rect.left + 12));
      const top = Math.min(rect.height - 135, Math.max(8, ev.clientY - rect.top - 12));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });
    dot.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    dot.addEventListener('click', () => toggleCompare(d.id));
    svg.appendChild(dot);

    if (isCompared || isHcTarget) {
      const tag = document.createElementNS(ns, 'text');
      tag.setAttribute('x', cx + 8);
      tag.setAttribute('y', cy + 4);
      tag.setAttribute('font-size', '11');
      tag.setAttribute('font-weight', '700');
      tag.setAttribute('fill', isHcTarget ? '#be123c' : '#17191c');
      tag.textContent = d.district;
      svg.appendChild(tag);
    }
  }

  // Task 7: Overlay "My Property Health Check" Star Marker + Connector Line
  if (state.healthCheck) {
    const hc = state.healthCheck;
    const ux = sx(hc.saleWan);
    const uy = sy(hc.rent);

    const targetDist = state.data.districts.find((x) => x.id === hc.districtId);
    const targetM = targetDist ? getMetricsForItem(targetDist) || applyYieldMode(targetDist.tracks.all_lvr) : null;
    if (targetM) {
      const tx = sx(targetM.sale_unit_median / 10000);
      const ty = sy(targetM.rent_unit_median);
      const conn = document.createElementNS(ns, 'line');
      conn.setAttribute('x1', tx);
      conn.setAttribute('y1', ty);
      conn.setAttribute('x2', ux);
      conn.setAttribute('y2', uy);
      conn.setAttribute('stroke', '#be123c');
      conn.setAttribute('stroke-width', '1.6');
      conn.setAttribute('stroke-dasharray', '4 3');
      svg.appendChild(conn);
    }

    // Outer highlight ring
    const ring = document.createElementNS(ns, 'circle');
    ring.setAttribute('cx', ux);
    ring.setAttribute('cy', uy);
    ring.setAttribute('r', '11');
    ring.setAttribute('fill', 'rgba(190, 18, 60, 0.14)');
    ring.setAttribute('stroke', '#be123c');
    ring.setAttribute('stroke-width', '1.4');
    svg.appendChild(ring);

    // 5-point star marker
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const ang = (Math.PI / 5) * i - Math.PI / 2;
      const rad = i % 2 === 0 ? 7.5 : 3.4;
      pts.push(`${(ux + Math.cos(ang) * rad).toFixed(1)},${(uy + Math.sin(ang) * rad).toFixed(1)}`);
    }
    const star = document.createElementNS(ns, 'polygon');
    star.setAttribute('points', pts.join(' '));
    star.setAttribute('fill', '#be123c');
    star.setAttribute('stroke', '#ffffff');
    star.setAttribute('stroke-width', '1.2');
    svg.appendChild(star);

    const label = document.createElementNS(ns, 'text');
    label.setAttribute('x', Math.min(W - 68, ux + 13));
    label.setAttribute('y', Math.max(pad.top + 14, uy - 6));
    label.setAttribute('font-size', '11.5');
    label.setAttribute('font-weight', '700');
    label.setAttribute('fill', '#be123c');
    label.textContent = '★ 我的物件';
    svg.appendChild(label);
  }
}

function renderHealthCheckSummary() {
  const resBox = document.getElementById('hc-result');
  const clearBtn = document.getElementById('hc-clear-btn');
  if (!state.healthCheck) {
    resBox.classList.add('hidden');
    clearBtn.classList.add('hidden');
    return;
  }
  clearBtn.classList.remove('hidden');
  const hc = state.healthCheck;
  const factor = getNetFactor();
  const userGrossYield = ((hc.rent * 12) / (hc.saleWan * 10000)) * 100;
  const userActiveYield = userGrossYield * factor;
  const userActivePr = (hc.saleWan * 10000) / (hc.rent * 12 * factor);

  const dist = state.data.districts.find((d) => d.id === hc.districtId);
  const baseM = dist ? getMetricsForItem(dist) || applyYieldMode(dist.tracks.all_lvr) : null;

  let cmpHtml = '';
  if (dist && baseM) {
    const baseSaleWan = baseM.sale_unit_median / 10000;
    const saleDiffPct = ((hc.saleWan - baseSaleWan) / baseSaleWan) * 100;
    const rentDiffPct = ((hc.rent - baseM.rent_unit_median) / baseM.rent_unit_median) * 100;
    const yieldDiffPp = userActiveYield - baseM.active_yield_pct;

    const saleTag = saleDiffPct <= 0
      ? `<span class="hc-tag hc-pos">買價折價 ${saleDiffPct.toFixed(1)}%</span>`
      : `<span class="hc-tag hc-neg">買價溢價 +${saleDiffPct.toFixed(1)}%</span>`;
    const rentTag = rentDiffPct >= 0
      ? `<span class="hc-tag hc-pos">租金溢價 +${rentDiffPct.toFixed(1)}%</span>`
      : `<span class="hc-tag hc-neg">租金低於中位 ${rentDiffPct.toFixed(1)}%</span>`;
    const yTag = yieldDiffPp >= 0
      ? `<span class="hc-tag hc-pos">投報勝出 +${yieldDiffPp.toFixed(2)}%</span>`
      : `<span class="hc-tag hc-neg">投報落後 ${yieldDiffPp.toFixed(2)}%</span>`;

    cmpHtml = `
      <div>對照 <strong>${dist.city}${dist.district}</strong>（中位 ${baseSaleWan.toFixed(1)} 萬/坪・${fmtInt(baseM.rent_unit_median)} 元/坪）：</div>
      <div class="hc-result-metrics">${saleTag}${rentTag}${yTag}</div>`;
  }

  resBox.innerHTML = `
    <div>
      <strong>★ 我的物件</strong>（${hc.saleWan} 萬/坪・月租 ${fmtInt(hc.rent)} 元/坪）
      <span class="mono" style="margin-left:8px;font-weight:700;color:var(--crimson)">
        ${yieldModeLabel()} ${userActiveYield.toFixed(2)}%（${userActivePr.toFixed(1)} 年回本）
      </span>
    </div>
    ${cmpHtml}`;
  resBox.classList.remove('hidden');
}

// ---------------- Task 9: Quarterly Trend + Mortgage Rate Reference Line ----------------

function renderTrend() {
  const svg = document.getElementById('trend-svg');
  const tooltip = document.getElementById('trend-tooltip');
  const title = document.getElementById('trend-title');
  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  let rawTrend = state.data.national.trend;
  let scopeName = '全台灣';
  if (state.selectedCity) {
    const c = state.data.counties.find((x) => x.city === state.selectedCity);
    if (c && c.trend && c.trend.length) {
      rawTrend = c.trend;
      scopeName = state.selectedCity;
    }
  }
  title.textContent = `近四季${yieldModeLabel()}走勢與房貸利率對照（${scopeName}）`;
  if (!rawTrend || rawTrend.length < 2) return;

  const factor = getNetFactor();
  const mortgageMap = state.data.metadata.mortgage_rates?.by_season || {};
  const trend = rawTrend.map((pt) => ({
    season: pt.season,
    yield_all: pt.yield_all != null ? Number((pt.yield_all * factor).toFixed(2)) : null,
    yield_market: pt.yield_market != null ? Number((pt.yield_market * factor).toFixed(2)) : null,
    mortgage_rate: pt.mortgage_rate ?? mortgageMap[pt.season] ?? null,
    sale_unit_median: pt.sale_unit_median,
    rent_unit_median_all: pt.rent_unit_median_all,
    rent_unit_median_market: pt.rent_unit_median_market,
  }));

  const W = 640;
  const H = 190;
  const pad = { top: 24, right: 38, bottom: 32, left: 48 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = [];
  for (const pt of trend) {
    if (pt.yield_all != null) vals.push(pt.yield_all);
    if (pt.yield_market != null) vals.push(pt.yield_market);
    if (pt.mortgage_rate != null) vals.push(pt.mortgage_rate);
  }
  const minY = Math.max(0, Math.floor((Math.min(...vals) - 0.3) * 2) / 2);
  const maxY = Math.ceil((Math.max(...vals) + 0.35) * 2) / 2;

  const sx = (idx) => pad.left + (idx / (trend.length - 1)) * plotW;
  const sy = (v) => pad.top + plotH - ((v - minY) / Math.max(0.5, maxY - minY)) * plotH;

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

  // Draw CBC Mortgage Rate reference line
  const mPts = trend
    .map((pt, idx) => (pt.mortgage_rate != null ? { x: sx(idx), y: sy(pt.mortgage_rate), v: pt.mortgage_rate } : null))
    .filter(Boolean);
  if (mPts.length >= 2) {
    const mLine = document.createElementNS(ns, 'polyline');
    mLine.setAttribute('fill', 'none');
    mLine.setAttribute('stroke', '#be123c');
    mLine.setAttribute('stroke-width', '2');
    mLine.setAttribute('stroke-dasharray', '6 4');
    mLine.setAttribute('points', mPts.map((p) => `${p.x},${p.y}`).join(' '));
    svg.appendChild(mLine);

    const lastM = mPts[mPts.length - 1];
    const mTag = document.createElementNS(ns, 'text');
    mTag.setAttribute('x', lastM.x - 4);
    mTag.setAttribute('y', lastM.y - 7);
    mTag.setAttribute('text-anchor', 'end');
    mTag.setAttribute('font-size', '10.5');
    mTag.setAttribute('font-weight', '600');
    mTag.setAttribute('fill', '#be123c');
    mTag.textContent = `房貸 ${lastM.v.toFixed(2)}%`;
    svg.appendChild(mTag);
  }

  const drawSeries = (key, color, dyLabel) => {
    const pts = trend
      .map((pt, idx) => (pt[key] != null ? { x: sx(idx), y: sy(pt[key]), v: pt[key] } : null))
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

  drawSeries('yield_market', '#b45309', -10);
  drawSeries('yield_all', '#0f766e', 17);

  // Interactive hover columns for spread inspection
  const colW = plotW / Math.max(1, trend.length - 1);
  trend.forEach((pt, idx) => {
    const x = sx(idx);
    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', x);
    lbl.setAttribute('y', H - 8);
    lbl.setAttribute('text-anchor', 'middle');
    lbl.setAttribute('font-size', '11.5');
    lbl.setAttribute('fill', '#535962');
    lbl.textContent = pt.season;
    svg.appendChild(lbl);

    const hit = document.createElementNS(ns, 'rect');
    hit.setAttribute('x', Math.max(pad.left, x - colW / 2));
    hit.setAttribute('y', pad.top);
    hit.setAttribute('width', colW);
    hit.setAttribute('height', plotH);
    hit.setAttribute('fill', 'transparent');
    hit.style.cursor = 'crosshair';

    hit.addEventListener('mousemove', (ev) => {
      const rect = svg.parentElement.getBoundingClientRect();
      tooltip.classList.remove('hidden');
      const activeYieldForSpread =
        state.track === 'market_only' && pt.yield_market != null ? pt.yield_market : pt.yield_all;
      const spread =
        activeYieldForSpread != null && pt.mortgage_rate != null
          ? activeYieldForSpread - pt.mortgage_rate
          : null;

      let spreadHtml = '';
      if (spread != null) {
        if (spread < 0) {
          spreadHtml = `<div class="tooltip-alert tooltip-alert-neg">⚠ 負利差 ${spread.toFixed(2)}%（${yieldModeLabel()}低於房貸利率）</div>`;
        } else {
          spreadHtml = `<div class="tooltip-alert tooltip-alert-pos">✓ 正利差 +${spread.toFixed(2)}%（高於房貸利率）</div>`;
        }
      }

      tooltip.innerHTML = `
        <div class="tooltip-title">${scopeName}・${pt.season}</div>
        <div class="tooltip-row"><span>全體實價${state.yieldMode === 'net' ? '淨' : '毛'}投報</span><strong class="mono">${pt.yield_all != null ? pt.yield_all.toFixed(2) + '%' : 'N/A'}</strong></div>
        <div class="tooltip-row"><span>一般市場${state.yieldMode === 'net' ? '淨' : '毛'}投報</span><strong class="mono">${pt.yield_market != null ? pt.yield_market.toFixed(2) + '%' : 'N/A'}</strong></div>
        <div class="tooltip-row"><span>五大銀行房貸利率</span><strong class="mono">${pt.mortgage_rate != null ? pt.mortgage_rate.toFixed(3) + '%' : 'N/A'}</strong></div>
        ${spreadHtml}`;

      const left = Math.min(rect.width - 245, Math.max(8, ev.clientX - rect.left + 12));
      const top = Math.min(rect.height - 135, Math.max(4, ev.clientY - rect.top - 10));
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
    });
    hit.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
    svg.appendChild(hit);
  });
}

function renderCountyBars() {
  const container = document.getElementById('county-bars');
  const rows = state.data.counties
    .filter((c) => state.region === 'all' || c.region === state.region)
    .map((c) => ({ ...c, m: getMetricsForItem(c) }))
    .filter((c) => c.m);

  if (!rows.length) {
    container.innerHTML = `<div style="padding:20px;text-align:center;color:var(--ink-muted);">此篩選條件下無縣市層級資料，請切換租賃口徑或條件。</div>`;
    return;
  }

  rows.sort((a, b) =>
    state.metric === 'gross_yield_pct'
      ? b.m.active_yield_pct - a.m.active_yield_pct
      : a.m.active_pr_years - b.m.active_pr_years
  );

  const maxVal = Math.max(
    1,
    ...rows.map((r) => (state.metric === 'gross_yield_pct' ? r.m.active_yield_pct : r.m.active_pr_years))
  );

  container.innerHTML = rows
    .map((r) => {
      const primaryVal = state.metric === 'gross_yield_pct' ? r.m.active_yield_pct : r.m.active_pr_years;
      const pct = Math.min(100, (primaryVal / maxVal) * 100);
      const selectedCls = state.selectedCity === r.city ? 'selected' : '';
      const displayMain =
        state.metric === 'gross_yield_pct'
          ? `${r.m.active_yield_pct.toFixed(2)}%`
          : `${r.m.active_pr_years.toFixed(1)}年`;
      return `
        <div class="bar-row ${selectedCls}" data-city="${r.city}">
          <span class="bar-city">${r.city}</span>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pct.toFixed(1)}%;background:${yieldToColor(r.m.active_yield_pct)};"></div>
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
        const m = getMetricsForItem(d) || applyYieldMode(d.tracks.all_lvr);
        if (!m) return '';
        const est30PriceWan = ((m.sale_unit_median * 30) / 10000).toFixed(0);
        const est30Rent = fmtInt(m.rent_unit_median * 30);
        const mkt = applyYieldMode(d.tracks.market_only);
        const moi = d.tracks.moi_subsidy;
        return `
          <div class="compare-card">
            <div class="compare-head">
              <span class="compare-name">${d.city} ${d.district}</span>
              <div class="compare-actions">
                <button type="button" class="compare-sim-btn" data-load-sim="${id}" title="帶入 30 年租買模型">帶入模擬</button>
                <button type="button" class="compare-remove" data-remove="${id}" title="移除">✕</button>
              </div>
            </div>
            <div class="compare-metric-main">
              <span class="compare-yield mono">${m.active_yield_pct.toFixed(2)}%</span>
              <span class="compare-pr mono">${m.active_pr_years.toFixed(1)} 年回本</span>
            </div>
            <div class="compare-kv">
              <div><span>買賣單價</span><strong>${fmtWan(m.sale_unit_median)} 萬/坪</strong></div>
              <div><span>月租金單價</span><strong>${fmtInt(m.rent_unit_median)} 元/坪</strong></div>
              <div><span>30坪估價/月租</span><strong>${est30PriceWan}萬 / $${est30Rent}</strong></div>
              <div><span>市場${state.yieldMode === 'net' ? '淨' : '毛'}投報</span><strong>${mkt ? mkt.active_yield_pct.toFixed(2) + '%' : 'N/A'}</strong></div>
              <div><span>國土署補貼單價</span><strong>${moi ? fmtInt(moi.rent_unit_median) + ' 元/坪' : 'N/A'}</strong></div>
              <div><span>樣本(買/租)</span><strong>${m.sale_count}/${m.rent_count}</strong></div>
            </div>
          </div>`;
      })
      .join('');

    box.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => toggleCompare(btn.dataset.remove));
    });
    box.querySelectorAll('[data-load-sim]').forEach((btn) => {
      btn.addEventListener('click', () => {
        loadDistrictIntoSimulator(btn.dataset.loadSim);
        document.querySelector('.simulator-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }

  const bench = state.data.metadata.moi_115h1_benchmarks;
  const benchBox = document.getElementById('moi-benchmark-box');
  benchBox.innerHTML = `
    <h3>國土署租金補貼統計基準對照（${bench.period}）</h3>
    <div>全國不分類月租總價中位數 <strong>NT$${fmtInt(bench.national_total_rent_median)}</strong>；表三獨立套房專有實坪租金單價前五高：</div>
    <div class="moi-benchmark-chips">
      <span class="bench-chip">大安區 2,175 元/坪</span>
      <span class="bench-chip">內湖區 2,070 元/坪</span>
      <span class="bench-chip">松山區 2,013 元/坪</span>
      <span class="bench-chip">中山區 1,939 元/坪</span>
      <span class="bench-chip">南港區 1,921 元/坪</span>
    </div>`;
}

// ---------------- Task 8: Dynamic Buy vs. Rent Opportunity Cost Simulator ----------------

function loadDistrictIntoSimulator(districtId) {
  const d = state.data.districts.find((x) => x.id === districtId);
  if (!d) return;
  state.simDistrictId = districtId;
  state.simCustom = null;
  document.getElementById('sim-district').value = districtId;

  const m = getMetricsForItem(d) || applyYieldMode(d.tracks.all_lvr);
  if (!m) return;
  const ping = Math.max(8, parseFloat(document.getElementById('sim-ping').value) || 30);
  document.getElementById('sim-price-wan').value = Math.round((m.sale_unit_median * ping) / 10000);
  document.getElementById('sim-rent').value = Math.round((m.rent_unit_median * ping) / 100) * 100;
  renderSimulator();
}

function renderSimulator() {
  const priceWan = Math.max(50, parseFloat(document.getElementById('sim-price-wan').value) || 1500);
  const monthlyRent = Math.max(1000, parseFloat(document.getElementById('sim-rent').value) || 30000);
  const downPct = Math.min(80, Math.max(10, parseFloat(document.getElementById('sim-down-pct').value) || 20));
  const mortgageRate = Math.min(10, Math.max(0.5, parseFloat(document.getElementById('sim-mortgage-rate').value) || 2.32));
  const loanYears = parseInt(document.getElementById('sim-loan-years').value, 10) || 30;
  const investReturn = Math.min(20, Math.max(0, parseFloat(document.getElementById('sim-invest-return').value) || 6.0));
  const rentGrowth = Math.min(10, Math.max(0, parseFloat(document.getElementById('sim-rent-growth').value) || 1.5));
  const priceGrowth = Math.min(15, Math.max(-5, parseFloat(document.getElementById('sim-price-growth').value) || 2.0));

  const res = simulateBuyVsRent({
    homePriceNtd: priceWan * 10000,
    monthlyRentNtd: monthlyRent,
    downPaymentPct: downPct,
    mortgageRatePct: mortgageRate,
    loanYears,
    investReturnPct: investReturn,
    rentGrowthPct: rentGrowth,
    priceGrowthPct: priceGrowth,
  });

  const impliedYield = ((monthlyRent * 12) / (priceWan * 10000)) * 100;
  document.getElementById('sim-summary-strip').innerHTML = `
    <div>頭期款自備：<strong>${fmtWan(res.downPayment)} 萬</strong></div>
    <div>每月房貸本息：<strong>NT$${fmtInt(res.monthlyMortgage)}</strong></div>
    <div>首年月租支出：<strong>NT$${fmtInt(monthlyRent)}</strong></div>
    <div>物件隱含毛投報：<strong>${impliedYield.toFixed(2)}%</strong></div>`;

  // Crossover badge
  const badge = document.getElementById('sim-crossover-badge');
  const y30 = res.milestones.y30;
  if (res.crossoverYear !== null) {
    if (res.crossoverDirection === 'buy_overtakes_rent') {
      badge.className = 'crossover-badge';
      badge.textContent = `黃金交叉：第 ${res.crossoverYear} 年起「買房淨資產」反超租房投資`;
    } else {
      badge.className = 'crossover-badge rent-wins';
      badge.textContent = `黃金交叉：第 ${res.crossoverYear} 年起「租房＋投資」反超買房淨資產`;
    }
  } else if (y30.buyerNetWorth >= y30.renterNetWorth) {
    badge.className = 'crossover-badge';
    badge.textContent = '30 年全程「買房」累積淨資產持續領先';
  } else {
    badge.className = 'crossover-badge rent-wins';
    badge.textContent = '30 年內無黃金交叉：「租房＋差額投資」淨資產持續領先';
  }

  // Milestones 10 / 20 / 30 years
  const msBox = document.getElementById('sim-milestones');
  msBox.innerHTML = [10, 20, 30]
    .map((yr) => {
      const pt = res.milestones[`y${yr}`];
      const diffWan = (pt.diff / 10000).toFixed(0);
      const buyWins = pt.diff >= 0;
      return `
        <div class="ms-card">
          <div class="ms-year">第 ${yr} 年淨資產</div>
          <div class="ms-row"><span>買房淨值</span><strong class="mono">${fmtWan(pt.buyerNetWorth)} 萬</strong></div>
          <div class="ms-row"><span>租房＋投資</span><strong class="mono">${fmtWan(pt.renterNetWorth)} 萬</strong></div>
          <div class="ms-diff mono" style="color:${buyWins ? '#0f766e' : '#b45309'}">
            ${buyWins ? `買房領先 +${fmtInt(diffWan)} 萬` : `租房投資領先 +${fmtInt(Math.abs(diffWan))} 萬`}
          </div>
        </div>`;
    })
    .join('');

  // Render SVG curve
  const svg = document.getElementById('sim-svg');
  const tooltip = document.getElementById('sim-tooltip');
  const ns = 'http://www.w3.org/2000/svg';
  svg.innerHTML = '';

  const W = 640;
  const H = 245;
  const pad = { top: 20, right: 24, bottom: 34, left: 62 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const maxNw = Math.max(
    10_000_000,
    ...res.series.flatMap((p) => [p.buyerNetWorth, p.renterNetWorth])
  );
  const maxWan = Math.ceil((maxNw / 10000) / 500) * 500;

  const sx = (yr) => pad.left + (yr / 30) * plotW;
  const sy = (ntd) => pad.top + plotH - ((ntd / 10000) / maxWan) * plotH;

  // Grid
  for (let i = 0; i <= 4; i++) {
    const wan = (maxWan / 4) * i;
    const y = sy(wan * 10000);
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', pad.left);
    l.setAttribute('x2', pad.left + plotW);
    l.setAttribute('y1', y);
    l.setAttribute('y2', y);
    l.setAttribute('stroke', '#edeae2');
    svg.appendChild(l);

    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', pad.left - 8);
    t.setAttribute('y', y + 4);
    t.setAttribute('text-anchor', 'end');
    t.setAttribute('font-size', '11');
    t.setAttribute('fill', '#787f89');
    t.textContent = `${fmtInt(Math.round(wan))}萬`;
    svg.appendChild(t);
  }

  for (const yr of [0, 5, 10, 15, 20, 25, 30]) {
    const x = sx(yr);
    const l = document.createElementNS(ns, 'line');
    l.setAttribute('x1', x);
    l.setAttribute('x2', x);
    l.setAttribute('y1', pad.top);
    l.setAttribute('y2', pad.top + plotH);
    l.setAttribute('stroke', yr % 10 === 0 && yr > 0 ? '#dfd9ce' : '#f2efe9');
    svg.appendChild(l);

    const t = document.createElementNS(ns, 'text');
    t.setAttribute('x', x);
    t.setAttribute('y', H - 10);
    t.setAttribute('text-anchor', 'middle');
    t.setAttribute('font-size', '11');
    t.setAttribute('fill', '#535962');
    t.textContent = `${yr}年`;
    svg.appendChild(t);
  }

  const drawCurve = (key, color) => {
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', color);
    poly.setAttribute('stroke-width', '2.6');
    poly.setAttribute('points', res.series.map((p) => `${sx(p.year).toFixed(1)},${sy(p[key]).toFixed(1)}`).join(' '));
    svg.appendChild(poly);

    for (const yr of [10, 20, 30]) {
      const pt = res.series[yr];
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', sx(yr));
      c.setAttribute('cy', sy(pt[key]));
      c.setAttribute('r', '4.2');
      c.setAttribute('fill', '#ffffff');
      c.setAttribute('stroke', color);
      c.setAttribute('stroke-width', '2.2');
      svg.appendChild(c);
    }
  };

  drawCurve('renterNetWorth', '#b45309');
  drawCurve('buyerNetWorth', '#0f766e');

  // Crossover marker
  if (res.crossoverYear !== null) {
    const cpt = res.series[res.crossoverYear];
    const cx = sx(cpt.year);
    const cy = sy((cpt.buyerNetWorth + cpt.renterNetWorth) / 2);
    const vline = document.createElementNS(ns, 'line');
    vline.setAttribute('x1', cx);
    vline.setAttribute('x2', cx);
    vline.setAttribute('y1', pad.top);
    vline.setAttribute('y2', pad.top + plotH);
    vline.setAttribute('stroke', '#be123c');
    vline.setAttribute('stroke-dasharray', '4 3');
    svg.appendChild(vline);

    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', cx);
    dot.setAttribute('cy', cy);
    dot.setAttribute('r', '5.5');
    dot.setAttribute('fill', '#be123c');
    dot.setAttribute('stroke', '#ffffff');
    dot.setAttribute('stroke-width', '1.8');
    svg.appendChild(dot);

    const lbl = document.createElementNS(ns, 'text');
    lbl.setAttribute('x', Math.min(W - 85, cx + 6));
    lbl.setAttribute('y', pad.top + 13);
    lbl.setAttribute('font-size', '11');
    lbl.setAttribute('font-weight', '700');
    lbl.setAttribute('fill', '#be123c');
    lbl.textContent = `黃金交叉 第${cpt.year}年`;
    svg.appendChild(lbl);
  }

  // Hover scrubbing overlay
  const hoverOverlay = document.createElementNS(ns, 'rect');
  hoverOverlay.setAttribute('x', pad.left);
  hoverOverlay.setAttribute('y', pad.top);
  hoverOverlay.setAttribute('width', plotW);
  hoverOverlay.setAttribute('height', plotH);
  hoverOverlay.setAttribute('fill', 'transparent');
  hoverOverlay.style.cursor = 'crosshair';

  hoverOverlay.addEventListener('mousemove', (ev) => {
    const svgRect = svg.getBoundingClientRect();
    const relX = ((ev.clientX - svgRect.left) / svgRect.width) * W;
    const yr = Math.max(0, Math.min(30, Math.round(((relX - pad.left) / plotW) * 30)));
    const pt = res.series[yr];
    const parentRect = svg.parentElement.getBoundingClientRect();
    tooltip.classList.remove('hidden');
    tooltip.innerHTML = `
      <div class="tooltip-title">第 ${pt.year} 年試算結果</div>
      <div class="tooltip-row"><span>買房淨資產</span><strong class="mono">${fmtWan(pt.buyerNetWorth)} 萬</strong></div>
      <div class="tooltip-row"><span>租房＋投資淨資產</span><strong class="mono">${fmtWan(pt.renterNetWorth)} 萬</strong></div>
      <div class="tooltip-row"><span>預估房屋市值</span><strong class="mono">${fmtWan(pt.homeValue)} 萬</strong></div>
      <div class="tooltip-row"><span>剩餘房貸本金</span><strong class="mono">${fmtWan(pt.remainingLoan)} 萬</strong></div>
      <div class="tooltip-row"><span>當年估算月租</span><strong class="mono">NT$${fmtInt(Math.round(pt.annualRent / 12))}</strong></div>`;
    const left = Math.min(parentRect.width - 215, Math.max(8, ev.clientX - parentRect.left + 12));
    const top = Math.min(parentRect.height - 140, Math.max(4, ev.clientY - parentRect.top - 10));
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  });
  hoverOverlay.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
  svg.appendChild(hoverOverlay);
}

// ---------------- Detail Modal & District Table ----------------

function openDetailModal(d) {
  const modal = document.getElementById('detail-modal');
  document.getElementById('detail-region').textContent = `${d.region}地區・${d.city}`;
  document.getElementById('detail-title').textContent = `${d.city} ${d.district}`;

  const tracksHtml = ['all_lvr', 'market_only', 'social_housing', 'moi_subsidy']
    .map((tr) => {
      const m = applyYieldMode(d.tracks[tr]);
      if (!m) {
        if (tr === 'moi_subsidy') {
          return `
            <div class="detail-stat">
              <span>${TRACK_LABELS[tr]}</span>
              <strong class="mono na-text">N/A（尚未匯入此區表三單價）</strong>
              <span>可匯入國土署表三 PDF 補齊</span>
            </div>`;
        }
        return '';
      }
      return `
        <div class="detail-stat">
          <span>${TRACK_LABELS[tr]}</span>
          <strong class="mono" style="color:var(--accent)">${m.active_yield_pct.toFixed(2)}% / ${m.active_pr_years.toFixed(1)}年</strong>
          <span class="mono">租 ${fmtInt(m.rent_unit_median)} 元/坪 (Q25 ${fmtInt(m.rent_unit_q25)}–Q75 ${fmtInt(m.rent_unit_q75)})</span>
          <span class="mono">${m.source_note || `樣本：買 ${m.sale_count} / 租 ${m.rent_count}`}</span>
        </div>`;
    })
    .filter(Boolean)
    .join('');

  // Task 5: Explicit side-by-side LVR vs MOI Subsidy comparison block
  const lvrAll = d.tracks.all_lvr;
  const lvrMkt = d.tracks.market_only;
  const moi = d.tracks.moi_subsidy;
  let subsidyCmpHtml = '';
  if (moi && lvrAll) {
    const diffAll = ((moi.rent_unit_median - lvrAll.rent_unit_median) / lvrAll.rent_unit_median) * 100;
    const diffMkt = lvrMkt
      ? ((moi.rent_unit_median - lvrMkt.rent_unit_median) / lvrMkt.rent_unit_median) * 100
      : null;
    subsidyCmpHtml = `
      <div class="detail-section">
        <h4>實價租賃 vs. 國土署租金補貼統計 對照</h4>
        <div class="detail-grid-2">
          <div class="detail-stat">
            <span>國土署補貼單價 vs. 全體實價租賃</span>
            <strong class="mono">${fmtInt(moi.rent_unit_median)} vs. ${fmtInt(lvrAll.rent_unit_median)} 元/坪 (${diffAll >= 0 ? '+' : ''}${diffAll.toFixed(1)}%)</strong>
            <span>${moi.source_note || '國土署 115H1 表三'}</span>
          </div>
          <div class="detail-stat">
            <span>國土署補貼單價 vs. 一般市場實價</span>
            <strong class="mono">${diffMkt !== null ? `${fmtInt(moi.rent_unit_median)} vs. ${fmtInt(lvrMkt.rent_unit_median)} 元/坪 (${diffMkt >= 0 ? '+' : ''}${diffMkt.toFixed(1)}%)` : 'N/A'}</strong>
            <span>${d.moi_total_ref ? `表一月租總價參考：套房 ${d.moi_total_ref.studio ? fmtInt(d.moi_total_ref.studio) + '元' : 'N/A'}` : '註：補貼單價為專有實坪，不含公設'}</span>
          </div>
        </div>
      </div>`;
  } else {
    subsidyCmpHtml = `
      <div class="detail-section">
        <h4>實價租賃 vs. 國土署租金補貼統計 對照</h4>
        <div class="detail-stat">
          <span>國土署租金補貼單價</span>
          <strong class="mono na-text">N/A</strong>
          <span>${d.moi_total_ref ? `表一公開月租總價參考：${Object.entries(d.moi_total_ref).map(([k, v]) => `${k === 'studio' ? '獨立套房' : '分租套雅房'} NT$${fmtInt(v)}`).join('・')}` : '此行政區尚未匯入表三租金單價資料。'}</span>
        </div>
      </div>`;
  }

  const mCur = getMetricsForItem(d) || applyYieldMode(d.tracks.all_lvr);
  const trForBreakdowns = state.track === 'moi_subsidy' ? 'all_lvr' : state.track;

  const makeRows = (obj) =>
    Object.entries(obj || {})
      .map(([k, trMap]) => {
        const m = applyYieldMode(trMap[trForBreakdowns] || trMap.all_lvr);
        if (!m) return '';
        return `<tr>
          <td>${k}</td>
          <td class="num mono">${m.active_yield_pct.toFixed(2)}%</td>
          <td class="num mono">${m.active_pr_years.toFixed(1)} 年</td>
          <td class="num mono">${fmtWan(m.sale_unit_median)} 萬/坪</td>
          <td class="num mono">${fmtInt(m.rent_unit_median)} 元/坪</td>
          <td class="num mono">${m.sale_count} / ${m.rent_count}</td>
        </tr>`;
      })
      .filter(Boolean)
      .join('');

  const btypeRows = makeRows(d.by_btype);
  const ageRows = makeRows(d.by_age);
  const areaRows = makeRows(d.by_area);

  document.getElementById('detail-body').innerHTML = `
    <div class="detail-section">
      <h4>買賣單價四分位數（每坪純住宅）</h4>
      <div class="detail-grid-3">
        <div class="detail-stat"><span>25 分位 (Q25)</span><strong class="mono">${mCur ? fmtWan(mCur.sale_unit_q25) + ' 萬/坪' : 'N/A'}</strong></div>
        <div class="detail-stat"><span>中位數 (Median)</span><strong class="mono">${mCur ? fmtWan(mCur.sale_unit_median) + ' 萬/坪' : 'N/A'}</strong></div>
        <div class="detail-stat"><span>75 分位 (Q75)</span><strong class="mono">${mCur ? fmtWan(mCur.sale_unit_q75) + ' 萬/坪' : 'N/A'}</strong></div>
      </div>
    </div>
    ${subsidyCmpHtml}
    <div class="detail-section">
      <h4>多軌租金口徑對照（${yieldModeLabel()}）</h4>
      <div class="detail-grid-2">${tracksHtml}</div>
    </div>
    ${btypeRows ? `
    <div class="detail-section">
      <h4>依建物型態拆解</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>建物型態</th><th class="num">${yieldModeLabel()}</th><th class="num">回本年數</th><th class="num">房價單價</th><th class="num">租金單價</th><th class="num">樣本(買/租)</th></tr></thead>
          <tbody>${btypeRows}</tbody>
        </table>
      </div>
    </div>` : ''}
    ${ageRows ? `
    <div class="detail-section">
      <h4>依屋齡拆解（10年內 / 10–30年 / 30年以上）</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>屋齡區間</th><th class="num">${yieldModeLabel()}</th><th class="num">回本年數</th><th class="num">房價單價</th><th class="num">租金單價</th><th class="num">樣本(買/租)</th></tr></thead>
          <tbody>${ageRows}</tbody>
        </table>
      </div>
    </div>` : ''}
    ${areaRows ? `
    <div class="detail-section">
      <h4>依坪數區間拆解（去車位純住宅坪數）</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>坪數區間</th><th class="num">${yieldModeLabel()}</th><th class="num">回本年數</th><th class="num">房價單價</th><th class="num">租金單價</th><th class="num">樣本(買/租)</th></tr></thead>
          <tbody>${areaRows}</tbody>
        </table>
      </div>
    </div>` : ''}`;

  modal.classList.remove('hidden');
}

function renderTable(filteredDistricts) {
  const tbody = document.getElementById('district-tbody');
  const validCount = filteredDistricts.filter((d) => d.m).length;
  document.getElementById('table-count').textContent =
    state.track === 'moi_subsidy'
      ? `${validCount} 區有單價 / 共 ${filteredDistricts.length} 區`
      : `${filteredDistricts.length} 區`;

  if (!filteredDistricts.length) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;padding:28px;color:var(--ink-muted);">查無符合篩選條件的行政區，請調整搜尋字詞或放寬樣本信賴度。</td></tr>`;
    return;
  }

  tbody.innerHTML = filteredDistricts
    .map((d, idx) => {
      const m = d.m;
      const inCompare = state.compareIds.includes(d.id);
      const moi = d.tracks.moi_subsidy;
      const baseRent = d.tracks.all_lvr?.rent_unit_median;

      let moiCell = `<span class="na-text">N/A</span>`;
      if (moi) {
        const diffPct = baseRent ? ((moi.rent_unit_median - baseRent) / baseRent) * 100 : null;
        const diffSpan =
          diffPct !== null
            ? `<span class="diff-pill ${diffPct >= 0 ? 'diff-up' : 'diff-down'}">${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(0)}%</span>`
            : '';
        moiCell = `<span class="mono">${fmtInt(moi.rent_unit_median)}</span>${diffSpan}`;
      }

      if (!m) {
        return `
          <tr data-id="${d.id}">
            <td class="mono">${idx + 1}</td>
            <td><strong>${d.city}</strong> ${d.district}</td>
            <td class="num"><span class="na-text">N/A</span></td>
            <td class="num"><span class="na-text">N/A</span></td>
            <td class="num mono">${d.tracks.all_lvr ? fmtWan(d.tracks.all_lvr.sale_unit_median) : 'N/A'}</td>
            <td class="num"><span class="na-text">N/A</span></td>
            <td class="num">${moiCell}</td>
            <td class="num"><span class="na-text">--</span></td>
            <td><span class="conf-pill conf-low">無補貼單價</span></td>
            <td class="center"><button type="button" class="pk-btn ${inCompare ? 'in-compare' : ''}" data-pk="${d.id}">${inCompare ? '已加入' : '+ 比較'}</button></td>
          </tr>`;
      }

      return `
        <tr data-id="${d.id}">
          <td class="mono">${idx + 1}</td>
          <td><strong>${d.city}</strong> ${d.district}</td>
          <td class="num"><span class="yield-badge mono" style="${yieldBadgeStyle(m.active_yield_pct)}">${m.active_yield_pct.toFixed(2)}%</span></td>
          <td class="num mono">${m.active_pr_years.toFixed(1)} 年</td>
          <td class="num mono">${fmtWan(m.sale_unit_median)}</td>
          <td class="num mono">${fmtInt(m.rent_unit_median)}</td>
          <td class="num">${moiCell}</td>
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

function populateDistrictSelects() {
  const byCity = new Map();
  for (const d of state.data.districts) {
    if (!byCity.has(d.city)) byCity.set(d.city, []);
    byCity.get(d.city).push(d);
  }
  const html = [...byCity.entries()]
    .map(
      ([city, list]) =>
        `<optgroup label="${city}">${list
          .map((d) => `<option value="${d.id}">${d.city} ${d.district}</option>`)
          .join('')}</optgroup>`
    )
    .join('');

  const hcSel = document.getElementById('hc-district');
  const simSel = document.getElementById('sim-district');
  hcSel.innerHTML = html;
  simSel.innerHTML = html;

  const defaultDist = state.compareIds[0] || '臺北市_大安區';
  if (state.data.districts.some((d) => d.id === defaultDist)) {
    hcSel.value = defaultDist;
    simSel.value = defaultDist;
    state.simDistrictId = defaultDist;
  }
}

function exportFilteredCsv(filteredDistricts) {
  const headers = [
    '排名', '縣市', '行政區', '區域', '租金口徑', '投報口徑',
    `${yieldModeLabel()}(%)`, '房價租金比(年)', '買賣中位數(元/坪)',
    '租金中位數(元/坪/月)', '國土署補貼單價(元/坪/月)', '買賣樣本數', '租賃樣本數', '信賴度',
  ];
  const lines = [headers.join(',')];
  filteredDistricts.forEach((d, idx) => {
    const m = d.m;
    const moiVal = d.tracks.moi_subsidy?.rent_unit_median ?? '';
    lines.push([
      idx + 1,
      d.city,
      d.district,
      d.region,
      TRACK_LABELS[state.track],
      yieldModeLabel(),
      m ? m.active_yield_pct.toFixed(2) : 'N/A',
      m ? m.active_pr_years.toFixed(1) : 'N/A',
      m ? m.sale_unit_median : (d.tracks.all_lvr?.sale_unit_median ?? 'N/A'),
      m ? m.rent_unit_median : 'N/A',
      moiVal || 'N/A',
      m ? m.sale_count : '',
      m ? m.rent_count : '',
      m ? CONF_LABELS[m.confidence] : '無資料',
    ].join(','));
  });
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tw_rent_price_ratio_${state.track}_${state.yieldMode}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function renderAll() {
  syncControlsFromState();
  syncUrlFromState();
  renderMoiTrackBanner();
  const filtered = getFilteredDistricts();
  renderKpis(filtered);
  renderMap();
  renderHealthCheckSummary();
  renderScatter(filtered);
  renderTrend();
  renderCountyBars();
  renderCompareCards();
  renderTable(filtered);
}

// ---------------- Event Bindings ----------------

function bindEvents() {
  document.querySelectorAll('#track-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.track = btn.dataset.track;
      renderAll();
    });
  });

  document.querySelectorAll('#yield-mode-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.yieldMode = btn.dataset.ymode;
      renderAll();
    });
  });

  document.getElementById('net-vacancy').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 4) {
      state.vacancyMonths = v;
      renderAll();
    }
  });

  document.getElementById('net-expense').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 40) {
      state.expensePct = v;
      renderAll();
    }
  });

  document.getElementById('net-reset-btn').addEventListener('click', () => {
    state.vacancyMonths = 1.0;
    state.expensePct = 10;
    renderAll();
  });

  document.querySelectorAll('#metric-segmented .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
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
      state.area = 'all';
    }
    renderAll();
  });

  document.getElementById('filter-age').addEventListener('change', (e) => {
    state.age = e.target.value;
    if (state.age !== 'all') state.btype = 'all';
    renderAll();
  });

  document.getElementById('filter-area').addEventListener('change', (e) => {
    state.area = e.target.value;
    if (state.area !== 'all') state.btype = 'all';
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

  // Task 2: Fuzzy search + clear button
  document.getElementById('district-search').addEventListener('input', (e) => {
    state.search = e.target.value;
    renderAll();
  });

  document.getElementById('clear-search-btn').addEventListener('click', () => {
    state.search = '';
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

  // Task 3: Share URL button
  document.getElementById('share-url-btn').addEventListener('click', async () => {
    const btn = document.getElementById('share-url-btn');
    syncUrlFromState();
    try {
      await navigator.clipboard.writeText(window.location.href);
      btn.textContent = '已複製目前視角連結 ✓';
      btn.classList.add('copied');
      setTimeout(() => {
        btn.textContent = '複製分享視角連結';
        btn.classList.remove('copied');
      }, 2200);
    } catch {
      window.prompt('請複製以下分享網址：', window.location.href);
    }
  });

  // Task 7: Property Health Check form
  document.getElementById('health-check-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const errEl = document.getElementById('hc-error');
    const districtId = document.getElementById('hc-district').value;
    const saleWan = parseFloat(document.getElementById('hc-sale-wan').value);
    const rent = parseFloat(document.getElementById('hc-rent').value);

    if (!Number.isFinite(saleWan) || saleWan <= 0 || !Number.isFinite(rent) || rent <= 0) {
      errEl.textContent = '請輸入大於 0 的每坪買價（萬元）與每坪月租（元）。';
      errEl.classList.remove('hidden');
      return;
    }
    if (saleWan > 500 || rent > 10000) {
      errEl.textContent = '輸入數值超出台灣一般住宅合理範圍（買價請填「萬元/坪」、月租請填「元/坪」）。';
      errEl.classList.remove('hidden');
      return;
    }
    errEl.classList.add('hidden');
    state.healthCheck = { districtId, saleWan, rent };
    renderAll();
  });

  document.getElementById('hc-clear-btn').addEventListener('click', () => {
    state.healthCheck = null;
    document.getElementById('hc-error').classList.add('hidden');
    renderAll();
  });

  // Task 8: Buy-vs-Rent Simulator events
  document.getElementById('sim-district').addEventListener('change', (e) => {
    loadDistrictIntoSimulator(e.target.value);
  });
  document.getElementById('sim-ping').addEventListener('input', () => {
    if (!state.simCustom) {
      loadDistrictIntoSimulator(state.simDistrictId);
    } else {
      renderSimulator();
    }
  });
  for (const id of [
    'sim-price-wan', 'sim-rent', 'sim-down-pct', 'sim-mortgage-rate',
    'sim-loan-years', 'sim-invest-return', 'sim-rent-growth', 'sim-price-growth',
  ]) {
    document.getElementById(id).addEventListener('input', () => {
      if (id === 'sim-price-wan' || id === 'sim-rent') state.simCustom = true;
      renderSimulator();
    });
  }
  document.getElementById('sim-reset-btn').addEventListener('click', () => {
    document.getElementById('sim-ping').value = DEFAULT_SIM_PARAMS.ping;
    document.getElementById('sim-down-pct').value = DEFAULT_SIM_PARAMS.downPct;
    document.getElementById('sim-mortgage-rate').value = DEFAULT_SIM_PARAMS.mortgageRate;
    document.getElementById('sim-loan-years').value = String(DEFAULT_SIM_PARAMS.loanYears);
    document.getElementById('sim-invest-return').value = DEFAULT_SIM_PARAMS.investReturn;
    document.getElementById('sim-rent-growth').value = DEFAULT_SIM_PARAMS.rentGrowth;
    document.getElementById('sim-price-growth').value = DEFAULT_SIM_PARAMS.priceGrowth;
    loadDistrictIntoSimulator(state.simDistrictId);
  });

  // Modal close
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
  readStateFromUrl();
  bindEvents();
  const [summaryRes, mapRes] = await Promise.all([
    fetch('./data/summary.json'),
    fetch('./data/tw_county_svg.json'),
  ]);
  state.data = await summaryRes.json();
  state.mapSvg = await mapRes.json();

  renderHeaderMeta();
  populateDistrictSelects();
  loadDistrictIntoSimulator(state.simDistrictId);
  renderAll();
}

init().catch((err) => {
  console.error(err);
  document.getElementById('meta-period').textContent = '資料載入失敗，請確認已執行 pipeline/run_all.py';
});
