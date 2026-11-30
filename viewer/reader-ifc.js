import * as T from 'three';
import {mergeGeometries,mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js';
export function installIfc(bridge){
  const $=id=>document.getElementById(id),canvas=$('cv');
  let file=null,root=null,objects=new Map(),parts=new Map(),selected=null,highlight=[],worker=null,propertyWorker=null,generation=0;
  const stats={};window.reader.ifc={stats,objects:()=>[...objects.values()],select,action,active:()=>!!root,hitAt:(x,y)=>identify(bridge.pick({clientX:x,clientY:y})),navigation};
  let navActive=false,navNext=0;
  const projection=new T.Matrix4(),frustum=new T.Frustum(),sphere=new T.Sphere(),point=new T.Vector3();
  function navigation(active,camera,height){
    if(!root || (active && objects.size<=5000 && stats.triangles<=1000000))return;
    if(!active){if(navActive)for(const mesh of root.children)if(mesh.userData.navIndex){mesh.geometry.setIndex(mesh.userData.navIndex);mesh.geometry.setDrawRange(mesh.userData.navRange.start,mesh.userData.navRange.count);delete mesh.userData.navIndex}navActive=false;stats.navHidden=0;return}
    if(navActive&&performance.now()<navNext)return;
    navActive=true;navNext=performance.now()+150;
    camera.updateMatrixWorld();projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);frustum.setFromProjectionMatrix(projection);
    let hidden=0,kept=0;
    const occupied=new Set();
    for(const mesh of root.children){
      if(!mesh.userData.ifcRanges)continue;
      if(!mesh.userData.navIndex){mesh.userData.navIndex=mesh.geometry.index;mesh.userData.navRange={...mesh.geometry.drawRange}}
      if(!mesh.userData.navBuffer)mesh.userData.navBuffer=new T.BufferAttribute(new Uint32Array(mesh.userData.originalIndex.length),1).setUsage(T.DynamicDrawUsage);
      const indices=[],original=mesh.userData.originalIndex;
      for(const part of mesh.userData.ifcRanges){
        if(objects.get(part.id).hidden)continue;
        if(!part.sphere){const box=new T.Box3();for(let i=part.start;i<part.start+part.count;i++)point.fromBufferAttribute(mesh.geometry.attributes.position,original[i]),box.expandByPoint(point);part.sphere=box.getBoundingSphere(new T.Sphere())}
        sphere.copy(part.sphere).applyMatrix4(mesh.matrixWorld);
        point.copy(sphere.center).applyMatrix4(camera.matrixWorldInverse);
        const distance=Math.max(-point.z-sphere.radius,camera.near);
        const pixels=camera.isOrthographicCamera?sphere.radius*height*camera.zoom/(camera.top-camera.bottom):sphere.radius*height/(2*distance*Math.tan(T.MathUtils.degToRad(camera.fov/2)));
        point.copy(sphere.center).project(camera);
        // shortcut: one representative per 12 px cell while moving; full indices return when navigation settles.
        const key=objects.get(part.id).class+'|'+Math.floor(point.x*height/24)+'|'+Math.floor(point.y*height/24);
        if(!frustum.intersectsSphere(sphere)||pixels<1.25||(pixels<18&&occupied.has(key))){hidden++;continue}
        occupied.add(key);kept++;
        for(let i=part.start;i<part.start+part.count;i++)indices.push(original[i]);
      }
      mesh.userData.navBuffer.array.set(indices);mesh.userData.navBuffer.needsUpdate=true;mesh.geometry.setIndex(mesh.userData.navBuffer);mesh.geometry.setDrawRange(0,indices.length);
    }
    Object.assign(stats,{navHidden:hidden,navKept:kept});
  }
  const progress=document.createElement('progress');progress.max=100;progress.hidden=true;progress.style.width='260px';$('overlay').append(progress);
  const workerURL=new URL('./reader-ifc-worker.js',import.meta.url);
  const yieldUI=()=>new Promise(resolve=>setTimeout(resolve,0));
  function reset(){navigation(false);generation++;worker?.terminate();propertyWorker?.terminate();clearHighlight();file=null;root=null;navActive=false;objects.clear();parts.clear();selected=null;delete window.reader.ifc.lastProperties;}
  window.addEventListener('reader-loaded',e=>{if(!/\.ifc$/i.test(e.detail.name))reset()});
  function clearHighlight(){for(const m of highlight){m.removeFromParent();m.geometry.dispose();m.material.dispose()}highlight=[]}
  async function open(input){
    reset();file=input;const token=generation,start=performance.now();Object.assign(stats,{loading:true,propertyReads:0,maxBuildSliceMs:0});progress.hidden=false;progress.value=2;window.readerStatus('loading','Opening IFC…');
    worker=new Worker(workerURL,{type:'module'});
    worker.onerror=e=>fail(e.message);
    const fail=error=>{stats.loading=false;stats.error=error;worker?.terminate();progress.hidden=true;window.readerStatus('error','IFC: '+error);window.dispatchEvent(new CustomEvent('reader-load-error',{detail:error}))};
    worker.onmessage=async ({data:d})=>{
      if(token!==generation)return;
      if(d.action==='error')return fail(d.error);
      if(d.action==='progress'){progress.value=d.percent;return}
      if(d.action!=='geometry')return;
      worker.terminate();worker=null;
      try{
        const received=performance.now();stats.workerAndTransferMs=received-start;stats.transferMs=performance.timeOrigin+received-d.sentAt;
        objects=new Map(d.objects.map(o=>[o.id,o]));root=new T.Group();root.name=input.name;
        const geometry=new Map();
        for(const g of d.geometry){const count=g.vertices.length/6,p=new Float32Array(count*3),n=p.slice();for(let i=0;i<count;i++){p.set(g.vertices.subarray(i*6,i*6+3),i*3);n.set(g.vertices.subarray(i*6+3,i*6+6),i*3)}const b=new T.BufferGeometry();b.setAttribute('position',new T.BufferAttribute(p,3));b.setAttribute('normal',new T.BufferAttribute(n,3));b.setIndex(new T.BufferAttribute(g.index,1));geometry.set(g.id,b);await yieldUI();if(token!==generation)return}
        const palette=cls=>/Wall/.test(cls)?0xd8c6aa:/Slab|Roof/.test(cls)?0xa1afb8:/Door/.test(cls)?0xb77b46:/Window|Plate/.test(cls)?0x78bddd:/Column/.test(cls)?0xb4afb5:0xbfc7ba;
        const batches=new Map();for(const p of d.placements){const transparent=/Window/.test(p.class)||p.color.w<.9,key=p.class+'|'+transparent;if(!batches.has(key))batches.set(key,[]);batches.get(key).push(p)}
        let done=0;
        const chunks=[];for(const placements of batches.values())for(let i=0;i<placements.length;i+=1024)chunks.push({placements:placements.slice(i,i+1024),merge:placements.length>=1000});
        for(const {placements,merge} of chunks){
          const sliceStart=performance.now();
          const first=placements[0],transparent=/Window/.test(first.class)||first.color.w<.9,Material=objects.size>10000?T.MeshBasicMaterial:T.MeshLambertMaterial,mat=new Material({color:palette(first.class),side:T.DoubleSide,transparent,opacity:transparent?.4:1});mat.forceSinglePass=true;
          const repeats=new Map();for(const p of placements){if(!repeats.has(p.geometry))repeats.set(p.geometry,[]);repeats.get(p.geometry).push(p)}
          const singles=[];
          for(const [gid,list]of repeats){
            if(list.length>1&&!merge){const mesh=new T.InstancedMesh(geometry.get(gid),mat,list.length);mesh.userData.ifcIds=list.map(p=>p.id);list.forEach((p,i)=>{mesh.setMatrixAt(i,new T.Matrix4().fromArray(p.matrix));addPart(p.id,{mesh,instance:i,matrix:new T.Matrix4().fromArray(p.matrix)})});mesh.computeBoundingBox();mesh.computeBoundingSphere();root.add(mesh)}
            else {for(const p of list){let g=geometry.get(gid).clone().applyMatrix4(new T.Matrix4().fromArray(p.matrix));if(mat.isMeshBasicMaterial){g.deleteAttribute('normal');const compact=mergeVertices(g);g.dispose();g=compact}singles.push({p,g})}}
          }
          if(singles.length){const mesh=new T.Mesh(mergeGeometries(singles.map(x=>x.g)),mat);let offset=0;mesh.userData.ifcRanges=[];for(const {p,g}of singles){const count=g.index.count,part={mesh,start:offset,count,id:p.id};mesh.userData.ifcRanges.push(part);addPart(p.id,part);offset+=count;g.dispose()}mesh.userData.originalIndex=mesh.geometry.index.array.slice();root.add(mesh)}
          stats.maxBuildSliceMs=Math.max(stats.maxBuildSliceMs,performance.now()-sliceStart);progress.value=85+10*(++done/chunks.length);await yieldUI();if(token!==generation)return;
        }
        const used=new Set(root.children.map(m=>m.geometry));for(const g of geometry.values())if(!used.has(g))g.dispose();
        stats.triangles=root.children.reduce((sum,m)=>sum+(m.geometry.index?.count||0)/3*(m.isInstancedMesh?m.count:1),0);
        stats.buildMs=performance.now()-received;await bridge.prepare(root);if(token!==generation)return;const mountStart=performance.now();root.scale.setScalar(1000);bridge.mount(root,input.name);buildTree();stats.mountAndTreeMs=performance.now()-mountStart;
        progress.value=100;progress.hidden=true;$('overlay').classList.add('hd');
        Object.assign(stats,{loading:false,ms:performance.now()-start,objects:objects.size,batches:root.children.length,closed:d.closed,error:null});bridge.invalidate();
      }catch(e){fail(e.message)}
    };
    worker.postMessage({file:input});
  }
  function addPart(id,part){if(!parts.has(id))parts.set(id,[]);parts.get(id).push(part)}
  function buildTree(){
    $('tree-list').replaceChildren();$('tree-nohier').style.display='none';$('tree-tree-sec').style.display='';$('tree-stacks').replaceChildren();
    const levels=new Map();for(const o of objects.values()){if(!levels.has(o.storeyId))levels.set(o.storeyId,{name:o.storey,elevation:o.storeyElevation,types:new Map()});const types=levels.get(o.storeyId).types;if(!types.has(o.class))types.set(o.class,[]);types.get(o.class).push(o)}
    const ordered=[...levels].sort(([a,x],[b,y])=>(a===0)-(b===0)||(x.elevation??Infinity)-(y.elevation??Infinity)||a-b);
    for(const [id,{name,elevation,types}]of ordered){const level=document.createElement('details');level.dataset.storeyId=id;level.dataset.elevation=elevation??'';level.open=true;const summary=document.createElement('summary');summary.textContent=name;const visibility=document.createElement('input');visibility.type='checkbox';visibility.checked=true;visibility.setAttribute('aria-label','Show '+name);visibility.onclick=e=>e.stopPropagation();visibility.onchange=()=>{navigation(false);for(const o of objects.values())if(o.storeyId===id)o.hidden=!visibility.checked;updateVisibility()};summary.prepend(visibility);level.append(summary);for(const [cls,list]of types){const group=document.createElement('details');group.dataset.storey=name;group.dataset.storeyId=id;group.dataset.class=cls;const s=document.createElement('summary');s.textContent=`${cls} (${list.length})`;group.append(s);group.addEventListener('toggle',()=>{if(group.open&&!group.dataset.loaded){group.dataset.loaded='true';for(const o of list){const b=document.createElement('button');b.className='ifc-object';b.dataset.ifcId=o.id;b.textContent=o.name;b.onclick=()=>select(o.id);group.append(b)}}});level.append(group)}$('tree-list').append(level)}
  }
  async function select(id){
    const o=objects.get(id);if(!o)return;selected=id;delete window.reader.ifc.lastProperties;clearHighlight();
    for(const p of parts.get(id)||[]){let g;if(p.instance!==undefined)g=p.mesh.geometry.clone().applyMatrix4(p.matrix);else{g=p.mesh.geometry.clone();g.setIndex(new T.BufferAttribute(p.mesh.userData.originalIndex.slice(p.start,p.start+p.count),1))}const h=new T.Mesh(g,new T.MeshBasicMaterial({color:0xffc400,transparent:true,opacity:.65,depthTest:false}));h.userData.ifcHighlight=true;h.raycast=()=>{};h.renderOrder=10;root.add(h);highlight.push(h)}
    document.querySelectorAll('.ifc-object[aria-current]').forEach(b=>b.removeAttribute('aria-current'));const group=[...document.querySelectorAll('#tree-list details[data-class]')].find(g=>g.dataset.class===o.class&&Number(g.dataset.storeyId)===o.storeyId);if(group){group.open=true;group.dispatchEvent(new Event('toggle'));group.parentElement.open=true}const button=document.querySelector(`[data-ifc-id="${id}"]`);if(button){button.setAttribute('aria-current','true');button.scrollIntoView({block:'nearest'})}
    $('tree-sel').textContent=`${o.class}: ${o.name}`;renderProperties(o,null);bridge.invalidate();
    propertyWorker?.terminate();propertyWorker=new Worker(workerURL,{type:'module'});stats.propertyReads++;propertyWorker.onerror=e=>{row($('info-panel'),'Error',e.message);propertyWorker?.terminate();propertyWorker=null};propertyWorker.onmessage=({data:d})=>{if(id!==selected)return;if(d.action==='properties'){stats.propertyClosed=d.closed;window.reader.ifc.lastProperties={...o,...d};renderProperties(o,d)}else if(d.action==='error')row($('info-panel'),'Error',d.error);propertyWorker.terminate();propertyWorker=null};propertyWorker.postMessage({action:'properties',file,id});
  }
  function row(parent,label,value){const r=document.createElement('div');r.className='info-row';const a=document.createElement('span'),b=document.createElement('span');a.className='info-label';a.textContent=label;b.className='info-value';b.textContent=String(value??'');r.append(a,b);parent.append(r)}
  function renderProperties(o,d){$('info-panel').replaceChildren();for(const [key,v]of Object.entries({'Name':o.name,'IFC class':o.class,'GlobalId':o.globalId,'Storey':o.storey,'Type':d?.type|| (d?'—':'Loading…')}))row($('info-panel'),key,v);for(const g of d?.groups||[]){const group=document.createElement('details');group.open=true;const s=document.createElement('summary');s.textContent=g.name;group.append(s);for(const p of g.rows)row(group,p.name,`${p.value} ${p.unit}`.trim());$('info-panel').append(group)}}
  function updateVisibility(){clearHighlight();for(const mesh of root.children){if(mesh.isInstancedMesh){mesh.userData.ifcIds.forEach((id,i)=>mesh.setMatrixAt(i,objects.get(id).hidden?new T.Matrix4().makeScale(0,0,0):parts.get(id).find(p=>p.mesh===mesh&&p.instance===i).matrix));mesh.instanceMatrix.needsUpdate=true}else if(mesh.userData.ifcRanges){const original=mesh.userData.originalIndex,indices=[];for(const p of mesh.userData.ifcRanges)if(!objects.get(p.id).hidden)for(let i=p.start;i<p.start+p.count;i++)indices.push(original[i]);mesh.geometry.setIndex(indices)}}for(const level of document.querySelectorAll('#tree-list > details'))level.querySelector('input').checked=[...objects.values()].filter(o=>o.storeyId===Number(level.dataset.storeyId)).every(o=>!o.hidden);bridge.invalidate()}
  function action(kind){if(!root)return false;navigation(false);if(kind==='show'){for(const o of objects.values())o.hidden=false}else if(selected){for(const o of objects.values())if(kind==='isolate')o.hidden=o.id!==selected;else if(o.id===selected)o.hidden=true}updateVisibility();return true}
  function identify(hit){if(!hit)return;const mesh=hit.object;let id=mesh.userData.ifcIds?.[hit.instanceId];if(id===undefined&&mesh.userData.ifcRanges){const vertex=mesh.geometry.index.getX(hit.faceIndex*3),original=mesh.userData.originalIndex;id=mesh.userData.ifcRanges.find(p=>{for(let i=p.start;i<p.start+p.count;i++)if(original[i]===vertex)return true;return false})?.id}return id}
  let down;canvas.addEventListener('mousedown',e=>{down=[e.clientX,e.clientY]});canvas.addEventListener('click',e=>{if(!root||!down||Math.hypot(e.clientX-down[0],e.clientY-down[1])>5||window.reader.measure.state().mode)return;const id=identify(bridge.pick(e));if(id!==undefined){select(id);window.selectPanel('info')}});
  return {open,reset};
}
