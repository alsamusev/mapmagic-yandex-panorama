// ==UserScript==
// @name         MapMagic + Яндекс Панорамы
// @namespace    mapmagic-yandex-panorama
// @version      3.1.1
// @description  Слой покрытия Яндекс Панорам в меню слоёв MapMagic и Alt/Option+клик — открыть ближайшую панораму
// @match        https://mapmagic.app/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const STORE_KEY = 'ymPanoramaLayerOn';
  const ROW_ID = 'ym-pano-row';
  let map = null;
  let coverage = null;

  // ---------- 1. Находим экземпляр карты Leaflet ----------
  // Он не лежит в глобальной переменной, поэтому ловим его при первом событии карты.
  // Событие может прийти, пока карта ещё создаётся, поэтому сами ничего с ней
  // не делаем внутри fire(): только запоминаем, а работаем после whenReady()
  // и вне текущего стека вызовов. Иначе Leaflet падает и роняет весь MapMagic.
  const alive = (m) => !!(m && m._container && m._container.isConnected);

  function hookLeaflet() {
    if (!window.L || !L.Map) return false;
    if (L.Map.prototype.__ymHooked) return true;
    const origFire = L.Map.prototype.fire;
    L.Map.prototype.fire = function () {
      try {
        // Новая карта (в том числе если MapMagic пересоздал старую)
        if (this !== map && this._container && !alive(map)) {
          map = this;
          coverage = null; // старый слой принадлежал старой карте
          const m = this;
          setTimeout(() => m.whenReady(() => setTimeout(() => onMapFound(m), 0)), 0);
        }
      } catch (_) { /* наш код не должен ломать карту */ }
      return origFire.apply(this, arguments);
    };
    L.Map.prototype.__ymHooked = true;
    return true;
  }
  const wait = setInterval(() => { if (hookLeaflet()) clearInterval(wait); }, 200);

  function onMapFound(m) {
    if (m !== map) return;
    if (localStorage.getItem(STORE_KEY) === '1') setCoverage(true);
  }

  // ---------- 2. Слой покрытия с перепроекцией EPSG:3395 → EPSG:3857 ----------
  // Тайлы Яндекса нарезаны в эллиптическом Меркаторе (3395), а Leaflet — в сферическом (3857).
  // По X сетки совпадают, по Y — нет, поэтому каждый тайл собираем из горизонтальных полосок.
  const E = 0.0818191908426; // эксцентриситет WGS84
  const TILE = 256;
  const STRIP = 4;

  function latFrom3857(globalY, worldPx) {
    return Math.atan(Math.sinh(Math.PI * (1 - 2 * globalY / worldPx)));
  }
  function y3395FromLat(lat, worldPx) {
    const s = Math.sin(lat);
    const y = Math.log(Math.tan(Math.PI / 4 + lat / 2) * Math.pow((1 - E * s) / (1 + E * s), E / 2));
    return (1 - y / Math.PI) / 2 * worldPx;
  }
  // stv — наземные панорамы (линии и точки), sta — воздушные (значки шаров)
  function yandexTileUrl(layer, x, y, z) {
    const sub = ((x + y) % 4) + 1;
    return `https://0${sub}.core-stv-renderer.maps.yandex.net/2.x/tiles?l=${layer}&x=${x}&y=${y}&z=${z}&scale=1&v=1&lang=ru_RU&format=png`;
  }
  function loadImg(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  function createCoverageLayer() {
    const Layer = L.GridLayer.extend({
      createTile(coords, done) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = TILE;
        const ctx = canvas.getContext('2d');
        const z = coords.z;
        const n = Math.pow(2, z);
        const worldPx = TILE * n;
        const x = ((coords.x % n) + n) % n;

        const rows = [];
        for (let py = 0; py <= TILE; py += STRIP) {
          rows.push(y3395FromLat(latFrom3857(coords.y * TILE + py, worldPx), worldPx));
        }
        const tMin = Math.max(0, Math.floor(rows[0] / TILE));
        const tMax = Math.min(n - 1, Math.floor((rows[rows.length - 1] - 0.001) / TILE));

        const count = tMax - tMin + 1;
        const loads = [];
        for (const layer of ['stv', 'sta']) { // шары рисуем поверх линий
          for (let t = tMin; t <= tMax; t++) loads.push(loadImg(yandexTileUrl(layer, x, t, z)));
        }

        Promise.all(loads).then((imgs) => {
          const stack = document.createElement('canvas');
          stack.width = TILE;
          stack.height = TILE * count;
          const sctx = stack.getContext('2d');
          imgs.forEach((img, i) => { if (img) sctx.drawImage(img, 0, (i % count) * TILE); });
          const base = tMin * TILE;
          for (let i = 0, py = 0; py < TILE; i++, py += STRIP) {
            const sy0 = rows[i] - base;
            const sh = Math.max(0.01, rows[i + 1] - base - sy0);
            if (sy0 < 0 || sy0 + sh > stack.height) continue;
            ctx.drawImage(stack, 0, sy0, TILE, sh, 0, py, TILE, STRIP);
          }
          done(null, canvas);
        });
        return canvas;
      },
    });
    return new Layer({
      opacity: 0.8,
      zIndex: 650,
      maxNativeZoom: 19,
      maxZoom: 22,
      updateWhenZooming: false,
      attribution: 'Панорамы © Яндекс',
    });
  }

  const isOn = () => !!(coverage && map && map.hasLayer(coverage));
  function setCoverage(on) {
    if (!map || !map._loaded) return; // карта ещё не готова — не трогаем
    try {
      if (!coverage) coverage = createCoverageLayer();
      if (on) coverage.addTo(map); else map.removeLayer(coverage);
      localStorage.setItem(STORE_KEY, on ? '1' : '0');
    } catch (err) {
      console.warn('[Яндекс Панорамы] не удалось переключить слой:', err);
    }
    paintRow();
  }

  // ---------- 3. Строка «Я.Панорамы» в меню слоёв MapMagic ----------
  // Клонируем соседнюю строку «Фотографии», чтобы выглядело родным.
  // Цвета/положение переключателя задаём инлайн-стилями — классы у MapMagic хешированные.
  function findNativeRow(label) {
    return [...document.querySelectorAll('#desktop-map-layers-panel button[aria-pressed]')]
      .find((b) => b.textContent.trim() === label);
  }

  function paintRow() {
    const row = document.getElementById(ROW_ID);
    if (!row) return;
    const on = isOn();
    row.setAttribute('aria-pressed', String(on));
    const track = row.lastElementChild && row.lastElementChild.firstElementChild;
    const knob = track && track.firstElementChild;
    if (track) track.style.backgroundColor = on ? 'rgb(37, 40, 43)' : 'rgb(202, 204, 207)';
    if (knob) knob.style.left = on ? '15px' : '3px';
  }

  function ensureRow() {
    if (document.getElementById(ROW_ID)) return;
    const photos = findNativeRow('Фотографии');
    const pano = findNativeRow('Панорамы');
    if (!photos) return;

    const row = photos.cloneNode(true); // React-обработчики не копируются — клик обрабатываем сами
    row.id = ROW_ID;
    row.removeAttribute('title');

    // Иконка как у «Панорам», подпись своя
    const icon = pano && pano.querySelector('svg');
    const myIcon = row.querySelector('svg');
    if (icon && myIcon) myIcon.replaceWith(icon.cloneNode(true));
    const label = [...row.querySelectorAll('span')].find((s) => s.textContent.trim() === 'Фотографии');
    if (label) {
      label.textContent = 'Яндекс';
      label.append(createInfoIcon());
    }

    // Состояние переключателя рисует paintRow() инлайн-стилями, поверх классов клона
    const track = row.lastElementChild && row.lastElementChild.firstElementChild;
    const knob = track && track.firstElementChild;
    if (track) track.style.transition = 'background-color .15s';
    if (knob) knob.style.transition = 'left .15s';

    row.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.target.closest && e.target.closest('.ym-info')) return; // клик по ⓘ слой не переключает
      setCoverage(!isOn());
    });

    photos.after(row);
    paintRow();
  }

  // ---------- 3а. Значок ⓘ с подсказкой ----------
  // Карточка живёт в <body>: строка меню — это <button>, ссылку внутрь кнопки класть нельзя.
  const REPO_URL = 'https://github.com/alsamusev/mapmagic-yandex-panorama';
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  let infoPop = null;
  let infoHideTimer = null;

  function injectInfoStyles() {
    if (document.getElementById('ym-info-style')) return;
    const st = document.createElement('style');
    st.id = 'ym-info-style';
    st.textContent = `
      .ym-info{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;
        margin-left:6px;border-radius:50%;border:1.3px solid currentColor;opacity:.45;
        font:600 9px/1 system-ui,sans-serif;vertical-align:1px;cursor:help;flex:none}
      .ym-info:hover{opacity:.9}
      .ym-info-pop{position:fixed;z-index:100001;width:200px;padding:10px 12px;border-radius:10px;
        background:#fff;color:#25282b;box-shadow:0 4px 18px rgba(0,0,0,.18);
        font:400 13px/1.4 system-ui,-apple-system,sans-serif;opacity:0;transition:opacity .12s;pointer-events:none}
      .ym-info-pop.ym-show{opacity:1;pointer-events:auto}
      .ym-info-pop b{font-weight:600}
      .ym-info-pop kbd{font:500 11px/1 system-ui,sans-serif;padding:2px 5px;border-radius:4px;background:#f0f1f2}
      .ym-info-pop a{color:#3d5afe;text-decoration:none}
      .ym-info-pop a:hover{text-decoration:underline}`;
    document.head.appendChild(st);
  }

  function getInfoPop() {
    if (infoPop) return infoPop;
    infoPop = document.createElement('div');
    infoPop.className = 'ym-info-pop';
    const key = IS_MAC ? '⌥' : 'Alt';
    infoPop.innerHTML =
      'Стороннее расширение, не часть MapMagic.<br>' +
      `<kbd>${key}</kbd>+клик по карте — панорама.<br>` +
      `<a href="${REPO_URL}" target="_blank" rel="noopener">GitHub →</a>`;
    infoPop.addEventListener('mouseenter', () => clearTimeout(infoHideTimer));
    infoPop.addEventListener('mouseleave', hideInfoSoon);
    document.body.appendChild(infoPop);
    return infoPop;
  }

  function showInfo(anchor) {
    clearTimeout(infoHideTimer);
    const pop = getInfoPop();
    const r = anchor.getBoundingClientRect();
    const panel = document.getElementById('desktop-map-layers-panel');
    const pr = panel ? panel.getBoundingClientRect() : r;
    // Слева от панели слоёв, на уровне значка
    pop.style.top = Math.max(8, r.top + r.height / 2 - 32) + 'px';
    pop.style.left = Math.max(8, pr.left - 200 - 10) + 'px';
    pop.classList.add('ym-show');
  }
  function hideInfoSoon() {
    clearTimeout(infoHideTimer);
    infoHideTimer = setTimeout(() => infoPop && infoPop.classList.remove('ym-show'), 200);
  }

  function createInfoIcon() {
    injectInfoStyles();
    const i = document.createElement('span');
    i.className = 'ym-info';
    i.textContent = 'i';
    i.setAttribute('aria-label', 'О расширении');
    i.addEventListener('mouseenter', () => showInfo(i));
    i.addEventListener('mouseleave', hideInfoSoon);
    i.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (infoPop && infoPop.classList.contains('ym-show')) infoPop.classList.remove('ym-show');
      else showInfo(i);
    });
    return i;
  }

  document.addEventListener('click', (e) => {
    if (infoPop && !infoPop.contains(e.target) && !(e.target.closest && e.target.closest('.ym-info'))) {
      infoPop.classList.remove('ym-show');
    }
  });

  // Меню перерисовывается React'ом (сворачивание и т.п.) — следим и вставляем строку заново
  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; ensureRow(); });
  }).observe(document.body, { childList: true, subtree: true });
  ensureRow();

  // Alt+P — переключить слой
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.code === 'KeyP' && map) { e.preventDefault(); setCoverage(!isOn()); }
  });

  // ---------- 4. Alt/Option+клик → ближайшая панорама ----------
  // Сначала спрашиваем у Яндекса ближайшую точку съёмки: если открыть ссылку
  // с координатами «мимо» панорамы, Яндекс показывает просто карту.
  const LOCATE = 'https://api-maps.yandex.ru/services/panoramas/1.x/?lang=ru_RU&origin=userAction';

  // layer: 'stv' — наземные, 'sta' — воздушные (ищутся только совсем рядом с точкой)
  async function locateLayer(layer, lat, lng) {
    const provider = layer === 'sta' ? 'airview' : 'streetview';
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    try {
      const r = await fetch(`${LOCATE}&l=${layer}&provider=${provider}&ll=${lng.toFixed(6)},${lat.toFixed(6)}`, { signal: ctrl.signal });
      const text = await r.text();
      let json = null;
      try { json = JSON.parse(text); } catch (_) { /* «limited» и т.п. */ }
      if (json && json.status === 'success') {
        const d = json.data.Data;
        const [plng, plat] = d.Point.coordinates;
        return { status: 'found', lat: plat, lng: plng, id: d.panoramaId, air: layer === 'sta' };
      }
      if (json && json.code === 404) return { status: 'none' };
      return { status: 'unknown' };
    } catch (_) {
      return { status: 'unknown' };
    } finally {
      clearTimeout(timer);
    }
  }

  // Сначала воздушная (если кликнули по шару), иначе ближайшая наземная
  async function locatePanorama(lat, lng) {
    const air = await locateLayer('sta', lat, lng);
    if (air.status === 'found') return air;
    return locateLayer('stv', lat, lng);
  }

  let toastEl = null;
  function toast(msg) {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = 'position:fixed;left:50%;top:70px;transform:translateX(-50%);z-index:100000;' +
        'background:rgba(37,40,43,.92);color:#fff;padding:8px 14px;border-radius:10px;' +
        'font:500 14px/1.3 system-ui,sans-serif;pointer-events:none;transition:opacity .2s;opacity:0';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = msg;
    toastEl.style.opacity = '1';
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.opacity = '0'; }, 2200);
  }

  let popup = null;
  function openYandex(lat, lng, id, air) {
    const ll = `${lng.toFixed(6)},${lat.toFixed(6)}`;
    // Виджет Яндекс Карт (map-widget), а не yandex.ru/maps: новая версия сайта Карт
    // у части пользователей выбрасывает параметры панорамы при загрузке —
    // панорама мелькает и закрывается. Виджет открывает её стабильно и на всё окно.
    const url = 'https://yandex.ru/map-widget/v1/?' + [
      `ll=${ll}`, 'z=17', 'l=stv,sta',
      `panorama[point]=${ll}`, 'panorama[span]=120,60', 'panorama[full]=true',
      // воздушную виджет открывает только по id; взгляд — чуть вниз, на местность
      ...(id ? [`panorama[id]=${id}`] : []),
      ...(air ? ['panorama[air]=true', 'panorama[direction]=0,-25'] : ['panorama[direction]=0,0']),
    ].join('&');
    const w = Math.round(screen.availWidth * 0.6);
    const h = Math.round(screen.availHeight * 0.7);
    const left = Math.round(screen.availLeft + (screen.availWidth - w) / 2);
    const top = Math.round(screen.availTop + (screen.availHeight - h) / 2);
    if (popup && !popup.closed) {
      popup.location.href = url;
      popup.focus();
    } else {
      popup = window.open(url, 'yandex-panorama', `popup=yes,width=${w},height=${h},left=${left},top=${top}`);
    }
  }

  // Фаза захвата — чтобы Alt+клик не ставил точку маршрута
  document.addEventListener('click', async (e) => {
    if (!e.altKey || e.button !== 0 || !map) return;
    const container = e.target.closest && e.target.closest('.leaflet-container');
    if (!container) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const { lat, lng } = map.mouseEventToLatLng(e);
    const res = await locatePanorama(lat, lng);
    if (res.status === 'found') openYandex(res.lat, res.lng, res.id, res.air);
    else if (res.status === 'none') toast('Рядом нет панорам Яндекса');
    else openYandex(lat, lng); // сервис не ответил — открываем как раньше
  }, true);
})();
