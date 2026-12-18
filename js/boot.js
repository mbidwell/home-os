// Runs before first paint: picks this phone's theme so there is no flash.
// Theme is stored per device. All keys are prefixed homeos- (shared origin).
(function () {
  var K_THEME = 'homeos-theme';
  var K_DIM = 'homeos-dim';
  var CLASSES = { night: 't-night', blush: 't-cozy t-blush', roast: 't-cozy t-roast', bloom: 't-bloom', horizon: 't-horizon', summit: 't-summit', solar: 't-solar', saffron: 't-cozy t-saffron', glacier: 't-cozy t-glacier' };
  var BAR = { night: '#272D3F', dim: '#1C2030', blush: '#FBEFF1', roast: '#4A3F38', bloom: '#082856', horizon: '#281710', summit: '#2C3548', solar: '#121214', saffron: '#ECEAE6', glacier: '#DCEEEF' };
  // Home screen icon per theme. iPhone reads it once, when the app is added to the home screen.
  var ICON = { night: 'icons/apple-touch-icon.png?v=3', blush: 'icons/apple-touch-icon-blush.png?v=1', roast: 'icons/apple-touch-icon-roast.png?v=2' };

  function read(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } }
  function write(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }

  // Local preview overrides (screenshots only). Ignored on any non-local host.
  var override = null;
  var h = location.hostname;
  if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || /\.localhost$/.test(h)) {
    var q = new URLSearchParams(location.search);
    if (q.get('preview')) {
      override = {};
      if (q.get('theme')) override.theme = q.get('theme');
      if (q.get('dim')) override.dim = q.get('dim') !== '0';
      var c = /^(\d{1,2}):(\d{2})$/.exec(q.get('clock') || '');
      var dy = /^(\d{4})-(\d{2})-(\d{2})$/.exec(q.get('day') || ''); // preview a different date
      if (c || dy) { var d = new Date(); if (dy) d.setFullYear(+dy[1], +dy[2] - 1, +dy[3]); if (c) d.setHours(+c[1], +c[2], 0, 0); override.clock = d; }
    }
  }

  // ?look=blush|roast|night picks this phone's theme before installing, so the home screen icon matches.
  var look = new URLSearchParams(location.search).get('look');
  if (look && CLASSES[look] && !override) write(K_THEME, look);

  function now() { return override && override.clock ? new Date(override.clock) : new Date(); }

  function state() {
    var theme = (override && override.theme) || read(K_THEME, 'night');
    if (!CLASSES[theme]) theme = 'night';
    var dimOn = override && override.dim != null ? override.dim : read(K_DIM, '1') === '1';
    return { theme: theme, dimOn: dimOn };
  }

  function isDimHour(d) { var hr = d.getHours(); return hr >= 22 || hr < 6; }

  function apply() {
    var s = state();
    s.dimmed = s.theme === 'night' && s.dimOn && isDimHour(now());
    document.documentElement.className = CLASSES[s.theme] + (s.dimmed ? ' t-dim' : '');
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', BAR[s.dimmed ? 'dim' : s.theme]);
    var i = document.querySelector('link[rel="apple-touch-icon"]');
    if (i) i.setAttribute('href', ICON[s.theme] || ICON.night);
    return s;
  }

  window.homeosTheme = {
    apply: apply,
    now: now,
    isPreview: !!override,
    setTheme: function (t) { if (CLASSES[t]) { if (override) override.theme = t; else write(K_THEME, t); } return apply(); },
    setDim: function (on) { if (override) override.dim = on; else write(K_DIM, on ? '1' : '0'); return apply(); }
  };
  apply();
})();

// iPhone home-screen apps sometimes get a window shorter than the screen (measured on the phone: 894 tall on a 956 screen).
// Nothing draws below that window, so the app stays inside it and drops the home-bar spacing at the bottom,
// which would otherwise land as an empty strip above the window's bottom edge (same fix as the baby tracker).
(function () {
  var standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  if (!standalone) return;
  function fit() {
    var root = document.documentElement, gap = screen.height - innerHeight;
    if (innerHeight > innerWidth && gap > 20 && gap <= 120) root.setAttribute('data-vfix', String(Math.round(gap)));
    else root.removeAttribute('data-vfix');
  }
  fit();
  addEventListener('resize', fit);
  addEventListener('orientationchange', function () { setTimeout(fit, 300); });
})();

// Keyboard-aware sheets: when the on-screen keyboard is up, bottom sheets end above it instead of being pushed off the top.
(function () {
  var vv = window.visualViewport;
  if (!vv) return;
  function kb() {
    var root = document.documentElement;
    var hidden = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    root.style.setProperty('--kb', hidden > 80 ? hidden + 'px' : '0px'); // ignore small changes (toolbars)
    root.style.setProperty('--vvtop', Math.max(0, Math.round(vv.offsetTop)) + 'px');
  }
  vv.addEventListener('resize', kb);
  vv.addEventListener('scroll', kb);
  kb();
})();
