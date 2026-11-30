/* TR3D-REBASE — TorReader 3D configuration shell over the frozen TorReader GLB (SkpViewer 0.1.1) core.
 * Quy tac de (18/11 17h55): KHONG sua loi ve / nap tep / xoay / do / snap / chon cua GLB.
 * Module nay chi CAU HINH + MODULE GHEP (dung API cua GLB):
 *  1) Thuong hieu TorReader 3D (title; brand da doi trong index.html luc build).
 *  2) Nut Convert (UX1): thanh tren (da co btn-convert cua GLB), Start, menu File, ghi chu .ov-note,
 *     keo tha .skp tu convert. Desktop (Tauri): hop Convert goc GLB (skpgrind, progress + Cancel).
 *     Browser/dev: dich vu /convert (multi.py -> binary skpgrind da va Unicode).
 *  3) IFC (tinh nang rieng 0.2.1): module rieng dung web-ifc (vendor/web-ifc) -> GLB -> nap qua file input
 *     cua GLB (khong them vong ve rieng — GLB parse GLB nhu thuong).
 *  4) Hide / Isolate / Show all: dung mesh.visible + window._modelMeshes cua GLB (khong sua shader).
 *  5) Menu File goc trai (File > Open… / Convert to GLB… / About).
 *  6) VIEW-ONLY (mac dinh bat): an bang ASSIGN BIM cuoi #tree-panel (Group/Ungroup/Rename,
 *     Export for Revit, Levels from floor stacks, chon IfcClass) — TorReader 3D la trinh XEM,
 *     khong sua mo hinh. An bang CSS (!important), KHONG xoa ma loi GLB: phan tu van ton tai,
 *     bimAssignRefresh() van chay binh thuong, chi khong hien thi. Tat cau hinh nay bang
 *     window.TR3D_VIEW_ONLY = false (dat TRUOC khi module nay load).
 */
const $ = id => document.getElementById(id);
const IS_TAURI = !!(window.__TAURI_INTERNALS__ && typeof window.__TAURI_INTERNALS__.invoke === 'function');

function toastSafe(msg) {
  try { if (typeof window.showToast === 'function') window.showToast(msg); } catch (e) {}
}

/* ---------- nhung API cua loi GLB (chi goi, khong ghi de) ---------- */
function coreFileInput() {
  // GLB tao fileInput multiple accept .glb,.gltf,.json (index.html ~813); tr3d-cvt-input cung multiple+glb
  // => chon input KHONG phai cua module (khong co id tr3d-cvt-input)
  return [...document.querySelectorAll('input[type=file][multiple]')].find(i => /glb/.test(i.accept || '') && i.id !== 'tr3d-cvt-input');
}

function feedCore(files) {
  const inp = coreFileInput();
  if (!inp) { toastSafe('Viewer is still starting — try again in a second.'); return false; }
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  inp.files = dt.files;
  inp.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

function pickAtGLB(x, y) {
  // Dung raycaster + camera + scene cua loi (bien module cua GLB khong expose ra window,
  // nen lay qua goi ham pick co san neu co; fallback: raycast rieng doc-only).
  try {
    if (typeof window.__tr3dCorePick === 'function') return window.__tr3dCorePick(x, y);
  } catch (e) {}
  return null;
}

/* ---------- Hide / Isolate / Show all (dung _modelMeshes.visible cua GLB) ---------- */
let _ifcObjects = null;   // Map khi dang mo IFC (module IFC quan ly rieng)

function coreMeshes() {
  return (window._modelMeshes || []).filter(m => m && m.isMesh);
}

window.tr3dHideSelected = function () {
  if (_ifcObjects) return tr3dIfcAction('hide');
  const sel = window.__tr3dSelectedMeshes || [];
  if (!sel.length) { toastSafe('Select objects first (Select tool or Model tree).'); return; }
  let n = 0;
  for (const m of coreMeshes()) if (sel.includes(m)) { m.visible = false; n++; }
  toastSafe('Hidden: ' + n + ' objects');
};

window.tr3dIsolateSelected = function () {
  if (_ifcObjects) return tr3dIfcAction('isolate');
  const sel = window.__tr3dSelectedMeshes || [];
  if (!sel.length) { toastSafe('Select objects first.'); return; }
  let n = 0;
  for (const m of coreMeshes()) { const keep = sel.includes(m); m.visible = keep; if (keep) n++; }
  toastSafe('Isolated: ' + n + ' objects');
};

window.tr3dShowAll = function () {
  if (_ifcObjects) return tr3dIfcAction('show');
  for (const m of coreMeshes()) m.visible = true;
  toastSafe('Showing all objects');
};

/* ---------- Convert entry points (UX1) ---------- */
const CVT_ACCEPT = '.skp,.glb,.gltf,.ifc,.obj,.fbx,.dae,.3ds,.stl,.ply,.3mf,.dxf';

function openTauriConvert(initialPath) {
  if (typeof window.openConvertModal !== 'function') { toastSafe('Converter is loading…'); return; }
  window.openConvertModal();
  if (initialPath) {
    // GLB modal khong nhan path truyen vao — dien vao o path roi bat Run
    setTimeout(() => {
      const pathEl = $('cvt-path');
      if (pathEl) pathEl.value = initialPath;
      try { window._cvtPath = initialPath; } catch (e) {}
      const run = $('cvt-run');
      // cvtBrowse chi mo hop chon; chay luon neu da co path
      if (run && String(initialPath).toLowerCase().endsWith('.skp')) {
        try { window._cvtPath = initialPath; } catch (e) {}
        window.cvtRun();
      }
    }, 60);
  }
}

async function convertViaService(files) {
  const fd = new FormData();
  for (const f of files) fd.append('file', f, f.webkitRelativePath || f.name);
  const r = await fetch('/convert', { method: 'POST', body: fd, signal: AbortSignal.timeout(110000) });
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    try { msg = (await r.json()).error || msg; } catch (e) {}
    throw new Error(msg);
  }
  const blob = await r.blob();
  return new File([blob], files[0].name.replace(/\.[^.]+$/i, '.glb'));
}

const _cvtInput = (() => {
  const inp = document.createElement('input');
  inp.type = 'file'; inp.accept = CVT_ACCEPT; inp.hidden = true; inp.id = 'tr3d-cvt-input';
  inp.multiple = true;
  document.body.append(inp);
  inp.addEventListener('change', async () => {
    const files = [...inp.files];
    inp.value = '';
    if (!files.length) return;
    const main = files.find(f => !/\.(mtl|bin|png|jpg|jpeg|webp|tif|tiff)$/i.test(f.name)) || files[0];
    if (/\.(glb|gltf)$/i.test(main.name)) return feedCore([main]);
    if (/\.ifc$/i.test(main.name)) return tr3dIfcOpen(files[0]);
    toastSafe('Converting ' + main.name + ' …');
    try { feedCore([await convertViaService(files)]); }
    catch (err) { toastSafe('Convert failed: ' + err.message); }
  });
  return inp;
})();

function browserPickAndConvert() {
  _cvtInput.click();
}

function openConvert() {
  if (IS_TAURI) { openTauriConvert(''); return; }
  browserPickAndConvert();
}

// UX: nut Convert tren thanh GLB (btn-convert) mo modal Tauri; o browser thi mo hop chon web
window.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-convert');
  if (btn && !IS_TAURI && !btn.__tr3dWired) {
    btn.__tr3dWired = true;
    btn.addEventListener('click', e => { e.stopImmediatePropagation(); browserPickAndConvert(); }, true);
  }
});

/* ---------- Menu File (UX1.3) ---------- */
function buildFileMenu() {
  if (document.getElementById('tr3d-filemenu')) return;
  const tb = document.querySelector('#topbar');
  if (!tb) return;
  const wrap = document.createElement('div');
  wrap.id = 'tr3d-filemenu';
  wrap.style.cssText = 'position:relative;display:inline-block;margin-left:6px';
  wrap.innerHTML = `<details id="tr3d-fm"><summary style="list-style:none;cursor:pointer;padding:3px 10px;border-radius:6px;font:inherit;user-select:none">File</summary>
    <div id="tr3d-fm-items" style="position:absolute;top:100%;left:0;min-width:220px;background:var(--bg,#fff);color:var(--fg,#111);border:1px solid var(--border,#ccc);border-radius:8px;box-shadow:0 8px 28px rgba(0,0,0,.25);padding:4px;z-index:100000;display:none"></div></details>`;
  const items = wrap.querySelector('#tr3d-fm-items');
  const mk = (label, fn) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'display:block;width:100%;text-align:left;padding:7px 12px;border:0;background:none;color:inherit;font:13px sans-serif;cursor:pointer;border-radius:6px';
    b.onmouseenter = () => b.style.background = 'var(--hover-bg,#eee)';
    b.onmouseleave = () => b.style.background = 'none';
    b.onclick = () => { wrap.querySelector('#tr3d-fm').open = false; items.style.display = 'none'; fn(); };
    return b;
  };
  items.append(
    mk('Open…', () => { const o = $('overlay'); if (o) o.click(); }),
    mk('Convert to GLB…', openConvert),
    mk('Hide selected', () => window.tr3dHideSelected()),
    mk('Isolate selected', () => window.tr3dIsolateSelected()),
    mk('Show all', () => window.tr3dShowAll()),
    mk('About TorReader 3D', () => { const b = $('btn-about'); if (b) b.click(); })
  );
  const det = wrap.querySelector('#tr3d-fm');
  det.addEventListener('toggle', () => { items.style.display = det.open ? 'block' : 'none'; });
  tb.insertBefore(wrap, tb.firstChild);
}

/* ---------- Drag & drop .skp (browser mode) tu convert ---------- */
document.addEventListener('dragover', e => {
  if (IS_TAURI) return;
  const files = e.dataTransfer && e.dataTransfer.files;
  if (files && [...files].some(f => /\.(skp|ifc|obj|fbx|dae|3ds|stl|ply|3mf|dxf)$/i.test(f.name))) e.preventDefault();
}, true);

document.addEventListener('drop', async e => {
  if (IS_TAURI) return;
  const files = e.dataTransfer && e.dataTransfer.files;
  if (!files || !files.length) return;
  const arr = [...files];
  const f = arr.find(x => /\.(skp|ifc|obj|fbx|dae|3ds|stl|ply|3mf|dxf)$/i.test(x.name));
  if (!f) return;
  e.preventDefault(); e.stopPropagation();
  const ov = $('overlay'); if (ov) ov.classList.add('hd');
  if (/\.ifc$/i.test(f.name)) return tr3dIfcOpen(f);
  const list = [f, ...arr.filter(x => x !== f && /\.(mtl|bin|png|jpg|jpeg|webp|tif|tiff)$/i.test(x.name))];
  toastSafe('Converting ' + f.name + ' …');
  try { feedCore([await convertViaService(list)]); }
  catch (err) { toastSafe('Convert failed: ' + err.message); }
}, true);

/* ---------- IFC module (0.2.1 rieng) — web-ifc trong worker, mount qua GLB parse ---------- */
let _ifcWorker = null;

function tr3dIfcOpen(file) {
  const ov = $('overlay'); if (ov) ov.classList.remove('hd');
  const msg = document.querySelector('.ov-msg');
  if (msg) msg.textContent = 'Opening IFC ' + file.name + '…';
  _ifcWorker?.terminate();
  _ifcWorker = new Worker(new URL('./tr3d-ifc-worker.js', import.meta.url), { type: 'module' });
  _ifcWorker.onerror = e => { toastSafe('IFC: ' + (e.message || 'worker error')); if (msg) msg.textContent = 'IFC: ' + e.message; };
  _ifcWorker.onmessage = ({ data: d }) => {
    if (d.action === 'progress') { if (msg) msg.textContent = 'Opening IFC… ' + d.percent + '%'; return; }
    if (d.action === 'error') { toastSafe('IFC: ' + d.error); if (msg) msg.textContent = 'IFC: ' + d.error; return; }
    if (d.action !== 'geometry') return;
    _ifcWorker.terminate(); _ifcWorker = null;
    // Dung web-ifc da parse -> tu dung GLB nho (three.js GLTFExporter trong module) roi feedCore
    import('./tr3d-ifc-to-glb.js')
      .then(m => m.buildGlbFromIfcGeometry(d))
      .then(glbFile => {
        _ifcObjects = new Map(d.objects.map(o => [o.id, o]));
        if (msg) msg.textContent = '';
        feedCore([glbFile]);
        toastSafe('IFC opened: ' + d.objects.length + ' objects');
      })
      .catch(err => { toastSafe('IFC: ' + err.message); });
  };
  _ifcWorker.postMessage({ file });
}

function tr3dIfcAction(kind) {
  // hide/isolate/show cho IFC hoat dong qua panel Tree cua GLB sau khi GLB trung gian duoc nap
  // (vat lieu IFC da duoc dat ten theo object -> tree chinh la tree GLB).
  toastSafe('IFC objects are managed in the Model tree (tick items or use Materials panel).');
  return true;
}

/* ---------- 6) VIEW-ONLY: an bang ASSIGN BIM (cau hinh, khong xoa ma loi) ----------
 * TorReader 3D la trinh XEM: nguoi dung khong sua mo hinh trong viewer. Bang
 * ASSIGN BIM (#bim-assign-sec: Group/Ungroup/Rename, Export for Revit, Levels
 * from floor stacks, chon IfcClass/Element/Type) thuoc tinh nang Bien tap BIM
 * nen duoc an bang CSS tu module cau hinh nay. Ma loi GLB giu nguyen: phan tu
 * van duoc tao, cac ham bind (bimAssignRefresh, elGroupSelected...) van chay,
 * khong co loi JS; chi khong hien thi. De mo lai (ban build/edit rieng), dat
 * window.TR3D_VIEW_ONLY = false truoc khi load module nay.
 */
const TR3D_VIEW_ONLY = (window.TR3D_VIEW_ONLY !== false);

function applyViewOnlyHide() {
  if (!TR3D_VIEW_ONLY) return;
  if (document.getElementById('tr3d-viewonly-style')) return;
  const st = document.createElement('style');
  st.id = 'tr3d-viewonly-style';
  st.textContent = '.bim-assign,.bim-assign.on{display:none !important;}';
  document.head.appendChild(st);
}
applyViewOnlyHide();

/* ---------- Boot ---------- */
function wire() {
  // Nut Start: Open model… / Convert; note .skp
  const ovOpen = $('ov-open');
  if (ovOpen && !ovOpen.__tr3dWired) {
    ovOpen.__tr3dWired = true;
    ovOpen.addEventListener('click', e => { e.stopPropagation(); const o = $('overlay'); if (o) o.click(); });
  }
  const ovCvt = $('ov-convert');
  if (ovCvt && !ovCvt.__tr3dWired) {
    ovCvt.__tr3dWired = true;
    ovCvt.addEventListener('click', e => { e.stopPropagation(); openConvert(); });
  }
  const note = document.querySelector('.ov-note');
  if (note && !note.__tr3dWired) {
    note.__tr3dWired = true;
    note.title = 'Click to convert a SketchUp file';
    note.addEventListener('click', e => { e.stopPropagation(); openConvert(); });
  }
  buildFileMenu();
}
wire();
new MutationObserver(wire).observe(document.documentElement, { childList: true, subtree: true });
