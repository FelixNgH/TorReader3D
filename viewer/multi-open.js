// Conversion UI delegates rendering and navigation to the unchanged 0.1.1 camera.
const panel = document.createElement('div');
panel.style.cssText = 'position:fixed;top:40px;left:10px;z-index:10000;background:#172537;color:#fff;padding:10px;border-radius:6px;font:13px system-ui;max-width:620px';
panel.innerHTML = `<details open><summary>File</summary>
<button id="reader-open">Open / Convert to GLB…</button>
<label>Input unit <select id="reader-unit"><option value="m">metres</option><option value="mm">millimetres</option><option value="cm">centimetres</option><option value="in">inches</option><option value="ft">feet</option></select></label>
<label>Up <select id="reader-axis"><option value="auto">Auto / native</option><option value="z">Z</option><option value="y">Y</option></select></label>
<p style="margin:6px 0">OBJ + MTL + textures · FBX · DAE · STL</p>
<small>Select the model first, then its companion files. Units apply to formats without native units.</small>
<input hidden multiple type="file" id="reader-files">
<div role="status" id="reader-status">Ready</div><a id="reader-save" hidden style="color:#8df">Download GLB</a>
<div id="reader-bounds"></div>
<details open><summary>Model tree · GLB object names</summary><div id="reader-tree" style="max-height:160px;overflow:auto"></div></details>
</details>`;
document.body.append(panel);
const readerShell = !!document.querySelector('script[src="./reader.js"]');
if (readerShell) {
  panel.hidden = true;
  const close = document.createElement('button');
  close.textContent = 'Close conversion';
  close.onclick = () => { panel.hidden = true; };
  panel.append(close);
}
const input = panel.querySelector('input');
const status = panel.querySelector('[role=status]');
const button = panel.querySelector('button');
button.onclick = () => input.click();
let oldURL;
window.addEventListener('reader-loaded', ({detail}) => {
  if (readerShell) {
    if (button.disabled) { status.textContent += ' · Viewer loaded ✓'; button.disabled = false; }
    return;
  }
  panel.querySelector('#reader-bounds').textContent = `Viewer bounds (m): ${detail.dimensions.map(n => n.toFixed(6)).join(' × ')} · ${detail.triangles} triangles`;
  const tree = panel.querySelector('#reader-tree');
  tree.replaceChildren();
  for (const node of detail.nodes) {
    const row = document.createElement('div');
    row.style.paddingLeft = `${node.depth * 14}px`;
    row.textContent = node.name;
    tree.append(row);
  }
  status.textContent += ' · Viewer loaded ✓';
  button.disabled = false;
});
window.addEventListener('reader-load-error', ({detail}) => {
  status.textContent = `Error loading GLB: ${detail}`;
  button.disabled = false;
});
input.onchange = async () => {
  const files = [...input.files];
  if (!files.length) return;
  button.disabled = true;
  status.textContent = `Converting ${files[0].name}…`;
  panel.querySelector('a').hidden = true;
  try {
    const data = new FormData();
    for (const file of files) data.append('file', file, file.webkitRelativePath || file.name);
    data.append('unit', panel.querySelector('#reader-unit').value);
    data.append('axis', panel.querySelector('#reader-axis').value);
    const start = performance.now();
    const response = await fetch('/convert', {method:'POST', body:data, signal:AbortSignal.timeout(110000)});
    if (!response.ok) throw new Error((await response.json()).error);
    const blob = await response.blob();
    const name = files[0].name.replace(/\.[^.]+$/, '.glb');
    if (oldURL) URL.revokeObjectURL(oldURL);
    oldURL = URL.createObjectURL(blob);
    const save = panel.querySelector('a');
    save.href = oldURL; save.download = name; save.hidden = false;
    status.textContent = `${files[0].name} → GLB · ${(performance.now()-start).toFixed(0)} ms · ${(blob.size/1024).toFixed(1)} KB · metres / Z-up viewer`;
    if (readerShell) window.reader.load(new File([blob], name));
    else window.readerLoad(new File([blob], name), null);
  } catch (error) {
    status.textContent = `Error: ${error.message}`;
    button.disabled = false;
  } finally {
    input.value = '';
  }
};
document.getElementById('btn-convert')?.addEventListener('click', event => {
  event.stopImmediatePropagation();
  if (readerShell) panel.hidden = false;
  else input.click();
}, true);
