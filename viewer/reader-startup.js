// Runs before ES modules so import/WebGL failures also leave a readable screen.
(() => {
  let ready = false;
  const overlay = () => document.getElementById('overlay');
  window.readerStatus = (state, message) => {
    const el = overlay();
    if (!el) return;
    el.dataset.state = state;
    el.setAttribute('aria-busy', String(state === 'loading'));
    if (message) el.querySelector('.ov-msg').textContent = message;
    if (state !== 'hidden') el.classList.remove('hd');
    else el.classList.add('hd');
  };
  window.readerEngineError = reason => {
    window.readerStatus('error', '3D engine could not start: ' + reason);
  };
  const timer = setTimeout(() => {
    if (!ready) window.readerEngineError('initialization did not finish. Check WebGL support and restart the app.');
  }, 20000);
  document.addEventListener('reader:ready', () => {
    ready = true;
    clearTimeout(timer);
    window.readerStatus('idle', 'Drop a .glb, .skp or .ifc file, or click Open.');
  }, {once: true});
  window.addEventListener('error', event => {
    if (!ready && (event.error || event.target?.tagName === 'SCRIPT')) {
      window.readerEngineError(event.message || 'a required script could not load.');
    }
  }, true);
  window.addEventListener('unhandledrejection', event => {
    if (!ready) window.readerEngineError(event.reason?.message || String(event.reason));
  });
})();
