const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  file: null, buffer: null, sourceText: '', records: new Map(), typeGroups: new Map(),
  psetsByEntity: new Map(), propertyToPset: new Map(), selectedId: null,
  modified: new Set(), undo: [], redo: [], mode: 'select', wireframe: false,
  hidden: new Set(), isolated: null, measurePoints: [], measureLine: null,
  section: { enabled: false, axis: 'y', percent: 50, flipped: false },
  THREE: null, scene: null, camera: null, renderer: null, controls: null,
  raycaster: null, pointer: null, modelGroup: null, meshesById: new Map(),
  bounds: null, grid: null, axes: null, geometryProcessor: null, animationId: null,
};

const els = {
  canvas: $('#viewport'), fileInput: $('#fileInput'), welcome: $('#welcome'),
  loading: $('#loadingPanel'), progress: $('#progressBar'), loadingTitle: $('#loadingTitle'),
  loadingDetail: $('#loadingDetail'), modelName: $('#modelName'), tree: $('#modelTree'),
  properties: $('#properties'), selectionBadge: $('#selectionBadge'), statusText: $('#statusText'),
  statusDot: $('#statusDot'), selectionStatus: $('#selectionStatus'), entityCount: $('#entityCount'),
  dropZone: $('#dropZone'), sectionPanel: $('#sectionPanel'), measureLabel: $('#measureLabel'),
};

function toast(message, kind = 'info', duration = 3500) {
  const el = document.createElement('div'); el.className = `toast ${kind}`; el.textContent = message;
  $('#toastStack').append(el); setTimeout(() => el.remove(), duration);
}
function setStatus(text, kind = '') { els.statusText.textContent = text; els.statusDot.className = `status-dot ${kind}`; }
function setLoading(show, title = '', detail = '', percent = 5) {
  els.loading.classList.toggle('hidden', !show);
  if (title) els.loadingTitle.textContent = title;
  if (detail) els.loadingDetail.textContent = detail;
  els.progress.style.width = `${Math.max(2, Math.min(100, percent))}%`;
  setStatus(show ? detail : 'Sẵn sàng', show ? 'busy' : '');
}
function enableModelTools(on) {
  ['#exportBtn','#exportGlbBtn','#moveBtn','#rotateBtn','#hideBtn','#isolateBtn'].forEach(s => $(s).disabled = !on);
}
function updateHistoryButtons() { $('#undoBtn').disabled = !state.undo.length; $('#redoBtn').disabled = !state.redo.length; }

// ---------- IFC STEP parser/editor (keeps untouched records byte-for-byte) ----------
function splitArgs(text) {
  const out = []; let start = 0, depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      if (quoted && text[i + 1] === "'") { i++; continue; }
      quoted = !quoted;
    } else if (!quoted) {
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === ',' && depth === 0) { out.push(text.slice(start, i).trim()); start = i + 1; }
    }
  }
  out.push(text.slice(start).trim()); return out;
}
function findRecordEnd(text, openPos) {
  let depth = 0, quoted = false;
  for (let i = openPos; i < text.length; i++) {
    const c = text[i];
    if (c === "'") { if (quoted && text[i + 1] === "'") { i++; continue; } quoted = !quoted; }
    else if (!quoted) {
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) { let j = i + 1; while (/\s/.test(text[j] || '')) j++; return text[j] === ';' ? j + 1 : i + 1; } }
    }
  }
  return -1;
}
function parseIfcText(text) {
  const records = new Map(), groups = new Map();
  const re = /#(\d+)\s*=\s*([A-Z][A-Z0-9_]*)\s*\(/gi; let m;
  while ((m = re.exec(text))) {
    const id = Number(m[1]), type = m[2].toUpperCase(), open = re.lastIndex - 1;
    const end = findRecordEnd(text, open); if (end < 0) continue;
    const close = text.lastIndexOf(')', end); const argsText = text.slice(open + 1, close);
    const rec = { id, type, args: splitArgs(argsText), start: m.index, end, raw: text.slice(m.index, end) };
    records.set(id, rec); if (!groups.has(type)) groups.set(type, []); groups.get(type).push(id); re.lastIndex = end;
  }
  state.records = records; state.typeGroups = groups; buildPropertyIndex();
}
function refs(token = '') { return [...token.matchAll(/#(\d+)/g)].map(m => Number(m[1])); }
function buildPropertyIndex() {
  state.psetsByEntity = new Map(); state.propertyToPset = new Map();
  for (const rec of state.records.values()) {
    if (rec.type === 'IFCPROPERTYSET') for (const p of refs(rec.args[4])) state.propertyToPset.set(p, rec.id);
  }
  for (const rec of state.records.values()) {
    if (rec.type !== 'IFCRELDEFINESBYPROPERTIES') continue;
    const psetId = refs(rec.args[5])[0]; if (!psetId) continue;
    for (const entityId of refs(rec.args[4])) {
      if (!state.psetsByEntity.has(entityId)) state.psetsByEntity.set(entityId, []);
      state.psetsByEntity.get(entityId).push(psetId);
    }
  }
}
function decodeStep(token = '') {
  if (!token || token === '$' || token === '*') return '';
  const typed = token.match(/^[A-Z][A-Z0-9_]*\((.*)\)$/s); if (typed) token = typed[1];
  if (token.startsWith("'") && token.endsWith("'")) return token.slice(1, -1).replace(/''/g, "'");
  if (token === '.T.') return 'true'; if (token === '.F.') return 'false'; return token;
}
function encodeString(value) { return `'${String(value).replace(/'/g, "''")}'`; }
function encodeLike(oldToken, value) {
  const wrapper = oldToken.match(/^([A-Z][A-Z0-9_]*)\((.*)\)$/s);
  const body = wrapper ? wrapper[2] : oldToken; let encoded;
  if (body === '.T.' || body === '.F.') encoded = /^(true|1|yes|có)$/i.test(value) ? '.T.' : '.F.';
  else if (body.startsWith("'") || Number.isNaN(Number(value)) || value.trim() === '') encoded = value.trim() === '' ? '$' : encodeString(value);
  else encoded = String(Number(value));
  return wrapper ? `${wrapper[1]}(${encoded})` : encoded;
}
function entityLabel(rec) { return decodeStep(rec?.args?.[2]) || decodeStep(rec?.args?.[0]) || `${rec?.type || 'IFC'} #${rec?.id || '?'}`; }
function serializeRecord(rec) { return `#${rec.id}=${rec.type}(${rec.args.join(',')});`; }
function exportIfcText() {
  const changed = [...state.modified].map(id => state.records.get(id)).filter(Boolean).sort((a,b) => a.start - b.start);
  if (!changed.length) return state.sourceText;
  let out = '', cursor = 0;
  for (const rec of changed) { out += state.sourceText.slice(cursor, rec.start) + serializeRecord(rec); cursor = rec.end; }
  return out + state.sourceText.slice(cursor);
}
function changeRecordArg(id, index, value, label) {
  const rec = state.records.get(id); if (!rec || rec.args[index] === value) return;
  const before = [...rec.args]; rec.args[index] = value; const after = [...rec.args]; state.modified.add(id);
  state.undo.push({ kind:'record', id, before, after, label }); state.redo.length = 0; updateHistoryButtons(); renderProperties(state.selectedId);
}
function applyHistory(cmd, direction) {
  if (cmd.kind === 'record') { const rec = state.records.get(cmd.id); rec.args = [...(direction === 'undo' ? cmd.before : cmd.after)]; state.modified.add(cmd.id); }
  if (cmd.kind === 'transform') { for (const obj of state.meshesById.get(cmd.id) || []) applyTransformSnapshot(obj, direction === 'undo' ? cmd.before : cmd.after); }
  renderProperties(state.selectedId); renderTree($('#treeSearch').value); requestRender();
}
function undo() { const c = state.undo.pop(); if (!c) return; applyHistory(c,'undo'); state.redo.push(c); updateHistoryButtons(); toast(`Đã hoàn tác: ${c.label}`); }
function redo() { const c = state.redo.pop(); if (!c) return; applyHistory(c,'redo'); state.undo.push(c); updateHistoryButtons(); toast(`Đã làm lại: ${c.label}`); }

// ---------- Three.js + IFClite geometry ----------
async function initViewer() {
  if (state.renderer) return;
  const THREE = await import('three'); const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  state.THREE = THREE; state.scene = new THREE.Scene(); state.scene.background = new THREE.Color(0xc9d9e1);
  state.camera = new THREE.PerspectiveCamera(48, 1, 0.01, 100000); state.camera.up.set(0,0,1); state.camera.position.set(14,-14,10);
  state.renderer = new THREE.WebGLRenderer({ canvas: els.canvas, antialias:true, alpha:false, preserveDrawingBuffer:true });
  state.renderer.setPixelRatio(Math.min(devicePixelRatio,2)); state.renderer.outputColorSpace = THREE.SRGBColorSpace;
  state.renderer.shadowMap.enabled = true; state.renderer.localClippingEnabled = true;
  state.controls = new OrbitControls(state.camera, els.canvas); state.controls.enableDamping = true; state.controls.dampingFactor = .08;
  state.controls.addEventListener('change', requestRender); state.raycaster = new THREE.Raycaster(); state.pointer = new THREE.Vector2();
  state.scene.add(new THREE.HemisphereLight(0xffffff,0x50606a,2.1)); const sun = new THREE.DirectionalLight(0xffffff,2.2); sun.position.set(18,-12,30); state.scene.add(sun);
  state.grid = new THREE.GridHelper(100,100,0x78909c,0xaebcc3); state.grid.rotation.x = Math.PI/2; state.scene.add(state.grid);
  state.axes = new THREE.AxesHelper(4); state.scene.add(state.axes); state.modelGroup = new THREE.Group(); state.modelGroup.name='IFC Model'; state.scene.add(state.modelGroup);
  resizeViewer(); window.addEventListener('resize',resizeViewer); els.canvas.addEventListener('pointerdown',onCanvasPointer);
  animate();
}
function resizeViewer() { if (!state.renderer) return; const r=els.canvas.getBoundingClientRect(); state.renderer.setSize(r.width,r.height,false); state.camera.aspect=r.width/r.height; state.camera.updateProjectionMatrix(); requestRender(); }
function animate() { state.animationId=requestAnimationFrame(animate); if (state.controls?.update()) requestRender(); updateMeasureLabel(); }
function requestRender() { state.renderer?.render(state.scene,state.camera); }
function clearModel() {
  if (!state.modelGroup) return;
  for (const obj of [...state.modelGroup.children]) { obj.geometry?.dispose(); if (Array.isArray(obj.material)) obj.material.forEach(m=>m.dispose()); else obj.material?.dispose(); state.modelGroup.remove(obj); }
  state.meshesById.clear(); state.hidden.clear(); state.isolated=null; state.selectedId=null; state.measurePoints=[]; clearMeasure();
}
async function loadGeometry(buffer) {
  const [{ GeometryProcessor }, initWasmModule] = await Promise.all([
    import('https://cdn.jsdelivr.net/npm/@ifc-lite/geometry@1.33.1/+esm'),
    import('https://cdn.jsdelivr.net/npm/@ifc-lite/wasm@1.33.1/+esm')
  ]);
  const initWasm = initWasmModule.default; const wasmUrl='https://cdn.jsdelivr.net/npm/@ifc-lite/wasm@1.33.1/pkg/ifc-lite_bg.wasm';
  try { await initWasm({ module_or_path: wasmUrl }); } catch (e) { if (!String(e).includes('already initialized')) throw e; }
  const gp = new GeometryProcessor(); await gp.init(); state.geometryProcessor = gp;
  const meshes=[]; let batches=0;
  for await (const event of gp.processAdaptive(new Uint8Array(buffer))) {
    if (event.type === 'batch') { meshes.push(...event.meshes); batches++; addMeshes(event.meshes); els.loadingDetail.textContent=`Đang tạo hình học · ${meshes.length.toLocaleString('vi-VN')} lưới`; els.progress.style.width=`${Math.min(90,25+batches*3)}%`; await new Promise(r=>setTimeout(r,0)); }
  }
  computeBoundsAndFit(); return meshes;
}
function addMeshes(meshes) {
  const THREE=state.THREE;
  for (const m of meshes) {
    if (!m.positions?.length || !m.indices?.length) continue;
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(m.positions,3));
    if (m.normals?.length) g.setAttribute('normal',new THREE.BufferAttribute(m.normals,3)); else g.computeVertexNormals();
    g.setIndex(new THREE.BufferAttribute(m.indices,1)); g.computeBoundingBox();
    const c=m.color||[.72,.75,.77,1]; const mat=new THREE.MeshStandardMaterial({color:new THREE.Color(c[0],c[1],c[2]),roughness:.78,metalness:.03,transparent:c[3]<.99,opacity:c[3],side:THREE.DoubleSide});
    const obj=new THREE.Mesh(g,mat); obj.userData.expressId=Number(m.expressId); obj.userData.baseColor=mat.color.clone(); obj.castShadow=false; obj.receiveShadow=true;
    state.modelGroup.add(obj); if(!state.meshesById.has(obj.userData.expressId)) state.meshesById.set(obj.userData.expressId,[]); state.meshesById.get(obj.userData.expressId).push(obj);
  }
  requestRender();
}
function computeBoundsAndFit() {
  if(!state.THREE||!state.modelGroup) return; const box=new state.THREE.Box3().setFromObject(state.modelGroup); if(box.isEmpty()) return;
  state.bounds=box; fitView(); const size=box.getSize(new state.THREE.Vector3()); const center=box.getCenter(new state.THREE.Vector3());
  state.grid.scale.setScalar(Math.max(size.x,size.y,size.z)/30||1); state.grid.position.z=box.min.z; state.axes.position.set(box.min.x,box.min.y,box.min.z);
  state.controls.target.copy(center); requestRender();
}
function fitView(view='iso') {
  if(!state.bounds||!state.camera) return; const THREE=state.THREE, box=state.bounds, size=box.getSize(new THREE.Vector3()), center=box.getCenter(new THREE.Vector3()); const max=Math.max(size.x,size.y,size.z)||10; let dir;
  if(view==='top') dir=new THREE.Vector3(0,0,1); else if(view==='front') dir=new THREE.Vector3(0,-1,.05); else dir=new THREE.Vector3(1,-1,.72).normalize();
  state.camera.position.copy(center).addScaledVector(dir,max*1.8); state.camera.near=Math.max(max/10000,.001); state.camera.far=max*100; state.camera.updateProjectionMatrix(); state.controls.target.copy(center); state.controls.update(); requestRender();
}
function setSelected(id, source='viewport') {
  if(state.selectedId===id) return; const prev=state.selectedId; state.selectedId=id;
  for(const obj of state.meshesById.get(prev)||[]) { obj.material.emissive?.setHex(0); obj.material.color.copy(obj.userData.baseColor); }
  for(const obj of state.meshesById.get(id)||[]) { obj.material.emissive?.setHex(0x174860); obj.material.emissiveIntensity=.65; }
  $$('.tree-item.selected').forEach(x=>x.classList.remove('selected')); const row=document.querySelector(`.tree-item[data-id="${id}"]`); if(row){row.classList.add('selected'); if(source!=='tree') row.scrollIntoView({block:'nearest'});}
  renderProperties(id); const rec=state.records.get(id); els.selectionBadge.textContent=id?`#${id}`:'Không chọn'; els.selectionStatus.textContent=id?`${rec?.type||'IFC'} · ${entityLabel(rec)}`:'Không có lựa chọn';
  ['#moveBtn','#rotateBtn','#hideBtn','#isolateBtn'].forEach(s=>$(s).disabled=!id); requestRender();
}
function onCanvasPointer(e) {
  if(!state.renderer||!state.meshesById.size) return; const rect=els.canvas.getBoundingClientRect(); state.pointer.set(((e.clientX-rect.left)/rect.width)*2-1,-((e.clientY-rect.top)/rect.height)*2+1); state.raycaster.setFromCamera(state.pointer,state.camera);
  const hits=state.raycaster.intersectObjects(state.modelGroup.children,false).filter(h=>h.object.visible); if(!hits.length){if(state.mode==='select')setSelected(null);return;}
  const hit=hits[0]; if(state.mode==='measure'){addMeasurePoint(hit.point);return;} setSelected(hit.object.userData.expressId);
}
function applyVisibility() {
  for(const [id,objs] of state.meshesById) for(const o of objs) o.visible=!state.hidden.has(id)&&(!state.isolated||state.isolated.has(id)); requestRender();
}
function updateClipping() {
  if(!state.bounds) return; const THREE=state.THREE, axis=state.section.axis, min=state.bounds.min[axis], max=state.bounds.max[axis], pos=min+(max-min)*state.section.percent/100; const normal=new THREE.Vector3(axis==='x'?1:0,axis==='y'?1:0,axis==='z'?1:0); if(state.section.flipped)normal.negate(); const plane=new THREE.Plane(normal,-pos*(state.section.flipped?-1:1));
  for(const objs of state.meshesById.values()) for(const o of objs) o.material.clippingPlanes=state.section.enabled?[plane]:[]; requestRender();
}
function addMeasurePoint(point) { state.measurePoints.push(point.clone()); if(state.measurePoints.length===2){const THREE=state.THREE,g=new THREE.BufferGeometry().setFromPoints(state.measurePoints),m=new THREE.LineBasicMaterial({color:0xff8b18,depthTest:false}),line=new THREE.Line(g,m);line.renderOrder=999;state.scene.add(line);state.measureLine=line;const d=state.measurePoints[0].distanceTo(state.measurePoints[1]);els.measureLabel.textContent=`${d.toFixed(3)} m`;els.measureLabel.classList.remove('hidden');toast(`Khoảng cách: ${d.toFixed(3)} m`);state.measurePoints=[];requestRender();}else toast('Chọn điểm thứ hai để đo.'); }
function clearMeasure(){if(state.measureLine){state.scene.remove(state.measureLine);state.measureLine.geometry.dispose();state.measureLine.material.dispose();state.measureLine=null;}els.measureLabel.classList.add('hidden');}
function updateMeasureLabel(){if(!state.measureLine||!state.camera)return;const p=state.measureLine.geometry.attributes.position;const v=new state.THREE.Vector3((p.getX(0)+p.getX(1))/2,(p.getY(0)+p.getY(1))/2,(p.getZ(0)+p.getZ(1))/2).project(state.camera);const r=els.canvas.getBoundingClientRect();els.measureLabel.style.left=`${(v.x*.5+.5)*r.width}px`;els.measureLabel.style.top=`${(-v.y*.5+.5)*r.height}px`;}

// ---------- UI rendering ----------
function renderTree(filter='') {
  const q=filter.trim().toLowerCase(); const groups=[...state.typeGroups.entries()].filter(([t,ids])=>t.includes(q.toUpperCase())||ids.some(id=>entityLabel(state.records.get(id)).toLowerCase().includes(q))).sort((a,b)=>a[0].localeCompare(b[0]));
  els.tree.className='tree'; els.tree.innerHTML='';
  const frag=document.createDocumentFragment();
  for(const [type,ids0] of groups){const ids=ids0.filter(id=>!q||type.toLowerCase().includes(q)||entityLabel(state.records.get(id)).toLowerCase().includes(q));if(!ids.length)continue;const g=document.createElement('div');g.className='tree-group';const h=document.createElement('div');h.className='tree-group-header';h.innerHTML=`<span class="chevron">▸</span><b>${type.replace(/^IFC/,'Ifc')}</b><span class="tree-count">${ids.length}</span>`;const items=document.createElement('div');items.className='tree-items hidden';
    for(const id of ids.slice(0,500)){const rec=state.records.get(id),row=document.createElement('div');row.className=`tree-item${id===state.selectedId?' selected':''}`;row.dataset.id=id;row.innerHTML=`<i></i><span>${escapeHtml(entityLabel(rec))}</span><small>#${id}</small>`;row.onclick=()=>{setSelected(id,'tree');for(const o of state.meshesById.get(id)||[]){o.geometry.computeBoundingSphere();if(o.geometry.boundingSphere){const c=o.geometry.boundingSphere.center.clone().applyMatrix4(o.matrixWorld);state.controls.target.copy(c);state.controls.update();}}};items.append(row);} h.onclick=()=>{items.classList.toggle('hidden');h.querySelector('.chevron').textContent=items.classList.contains('hidden')?'▸':'▾';};g.append(h,items);frag.append(g);}
  els.tree.append(frag); if(!groups.length)els.tree.innerHTML='<div class="empty-state"><p>Không tìm thấy phần tử phù hợp.</p></div>';
}
function escapeHtml(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function propRow(label,value,{editable=false,id=null,index=null,token=null}={}){const row=document.createElement('div');row.className='prop-row';const l=document.createElement('label');l.textContent=label;if(id&&state.modified.has(id)){const d=document.createElement('span');d.className='changed-dot';d.textContent='●';l.append(d);}const input=document.createElement('input');input.value=value??'';input.readOnly=!editable;if(editable)input.addEventListener('change',()=>changeRecordArg(id,index,token?encodeLike(token,input.value):encodeString(input.value),`Sửa ${label}`));row.append(l,input);return row;}
function propSection(title,rows){const box=document.createElement('section');box.className='prop-section';const h=document.createElement('div');h.className='prop-section-title';h.textContent=title;box.append(h,...rows);return box;}
function renderProperties(id) {
  const rec=state.records.get(id); if(!rec){els.properties.className='properties empty-state';els.properties.innerHTML='<div class="empty-icon">▦</div><p>Chọn một phần tử để xem và sửa thuộc tính.</p>';return;}
  els.properties.className='properties';els.properties.innerHTML='';const head=document.createElement('div');head.className='prop-header';head.innerHTML=`<b>${escapeHtml(rec.type.replace(/^IFC/,'Ifc'))}</b><span>${escapeHtml(entityLabel(rec))} · #${id}</span>`;els.properties.append(head);
  const identity=[propRow('Express ID',String(id)),propRow('GlobalId',decodeStep(rec.args[0])),propRow('Tên',decodeStep(rec.args[2]),{editable:rec.args.length>2,id,index:2,token:rec.args[2]}),propRow('Mô tả',decodeStep(rec.args[3]),{editable:rec.args.length>3,id,index:3,token:rec.args[3]})];els.properties.append(propSection('Dữ liệu định danh',identity));
  for(const psetId of state.psetsByEntity.get(id)||[]){const pset=state.records.get(psetId);if(!pset)continue;const rows=[];for(const pid of refs(pset.args[4])){const p=state.records.get(pid);if(!p)continue;const name=decodeStep(p.args[0])||p.type;const valueIndex=p.type==='IFCPROPERTYSINGLEVALUE'?2:2;rows.push(propRow(name,decodeStep(p.args[valueIndex]),{editable:true,id:pid,index:valueIndex,token:p.args[valueIndex]}));}if(rows.length)els.properties.append(propSection(decodeStep(pset.args[2])||`Pset #${psetId}`,rows));}
  const technical=[propRow('Loại IFC',rec.type),propRow('Số tham số STEP',String(rec.args.length)),propRow('Có hình học',state.meshesById.has(id)?'Có':'Không'),propRow('Đã thay đổi',state.modified.has(id)?'Có':'Không')];els.properties.append(propSection('Kỹ thuật',technical));
}
function showInfo(title,html){$('#infoTitle').textContent=title;$('#infoContent').innerHTML=html;$('#infoDialog').showModal();}
function showStats(){const products=[...state.meshesById.keys()].length,types=state.typeGroups.size,props=(state.typeGroups.get('IFCPROPERTYSINGLEVALUE')||[]).length;showInfo('Thống kê mô hình',`<table class="info-table"><tr><td>Bản ghi IFC</td><td>${state.records.size.toLocaleString('vi-VN')}</td></tr><tr><td>Loại thực thể</td><td>${types}</td></tr><tr><td>Phần tử có hình học</td><td>${products.toLocaleString('vi-VN')}</td></tr><tr><td>Thuộc tính đơn</td><td>${props.toLocaleString('vi-VN')}</td></tr><tr><td>Bản ghi đã sửa</td><td>${state.modified.size}</td></tr></table>`);}
function validateModel(){const issues=[];if(!/ISO-10303-21\s*;/i.test(state.sourceText))issues.push('Thiếu ISO-10303-21;');if(!/FILE_SCHEMA\s*\(/i.test(state.sourceText))issues.push('Thiếu FILE_SCHEMA');if(!/END-ISO-10303-21\s*;/i.test(state.sourceText))issues.push('Thiếu END-ISO-10303-21;');let dangling=0;for(const rec of state.records.values())for(const ref of refs(rec.args.join(',')))if(!state.records.has(ref))dangling++;if(dangling)issues.push(`${dangling} tham chiếu #id không tìm thấy`);showInfo('Kiểm tra IFC',issues.length?`<p>Phát hiện ${issues.length} nhóm vấn đề:</p><ul>${issues.map(x=>`<li>${escapeHtml(x)}</li>`).join('')}</ul><p><small>Đây là kiểm tra cấu trúc nhanh ở phía trình duyệt, không thay thế IDS/MVD validation.</small></p>`:'<p><b>Không phát hiện lỗi cấu trúc cơ bản.</b></p><p>Header, schema marker, footer và các tham chiếu #id đều hợp lệ theo kiểm tra nhanh.</p>');}

// ---------- Load/export ----------
async function openFile(file) {
  if(!file)return;if(!/\.ifc$/i.test(file.name)){toast('Bản này hỗ trợ tệp .ifc STEP. Hãy giải nén .ifczip trước.','warning');return;}
  setLoading(true,'Đang đọc mô hình',file.name,5);els.welcome.classList.add('hidden');clearModel();state.file=file;state.buffer=await file.arrayBuffer();state.sourceText=new TextDecoder('utf-8').decode(state.buffer);state.modified.clear();state.undo=[];state.redo=[];updateHistoryButtons();
  try{parseIfcText(state.sourceText);els.progress.style.width='18%';els.loadingDetail.textContent=`Đã lập chỉ mục ${state.records.size.toLocaleString('vi-VN')} bản ghi IFC`;renderTree();await initViewer();els.progress.style.width='25%';
    try{await loadGeometry(state.buffer);}catch(err){console.error(err);toast('Không tải được hình học từ CDN IFClite; chế độ dữ liệu/thuộc tính vẫn hoạt động.','warning',6500);}
    state.modelName.textContent=file.name;els.entityCount.textContent=`${state.records.size.toLocaleString('vi-VN')} bản ghi`;enableModelTools(true);setLoading(false);setStatus(`Đã mở ${file.name}`);toast(`Đã mở ${file.name}`);renderProperties(null);
  }catch(err){console.error(err);setLoading(false);setStatus('Lỗi mở mô hình','error');toast(`Lỗi: ${err.message}`,'error',7000);els.welcome.classList.remove('hidden');}
}
function download(blob,name){const a=document.createElement('a'),url=URL.createObjectURL(blob);a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportIfc(){if(!state.file)return;const text=exportIfcText();download(new Blob([text],{type:'application/x-step'}),state.file.name.replace(/\.ifc$/i,'_edited.ifc'));toast(`Đã xuất IFC với ${state.modified.size} bản ghi thay đổi.`);}
async function exportGlb(){if(!state.geometryProcessor||!state.buffer){toast('Hình học IFClite chưa sẵn sàng.','warning');return;}try{setLoading(true,'Đang xuất GLB','Đóng gói hình học…',40);const glb=state.geometryProcessor.exportGlb(new Uint8Array(state.buffer),true,new Uint32Array(),new Uint32Array(),'');download(new Blob([new Uint8Array(glb)],{type:'model/gltf-binary'}),state.file.name.replace(/\.ifc$/i,'.glb'));setLoading(false);toast('Đã xuất GLB.');}catch(e){setLoading(false);toast(`Không xuất được GLB: ${e.message}`,'error');}}

// ---------- Commands ----------
function setMode(mode){state.mode=mode;$$('[data-mode]').forEach(x=>x.classList.toggle('active',x.dataset.mode===mode));els.canvas.style.cursor=mode==='measure'?'crosshair':'default';if(mode!=='measure'){state.measurePoints=[];clearMeasure();}toast(mode==='measure'?'Chọn hai điểm trên mô hình để đo.':'Chế độ chọn.');}
function hideSelected(){if(!state.selectedId)return;state.hidden.add(state.selectedId);applyVisibility();toast('Đã ẩn phần tử.');setSelected(null);}
function isolateSelected(){if(!state.selectedId)return;state.isolated=new Set([state.selectedId]);applyVisibility();toast('Đã cô lập phần tử.');}
function resetVisibility(){state.hidden.clear();state.isolated=null;applyVisibility();toast('Đã hiện toàn bộ mô hình.');}
function transformSnapshot(obj){return{p:obj.position.toArray(),r:[obj.rotation.x,obj.rotation.y,obj.rotation.z],s:obj.scale.toArray()};}
function applyTransformSnapshot(obj,s){obj.position.fromArray(s.p);obj.rotation.set(...s.r);obj.scale.fromArray(s.s);obj.updateMatrixWorld();}
function openTransform(kind){if(!state.selectedId)return;$('#transformDialog').dataset.kind=kind;$('#transformTitle').textContent=kind==='move'?'Di chuyển phần tử':'Xoay phần tử';$('#moveFields').classList.toggle('hidden',kind!=='move');$('#rotateFields').classList.toggle('hidden',kind!=='rotate');$('#transformDialog').showModal();}
function applyTransform(){const id=state.selectedId,objs=state.meshesById.get(id)||[];if(!objs.length)return;const before=objs.map(transformSnapshot),fd=new FormData($('#transformForm')),kind=$('#transformDialog').dataset.kind;if(kind==='move'){const x=Number(fd.get('x'))||0,y=Number(fd.get('y'))||0,z=Number(fd.get('z'))||0;objs.forEach(o=>o.position.add(new state.THREE.Vector3(x,y,z)));}else{const a=(Number(fd.get('angle'))||0)*Math.PI/180;objs.forEach(o=>o.rotation.z+=a);}objs.forEach(o=>o.updateMatrixWorld());const after=objs.map(transformSnapshot);state.undo.push({kind:'transform',id,before,after,label:kind==='move'?'Di chuyển':'Xoay'});state.redo.length=0;updateHistoryButtons();state.bounds=new state.THREE.Box3().setFromObject(state.modelGroup);requestRender();toast('Biến đổi hình học chỉ áp dụng trong phiên xem; xuất IFC hiện chỉ ghi thay đổi thuộc tính.','warning',6000);}
// Special handler because transform snapshots are arrays, unlike generic history snapshot.
const oldApplyHistory=applyHistory; applyHistory=function(cmd,direction){if(cmd.kind!=='transform')return oldApplyHistory(cmd,direction);const snaps=direction==='undo'?cmd.before:cmd.after;(state.meshesById.get(cmd.id)||[]).forEach((o,i)=>applyTransformSnapshot(o,snaps[i]));requestRender();};

// ---------- Events ----------
$$('.tab').forEach(tab=>tab.onclick=()=>{$$('.tab').forEach(x=>x.classList.remove('active'));tab.classList.add('active');$$('.ribbon-panel').forEach(p=>p.classList.toggle('hidden',p.dataset.panel!==tab.dataset.tab));});
['#openBtn','#welcomeOpenBtn'].forEach(s=>$(s).onclick=()=>els.fileInput.click());els.fileInput.onchange=e=>openFile(e.target.files[0]);$('#exportBtn').onclick=exportIfc;$('#exportGlbBtn').onclick=exportGlb;$('#undoBtn').onclick=undo;$('#redoBtn').onclick=redo;
$('#fitBtn').onclick=()=>fitView();$('#homeBtn').onclick=()=>fitView('iso');$('#viewCube').onclick=()=>fitView('iso');$('#topBtn').onclick=()=>fitView('top');$('#frontBtn').onclick=()=>fitView('front');
$('#wireBtn').onclick=()=>{state.wireframe=!state.wireframe;for(const objs of state.meshesById.values())for(const o of objs)o.material.wireframe=state.wireframe;$('#wireBtn').classList.toggle('active',state.wireframe);requestRender();};
$('#hideBtn').onclick=hideSelected;$('#isolateBtn').onclick=isolateSelected;$('#resetVisibilityBtn').onclick=resetVisibility;$('#moveBtn').onclick=()=>openTransform('move');$('#rotateBtn').onclick=()=>openTransform('rotate');$('#applyTransformBtn').onclick=applyTransform;
$('#measureBtn').onclick=()=>setMode(state.mode==='measure'?'select':'measure');$('[data-mode="select"]').onclick=()=>setMode('select');$('#statsBtn').onclick=showStats;$('#validateBtn').onclick=validateModel;$('#treeSearch').oninput=e=>renderTree(e.target.value);
$('#sectionBtn').onclick=()=>{state.section.enabled=!state.section.enabled;els.sectionPanel.classList.toggle('hidden',!state.section.enabled);$('#sectionBtn').classList.toggle('active',state.section.enabled);updateClipping();};$('#closeSectionBtn').onclick=()=>{state.section.enabled=false;els.sectionPanel.classList.add('hidden');updateClipping();};$('#sectionAxis').onchange=e=>{state.section.axis=e.target.value;updateClipping();};$('#sectionSlider').oninput=e=>{state.section.percent=Number(e.target.value);updateClipping();};$('#flipSectionBtn').onclick=()=>{state.section.flipped=!state.section.flipped;updateClipping();};
$('#toggleGridBtn').onclick=e=>{state.grid.visible=!state.grid.visible;e.currentTarget.classList.toggle('active',state.grid.visible);requestRender();};$('#toggleAxesBtn').onclick=e=>{state.axes.visible=!state.axes.visible;e.currentTarget.classList.toggle('active',state.axes.visible);requestRender();};
$('#helpBtn').onclick=()=>showInfo('Hướng dẫn nhanh','<p><b>Mở IFC</b> bằng nút Tệp hoặc kéo-thả. Nhấp phần tử trong 3D/cây để chọn.</p><p>Trong tab <b>Sửa đổi</b>: ẩn, cô lập, di chuyển/xoay trực quan. Trong tab <b>Khung nhìn</b>: đổi hướng, khung dây, mặt cắt. Trong tab <b>Phân tích</b>: đo, thống kê, kiểm tra cấu trúc.</p><p>Các trường Tên, Mô tả và property set ở bảng Thuộc tính có thể sửa, hoàn tác/làm lại và được ghi vào tệp <i>_edited.ifc</i>.</p>');
els.dropZone.addEventListener('dragover',e=>{e.preventDefault();els.dropZone.classList.add('dragging');});els.dropZone.addEventListener('dragleave',()=>els.dropZone.classList.remove('dragging'));els.dropZone.addEventListener('drop',e=>{e.preventDefault();els.dropZone.classList.remove('dragging');openFile(e.dataTransfer.files[0]);});
window.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='o'){e.preventDefault();els.fileInput.click();}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();exportIfc();}if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();undo();}if((e.ctrlKey||e.metaKey)&&(e.key.toLowerCase()==='y'||(e.shiftKey&&e.key.toLowerCase()==='z'))){e.preventDefault();redo();}if(e.key==='Escape')setMode('select');});
window.addEventListener('beforeunload',e=>{if(state.modified.size){e.preventDefault();e.returnValue='';}});

initViewer().catch(err=>{console.error(err);setStatus('Không tải được bộ dựng hình','error');toast('Không thể tải Three.js. Hãy chạy bằng HTTP và kiểm tra kết nối internet.','error',8000);});
