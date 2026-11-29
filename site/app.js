(() => {
  'use strict';

  var OWNER = 'mikelgmh';
  var REPO = 'BunDeck';
  var RELEASE_PAGE = 'https://github.com/' + OWNER + '/' + REPO + '/releases/latest';
  var API_LATEST = 'https://api.github.com/repos/' + OWNER + '/' + REPO + '/releases/latest';

  function detectPlatform() {
    try {
      var p = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
      p = String(p).toLowerCase();
      if (p.indexOf('win') !== -1) return 'windows';
      if (p.indexOf('mac') !== -1) return 'macos';
      if (p.indexOf('linux') !== -1) return 'linux';
    } catch (e) { /* fall through */ }
    var ua = (navigator.userAgent || '').toLowerCase();
    if (ua.indexOf('windows') !== -1 || ua.indexOf('win64') !== -1 || ua.indexOf('win32') !== -1) return 'windows';
    if (ua.indexOf('macintosh') !== -1 || ua.indexOf('mac os') !== -1) return 'macos';
    if (ua.indexOf('linux') !== -1) return 'linux';
    return 'other';
  }

  function platformLabel(platform) {
    if (platform === 'windows') return 'Windows';
    if (platform === 'macos') return 'macOS';
    if (platform === 'linux') return 'Linux';
    return 'your platform';
  }

  function formatSize(bytes) {
    if (!bytes || bytes <= 0) return '';
    var mb = bytes / (1024 * 1024);
    if (mb >= 1) return Math.round(mb) + ' MB';
    var kb = bytes / 1024;
    return Math.round(kb) + ' KB';
  }

  function pickAsset(assets, platform) {
    if (!assets || !assets.length) return null;
    var lower = function (n) { return (n || '').toLowerCase(); };
    if (platform === 'windows') {
      return assets.find(function (a) { return lower(a.name).indexOf('setup.exe') !== -1; })
        || assets.find(function (a) { return lower(a.name).indexOf('windows') !== -1 && lower(a.name).slice(-4) === '.exe'; })
        || assets.find(function (a) { return lower(a.name).slice(-4) === '.exe'; })
        || null;
    }
    if (platform === 'macos') {
      return assets.find(function (a) { return lower(a.name).indexOf('darwin') !== -1; })
        || assets.find(function (a) { return lower(a.name).indexOf('macos') !== -1; })
        || null;
    }
    if (platform === 'linux') {
      return assets.find(function (a) { return lower(a.name).indexOf('linux') !== -1; }) || null;
    }
    return null;
  }

  function setDownload(opts) {
    var btn = document.getElementById('download-button');
    var title = document.getElementById('download-title');
    var sub = document.getElementById('download-sub');
    var note = document.getElementById('release-note');
    if (!btn || !title || !sub) return;
    btn.href = opts.href;
    title.textContent = opts.title;
    sub.textContent = opts.sub;
    if (note && opts.note) note.textContent = opts.note;
  }

  function initDownloadButton() {
    var platform = detectPlatform();
    var btn = document.getElementById('download-button');
    // The HTML already carries a static fallback (Windows installer): never
    // downgrade it before the API answers — only adjust the label.
    var staticHref = (btn && btn.getAttribute('href')) || RELEASE_PAGE;
    var title = document.getElementById('download-title');
    if (title && platform !== 'other') title.textContent = 'Download for ' + platformLabel(platform);

    var ctrl = null;
    try {
      if (typeof AbortController !== 'undefined') {
        ctrl = new AbortController();
        setTimeout(function () { try { ctrl.abort(); } catch (e) { /* noop */ } }, 8000);
      }
    } catch (e) { ctrl = null; }

    fetch(API_LATEST, { headers: { Accept: 'application/vnd.github+json' }, signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) { if (!res.ok) throw new Error('github api ' + res.status); return res.json(); })
      .then(function (rel) {
        var tag = rel.tag_name || rel.name || '';
        var version = String(tag).replace(/^v/i, '');
        var assets = rel.assets || [];
        var asset = pickAsset(assets, platform);
        var size = asset ? formatSize(asset.size) : '';
        var note = version ? 'Latest release v' + version + '.' : 'Latest release.';

        if (asset && asset.browser_download_url) {
          var kind = platform === 'windows' ? 'Installer' : 'ZIP';
          var sub = size ? (kind + ' · ' + size) : kind;
          var title = platform === 'other' ? ('Get BunDeck v' + version) : ('Download for ' + platformLabel(platform));
          setDownload({ href: asset.browser_download_url, title: title, sub: sub, note: note });
        } else {
          setDownload({
            href: staticHref,
            title: platform === 'other' ? 'Get BunDeck' : ('Get BunDeck for ' + platformLabel(platform)),
            sub: 'View available downloads',
            note: note
          });
        }
      })
      .catch(function () {
        // No API (offline / rate-limit / timeout): the static fallback above
        // still works — say so instead of leaving a stale "checking…" state.
        setDownload({
          href: staticHref,
          title: platform === 'other' ? 'Get BunDeck' : ('Download for ' + platformLabel(platform)),
          sub: 'Windows Installer · other platforms below',
          note: 'Could not check the latest version — the download still works.'
        });
      });
  }

  // ---- Mascota: mirada + parpadeo + salto (port de page.tsx, sin React) ----
 	var MOUTHS = { calm: 'M28 42c2 3 6 3 8 0', happy: 'M27 41c2 5 8 5 10 0', joy: 'M25 40c2 8 12 8 14 0' };

  function initMascot() {
    var mascot = document.getElementById('mascot');
    if (!mascot) return;
    var tilt = mascot.querySelector('[data-tilt]');
    var face = mascot.querySelector('[data-face]');
    var leftEye = mascot.querySelector('[data-eye="left"]');
    var rightEye = mascot.querySelector('[data-eye="right"]');
    var mouth = document.getElementById('mascot-mouth');
    var hop = document.getElementById('mascot-hop');
    if (!tilt || !face || !leftEye || !rightEye || !mouth || !hop) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    var expression = 'calm';
    var hovered = false;
    var jumpTimer = null;
    var target = { x: 0, y: 0 };
    var current = { x: 0, y: 0 };
    var lastMove = performance.now();
    var frameId = 0;
    var blinkTimer = 0;
    var blinkReset = 0;

    function setExpression(next) {
      expression = next;
      mascot.classList.toggle('is-happy', next === 'happy');
      mascot.classList.toggle('is-joy', next === 'joy');
      mouth.setAttribute('d', MOUTHS[next] || MOUTHS.calm);
    }

    function aim(x, y) {
      var rect = mascot.getBoundingClientRect();
      var dx = x - (rect.left + rect.width / 2);
      var dy = y - (rect.top + rect.height * 0.58);
      var distance = Math.hypot(dx, dy) || 1;
      var amount = Math.min(1, distance / (rect.width * 0.9));
      target.x = (dx / distance) * amount;
      target.y = (dy / distance) * amount;
    }

    function onPointerMove(e) {
      lastMove = performance.now();
      aim(e.clientX, e.clientY);
    }
    function resetAim() { target.x = 0; target.y = 0; }

    function animateEyes() {
      current.x += (target.x - current.x) * 0.14;
      current.y += (target.y - current.y) * 0.14;
      leftEye.setAttribute('transform', 'translate(' + (current.x * 2.3) + ' ' + (current.y * 1.8) + ')');
      rightEye.setAttribute('transform', 'translate(' + (current.x * 2.3) + ' ' + (current.y * 1.8) + ')');
      face.setAttribute('transform', 'translate(' + (current.x * 3.2) + ' ' + (current.y * 2.2) + ')');
      tilt.setAttribute('transform', 'rotate(' + (current.x * 4) + ' 32 54)');
      frameId = requestAnimationFrame(animateEyes);
    }

    function blinkAtRandomIntervals() {
      blinkTimer = window.setTimeout(function () {
        mascot.classList.add('is-blinking');
        blinkReset = window.setTimeout(function () { mascot.classList.remove('is-blinking'); }, 200);
        blinkAtRandomIntervals();
      }, 2200 + Math.random() * 3200);
    }

    var idleLook = window.setInterval(function () {
      if (performance.now() - lastMove > 3500) {
        target.x = Math.random() * 1.8 - 0.9;
        target.y = Math.random() - 0.5;
      }
    }, 1600);

    function jump() {
      hop.classList.remove('jump');
      void hop.getBoundingClientRect();
      hop.classList.add('jump');
      setExpression('joy');
      if (jumpTimer) window.clearTimeout(jumpTimer);
      jumpTimer = window.setTimeout(function () {
        hop.classList.remove('jump');
        setExpression(hovered ? 'happy' : 'calm');
      }, 900);
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', resetAim);
    mascot.addEventListener('pointerenter', function () { hovered = true; if (expression !== 'joy') setExpression('happy'); });
    mascot.addEventListener('pointerleave', function () { hovered = false; if (expression !== 'joy') setExpression('calm'); });
    mascot.addEventListener('click', jump);
    mascot.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); jump(); }
    });

    frameId = requestAnimationFrame(animateEyes);
    blinkAtRandomIntervals();

    window.addEventListener('pagehide', function () {
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', resetAim);
      window.clearInterval(idleLook);
      cancelAnimationFrame(frameId);
      window.clearTimeout(blinkTimer);
      window.clearTimeout(blinkReset);
      if (jumpTimer) window.clearTimeout(jumpTimer);
    });
  }

  // ---- Top progress bar (page transitions, monarco pattern, MPA-adapted) ----
  function initTopProgress() {
    if (window.__topProgressInit) return;
    window.__topProgressInit = true;
    var THRESHOLD_MS = 150;
    var STAMP_KEY = 'bundeck:nav-start';
    var showTimer = null;
    var trickleRaf = 0;
    var progress = 0;
    var visible = false;
    var reducedMotion = false;
    try { reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

    function bar() { return document.getElementById('top-progress'); }
    function setProgress(v) {
      progress = Math.min(1, Math.max(0, v));
      var el = bar();
      if (el) el.style.transform = 'scaleX(' + progress + ')';
    }
    function show() {
      var el = bar();
      if (!el || visible) return;
      visible = true;
      el.classList.add('is-visible');
      el.classList.remove('is-done');
      setProgress(0.12);
      if (reducedMotion) return;
      var start = performance.now();
      var tick = function (now) {
        if (!visible) return;
        var t = (now - start) / 1000;
        var next = 0.12 + (0.7 - 0.12) * (1 - Math.exp(-t * 1.4));
        if (next > progress && progress < 0.7) setProgress(next);
        if (progress < 0.7) trickleRaf = requestAnimationFrame(tick);
      };
      trickleRaf = requestAnimationFrame(tick);
    }
    function scheduleShow() {
      cancelShow();
      setProgress(0);
      showTimer = setTimeout(show, THRESHOLD_MS);
    }
    function cancelShow() {
      if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      if (trickleRaf) { cancelAnimationFrame(trickleRaf); trickleRaf = 0; }
    }
    function complete() {
      var el = bar();
      cancelShow();
      if (!el) return;
      if (!visible) { setProgress(0); return; }
      if (trickleRaf) { cancelAnimationFrame(trickleRaf); trickleRaf = 0; }
      setProgress(1);
      el.classList.add('is-done');
      setTimeout(function () {
        el.classList.remove('is-visible');
        el.classList.remove('is-done');
        visible = false;
        setProgress(0);
      }, 220);
    }
    function hide() {
      var el = bar();
      cancelShow();
      if (!el) return;
      el.classList.remove('is-visible');
      el.classList.remove('is-done');
      visible = false;
      setProgress(0);
    }
    function isInternalUrl(href) {
      if (!href) return false;
      if (href.indexOf('mailto:') === 0 || href.indexOf('tel:') === 0) return false;
      if (href.charAt(0) !== '/' && href.charAt(0) !== '#') return false;
      try {
        var url = new URL(href, window.location.href);
        if (url.origin !== window.location.origin) return false;
        if (url.pathname === window.location.pathname && href.indexOf('#') !== -1) return false;
        return true;
      } catch (e) { return false; }
    }

    // Arrival: if we just came from another page, finish the bar.
    try {
      var stamp = parseInt(sessionStorage.getItem(STAMP_KEY) || '0', 10);
      if (stamp && Date.now() - stamp < 3000) {
        sessionStorage.removeItem(STAMP_KEY);
        setProgress(0.85);
        var el = bar();
        if (el) { visible = true; el.classList.add('is-visible'); }
        if (document.readyState === 'complete') complete();
        else window.addEventListener('load', complete);
      }
    } catch (e) {}

    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (!isInternalUrl(href)) return;
      if (a.target === '_blank' || a.hasAttribute('download')) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1) return;
      a.classList.add('is-pending');
      try { sessionStorage.setItem(STAMP_KEY, String(Date.now())); } catch (e2) {}
      scheduleShow();
    }, { capture: true });
    document.addEventListener('DOMContentLoaded', function () {
      document.querySelectorAll('a.is-pending').forEach(function (x) { x.classList.remove('is-pending'); });
    });
    window.addEventListener('pagehide', hide);
  }

  // ---- Mobile menu (hamburger, portfolio-cv pattern) ----
  function initMobileMenu() {
    var menuBtn = document.getElementById('menu-btn');
    var mobileMenu = document.getElementById('mobile-menu');
    var header = document.querySelector('.site-header');
    if (!menuBtn || !mobileMenu) return;
    var isOpen = false;

    function closeMenu() {
      isOpen = false;
      document.body.classList.remove('nav-open');
      mobileMenu.style.maxHeight = '0';
      mobileMenu.style.opacity = '0';
      menuBtn.classList.remove('open');
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.setAttribute('aria-label', 'Open menu');
    }

    function toggleMenu() {
      isOpen = !isOpen;
      if (isOpen) {
        document.body.classList.add('nav-open');
        mobileMenu.style.maxHeight = mobileMenu.scrollHeight + 'px';
        mobileMenu.style.opacity = '1';
        menuBtn.classList.add('open');
        menuBtn.setAttribute('aria-expanded', 'true');
        menuBtn.setAttribute('aria-label', 'Close menu');
      } else {
        closeMenu();
      }
    }

    menuBtn.addEventListener('click', function (e) { e.stopPropagation(); toggleMenu(); });
    mobileMenu.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', closeMenu);
    });
    document.addEventListener('click', function (e) {
      if (header && !header.contains(e.target) && isOpen) closeMenu();
    });
    window.addEventListener('resize', function () {
      if (window.innerWidth >= 761 && isOpen) closeMenu();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { initDownloadButton(); initMascot(); initMobileMenu(); initTopProgress(); });
  } else {
    initDownloadButton();
    initMascot();
    initMobileMenu();
    initTopProgress();
  }
})();
