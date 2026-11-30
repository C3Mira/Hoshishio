/* core/weather.js —— 基于 IP 的轻量天气（window.MLS.weather）
   - 使用 ipapi.co 获取城市与经纬度，再用 Open-Meteo 获取当前天气
   - 结果缓存 30 分钟，失败静默返回 null，不阻塞页面
   - 不发送任何学习数据，只发送普通网络请求 */
(function () {
  const MLS = window.MLS = window.MLS || {};
  const KEY = 'mls:weather:v1';
  const TTL = 30 * 60 * 1000;

  const CODE = {
    0: { icon: '☀️', label: '晴' },
    1: { icon: '🌤️', label: '大致晴' },
    2: { icon: '⛅', label: '多云' },
    3: { icon: '☁️', label: '阴' },
    45: { icon: '🌫️', label: '雾' },
    48: { icon: '🌫️', label: '雾凇' },
    51: { icon: '🌦️', label: '小毛毛雨' },
    53: { icon: '🌦️', label: '毛毛雨' },
    55: { icon: '🌧️', label: '密毛毛雨' },
    61: { icon: '🌧️', label: '小雨' },
    63: { icon: '🌧️', label: '中雨' },
    65: { icon: '🌧️', label: '大雨' },
    71: { icon: '❄️', label: '小雪' },
    73: { icon: '❄️', label: '中雪' },
    75: { icon: '❄️', label: '大雪' },
    80: { icon: '🌦️', label: '阵雨' },
    81: { icon: '🌧️', label: '阵雨' },
    82: { icon: '⛈️', label: '强阵雨' },
    95: { icon: '⛈️', label: '雷雨' },
    96: { icon: '⛈️', label: '雷雨冰雹' },
    99: { icon: '⛈️', label: '强雷雨' }
  };

  function readCache() {
    try {
      const raw = localStorage.getItem(KEY);
      const v = raw ? JSON.parse(raw) : null;
      if (v && v.at && Date.now() - v.at < TTL && v.text) return v;
    } catch (e) { }
    return null;
  }
  function writeCache(v) {
    try { localStorage.setItem(KEY, JSON.stringify(Object.assign({ at: Date.now() }, v))); } catch (e) { }
  }

  async function fetchJson(url, timeoutMs) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 6000) : null;
    try {
      const r = await fetch(url, { signal: ctrl ? ctrl.signal : undefined, headers: { Accept: 'application/json' } });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await r.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function get() {
    const cached = readCache();
    if (cached) { MLS.weather.lastText = cached.text; return cached; }
    try {
      let ip = null;
      try { ip = await fetchJson('https://freeipapi.com/api/json', 6000); } catch (e) { ip = null; }
      if (!ip || !isFinite(Number(ip.latitude)) || !isFinite(Number(ip.longitude))) {
        try { ip = await fetchJson('https://ipapi.co/json/', 6000); } catch (e) { ip = null; }
      }
      if (!ip || !isFinite(Number(ip.latitude)) || !isFinite(Number(ip.longitude))) return null;
      const city = String(ip.city || ip.cityName || ip.region || ip.regionName || ip.country_name || ip.countryName || '').trim();
      const weather = await fetchJson('https://api.open-meteo.com/v1/forecast?latitude=' + encodeURIComponent(ip.latitude) + '&longitude=' + encodeURIComponent(ip.longitude) + '&current_weather=true&timezone=auto', 6000);
      const cur = weather && weather.current_weather;
      if (!cur) return null;
      const code = CODE[Number(cur.weathercode)] || { icon: '🌡️', label: '天气' };
      const v = {
        city: city || '本地',
        temp: Math.round(Number(cur.temperature)),
        icon: code.icon,
        label: code.label,
        text: code.icon + ' ' + Math.round(Number(cur.temperature)) + '°C ' + code.label
      };
      MLS.weather.lastText = v.text;
      writeCache(v);
      return Object.assign({ at: Date.now() }, v);
    } catch (e) {
      return null;
    }
  }

  MLS.weather = { get, lastText: '' };
})();
