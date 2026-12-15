(function (root) {
  'use strict';
  var KMH_PER_MPH = 1.609344;

  // Implicit limits OpenStreetMap uses in some countries (approximate, common cases only)
  var IMPLICIT = {
    'GB:nsl_single': [60, 'mph'], 'GB:nsl_dual': [70, 'mph'], 'GB:nsl_freeway': [70, 'mph'], 'GB:nsl_restricted': [30, 'mph'],
    'UK:nsl_single': [60, 'mph'], 'UK:nsl_dual': [70, 'mph'], 'UK:nsl_freeway': [70, 'mph'], 'UK:nsl_restricted': [30, 'mph'],
    'DE:urban': [50, 'kmh'], 'DE:rural': [100, 'kmh'],
    'AT:urban': [50, 'kmh'], 'AT:rural': [100, 'kmh'], 'AT:motorway': [130, 'kmh'],
    'FR:urban': [50, 'kmh'], 'FR:motorway': [130, 'kmh'],
    'IT:urban': [50, 'kmh'], 'IT:motorway': [130, 'kmh'],
    'ES:urban': [50, 'kmh'], 'ES:motorway': [120, 'kmh'],
    'CH:urban': [50, 'kmh'], 'CH:rural': [80, 'kmh'], 'CH:motorway': [120, 'kmh']
  };

  function mk(n, u) {
    if (!(n >= 5 && n <= 200)) return null;
    return { native: n, unit: u, kmh: u === 'mph' ? n * KMH_PER_MPH : n };
  }

  // Returns {native, unit:'kmh'|'mph', kmh} or null when the tag is not a usable number
  function parseMax(v) {
    if (v === null || v === undefined) return null;
    var s = String(v).trim();
    var m = /^(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh|kph)?$/i.exec(s);
    if (m) return mk(+m[1], m[2] && m[2].toLowerCase() === 'mph' ? 'mph' : 'kmh');
    var im = IMPLICIT[s];
    if (im) return mk(im[0], im[1]);
    return null;
  }

  function angDiff(a, b) { var d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; }

  function distM(lat1, lon1, lat2, lon2) {
    var t = Math.PI / 180, x = (lon2 - lon1) * t * Math.cos((lat1 + lat2) / 2 * t), y = (lat2 - lat1) * t;
    return Math.sqrt(x * x + y * y) * 6371000;
  }

  function bearing(lat1, lon1, lat2, lon2) {
    var t = Math.PI / 180, dl = (lon2 - lon1) * t;
    var y = Math.sin(dl) * Math.cos(lat2 * t);
    var x = Math.cos(lat1 * t) * Math.sin(lat2 * t) - Math.sin(lat1 * t) * Math.cos(lat2 * t) * Math.cos(dl);
    return (Math.atan2(y, x) / t + 360) % 360;
  }

  function aheadPoint(lat, lon, brg, meters) {
    var t = Math.PI / 180, d = meters / 6371000, b = brg * t, la = lat * t, lo = lon * t;
    var la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(b));
    var lo2 = lo + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
    return { lat: la2 / t, lon: lo2 / t };
  }

  // distance from point to segment A-B in metres, plus the segment's compass bearing
  function segInfo(lat, lon, A, B) {
    var kx = 111320 * Math.cos(lat * Math.PI / 180), ky = 110540;
    var ax = (A.lon - lon) * kx, ay = (A.lat - lat) * ky, bx = (B.lon - lon) * kx, by = (B.lat - lat) * ky;
    var dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    var t = L2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2)) : 0;
    var px = ax + t * dx, py = ay + t * dy;
    return { d: Math.sqrt(px * px + py * py), brg: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360, len: Math.sqrt(L2) };
  }

  // Find the road the vehicle is on. Distance counts most; roads that run across the direction
  // of travel are penalised up to 15 m; the previously matched road gets a small stickiness bonus.
  function matchRoad(ways, lat, lon, heading, maxDist, prevId) {
    var best = null, prev = null, i, j, w, g, s, diff, pen, score, wb;
    for (i = 0; i < ways.length; i++) {
      w = ways[i]; g = w.geom;
      if (!g || g.length < 2) continue;
      wb = null;
      for (j = 0; j < g.length - 1; j++) {
        s = segInfo(lat, lon, g[j], g[j + 1]);
        if (s.len < 0.5 || s.d > maxDist) continue;
        pen = 0;
        if (heading !== null && heading !== undefined) {
          diff = angDiff(s.brg, heading);
          diff = Math.min(diff, 180 - diff);
          pen = diff / 90 * 15;
        }
        score = s.d + pen;
        if (!wb || score < wb.score) wb = { way: w, d: s.d, brg: s.brg, score: score };
      }
      if (!wb) continue;
      if (!best || wb.score < best.score) best = wb;
      if (prevId !== null && prevId !== undefined && w.id === prevId) prev = wb;
    }
    if (prev && best && prev.score <= best.score + 8) best = prev;
    if (!best) return null;
    best.fwd = (heading === null || heading === undefined) ? null : angDiff(best.brg, heading) <= 90;
    return best;
  }

  // Limit for the matched road: directional tags first, then maxspeed, then implicit type tag
  function pickLimit(way, m) {
    var t = way.tags || {}, p = null;
    if (m && m.fwd !== null && m.fwd !== undefined) p = parseMax(m.fwd ? t['maxspeed:forward'] : t['maxspeed:backward']);
    if (!p) p = parseMax(t.maxspeed);
    if (!p) p = parseMax(t['maxspeed:type']);
    return p;
  }

  // Estimated limits for roads with no speed tag. Only used where a country-wide default is well known.
  function regionOf(lat, lon) {
    if (lat <= -10 && lat >= -44.5 && lon >= 112 && lon <= 154.5) return 'AU';
    return null;
  }
  var DEFAULTS = {
    AU: { residential: [50, 'kmh', 'the default for residential streets in Australia'] }
  };
  function estimateLimit(way, lat, lon) {
    var r = regionOf(lat, lon);
    if (!r) return null;
    var d = DEFAULTS[r][(way.tags || {}).highway];
    if (!d) return null;
    var p = mk(d[0], d[1]);
    if (p) { p.est = true; p.why = d[2]; }
    return p;
  }

  function buildQuery(lat, lon, r) {
    return '[out:json][timeout:20];way(around:' + r + ',' + lat.toFixed(6) + ',' + lon.toFixed(6) + ')' +
      '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"];out tags geom;';
  }

  function isCovered(areas, lat, lon, margin) {
    for (var i = 0; i < areas.length; i++) {
      if (distM(areas[i].lat, areas[i].lon, lat, lon) <= areas[i].r - margin) return true;
    }
    return false;
  }

  function fmtClock(sec) {
    sec = Math.round(sec);
    var m = Math.floor(sec / 60), r = sec % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }
  function paceStr(speedU, minU) { return speedU < minU ? '–:––' : fmtClock(3600 / speedU); }
  function savedSeconds(speedU, limitU, dist) { return dist * (3600 / limitU - 3600 / speedU); }

  var api = { KMH_PER_MPH: KMH_PER_MPH, parseMax: parseMax, angDiff: angDiff, distM: distM, bearing: bearing,
    aheadPoint: aheadPoint, segInfo: segInfo, matchRoad: matchRoad, pickLimit: pickLimit, estimateLimit: estimateLimit, regionOf: regionOf, buildQuery: buildQuery,
    isCovered: isCovered, fmtClock: fmtClock, paceStr: paceStr, savedSeconds: savedSeconds };
  root.PaceCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
