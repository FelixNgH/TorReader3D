import * as W from './vendor/web-ifc/web-ifc-api.js';
const value = v => v?.value ?? v ?? '';
let api, model;
function ids(type) { const a=api.GetLineIDsWithType(model,type), out=[];for(let i=0;i<a.size();i++)out.push(a.get(i));return out; }
function line(id, recursive=false) {return api.GetLine(model,id,recursive);}
function relations(type, relating, related) {
  const map=new Map();for(const id of ids(type)){const r=line(id);for(const x of r[related]||[])map.set(x.value,r[relating].value)}return map;
}
self.onmessage=async ({data})=>{
  try {
    api=new W.IfcAPI();api.SetWasmPath(new URL('./vendor/web-ifc/',import.meta.url).href,true);await api.Init();
    // CEO 30/11: IFC 1 GB — web-ifc đọc từng đoạn thẳng từ tệp (không giữ bản sao nguyên tệp trong bộ nhớ)
    const file=data.file,rd=new FileReaderSync(),chunk=(o,n)=>new Uint8Array(rd.readAsArrayBuffer(file.slice(o,Math.min(o+n,file.size))));
    if(!new TextDecoder().decode(chunk(0,256)).includes('ISO-10303-21'))throw Error('Invalid IFC STEP header');
    model=api.OpenModelFromCallback((offset,size)=>chunk(offset,size),{COORDINATE_TO_ORIGIN:true});if(model<0)throw Error('Cannot open IFC');
    if(data.action==='properties') {
      const item=line(data.id), types=await api.properties.getTypeProperties(model,data.id,true), sets=await api.properties.getPropertySets(model,data.id,true);
      for(const t of types)for(const p of t.HasPropertySets||[])sets.push(p);
      const units={};for(const id of ids(W.IFCUNITASSIGNMENT))for(const ref of line(id).Units||[]){const u=line(ref.value,true);units[value(u.UnitType)]=unit(u)}
      function unit(u){if(!u)return '';if(u.Name)return (value(u.Prefix)||'')+' '+value(u.Name);if(u.ConversionFactor)return value(u.Name);return '';}
      const groups=sets.map(s=>({name:value(s.Name),rows:(s.HasProperties||s.Quantities||[]).map(p=>{
        const key=Object.keys(p).find(k=>/Value$/.test(k)),v=p.NominalValue??p[key];
        const kind=/Area/.test(key)?'AREAUNIT':/Volume/.test(key)?'VOLUMEUNIT':/Length|Height|Width|Depth/.test(key)?'LENGTHUNIT':/Weight/.test(key)?'MASSUNIT':'';
        const nominal=v?.name||v?.constructor?.name||'';
        const inferred=/Length/.test(nominal)||/Length|Height|Width|Depth/.test(value(p.Name))?'LENGTHUNIT':/Area/.test(nominal)?'AREAUNIT':/Volume/.test(nominal)?'VOLUMEUNIT':'';
        return {name:value(p.Name),value:value(v),unit:p.Unit?unit(p.Unit):units[kind||inferred]||''};
      })}));
      const result={action:'properties',id:data.id,name:value(item.Name),globalId:value(item.GlobalId),type:types.map(t=>value(t.Name)).join(', '),groups};
      api.CloseModel(model);model=null;self.postMessage({...result,closed:true});
    } else {
      self.postMessage({action:'progress',percent:10});
      const contains=relations(W.IFCRELCONTAINEDINSPATIALSTRUCTURE,'RelatingStructure','RelatedElements');
      const aggregates=relations(W.IFCRELAGGREGATES,'RelatingObject','RelatedObjects');
      const storeys=new Map(ids(W.IFCBUILDINGSTOREY).map(id=>{const s=line(id),e=value(s.Elevation);return [id,{name:value(s.Name)||`Storey #${id}`,elevation:typeof e==='number'&&Number.isFinite(e)?e:null}]}));
      const objects=[], geometries=new Map(), placements=[], names=new Map();
      api.StreamAllMeshes(model,mesh=>{
        const item=line(mesh.expressID),code=item.type;
        if(!names.has(code))names.set(code,api.GetNameFromTypeCode(code));
        let parent=contains.get(mesh.expressID),seen=new Set();while(parent&&!storeys.has(parent)&&!seen.has(parent)){seen.add(parent);parent=aggregates.get(parent)}
        const storey=storeys.get(parent);
        objects.push({id:mesh.expressID,name:value(item.Name)||`#${mesh.expressID}`,class:names.get(code),globalId:value(item.GlobalId),storey:storey?.name||'Unassigned',storeyId:storey?parent:0,storeyElevation:storey?.elevation??null});
        for(let j=0;j<mesh.geometries.size();j++){
          const p=mesh.geometries.get(j),gid=p.geometryExpressID;
          if(!geometries.has(gid)){
            const g=api.GetGeometry(model,gid),v=api.GetVertexArray(g.GetVertexData(),g.GetVertexDataSize()).slice(),index=api.GetIndexArray(g.GetIndexData(),g.GetIndexDataSize()).slice();
            geometries.set(gid,{id:gid,vertices:v,index});g.delete();
          }
          placements.push({id:mesh.expressID,geometry:gid,matrix:p.flatTransformation,color:p.color,class:names.get(code)});
        }
        if(objects.length%100===0)self.postMessage({action:'progress',percent:Math.min(85,15+objects.length/100)});
      });
      api.CloseModel(model);model=null;
      const geometry=[...geometries.values()];self.postMessage({action:'geometry',objects,geometry,placements,closed:true,sentAt:performance.timeOrigin+performance.now()},geometry.flatMap(g=>[g.vertices.buffer,g.index.buffer]));
    }
  } catch(e){self.postMessage({action:'error',error:e.message||String(e)})}
  finally {if(model!=null&&api)api.CloseModel(model);}
};
