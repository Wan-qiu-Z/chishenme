/* 今天吃什么 —— 前端逻辑
 * v1.1
 * - 不填高德 Key 也能用：直接跳高德地图找附近店铺
 * - 填了 Key：在 App 内看店铺列表，点一家直接导航
 * - 定位失败可用「城市」兜底
 * - 支持分享、PWA 安装、URL 预配置
 */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const DAY = 86400000;
  const SRC = 'chishenme';
  const CONFIG = Object.assign({ amapKey: '', city: '', shareUrl: '' }, window.APP_CONFIG || {});
  let deferredPrompt = null;

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    const btn = document.getElementById('installApp');
    if (btn) btn.hidden = false;
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const btn = document.getElementById('installApp');
    if (btn) btn.hidden = true;
    toast('已安装，可以从桌面直接打开');
  });

  /* ---------------- 存储 ---------------- */
  const store = {
    read(key, fb) {
      try {
        const raw = localStorage.getItem('csm:' + key);
        return raw ? JSON.parse(raw) : fb;
      } catch (e) { return fb; }
    },
    write(key, val) {
      try { localStorage.setItem('csm:' + key, JSON.stringify(val)); } catch (e) { /* 忽略 */ }
    },
    remove(key) {
      try { localStorage.removeItem('csm:' + key); } catch (e) { /* 忽略 */ }
    },
  };

  /* ---------------- 配置读取 ---------------- */
  function storedKey() {
    const v = store.read('amapKey', null);
    return v === null ? null : String(v || '').trim();
  }
  function amapKey() {
    const local = storedKey();
    if (local !== null) return local;
    return String(CONFIG.amapKey || '').trim();
  }
  function effectiveCity() {
    const local = store.read('city', null);
    if (local !== null) return String(local || '').trim();
    return String(CONFIG.city || '').trim();
  }
  function savedRadius() {
    const r = Number(store.read('radius', 3000));
    return RADII.some((x) => x.v === r) ? r : 3000;
  }

  /* ---------------- 常量 ---------------- */
  const SCENES = [
    { id: 'auto', label: '自动' },
    { id: 'solo', label: '一个人' },
    { id: 'friends', label: '和朋友' },
    { id: 'family', label: '和家人' },
    { id: 'work', label: '工作餐' },
    { id: 'takeout', label: '点外卖' },
    { id: 'late', label: '深夜' },
  ];
  const SCENE_LABEL = {
    solo: '一个人吃', friends: '朋友聚餐', family: '家人一起吃',
    work: '工作餐', takeout: '点外卖', late: '深夜宵夜',
  };
  const SCENE_REASON = {
    solo: '一个人吃也不尴尬，不用凑人',
    friends: '适合一群人边吃边聊',
    family: '一家老小都能吃得惯',
    work: '工作日中午，快进快出',
    takeout: '点外卖就能送到，不用出门',
    late: '这个点还吃得到，专门留给夜猫子',
  };
  const TASTES = ['辣', '清淡', '面食', '米饭', '肉', '海鲜', '火锅', '烧烤', '轻食', '早餐'];
  const BUDGETS = [
    { v: 0, label: '不限' },
    { v: 20, label: '20 以内' },
    { v: 30, label: '30 以内' },
    { v: 50, label: '50 以内' },
    { v: 100, label: '100 以内' },
  ];
  const CATS = ['面食', '米饭', '火锅', '烧烤', '快餐', '家常', '轻食', '其他'];
  const CAT_EMOJI = {
    面食: '🍜', 米饭: '🍚', 火锅: '🍲', 烧烤: '🍢',
    快餐: '🍔', 家常: '🥘', 轻食: '🥗', 其他: '🍽️',
  };
  const NEW_SCENES = [
    { id: 'solo', label: '一个人' },
    { id: 'friends', label: '和朋友' },
    { id: 'family', label: '和家人' },
    { id: 'takeout', label: '外卖' },
    { id: 'late', label: '深夜' },
  ];
  const RADII = [
    { v: 1000, label: '1 公里' },
    { v: 3000, label: '3 公里' },
    { v: 5000, label: '5 公里' },
  ];
  const NEARBY_LIMIT = 12;

  /* ---------------- 状态 ---------------- */
  const state = {
    tab: 'pick',
    stage: 'form',
    scene: 'auto',
    tastes: new Set(),
    budget: 0,
    result: null,
    pool: [],
    relaxed: null,
    spinning: false,
    accepted: false,
    nearbyDish: null,
    search: '',
    newCat: '面食',
    newScenes: new Set(['solo']),
    city: effectiveCity(),
    nearbyRadius: savedRadius(),
    geo: null,
    geoErr: '',
    geoPending: false,
    nearbyToken: 0,
  };

  const allDishes = () => DISHES.concat(store.read('custom', []));
  const hiddenSet = () => new Set(store.read('hidden', []));

  /* ---------------- 时间 ---------------- */
  function autoScenes() {
    const h = new Date().getHours();
    if (h >= 5 && h < 10) return ['solo', 'work', 'family'];
    if (h >= 10 && h < 15) return ['solo', 'work', 'friends', 'takeout'];
    if (h >= 15 && h < 21) return ['friends', 'family', 'solo', 'takeout'];
    return ['late', 'solo', 'friends'];
  }
  function autoHint() {
    const h = new Date().getHours();
    if (h >= 5 && h < 10) return '早上，先来点早餐';
    if (h >= 10 && h < 15) return '中午，按工作餐帮你挑';
    if (h >= 15 && h < 21) return '晚上，适合约一顿';
    return '深夜了，来点夜宵';
  }
  function subtitle() {
    const h = new Date().getHours();
    if (h >= 5 && h < 10) return '早饭吃好，一天不慌';
    if (h >= 10 && h < 15) return '中午了，别又随便对付';
    if (h >= 15 && h < 21) return '晚上吃点好的吧';
    return '这么晚了，来点宵夜？';
  }

  /* ---------------- 候选池 ---------------- */
  function buildPool(opt) {
    const use = Object.assign({ scene: true, taste: true, budget: true }, opt);
    const sc = state.scene === 'auto' ? autoScenes() : [state.scene];
    const hidden = hiddenSet();
    return allDishes().filter((d) => {
      if (hidden.has(d.n)) return false;
      if (use.scene && !d.scenes.some((x) => sc.indexOf(x) > -1)) return false;
      if (use.taste && state.tastes.size > 0 && d.tags.length > 0 &&
        !d.tags.some((t) => state.tastes.has(t))) return false;
      if (use.budget && state.budget > 0 && d.price > state.budget) return false;
      return true;
    });
  }

  function currentPool() {
    let pool = buildPool();
    const relaxed = [];
    if (pool.length < 3 && state.budget > 0) {
      pool = buildPool({ budget: false });
      relaxed.push('预算');
    }
    if (pool.length < 3 && state.tastes.size > 0) {
      pool = buildPool({ taste: false, budget: false });
      relaxed.push('口味');
    }
    if (pool.length < 3) {
      pool = buildPool({ scene: false, taste: false, budget: false });
      relaxed.push('场合');
    }
    return { pool, relaxed: relaxed.length ? relaxed.join('、') : null };
  }

  function lastEaten(name) {
    let t = 0;
    store.read('history', []).forEach((r) => { if (r.n === name && r.ts > t) t = r.ts; });
    return t;
  }

  function weightOf(d) {
    let w = 1;
    const t = lastEaten(d.n);
    if (t) {
      const days = (Date.now() - t) / DAY;
      if (days < 1) w *= 0.03;
      else if (days < 3) w *= 0.18;
      else if (days < 7) w *= 0.55;
    }
    return w;
  }

  function weightedPick(pool) {
    const ws = pool.map(weightOf);
    const total = ws.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
      r -= ws[i];
      if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  /* ---------------- 渲染：抽签页 ---------------- */
  function renderChips() {
    $('#sceneChips').innerHTML = SCENES.map((s) =>
      `<button class="chip" data-scene="${s.id}" aria-pressed="${state.scene === s.id}">${s.label}</button>`
    ).join('');
    $('#tasteChips').innerHTML = TASTES.map((t) =>
      `<button class="chip" data-taste="${t}" aria-pressed="${state.tastes.has(t)}">${t}</button>`
    ).join('');
    $('#budgetChips').innerHTML = BUDGETS.map((b) =>
      `<button class="chip" data-budget="${b.v}" aria-pressed="${state.budget === b.v}">${b.label}</button>`
    ).join('');
    $('#sceneHint').textContent = state.scene === 'auto' ? autoHint() : '只在这个场合里挑';
    const b = BUDGETS.find((x) => x.v === state.budget);
    $('#budgetHint').textContent = b ? b.label : '不限';
  }

  function updatePoolHint() {
    const { pool, relaxed } = currentPool();
    const el = $('#poolHint');
    if (!pool.length) {
      el.textContent = '菜单被隐藏光了，去「菜单」里点开几个吧';
    } else if (relaxed) {
      el.textContent = `条件有点紧，放宽了${relaxed} · 候选 ${pool.length} 个`;
    } else {
      el.textContent = `现在有 ${pool.length} 个候选，挑一个给你`;
    }
  }

  function showStage() {
    const form = state.stage === 'form';
    $('#stage-form').hidden = !form;
    $('#stage-result').hidden = form;
  }

  function updateKeyHint() {
    const hint = $('#keyHint');
    hint.hidden = !!amapKey();
    hint.textContent = '📍 想让店铺列表直接显示在 App 里？填个高德 Key ›';
  }

  /* ---------------- 渲染：结果 ---------------- */
  function sceneText(d) {
    const sc = state.scene === 'auto' ? autoScenes() : [state.scene];
    const hit = d.scenes.find((s) => sc.indexOf(s) > -1);
    return hit ? SCENE_LABEL[hit] : '';
  }

  function reasonsFor(d) {
    const out = [];
    const sc = state.scene === 'auto' ? autoScenes() : [state.scene];
    const hit = d.scenes.find((s) => sc.indexOf(s) > -1);
    if (hit) out.push(SCENE_REASON[hit]);

    const matched = Array.from(state.tastes).filter((t) => d.tags.indexOf(t) > -1);
    if (matched.length) out.push(`正好对上了你想吃的「${matched.slice(0, 2).join('、')}」`);

    if (state.budget > 0) out.push(`人均 ¥${d.price}，在你 ¥${state.budget} 的预算内`);
    else out.push(`人均 ¥${d.price} 左右，${d.price <= 30 ? '花不了多少钱' : d.price <= 70 ? '价格还算友好' : '偶尔奢侈一下'}`);

    const t = lastEaten(d.n);
    if (t) {
      const days = (Date.now() - t) / DAY;
      out.push(days < 1 ? '今天吃过一次了，还想再来一份也行' : `${Math.round(days)} 天前吃过，隔了几天正合适`);
    }
    if (state.relaxed) out.push('完全符合条件的太少，这条是放宽条件后挑的');
    return out.slice(0, 3);
  }

  function renderResult(d) {
    $('#resultCard').classList.remove('is-spinning');
    $('#plateEmoji').textContent = d.e;
    $('#dishName').textContent = d.n;
    $('#dishDesc').textContent = d.desc || '';

    const bits = [`<b>人均 ¥${d.price}</b>`];
    const st = sceneText(d);
    if (st) bits.push(`<span class="dot">·</span><span>${st}</span>`);
    if (d.spicy) bits.push(`<span class="dot">·</span><span>${'🌶️'.repeat(d.spicy)}</span>`);
    $('#dishMeta').innerHTML = bits.join('');

    $('#dishTags').innerHTML = d.tags
      .filter((t) => t !== '聚餐')
      .slice(0, 3)
      .map((t) => `<span>${esc(t)}</span>`).join('');

    $('#reasons').innerHTML = reasonsFor(d)
      .map((r) => `<li>${esc(r)}</li>`).join('');

    $('#live').textContent = '选好了：' + d.n;

    ['#dishName', '#dishDesc', '#dishMeta', '#dishTags', '#reasons'].forEach((sel, i) => {
      const el = $(sel);
      el.classList.remove('reveal');
      void el.offsetWidth;
      el.style.animationDelay = (i * 0.055) + 's';
      el.classList.add('reveal');
    });
  }

  /* ---------------- 抽签 ---------------- */
  function spin(dish, duration) {
    return new Promise((resolve) => {
      const plate = $('#plate');
      const emo = $('#plateEmoji');
      const emojis = state.pool.map((d) => d.e);
      let settled = false;

      plate.classList.add('spinning');
      plate.classList.remove('landed');

      function finish() {
        if (settled) return;
        settled = true;
        emo.textContent = dish.e;
        plate.classList.remove('spinning');
        void plate.offsetWidth;
        plate.classList.add('landed');
        resolve();
      }

      // 标签页切到后台时 rAF 会暂停，兜底避免一直卡在「抽选中」
      const guard = setTimeout(finish, duration + 900);

      const start = performance.now();
      let last = 0;
      function frame(now) {
        if (settled) return;
        const p = Math.min(1, (now - start) / duration);
        const gap = 38 + 230 * Math.pow(p, 3);
        if (now - last > gap) {
          emo.textContent = emojis[Math.floor(Math.random() * emojis.length)] || '🍚';
          last = now;
        }
        if (p < 1) {
          requestAnimationFrame(frame);
        } else {
          clearTimeout(guard);
          finish();
        }
      }
      requestAnimationFrame(frame);
    });
  }

  async function roll(isReroll) {
    if (state.spinning) return;
    const { pool, relaxed } = currentPool();
    if (!pool.length) { toast('没有符合条件的了，去菜单里放几个出来吧'); return; }

    state.pool = pool;
    state.relaxed = relaxed;
    const dish = weightedPick(pool);

    state.spinning = true;
    state.stage = 'result';
    state.result = null;
    state.accepted = false;
    showStage();
    $('.main').scrollTop = 0;
    $('#resultEyebrow').textContent = isReroll ? '换一个' : '今天就吃';
    $('#resultCard').classList.add('is-spinning');
    $('#acceptBtn').textContent = '就吃这个';

    await spin(dish, isReroll ? 850 : 1500);

    state.result = dish;
    state.spinning = false;
    renderResult(dish);
    confetti();
  }

  function accept() {
    const d = state.result;
    if (!d) return;
    if (state.accepted) { toast('已经记过啦'); return; }
    state.accepted = true;
    const h = store.read('history', []);
    h.push({ n: d.n, ts: Date.now() });
    store.write('history', h);
    $('#acceptBtn').textContent = '已记下 ✓';
    toast(`已记下：${d.n}`);
  }

  /* ---------------- 高德：JSONP / 坐标 / URI ---------------- */
  let jsonpSeq = 0;

  function amapJsonp(pathname, params) {
    return new Promise((resolve, reject) => {
      const cb = '__amap_cb_' + (++jsonpSeq) + '_' + Date.now().toString(36);
      const script = document.createElement('script');
      let done = false;
      const timer = setTimeout(() => fail(new Error('请求高德超时')), 12000);

      function cleanup() {
        clearTimeout(timer);
        script.remove();
        try { delete window[cb]; } catch (e) { window[cb] = undefined; }
      }
      function fail(err) {
        if (done) return;
        done = true; cleanup(); reject(err);
      }
      window[cb] = (data) => {
        if (done) return;
        done = true; cleanup(); resolve(data);
      };

      const q = new URLSearchParams(Object.assign({}, params, {
        output: 'json',
        callback: cb,
      }));
      script.src = 'https://restapi.amap.com' + pathname + '?' + q.toString();
      script.onerror = () => fail(new Error('连不上高德'));
      document.head.appendChild(script);
    });
  }

  function amapError(data) {
    const err = new Error((data && data.info) || '高德没有返回数据');
    err.infocode = data && data.infocode;
    return err;
  }

  function classifyAmapError(err) {
    const code = String((err && err.infocode) || '');
    if (['10003', '10044', '10014', '10019', '10020', '10021', '10029'].indexOf(code) > -1) return 'quota';
    if (['10001', '10005', '10006', '10007', '10008', '10009', '10010', '10012', '10013', '10041'].indexOf(code) > -1) return 'bad-key';
    return 'net';
  }

  /* WGS84 → GCJ-02（高德用火星坐标，不转换会偏几百米） */
  function outOfChina(lng, lat) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }
  function transformLat(x, y) {
    let ret = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    ret += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    ret += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    ret += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return ret;
  }
  function transformLng(x, y) {
    let ret = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    ret += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    ret += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    ret += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return ret;
  }
  function wgs84ToGcj02(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    const a = 6378245.0;
    const ee = 0.00669342162296594323;
    let dLat = transformLat(lng - 105, lat - 35);
    let dLng = transformLng(lng - 105, lat - 35);
    const radLat = (lat / 180) * Math.PI;
    let magic = Math.sin(radLat);
    magic = 1 - ee * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
    dLng = (dLng * 180) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
    return [lng + dLng, lat + dLat];
  }

  function isSecureGeoEnv() {
    return !!window.Capacitor ||
      location.protocol === 'https:' ||
      location.hostname === 'localhost' ||
      location.hostname === '127.0.0.1';
  }

  function geoErrorMessage(err) {
    const code = err && err.code;
    const msg = String((err && err.message) || '');
    if (code === 'insecure') return '浏览器只在 HTTPS 下允许定位。';
    if (code === 'unsupported') return '当前环境不支持定位。';
    if (code === 1 || /denied|permission/i.test(msg)) return '定位权限被拒绝了。';
    if (code === 2) return '暂时拿不到位置，可能是信号不好。';
    if (code === 3 || /timeout/i.test(msg)) return '定位超时了。';
    return '定位没成功。';
  }

  function getPlatformCoords() {
    const cap = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;
    if (cap) {
      return (async () => {
        try { await cap.requestPermissions(); } catch (e) { /* 继续尝试 */ }
        const pos = await cap.getCurrentPosition({ enableHighAccuracy: true, timeout: 12000 });
        return { lng: pos.coords.longitude, lat: pos.coords.latitude, accuracy: pos.coords.accuracy };
      })();
    }
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        const e = new Error('unsupported'); e.code = 'unsupported'; reject(e); return;
      }
      if (!isSecureGeoEnv()) {
        const e = new Error('insecure'); e.code = 'insecure'; reject(e); return;
      }
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lng: p.coords.longitude, lat: p.coords.latitude, accuracy: p.coords.accuracy }),
        (e) => reject(e),
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
      );
    });
  }

  async function locateGps(force) {
    if (!force && state.geo && Date.now() - state.geo.ts < 3 * 60 * 1000) {
      return state.geo;
    }
    const pos = await getPlatformCoords();
    const [lng, lat] = wgs84ToGcj02(pos.lng, pos.lat);
    state.geo = {
      source: 'gps',
      lng,
      lat,
      accuracy: Number(pos.accuracy) || 0,
      ts: Date.now(),
    };
    state.geoErr = '';
    return state.geo;
  }

  let geocodeCache = { city: '', ts: 0, loc: null };

  async function geocodeCity(city) {
    const key = amapKey();
    if (!key || !city) return null;
    if (geocodeCache.city === city && Date.now() - geocodeCache.ts < 10 * 60 * 1000) {
      return geocodeCache.loc;
    }
    const data = await amapJsonp('/v3/geocode/geo', { key, address: city });
    if (!data || data.status !== '1') throw amapError(data);
    const g = (data.geocodes || [])[0];
    if (!g || !g.location) throw new Error('没有找到这个城市');
    const parts = String(g.location).split(',').map(Number);
    if (!isFinite(parts[0]) || !isFinite(parts[1])) throw new Error('城市坐标不正确');
    const loc = {
      source: 'city',
      lng: parts[0],
      lat: parts[1],
      accuracy: 0,
      city,
      ts: Date.now(),
    };
    geocodeCache = { city, ts: Date.now(), loc };
    return loc;
  }

  function locationLine(geo) {
    if (!geo) return '';
    if (geo.source === 'city') return '按城市中心「' + (geo.city || state.city) + '」搜索';
    return '已定位' + (geo.accuracy ? ' · 精度约 ' + Math.round(geo.accuracy) + ' 米' : '');
  }

  function amapSearchUri(dish) {
    const keyword = dish && dish.n ? dish.n : '美食';
    const parts = [
      'keyword=' + encodeURIComponent(keyword),
      'view=list',
      'src=' + SRC,
      'callnative=1',
    ];
    if (state.geo) {
      parts.push('center=' + state.geo.lng.toFixed(6) + ',' + state.geo.lat.toFixed(6));
    }
    if (state.city) {
      parts.push('city=' + encodeURIComponent(state.city));
    }
    return 'https://uri.amap.com/search?' + parts.join('&');
  }

  function amapNavUri(loc, name) {
    const v = String(loc || '');
    if (!/^-?\d{1,3}(\.\d+)?,-?\d{1,3}(\.\d+)?$/.test(v)) return '';
    return 'https://uri.amap.com/navigation?to=' + v + ',' + encodeURIComponent(name || '目的地') +
      '&mode=car&policy=1&src=' + SRC + '&coordinate=gaode&callnative=1';
  }

  function openExternal(url) {
    const L = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AppLauncher;
    if (L) {
      L.openUrl({ url }).catch(() => { window.open(url, '_blank', 'noopener'); });
      return;
    }
    window.open(url, '_blank', 'noopener');
  }

  function navigateTo(loc, name) {
    const url = amapNavUri(loc, name);
    if (!url) { toast('这家店的位置信息不完整，去高德地图里搜搜看'); return; }
    openExternal(url);
  }

  function openWebSearch() {
    const dish = state.nearbyDish || state.result;
    if (!dish) { toast('先抽一个想吃的吧'); return; }
    openExternal(amapSearchUri(dish));
  }

  const KW_FALLBACK = {
    面食: '面馆', 米饭: '快餐', 火锅: '火锅', 烧烤: '烧烤', 家常: '家常菜',
    快餐: '快餐', 轻食: '轻食', 西式: '西餐厅', 日料: '日本料理',
    韩式: '韩国料理', 东南亚: '东南亚菜', 海鲜: '海鲜', 早餐: '早餐',
    辣: '川菜', 清淡: '粥店', 汤: '面馆',
  };

  function nearbyKeywords(d) {
    const out = [d.n];
    d.tags.forEach((t) => { if (KW_FALLBACK[t]) out.push(KW_FALLBACK[t]); });
    out.push('美食');
    return Array.from(new Set(out));
  }

  function parsePoi(p) {
    const biz = p.biz_ext && !Array.isArray(p.biz_ext) ? p.biz_ext : {};
    const val = (x) => (Array.isArray(x) ? '' : (x == null ? '' : String(x)));
    const typeParts = val(p.type).split(';').filter(Boolean);
    return {
      name: val(p.name),
      type: typeParts.length ? typeParts[typeParts.length - 1] : '',
      address: val(p.address) || [p.pname, p.cityname, p.adname].filter(Boolean).join(''),
      distance: Number(p.distance) || 0,
      rating: val(biz.rating),
      cost: val(biz.cost),
      location: val(p.location),
    };
  }

  async function findShops(key, dish, geo) {
    const kws = nearbyKeywords(dish);
    let firstEmpty = null;
    for (const kw of kws) {
      const data = await amapJsonp('/v3/place/around', {
        key,
        location: geo.lng.toFixed(6) + ',' + geo.lat.toFixed(6),
        keywords: kw,
        radius: String(state.nearbyRadius),
        offset: String(NEARBY_LIMIT),
        page: '1',
        sortrule: 'distance',
        extensions: 'all',
      });
      if (!data || data.status !== '1') throw amapError(data);
      const pois = (data.pois || []).map(parsePoi).filter((p) => p.name && p.location);
      if (pois.length) return { pois: pois.slice(0, NEARBY_LIMIT), keyword: kw };
      if (!firstEmpty) firstEmpty = kw;
    }
    return { pois: [], keyword: firstEmpty || kws[0] };
  }

  /* ---------------- 附近页 ---------------- */
  function fmtDistance(m) {
    if (!m) return '';
    return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1) + ' km';
  }
  function fmtRadius(m) {
    return m >= 1000 ? (m / 1000) + ' 公里' : m + ' 米';
  }

  function renderNearbyTools() {
    const key = amapKey();
    $('#nearbyTools').hidden = !key;
    if (key) {
      $('#radiusChips').innerHTML = RADII.map((r) =>
        `<button class="chip chip-sm" data-radius="${r.v}" aria-pressed="${state.nearbyRadius === r.v}">${r.label}</button>`
      ).join('');
    }
    const loc = $('#nearbyLoc');
    let text = '';
    if (state.geo) text = '📍 ' + locationLine(state.geo);
    else if (state.geoPending) text = '📍 正在定位…';
    else if (state.geoErr) text = '📍 ' + state.geoErr;
    else if (state.city) text = '📍 未定位 · 将按「' + state.city + '」搜索';
    loc.textContent = text;
    loc.hidden = !text;
  }

  function loadingHtml(text) {
    return '<div class="loading"><span class="spinner"></span><p>' + esc(text) + '</p></div>';
  }

  function msgHtml(icon, title, desc, actions) {
    const list = actions || [];
    const primary = list.find((a) => a.primary);
    const rest = list.filter((a) => a !== primary);
    const btn = (a) =>
      `<button class="${a.primary ? 'primary' : 'ghost'}" data-act="${a.act}">${esc(a.label)}</button>`;

    let acts = '';
    if (primary && rest.length >= 2) {
      acts = btn(primary) + `<div class="row">${rest.map(btn).join('')}</div>`;
    } else if (list.length) {
      acts = `<div class="row">${list.map(btn).join('')}</div>`;
    }

    return `<div class="msg-card">
      <div class="mi">${icon}</div>
      <h3>${esc(title)}</h3>
      <p>${esc(desc)}</p>
      ${acts ? `<div class="msg-actions">${acts}</div>` : ''}
    </div>`;
  }

  function renderNearbyState(kind) {
    const sub = $('#nearbySub');
    const body = $('#nearbyBody');
    const dish = state.nearbyDish || state.result || { n: '美食' };

    renderNearbyTools();

    if (kind === 'locating') {
      sub.textContent = '正在获取位置…';
      body.innerHTML = loadingHtml('正在定位…');
      return;
    }
    if (kind === 'searching') {
      sub.textContent = '正在找附近的店…';
      body.innerHTML = loadingHtml('正在找附近的店…');
      return;
    }

    if (kind === 'no-key') {
      sub.textContent = '不用 Key，直接去高德找店';
      const where = state.geo
        ? locationLine(state.geo)
        : (state.city ? '将按「' + state.city + '」搜索' : '将按高德地图当前城市搜索');
      body.innerHTML = `<div class="msg-card map-card">
        <div class="mi">🗺️</div>
        <h3>在高德地图看附近「${esc(dish.n)}」</h3>
        <p>${esc(where)}。高德会列出附近的店，选中一家就能直接导航。</p>
        <div class="msg-actions">
          <button class="primary" data-act="web">打开高德地图找店</button>
          <div class="row">
            <button class="ghost" data-act="retry">重新定位</button>
            <button class="ghost" data-act="settings">设置城市 / 填 Key</button>
          </div>
        </div>
        <p class="msg-note">不填 Key 也能用；填了 Key 之后，店铺列表会直接显示在这里。</p>
      </div>`;
      return;
    }

    if (kind === 'geo') {
      sub.textContent = '没拿到定位';
      const httpsOk = isSecureGeoEnv();
      const base = state.geoErr || '定位没成功。';
      const desc = httpsOk
        ? base + (state.city ? ` 也可以按「${state.city}」市中心搜索。` : ' 填一个城市就能按市中心搜索，不用等定位。')
        : '浏览器只在 HTTPS 下允许定位。填一个城市，或直接去高德地图搜都可以。';
      body.innerHTML = msgHtml('📍', '先给个位置', desc, [
        { act: 'settings', label: '设置城市', primary: true },
        { act: 'retry', label: '再试一次' },
        { act: 'web', label: '先去高德搜' },
      ]);
      return;
    }

    if (kind === 'bad-key') {
      sub.textContent = 'Key 没通过验证';
      body.innerHTML = msgHtml('🔑', 'Key 好像不对',
        '检查一下是不是复制全了，或者 Key 的服务平台没有选「Web 服务」。也可以不填 Key，直接用高德地图找店。',
        [
          { act: 'settings', label: '重新填 Key', primary: true },
          { act: 'web', label: '高德地图找店' },
        ]);
      return;
    }

    if (kind === 'quota') {
      sub.textContent = '高德额度用完了';
      body.innerHTML = msgHtml('⏳', '今天先跳高德吧',
        '这个 Key 今天的调用额度用完了，或者请求太频繁。明天会自动恢复，现在可以先去高德地图找店。',
        [
          { act: 'web', label: '高德地图找店', primary: true },
          { act: 'settings', label: '换个 Key' },
        ]);
      return;
    }

    if (kind === 'net') {
      sub.textContent = '网络不太顺';
      body.innerHTML = msgHtml('📡', '没能连上高德',
        '检查一下网络，或者稍等一会儿再试。也可以直接去高德地图找店。',
        [
          { act: 'retry', label: '再试一次', primary: true },
          { act: 'web', label: '高德地图找店' },
        ]);
      return;
    }

    if (kind === 'none') {
      sub.textContent = '附近没搜到';
      const canExpand = state.nearbyRadius < 5000;
      const actions = canExpand
        ? [
            { act: 'expand', label: '扩大到 5 公里', primary: true },
            { act: 'web', label: '高德地图看更多' },
            { act: 'retry', label: '再试一次' },
          ]
        : [
            { act: 'web', label: '在高德地图找店', primary: true },
            { act: 'retry', label: '再试一次' },
          ];
      body.innerHTML = msgHtml('🍽️', '附近没找到「' + dish.n + '」',
        '换个范围或者直接去高德地图看看，那边收录的店更全。', actions);
    }
  }

  function renderNearbyShops(res) {
    const dish = state.nearbyDish || state.result || { n: '' };
    if (!res.pois.length) { renderNearbyState('none'); return; }

    $('#nearbySub').textContent = fmtRadius(state.nearbyRadius) + '内找到 ' + res.pois.length + ' 家 · 按距离排序';

    const items = res.pois.map((p) => {
      const meta = [p.type, p.rating ? '评分 ' + p.rating : '', p.cost ? '人均 ¥' + p.cost : '']
        .filter(Boolean).join(' · ');
      return `<button class="shop" data-loc="${esc(p.location)}" data-name="${esc(p.name)}">
        <span class="shop-main">
          <b>${esc(p.name)}</b>
          <em>${esc(meta || '附近商家')}</em>
          <i>${esc(p.address || '')}</i>
        </span>
        <span class="shop-side">
          <b>${fmtDistance(p.distance)}</b>
          <em>导航</em>
        </span>
      </button>`;
    }).join('');

    const more = `<button class="link" data-act="web">在高德地图里看更多「${esc(dish.n)}」</button>`;
    const note = '<p class="nearby-note">点一家店，直接在高德地图里开始导航</p>';
    $('#nearbyBody').innerHTML = items + note + more;
  }

  async function openNearby(forceLocate) {
    const dish = state.result;
    if (!dish) return;
    const token = ++state.nearbyToken;

    state.tab = 'nearby';
    state.nearbyDish = dish;
    $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === 'pick'));
    showView('nearby');
    $('#nearbyTitle').textContent = '附近吃「' + dish.n + '」';
    $('#nearbySub').textContent = '正在准备…';

    if (forceLocate) {
      state.geo = null;
      state.geoErr = '';
    }
    state.geoPending = true;

    const key = amapKey();
    if (!key) {
      // 没 Key 时不用等定位：先把高德入口给出来，定位在后台更新
      renderNearbyState('no-key');
      let geo = null;
      let errMsg = '';
      try {
        geo = await locateGps(!!forceLocate);
      } catch (err) {
        errMsg = geoErrorMessage(err);
      }
      if (token !== state.nearbyToken) return;
      state.geo = geo;
      state.geoErr = errMsg;
      state.geoPending = false;
      renderNearbyTools();
      renderNearbyState('no-key');
      return;
    }

    renderNearbyState('locating');

    let geo = null;
    let errMsg = '';
    try {
      geo = await locateGps(!!forceLocate);
    } catch (err) {
      errMsg = geoErrorMessage(err);
      if (state.city) {
        try {
          geo = await geocodeCity(state.city);
          errMsg = '';
        } catch (e2) { /* 保留定位失败提示 */ }
      }
    }
    if (token !== state.nearbyToken) return;

    state.geo = geo;
    state.geoErr = errMsg;
    state.geoPending = false;
    renderNearbyTools();

    if (!geo) {
      renderNearbyState('geo');
      return;
    }

    renderNearbyState('searching');
    try {
      const res = await findShops(key, dish, geo);
      if (token !== state.nearbyToken) return;
      renderNearbyShops(res);
    } catch (e) {
      if (token !== state.nearbyToken) return;
      renderNearbyState(classifyAmapError(e));
    }
  }

  /* ---------------- 菜单库 ---------------- */
  function renderMenu() {
    const hidden = hiddenSet();
    const q = state.search.trim();
    const all = allDishes();
    const list = all.filter((d) => !q || d.n.indexOf(q) > -1 || d.tags.some((t) => t.indexOf(q) > -1));

    $('#menuHint').textContent = `共 ${all.length} 道 · 点一下可以隐藏`;

    if (!list.length) {
      $('#menuList').innerHTML = '<p class="empty">没搜到，换个词试试</p>';
      return;
    }

    $('#menuList').innerHTML = list.map((d) => {
      const off = hidden.has(d.n);
      const info = [(d.tags.find((t) => t !== '聚餐') || d.tags[0]),
        d.scenes.length > 1 ? `${d.scenes.length} 种场合` : SCENE_LABEL[d.scenes[0]]]
        .filter(Boolean).join(' · ');
      return `<div class="menu-item ${off ? 'off' : ''}" data-name="${esc(d.n)}" role="button" tabindex="0">
        <span class="mi-emoji">${d.e}</span>
        <span class="mi-main">
          <b>${esc(d.n)}</b>
          <em>${esc(info)} · 人均 ¥${d.price}</em>
        </span>
        <span class="mi-state">${off ? '已隐藏' : '在列'}</span>
        ${d.custom ? `<button class="mi-del" data-del="${esc(d.n)}" aria-label="删除">×</button>` : ''}
      </div>`;
    }).join('');
  }

  function toggleHidden(name) {
    const list = store.read('hidden', []);
    const i = list.indexOf(name);
    if (i > -1) list.splice(i, 1); else list.push(name);
    store.write('hidden', list);
    renderMenu();
    updatePoolHint();
  }

  function removeCustom(name) {
    const custom = store.read('custom', []).filter((d) => d.n !== name);
    store.write('custom', custom);
    const hidden = store.read('hidden', []).filter((n) => n !== name);
    store.write('hidden', hidden);
    renderMenu();
    updatePoolHint();
    toast('已删除');
  }

  function renderAddForm() {
    $('#newCatChips').innerHTML = CATS.map((c) =>
      `<button class="chip" data-newcat="${c}" aria-pressed="${state.newCat === c}">${CAT_EMOJI[c]} ${c}</button>`
    ).join('');
    $('#newSceneChips').innerHTML = NEW_SCENES.map((s) =>
      `<button class="chip" data-newscene="${s.id}" aria-pressed="${state.newScenes.has(s.id)}">${s.label}</button>`
    ).join('');
  }

  function saveCustom() {
    const name = $('#newName').value.trim();
    if (!name) { toast('先写个菜名吧'); $('#newName').focus(); return; }
    if (allDishes().some((d) => d.n === name)) { toast('这个菜已经在菜单里了'); return; }

    const price = Math.max(0, Math.min(999, Number($('#newPrice').value) || 0));
    const cat = state.newCat;
    const scenes = Array.from(state.newScenes);
    const dish = {
      n: name,
      e: CAT_EMOJI[cat] || '🍽️',
      price,
      scenes: scenes.length ? scenes : ['solo'],
      tags: cat === '其他' ? [] : [cat],
      spicy: 0,
      desc: '自己加的菜，想吃就抽它',
      custom: true,
    };
    const custom = store.read('custom', []);
    custom.push(dish);
    store.write('custom', custom);

    $('#newName').value = '';
    $('#newPrice').value = '30';
    state.newCat = '面食';
    state.newScenes = new Set(['solo']);
    $('#addBox').hidden = true;
    renderAddForm();
    renderMenu();
    updatePoolHint();
    toast(`已加入菜单：${name}`);
  }

  /* ---------------- 记录 ---------------- */
  function dayLabel(ts) {
    const d = new Date(ts);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const t = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    if (t === midnight) return '今天';
    if (t === midnight - DAY) return '昨天';
    return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  }
  const pad = (n) => String(n).padStart(2, '0');

  function renderHistory() {
    const h = store.read('history', []).slice().sort((a, b) => b.ts - a.ts);
    const map = new Map(allDishes().map((d) => [d.n, d]));
    const recent = h.filter((r) => Date.now() - r.ts < 30 * DAY);

    const counts = {};
    recent.forEach((r) => { counts[r.n] = (counts[r.n] || 0) + 1; });
    const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];

    $('#stats').innerHTML = `
      <div class="stat"><b>${recent.length}</b><span>近 30 天吃了这么多顿</span></div>
      <div class="stat"><b class="small">${top ? esc(top) : '—'}</b><span>${top ? `最常吃 · ${counts[top]} 次` : '还没有记录'}</span></div>`;

    if (!h.length) {
      $('#historyList').innerHTML = '<p class="empty">还没有记录。抽到满意的，点一下「就吃这个」就记下来了。</p>';
      return;
    }

    let lastDay = '';
    let html = '';
    h.slice(0, 60).forEach((r) => {
      const day = dayLabel(r.ts);
      if (day !== lastDay) {
        html += `<p class="day-label">${day}</p>`;
        lastDay = day;
      }
      const d = map.get(r.n);
      const time = new Date(r.ts);
      html += `<div class="history-item">
        <span class="hi-emoji">${d ? d.e : '🍽️'}</span>
        <span class="hi-name">${esc(r.n)}</span>
        <span class="hi-time">${pad(time.getHours())}:${pad(time.getMinutes())}</span>
      </div>`;
    });
    $('#historyList').innerHTML = html;
  }

  /* ---------------- 设置 / 分享 ---------------- */
  function renderKeySource() {
    const local = storedKey();
    const hasConfig = !!String(CONFIG.amapKey || '').trim();
    let text = '';
    if (local !== null && local) {
      text = '已保存在本机，不会上传。';
    } else if (local === '') {
      text = '本机已清空 Key：看附近时会跳转高德地图。' + (hasConfig ? '（内置 Key 也不会使用）' : '');
    } else if (hasConfig) {
      text = '正在使用应用内置 Key（config.js）。';
    } else {
      text = '未配置：不填也能用，看附近时会直接跳转高德地图。';
    }
    $('#keySource').textContent = text;
  }

  function openSettings() {
    $('#keyInput').value = amapKey();
    $('#cityInput').value = state.city;
    renderKeySource();
    $('#settingsSheet').hidden = false;
    setTimeout(() => { try { $('#keyInput').focus(); } catch (e) { /* 忽略 */ } }, 80);
  }
  function closeSettings() { $('#settingsSheet').hidden = true; }

  function saveKey() {
    const v = $('#keyInput').value.trim();
    store.write('amapKey', v);
    renderKeySource();
    updateKeyHint();
    closeSettings();
    toast(v ? 'Key 已保存' : '已改为跳转高德模式');
    if (state.tab === 'nearby') openNearby(true);
  }

  function clearKey() {
    store.write('amapKey', '');
    $('#keyInput').value = '';
    renderKeySource();
    updateKeyHint();
    toast('已清除 Key，看附近会跳转高德');
    if (state.tab === 'nearby') openNearby(true);
  }

  function saveCity() {
    const v = $('#cityInput').value.trim();
    store.write('city', v);
    state.city = v;
    state.geo = null;
    state.geoErr = '';
    geocodeCache = { city: '', ts: 0, loc: null };
    closeSettings();
    toast(v ? `已保存城市：${v}（定位失败时使用）` : '已清空城市');
    if (state.tab === 'nearby') openNearby(true);
  }

  function clearCity() {
    store.write('city', '');
    state.city = '';
    state.geo = null;
    state.geoErr = '';
    geocodeCache = { city: '', ts: 0, loc: null };
    $('#cityInput').value = '';
    toast('已清空城市');
    if (state.tab === 'nearby') openNearby(true);
  }

  async function shareOrCopy(data, copyMsg) {
    if (location.protocol === 'file:') {
      toast('本地文件链接不能直接分享，部署到网上后就能发给朋友');
      return;
    }
    if (!data.url) {
      toast('分享链接需要先部署网页版');
      return;
    }
    try {
      if (navigator.share) {
        await navigator.share(data);
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    try {
      await navigator.clipboard.writeText(data.text + ' ' + data.url);
      toast(copyMsg);
    } catch (e) {
      toast('复制失败，请手动复制浏览器地址栏的链接');
    }
  }

  function appUrl() {
    const configured = String(CONFIG.shareUrl || '').trim();
    if (configured) return configured;
    if (window.Capacitor) return '';
    return location.href.split('#')[0].split('?')[0];
  }

  function shareApp() {
    shareOrCopy({
      title: '今天吃什么',
      text: '选择困难症救星：摇一摇决定今天吃什么，还能直接找附近的店。',
      url: appUrl(),
    }, '链接已复制，发给朋友就能用');
  }

  function shareResult() {
    const d = state.result;
    if (!d) return;
    shareOrCopy({
      title: '今天吃什么',
      text: `今天就吃「${d.n}」！你也来摇一摇：`,
      url: appUrl(),
    }, '分享文案已复制');
  }

  function applyUrlParams() {
    const q = new URLSearchParams(location.search);
    let touched = false;
    let msg = '';

    const key = q.get('key') || q.get('amapKey');
    if (key !== null) {
      store.write('amapKey', key.trim());
      touched = true;
      msg = '已从链接应用高德 Key';
    }

    const city = q.get('city');
    if (city !== null) {
      const v = city.trim();
      store.write('city', v);
      state.city = v;
      touched = true;
      if (!msg) msg = v ? `已从链接应用城市：${v}` : '已从链接清空城市';
    }

    const radius = Number(q.get('radius'));
    if (RADII.some((r) => r.v === radius)) {
      store.write('radius', radius);
      state.nearbyRadius = radius;
      touched = true;
    }

    if (touched) {
      try { history.replaceState(null, '', location.pathname + location.hash); } catch (e) { /* 忽略 */ }
      if (msg) setTimeout(() => toast(msg), 600);
    }
  }

  /* ---------------- 通用 UI ---------------- */
  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2100);
  }

  function confetti() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const colors = ['#E4552F', '#F0A93B', '#2F8B5F', '#F2C14E', '#D9534F', '#F4703F'];
    const fx = $('#fx');
    for (let i = 0; i < 26; i++) {
      const el = document.createElement('i');
      el.className = 'confetti';
      el.style.left = (8 + Math.random() * 84) + '%';
      el.style.background = colors[i % colors.length];
      el.style.animationDelay = (Math.random() * 0.16) + 's';
      el.style.setProperty('--x', (Math.random() * 140 - 70) + 'px');
      el.style.setProperty('--r', (Math.random() * 760 - 380) + 'deg');
      fx.appendChild(el);
      setTimeout(() => el.remove(), 1900);
    }
  }

  function showView(name) {
    $('#view-pick').hidden = name !== 'pick';
    $('#view-nearby').hidden = name !== 'nearby';
    $('#view-menu').hidden = name !== 'menu';
    $('#view-history').hidden = name !== 'history';
    $('.main').scrollTop = 0;
  }

  function switchTab(tab) {
    state.tab = tab;
    $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    showView(tab);
    if (tab === 'menu') renderMenu();
    if (tab === 'history') renderHistory();
    if (tab === 'pick') { showStage(); updatePoolHint(); }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bind() {
    // 场景 / 口味 / 预算
    $('#sceneChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-scene]');
      if (!b) return;
      state.scene = b.dataset.scene;
      renderChips();
      updatePoolHint();
    });
    $('#tasteChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-taste]');
      if (!b) return;
      const t = b.dataset.taste;
      if (state.tastes.has(t)) state.tastes.delete(t); else state.tastes.add(t);
      renderChips();
      updatePoolHint();
    });
    $('#budgetChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-budget]');
      if (!b) return;
      state.budget = Number(b.dataset.budget);
      renderChips();
      updatePoolHint();
    });

    $('#rollBtn').addEventListener('click', () => roll(false));
    $('#againBtn').addEventListener('click', () => roll(true));
    $('#acceptBtn').addEventListener('click', accept);
    $('#mapBtn').addEventListener('click', () => openNearby(false));
    $('#shareResult').addEventListener('click', shareResult);

    // 附近店铺
    $('#nearbyBack').addEventListener('click', () => switchTab('pick'));
    $('#nearbyWeb').addEventListener('click', openWebSearch);
    $('#radiusChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-radius]');
      if (!b) return;
      const r = Number(b.dataset.radius);
      if (!RADII.some((x) => x.v === r)) return;
      state.nearbyRadius = r;
      store.write('radius', r);
      renderNearbyTools();
      if (state.tab === 'nearby') openNearby(false);
    });
    $('#nearbyBody').addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (act) {
        const a = act.dataset.act;
        if (a === 'settings') openSettings();
        else if (a === 'retry') openNearby(true);
        else if (a === 'web') openWebSearch();
        else if (a === 'expand') {
          state.nearbyRadius = 5000;
          store.write('radius', 5000);
          renderNearbyTools();
          openNearby(false);
        }
        return;
      }
      const shop = e.target.closest('[data-loc]');
      if (shop) navigateTo(shop.dataset.loc, shop.dataset.name);
    });

    // 设置
    $('#settingsBtn').addEventListener('click', openSettings);
    $('#keyHint').addEventListener('click', openSettings);
    $('#settingsSheet').addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) closeSettings();
    });
    $('#keySave').addEventListener('click', saveKey);
    $('#keyClear').addEventListener('click', clearKey);
    $('#keyInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
    $('#citySave').addEventListener('click', saveCity);
    $('#cityClear').addEventListener('click', clearCity);
    $('#cityInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCity(); });
    $('#shareApp').addEventListener('click', shareApp);
    $('#installApp').addEventListener('click', async () => {
      if (!deferredPrompt) { toast('在浏览器菜单里选「添加到主屏幕」'); return; }
      deferredPrompt.prompt();
      try { await deferredPrompt.userChoice; } catch (e) { /* 忽略 */ }
      deferredPrompt = null;
      $('#installApp').hidden = true;
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#settingsSheet').hidden) closeSettings();
    });

    $('#backBtn').addEventListener('click', () => {
      state.stage = 'form';
      state.result = null;
      showStage();
      updatePoolHint();
    });

    // 底部导航
    $('#tabbar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tab]');
      if (b) switchTab(b.dataset.tab);
    });

    // 菜单库
    $('#menuSearch').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderMenu();
    });
    $('#menuList').addEventListener('click', (e) => {
      const del = e.target.closest('[data-del]');
      if (del) { removeCustom(del.dataset.del); return; }
      const item = e.target.closest('[data-name]');
      if (item) toggleHidden(item.dataset.name);
    });
    $('#menuList').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const item = e.target.closest('[data-name]');
      if (item) { e.preventDefault(); toggleHidden(item.dataset.name); }
    });

    // 添加菜品
    $('#addBtn').addEventListener('click', () => {
      $('#addBox').hidden = false;
      renderAddForm();
      $('.main').scrollTop = 0;
      $('#newName').focus();
    });
    $('#cancelAdd').addEventListener('click', () => {
      $('#addBox').hidden = true;
    });
    $('#newCatChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-newcat]');
      if (!b) return;
      state.newCat = b.dataset.newcat;
      renderAddForm();
    });
    $('#newSceneChips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-newscene]');
      if (!b) return;
      const id = b.dataset.newscene;
      if (state.newScenes.has(id)) state.newScenes.delete(id); else state.newScenes.add(id);
      renderAddForm();
    });
    $('#saveAdd').addEventListener('click', saveCustom);
    $('#newName').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveCustom(); });

    // 记录
    $('#clearHistory').addEventListener('click', () => {
      if (!store.read('history', []).length) { toast('还没有记录'); return; }
      if (window.confirm('清空全部用餐记录？推荐会重新变得随机。')) {
        store.write('history', []);
        renderHistory();
        toast('已清空');
      }
    });
  }

  /* ---------------- 时钟 ---------------- */
  function tickClock() {
    const d = new Date();
    $('#clock').textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
    $('#subtitle').textContent = subtitle();
    if (state.scene === 'auto' && state.stage === 'form') $('#sceneHint').textContent = autoHint();
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    const startTab = new URLSearchParams(location.search).get('tab');
    applyUrlParams();
    renderChips();
    renderAddForm();
    showStage();
    updatePoolHint();
    renderKeySource();
    updateKeyHint();
    bind();
    tickClock();
    setInterval(tickClock, 30000);

    switchTab(['pick', 'menu', 'history'].indexOf(startTab) > -1 ? startTab : 'pick');

    if (deferredPrompt) $('#installApp').hidden = false;

    if ('serviceWorker' in navigator && !window.Capacitor) {
      const secure = location.protocol === 'https:' ||
        location.hostname === 'localhost' || location.hostname === '127.0.0.1';
      if (secure) navigator.serviceWorker.register('sw.js').catch(() => { /* 忽略 */ });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
