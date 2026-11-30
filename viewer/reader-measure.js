import {MeshBVH, acceleratedRaycast} from './nav3d.js';

// Geometry is indexed once. Pointer picking only visits BVH hits and nearby leaves.
export function installMeasure(api) {
  const {THREE:T,canvas,wrap,scene}=api, V=()=>new T.Vector3();
  const ray=new T.Raycaster(),snapRay=new T.Raycaster();ray.firstHitOnly=snapRay.firstHitOnly=true;
  const cache=new WeakMap(),bvhIndices=new WeakMap(),records=[];
  let modelMeshes=[],mode='',points=[],axis='',locked='',unit='mm',last=null,signature='';
  const overlay=document.createElement('div');overlay.id='measure-overlay';overlay.hidden=true;wrap.append(overlay);
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');overlay.append(svg);
  const cursor=document.getElementById('snap-cursor');
  const controls=document.createElement('div');controls.id='measure-controls';
  controls.innerHTML='<div class="measure-modes"><button data-measure="Distance">Distance</button><button data-measure="Angle">Angle</button><button data-measure="Area">Face area</button></div><label>Axis <select id="measure-axis"><option value="">Free</option><option>X</option><option>Y</option><option>Z</option></select></label><label>Units <select id="measure-unit"><option>mm</option><option>m</option></select></label><button id="measure-csv">Export CSV</button><button id="measure-clear">Clear all</button><p id="measure-help">Vertex □ · Midpoint △ · Edge × · Face ◇ · Arc center ⊙<br>Shift locks nearest axis · Esc cancels</p>';
  document.getElementById('dims-panel').prepend(controls);
  const help=document.getElementById('measure-help');
  const topology=(g,triangles)=>{
    if(!triangles&&cache.get(g)?.index===g.index)return cache.get(g);
    const p=g.attributes.position,idx=g.index,vertices=[],ids=new Map(),vi=[];
    const vertex=i=>{
      if(vi[i]!==undefined)return vi[i];
      const v=V().fromBufferAttribute(p,i),k=v.toArray().map(x=>Math.round(x*1e6)).join(',');
      if(!ids.has(k)){ids.set(k,vertices.length);vertices.push(v)}return vi[i]=ids.get(k);
    };
    const faces=[],edges=new Map();
    const count=(idx?idx.count:p.count)/3;
    for(const t of triangles||Array.from({length:count},(_,i)=>i)){
      const i=t*3,v=[0,1,2].map(j=>vertex(idx?idx.getX(i+j):i+j)),n=V().subVectors(vertices[v[1]],vertices[v[0]]).cross(V().subVectors(vertices[v[2]],vertices[v[0]])).normalize();
      const f={v,n,edges:[],group:-1};faces.push(f);
      for(let j=0;j<3;j++){const a=v[j],b=v[(j+1)%3],key=[Math.min(a,b),Math.max(a,b)].join(':');if(!edges.has(key))edges.set(key,{a,b,faces:[]});const e=edges.get(key);e.faces.push(faces.length-1);f.edges.push(e)}
    }
    const groups=[];
    for(let i=0;i<faces.length;i++)if(faces[i].group<0){
      const group={faces:[],boundary:[],centers:[]},gid=groups.length,queue=[i];groups.push(group);faces[i].group=gid;
      for(let q=0;q<queue.length;q++){const fi=queue[q],f=faces[fi];group.faces.push(fi);for(const e of f.edges)for(const other of e.faces)if(faces[other].group<0&&faces[other].n.dot(f.n)>0.999999){faces[other].group=gid;queue.push(other)}}
    }
    for(const e of edges.values()){e.feature=e.faces.length!==2||faces[e.faces[0]].group!==faces[e.faces[1]].group;if(e.feature)for(const gid of new Set(e.faces.map(i=>faces[i].group)))groups[gid].boundary.push(e)}
    const circumcenter=(a,b,c)=>{const u=V().subVectors(b,a),v=V().subVectors(c,a),n=V().crossVectors(u,v),den=2*n.lengthSq();return den<1e-16?null:a.clone().add(V().crossVectors(v,n).multiplyScalar(u.lengthSq()).add(V().crossVectors(n,u).multiplyScalar(v.lengthSq())).divideScalar(den))};
    // shortcut: infer arcs from ≥5 circular boundary vertices; use CAD metadata for coarser arcs.
    for(const group of groups){
      const neighbors=new Map();for(const e of group.boundary)for(const [a,b]of[[e.a,e.b],[e.b,e.a]]){if(!neighbors.has(a))neighbors.set(a,[]);neighbors.get(a).push(b)}
      for(const [id,adj]of neighbors){if(adj.length!==2)continue;const [left,right]=adj,a=vertices[left],b=vertices[id],c=vertices[right],center=circumcenter(a,b,c);if(!center)continue;
        const radius=center.distanceTo(b),tolerance=Math.max(radius*1e-4,1e-5),outer=[neighbors.get(left)?.find(i=>i!==id),neighbors.get(right)?.find(i=>i!==id)];
        if(outer.some(i=>i===undefined||Math.abs(vertices[i].distanceTo(center)-radius)>tolerance))continue;
        if(!group.centers.some(p=>p.distanceTo(center)<tolerance*4))group.centers.push(center);
      }
    }
    const data={vertices,faces,groups,index:g.index};if(!triangles)cache.set(g,data);return data;
  };
  function refresh(){
    const meshes=api.meshes();if(meshes.length===modelMeshes.length&&meshes.every((m,i)=>m===modelMeshes[i]))return;
    clear();modelMeshes=meshes;
  }
  const matrix=hit=>{const m=hit.object.matrixWorld.clone();if(hit.instanceId!==undefined){const im=new T.Matrix4();hit.object.getMatrixAt(hit.instanceId,im);m.multiply(im)}return m};
  const screen=(p,r=canvas.getBoundingClientRect())=>{const s=p.clone().project(api.camera());return{x:(s.x+1)*r.width/2,y:(1-s.y)*r.height/2,z:s.z}};
  const sphereTest=new T.Sphere(),proxy=new T.Mesh(),instanceMatrix=new T.Matrix4(),viewFrustum=new T.Frustum(),viewProjection=new T.Matrix4();
  // Visibility/history can replace the index without replacing the geometry.
  function ensureBVH(g){if(!g.boundsTree||bvhIndices.get(g)!==g.index){g.boundsTree=new MeshBVH(g,{indirect:true});bvhIndices.set(g,g.index)}}
  function raycast(mesh,hits,ray,maxDistance=Infinity){
    // Clip to camera depth and Section before the BVH looks for its first hit.
    ray.near=0;ray.far=maxDistance;
    for(const plane of [viewFrustum.planes[4],viewFrustum.planes[5],...(mesh.material?.clippingPlanes||[])]){
      const distance=plane.distanceToPoint(ray.ray.origin),direction=plane.normal.dot(ray.ray.direction);
      if(direction===0){if(distance<0)return;continue}
      const at=-distance/direction;
      if(direction>0)ray.near=Math.max(ray.near,at);else ray.far=Math.min(ray.far,at);
      if(ray.near>ray.far)return;
    }
    if(mesh.isInstancedMesh){
      proxy.geometry=mesh.geometry;proxy.material=mesh.material;
      for(let i=0;i<mesh.count;i++){
        mesh.getMatrixAt(i,instanceMatrix);proxy.matrixWorld.multiplyMatrices(mesh.matrixWorld,instanceMatrix);
        sphereTest.copy(mesh.geometry.boundingSphere).applyMatrix4(proxy.matrixWorld);if(!ray.ray.intersectsSphere(sphereTest))continue;
        ensureBVH(mesh.geometry);
        const local=[];acceleratedRaycast.call(proxy,ray,local);for(const hit of local){hit.object=mesh;hit.instanceId=i;hits.push(hit)}
      }
    }else{
      sphereTest.copy(mesh.geometry.boundingSphere).applyMatrix4(mesh.matrixWorld);if(!ray.ray.intersectsSphere(sphereTest))return;
      ensureBVH(mesh.geometry);mesh.raycast=acceleratedRaycast;mesh.raycast(ray,hits);
    }
  }
  function pick(x,y){
    refresh();const r=canvas.getBoundingClientRect(),cam=api.camera();cam.updateMatrixWorld();ray.setFromCamera(new T.Vector2((x-r.left)/r.width*2-1,1-(y-r.top)/r.height*2),cam);
    viewFrustum.setFromProjectionMatrix(viewProjection.multiplyMatrices(cam.projectionMatrix,cam.matrixWorldInverse));
    const hits=[];for(const mesh of modelMeshes){if(!mesh.visible)continue;if(!mesh.geometry.boundingSphere)mesh.geometry.computeBoundingSphere();raycast(mesh,hits,ray)}
    const hit=hits.sort((a,b)=>a.distance-b.distance).find(h=>!h.object.material?.clippingPlanes?.some(p=>p.distanceToPoint(h.point)<0));
    if(!hit)return null;
    const m=matrix(hit),inv=m.clone().invert(),local=hit.point.clone().applyMatrix4(inv),px=x-r.left,py=y-r.top,candidates=[];
    const add=(p,type)=>{const world=p.clone().applyMatrix4(m);if(hit.object.material?.clippingPlanes?.some(p=>p.distanceToPoint(world)<0))return;const s=screen(world),d=Math.hypot(s.x-px,s.y-py);if(s.z>=-1&&s.z<=1&&d<=12)candidates.push({point:world,type,d,hit})};
    const scale=new T.Vector3().setFromMatrixScale(m),worldPixel=cam.isOrthographicCamera?(cam.top-cam.bottom)/cam.zoom/r.height:2*cam.position.distanceTo(hit.point)*Math.tan(T.MathUtils.degToRad(cam.fov/2))/r.height;
    const sphere=new T.Sphere(local,worldPixel*20/Math.min(scale.x,scale.y,scale.z)),near=new Set();
    hit.object.geometry.boundsTree.shapecast({intersectsBounds:box=>box.intersectsSphere(sphere),intersectsTriangle:(tri,i)=>{near.add(i);return false}});
    near.add(hit.faceIndex);const data=topology(hit.object.geometry,near),edgeSet=new Set(),vertSet=new Set();
    for(const face of data.faces)for(const e of face.edges)if(e.feature){edgeSet.add(e);vertSet.add(e.a);vertSet.add(e.b)}
    for(const i of vertSet)add(data.vertices[i],'vertex');
    for(const e of edgeSet){const a=data.vertices[e.a],b=data.vertices[e.b];add(a.clone().lerp(b,.5),'midpoint');
      const aw=a.clone().applyMatrix4(m),bw=b.clone().applyMatrix4(m),sa=screen(aw),sb=screen(bw),dx=sb.x-sa.x,dy=sb.y-sa.y,t=Math.max(0,Math.min(1,((px-sa.x)*dx+(py-sa.y)*dy)/(dx*dx+dy*dy||1)));
      // Unproject the screen-space closest point onto the world edge (perspective-correct).
      const edgeRay=new T.Raycaster();edgeRay.setFromCamera(new T.Vector2((sa.x+dx*t)/r.width*2-1,1-(sa.y+dy*t)/r.height*2),cam);const cp=V();edgeRay.ray.distanceSqToSegment(aw,bw,V(),cp);add(cp.applyMatrix4(inv),'edge');
    }
    for(const group of data.groups)for(const center of group.centers)add(center,'center');
    // Coincident projections must prefer the front feature, not vertex storage order.
    const rank={vertex:0,midpoint:1,center:2,edge:3};candidates.sort((a,b)=>Math.abs(a.d-b.d)>1e-6?a.d-b.d:rank[a.type]-rank[b.type]||a.point.distanceToSquared(ray.ray.origin)-b.point.distanceToSquared(ray.ray.origin));
    // A pointer on an edge must still latch onto its nearby end/midpoint.
    let preferred;
    for(const c of [...candidates.filter(c=>c.type==='vertex'&&c.d<=8),...candidates.filter(c=>c.type==='midpoint'&&c.d<=6),...candidates]){
      if(c.occluded)continue;
      // Check the candidate's own sight ray: nearby projections may lie on a hidden face.
      // Inset by a subpixel amount so silhouette edges survive inverse-matrix rounding.
      const probe=c.point.clone().lerp(hit.point,1e-6),s=screen(probe,r);snapRay.setFromCamera(new T.Vector2(s.x/r.width*2-1,1-s.y/r.height*2),cam);
      const distance=snapRay.ray.origin.distanceTo(probe),far=distance-Math.max(1e-5,distance*1e-7),occluders=[];
      for(const mesh of modelMeshes){if(!mesh.visible)continue;raycast(mesh,occluders,snapRay,far);if(occluders.length)break}
      if(!occluders.length){preferred=c;break}
      c.occluded=true;
    }
    return preferred||{point:hit.point.clone(),type:'face',hit,d:0};
  }
  const length=n=>unit==='m'?`${(n/1000).toFixed(3)} m`:`${n.toFixed(1)} mm`;
  const value=r=>r.type==='Angle'?`${r.raw.toFixed(2)}°`:r.type==='Area'?(unit==='m'?`${(r.raw/1e6).toFixed(4)} m²`:`${r.raw.toFixed(1)} mm²`):length(r.raw);
  function line(a,b,color){const o=new T.Line(new T.BufferGeometry().setFromPoints([a,b]),new T.LineBasicMaterial({color,depthTest:false}));o.renderOrder=100;scene.add(o);return o}
  function label(record,p,text,color,kind='main'){const el=document.createElement('div');el.className='measure-label';el.style.borderColor=color;overlay.append(el);const lead=document.createElementNS(svg.namespaceURI,'line');lead.setAttribute('stroke',color);svg.append(lead);record.labels.push({p,el,lead,text,kind})}
  function add(type,raw,ps,hit){
    const r={type,raw,name:`${type} ${records.length+1}`,points:ps.map(p=>p.clone()),objects:[],labels:[]};records.push(r);overlay.hidden=false;
    if(type==='Distance'){
      const [a,b]=ps,px=new T.Vector3(b.x,a.y,a.z),py=new T.Vector3(b.x,b.y,a.z);r.objects.push(line(a,b,'#fff'));
      label(r,a.clone().lerp(b,.5),()=>value(r),'#fff');
      for(const [i,start,end,color]of[[0,a,px,'#ff7777'],[1,px,py,'#77ee99'],[2,py,b,'#88bbff']]){r.objects.push(line(start,end,color));const name='XYZ'[i];label(r,start.clone().lerp(end,.5),()=>`${name} ${length(Math.abs(b.getComponent(i)-a.getComponent(i)))}`,color,name)}
    }else if(type==='Angle'){r.objects.push(line(ps[1],ps[0],'#ffdd77'),line(ps[1],ps[2],'#ffdd77'));label(r,ps[1],()=>value(r),'#ffdd77')}
    else{label(r,ps[0],()=>value(r),'#d8aaff')}
    signature='';panel();api.invalidate();return r;
  }
  function panel(){const list=document.getElementById('dims-list');list.replaceChildren();for(const r of records){const row=document.createElement('div');row.className='measurement-row';const name=document.createElement('input');name.value=r.name;name.setAttribute('aria-label','Measurement name');name.onchange=()=>{r.name=name.value||r.type};const val=document.createElement('strong');val.textContent=value(r);const del=document.createElement('button');del.textContent='×';del.setAttribute('aria-label',`Delete ${r.name}`);del.onclick=()=>{remove(r);panel()};row.append(name,val,del);list.append(row)}}
  function remove(r){for(const o of r.objects){scene.remove(o);o.geometry.dispose();o.material.dispose()}for(const l of r.labels){l.el.remove();l.lead.remove()}records.splice(records.indexOf(r),1);overlay.hidden=!records.length;signature='';api.invalidate()}
  function clear(){for(const r of [...records])remove(r);points=[];panel()}
  function syncButtons(){document.querySelectorAll('[data-measure]').forEach(b=>b.classList.toggle('on',b.dataset.measure===mode));for(const [id,type]of[['btn-dim','Distance'],['btn-area','Area'],['btn-angle','Angle']])document.getElementById(id)?.classList.toggle('on',mode===type)}
  function cancel(){mode='';points=[];locked='';cursor.style.display='none';help.textContent='Measurement cancelled';canvas.style.cursor='grab';syncButtons()}
  function start(next){api.legacyCancel();api.clearSelection();mode=mode===next?'':next;points=[];locked='';canvas.style.cursor=mode?'crosshair':'grab';syncButtons();window.selectPanel('dims');help.textContent=mode?`${mode}: ${mode==='Angle'?'pick start, vertex, end':mode==='Area'?'click a planar face':'pick two points'} · Shift locks axis · Esc cancels`:'Measurement cancelled';cursor.style.display='none'}
  window.toggleDim=()=>start('Distance');window.toggleAreaTool=()=>start('Area');window.toggleAngleTool=()=>start('Angle');window.clearAllDims=clear;
  controls.querySelectorAll('[data-measure]').forEach(b=>b.onclick=()=>start(b.dataset.measure));
  document.getElementById('measure-axis').onchange=e=>{axis=e.target.value;locked=''};
  document.getElementById('measure-unit').onchange=e=>{unit=e.target.value;signature='';panel()};
  document.getElementById('measure-clear').onclick=clear;
  document.getElementById('measure-csv').onclick=()=>{const quote=s=>'"'+String(s).replaceAll('"','""')+'"',csv=['Name,Type,Value,Unit,X_mm,Y_mm,Z_mm',...records.map(r=>[r.name,r.type,r.type==='Angle'?r.raw:(unit==='m'?r.raw/(r.type==='Area'?1e6:1000):r.raw),r.type==='Angle'?'deg':unit+(r.type==='Area'?'²':''),...(r.type==='Distance'?r.points[1].clone().sub(r.points[0]).toArray():[])].map(quote).join(','))].join('\r\n'),url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='torreader-measurements.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
  function constrain(result,shift){if(mode!=='Distance'||!points.length)return result.point;const delta=result.point.clone().sub(points[0]);if(shift&&!locked)locked='XYZ'[[0,1,2].sort((a,b)=>Math.abs(delta.getComponent(b))-Math.abs(delta.getComponent(a)))[0]];if(!shift)locked='';const selected=axis||locked;if(!selected)return result.point;const p=points[0].clone(),i='XYZ'.indexOf(selected);p.setComponent(i,result.point.getComponent(i));return p}
  const symbols={vertex:'□ Vertex',midpoint:'△ Midpoint',edge:'× On edge',face:'◇ On face',center:'⊙ Arc center'};
  let down=null,dragged=false;
  canvas.addEventListener('mousedown',e=>{down=[e.clientX,e.clientY];dragged=false},true);
  canvas.addEventListener('mousemove',e=>{if(down&&e.buttons&&Math.hypot(e.clientX-down[0],e.clientY-down[1])>3)dragged=true},true);
  canvas.addEventListener('mousemove',e=>{if(!mode)return;if(e.buttons){cursor.style.display='none';return}last=pick(e.clientX,e.clientY);if(!last){cursor.style.display='none';return}const p=constrain(last,e.shiftKey),s=screen(p);cursor.style.display='block';cursor.style.left=s.x+'px';cursor.style.top=s.y+'px';cursor.querySelector('.snap-label').textContent=symbols[last.type]+(axis||locked?` · ${axis||locked} locked`:'');cursor.dataset.type=last.type;cursor.querySelector('.snap-ring').dataset.type=last.type;},true);
  canvas.addEventListener('click',e=>{
    if(!mode)return;e.stopImmediatePropagation();if(dragged)return;const result=pick(e.clientX,e.clientY);if(!result)return;last=result;
    const p=constrain(result,e.shiftKey);
    if(mode==='Area'){const h=result.hit,d=topology(h.object.geometry),g=d.groups[d.faces[h.faceIndex].group],m=matrix(h);let area=0;for(const fi of g.faces){const [a,b,c]=d.faces[fi].v.map(i=>d.vertices[i].clone().applyMatrix4(m));area+=V().subVectors(b,a).cross(V().subVectors(c,a)).length()/2}add('Area',area,[p],h);return}
    points.push(p.clone());help.textContent=`${mode}: ${points.length} point(s) picked${axis||locked?' · '+(axis||locked)+' locked':''}`;
    if(mode==='Distance'&&points.length===2){add(mode,points[0].distanceTo(points[1]),points);points=[];locked=''}
    if(mode==='Angle'&&points.length===3){const a=V().subVectors(points[0],points[1]),b=V().subVectors(points[2],points[1]);if(a.lengthSq()&&b.lengthSq())add(mode,T.MathUtils.radToDeg(a.angleTo(b)),points);points=[]}
  },true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape')cancel()},true);
  function layout(){
    if(!records.length)return;
    const cam=api.camera(),bounds=canvas.getBoundingClientRect(),snapBox=cursor.style.display==='none'?null:cursor.querySelector('.snap-label').getBoundingClientRect(),key=[...cam.matrixWorld.elements,...cam.projectionMatrix.elements,bounds.width,bounds.height,unit,records.length,snapBox?.x,snapBox?.y,snapBox?.width].join(',');
    if(key===signature)return;signature=key;
    const placed=snapBox?[{x:snapBox.x-bounds.x-12,y:snapBox.y-bounds.y-28,w:snapBox.width+24,h:snapBox.height+40}]:[];svg.setAttribute('width',bounds.width);svg.setAttribute('height',bounds.height);
    // Read label bounds only when text changes; orbit updates never force layout per label.
    const labels=records.flatMap(r=>r.labels),changed=[];
    for(const l of labels){const text=l.text();if(l.el.textContent!==text){l.el.textContent=text;l.el.hidden=false;changed.push(l)}}
    for(const l of changed){const b=l.el.getBoundingClientRect();l.w=b.width;l.h=b.height}
    for(const l of labels){const p=screen(l.p,bounds),visible=p.z>=-1&&p.z<=1;if(l.el.hidden===visible)l.el.hidden=!visible;l.lead.style.display=visible?'':'none';if(!visible)continue;
      const w=l.w,h=l.h,offset={main:[0,0],X:[-34,-38],Y:[34,38],Z:[40,-38]}[l.kind];
      const free=(x,y)=>!placed.some(b=>x<b.x+b.w+5&&x+w+5>b.x&&y<b.y+b.h+5&&y+h+5>b.y);
      let box;for(let attempt=0;attempt<400;attempt++){const ring=Math.ceil(attempt/12),angle=attempt*Math.PI/6,x=Math.max(4,Math.min(bounds.width-w-4,p.x-w/2+offset[0]+Math.cos(angle)*ring*18)),y=Math.max(4,Math.min(bounds.height-h-4,p.y-h/2+offset[1]+Math.sin(angle)*ring*18));if(free(x,y)){box={x,y,w,h};break}}
      if(!box)for(let y=4;y+h<=bounds.height-4&&!box;y+=h+6)for(let x=4;x+w<=bounds.width-4;x+=8)if(free(x,y)){box={x,y,w,h};break}
      // shortcut: hide overflow when the viewport is full; use the sidebar for unlimited records.
      if(!box){l.el.hidden=true;l.lead.style.display='none';continue}
      placed.push(box);const transform=`translate(${box.x}px,${box.y}px)`,x2=Math.max(box.x,Math.min(box.x+box.w,p.x)),y2=Math.max(box.y,Math.min(box.y+box.h,p.y));if(l.el.style.transform!==transform)l.el.style.transform=transform;if(l.lead.getAttribute('x1')!==String(p.x))l.lead.setAttribute('x1',p.x);if(l.lead.getAttribute('y1')!==String(p.y))l.lead.setAttribute('y1',p.y);if(l.lead.getAttribute('x2')!==String(x2))l.lead.setAttribute('x2',x2);if(l.lead.getAttribute('y2')!==String(y2))l.lead.setAttribute('y2',y2);
    }
  }
  let layoutFrame=0;function tick(){if((layoutFrame++&1)===0)layout();requestAnimationFrame(tick)}requestAnimationFrame(tick);
  setInterval(refresh,500);
  window.reader.measure={pick,screen,records,start,cancel,refresh,state:()=>({mode,pending:points.length,axis:axis||locked,unit,last:last&&{type:last.type,point:last.point.toArray()},bvh:modelMeshes.every(m=>!!m.geometry.boundsTree)}),layout};
}
