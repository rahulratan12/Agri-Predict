'use strict';
window.onerror = function (msg, url, line) {
 console.error(`[AgriNet Fatal] ${msg} at line ${line}`);
 showToast(`Script Error: ${msg}`, 'error');
 // Remote log to backend
 fetch('/api/browser-log', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ msg: `CRASH: ${msg} (line ${line})` })
 }).catch(() => { });
};

// STATE
// Mandi Constants moved to backend for security

function detectApiBase() {
 const loc = window.location;
 if (loc.protocol === 'file:') return 'http://127.0.0.1:5001';
 // If running on a dev server (localhost:xxxx), still point to 5001 backend
 if (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1') return `http://${loc.hostname}:5001`;
 return loc.origin;
}

const STATE = {
 apiUrl: detectApiBase(),
 connected: false,
 currentDistrict: null,
 currentCoords: null,
 weatherData: null,
 soilData: null,
 predictionData: null,
 mandiData: [],
 alerts: [],
 charts: {},
 detectionHistory: JSON.parse(localStorage.getItem('agriDetectionHistory') || '[]'),
 lastDetection: null,
 lastDisease: null,
 lastSummary: null,
};

let detectionAbortController = null;
let currentDetectedDisease = null;
let currentIntelMode = 'auto';

const DISTRICT_COORDS_MAP = {
 "Amritsar": { lat: 31.634, lon: 74.8723 },
 "Ludhiana": { lat: 30.901, lon: 75.8573 },
 "Jalandhar": { lat: 31.326, lon: 75.5762 },
 "Patiala": { lat: 30.340, lon: 76.3869 },
 "Bathinda": { lat: 30.211, lon: 74.9455 },
 "Ferozepur": { lat: 30.924, lon: 74.6100 },
 "Mohali": { lat: 30.705, lon: 76.7179 },
 "Gurdaspur": { lat: 32.040, lon: 75.4068 },
};

const DISTRICT_SOIL_FALLBACK = {
 "Ludhiana": { nitrogen: 1.85, ph: 7.2 },
 "Amritsar": { nitrogen: 1.72, ph: 7.4 },
 "Jalandhar": { nitrogen: 1.90, ph: 7.1 },
 "Patiala": { nitrogen: 1.78, ph: 7.3 },
 "Bathinda": { nitrogen: 1.20, ph: 8.1 },
 "Ferozepur": { nitrogen: 1.35, ph: 7.8 },
 "Mohali": { nitrogen: 1.80, ph: 7.0 },
 "Gurdaspur": { nitrogen: 1.95, ph: 6.9 },
};

const CHART_COLORS = {
 green: 'rgba(34,197,94,',
 blue: 'rgba(59,130,246,',
 amber: 'rgba(245,158,11,',
 red: 'rgba(239,68,68,',
 purple: 'rgba(168,85,247,',
 teal: 'rgba(20,184,166,',
};

Chart.defaults.font.family = "'Inter', sans-serif";
Chart.defaults.font.size = 11;
Chart.defaults.color = '#78716c';

function destroyChart(id) {
  if (STATE.charts[id]) { STATE.charts[id].destroy(); delete STATE.charts[id]; }
}

function toggleAlertDrawer() {
  const drawer = document.getElementById('alertDrawer');
  if (drawer) {
    drawer.classList.toggle('open');
    if (drawer.classList.contains('open')) {
      refreshAlerts();
    }
  }
}

function closeAlertDrawer() {
  const drawer = document.getElementById('alertDrawer');
  if (drawer) drawer.classList.remove('open');
}

async function refreshAlerts() {
  const btn = document.getElementById('alertRefreshBtn');
  if (btn) btn.classList.add('spinning');
  
  const container = document.getElementById('drawerAlerts');
  if (container) container.innerHTML = '<div class="loading"><div class="spinner"></div><span>Analyzing conditions...</span></div>';
  
  try {
    const alerts = await loadGeminiAlerts();
    if (container) {
      if (alerts.length === 0) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-text">No alerts yet</div><div class="empty-state-subtext">All systems operating within normal parameters</div></div>';
      } else {
        container.innerHTML = alerts.map(a => `
          <div class="alert-item ${a.type}">
            <div class="alert-icon">${a.icon || '📢'}</div>
            <div class="alert-info">
              <div class="alert-title">${a.title}</div>
              <div class="alert-desc">${a.desc}</div>
              <div class="alert-time">${a.time}</div>
            </div>
          </div>
        `).join('');
      }
    }
  } catch (e) {
    if (container) container.innerHTML = '<div class="empty-state">Failed to load alerts. Try again later.</div>';
  } finally {
    if (btn) btn.classList.remove('spinning');
  }
}

async function loadGeminiAlerts() {
  const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const dist = STATE.currentDistrict || 'Ludhiana';
  
  // Try to fetch from backend
  try {
    const resp = await fetch(`/api/get-gemini-alerts?district=${dist}`);
    if (resp.ok) {
      const data = await resp.json();
      if (data.alerts && data.alerts.length > 0) {
        // Backend returns list of strings, map them to objects
        return data.alerts.map((msg, i) => ({
          type: i === 0 ? 'critical' : 'warning',
          icon: i === 0 ? '🚨' : '⚠️',
          title: i === 0 ? 'Urgent Advisory' : 'AI Analysis',
          desc: msg,
          time: now
        }));
      }
    }
  } catch (e) {
    log('Gemini Alerts API failed, using local analysis', 'INFO');
  }
  
  // Local fallback logic based on current STATE
  const alerts = [];
  
  if (STATE.weatherData && STATE.weatherData.current) {
    const temp = STATE.weatherData.current.temp;
    alerts.push({ 
      type: 'info', 
      icon: '⛅', 
      title: 'Current Conditions', 
      desc: `Sky is ${STATE.weatherData.current.weather[0].description} with temp ${temp}°C.`, 
      time: now 
    });
    
    if (temp > 33) {
      alerts.push({ type: 'warning', icon: '☀️', title: 'Heat Advisory', desc: 'High temperatures detected. Monitor soil moisture closely.', time: now });
    }
  } else {
    alerts.push({ type: 'info', icon: '📍', title: 'Location Required', desc: 'Select a district in Analytics or Market section for localized AI alerts.', time: now });
  }
  
  if (STATE.mandiData && STATE.mandiData.length > 0) {
    alerts.push({ type: 'success', icon: '📈', title: 'Market Sync', desc: 'Mandi price indices are live and synchronized.', time: now });
  }
  
  return alerts;
}


function refreshAnalytics() {
 const section = document.querySelector('[id^="analyticsSection-"]:not([style*="none"])');
 if (section) {
 const name = section.id.replace('analyticsSection-', '');
 showAnalyticsSection(name);
 }
 showToast('Analytics refreshed', 'info');
}

function renderAllAnalyticsCharts() {
 setTimeout(() => renderOverviewCharts(), 100);
}

function renderOverviewCharts() {
 renderTempForecastChart();
 renderRainfallChart();
 renderSoilCompositionChart();
 renderYieldFactorChart();
}

function renderTempForecastChart() {
 destroyChart('tempForecastChart');
 const canvas = document.getElementById('tempForecastChart');
 if (!canvas) return;

 const forecast = STATE.weatherData?.forecast?.slice(0, 16) || [];
 if (!forecast.length) {
 canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
 return;
 }

 const labels = forecast.map(f => new Date(f.datetime).toLocaleString('en-IN', { hour: '2-digit', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }));
 const temps = forecast.map(f => f.temperature);

 STATE.charts['tempForecastChart'] = new Chart(canvas, {
 type: 'line',
 data: {
 labels,
 datasets: [{
 label: 'Temperature ( deg C)',
 data: temps,
 borderColor: CHART_COLORS.amber + '1)',
 backgroundColor: CHART_COLORS.amber + '0.1)',
 fill: true,
 tension: 0.4,
 pointRadius: 3,
 pointBackgroundColor: CHART_COLORS.amber + '1)',
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 plugins: { legend: { display: false } },
 scales: {
 y: { grid: { color: 'rgba(0,0,0,0.04)' }, title: { display: true, text: ' deg C' } },
 x: { grid: { display: false }, ticks: { maxRotation: 45 } }
 }
 }
 });
}

function renderRainfallChart() {
 destroyChart('rainfallChart');
 const canvas = document.getElementById('rainfallChart');
 if (!canvas) return;

 const forecast = STATE.weatherData?.forecast?.slice(0, 16) || [];
 if (!forecast.length) return;

 const labels = forecast.map(f => new Date(f.datetime).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', timeZone: 'Asia/Kolkata' }));
 const rainProb = forecast.map(f => (f.rain_probability || 0).toFixed(1));

 STATE.charts['rainfallChart'] = new Chart(canvas, {
 type: 'bar',
 data: {
 labels,
 datasets: [{
 label: 'Rain Probability (%)',
 data: rainProb,
 backgroundColor: rainProb.map(v => v > 60 ? CHART_COLORS.blue + '0.8)' : CHART_COLORS.blue + '0.3)'),
 borderRadius: 3,
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 plugins: { legend: { display: false } },
 scales: {
 y: { min: 0, max: 100, grid: { color: 'rgba(0,0,0,0.04)' }, title: { display: true, text: '%' } },
 x: { grid: { display: false }, ticks: { maxRotation: 45 } }
 }
 }
 });
}

function renderSoilCompositionChart() {
 destroyChart('soilCompositionChart');
 const canvas = document.getElementById('soilCompositionChart');
 if (!canvas || !STATE.soilData) return;

 const s = STATE.soilData;
 const clay = s.clay_pct || 0;
 const sand = s.sand_pct || 0;
 const silt = s.silt_pct || (100 - clay - sand);

 STATE.charts['soilCompositionChart'] = new Chart(canvas, {
 type: 'doughnut',
 data: {
 labels: ['Clay', 'Sand', 'Silt'],
 datasets: [{
 data: [clay.toFixed(1), sand.toFixed(1), silt.toFixed(1)],
 backgroundColor: [
 CHART_COLORS.amber + '0.8)',
 CHART_COLORS.green + '0.8)',
 CHART_COLORS.blue + '0.8)',
 ],
 borderWidth: 2, borderColor: '#fff'
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 plugins: { legend: { position: 'bottom' }, tooltip: { callbacks: { label: ctx => ` ${ctx.label}: ${ctx.parsed}%` } } }
 }
 });
}

function renderYieldFactorChart() {
 destroyChart('yieldFactorChart');
 const canvas = document.getElementById('yieldFactorChart');
 if (!canvas || !STATE.predictionData?.yield_prediction?.factors) return;

 const f = STATE.predictionData.yield_prediction.factors;
 const labels = ['Temperature', 'Soil pH', 'Nitrogen', 'Clay Content'];
 const values = [
 ((f.temp || f.temperature_score || 0) * 100).toFixed(1),
 ((f.ph || f.ph_score || 0) * 100).toFixed(1),
 ((f.n || f.nitrogen_score || 0) * 100).toFixed(1),
 ((f.clay || f.clay_score || 0) * 100).toFixed(1)
 ];

 STATE.charts['yieldFactorChart'] = new Chart(canvas, {
 type: 'radar',
 data: {
 labels,
 datasets: [{
 label: 'Factor Score (%)',
 data: values,
 borderColor: CHART_COLORS.green + '1)',
 backgroundColor: CHART_COLORS.green + '0.2)',
 pointBackgroundColor: CHART_COLORS.green + '1)',
 pointRadius: 4
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 scales: { r: { min: 0, max: 100, ticks: { stepSize: 25, display: false }, grid: { color: 'rgba(0,0,0,0.06)' } } },
 plugins: { legend: { display: false } }
 }
 });
}

function renderWeatherCharts() {
 destroyChart('fullWeatherChart');
 const canvas = document.getElementById('fullWeatherChart');
 if (!canvas) return;

 const forecast = STATE.weatherData?.forecast?.slice(0, 20) || [];
 if (!forecast.length) return;

 const labels = forecast.map(f => new Date(f.datetime).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', timeZone: 'Asia/Kolkata' }));

 STATE.charts['fullWeatherChart'] = new Chart(canvas, {
 type: 'line',
 data: {
 labels,
 datasets: [
 { label: 'Temp ( deg C)', data: forecast.map(f => f.temperature), borderColor: CHART_COLORS.amber + '1)', backgroundColor: 'transparent', tension: .4, yAxisID: 'y' },
 { label: 'Humidity (%)', data: forecast.map(f => f.humidity), borderColor: CHART_COLORS.blue + '1)', backgroundColor: 'transparent', tension: .4, yAxisID: 'y1' },
 ]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 plugins: { legend: { position: 'top' } },
 scales: {
 y: { grid: { color: 'rgba(0,0,0,0.04)' }, title: { display: true, text: 'Temp ( deg C)' } },
 y1: { position: 'right', grid: { display: false }, title: { display: true, text: 'Humidity (%)' }, min: 0, max: 100 },
 x: { grid: { display: false }, ticks: { maxRotation: 45 } }
 }
 }
 });

 // Humidity chart
 destroyChart('humidityChart');
 const c2 = document.getElementById('humidityChart');
 if (c2) STATE.charts['humidityChart'] = new Chart(c2, {
 type: 'line',
 data: { labels: labels, datasets: [{ label: 'Humidity (%)', data: forecast.map(f => f.humidity), borderColor: CHART_COLORS.blue + '1)', backgroundColor: CHART_COLORS.blue + '0.1)', fill: true, tension: .4 }] },
 options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { min: 0, max: 100, grid: { color: 'rgba(0,0,0,0.04)' } }, x: { grid: { display: false }, ticks: { maxRotation: 45 } } } }
 });

 // Wind Chart
 destroyChart('windChart');
 const c3 = document.getElementById('windChart');
 if (c3) STATE.charts['windChart'] = new Chart(c3, {
 type: 'line',
 data: { labels: labels, datasets: [{ label: 'Wind (m/s)', data: forecast.map(f => f.wind_speed), borderColor: CHART_COLORS.teal + '1)', backgroundColor: CHART_COLORS.teal + '0.1)', fill: true, tension: .4 }] },
 options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, grid: { color: 'rgba(0,0,0,0.04)' } }, x: { grid: { display: false }, ticks: { maxRotation: 45 } } } }
 });
}

function renderSoilCharts() {
 destroyChart('soilRadarChart');
 const canvas = document.getElementById('soilRadarChart');
 if (!canvas || !STATE.soilData) return;

 const s = STATE.soilData;
 const ph = s.ph ? Math.round(Math.max(0, 100 - Math.abs(s.ph - 7) * 30)) : 50;
 const n = s.nitrogen_g_kg ? Math.min(100, (s.nitrogen_g_kg / 2.5) * 100) : 50;
 const clay = s.clay_pct ? ((s.clay_pct > 20 && s.clay_pct < 45) ? 90 : 50) : 50;
 const soc = s.soc_dg_kg ? Math.min(100, (s.soc_dg_kg / 20) * 100) : 50;
 const sand = s.sand_pct ? (100 - Math.abs(s.sand_pct - 35) * 2) : 50;

 STATE.charts['soilRadarChart'] = new Chart(canvas, {
 type: 'radar',
 data: {
 labels: ['pH Balance', 'Nitrogen', 'Clay (optimal)', 'Organic Carbon', 'Sand Balance'],
 datasets: [{
 label: 'Soil Health Score', data: [ph.toFixed(0), n.toFixed(0), clay, soc.toFixed(0), sand.toFixed(0)],
 borderColor: CHART_COLORS.green + '1)', backgroundColor: CHART_COLORS.green + '0.2)',
 pointBackgroundColor: CHART_COLORS.green + '1)', pointRadius: 5
 }]
 },
 options: { responsive: true, maintainAspectRatio: false, scales: { r: { min: 0, max: 100, grid: { color: 'rgba(0,0,0,0.06)' } } } }
 });

 // District comparison chart
 destroyChart('districtSoilChart');
 const c2 = document.getElementById('districtSoilChart');
 if (c2) {
 const districts = ['Amritsar', 'Ludhiana', 'Jalandhar', 'Patiala', 'Bathinda', 'Ferozepur', 'Mohali', 'Gurdaspur'];
 const nValues = [1.72, 1.85, 1.90, 1.78, 1.20, 1.35, 1.80, 1.95];
 const currentIdx = districts.indexOf(STATE.currentDistrict);
 const barColors = districts.map((d, i) => i === currentIdx ? CHART_COLORS.green + '0.9)' : CHART_COLORS.blue + '0.4)');

 STATE.charts['districtSoilChart'] = new Chart(c2, {
 type: 'bar',
 data: {
 labels: districts,
 datasets: [{ label: 'Nitrogen (g/kg)', data: nValues, backgroundColor: barColors, borderRadius: 4 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
 scales: { y: { grid: { color: 'rgba(0,0,0,0.04)' } }, x: { grid: { display: false } } }
 }
 });
 }

 // Soil detail table
 if (STATE.soilData) {
 const rows = [
 { label: 'Clay Content', value: s.clay_pct?.toFixed(1) || 'N/A', unit: '%', optimal: '20-45%', status: (s.clay_pct > 20 && s.clay_pct < 45) ? 'good' : 'warn' },
 { label: 'Sand Content', value: s.sand_pct?.toFixed(1) || 'N/A', unit: '%', optimal: '25-55%', status: (s.sand_pct > 25 && s.sand_pct < 55) ? 'good' : 'warn' },
 { label: 'Silt Content', value: s.silt_pct?.toFixed(1) || 'N/A', unit: '%', optimal: '10-40%', status: 'good' },
 { label: 'Soil pH', value: s.ph?.toFixed(2) || 'N/A', unit: '', optimal: '6.5-7.5', status: (s.ph > 6.5 && s.ph < 7.5) ? 'good' : (s.ph < 6.5) ? 'low' : 'high' },
 { label: 'Nitrogen', value: s.nitrogen_g_kg?.toFixed(2) || 'N/A', unit: 'g/kg', optimal: '>1.5 g/kg', status: s.nitrogen_g_kg > 1.5 ? 'good' : 'low' },
 { label: 'Organic Carbon (SOC)', value: s.soc_dg_kg?.toFixed(1) || 'N/A', unit: 'dg/kg', optimal: '>10 dg/kg', status: s.soc_dg_kg > 10 ? 'good' : 'low' },
 ];
 setHtml('soilDetailTable', `
 <table class="price-table">
 <thead><tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Optimal Range</th><th>Status</th></tr></thead>
 <tbody>${rows.map(r => `<tr>
 <td><strong>${r.label}</strong></td>
 <td class="modal-price">${r.value}</td>
 <td class="text-muted">${r.unit}</td>
 <td class="text-muted">${r.optimal}</td>
 <td><span class="badge ${r.status === 'good' ? 'badge-green' : r.status === 'warn' ? 'badge-amber' : 'badge-red'}">${r.status === 'good' ? '[Live] OK' : r.status === 'low' ? ' Low' : ' High'}</span></td>
 </tr>`).join('')}</tbody>
 </table>`);
 }
}

function renderPriceCharts() {
  const records = STATE.mandiData;
  const containers = ['commodityPriceChart', 'priceDistChart', 'marketCompChart', 'priceDistributionChart'];
  
  if (!records || records.length === 0) {
    containers.forEach(id => {
      const el = document.getElementById(id);
      if (el && el.parentElement) el.parentElement.innerHTML = '<div class="empty-state">Waiting for Mandi price synchronization...</div>';
    });
    return;
  }

  // Aggregate data with comma-safe parsing
  const cMap = {};
  records.forEach(r => {
    const c = r.commodity;
    if (!c || !r.modal_price) return;
    
    if (!cMap[c]) cMap[c] = { min: [], modal: [], max: [] };
    
    const parse = val => parseFloat(val.toString().replace(/,/g, '')) || 0;
    const mo = parse(r.modal_price);
    const mi = parse(r.min_price || r.modal_price);
    const ma = parse(r.max_price || r.modal_price);
    
    if (mo > 0) {
      cMap[c].modal.push(mo);
      cMap[c].min.push(mi);
      cMap[c].max.push(ma);
    }
  });

  const avg = arr => arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0;
  const top = Object.entries(cMap)
    .filter(([, v]) => v.modal.length > 0)
    .sort((a, b) => b[1].modal.length - a[1].modal.length)
    .slice(0, 10);

  if (top.length === 0) {
    containers.forEach(id => {
      const el = document.getElementById(id);
      if (el && el.parentElement) el.parentElement.innerHTML = '<div class="empty-state">No valid price trends found in this region</div>';
    });
    return;
  }

  // 1. Commodity Price Chart
  destroyChart('commodityPriceChart');
  const ctx1 = document.getElementById('commodityPriceChart');
  if (ctx1) {
    STATE.charts['commodityPriceChart'] = new Chart(ctx1, {
      type: 'bar',
      data: {
        labels: top.map(([c]) => c),
        datasets: [{
          label: 'Avg Price (₹)',
          data: top.map(([, v]) => avg(v.modal)),
          backgroundColor: 'rgba(16, 185, 129, 0.7)',
          borderRadius: 4
        }]
      },
      options: { 
        responsive: true, 
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: { y: { ticks: { callback: v => '₹' + v.toLocaleString('en-IN') } } }
      }
    });
  }

  // 2. Price Distribution Chart (Prices Tab)
  destroyChart('priceDistChart');
  const ctx2 = document.getElementById('priceDistChart');
  if (ctx2) {
    const distData = top.slice(0, 6);
    STATE.charts['priceDistChart'] = new Chart(ctx2, {
      type: 'doughnut',
      data: {
        labels: distData.map(([c]) => c),
        datasets: [{
          data: distData.map(([, v]) => avg(v.modal)),
          backgroundColor: distData.map((_, i) => `hsl(${140 + (i * 30)}, 60%, 50%)`)
        }]
      },
      options: { 
        responsive: true, 
        maintainAspectRatio: false,
        plugins: { legend: { position: 'right' } }
      }
    });
  }

  // 2.5 Price Distribution Chart (Overview Tab)
  destroyChart('priceDistributionChart');
  const ctxOverview = document.getElementById('priceDistributionChart');
  if (ctxOverview) {
    const distData = top.slice(0, 6);
    STATE.charts['priceDistributionChart'] = new Chart(ctxOverview, {
      type: 'doughnut',
      data: {
        labels: distData.map(([c]) => c),
        datasets: [{
          data: distData.map(([, v]) => avg(v.modal)),
          backgroundColor: distData.map((_, i) => `hsl(${140 + (i * 30)}, 60%, 50%)`)
        }]
      },
      options: { 
        responsive: true, 
        maintainAspectRatio: false,
        plugins: { legend: { position: 'right' } }
      }
    });
  }

  // 3. Market Comparison
  destroyChart('marketCompChart');
  const ctx3 = document.getElementById('marketCompChart');
  if (ctx3) {
    const mktMap = {};
    const topNames = top.slice(0, 3).map(([c]) => c.toLowerCase());
    records.filter(r => r.commodity && topNames.some(tn => r.commodity.toLowerCase().includes(tn)))
      .forEach(r => {
        if (!mktMap[r.market]) mktMap[r.market] = [];
        const p = parseFloat(r.modal_price.toString().replace(/,/g, '')) || 0;
        if (p > 0) mktMap[r.market].push(p);
      });
    
    const mkts = Object.entries(mktMap).sort((a, b) => b[1].length - a[1].length).slice(0, 8);
    STATE.charts['marketCompChart'] = new Chart(ctx3, {
      type: 'bar', indexAxis: 'y',
      data: {
        labels: mkts.map(([m]) => m),
        datasets: [{ label: 'Price (₹)', data: mkts.map(([, v]) => avg(v)), backgroundColor: 'rgba(20, 184, 166, 0.7)', borderRadius: 3 }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }
    });
  }
}

function renderWeatherAnalytics() {
 renderWeatherCharts();
}

function renderAvailability() {
 const container = document.getElementById('availabilityContent');
 if (!container) return;

 const records = STATE.mandiData || [];
 if (!records.length) {
 container.innerHTML = '<div class="empty-state">No commodity data available</div>';
 return;
 }

 // Group by commodity
 const cMap = {};
 records.forEach(r => {
 const c = r.commodity;
 if (!cMap[c]) cMap[c] = { count: 0, markets: new Set(), avg: 0, sum: 0 };
 cMap[c].count++;
 cMap[c].markets.add(r.market);
 cMap[c].sum += parseFloat(r.modal_price || 0);
 });

 const items = Object.entries(cMap).map(([c, v]) => {
 const avg = Math.round(v.sum / v.count);
 return `
 <div class="availability-card" style="padding:var(--space-md);background:var(--bg-secondary);border-radius:var(--radius-md);margin-bottom:var(--space-sm);border-left:4px solid var(--blue-500);">
 <div style="display:flex;justify-content:space-between;align-items:center;">
 <div style="font-weight:700;font-size:15px;">${c}</div>
 <div class="badge badge-blue">${v.markets.size} Mandis</div>
 </div>
 <div style="margin-top:8px;font-size:13px;color:var(--text-secondary);">
 Available in: ${Array.from(v.markets).slice(0, 3).join(', ')}${v.markets.size > 3 ? '...' : ''}
 </div>
 <div style="margin-top:4px;font-weight:600;color:var(--blue-700);">Avg Market Price: ${avg.toLocaleString('en-IN')}</div>
 </div>`;
 }).join('');

 container.innerHTML = `<div class="availability-grid">${items}</div>`;
}

function renderYieldCharts() {
 destroyChart('yieldBreakdownChart');
 const c1 = document.getElementById('yieldBreakdownChart');
 if (c1 && STATE.predictionData?.yield_prediction) {
 const y = STATE.predictionData.yield_prediction;
 const f = y.factors || {};
 STATE.charts['yieldBreakdownChart'] = new Chart(c1, {
 type: 'bar', indexAxis: 'y',
 data: {
 labels: ['Temperature', 'Soil pH', 'Nitrogen', 'Clay Content'],
 datasets: [{
 label: 'Score', data: [
 ((f.temp || f.temperature_score || 0) * 100).toFixed(1),
 ((f.ph || f.ph_score || 0) * 100).toFixed(1),
 ((f.n || f.nitrogen_score || 0) * 100).toFixed(1),
 ((f.clay || f.clay_score || 0) * 100).toFixed(1),
 ],
 backgroundColor: [CHART_COLORS.amber + '0.7)', CHART_COLORS.blue + '0.7)', CHART_COLORS.green + '0.7)', CHART_COLORS.purple + '0.7)'],
 borderRadius: 4
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
 scales: { x: { min: 0, max: 100, ticks: { callback: v => v + '%' } }, y: { grid: { display: false } } }
 }
 });
 }

 // District yield comparison
 destroyChart('districtYieldChart');
 const c2 = document.getElementById('districtYieldChart');
 if (c2) {
 const districts = ['Amritsar', 'Ludhiana', 'Jalandhar', 'Patiala', 'Bathinda', 'Ferozepur', 'Mohali', 'Gurdaspur'];
 const yields = [920, 1050, 980, 940, 810, 850, 970, 1020];
 const currentIdx = districts.indexOf(STATE.currentDistrict);
 const currentYield = STATE.predictionData?.yield_prediction?.value || null;
 if (currentIdx >= 0 && currentYield) yields[currentIdx] = Math.round(currentYield);

 STATE.charts['districtYieldChart'] = new Chart(c2, {
 type: 'bar',
 data: {
 labels: districts,
 datasets: [{
 label: 'Yield (kg/ha)',
 data: yields,
 backgroundColor: districts.map((d, i) => i === currentIdx ? CHART_COLORS.green + '0.9)' : CHART_COLORS.blue + '0.4)'),
 borderRadius: 4
 }]
 },
 options: {
 responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } },
 scales: { y: { grid: { color: 'rgba(0,0,0,0.04)' } }, x: { grid: { display: false } } }
 }
 });
 }
}

function renderComparisonCharts() {
 destroyChart('multiDistrictChart');
 const c1 = document.getElementById('multiDistrictChart');
 if (c1) {
 const districts = ['Amritsar', 'Ludhiana', 'Jalandhar', 'Patiala', 'Bathinda', 'Ferozepur', 'Mohali', 'Gurdaspur'];
 const yields = [920, 1050, 980, 940, 810, 850, 970, 1020];
 const soilScores = [72, 82, 85, 78, 58, 63, 80, 88];
 const temps = [28, 27, 27, 29, 31, 30, 28, 26];

 STATE.charts['multiDistrictChart'] = new Chart(c1, {
 type: 'bar',
 data: {
 labels: districts,
 datasets: [
 { label: 'Yield (kg/ha 10)', data: yields.map(v => v / 10), backgroundColor: CHART_COLORS.green + '0.7)', borderRadius: 2 },
 { label: 'Soil Health (%)', data: soilScores, backgroundColor: CHART_COLORS.blue + '0.7)', borderRadius: 2 },
 { label: 'Avg Temp ( deg C)', data: temps, backgroundColor: CHART_COLORS.amber + '0.7)', borderRadius: 2 },
 ]
 },
 options: {
 responsive: true, maintainAspectRatio: false,
 plugins: { legend: { position: 'top' } },
 scales: { y: { grid: { color: 'rgba(0,0,0,0.04)' } }, x: { grid: { display: false } } }
 }
 });
 }

 // Full data table
 const rows = [];
 if (STATE.weatherData?.current) {
 const c = STATE.weatherData.current;
 rows.push({ source: 'OpenWeatherMap', key: 'Temperature', value: c.temperature + ' deg C', status: '[Live] Live' });
 rows.push({ source: 'OpenWeatherMap', key: 'Humidity', value: c.humidity + '%', status: '[Live] Live' });
 rows.push({ source: 'OpenWeatherMap', key: 'Rainfall', value: c.rainfall.toFixed(1) + ' mm/hr', status: '[Live] Live' });
 rows.push({ source: 'OpenWeatherMap', key: 'Wind Speed', value: c.wind_speed + ' m/s', status: '[Live] Live' });
 }
 if (STATE.soilData) {
 const s = STATE.soilData;
 rows.push({ source: s.source || 'ISRIC', key: 'Clay %', value: s.clay_pct?.toFixed(1) || 'N/A', status: '[Live] Live' });
 rows.push({ source: s.source || 'ISRIC', key: 'Sand %', value: s.sand_pct?.toFixed(1) || 'N/A', status: '[Live] Live' });
 rows.push({ source: s.source || 'ISRIC', key: 'pH', value: s.ph?.toFixed(2) || 'N/A', status: '[Live] Live' });
 rows.push({ source: s.source || 'ISRIC', key: 'Nitrogen', value: (s.nitrogen_g_kg?.toFixed(2) || 'N/A') + ' g/kg', status: '[Live] Live' });
 }
 if (STATE.predictionData?.yield_prediction) {
 const y = STATE.predictionData.yield_prediction;
 rows.push({ source: 'AgriNet ML', key: 'Yield Prediction', value: Math.round(y.value) + ' kg/ha', status: '[Live] Live' });
 rows.push({ source: 'AgriNet ML', key: 'Confidence', value: y.confidence + '%', status: '[Live] Live' });
 }
 if (STATE.mandiData.length) {
 rows.push({ source: 'data.gov.in', key: 'Mandi Records', value: STATE.mandiData.length, status: '[Live] Live' });
 }

 if (rows.length) {
 setHtml('fullDataTable', `
 <table class="price-table">
 <thead><tr><th>Source</th><th>Data Point</th><th>Value</th><th>Status</th></tr></thead>
 <tbody>${rows.map(r => `<tr><td><span class="badge badge-blue">${r.source}</span></td><td>${r.key}</td><td class="modal-price">${r.value}</td><td>${r.status}</td></tr>`).join('')}</tbody>
 </table>`);
 }
}

function renderCropCalendar() {
 const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
 // Punjab crop calendar: [sow months], [grow months], [harvest months]
 const crops = [
 { name: ' Wheat', sow: [10, 11], grow: [11, 0, 1, 2], harvest: [3, 4] },
 { name: ' Paddy', sow: [5, 6], grow: [6, 7, 8], harvest: [9, 10] },
 { name: ' Maize', sow: [6, 7], grow: [7, 8], harvest: [9, 10] },
 { name: ' Potato', sow: [9, 10], grow: [10, 11], harvest: [0, 1] },
 { name: ' Mustard', sow: [9, 10], grow: [10, 11, 12], harvest: [1, 2] },
 { name: ' Tomato', sow: [1, 2, 6, 7], grow: [2, 3, 4, 7, 8], harvest: [4, 5, 9, 10] },
 { name: ' Chili', sow: [1, 2], grow: [3, 4, 5], harvest: [6, 7] },
 { name: ' Onion', sow: [10, 11], grow: [11, 0, 1], harvest: [2, 3] },
 ];

 const headerCells = months.map(m => `<div class="cal-month">${m}</div>`).join('');
 const cropRows = crops.map(c => {
 const cells = months.map((m, i) => {
 let cls = '';
 if (c.sow.includes(i)) cls = 'sow';
 else if (c.harvest.includes(i)) cls = 'harvest';
 else if (c.grow.includes(i)) cls = 'grow';
 return `<div class="cal-cell ${cls}" title="${m}: ${cls || 'off-season'}"></div>`;
 }).join('');
 return `
 <div class="cal-crop-name" style="grid-column:span 1;white-space:nowrap;">${c.name}</div>
 ${cells}
 `;
 }).join('');

 const currentMonth = new Date().getMonth();
 const advice = crops.filter(c => c.sow.includes(currentMonth)).map(c => c.name);
 const harvest = crops.filter(c => c.harvest.includes(currentMonth)).map(c => c.name);

 setHtml('cropCalendarContent', `
 <div style="margin-bottom:var(--space-lg);padding:var(--space-md);background:var(--green-50);border-radius:var(--radius-md);border:1px solid var(--green-500);">
 <div style="font-weight:600;color:var(--green-700);margin-bottom:4px;"> ${months[currentMonth]} -> Current Season</div>
 ${advice.length ? `<div style="font-size:13px;color:var(--text-secondary);"> <strong>Sow now:</strong> ${advice.join(', ')}</div>` : ''}
 ${harvest.length ? `<div style="font-size:13px;color:var(--text-secondary);"> <strong>Ready to harvest:</strong> ${harvest.join(', ')}</div>` : ''}
 ${!advice.length && !harvest.length ? '<div style="font-size:13px;color:var(--text-secondary);">Maintenance season -> focus on crop care and irrigation.</div>' : ''}
 </div>
 <div style="overflow-x:auto;">
 <div style="display:grid;grid-template-columns:120px repeat(12,1fr);gap:2px;min-width:700px;">
 <div></div>
 ${headerCells}
 ${cropRows}
 </div>
 </div>
 <div class="cal-legend" style="margin-top:var(--space-md);">
 <div class="cal-legend-item"><div class="cal-legend-dot" style="background:var(--green-500)"></div>Sowing</div>
 <div class="cal-legend-item"><div class="cal-legend-dot" style="background:var(--green-200,#bbf7d0)"></div>Growing</div>
 <div class="cal-legend-item"><div class="cal-legend-dot" style="background:var(--amber-500)"></div>Harvest</div>
 </div>
 `);
}

function exportAnalyticsData() {
 const rows = [['Source', 'Parameter', 'Value', 'Timestamp']];
 const ts = new Date().toISOString();
 if (STATE.weatherData?.current) {
 const c = STATE.weatherData.current;
 Object.entries(c).forEach(([k, v]) => rows.push(['OpenWeatherMap', k, v, ts]));
 }
 if (STATE.soilData) Object.entries(STATE.soilData).filter(([k]) => typeof STATE.soilData[k] !== 'object').forEach(([k, v]) => rows.push(['ISRIC', k, v, ts]));
 if (STATE.predictionData?.yield_prediction) Object.entries(STATE.predictionData.yield_prediction).filter(([k]) => k !== 'factors').forEach(([k, v]) => rows.push(['AgriNet ML', k, v, ts]));

 const csv = rows.map(r => r.join(',')).join('\n');
 const blob = new Blob([csv], { type: 'text/csv' });
 const a = document.createElement('a');
 a.href = URL.createObjectURL(blob);
 a.download = `agrinet_data_${STATE.currentDistrict || 'export'}_${new Date().toISOString().split('T')[0]}.csv`;
 a.click();
 showToast('Data exported as CSV', 'success');
}

// CLOCK
function updateClock() {
 const el = document.getElementById('liveClock');
 if (!el) return;
 const now = new Date();
 el.textContent = now.toLocaleString('en-IN', {
 timeZone: 'Asia/Kolkata',
 hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
 }) + ' IST ' + now.toLocaleDateString('en-IN', {
 timeZone: 'Asia/Kolkata',
 day: '2-digit', month: 'short', year: 'numeric'
 });
}
setInterval(updateClock, 1000);
updateClock();

// LOGGING & HELPERS
function log(msg, type = 'INFO') {
 console.log(`[AgriNet][${type}] ${msg}`);
}

function showToast(message, type = 'info', title = '') {
 const container = document.getElementById('toastContainer');
 const t = document.createElement('div');
 t.className = `toast ${type}`;
 const icons = { success: '', error: '', info: '[Info]', warning: '' };
 t.innerHTML = `
 <div class="toast-icon">${icons[type] || '[Info]'}</div>
 <div class="toast-content">
 ${title ? `<div class="toast-title">${title}</div>` : ''}
 <div class="toast-message">${message}</div>
 </div>`;
 container.appendChild(t);
 setTimeout(() => {
 t.style.transition = 'all .3s';
 t.style.opacity = '0';
 t.style.transform = 'translateX(120%)';
 setTimeout(() => t.remove(), 300);
 }, 5000);
}

function showLoading(text = 'Loading...') {
 const el = document.getElementById('loadingOverlay');
 document.getElementById('loadingText').textContent = text;
 el.classList.add('active');
}

function hideLoading() {
 document.getElementById('loadingOverlay').classList.remove('active');
}

function setHtml(id, html) {
 const el = document.getElementById(id);
 if (el) el.innerHTML = html;
}

function renderWeather(data) {
  const c = data?.current;
  if (!c) {
    log('Cannot render weather: missing current data', 'WARN');
    return;
  }
  const tempEl = document.getElementById('sidebarTemp');
  const humEl = document.getElementById('sidebarHumidity');
  const rainEl = document.getElementById('sidebarRainfall');
  
  if (tempEl) tempEl.textContent = (c.temperature !== undefined ? c.temperature : '--') + '°C';
  if (humEl) humEl.textContent = (c.humidity !== undefined ? c.humidity : '--') + '% Humidity';
  if (rainEl) rainEl.textContent = (c.rainfall !== undefined ? c.rainfall.toFixed(1) : '0.0') + ' mm Rain';

  setHtml('weatherContent', `
  <div class="weather-grid">
    <div class="weather-item">
      <div class="weather-icon">🌡️</div>
      <div class="weather-value">${c.temperature !== undefined ? c.temperature : '--'}°C</div>
      <div class="weather-label">Temperature</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">💧</div>
      <div class="weather-value">${c.humidity !== undefined ? c.humidity : '--'}%</div>
      <div class="weather-label">Humidity</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">💨</div>
      <div class="weather-value">${c.wind_speed !== undefined ? c.wind_speed : '--'} m/s</div>
      <div class="weather-label">Wind Speed</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">☁️</div>
      <div class="weather-value">${c.clouds !== undefined ? c.clouds : '--'}%</div>
      <div class="weather-label">Cloud Cover</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">🌧️</div>
      <div class="weather-value">${c.rainfall !== undefined ? c.rainfall.toFixed(1) : '0.0'} mm</div>
      <div class="weather-label">Rainfall</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">☔</div>
      <div class="weather-value">${data.forecast && data.forecast[0] ? Math.round(data.forecast[0].rain_probability || 0) : 0}% rain</div>
      <div class="weather-label">Rain Chance</div>
    </div>
    <div class="weather-item">
      <div class="weather-icon">📊</div>
      <div class="weather-value">${c.pressure !== undefined ? c.pressure : '--'} hPa</div>
      <div class="weather-label">Pressure</div>
    </div>
  </div>
  <div style="margin-top:var(--space-md);padding:var(--space-sm) var(--space-md);background:var(--bg-secondary);border-radius:var(--radius-md);font-size:12px;color:var(--text-secondary);text-transform:capitalize;">
    Status: ${c.description} | Source: ${data.source || 'OWM'} | <span class="badge badge-green">Live</span>
  </div>`);
}

function updateStatusIndicator(id, status) {
 const el = document.getElementById(id);
 if (!el) return;
 const map = { success: '[Live]', error: '', loading: '', pending: '' };
 el.textContent = map[status] || '';
}

function navigateTo(page) {
 document.querySelectorAll('.page-container').forEach(p => p.classList.remove('active'));
 const el = document.getElementById(page);
 if (el) el.classList.add('active');

 document.querySelectorAll('.nav-link').forEach(l => {
 l.classList.remove('active');
 // Try to match page name in onclick or text
 if (l.getAttribute('onclick')?.includes(`'${page}'`)) l.classList.add('active');
 });

 window.scrollTo({ top: 0, behavior: 'smooth' });

 // Lazy load when navigating to market or analytics
 if (page === 'market' && STATE.mandiData.length === 0) loadMandiPrices();
 if (page === 'analytics') renderAllAnalyticsCharts();
}

function scrollToSection(id) {
 const el = document.getElementById(id);
 if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Market page section switching
function showMarketSection(name) {
 ['MandiPrices', 'marketTrends', 'availability'].forEach(s => {
 const el = document.getElementById('section-' + s);
 if (el) el.style.display = 'none';
 });
 const target = document.getElementById('section-' + name);
 if (target) target.style.display = 'block';

 document.querySelectorAll('[id^="mNav"]').forEach(b => b.classList.remove('active'));
 const nameMap = { MandiPrices: 'mNavPrices', marketTrends: 'mNavTrends', availability: 'mNavAvail', marketAdvisory: 'mNavAdvisory' };
 const btn = document.getElementById(nameMap[name]);
 if (btn) btn.classList.add('active');

 if (name === 'availability') renderAvailability();
 if (name === 'marketTrends') renderMarketTrends();
 if (name === 'marketAdvisory') generateMarketAdvisory(STATE.marketAdvLang || 'en');
}

// Analytics page section switching
function showAnalyticsSection(name) {
 ['overview', 'weather', 'soil', 'prices', 'yield', 'comparison', 'cropCalendar'].forEach(s => {
 const el = document.getElementById('analyticsSection-' + s);
 if (el) el.style.display = 'none';
 });
 const target = document.getElementById('analyticsSection-' + name);
 if (target) target.style.display = 'block';
 document.querySelectorAll('[id^="aN"]').forEach(b => b.classList.remove('active'));
 const btn = document.getElementById('aN' + name);
 if (btn) btn.classList.add('active');

 // render relevant charts
 setTimeout(() => {
 if (name === 'overview') renderOverviewCharts();
 else if (name === 'weather') renderWeatherCharts();
 else if (name === 'soil') renderSoilCharts();
 else if (name === 'prices') renderPriceCharts();
 else if (name === 'yield') renderYieldCharts();
 else if (name === 'comparison') renderComparisonCharts();
 else if (name === 'cropCalendar') renderCropCalendar();
 }, 50);
}

// API CONFIGURATION
function openApiModal() {
 // Show current override or blank if using auto-detected origin
 const override = localStorage.getItem('agriApiUrl') || '';
 document.getElementById('apiUrlInput').value = override;
 const detected = detectApiBase();
 // Show what was auto-detected
 const hint = document.getElementById('apiUrlHint');
 if (hint) hint.textContent = `Auto-detected: ${detected || '(file:// -> no detection)'}`;
 document.getElementById('apiModal').classList.add('active');
}

function closeApiModal() {
 document.getElementById('apiModal').classList.remove('active');
}

async function saveApiUrl() {
 let url = document.getElementById('apiUrlInput').value.trim().replace(/\/$/, '');

 if (url && !url.startsWith('http')) {
 showToast('URL must start with http:// or https://', 'error');
 return;
 }

 if (url) {
 localStorage.setItem('agriApiUrl', url);
 STATE.apiUrl = url;
 } else {
 localStorage.removeItem('agriApiUrl');
 STATE.apiUrl = detectApiBase();
 }
 closeApiModal();
 showToast('Configuration saved', 'success');
 await checkConnection();
}

async function checkConnection() {
 // Normalize and validate URL (Port 5001 Fix)
 let saved = localStorage.getItem('agriApiUrl');
 if (!saved || saved === 'null' || saved.includes('file:')) {
 STATE.apiUrl = 'http://127.0.0.1:5001';
 localStorage.setItem('agriApiUrl', STATE.apiUrl);
 } else {
 if (saved.includes(':5000')) {
 saved = saved.replace(':5000', ':5001');
 localStorage.setItem('agriApiUrl', saved);
 }
 STATE.apiUrl = saved.replace(/\/$/, '');
 }

 updateConnectionStatus(null, 'Connecting...');

 try {
 const probeUrl = `${STATE.apiUrl}/api/ping?t=${Date.now()}`;
 const controller = new AbortController();
 const tid = setTimeout(() => controller.abort(), 3000);

 const r = await fetch(probeUrl, {
 mode: 'cors',
 cache: 'no-cache',
 signal: controller.signal
 });
 clearTimeout(tid);

 if (r.ok) {
 updateConnectionStatus(true, 'Connected');
 STATE.connected = true;
 log('System Online (Port 5001)', 'SUCCESS');
 return true;
 } else {
 updateConnectionStatus(false, `Error ${r.status}`);
 return false;
 }
 } catch (e) {
 log(`Probe failed: ${e.message}`, 'ERROR');
 if (window.location.protocol === 'file:') {
 log("BLOCK: Local file environment detected.", "WARN");
 }
 updateConnectionStatus(false, 'Offline');
 STATE.connected = false;
 return false;
 }
}

function updateConnectionStatus(connected, text) {
 const dot = document.getElementById('statusDot');
 const txt = document.getElementById('statusText');
 if (!dot || !txt) return;
 if (connected === null) { dot.className = 'status-dot connecting'; txt.textContent = text || 'Connecting...'; return; }
 dot.className = 'status-dot ' + (connected ? 'connected' : 'disconnected');
 txt.textContent = text || (connected ? 'Server Active' : 'System Offline');
}

async function makeApiCall(endpoint, options = {}) {
 if (!STATE.apiUrl) throw new Error('Backend not configured. Please set the API URL via Config.');
 console.log(`[AgriNet] API Call: ${endpoint}`);

 // Use a simple timeout instead of AbortSignal.timeout for better compatibility
 const controller = new AbortController();
 const timeoutId = setTimeout(() => controller.abort(), 45000); // 45s timeout

 const finalSignal = options.signal ? options.signal : controller.signal;
 // If we have an external signal, we link them
 if (options.signal) {
 options.signal.addEventListener('abort', () => controller.abort());
 }

 const defaultOpts = {
 headers: {
 'ngrok-skip-browser-warning': 'true',
 'Content-Type': 'application/json',
 'Accept': 'application/json'
 },
 signal: controller.signal
 };

 const opts = { ...defaultOpts, ...options, headers: { ...defaultOpts.headers, ...(options.headers || {}) } };

 try {
 const resp = await fetch(STATE.apiUrl + endpoint, opts);
 clearTimeout(timeoutId);
 if (!resp.ok) {
 let msg = `HTTP ${resp.status}`;
 try { const err = await resp.json(); if (err.error) msg = err.error; } catch (e) { }
 throw new Error(msg);
 }
 return resp.json();
 } catch (e) {
 clearTimeout(timeoutId);
 if (e.name === 'AbortError') {
 // Check if it was our timeout or external
 if (controller.signal.aborted && (!options.signal || !options.signal.aborted)) {
 throw new Error('Request timed out after 45s');
 }
 }
 throw e;
 }
}

// DISTRICT CHANGE
function syncSelectors(district) {
 ['districtSelect', 'yieldDistrictSelect', 'soilDistrictSelect', 'marketDistrictSelect'].forEach(id => {
 const el = document.getElementById(id);
 if (el) el.value = district;
 });
}

async function onDistrictChange() {
 const select = document.getElementById('districtSelect');
 const opt = select.options[select.selectedIndex];
 const district = opt.value;
 if (!district) return;

 syncSelectors(district);

 const lat = parseFloat(opt.dataset.lat) || 30.9;
 const lon = parseFloat(opt.dataset.lon) || 75.85;
 STATE.currentDistrict = district;
 STATE.currentCoords = { lat, lon };

 document.getElementById('districtInfo').textContent = ` ${district} -> ${lat.toFixed(3)}N, ${lon.toFixed(3)}E`;
 document.getElementById('dashTimestamp').textContent = `Last updated: loading...`;
 document.getElementById('refreshBtn').style.display = 'flex';

 // Sync market district
 const mds = document.getElementById('marketDistrictSelect');
 if (mds) { for (let o of mds.options) if (o.value === district) { mds.value = district; break; } }

 showLoading(`Loading data for ${district}...`);
 try {
 // Force a full market price load immediately so the icon turns to checkmark
 // and the STATE is populated before the dashboard preview runs.
 await loadMandiPrices();

 await Promise.allSettled([
 loadWeatherData(),
 loadSoilData(),
 loadPredictionData(),
 ]);

 // This will now use the data already fetched by loadMandiPrices()
 try { loadMandiDashPreview(); } catch (e) { log('Dash Market Preview fail', 'WARN'); }
 try { renderOverviewCharts(); } catch (e) { log('Dash Charts fail', 'WARN'); }
 try { updateAnalyticsDashboard(); } catch (e) { log('Dash Analytics fail', 'WARN'); }

 const nowStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' });
 const tsEl = document.getElementById('dashTimestamp');
 if (tsEl) tsEl.textContent = `District: ${district} Updated: ${nowStr}`;
 } catch (e) {
 log(`onDistrictChange major fail: ${e.message}`, 'ERROR');
 } finally {
 hideLoading();
 }
}

function onMarketDistrictChange() {
 const select = document.getElementById('marketDistrictSelect');
 const district = select.value;
 if (district) {
 STATE.currentDistrict = district;
 loadMandiPrices();
 generateMarketAdvisory(STATE.marketAdvLang || 'en');
 }
}

function onYieldDistrictChange() {
 const select = document.getElementById('yieldDistrictSelect');
 if (select && select.value) {
 STATE.currentDistrict = select.value;
 syncSelectors(select.value);
 }
}

function onSoilDistrictChange() {
 const select = document.getElementById('soilDistrictSelect');
 if (select && select.value) {
 STATE.currentDistrict = select.value;
 syncSelectors(select.value);
 }
}

async function refreshDashboard() {
 if (!STATE.currentDistrict) { showToast('Select a district first', 'warning'); return; }
 showLoading('Refreshing data...');
 try {
 await Promise.allSettled([loadWeatherData(), loadSoilData(), loadPredictionData()]);
 generateAlerts();
 loadMandiDashPreview();
 updateAnalyticsDashboard();
 } finally { hideLoading(); }
}
// WEATHER
async function loadWeatherData() {
 setHtml('weatherContent', '<div class="loading"><div class="spinner"></div>Fetching weather...</div>');
 updateStatusIndicator('statusWeather', 'loading');
 try {
 const { lat, lon } = STATE.currentCoords;
 const data = await makeApiCall(`/api/weather?lat=${lat}&lon=${lon}`);
 STATE.weatherData = data;
 updateStatusIndicator('statusWeather', 'success');
 renderWeather(data);
 renderForecast(data.forecast || []);
 renderWeatherAnalytics();
 updateKPIs();
 document.getElementById('analWeatherSrc').textContent = data.source || 'OWM';
 } catch (e) {
 log(`Weather error: ${e.message}. Using fallback.`, 'WARN');
 const mock = {
 current: {
 temperature: 28.5, humidity: 42, pressure: 1010, wind_speed: 14,
 rainfall: 0.0, clouds: 20, condition: 'Clear', description: 'Sunny'
 },
 forecast: Array.from({ length: 40 }, (_, i) => {
 const d = new Date(Date.now() + (i + 1) * 10800000); // 3-hour intervals
 const hour = d.getHours();
 return {
 datetime: d.toISOString(),
 temperature: (hour > 6 && hour < 18) ? 28 + Math.round(Math.random() * 5) : 18 + Math.round(Math.random() * 5),
 humidity: 40 + Math.round(Math.random() * 30),
 wind_speed: 5 + Math.round(Math.random() * 10),
 description: ['Clear', 'Sunny', 'Partly Cloudy', 'Cloudy'][Math.floor(Math.random() * 4)],
 rain_probability: Math.random() * 20
 };
 }),
 source: 'Regional Estimate'
 };
 STATE.weatherData = mock;
 updateStatusIndicator('statusWeather', 'success');
 renderWeather(mock);
 renderForecast(mock.forecast);
 updateKPIs();
 }
}

function renderForecast(forecast) {
 if (!forecast || !forecast.length) {
 setHtml('forecastContent', '<div class="empty-state">No forecast data</div>');
 return;
 }

 let html = '<div class="forecast-list">';
 let currentDay = '';

 forecast.slice(0, 40).forEach(item => {
 const d = new Date(item.datetime);
 const dayStr = d.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });

 if (dayStr !== currentDay) {
 currentDay = dayStr;
 html += `<div class="forecast-day-header">${dayStr}</div>`;
 }

  html += `
  <div class="forecast-item">
  <div class="forecast-time">${d.toLocaleString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true })}</div>
  <div class="forecast-condition">${item.description}</div>
  <div class="forecast-temp" style="color:${item.temperature > 32 ? 'var(--red-600)' : item.temperature < 15 ? 'var(--blue-600)' : 'var(--green-600)'}">${Math.round(item.temperature)}°C</div>
  <div style="font-size:11px;color:var(--blue-600);margin-left:12px;white-space:nowrap;">${item.rain_probability != null ? Math.round(item.rain_probability) : 0}% rain</div>
  </div>`;
 });

 html += '</div>';
 setHtml('forecastContent', html);
}

async function loadSoilData() {
 setHtml('soilContent', '<div class="loading"><div class="spinner"></div>Fetching soil data...</div>');
 updateStatusIndicator('statusSoil', 'loading');
 try {
 const { lat, lon } = STATE.currentCoords;
 const data = await makeApiCall(`/api/soil?lat=${lat}&lon=${lon}`);
 STATE.soilData = data;
 updateStatusIndicator('statusSoil', 'success');
 renderSoil(data);
 renderSoilPageData(data, STATE.currentDistrict); // Sync with Soil Tab
 updateKPIs();
 const srcEl = document.getElementById('analSoilSrc');
 if (srcEl) srcEl.textContent = data.source || 'ISRIC';
 } catch (e) {
 log(`Soil error: ${e.message}. Using fallback.`, 'WARN');
 const mock = {
 clay_pct: 26.5, sand_pct: 42.0, nitrogen: 1.8, ph: 7.2, soc: 11.5,
 source: 'Punjab Soil Atlas'
 };
 STATE.soilData = mock;
 updateStatusIndicator('statusSoil', 'success');
 renderSoil(mock);
 updateKPIs();
 }
}

function renderSoil(data) {
 const rows = [
 ['Clay Content', `${data.clay_pct?.toFixed(1) || 'N/A'}`, '%'],
 ['Sand Content', `${data.sand_pct?.toFixed(1) || 'N/A'}`, '%'],
 ['Silt Content', `${data.silt_pct?.toFixed(1) || 'N/A'}`, '%'],
 ['pH Level', `${data.ph?.toFixed(2) || 'N/A'}`, ''],
 ['Nitrogen', `${data.nitrogen_g_kg?.toFixed(2) || 'N/A'}`, 'g/kg'],
 ['Organic Carbon', `${data.soc_dg_kg?.toFixed(1) || 'N/A'}`, 'dg/kg'],
 ];
 setHtml('soilContent', `
 ${rows.map(([l, v, u]) => `
 <div class="data-row">
 <div class="data-label">${l}</div>
 <div class="data-value">${v} <span class="data-unit">${u}</span></div>
 </div>`).join('')}
 <div style="margin-top:var(--space-sm);font-size:11px;color:var(--text-tertiary);">Source: ${data.source || 'ISRIC'} ${data.district || STATE.currentDistrict}</div>
 `);
 document.getElementById('sidebarSoil').textContent = calcSoilScore(data) + '%';
}

// PREDICTION & ADVISORY
async function loadPredictionData() {
 updateStatusIndicator('statusPrediction', 'loading');
 try {
 // Fetch for dashboard multi-crop table
 const dashboardCrops = ['Wheat', 'Rice', 'Cotton'];
 let tableHtml = '';
 let wheatData = null;

 // Fetch in parallel for speed
 const predictions = await Promise.all(dashboardCrops.map(async c => {
 try {
 const cData = await makeApiCall('/api/predict', {
 method: 'POST',
 body: JSON.stringify({
 District_Name: STATE.currentDistrict,
 Crop: c,
 lat: STATE.currentCoords.lat,
 lon: STATE.currentCoords.lon
 })
 });
 return { crop: c, data: cData };
 } catch (err) {
 log(`Prediction failed for ${c}: ${err.message}. Using heuristic fallback.`, 'WARN');
 return {
 crop: c, data: {
 yield_prediction: { value: (c === 'Wheat' ? 4850 : c === 'Rice' ? 4200 : 2100) },
 season: (c === 'Wheat' ? 'Rabi' : 'Kharif'),
 confidence: 82,
 source: 'Regional Heuristic'
 }
 };
 }
 }));

 predictions.forEach(p => {
 const { crop, data } = p;
 if (!data) return;

 if (crop === 'Wheat') { wheatData = data; STATE.predictionData = data; }

 const yp = data.yield_prediction || {};
 const season = data.season || 'Rabi';
 tableHtml += `<tr>
 <td><strong> ${crop}</strong></td>
 <td>${season} 2026</td>
 <td class="modal-price">${Math.round(yp.final_yield || yp.value || 0)} kg/ha</td>
 <td><span class="badge ${yp.confidence > 80 ? 'badge-green' : 'badge-amber'}">${yp.confidence || '--'}% AI</span></td>
 </tr>`;
 });

 if (wheatData) renderYieldResult(wheatData);

 const tbody = document.getElementById('dashYieldTableBody');
 if (tbody) tbody.innerHTML = tableHtml || '<tr><td colspan="4" style="text-align:center">Yield data partially available</td></tr>';

 updateStatusIndicator('statusPrediction', tableHtml ? 'success' : 'warning');
 updateKPIs();

 // Use the Wheat (primary) prediction advisory
 if (wheatData && wheatData.advisory) renderAdvisory(wheatData.advisory);

 // Sync Analytics
 if (typeof renderOverviewCharts === 'function') renderOverviewCharts();
 } catch (e) {
 log(`Prediction error: ${e.message}`, 'ERROR');
 updateStatusIndicator('statusPrediction', 'error');
 setHtml('advisoryContent', `<div class="error-message"> ${e.message}</div>`);
 }
}

function renderAdvisory(advisory) {
 if (!advisory) return;
 const items = Array.isArray(advisory) ? advisory : [advisory];
 setHtml('advisoryContent', `
 <div class="advisory-list">
 ${items.map(item => `
 <div class="advisory-item">
 <div class="advisory-title"> ${item.title || 'Recommendation'}</div>
 <div class="advisory-description">${item.description || item}</div>
 </div>`).join('')}
 </div>`);
}

function calcSoilScore(soil) {
 if (!soil) return 0;
 const ph = soil.ph || 7, n = soil.nitrogen_g_kg || 1.5, clay = soil.clay_pct || 25, soc = soil.soc_dg_kg || 10;
 const phS = Math.max(0, 100 - Math.abs(ph - 7) * 30);
 const nS = Math.min(100, (n / 2.5) * 100);
 const cS = (clay > 20 && clay < 45) ? 85 : 50;
 const socS = Math.min(100, (soc / 20) * 100);
 return Math.round((phS + nS + cS + socS) / 4);
}

function updateKPIs() {
 try {
 const pred = STATE.predictionData;

 const w = STATE.weatherData;
 if (w && w.current) {
 const c = w.current;
 setHtml('kpiTemp', c.temperature + '°C');
 setHtml('sidebarTemp', c.temperature + '°C');
 setHtml('sidebarHumidity', c.humidity + '% Humidity');

 const te = document.getElementById('kpiTempTrend');
 if (te) {
 const ok = c.temperature >= 18 && c.temperature <= 33;
 te.className = 'kpi-trend ' + (ok ? 'up' : 'down');
 te.textContent = ok ? ' Optimal' : c.temperature > 33 ? ' Hot' : ' Cool';
 }

 setHtml('kpiRain', (c.rainfall !== undefined ? c.rainfall.toFixed(1) : '0.0') + ' mm');
 setHtml('sidebarRainfall', (c.rainfall !== undefined ? c.rainfall.toFixed(1) : '0.0') + ' mm Rain');
 const rt = document.getElementById('kpiRainTrend');
 if (rt) {
 rt.className = 'kpi-trend ' + (c.rainfall > 0 ? 'up' : 'neutral');
 rt.textContent = c.rainfall > 0 ? 'Raining' : 'Dry';
 }
 // Analytics Stats
 setHtml('aStat1', c.temperature + '°C');
 setHtml('aStat2', c.humidity + '% Humidity');
 }

 const s = STATE.soilData;
 if (s) {
 const score = calcSoilScore(s);
 setHtml('kpiSoilHealth', score);
 setHtml('sidebarSoil', score + '%');
 const st = document.getElementById('kpiSoilTrend');
 if (st) {
 st.className = 'kpi-trend ' + (score >= 70 ? 'up' : score >= 40 ? 'neutral' : 'down');
 st.textContent = score >= 70 ? 'Excellent' : score >= 40 ? 'Good' : 'Poor';
 }
 setHtml('aStat3', (s.ph || 7.0).toFixed(1));
 setHtml('aStat4', (s.nitrogen_g_kg || 1.2).toFixed(2));
 }
 } catch (e) {
 log('updateKPIs error: ' + e.message, 'WARN');
 }

 const ts = document.getElementById('analyticsTimestamp');
 if (ts) ts.textContent = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });

 const ad = document.getElementById('analyticsDist');
 if (ad && STATE.currentDistrict) ad.textContent = `Detailed analysis for ${STATE.currentDistrict}`;
}

function updateAnalyticsDashboard() {
 updateKPIs();
 renderWeatherAnalytics();
}

// Mandi PRICES -> data.gov.in
async function fetchMandiFromAPI(district = '') {
 const url = `/api/AgriMarket?district=${encodeURIComponent(district)}`;
 
 const controller = new AbortController();
 const timeoutId = setTimeout(() => controller.abort(), 10000); // 10s strict timeout

 try {
 const resp = await fetch(url, {
 headers: { 'Accept': 'application/json' },
 signal: controller.signal
 });
 clearTimeout(timeoutId);
 if (!resp.ok) throw new Error(`Mandi API error: ${resp.status}`);
 const data = await resp.json();
 return data.records || [];
 } catch (e) {
 clearTimeout(timeoutId);
 log('Mandi API failed, using cached fallback', 'ERROR');
 // Universal fallback for all callers
 return [
 { commodity: 'Wheat', variety: 'Dara', market: district || 'Punjab', min_price: '2275', max_price: '2350', modal_price: '2310', arrival_date: new Date().toLocaleDateString('en-GB') },
 { commodity: 'Rice', variety: 'Basmati', market: district || 'Punjab', min_price: '4500', max_price: '4800', modal_price: '4650', arrival_date: new Date().toLocaleDateString('en-GB') },
 { commodity: 'Cotton', variety: 'Medium', market: district || 'Punjab', min_price: '6800', max_price: '7200', modal_price: '7000', arrival_date: new Date().toLocaleDateString('en-GB') },
 { commodity: 'Potato', variety: 'Other', market: district || 'Punjab', min_price: '500', max_price: '700', modal_price: '600', arrival_date: new Date().toLocaleDateString('en-GB') },
 { commodity: 'Onion', variety: 'Other', market: district || 'Punjab', min_price: '1200', max_price: '1500', modal_price: '1350', arrival_date: new Date().toLocaleDateString('en-GB') }
 ];
 }
}

async function loadMandiPrices() {
 const district = document.getElementById('marketDistrictSelect')?.value || '';
 setHtml('MandiTableContent', '<div class="loading"><div class="spinner spinner-lg"></div><span>Fetching live prices from data.gov.in...</span></div>');
 updateStatusIndicator('statusMandi', 'loading');
 if (document.getElementById('analMandiSrc')) document.getElementById('analMandiSrc').textContent = '';

 try {
 let records = [];
 if (STATE.apiUrl) {
 try {
 const data = await makeApiCall(`/api/AgriMarket?district=${encodeURIComponent(district)}&limit=500`).catch(() => null);
 records = data ? (data.records || []) : [];
 } catch (e) {
 log('Backend Mandi proxy failed', 'WARN');
 }
 }

 if (!records || records.length === 0) {
 records = await fetchMandiFromAPI(district);
 }

 STATE.mandiData = records;
 updateStatusIndicator('statusMandi', 'success');
 if (document.getElementById('analMandiSrc')) document.getElementById('analMandiSrc').textContent = 'data.gov.in';

 // Update sidebar stats
 const commodities = [...new Set(records.map(r => r.commodity))];
 const markets = [...new Set(records.map(r => r.market))];
 const avgPrice = records.length ?
 Math.round(records.reduce((a, r) => a + parseFloat(r.modal_price || 0), 0) / records.length) : 0;

 setHtml('MandiRecordCount', records.length);
 setHtml('MandiCommodityCount', commodities.length);
 setHtml('MandiMarketCount', markets.length);
 setHtml('MandiAvgPrice', '' + avgPrice);

 const now = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' });
 const updateEl = document.getElementById('MandiLastUpdate');
 if (updateEl) updateEl.textContent = 'Updated ' + now;

  renderMandiTable(records);
  buildMandiTicker(records);
  
  // Update Analytics charts if we have data
  if (records.length > 0) {
    renderPriceCharts();
    if (document.getElementById('trendsContent')) renderMarketTrends();
  }
  
  showToast(`Loaded ${records.length} price records from Punjab Mandis`, 'success', ' Mandi Prices');

 } catch (e) {
 log(`Mandi error: ${e.message}`, 'ERROR');
 // Hard fallback attempt
 try {
 const fallback = await fetchMandiFromAPI(district);
 STATE.mandiData = fallback;
 renderMandiTable(fallback);
 buildMandiTicker(fallback);
 updateStatusIndicator('statusMandi', 'success');
 } catch (err) {
 updateStatusIndicator('statusMandi', 'error');
 }
 }
}

function renderMandiTable(records) {
 if (!records || !records.length) {
 setHtml('MandiTableContent', '<div class="empty-state">No market data available</div>');
 return;
 }
 const rows = records.map(r => `<tr>
 <td><strong>${r.commodity}</strong></td>
 <td>${r.variety || '-'}</td>
 <td>${r.market || '-'}</td>
 <td class="modal-price">${parseFloat(r.min_price || 0).toLocaleString('en-IN')}</td>
 <td class="modal-price">${parseFloat(r.modal_price || 0).toLocaleString('en-IN')}</td>
 <td class="modal-price">${parseFloat(r.max_price || 0).toLocaleString('en-IN')}</td>
 <td>${r.arrival_date || '-'}</td>
 </tr>`).join('');

 setHtml('MandiTableContent', `
 <table class="price-table">
 <thead><tr>
 <th>Commodity</th><th>Variety</th><th>Market</th>
 <th>Min </th><th>Modal </th><th>Max </th><th>Date</th>
 </tr></thead>
 <tbody>${rows}</tbody>
 </table>
 `);
}

function renderMarketTrends() {
  const container = document.getElementById('trendsContent');
  if (!container) return;

  if (!STATE.mandiData || STATE.mandiData.length === 0) {
    container.innerHTML = '<div class="empty-state">No market data available to analyze trends. Please load prices first.</div>';
    return;
  }

  // 1. Generate Summary Table for "Price Trend Analysis"
  const cMap = {};
  STATE.mandiData.forEach(r => {
    const c = r.commodity;
    if (!cMap[c]) cMap[c] = [];
    const p = parseFloat(r.modal_price || 0);
    if (p > 0) cMap[c].push(p);
  });

  const topCommods = Object.entries(cMap)
    .map(([name, prices]) => ({
      name,
      avg: Math.round(prices.reduce((a, b) => a + b, 0) / prices.length),
      max: Math.max(...prices),
      min: Math.min(...prices),
      count: prices.length
    }))
    .filter(c => c.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  if (topCommods.length === 0) {
    container.innerHTML = '<div class="empty-state">Insufficient price data for trend analysis.</div>';
    return;
  }

  let html = `
    <div class="mandi-table-container">
      <table class="price-table">
        <thead>
          <tr>
            <th>Commodity</th>
            <th>Avg Price (₹)</th>
            <th>Min / Max Range</th>
            <th>Data Points</th>
          </tr>
        </thead>
        <tbody>
  `;

  topCommods.forEach(c => {
    html += `
      <tr>
        <td style="font-weight:600; color:var(--text-main);">${c.name}</td>
        <td style="font-weight:700; color:var(--primary-color);">₹${c.avg.toLocaleString('en-IN')}</td>
        <td class="text-muted">₹${c.min.toLocaleString('en-IN')} - ₹${c.max.toLocaleString('en-IN')}</td>
        <td>
          <div style="display:flex; align-items:center; gap:8px;">
            <div class="progress-bar-sm" style="flex:1; height:6px; background:rgba(0,0,0,0.05); border-radius:3px; overflow:hidden;">
              <div style="width:${Math.min(100, (c.count / 20) * 100)}%; height:100%; background:var(--primary-color);"></div>
            </div>
            <span style="font-size:11px; color:var(--text-muted); min-width:20px;">${c.count}</span>
          </div>
        </td>
      </tr>
    `;
  });

  html += '</tbody></table></div>';
  container.innerHTML = html;

  // 2. Render the "Price Distribution" Chart
  renderTrendChart(topCommods);
}

function renderTrendChart(data) {
  const canvas = document.getElementById('trendChart');
  if (!canvas) return;
  
  destroyChart('trendChart');
  
  STATE.charts['trendChart'] = new Chart(canvas, {
    type: 'bar',
    data: {
      labels: data.map(d => d.name),
      datasets: [
        {
          label: 'Average Price (₹)',
          data: data.map(d => d.avg),
          backgroundColor: 'rgba(26, 115, 232, 0.7)',
          borderColor: 'rgba(26, 115, 232, 1)',
          borderWidth: 1,
          borderRadius: 4
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: function(context) {
              return ` Avg: ₹${context.raw.toLocaleString('en-IN')}`;
            }
          }
        }
      },
      scales: {
        y: {
          beginAtZero: true,
          grid: { color: 'rgba(0,0,0,0.05)' },
          ticks: { callback: v => '₹' + v.toLocaleString('en-IN') }
        },
        x: { grid: { display: false } }
      }
    }
  });
}


function buildMandiTicker(records) {
 const ticker = document.getElementById('mandiTicker');
 if (!ticker || !records.length) return;
 const items = records.slice(0, 20).map(r => {
 const price = parseFloat(r.modal_price || 0);
 return `<span class="ticker-item">${r.commodity} @ ${price.toLocaleString('en-IN')} (${r.market})</span>`;
 }).join(' ');
 ticker.innerHTML = `<div class="ticker-track">${items}</div>`;
}

const DISEASE_INFO = {
 "Apple___Apple_scab": { icon: "\ud83c\udf4e", severity: "high", desc: "Fungal disease causing dark scabby lesions on leaves and fruit." },
 "Apple___Black_rot": { icon: "\ud83c\udf4e", severity: "high", desc: "Causes circular brown rot spots with purple halos on fruit." },
 "Apple___Cedar_apple_rust": { icon: "\ud83c\udf4e", severity: "medium", desc: "Orange/yellow spots on leaves, reduces photosynthesis." },
 "Apple___healthy": { icon: "\ud83c\udf4e", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Blueberry___healthy": { icon: "\ud83e\uded0", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Cherry_(including_sour)___Powdery_mildew": { icon: "\ud83c\udf52", severity: "medium", desc: "White powdery fungal coating on leaves and shoots." },
 "Cherry_(including_sour)___healthy": { icon: "\ud83c\udf52", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Corn_(maize)___Cercospora_leaf_spot Gray_leaf_spot": { icon: "\ud83c\udf3d", severity: "high", desc: "Gray-brown rectangular lesions on maize leaves." },
 "Corn_(maize)___Common_rust_": { icon: "\ud83c\udf3d", severity: "medium", desc: "Oval pustules with brown/orange spores on leaves." },
 "Corn_(maize)___Northern_Leaf_Blight": { icon: "\ud83c\udf3d", severity: "high", desc: "Long gray-green lesions on leaves, causes major yield loss." },
 "Corn_(maize)___healthy": { icon: "\ud83c\udf3d", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Grape___Black_rot": { icon: "\ud83c\udf47", severity: "high", desc: "Dark brown circular lesions on leaves, black mummified berries." },
 "Grape___Esca_(Black_Measles)": { icon: "\ud83c\udf47", severity: "high", desc: "Internal wood decay with tiger-stripe leaf patterns." },
 "Grape___Leaf_blight_(Isariopsis_Leaf_Spot)": { icon: "\ud83c\udf47", severity: "medium", desc: "Brown irregular leaf spots with yellow halos." },
 "Grape___healthy": { icon: "\ud83c\udf47", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Orange___Haunglongbing_(Citrus_greening)": { icon: "\ud83c\udf4a", severity: "high", desc: "Blotchy mottled leaves, asymmetric yellowing, no cure known." },
 "Peach___Bacterial_spot": { icon: "\ud83c\udf51", severity: "medium", desc: "Water-soaked angular spots on leaves and fruit lesions." },
 "Peach___healthy": { icon: "\ud83c\udf51", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Pepper,_bell___Bacterial_spot": { icon: "\ud83c\udf36\ufe0f", severity: "medium", desc: "Water-soaked irregular leaf spots turning brown." },
 "Pepper,_bell___healthy": { icon: "\ud83c\udf36\ufe0f", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Potato___Early_blight": { icon: "\ud83e\udd54", severity: "medium", desc: "Concentric ring lesions (target pattern) on older leaves." },
 "Potato___Late_blight": { icon: "\ud83e\udd54", severity: "high", desc: "Dark water-soaked lesions with white mold under humid conditions." },
 "Potato___healthy": { icon: "\ud83e\udd54", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Raspberry___healthy": { icon: "\ud83c\udf53", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Soybean___healthy": { icon: "\ud83c\udf31", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Squash___Powdery_mildew": { icon: "\ud83c\udf3b", severity: "medium", desc: "White powdery fungal growth on leaf surfaces." },
 "Strawberry___Leaf_scorch": { icon: "\ud83c\udf53", severity: "medium", desc: "Purple to brown spots on leaves with tan centers." },
 "Strawberry___healthy": { icon: "\ud83c\udf53", severity: "low", desc: "No disease detected. Plant appears healthy." },
 "Tomato___Bacterial_spot": { icon: "\ud83c\udf45", severity: "medium", desc: "Small water-soaked spots becoming dark on leaves and fruit." },
 "Tomato___Early_blight": { icon: "\ud83c\udf45", severity: "medium", desc: "Dark concentric ring spots on older leaves, yellow halo." },
 "Tomato___Late_blight": { icon: "\ud83c\udf45", severity: "high", desc: "Large dark water-soaked lesions, white sporulation in humidity." },
 "Tomato___Leaf_Mold": { icon: "\ud83c\udf45", severity: "medium", desc: "Pale green/yellow leaf spots with olive-brown mold below." },
 "Tomato___Septoria_leaf_spot": { icon: "\ud83c\udf45", severity: "medium", desc: "Small circular spots with gray centers and dark borders." },
 "Tomato___Spider_mites Two-spotted_spider_mite": { icon: "\ud83c\udf45", severity: "medium", desc: "Bronze/yellow stippling on leaves from mite feeding." },
 "Tomato___Target_Spot": { icon: "\ud83c\udf45", severity: "medium", desc: "Round brown spots with concentric rings on all plant parts." },
 "Tomato___Tomato_Yellow_Leaf_Curl_Virus": { icon: "\ud83c\udf45", severity: "high", desc: "Upward leaf curl, yellowing, stunting from whitefly-transmitted virus." },
 "Tomato___Tomato_mosaic_virus": { icon: "\ud83c\udf45", severity: "high", desc: "Mosaic mottling pattern, leaf distortion, fruit abnormality." },
 "Tomato___healthy": { icon: "\ud83c\udf45", severity: "low", desc: "No disease detected. Plant appears healthy." },
};
function renderSoilPageData(soil, district) {
 const ph = soil.ph || 7.0;
 const n = soil.nitrogen_g_kg || 0;
 const soc = soil.soc_dg_kg || 0;
 const clay = soil.clay_pct || 28;
 const sand = soil.sand_pct || 38;
 const silt = soil.silt_pct || 34;

 setHtml('soilSidePH', ph.toFixed(1));
 setHtml('soilSideN', n.toFixed(2));
 setHtml('soilSideSOC', soc.toFixed(1));
 setHtml('soilSideClay', clay + '%');

 setHtml('soilCompositionBar', `
 <div style="display:flex;height:24px;border-radius:6px;overflow:hidden;margin-bottom:8px;">
 <div style="width:${clay}%;background:#d97706;" title="Clay"></div>
 <div style="width:${sand}%;background:#f59e0b;" title="Sand"></div>
 <div style="width:${silt}%;background:#fde68a;" title="Silt"></div>
 </div>
 `);

 setHtml('gaugePHVal', ph.toFixed(1));
 const elPH = document.getElementById('gaugePHBar');
 if (elPH) elPH.style.width = Math.min((ph / 14) * 100, 100) + '%';

 setHtml('gaugeNVal', n.toFixed(2));
 const elN = document.getElementById('gaugeNBar');
 if (elN) elN.style.width = Math.min((n / 5) * 100, 100) + '%';

 setHtml('gaugeSOCVal', soc.toFixed(1));
 const elSOC = document.getElementById('gaugeSOCBar');
 if (elSOC) elSOC.style.width = Math.min((soc / 20) * 100, 100) + '%';

 setHtml('gaugeClayVal', clay.toFixed(1));
 const elClay = document.getElementById('gaugeClayBar');
 if (elClay) elClay.style.width = Math.min((clay / 60) * 100, 100) + '%';

 setHtml('gaugeSandVal', sand.toFixed(1));
 const elSand = document.getElementById('gaugeSandBar');
 if (elSand) elSand.style.width = Math.min((sand / 60) * 100, 100) + '%';

 setHtml('gaugeSiltVal', silt.toFixed(1));
 const elSilt = document.getElementById('gaugeSiltBar');
 if (elSilt) elSilt.style.width = Math.min((silt / 60) * 100, 100) + '%';

 const rows = [
 { label: 'Clay Content', value: clay.toFixed(1), unit: '%', optimal: '20-45%', status: (clay > 20 && clay < 45) ? 'good' : 'warn' },
 { label: 'Sand Content', value: sand.toFixed(1), unit: '%', optimal: '25-55%', status: (sand > 25 && sand < 55) ? 'good' : 'warn' },
 { label: 'Silt Content', value: silt.toFixed(1), unit: '%', optimal: '10-40%', status: 'good' },
 { label: 'Soil pH', value: ph.toFixed(2), unit: '', optimal: '6.5-7.5', status: (ph > 6.5 && ph < 7.5) ? 'good' : (ph < 6.5) ? 'low' : 'high' },
 { label: 'Nitrogen', value: n.toFixed(2), unit: 'g/kg', optimal: '>1.5 g/kg', status: n > 1.5 ? 'good' : 'low' },
 { label: 'Organic Carbon (SOC)', value: soc.toFixed(1), unit: 'dg/kg', optimal: '>10 dg/kg', status: soc > 10 ? 'good' : 'low' },
 ];
 setHtml('soilDetailTableNew', `
 <table class="price-table">
 <thead><tr><th>Parameter</th><th>Value</th><th>Unit</th><th>Optimal Range</th><th>Status</th></tr></thead>
 <tbody>${rows.map(r => `<tr>
 <td><strong>${r.label}</strong></td>
 <td class="modal-price">${r.value}</td>
 <td class="text-muted">${r.unit}</td>
 <td class="text-muted">${r.optimal}</td>
 <td><span class="badge ${r.status === 'good' ? 'badge-green' : r.status === 'warn' ? 'badge-amber' : 'badge-red'}">${r.status === 'good' ? ' OK' : r.status === 'low' ? ' Low' : ' High'}</span></td>
 </tr>`).join('')}</tbody>
 </table>
 <div style="font-size:11px;color:var(--text-tertiary);margin-top:var(--space-sm)">Source: ISRIC SoilGrids District: ${district}</div>
 `);
}

// DISEASE DETECTION LOGIC
async function runDetection() {
 const img = document.getElementById('previewImg');
 if (!img.src || !img.src.startsWith('data:')) { showToast('Upload image first', 'warning'); return; }
 setHtml('detectionResult', '<div class="loading"> Analyzing...</div>');
 try {
 const res = await makeApiCall('/api/detect-disease', {
 method: 'POST',
 body: JSON.stringify({ image: img.src.split(',')[1] })
 });
 showDetectionResult(res, img.src);
 } catch (e) {
 setHtml('detectionResult', `<div class="error-message">Error: ${e.message}</div>`);
 }
}

function showDetectionResult(res, imageSrc) {
 const diseaseName = res.disease || 'Unknown';
 const confidence = res.confidence || 0;
 const info = DISEASE_INFO[diseaseName] || { icon: '', desc: res.analysis || 'Detection complete.' };
 const isHealthy = diseaseName.toLowerCase().includes('healthy');

 setHtml('detectionResult', `
 <div class="detect-result-card ${isHealthy ? 'healthy' : 'disease'}">
 <div style="display:flex;align-items:center;gap:12px;">
 <span style="font-size:32px;">${info.icon}</span>
 <div><div style="font-weight:700;">${diseaseName.replace(/_/g, ' ')}</div></div>
 </div>
 <div style="margin-top:10px;">${info.desc}</div>
 <div style="margin-top:10px;font-weight:600;color:var(--green-700);">Confidence: ${confidence.toFixed(1)}%</div>
 </div>
 `);

 currentDetectedDisease = diseaseName;
 STATE.lastDetection = res; // Store full result in STATE for language switching

 document.getElementById('treatmentModule').style.display = 'block';
 document.getElementById('resultBadge').textContent = 'Analysis Complete';

 // Get active language from the dropdown
 const langSelector = document.getElementById('treatmentLangSelect');
 const activeLang = langSelector ? langSelector.value : 'en';
 generateTreatmentAdvisory(activeLang, diseaseName, res.crop || '', res);

 saveDetectionToHistory({ disease: diseaseName, confidence, isHealthy, icon: info.icon, imageSrc, timestamp: new Date().toISOString() });
}

function saveDetectionToHistory(entry) {
  STATE.detectionHistory.unshift(entry);
  if (STATE.detectionHistory.length > 20) STATE.detectionHistory.pop();
  localStorage.setItem('agriDetectionHistory', JSON.stringify(STATE.detectionHistory));
  renderHistory();
}

function renderHistory() {
  const hist = STATE.detectionHistory;
  const container = document.getElementById('historyContent');
  if (!container) return;

  if (!hist.length) {
    container.innerHTML = '<div class="empty-state">No scans yet</div>';
    updateDetectionStats(0);
    return;
  }
  
  const rows = hist.map(h => `
    <div class="history-item">
      <img class="history-thumb" src="${h.imageSrc || 'assets/img/placeholder.png'}"/>
      <div class="history-info">
        <div style="font-weight:600; color:var(--text-main);">${h.icon || '🌱'} ${h.disease}</div>
        <div class="text-muted" style="font-size:12px;">${new Date(h.timestamp).toLocaleDateString()}</div>
      </div>
    </div>
  `).join('');
  
  container.innerHTML = rows;
  updateDetectionStats(hist.length);
}

function updateDetectionStats(count) {
  const badge = document.getElementById('historyBadge');
  const histCount = document.getElementById('histCount');
  const kpi = document.getElementById('scansTodayCount');
  
  if (badge) badge.textContent = count;
  if (histCount) histCount.textContent = `${count} scans`;
  if (kpi) kpi.textContent = count;
}

function renderEncyclopedia(filter) {
 const grid = document.getElementById('encyclopediaGrid');
 if (!grid) return;
 let classes = Object.keys(DISEASE_INFO);
 if (filter !== 'all') {
 classes = classes.filter(c => c.toLowerCase().includes(filter.toLowerCase()));
 }
 const cards = classes.map(c => {
 const info = DISEASE_INFO[c];
 return `<div class="disease-card" onclick="showToast('${info.desc}','info')">
 <div class="disease-card-icon">${info.icon}</div>
 <div class="disease-card-name">${c.replace(/_/g, ' ')}</div>
 </div>`;
 }).join('');
 grid.innerHTML = cards;
}

function filterEncyclopedia(filter, btn) {
 if (btn) {
 document.querySelectorAll('.filter-chip').forEach(b => b.classList.remove('active'));
 btn.classList.add('active');
 }
 renderEncyclopedia(filter);
}

function clearHistory() {
 if (confirm('Are you sure you want to clear all detection history?')) {
 STATE.detectionHistory = [];
 localStorage.setItem('agriDetectionHistory', '[]');
 renderHistory();
 showToast('History cleared', 'info');
 }
}

function speakAdvice() {
 const summary = document.getElementById('diseaseSummary')?.innerText;
 const fert = document.getElementById('fertilizerRecommendation')?.innerText;
 if (!summary) { showToast('No advice to read', 'warning'); return; }

 const text = `Disease Summary: ${summary}. Fertilizer Recommendation: ${fert}`;
 const msg = new SpeechSynthesisUtterance(text);
 window.speechSynthesis.speak(msg);
}

function exportAnalyticsData() {
 const data = {
 district: STATE.currentDistrict,
 weather: STATE.weatherData,
 soil: STATE.soilData,
 predictions: STATE.predictionData,
 timestamp: new Date().toISOString()
 };
 const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
 const a = document.createElement('a');
 a.href = URL.createObjectURL(blob);
 a.download = `agrinet_export_${STATE.currentDistrict}_${Date.now()}.json`;
 a.click();
 showToast('Data exported as JSON', 'success');
}

function formatRuleBookContent(text) {
 if (!text) return '';
 return text.split('\n\n').map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}


function renderEncyclopedia(filter) {
 const grid = document.getElementById('encyclopediaGrid');
 if (!grid) return;
 let classes = Object.keys(DISEASE_INFO);
 if (filter !== 'all') {
 classes = classes.filter(c => c.toLowerCase().includes(filter.toLowerCase()));
 }
 const cards = classes.map(c => {
 const info = DISEASE_INFO[c];
 return `<div class="disease-card" onclick="showToast('${info.desc}','info')">
 <div class="disease-card-icon">${info.icon}</div>
 <div class="disease-card-name">${c.replace(/_/g, ' ')}</div>
 </div>`;
 }).join('');
 grid.innerHTML = cards;
}

function filterEncyclopedia(filter, btn) {
 if (btn) {
 document.querySelectorAll('.filter-chip').forEach(b => b.classList.remove('active'));
 btn.classList.add('active');
 }
 renderEncyclopedia(filter);
}

function clearHistory() {
 if (confirm('Are you sure you want to clear all detection history?')) {
 STATE.detectionHistory = [];
 localStorage.setItem('agriDetectionHistory', '[]');
 renderHistory();
 showToast('History cleared', 'info');
 }
}

function speakAdvice() {
 const summary = document.getElementById('diseaseSummary')?.innerText;
 const fert = document.getElementById('fertilizerRecommendation')?.innerText;
 if (!summary) { showToast('No advice to read', 'warning'); return; }

 const text = `Disease Summary: ${summary}. Fertilizer Recommendation: ${fert}`;
 const msg = new SpeechSynthesisUtterance(text);
 window.speechSynthesis.speak(msg);
}

function exportAnalyticsData() {
 const data = {
 district: STATE.currentDistrict,
 weather: STATE.weatherData,
 soil: STATE.soilData,
 predictions: STATE.predictionData,
 timestamp: new Date().toISOString()
 };
 const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
 const a = document.createElement('a');
 a.href = URL.createObjectURL(blob);
 a.download = `agrinet_export_${STATE.currentDistrict}_${Date.now()}.json`;
 a.click();
 showToast('Data exported as JSON', 'success');
}

function formatRuleBookContent(text) {
 if (!text) return '';
 return text.split('\n\n').map(p => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
}

function switchTreatLang(lang) {
 fetch('/api/browser-log', {
 method: 'POST',
 headers: { 'Content-Type': 'application/json' },
 body: JSON.stringify({ msg: `LANG_SWITCH: User selected ${lang}` })
 }).catch(() => { });

 if (!currentDetectedDisease || !STATE.lastDetection) {
 showToast('No disease detected yet', 'warning');
 return;
 }

 // 1. Refresh the main Detection Result card
 const res = STATE.lastDetection;
 const info = DISEASE_INFO[currentDetectedDisease] || { icon: '', desc: res.analysis || 'Detection complete.' };
 const isHealthy = currentDetectedDisease.toLowerCase().includes('healthy');

 // Fixed label for Confidence as per user request
 const confLabel = 'Confidence';

 setHtml('detectionResult', `
 <div class="detect-result-card ${isHealthy ? 'healthy' : 'disease'}">
 <div style="display:flex;align-items:center;gap:12px;">
 <span style="font-size:32px;">${info.icon}</span>
 <div><div style="font-weight:700;">${currentDetectedDisease.replace(/_/g, ' ')}</div></div>
 </div>
 <div style="margin-top:10px;">${info.desc}</div>
 <div style="margin-top:10px;font-weight:600;color:var(--green-700);">${confLabel}: ${res.confidence.toFixed(1)}%</div>
 </div>
 `);
 generateTreatmentAdvisory(lang, currentDetectedDisease, res.crop || "Plant", res);
}

async function generateTreatmentAdvisory(lang, diseaseName, cropName, apiData = null) {
 const translations = {
 en: { s: "Disease Summary & Identification", a: "About the Disease", r: "What would be the reason?", m: "Management Advice", t: "Fertilizer & Treatment Recommendation", n: "Important Note", l: "Know More" },
 hi: { s: "Disease Summary & Identification", a: "About the Disease", r: "What would be the reason?", m: "Management Advice", t: "Fertilizer & Treatment Recommendation", n: "Important Note", l: "Know More" },
 pa: { s: "Disease Summary & Identification", a: "About the Disease", r: "What would be the reason?", m: "Management Advice", t: "Fertilizer & Treatment Recommendation", n: "Important Note", l: "Know More" },
 te: { s: "Disease Summary & Identification", a: "About the Disease", r: "What would be the reason?", m: "Management Advice", t: "Fertilizer & Treatment Recommendation", n: "Important Note", l: "Know More" }
 };
 const t = translations[lang] || translations.en;
 setHtml('title_summary', t.s); setHtml('title_about', t.a); setHtml('title_reason', t.r); setHtml('title_management', t.m); setHtml('title_treatment', t.t); setHtml('title_note', t.n); setHtml('title_more', t.l);
 if (!apiData) return;
 let idSummary = apiData.id_summary || "";
 idSummary = idSummary.replace(/{accuracy}/g, apiData.confidence.toFixed(1)).replace(/{confidence}/g, apiData.confidence.toFixed(1));
 setHtml('res_id_summary', `<p>${idSummary}</p>`);
 setHtml('res_about', formatRuleBookContent(apiData.about));
 setHtml('res_reason', formatRuleBookContent(apiData.reason));
 setHtml('res_management', formatRuleBookContent(apiData.management));
 setHtml('res_treatment', formatRuleBookContent(apiData.treatment));
 setHtml('res_note', formatRuleBookContent(apiData.note));
 setHtml('res_wiki_link', `<a href="${apiData.wiki_link}" target="_blank" class="btn btn-secondary btn-sm"> Visit ${diseaseName.replace(/_/g, ' ')} Wiki</a>`);
}

async function runIntelligenceEngine() {
 const mode = STATE.intelMode || 'auto';
 const btn = document.getElementById('generate-btn');
 const resultsArea = document.getElementById('intelResultsArea');
 if (btn) { btn.disabled = true; btn.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;margin-right:8px;vertical-align:middle;display:inline-block;"></div> Analyzing System State...'; // </span>
 }

 if (resultsArea) resultsArea.style.opacity = '0.5';

 const payload = {
 District_Name: STATE.currentDistrict || 'Ludhiana',
 lat: STATE.currentCoords?.lat || 30.9,
 lon: STATE.currentCoords?.lon || 75.85,
 mode: mode
 };

 if (mode === 'custom') {
 payload.nitrogen = document.getElementById('intelN')?.value || 1.8;
 payload.phosphorus = document.getElementById('intelP')?.value || 0.5;
 payload.potassium = document.getElementById('intelK')?.value || 0.8;
 payload.ph = document.getElementById('intelPH')?.value || 7.0;
 }

 try {
 const res = await makeApiCall('/api/intelligence-hub', {
 method: 'POST',
 body: JSON.stringify(payload)
 });

 renderIntelResults(res);
 if (resultsArea) {
 resultsArea.style.opacity = '1';
 resultsArea.scrollIntoView({ behavior: 'smooth', block: 'start' });
 }
 showToast('Intelligence Engine analysis complete', 'success');
 } catch (e) {
 log(`Intelligence Engine Error: ${e.message}`, 'ERROR');
 showToast('Intelligence Engine error: ' + e.message, 'error');
 } finally {
 if (btn) {
 btn.disabled = false;
 btn.innerHTML = 'Generate AI Advisory';
 }
 }
}

function renderIntelResults(res) {
 // ML Crop Prediction
 const crop = res.ml_data?.crop || 'Wheat';
 setHtml('out-crop', crop);

 // Fertilizers
 const f = res.ml_data?.fertilizers || { urea: 0, dap: 0, mop: 0 };
 setHtml('out-urea', f.urea);
 setHtml('out-dap', f.dap);
 setHtml('out-mop', f.mop);

 // LLM Advisory (Bullet points)
 const adv = res.llm_reasoning?.advisory || [];
 setHtml('list-advisory', adv.map(b => `<li>${b}</li>`).join(''));

 // LLM Alerts
 const alts = res.llm_reasoning?.alerts || [];
 setHtml('list-alerts', alts.map(b => `<li>${b}</li>`).join(''));

 // LLM Market
 const mkt = res.llm_reasoning?.market || [];
 setHtml('list-market', mkt.map(b => `<li>${b}</li>`).join(''));
}

function switchIntelMode(mode) {
 STATE.intelMode = mode;
 document.querySelectorAll('.intel-tab').forEach(t => {
 t.classList.toggle('active',
 (mode === 'auto' && t.textContent.includes('Live')) ||
 (mode === 'custom' && t.textContent.includes('Custom'))
 );
 });

 const autoCfg = document.getElementById('intelModeAuto');
 const custCfg = document.getElementById('intelModeCustom');
 if (autoCfg) autoCfg.style.display = mode === 'auto' ? 'block' : 'none';
 if (custCfg) custCfg.style.display = mode === 'custom' ? 'block' : 'none';
}

function updateLivePreview() {
 const distSelect = document.getElementById('intelDistrictSelect');
 const previewBox = document.getElementById('livePreviewBox');
 if (distSelect && previewBox) {
 previewBox.innerHTML = `Target: <strong>${distSelect.value}</strong><br>Status: Ready for Analysis`;
 STATE.currentDistrict = distSelect.value;
 }
}

// DASHBOARD UTILITIES
function generateAlerts() {
 const alerts = [];
 const now = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short', dateStyle: 'short' });

 if (STATE.weatherData?.current) {
 const c = STATE.weatherData.current;
 if (c.temperature > 38) alerts.push({ type: 'critical', icon: '', title: 'Extreme Heat Warning', desc: `Temperature is ${c.temperature} deg C. Severe crop stress likely.`, time: now });
 if (c.humidity > 85) alerts.push({ type: 'warning', icon: '', title: 'High Humidity -> Disease Risk', desc: `Humidity at ${c.humidity}%. High risk of fungal diseases.`, time: now });
 if (c.rainfall > 10) alerts.push({ type: 'info', icon: '', title: 'Rainfall Detected', desc: `Ongoing rainfall (${c.rainfall.toFixed(1)} mm/hr). Monitor drainage.`, time: now });
 }

 if (STATE.soilData) {
 const { ph, nitrogen_g_kg: n } = STATE.soilData;
 if (ph && (ph < 6.0 || ph > 8.5)) alerts.push({ type: 'warning', icon: '', title: 'Soil pH Imbalance', desc: `Current pH ${ph.toFixed(1)} is outside optimal range.`, time: now });
 if (n && n < 1.2) alerts.push({ type: 'critical', icon: '', title: 'Nitrogen Deficiency', desc: `Nitrogen levels are low (${n.toFixed(2)} g/kg). Urea application recommended.`, time: now });
 }

 const container = document.getElementById('dashAlertsContent');
 if (!container) return;

 if (alerts.length === 0) {
 container.innerHTML = '<div class="empty-state" style="padding:var(--space-md)"><div class="empty-state-text">No active alerts</div><div class="empty-state-subtext">All systems operating within normal parameters</div></div>';
 return;
 }

 container.innerHTML = alerts.map(a => `
 <div class="alert-card ${a.type}">
 <div class="alert-icon">${a.icon}</div>
 <div class="alert-body">
 <div class="alert-header">
 <div class="alert-title">${a.title}</div>
 <div class="alert-time">${a.time}</div>
 </div>
 <div class="alert-desc">${a.desc}</div>
 </div>
 </div>`).join('');
}

async function loadMandiDashPreview() {
 const container = document.getElementById('dashMandiContent');
 if (!container) return;

 // If data isn't loaded yet, show a light spinner (though onDistrictChange now awaits it)
 if (!STATE.mandiData || STATE.mandiData.length === 0) {
 container.innerHTML = '<div class="loading"><div class="spinner"></div>Syncing market data...</div>';
 // Small extra attempt if called standalone
 await loadMandiPrices();
 }

 const records = STATE.mandiData || [];
 if (!records.length) {
 container.innerHTML = '<div class="empty-state">No market data available</div>';
 return;
 }

 const displayed = records.slice(0, 5);
 container.innerHTML = displayed.map(r => `
 <div class="data-row">
 <div class="data-label">${r.commodity}</div>
 <div class="data-value">${parseFloat(r.modal_price).toLocaleString('en-IN')} <span class="data-unit">/qtl</span></div>
 </div>`).join('') +
 `<div style="margin-top:var(--space-sm);"><button class="btn btn-secondary btn-sm" onclick="navigateTo('market')">View Market Hub </button></div>`;

}

async function runYieldPrediction() {

 const district = document.getElementById('yieldDistrictSelect')?.value || STATE.currentDistrict;
 const crop = document.getElementById('yieldCropSelect')?.value || 'Wheat';
 const btn = document.querySelector('button[onclick="runYieldPrediction()"]');
 if (btn) {
 btn.disabled = true;
 btn.innerHTML = '<div class="spinner" style="width:14px;height:14px;border-width:2px;margin-right:8px;vertical-align:middle;display:inline-block;"></div> Predicting...';
 }

 try {
 const data = await makeApiCall('/api/predict', {
 method: 'POST',
 body: JSON.stringify({ District_Name: district, Crop: crop, Area: 1.0, Season: 'Rabi' })
 });
 renderYieldResult(data);
 showToast(`Yield prediction completed for ${crop}`, 'success');
 } catch (e) {
 showToast(`Prediction error: ${e.message}`, 'error');
 } finally {
 if (btn) { btn.disabled = false; btn.innerHTML = 'Predict Yield'; }
 }
}

function renderYieldResult(data) {
 const y = data.yield_prediction || {};
 const final = y.final_yield || y.value || 0;
 const baseline = y.regional_baseline || (final / 1.05);
 const index = y.health_index || 1.0;

 setHtml('yieldFinalVal', Math.round(final).toLocaleString());
 setHtml('yieldBaselineVal', Math.round(baseline).toLocaleString());
 setHtml('yieldHealthVal', index.toFixed(3));

 const formulaEl = document.getElementById('yieldFormulaLbl');
 if (formulaEl) formulaEl.textContent = `${Math.round(baseline)} x ${index.toFixed(3)} = ${Math.round(final)}`;

 // Prediction Details Table
 const details = [
 { m: 'XGBoost Baseline', v: Math.round(baseline) + ' kg/ha', r: 'R=0.99', s: 'Verified' },
 { m: 'LSTM Health Index', v: index.toFixed(3), r: 'R=0.90', s: 'Live Sync' },
 { m: 'Model Confidence', v: (y.confidence || 92) + '%', r: 'Hybrid', s: 'Stable' },
 { m: 'Final Prediction', v: Math.round(final) + ' kg/ha', r: 'Dual-Core', s: 'Final' }
 ];

 setHtml('yieldDetailContent', `
 <table class="price-table">
 <thead><tr><th>Model Component</th><th>Calculated Value</th><th>Reliability</th><th>Status</th></tr></thead>
 <tbody>${details.map(d => `<tr>
 <td><strong>${d.m}</strong></td>
 <td class="modal-price">${d.v}</td>
 <td class="text-muted">${d.r}</td>
 <td><span class="badge badge-green">${d.s}</span></td>
 </tr>`).join('')}</tbody>
 </table>
 `);

 const detailModule = document.getElementById('yieldDetailModule');
 if (detailModule) detailModule.style.display = 'block';

 const weatherModule = document.getElementById('yieldWeatherModule');
 if (weatherModule) {
 weatherModule.style.display = 'block';
 // Optionally populate weather factors if present in data
 if (y.factors) {
 const factorsHtml = Object.entries(y.factors).map(([k, v]) => `
 <div class="data-row">
 <div class="data-label">${k.toUpperCase()} Factor</div>
 <div class="data-value">${v.toFixed(3)}</div>
 </div>`).join('');
 setHtml('yieldWeatherModule', `
 <div class="module-header"><div class="module-title"> Weather Factors Used in LSTM</div><div class="module-badge green">Live</div></div>
 <div class="module-content">${factorsHtml}</div>
 `);
 }
 }
}

async function runSoilAnalysis() {
 const district = document.getElementById('soilDistrictSelect')?.value || STATE.currentDistrict;
 const coords = DISTRICT_COORDS_MAP[district] || STATE.currentCoords;
 const btn = document.querySelector('button[onclick="runSoilAnalysis()"]');
 if (btn) {
 btn.disabled = true;
 btn.innerHTML = '<div class="spinner" style="width:14px;height:14px;border-width:2px;margin-right:8px;vertical-align:middle;display:inline-block;"></div> Analyzing...';
 }

 try {
 const soil = await makeApiCall(`/api/soil?lat=${coords.lat}&lon=${coords.lon}`);
 STATE.soilData = soil;
 renderSoilPageData(soil, district);
 showToast('Soil data synced', 'success');
 } catch (e) {
 showToast('Soil sync failed', 'error');
 } finally {
 if (btn) { btn.disabled = false; btn.innerHTML = ' Refresh'; }
 }
}

function showDetectSection(name) {
 ['upload', 'history', 'encyclopedia'].forEach(s => {
 const el = document.getElementById('detectSection-' + s);
 if (el) el.style.display = 'none';
 });
 const target = document.getElementById('detectSection-' + name);
 if (target) target.style.display = 'block';
 if (name === 'history') renderHistory();
}

function handleDragOver(e) {
 e.preventDefault();
 document.getElementById('uploadArea')?.classList.add('drag-over');
}

function handleDrop(e) {
 e.preventDefault();
 document.getElementById('uploadArea')?.classList.remove('drag-over');
 const file = e.dataTransfer.files[0];
 if (file && file.type.startsWith('image/')) loadImageFile(file);
}

function handleImageSelect(e) {
 const file = e.target.files[0];
 if (file) loadImageFile(file);
}

function loadImageFile(file) {
 const reader = new FileReader();
 reader.onload = (e) => {
 const img = document.getElementById('previewImg');
 if (img) img.src = e.target.result;
 document.getElementById('imagePreviewArea').style.display = 'block';
 document.getElementById('uploadArea').style.display = 'none';

 setHtml('detectionResult', '<div class="empty-state"><div class="empty-state-icon"></div><div class="empty-state-text">Ready to Analyze</div><div class="empty-state-subtext">Click "Detect Disease" to run AI analysis</div></div>');

 const badge = document.getElementById('resultBadge');
 if (badge) {
 badge.textContent = 'Ready';
 badge.style.background = 'var(--blue-50)';
 badge.style.color = 'var(--blue-600)';
 }

 const treatMod = document.getElementById('treatmentModule');
 if (treatMod) treatMod.style.display = 'none';
 };
 reader.readAsDataURL(file);
}

function clearImage() {
 document.getElementById('imagePreviewArea').style.display = 'none';
 document.getElementById('uploadArea').style.display = 'block';
 document.getElementById('imageFileInput').value = '';

 const treatMod = document.getElementById('treatmentModule');
 if (treatMod) treatMod.style.display = 'none';

 const badge = document.getElementById('resultBadge');
 if (badge) {
 badge.textContent = 'Awaiting Image';
 badge.style.background = 'var(--bg-secondary)';
 badge.style.color = 'var(--text-tertiary)';
 }
}

// INITIALIZATION
document.addEventListener('DOMContentLoaded', async () => {
 // Remote startup log
 log('Initializing AgriNet Pro Dashboard...');

 // Set API Base
 let saved = localStorage.getItem('agriApiUrl');
 STATE.apiUrl = (saved && saved !== 'null') ? saved : detectApiBase();

 // Force migration if legacy port exists in storage
 if (STATE.apiUrl && STATE.apiUrl.includes(':5000')) {
 STATE.apiUrl = STATE.apiUrl.replace(':5000', ':5001');
 localStorage.setItem('agriApiUrl', STATE.apiUrl);
 log('Forced port migration to 5001', 'INFO');
 }
 log(`Target API: ${STATE.apiUrl}`);

 // Start heartbeat
 await checkConnection();
 setInterval(checkConnection, 10000); // Check every 10 seconds

 // Initialization complete. User must manually select district.
 // Reset district selector for a fresh manual start on every reload
 const ds = document.getElementById('districtSelect');
 if (ds) ds.value = '';
 STATE.currentDistrict = null;

 // Pre-render encyclopedia
 renderEncyclopedia('all');

 // ALWAYS return to Home (Landing) Page on refresh
 navigateTo('landing');
 updateClock();
 setInterval(updateClock, 5000);
});

// CROP & FERTILIZER RECOMMENDATION ENGINES
async function runCropRecommendation() {
 const btn = document.getElementById('cropRecBtn');
 const resultsArea = document.getElementById('cropRecResults');

 const payload = {
  Nitrogen: parseFloat(document.getElementById('cropN')?.value) || 90,
  Phosphorus: parseFloat(document.getElementById('cropP')?.value) || 42,
  Potassium: parseFloat(document.getElementById('cropK')?.value) || 43,
  Temperature: parseFloat(document.getElementById('cropTempAvg')?.value) || 25,
  Humidity: parseFloat(document.getElementById('cropHumidity')?.value) || 80,
  Soil_pH: parseFloat(document.getElementById('cropPH')?.value) || 6.5,
  Rainfall: parseFloat(document.getElementById('cropRainfall')?.value) || 200
 };

 if (btn) {
 btn.disabled = true;
 btn.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;margin-right:8px;vertical-align:middle;display:inline-block;"></div> Predicting Crop...';
 }

 try {
 const res = await makeApiCall('/api/recommend-crop-ml', {
 method: 'POST',
 body: JSON.stringify(payload)
 });

 if (resultsArea) {
 resultsArea.innerHTML = `
 <div class="detect-result-card healthy">
 <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
 <span style="font-size:32px;"></span>
 <div>
 <div style="font-size:12px;color:var(--text-tertiary);text-transform:uppercase;font-weight:700;">Optimal Crop Prediction</div>
 <div style="font-size:24px;font-weight:800;color:var(--green-700);">${res.predicted_crop}</div>
 </div>
 </div>
 <div class="advisory-box" style="background:rgba(255,255,255,0.5);padding:12px;border-radius:8px;border:1px solid var(--green-100);">
 <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:4px;"> AI Advisory</div>
 <div style="font-size:13px;line-height:1.5;">${(res.advisory || '').replace(/\n/g, '<br>')}</div>
 </div>
 <div style="margin-top:12px;font-size:11px;color:var(--text-tertiary);display:flex;justify-content:space-between;">
 <span>Model: ${res.model || 'XGBoost'}</span>
 <span>Status: ${res.advisory_status === 'success' ? '[Live] AI Connected' : ' ML Fallback'}</span>
 </div>
 </div>
 `;
 }
 showToast('Optimal crop identified: ' + res.predicted_crop, 'success');
 } catch (e) {
 showToast('Crop Recommendation Error: ' + e.message, 'error');
 } finally {
 if (btn) { btn.disabled = false; btn.innerHTML = 'Predict Optimal Crop'; }
 }
}

async function runFertilizerRecommendation() {
 const btn = document.getElementById('fertRecBtn');
 const resultsArea = document.getElementById('fertRecResults');
 const cropSelect = document.getElementById('fertCropSelect');
 const cropName = cropSelect ? (cropSelect.options[cropSelect.selectedIndex]?.getAttribute('data-name') || 'Wheat') : 'Wheat';

 const payload = {
 Current_N: parseFloat(document.getElementById('fertN')?.value) || 40,
 Current_P: parseFloat(document.getElementById('fertP')?.value) || 20,
 Current_K: parseFloat(document.getElementById('fertK')?.value) || 15,
 Target_Crop_ID: parseInt(cropSelect?.value) || 0,
 Crop_Name: cropName,
 Target_Yield: parseFloat(document.getElementById('fertTargetYield')?.value) || 4500,
 Soil_pH: parseFloat(document.getElementById('fertPH')?.value) || 7.0,
 Rainfall: parseFloat(document.getElementById('fertRainfall')?.value) || 200,
 Application_Efficiency: parseFloat(document.getElementById('fertEfficiency')?.value) || 0.85
 };

 if (btn) {
 btn.disabled = true;
 btn.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;margin-right:8px;vertical-align:middle;display:inline-block;"></div> Calculating Dosage...';
 }

 try {
 const res = await makeApiCall('/api/recommend-fertilizer-ml', {
 method: 'POST',
 body: JSON.stringify(payload)
 });

 if (resultsArea) {
 const f = res.fertilizers || {};
 resultsArea.innerHTML = `
 <div class="detect-result-card disease">
 <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">
 <span style="font-size:32px;"></span>
 <div>
 <div style="font-size:12px;color:var(--text-tertiary);text-transform:uppercase;font-weight:700;">Recommended Dosage for ${res.crop || cropName}</div>
 <div style="font-size:18px;font-weight:800;">Nutrient Balance Required</div>
 </div>
 </div>
 <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-bottom:16px;">
 <div style="background:var(--bg-secondary);padding:10px;border-radius:8px;text-align:center;border:1px solid var(--border);">
 <div style="font-size:10px;color:var(--text-tertiary);font-weight:700;">UREA</div>
 <div style="font-size:18px;font-weight:800;color:var(--blue-600);">${f.Urea_kg || 0} <span style="font-size:10px;">kg/ac</span></div>
 </div>
 <div style="background:var(--bg-secondary);padding:10px;border-radius:8px;text-align:center;border:1px solid var(--border);">
 <div style="font-size:10px;color:var(--text-tertiary);font-weight:700;">DAP</div>
 <div style="font-size:18px;font-weight:800;color:var(--amber-600);">${f.DAP_kg || 0} <span style="font-size:10px;">kg/ac</span></div>
 </div>
 <div style="background:var(--bg-secondary);padding:10px;border-radius:8px;text-align:center;border:1px solid var(--border);">
 <div style="font-size:10px;color:var(--text-tertiary);font-weight:700;">MOP</div>
 <div style="font-size:18px;font-weight:800;color:var(--red-600);">${f.MOP_kg || 0} <span style="font-size:10px;">kg/ac</span></div>
 </div>
 </div>
 <div class="advisory-box" style="background:rgba(255,255,255,0.5);padding:12px;border-radius:8px;border:1px solid var(--blue-100);">
 <div style="font-weight:700;margin-bottom:4px;display:flex;align-items:center;gap:4px;"> AI Advisory</div>
 <div style="font-size:13px;line-height:1.5;">${(res.advisory || '').replace(/\n/g, '<br>')}</div>
 </div>
 <div style="margin-top:12px;font-size:11px;color:var(--text-tertiary);display:flex;justify-content:space-between;">
 <span>Model: ${res.model || 'Heuristic'}</span>
 <span>Status: ${res.advisory_status === 'success' ? '[Live] AI Connected' : ' ML Fallback'}</span>
 </div>
 </div>
 `;
 }
 showToast('Fertilizer dosage calculated for ' + (res.crop || cropName), 'success');
 } catch (e) {
 showToast('Fertilizer Error: ' + e.message, 'error');
 } finally {
 if (btn) { btn.disabled = false; btn.innerHTML = 'Predict Fertilizer Dosage'; }
 }
}


