/* TorReader shell around the frozen 0.1.1 viewer. */
const config = fetch('./reader-config.json').then(r => r.json());
let readerConfig;
const $ = id => document.getElementById(id);
const click = id => $(id)?.click();
const svg = path => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
const paths = {close:'M6 6l12 12 M18 6L6 18',open:'M3 7h7l2 3h9l-3 10H3z M3 7V4h7l2 3',fit:'M8 3H3v5 M16 3h5v5 M3 16v5h5 M21 16v5h-5 M8 8h8v8H8z',select:'M4 4h6 M4 4v6 M20 4h-6 M20 4v6 M4 20h6 M4 20v-6 M20 20h-6 M20 20v-6',measure:'M3 16L16 3l5 5L8 21z M8 11l3 3 M12 7l3 3',section:'M4 4h16v16H4z M2 12h20',hide:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12 M3 3l18 18',feedback:'M3 4h18v13H9l-6 4z M7 8h10 M7 12h7'};
 function menu(label, items) {return `<details name="reader-menu"><summary>${label}</summary><div class="menu">${items}</div></details>`}
const action = (label, id) => `<button type="button" data-action="${id}">${label}</button>`;
async function init() {
  try {
  readerConfig=await config;
  document.querySelector('.about-version').textContent='Version '+readerConfig.version;
  const modelInput=document.querySelector('input[type=file][accept*=".json"]');modelInput.accept+=',.skp';
  const invoke=window.__TAURI_INTERNALS__?.invoke;
  window.reader.open=async()=>{
    if(!invoke)return modelInput.click();
    try{
      const path=await invoke('plugin:dialog|open',{options:{multiple:false,filters:[{name:'3D models',extensions:['glb','gltf','skp','ifc']}]}});
      if(path)await window.reader.openPath(path);
    }catch(error){window.readerStatus('error','Could not open file: '+error.message)}
  };
  const openCorePath=window.reader.openPath;
  window.reader.openPath=async path=>{
    const original=path;
    window.readerStatus('loading','Opening '+path.split(/[/\\]/).pop()+'…');
    try{
      if(/\.ifc$/i.test(path)){
        // CEO 30/11: IFC đổi sang GLB ở nền (web-ifc 0.0.77), lần sau dùng lại bản .ifc.glb — mở/xoay/đo/mặt cắt/Elevation như GLB
        const listen=window.__TAURI__?.event?.listen;let stop=null;
        try{stop=listen?await listen('convert://progress',e=>{const m=/^PROGRESS (\d+) (.*)$/.exec(String(e.payload||''));if(m)window.readerStatus('loading',`Preparing IFC (${m[1]}%) — ${m[2]}`)}):null;
          const converted=await invoke('convert_ifc',{path});path=converted.glb;}
        finally{stop?.()}
      }
      if(/\.skp$/i.test(path)){
        const converted=await invoke('convert_skp',{path,textures:true,edges:true,keepHidden:false,batchThreshold:2});
        path=converted.glb;
      }
      if(/\.(glb|gltf)$/i.test(path))return await openCorePath(path);
      // CEO 30/11: read_binary_file đã gỡ khỏi lõi ⇒ IFC đọc qua asset protocol (cùng đường lõi đọc GLB)
      const response=await fetch(window.__TAURI_INTERNALS__.convertFileSrc(path));
      if(!response.ok)throw new Error('HTTP '+response.status);
      // CEO 30/11: IFC 1 GB — giữ dạng Blob (không chép vào bộ nhớ JS); IFC không đặt giới hạn 120 s
      const blob=await response.blob();
      await loadModel(new File([blob],path.split(/[/\\]/).pop()),/\.ifc$/i.test(path)?0:120000);
    }catch(error){
      window.readerStatus('error','Could not open '+original+': '+(error.message||String(error)));
      throw error;
    }
  };
  modelInput.onchange=async()=>{
    const files=[...modelInput.files],file=files.find(f=>/\.(skp|glb|gltf|ifc)$/i.test(f.name));modelInput.value='';if(!file)return;
    if(!/\.skp$/i.test(file.name))return;
    const status=document.querySelector('.ov-msg');$('overlay').classList.remove('hd');status.textContent='Opening '+file.name+'…';
    try{
      const data=new FormData();data.append('file',file);
      const response=await fetch('/convert',{method:'POST',body:data,signal:AbortSignal.timeout(110000)});
      if(!response.ok)throw new Error((await response.json()).error);
      window.reader.load(new File([await response.blob()],file.name.replace(/\.skp$/i,'.glb')));
    }catch(error){status.textContent='SKP: '+error.message}
  };
  const welcomeLogo=document.createElement('img');welcomeLogo.src='brand/logo-3d.svg';welcomeLogo.alt='TorReader 3D';welcomeLogo.width=96;welcomeLogo.height=96;$('overlay').prepend(welcomeLogo);
  const welcomeCommunity=document.createElement('a');welcomeCommunity.href=readerConfig.discordUrl;welcomeCommunity.target='_blank';welcomeCommunity.rel='noopener';welcomeCommunity.textContent='Join Discord';welcomeCommunity.addEventListener('click',e=>e.stopPropagation());$('overlay').append(welcomeCommunity);
  document.title='TorReader 3D '+readerConfig.version;
 const header=document.createElement('header');header.id='reader-header';
  header.innerHTML=`<div class="wordmark"><img src="brand/logo-3d.svg" alt="TorReader 3D">TorReader 3D</div><nav aria-label="Main menu">${menu('File',action('Open…','open')+action('Open recent','recent')+action('Close model','btn-close')+action('Convert to GLB…','btn-convert')+action('Export GLB…','btn-save')+action('Export PNG…','btn-png'))}${menu('View',action('Fit model','btn-fit')+action('Reset camera','btn-reset')+action('Top','btn-top')+action('Front','btn-front')+action('Perspective / Orthographic','btn-ortho')+action('Solid render','solid')+action('Wireframe render','wireframe')+action('Sections','btn-sec')+action('Light / Dark / High contrast','btn-theme'))}${menu('Tools',action('Select objects','select')+action('Measure distance','btn-dim')+action('Measure area','btn-area')+action('Measure angle','btn-angle')+action('Section','btn-sec')+action('Hide selected','hide')+action('Isolate selected','isolate')+action('Show all','show'))}${menu('Help',action('Send Feedback','feedback')+'<a href="https://discord.gg/GMQYM59rAt" target="_blank" rel="noopener">Join Discord</a>'+action('About TorReader 3D','btn-about'))}<button type="button" data-action="btn-about" style="padding:10px 16px;border:0;background:none;border-radius:var(--bb-r-sm);cursor:pointer;font:inherit;color:inherit">About</button></nav>`;
 $('app').prepend(header);
  const tools=[['Open','open','open'],['Fit','btn-fit','fit'],['Select','select','select'],['Measure','btn-dim','measure'],['Section','btn-sec','section'],['Elevation','btn-elevation','section'],['Hide','hide','hide'],['Isolate','isolate','fit'],['Show all','show','fit'],['Close','btn-close','close'],['Feedback','feedback','feedback']];
 for(const [label,id,icon] of tools){const b=document.createElement('button');b.className='reader-tool';b.dataset.action=id;b.innerHTML=svg(paths[icon])+`<span>${label}</span>`;$('topbar').insertBefore(b,$('file-title'))}
 document.querySelectorAll('.side-tab').forEach(t=>{const labels={tree:'Model tree',info:'Properties',dims:'Measurements'};if(labels[t.dataset.panel])t.textContent=labels[t.dataset.panel];else t.remove()});
 $('side-tabs').append(document.querySelector('[data-panel=info]'),document.querySelector('[data-panel=dims]'));
 // Keep required legacy nodes for 0.1.1 handlers, but expose only the three reader panels.
 window.selectPanel('tree');
  document.addEventListener('click',e=>{const a=e.target.closest('[data-action]');if(a){run(a.dataset.action);document.querySelectorAll('nav details').forEach(d=>d.open=false)}});
  document.addEventListener('click',e=>{const a=e.target.closest('a[href^="https://discord."]');if(a&&window.__TAURI_INTERNALS__){e.preventDefault();openExternal(a.href)}});
 document.querySelectorAll('nav details').forEach(d=>d.addEventListener('toggle',()=>{if(d.open)document.querySelectorAll('nav details').forEach(x=>{if(x!==d)x.open=false})}));
 document.addEventListener('keydown',e=>{if(e.key==='Escape')document.querySelectorAll('nav details').forEach(d=>d.open=false);if((e.ctrlKey||e.metaKey)&&e.key==='o'){e.preventDefault();window.reader.open()}});
 const nativeTree=window.treePanelLoad;
  window.treePanelLoad=()=>{nativeTree();if(window.TREE?.nodes?.length)return;$('tree-tree-sec').style.display='';$('tree-nohier').style.display='none';$('tree-list').replaceChildren();for(const [i,m] of window.reader.meshes().entries()){const b=document.createElement('button');b.textContent=m.name||`Mesh ${i+1}`;b.style.cssText='display:block;width:100%;text-align:left;padding:8px;border:1px solid var(--bb-line);background:var(--bb-bg);color:var(--bb-fg);margin-bottom:6px';b.onclick=()=>{window.reader.selectMesh(m);$('tree-sel').textContent='Selected: '+b.textContent};$('tree-list').append(b)}};
  document.querySelectorAll('[data-action=feedback]').forEach(b=>b.title='Report a bug or suggest a feature on our Discord');
   document.querySelector('nav a').href=readerConfig.discordUrl;
   const community=document.createElement('a');community.href=readerConfig.discordUrl;community.target='_blank';community.rel='noopener';community.textContent='Join Discord';$('about-scroll').append(community);
  setupRecent();
  }catch(error){window.readerStatus('error','TorReader 3D could not finish starting: '+(error.message||String(error)))}
}
function loadModel(file,limit=120000){
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);window.removeEventListener('reader-loaded',loaded);window.removeEventListener('reader-load-error',failed)};
    const loaded=()=>{cleanup();resolve()};
    const failed=e=>{cleanup();reject(new Error(e.detail))};
    const timer=limit?setTimeout(()=>{cleanup();reject(new Error('Model loading timed out.'))},limit):0;
    window.addEventListener('reader-loaded',loaded,{once:true});
    window.addEventListener('reader-load-error',failed,{once:true});
    try{window.reader.load(file)}catch(error){cleanup();reject(error)}
  });
}
function run(id) {
 if(id==='open')return window.reader.open();
  if(id==='select')return window.togglePickTool();
 if(id==='feedback')return openFeedback();
 if(id==='recent')return showRecent();
 if(id==='solid'||id==='wireframe')return window.reader.render(id);
 if(id==='hide'||id==='isolate'){
   if(window.reader.ifc?.action(id))return;
   const count=window.reader.visibility(id);
   if(!count){$('tree-sel').textContent='Select an object in Model tree first.';return}
   window.reader.clearSelection();
   $('tree-sel').textContent=`${id==='hide'?'Hidden':'Isolated'}: ${count} objects`;
  return;
 }
   if(id==='show'){if(window.reader.ifc?.action(id))return;window.reader.visibility('show');$('tree-sel').textContent=`Showing all ${window.psState().entries.filter(e=>e.alive).length} objects`;return}
 click(id);
}
// IndexedDB preserves local File bytes, so recent models really reopen after restart.
const db = new Promise((resolve,reject)=>{const r=indexedDB.open('torreader3d',1);r.onupgradeneeded=()=>{r.result.createObjectStore('recent',{keyPath:'name'})};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
async function store(name, mode, fn){const d=await db;return new Promise((resolve,reject)=>{const tx=d.transaction(name,mode);const r=fn(tx.objectStore(name));tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error)})}
function setupRecent(){document.addEventListener('change',async e=>{if(e.target.type==='file'){for(const f of e.target.files){if(/\.(glb|gltf)$/i.test(f.name)){try{await store('recent','readwrite',s=>s.put({name:f.name,file:f,time:Date.now()}))}catch{window.alert('Could not save recent model: local storage is full.')}}}}},true)}
async function showRecent(){let d=$('recent-dialog');if(!d){d=document.createElement('dialog');d.id='recent-dialog';document.body.append(d)}d.replaceChildren();const h=document.createElement('h2');h.textContent='Open recent';d.append(h);const rows=await store('recent','readonly',s=>s.getAll());for(const r of rows.sort((a,b)=>b.time-a.time).slice(0,10)){const b=document.createElement('button');b.textContent=r.name;b.onclick=()=>{window.reader.load(r.file);d.close()};d.append(b)}if(!rows.length)d.append('No recent models yet.');const close=document.createElement('button');close.textContent='Close';close.onclick=()=>d.close();d.append(close);d.showModal()}
function openExternal(url){if(window.__TAURI_INTERNALS__)return window.__TAURI_INTERNALS__.invoke('plugin:shell|open',{path:url}).catch(()=>window.alert('Could not open your browser. Please try again.'));window.open(url,'_blank','noopener')}
function openFeedback(){openExternal(readerConfig.feedbackUrl)}
document.addEventListener('reader:ready',init,{once:true});
