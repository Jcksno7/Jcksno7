(function () {
  'use strict';
  var C = window.PaceCore;
  var $ = function (i) { return document.getElementById(i); };

  var ENDPOINTS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter'
  ];
  var FETCH_R = 600, MARGIN = 200;
  var CX = 150, CY = 150, R = 116, A0 = 135, SWEEP = 270;

  // ---------- preferences ----------
  var ACC = {
    amber: ['Amber', '#ffb23e', '#b86a00'], green: ['Green', '#5ee08a', '#1a8a47'],
    blue: ['Blue', '#5aa9ff', '#1f67c9'], cyan: ['Cyan', '#4fd8e6', '#0c8a99'],
    purple: ['Purple', '#b48cff', '#7a45d1'], white: ['White', '#f2efe8', '#161a20']
  };
  function defaultUnit() { var l = (navigator.language || '').toLowerCase(); return (l === 'en-gb' || l === 'en-us') ? 'mph' : 'kmh'; }
  var pref = { mode: 'auto', accent: 'amber', unit: defaultUnit() };
  try {
    var sv0 = JSON.parse(localStorage.getItem('pace-prefs') || 'null');
    if (sv0) {
      if (['auto', 'light', 'dark'].indexOf(sv0.mode) > -1) pref.mode = sv0.mode;
      if (ACC[sv0.accent]) pref.accent = sv0.accent;
      if (sv0.unit === 'kmh' || sv0.unit === 'mph') pref.unit = sv0.unit;
    }
  } catch (e) {}
  function savePrefs() { try { localStorage.setItem('pace-prefs', JSON.stringify(pref)); } catch (e) {} }

  // ---------- state ----------
  var view = 'pace', src = 'manual';
  var speed = 0, shown = 0;              // km/h
  var manualLimit = 110;
  var limit = null;                       // {kmh, native, unit} or null
  var msg = '';
  var gps = { watch: null, last: null, heading: null, acc: null, lastFix: 0, wake: null, prevWayId: null, match: null, ms: null };
  var ways = new Map(), areas = [], fetching = false, backoffUntil = 0, qstatus = 'not started', qFailed = false, epIdx = 0;
  var pend = { key: null, n: 0, lim: null };
  var lastGood = null;
  var demoTimer = null;

  function mkLimit(k) { return { kmh: k, native: k, unit: 'kmh' }; }
  function toU(k) { return pref.unit === 'mph' ? k / C.KMH_PER_MPH : k; }
  function limShown(l) {
    if (!l) return null;
    if (l.unit === pref.unit) return Math.round(l.native);
    return pref.unit === 'mph' ? Math.round(l.kmh / C.KMH_PER_MPH / 5) * 5 : Math.round(l.kmh);
  }
  function maxU() { return pref.unit === 'mph' ? 120 : 200; }

  // ---------- gauge ----------
  function pt(a, r) { var t = a * Math.PI / 180; return [CX + r * Math.cos(t), CY + r * Math.sin(t)]; }
  function ang(vU) { return A0 + SWEEP * Math.min(Math.max(vU, 0), maxU()) / maxU(); }
  function setLine(id, x1, y1, x2, y2) { var n = $(id); n.setAttribute('x1', x1); n.setAttribute('y1', y1); n.setAttribute('x2', x2); n.setAttribute('y2', y2); }
  (function () {
    var s = pt(A0, R), e = pt(A0 + SWEEP, R);
    var d = 'M' + s[0] + ' ' + s[1] + ' A' + R + ' ' + R + ' 0 1 1 ' + e[0] + ' ' + e[1];
    $('track').setAttribute('d', d); $('fill').setAttribute('d', d);
  })();
  function buildTicks() {
    var tk = '', v, major, a, len, p1, p2;
    for (v = 0; v <= maxU(); v += 10) {
      major = v % 20 === 0; a = ang(v); len = major ? 9 : 6;
      p1 = pt(a, R - len); p2 = pt(a, R + len);
      tk += '<line class="tick" x1="' + p1[0] + '" y1="' + p1[1] + '" x2="' + p2[0] + '" y2="' + p2[1] + '"/>';
    }
    $('ticks').innerHTML = tk;
  }

  // ---------- render ----------
  function statusText() {
    if (msg) return msg;
    if (src === 'manual') return 'Tap the location button for live speed and limits, or use Test controls.';
    if (src === 'demo') return 'Demo drive. Limits change along a made-up route.';
    if (!gps.lastFix) return 'Waiting for GPS. Allow location access, then start moving.';
    if (Date.now() - gps.lastFix > 8000) return 'GPS signal lost. Showing the last known values.';
    if (limit) return limit.est ? 'Estimated limit: ' + limit.why + '.' : 'Speed limit from OpenStreetMap.';
    if (qFailed && !areas.length) return 'Speed limit data is unavailable (the map server is busy). Retrying.';
    if (fetching && !areas.length) return 'Loading speed limits…';
    return gps.why || 'No speed limit found for this road.';
  }
  function render() {
    var u = pref.unit, sU = toU(shown), minU = u === 'mph' ? 3 : 5, moving = sU >= minU;
    var perU = u === 'mph' ? 'mile' : 'km', spdLbl = u === 'mph' ? 'mph' : 'km/h';
    var pace = C.paceStr(sU, minU), txt;
    if (view === 'pace') { txt = pace; $('unit').textContent = 'min per ' + perU; $('alt').textContent = Math.round(sU) + ' ' + spdLbl; }
    else { txt = String(Math.round(sU)); $('unit').textContent = spdLbl; $('alt').textContent = pace + ' min per ' + perU; }
    var big = $('big'); big.textContent = txt; big.setAttribute('font-size', txt.length > 4 ? 48 : 62);

    var a = ang(sU), n1 = pt(a, R - 8), n2 = pt(a, R - 40);
    setLine('needle', n1[0], n1[1], n2[0], n2[1]);
    $('fill').setAttribute('stroke-dasharray', (Math.min(sU, maxU()) / maxU() * 100) + ' 100');
    $('fill').style.stroke = (limit && shown > limit.kmh + 1.6) ? 'var(--bad)' : 'var(--accent)';

    var L = $('lim'), sg = $('sign');
    if (limit) {
      var la = ang(toU(limit.kmh)), l1 = pt(la, R - 13), l2 = pt(la, R + 14);
      setLine('lim', l1[0], l1[1], l2[0], l2[1]); L.setAttribute('visibility', 'visible');
      $('signt').textContent = limShown(limit); sg.setAttribute('class', '');
      $('sgc').setAttribute('stroke-dasharray', limit.est ? '7 5' : 'none');
    } else { L.setAttribute('visibility', 'hidden'); $('signt').textContent = '?'; sg.setAttribute('class', 'unk'); $('sgc').setAttribute('stroke-dasharray', 'none'); }

    var h = $('sv'), s1 = $('ss1'), s2 = $('ss2'); h.className = 'h'; s2.textContent = '';
    var distLbl = u === 'mph' ? '10 miles' : '10 km';
    if (!limit) { h.textContent = 'Limit unknown'; s1.textContent = 'Waiting for a speed limit.'; }
    else if (!moving) { h.textContent = 'Not moving'; s1.textContent = 'Pace at the limit is ' + C.paceStr(toU(limit.kmh), minU) + ' per ' + perU + '.'; }
    else {
      var lu = toU(limit.kmh), dd = C.savedSeconds(sU, lu, 10);
      if (Math.abs(dd) < 1) { h.textContent = 'On the limit'; s1.textContent = 'No time gained or lost over the next ' + distLbl + '.'; }
      else if (dd > 0) { h.textContent = Math.round(dd) + ' seconds'; h.className = 'h good'; s1.textContent = 'saved over the next ' + distLbl + ', compared with driving at the limit.'; }
      else { h.textContent = Math.round(-dd) + ' seconds'; h.className = 'h bad'; s1.textContent = 'slower over the next ' + distLbl + ', compared with driving at the limit.'; }
      s2.textContent = 'Each ' + perU + ' takes ' + pace + ' at this speed and ' + C.paceStr(lu, minU) + ' at the limit.';
    }
    $('status').textContent = statusText();
    $('spdv').textContent = Math.round(speed); $('mlimv').textContent = manualLimit;
  }
  setInterval(function () {
    var diff = speed - shown;
    shown = Math.abs(diff) < 0.3 ? speed : shown + diff * 0.25;
    render();
  }, 100);

  function setView(m) { view = m; $('mPace').setAttribute('aria-pressed', m === 'pace'); $('mSpeed').setAttribute('aria-pressed', m === 'speed'); }
  $('mPace').onclick = function () { setView('pace'); };
  $('mSpeed').onclick = function () { setView('speed'); };
  $('spd').oninput = function (ev) { if (src === 'manual') speed = +ev.target.value; };
  $('mlim').oninput = function (ev) { manualLimit = +ev.target.value; if (src === 'manual') limit = mkLimit(manualLimit); };

  // ---------- sources ----------
  function lockScreen() {
    try {
      if (navigator.wakeLock && !gps.wake) {
        navigator.wakeLock.request('screen').then(function (l) { gps.wake = l; l.addEventListener('release', function () { gps.wake = null; }); }).catch(function () {});
      }
    } catch (e) {}
  }
  function unlockScreen() { try { if (gps.wake) { gps.wake.release(); gps.wake = null; } } catch (e) {} }
  document.addEventListener('visibilitychange', function () { if (!document.hidden && src === 'gps') lockScreen(); });

  function stopAll() {
    if (gps.watch !== null && navigator.geolocation) navigator.geolocation.clearWatch(gps.watch);
    gps.watch = null; gps.last = null; gps.heading = null; gps.lastFix = 0; gps.match = null; gps.prevWayId = null; pend.key = null; lastGood = null; gps.why = '';
    if (demoTimer) { clearInterval(demoTimer); demoTimer = null; }
    unlockScreen();
    $('gps').setAttribute('aria-pressed', 'false'); $('gps').setAttribute('aria-label', 'Start live GPS');
    $('bDemo').setAttribute('aria-pressed', 'false'); $('spd').disabled = false;
    src = 'manual'; limit = mkLimit(manualLimit); speed = +$('spd').value; msg = '';
  }

  var route = [[50, 10], [80, 12], [100, 14], [120, 16], [60, 10], [30, 8]], ri = 0, rt = 0;
  $('bDemo').onclick = function () {
    var was = src === 'demo'; stopAll(); if (was) return;
    src = 'demo'; ri = 0; rt = 0; $('spd').disabled = true; $('bDemo').setAttribute('aria-pressed', 'true');
    demoTimer = setInterval(function () {
      var seg = route[ri % route.length]; limit = mkLimit(seg[0]);
      speed += (seg[0] + (ri % 2 ? 9 : -4) - speed) * 0.18;
      rt++; if (rt >= seg[1]) { rt = 0; ri++; }
    }, 500);
  };

  // ---------- live GPS + road matching ----------
  function addWays(els) {
    els.forEach(function (el) { if (el.type === 'way' && el.geometry) ways.set(el.id, { id: el.id, tags: el.tags || {}, geom: el.geometry }); });
    if (ways.size > 2500 && gps.last) {
      ways.forEach(function (w, id) { var g = w.geom[0]; if (C.distM(g.lat, g.lon, gps.last.lat, gps.last.lon) > 3000) ways.delete(id); });
      areas = areas.filter(function (a) { return C.distM(a.lat, a.lon, gps.last.lat, gps.last.lon) < 3000; });
    }
  }
  function hostOf(u) { return u.split('/')[2]; }
  function fetchArea(lat, lon) {
    fetching = true; qstatus = 'loading…';
    var body = 'data=' + encodeURIComponent(C.buildQuery(lat, lon, FETCH_R)), tried = 0;
    (function next() {
      var url = ENDPOINTS[(epIdx + tried) % ENDPOINTS.length];
      var ctl = window.AbortController ? new AbortController() : null;
      var to = setTimeout(function () { if (ctl) ctl.abort(); }, 20000);
      fetch(url, { method: 'POST', body: body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl ? ctl.signal : undefined })
        .then(function (r) { clearTimeout(to); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (j) {
          addWays(j.elements || []); areas.push({ lat: lat, lon: lon, r: FETCH_R });
          if (areas.length > 8) areas.shift();
          epIdx = (epIdx + tried) % ENDPOINTS.length; qFailed = false; fetching = false;
          qstatus = 'ok from ' + hostOf(url) + ', ' + (j.elements || []).length + ' roads';
          if (src === 'gps') doMatch();
        })
        .catch(function (err) {
          clearTimeout(to); tried++;
          if (tried < ENDPOINTS.length) { next(); return; }
          fetching = false; qFailed = true; backoffUntil = Date.now() + 10000;
          qstatus = 'failed (' + (err && err.message ? err.message : 'network') + '), retry in 10 s';
        });
    })();
  }
  function ensureCoverage(speedKmh) {
    if (fetching || Date.now() < backoffUntil || !gps.last) return;
    var p = gps.last;
    if (!C.isCovered(areas, p.lat, p.lon, MARGIN)) {
      var c = p;
      if (gps.heading !== null && speedKmh > 15) c = C.aheadPoint(p.lat, p.lon, gps.heading, 120);
      fetchArea(c.lat, c.lon); return;
    }
    if (gps.heading !== null && speedKmh > 10) {
      var ah = C.aheadPoint(p.lat, p.lon, gps.heading, Math.min(700, speedKmh / 3.6 * 20));
      if (!C.isCovered(areas, ah.lat, ah.lon, 0)) fetchArea(ah.lat, ah.lon);
    }
  }
  function setLimitDebounced(lim) {
    var key = lim ? lim.kmh.toFixed(1) + (lim.est ? 'e' : '') : 'none', cur = limit ? limit.kmh.toFixed(1) + (limit.est ? 'e' : '') : 'none';
    if (key === cur) { pend.key = null; return; }
    if (pend.key === key) pend.n++; else { pend.key = key; pend.n = 1; pend.lim = lim; }
    if (pend.n >= (lim ? 2 : 4)) { limit = lim; pend.key = null; }
  }
  function doMatch() {
    var p = gps.last; if (!p) return;
    var acc = gps.acc || 20;
    if (acc > 150) { gps.match = null; gps.why = 'GPS accuracy is too low (' + Math.round(acc) + ' m) to find the road.'; return; }
    var maxD = Math.max(30, Math.min(70, acc * 1.5));
    var m = C.matchRoad(Array.from(ways.values()), p.lat, p.lon, gps.heading, maxD, gps.prevWayId);
    gps.match = m;
    if (!m) { gps.why = 'No mapped road within ' + Math.round(maxD) + ' m of you.'; setLimitDebounced(null); return; }
    gps.prevWayId = m.way.id;
    var t = m.way.tags || {}, lim = C.pickLimit(m.way, m), road = t.name || t.ref || 'this road';
    if (lim) {
      lastGood = { lim: lim, name: t.name || null, ref: t.ref || null, lat: p.lat, lon: p.lon, time: Date.now() };
      gps.why = '';
    } else {
      if (lastGood && Date.now() - lastGood.time < 120000 && C.distM(lastGood.lat, lastGood.lon, p.lat, p.lon) < 800 &&
          ((t.name && t.name === lastGood.name) || (t.ref && t.ref === lastGood.ref))) {
        lim = { kmh: lastGood.lim.kmh, native: lastGood.lim.native, unit: lastGood.lim.unit, est: true, why: 'carried over from earlier on ' + road };
      } else {
        lim = C.estimateLimit(m.way, p.lat, p.lon);
      }
      gps.why = lim ? '' : 'OpenStreetMap has no speed limit for ' + road + '.';
    }
    setLimitDebounced(lim);
  }
  function onFix(p) {
    var c = p.coords, t = p.timestamp || Date.now(), v = c.speed;
    gps.lastFix = Date.now(); gps.acc = c.accuracy; msg = '';
    if ((v === null || v === undefined || isNaN(v)) && gps.last) {
      var dt = (t - gps.last.t) / 1000;
      v = dt > 0.4 ? C.distM(gps.last.lat, gps.last.lon, c.latitude, c.longitude) / dt : null;
    }
    var h = (c.heading !== null && c.heading !== undefined && !isNaN(c.heading)) ? c.heading : null;
    if (h === null && gps.last && C.distM(gps.last.lat, gps.last.lon, c.latitude, c.longitude) > 6) h = C.bearing(gps.last.lat, gps.last.lon, c.latitude, c.longitude);
    if (h !== null && (v === null || v > 1)) gps.heading = h;
    gps.last = { lat: c.latitude, lon: c.longitude, t: t };
    if (v !== null && v !== undefined && !isNaN(v)) { speed = v < 0.5 ? 0 : v * 3.6; }
    ensureCoverage(speed); doMatch();
  }
  function onErr(err) {
    if (err && err.code === 1) { stopAll(); msg = 'Location permission was denied. Allow it in your browser or phone settings, then try again.'; }
    else { msg = 'Waiting for a GPS signal…'; }
  }
  function startGps() {
    if (!navigator.geolocation) { msg = 'GPS is not available in this browser.'; return; }
    if (location.protocol === 'http:' && ['localhost', '127.0.0.1'].indexOf(location.hostname) < 0) { msg = 'GPS needs a secure (https) address.'; return; }
    stopAll(); src = 'gps'; limit = null; speed = 0; $('spd').disabled = true;
    $('gps').setAttribute('aria-pressed', 'true'); $('gps').setAttribute('aria-label', 'Stop live GPS');
    lockScreen();
    gps.watch = navigator.geolocation.watchPosition(onFix, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }
  $('gps').onclick = function () { if (src === 'gps') stopAll(); else startGps(); };

  setInterval(function () {
    if (src !== 'gps') { if (src === 'manual') $('dbg').textContent = 'Live GPS details appear here.'; return; }
    var m = gps.match, t = m ? m.way.tags : null, L = [];
    L.push('GPS: ' + (gps.lastFix ? 'accuracy ' + Math.round(gps.acc) + ' m, heading ' + (gps.heading === null ? 'unknown' : Math.round(gps.heading) + '°') + ', speed ' + speed.toFixed(1) + ' km/h' : 'no fix yet'));
    L.push('Road: ' + (m ? ((t.name || t.ref || 'unnamed') + ' [' + (t.highway || '?') + '], ' + Math.round(m.d) + ' m away, matching ' + (m.fwd === null ? 'without direction' : m.fwd ? 'forward' : 'backward')) : 'none matched'));
    L.push('Tags: ' + (m ? ['maxspeed', 'maxspeed:forward', 'maxspeed:backward', 'maxspeed:type'].map(function (k) { return t[k] ? k + '=' + t[k] : ''; }).filter(Boolean).join(', ') || 'no speed limit tags' : '-'));
    L.push('Why: ' + (gps.why || (limit ? (limit.est ? 'estimated limit' : 'tagged limit') : '-')));
    L.push('Cache: ' + ways.size + ' roads, ' + areas.length + ' areas');
    L.push('Lookup: ' + qstatus);
    $('dbg').textContent = L.join('\n');
  }, 1000);

  // ---------- full screen ----------
  var toastT = null;
  function toast(m) { var t = $('toast'); t.textContent = m; t.className = 'toast on'; clearTimeout(toastT); toastT = setTimeout(function () { t.className = 'toast'; }, 6000); }
  function fsEl() { return document.fullscreenElement || document.webkitFullscreenElement; }
  var noFs = 'Full screen is not supported in this browser. On iPhone, tap Share, then Add to Home Screen, and open the app from there.';
  $('fs').onclick = function () {
    var el = document.documentElement;
    try {
      if (fsEl()) { (document.exitFullscreen || document.webkitExitFullscreen).call(document); }
      else if (el.requestFullscreen) { el.requestFullscreen().catch(function () { toast(noFs); }); }
      else if (el.webkitRequestFullscreen) { el.webkitRequestFullscreen(); }
      else { toast(noFs); }
    } catch (e) { toast(noFs); }
  };
  function fsUpdate() { $('fs').setAttribute('aria-label', fsEl() ? 'Exit full screen' : 'Full screen'); }
  document.addEventListener('fullscreenchange', fsUpdate);
  document.addEventListener('webkitfullscreenchange', fsUpdate);

  // ---------- theme, units, settings ----------
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  Object.keys(ACC).forEach(function (k) {
    var b = document.createElement('button');
    b.className = 'sw'; b.setAttribute('data-acc', k); b.setAttribute('aria-label', ACC[k][0]); $('sws').appendChild(b);
  });
  function applyPrefs() {
    var dark = pref.mode === 'dark' || (pref.mode === 'auto' && (!mq || mq.matches)), root = document.documentElement, c = ACC[pref.accent];
    root.setAttribute('data-theme', dark ? 'dark' : 'light');
    root.style.setProperty('--accent', dark ? c[1] : c[2]);
    root.style.setProperty('--on', dark ? '#111' : '#fff');
    var tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.setAttribute('content', dark ? '#12161c' : '#f4f5f7');
    document.querySelectorAll('#modeSeg button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-mode') === pref.mode); });
    document.querySelectorAll('#unitSeg button').forEach(function (b) { b.setAttribute('aria-pressed', b.getAttribute('data-unit') === pref.unit); });
    document.querySelectorAll('.sw').forEach(function (b) {
      var k = b.getAttribute('data-acc'); b.setAttribute('aria-pressed', k === pref.accent); b.style.background = dark ? ACC[k][1] : ACC[k][2];
    });
    $('mSpeed').textContent = pref.unit === 'mph' ? 'Mph' : 'Km/h';
    buildTicks(); savePrefs();
  }
  document.querySelectorAll('#modeSeg button').forEach(function (b) { b.onclick = function () { pref.mode = b.getAttribute('data-mode'); applyPrefs(); }; });
  document.querySelectorAll('#unitSeg button').forEach(function (b) { b.onclick = function () { pref.unit = b.getAttribute('data-unit'); applyPrefs(); }; });
  document.querySelectorAll('.sw').forEach(function (b) { b.onclick = function () { pref.accent = b.getAttribute('data-acc'); applyPrefs(); }; });
  if (mq) { var mh = function () { if (pref.mode === 'auto') applyPrefs(); }; if (mq.addEventListener) mq.addEventListener('change', mh); else if (mq.addListener) mq.addListener(mh); }

  function openSettings() { $('settings').hidden = false; $('stClose').focus(); }
  function closeSettings() { $('settings').hidden = true; $('menu').focus(); }
  $('menu').onclick = openSettings; $('stClose').onclick = closeSettings;
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !$('settings').hidden) closeSettings(); });

  // ---------- offline shell ----------
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
  }

  applyPrefs(); limit = mkLimit(manualLimit); render();
})();
