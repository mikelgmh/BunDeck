/**
 * Padre de la preview viva (T3): manda el init al demo del iframe y escucha
 * hello/ready/error. Si el demo no responde en 3s o falla, conserva el still.
 * Sin inline scripts en las páginas: este fichero es el único JS propio.
 */
(function () {
  // --- Copiar URL de descarga (resiliencia: portapapeles o selección manual) ---
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var url = btn.getAttribute('data-copy');
      if (!url) return;
      function done() {
        var old = btn.textContent;
        btn.textContent = 'Copiado';
        setTimeout(function () { btn.textContent = old; }, 1600);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(done).catch(function () { fallbackCopy(url, done); });
      } else {
        fallbackCopy(url, done);
      }
    });
  });
  function fallbackCopy(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* la URL sigue visible en la caja */ }
    ta.remove();
  }

  // --- Preview viva ---
  var stage = document.querySelector('[data-demo-stage]');
  var frame = document.querySelector('[data-demo-frame]');
  var payloadEl = document.getElementById('demo-payload');
  if (!stage || !frame || !payloadEl) return;

  var payload = null;
  try { payload = JSON.parse(payloadEl.textContent || 'null'); } catch (e) { payload = null; }
  if (!payload) return;

  var frameOrigin = '';
  try { frameOrigin = new URL(frame.getAttribute('src'), window.location.href).origin; } catch (e) { return; }

  var settled = false;
  var timer = setTimeout(fail, 3000);

  function fail() {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    stage.classList.add('is-failed');
    frame.remove();
  }

  function sendInit() {
    if (settled) return;
    var msg = { type: 'bundeck-demo:init' };
    if (payload.kind === 'control') {
      msg.action = payload.action;
      msg.label = payload.label || '';
    } else if (payload.widget) {
      msg.widget = payload.widget;
    } else {
      fail();
      return;
    }
    try { frame.contentWindow.postMessage(msg, frameOrigin); } catch (e) { fail(); }
  }

  window.addEventListener('message', function (e) {
    if (e.origin !== frameOrigin || e.source !== frame.contentWindow) return;
    var data = e.data || {};
    if (data.type === 'bundeck-demo:hello') {
      sendInit();
    } else if (data.type === 'bundeck-demo:ready') {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stage.classList.add('is-live');
    } else if (data.type === 'bundeck-demo:error') {
      fail();
    }
  });

  frame.addEventListener('load', sendInit);
})();
