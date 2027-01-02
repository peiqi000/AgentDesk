/* 多智能体工作台 · 正式全景（P183：长期要求经账本 记账.py 授权写入）。基于已验收最终前端，原生 JS，无外部依赖、无外链请求。 */
/* P189 嵌入态标记：页面在 iframe 里时给 html 打标，供 CSS 给顶栏右侧预留宿主窗口按钮安全区；独立打开不打标。 */
const EMBEDDED=(()=>{try{return !!(window.parent&&window.parent!==window);}catch(_){return false;}})();
if(EMBEDDED){document.documentElement.classList.add('is-embedded');document.documentElement.dataset.embedded='true';}
const STATUS = {
  active:{label:'进行中',color:'#2F5BEA'},
  achieved:{label:'已达成',color:'#16805C'},
  abandoned:{label:'已放弃',color:'#98A2B0'},
  adjusted:{label:'已调整',color:'#B48A45'}
};
const STATUS_LABEL = {active:'进行中',achieved:'已达成',abandoned:'已放弃',adjusted:'已调整'};
const PAGE_SIZE = 20;
const PREF_KEY = 'dsh-deck:prefs:v1';
const COL_MIN = [48,100,66,84,72,76,40,48];
const UNASSIGNED_GOAL='__unassigned__';
const MOTION_MS=300;
const MOTION_EASE='cubic-bezier(.2,.8,.2,1)';
let DATA = null;
let goalById = new Map();
let tasks = {};
let activeMapAnimations=[], mapMotionTimer=null;
let expansionHome=null;
function readPrefs(){
  try{
    const raw=JSON.parse(localStorage.getItem(PREF_KEY)||'{}');
    return raw && typeof raw==='object' ? raw : {};
  }catch(_){return {};}
}
let prefs=readPrefs();
function savePrefs(patch){
  Object.assign(prefs,patch);
  try{localStorage.setItem(PREF_KEY,JSON.stringify(prefs));}catch(_){}
}
const app = document.getElementById('app');
const stage = document.getElementById('stage');
const world = document.getElementById('world');
const svg = document.getElementById('edges');
const nodesEl = document.getElementById('nodes');
const inspector = document.getElementById('inspector');
const inspBody = document.getElementById('inspectorBody');
const inspEyebrow = document.getElementById('inspEyebrow');
const toastEl = document.getElementById('toast');
const state = {
  view:'map', expanded:[], inspect:null, filter:'all', scale:1, x:0, y:0, colWidths:null,
  stageStatus:'all', stageGoal:'all', stageQ:'',
  reqScope:'all', reqAudience:'all', reqStrength:'all', reqStatus:'all', reqQ:'',
  reqActionError:'',
  debtSev:'all', debtCat:'all', debtGoals:[], debtQ:'',
  decGoals:[], decQ:'', decPage:1, decPages:1, decView:'goal', decDir:'desc', decStart:'', decEnd:'', decDateError:'',
  usageQ:'', usageSort:'cost'
};
const planTreeState={goalKey:null,collapsed:{},drawerOpen:false};
/* P319：用量与费用按需只读取数的前端状态（内存，进入视图或切项目时再请求）。 */
const usageStore={entries:new Map(),inflight:new Map(),seq:0};
const X=[0,302,676,1054], GAP_Y=6, GOAL_H=74, ROOT_W=224, ROOT_H=162, GOAL_W=300;

function esc(value){return String(value??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));}
function shortDate(iso){return (iso||'').slice(5,10).replace('-','.');}
function shortDateTime(iso){return iso?shortDate(iso)+' '+iso.slice(11,16):'';}
function taskStatusLabel(status){
  if(status==='pass')return '已通过';
  if(status==='已发'||status==='进行中')return '进行中';
  if(status==='待验收')return '待验收';
  if(status==='reject')return '打回';
  if(status==='conditional')return '有条件通过';
  if(status==='作废')return '作废';
  return status||'未发';
}
function taskDot(status){return status==='pass'?'pass':status==='reject'?'reject':status==='作废'?'void':'sent';}
function shortWindow(w){return w?w.replace(/^session-/,'').slice(0,8)+'…':'未登记';}
function goalOfTask(t){return goalById.get(t.goal)||DATA.goals.find(g=>g.tasks.includes(t.id));}
function isExpanded(id){return state.expanded.includes(id);}
function mainlineGoal(){return DATA&&DATA.goals.find(g=>g.current)||null;}
function mainlineId(){const g=mainlineGoal();return g?g.id:null;}
function fitOrFocusExpanded(){
  if(!DATA||!DATA.goals.length)return;
  if(state.expanded.length){const id=state.expanded[state.expanded.length-1];focusNodes([id,'detail-'+id],null);}
  else fit();
}
function motionEnabled(){
  return typeof Element!=='undefined' && !!Element.prototype.animate && !(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function trackMapAnimation(el,keyframes,opts={}){
  if(!el||!motionEnabled())return null;
  try{
    const animation=el.animate(keyframes,{duration:MOTION_MS,easing:MOTION_EASE,fill:'none',...opts});
    activeMapAnimations.push(animation); return animation;
  }catch(_){return null;}
}
function motionGhostLayer(){
  let layer=document.getElementById('map-ghost-layer');
  if(!layer){layer=document.createElement('div');layer.id='map-ghost-layer';layer.setAttribute('aria-hidden','true');world.appendChild(layer);}
  return layer;
}
function stopMapAnimations(){
  if(mapMotionTimer){clearTimeout(mapMotionTimer);mapMotionTimer=null;}
  for(const animation of activeMapAnimations){try{animation.cancel();}catch(_){}}
  activeMapAnimations=[];
  const layer=document.getElementById('map-ghost-layer'); if(layer)layer.replaceChildren();
  nodesEl.querySelectorAll('.is-revealing').forEach(el=>el.classList.remove('is-revealing'));
}
function scheduleMapMotionCleanup(){
  if(mapMotionTimer)clearTimeout(mapMotionTimer);
  mapMotionTimer=setTimeout(()=>{
    for(const animation of activeMapAnimations){try{animation.cancel();}catch(_){}}
    activeMapAnimations=[];
    const layer=document.getElementById('map-ghost-layer'); if(layer)layer.replaceChildren();
    nodesEl.querySelectorAll('.is-revealing').forEach(el=>el.classList.remove('is-revealing'));
    mapMotionTimer=null;
  },MOTION_MS+30);
}
let toastTimer=null;
function toast(message){
  toastEl.textContent=message; toastEl.classList.add('show');
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>toastEl.classList.remove('show'),2600);
}
function goalPillHtml(goalId){
  const g=goalById.get(goalId); if(!g) return '<span class="muted-dash">未归属</span>';
  return `<button class="goal-pill" type="button" data-goal-link="${esc(g.id)}" title="${esc(g.id+' '+g.title)}"><b>${esc(g.id)}</b><span>${esc(g.title)}</span></button>`;
}

/* ───────────── 目标地图：重绘、缩放、筛选 ───────────── */
function progressText(g){
  const n=g.tasks.length, c=g.counts||{};
  if(!n){
    const children=DATA.goals.filter(x=>x.parent===g.id).length;
    return children?`${children} 条子线 · 本层无直接环节`:'持续约束 · 无独立环节';
  }
  const parts=[`${n} 个环节`];
  if(g.status==='achieved') parts.push(c['作废']?`${c.pass||0} 通过 · ${c['作废']} 作废`:'全部通过');
  else if(g.status==='abandoned') parts.push('已停在历史线');
  else if(g.status==='adjusted') parts.push(`${c.pass||0} 通过 · ${c['作废']||0} 作废`);
  else if(c['已发']||c['进行中']) parts.push(`${c.pass||0} 通过 · ${(c['已发']||0)+(c['进行中']||0)} 进行中`);
  else if(c['待验收']) parts.push(`${c.pass||0} 通过 · ${c['待验收']} 待验收`);
  else if(g.statusLabel==='常态进行') parts.push('全部通过 · 常态执行');
  else parts.push(`${c.pass||0} 通过`);
  return parts.join(' · ');
}
function rangeText(g){
  const a=shortDate(g.firstTaskTime||g.createdAt), b=shortDate(g.lastTaskTime||g.closedAt||g.createdAt);
  return a&&b ? (a===b?a:`${a} → ${b}`) : '';
}
function panelCols(g){return g.tasks.length>10?2:1;}
function panelWidth(g){return panelCols(g)===2?560:430;}
function panelHeight(g){
  if(!g.tasks.length) return 0;
  const cols=panelCols(g), rows=Math.ceil(g.tasks.length/cols);
  const note=g.removedStrategy?74:0;
  return 24 + 22 + 10 + note + rows*28 + Math.max(0,rows-1)*4;
}
function makeNode(g){
  const children=DATA.goals.filter(x=>x.parent===g.id).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
  const node={...g,type:'goal',children:children.map(makeNode),w:GOAL_W,h:GOAL_H};
  if(isExpanded(g.id) && g.tasks.length){
    node.children.push({type:'detail',id:'detail-'+g.id,goal:g,parent:g.id,children:[],w:panelWidth(g),h:panelHeight(g),status:g.status});
  }
  return node;
}
function makeRoot(){
  const children=DATA.goals.filter(g=>g.parent==='root').sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(makeNode);
  return {type:'root',id:'root',title:DATA.root.title,subtitle:DATA.root.subtitle,status:'active',children,w:ROOT_W,h:ROOT_H};
}
function measure(node,depth){
  node.depth=depth;
  if(!node.children.length){node.subH=node.h;return node.subH;}
  const total=node.children.reduce((sum,c)=>sum+measure(c,depth+1),0)+GAP_Y*(node.children.length-1);
  node.subH=Math.max(node.h,total);
  return node.subH;
}
function place(node,top){
  node.x=X[Math.min(node.depth,3)];
  if(node.children.length){
    const total=node.children.reduce((sum,c)=>sum+c.subH,0)+GAP_Y*(node.children.length-1);
    let cursor=top+(node.subH-total)/2;
    for(const child of node.children){place(child,cursor);cursor+=child.subH+GAP_Y;}
  }
  node.y=top+(node.subH-node.h)/2;
}
function flatten(node,arr=[]){arr.push(node);for(const c of node.children)flatten(c,arr);return arr;}
function edgeD(parent,child){
  const x1=parent.x+parent.w, y1=parent.y+parent.h/2, x2=child.x, y2=child.y+child.h/2;
  const dx=Math.max(36,(x2-x1)*.48);
  return `M ${x1} ${y1} C ${x1+dx} ${y1}, ${x2-dx} ${y2}, ${x2} ${y2}`;
}
function isHot(child){
  const main=mainlineGoal(); if(!main)return false;
  if(child.type==='detail') return child.goal.id===main.id;
  let g=goalById.get(child.id), guard=0;
  while(g&&guard++<20){if(g.id===main.id)return true;g=goalById.get(g.parent);}
  return false;
}
function drawEdges(model){
  const paths=[];
  (function walk(node){
    for(const child of node.children){
      const cls=['edge',child.status||'achieved'];
      if(isHot(child)) cls.push('hot');
      paths.push(`<path class="${cls.join(' ')}" data-target="${esc(child.type==='detail'?child.goal.id:child.id)}" d="${edgeD(node,child)}"/>`);
      walk(child);
    }
  })(model);
  svg.innerHTML=paths.join('');
}
function statusPill(g){return `<span class="pill"><i></i>${esc(g.statusLabel)}</span>`;}
function isInspecting(kind,id){return state.inspect && state.inspect.kind===kind && state.inspect.id===id;}
function goalCardHtml(node){
  const g=node;
  const cls=['goal-card','status-'+g.status];
  if(g.current) cls.push('current');
  if(isInspecting('goal',g.id)) cls.push('selected');
  const expanded=isExpanded(g.id);
  const button=g.tasks.length?`<button class="expand-btn" type="button" data-expand="${esc(g.id)}" aria-expanded="${expanded}" title="${expanded?'收起任务面板':'在目标旁边展开总控拆解与员工环节'}"><span class="chev">▸</span>${expanded?'收起':`展开 ${g.tasks.length}`}</button>`:'';
  return `<div class="${cls.join(' ')}" role="button" tabindex="0" data-goal="${esc(g.id)}" aria-label="${esc(g.id+' '+g.title)}，${esc(g.statusLabel)}${expanded?'，已展开员工环节':''}" style="left:${g.x}px;top:${g.y}px">
    <div class="card-top">${statusPill(g)}<span class="gid">${esc(g.id)}</span>${g.current?'<span class="main-tag">当前主线</span>':''}${button}</div>
    <div class="card-title" title="${esc(g.title)}">${esc(g.title)}</div>
    <div class="card-meta">${esc(rangeText(g))} · ${esc(progressText(g))}</div>
  </div>`;
}
function detailPanelHtml(node){
  const g=node.goal, cols=panelCols(g);
  const note=g.removedStrategy?`<div class="dp-ai-note"><b>${esc(g.removedStrategy.title)}</b><span>${esc(g.removedStrategy.text)}</span></div>`:'';
  const chips=g.tasks.map(sid=>{
    const t=tasks[sid]; if(!t) return '';
    const sel=isInspecting('task',sid)?' selected':'';
    return `<button type="button" class="task-chip${sel}" data-task="${esc(sid)}" title="${esc(sid+' '+t.name+' · '+taskStatusLabel(t.status))}">
      <span class="task-dot ${taskDot(t.status)}"></span><span class="task-id">${esc(sid)}</span><span class="task-name">${esc(t.name)}</span><span class="task-date">${esc(shortDate(t.date))}</span>
    </button>`;
  }).join('');
  return `<div class="detail-panel status-${esc(g.status)}" data-detail-for="${esc(g.id)}" style="left:${node.x}px;top:${node.y}px;width:${node.w}px;height:${node.h}px">
    <div class="dp-head"><span class="dp-kicker">总控拆解 · 员工环节</span><span class="dp-hint">挂在 ${esc(g.id)} 下面</span><span class="dp-count">${cols===2?'双列':'单列'} · ${g.tasks.length} 项</span></div>
    ${note}<div class="dp-grid ${cols===2?'cols-2':''}">${chips}</div>
  </div>`;
}
function rootCardHtml(node){
  const cls=['root-card']; if(isInspecting('root','root')) cls.push('selected');
  if(!DATA.goals.length){
    cls.push('placeholder');
    return `<div class="${cls.join(' ')}" role="button" tabindex="0" data-goal="root" aria-label="${esc(DATA.root.title)}，尚未建立目标树" style="left:${node.x}px;top:${node.y}px">
      <div class="root-kicker">项目根 · 尚未建立目标树</div>
      <div class="root-title">${esc(DATA.root.title)}</div>
      <div class="root-sub">${esc(DATA.root.subtitle)}</div>
      <div class="root-quote">目标只由用户定义，<br>这里不拿环节列表冒充目标。</div>
      <div class="root-foot"><span>GOAL TREE · 暂无</span><span>查看明细 →</span></div>
    </div>`;
  }
  const ultimate=DATA.root.ultimate;
  const quote=ultimate?`<div class="root-quote">“${esc(ultimate.text)}”</div>`:'';
  const foot=ultimate&&ultimate.ref?`<span>USER GOAL · ${esc(ultimate.ref)}</span>`:'<span>CONFIRMED GOALS</span>';
  return `<div class="${cls.join(' ')}" role="button" tabindex="0" data-goal="root" aria-label="${esc(DATA.name)}，项目根" style="left:${node.x}px;top:${node.y}px">
    <div class="root-kicker">项目根 · 用户终极目标</div>
    <div class="root-title">${esc(DATA.root.title)}</div>
    <div class="root-sub">${esc(DATA.root.subtitle)}</div>
    ${quote}
    <div class="root-foot">${foot}<span>← 从这里长出来</span></div>
  </div>`;
}
let layoutNodes=[];
let bounds={minX:0,minY:0,maxX:1000,maxY:800,w:1000,h:800};
function updateMainToggle(){
  const btn=document.getElementById('mainToggle'), main=mainlineGoal();
  const allBtn=document.getElementById('collapseAll');
  allBtn.hidden=!state.expanded.length; allBtn.textContent=state.expanded.length>1?`收起全部展开 (${state.expanded.length})`:'收起全部展开';
  if(!main){btn.hidden=true;return;}
  btn.hidden=false;
  const on=isExpanded(main.id);
  btn.setAttribute('aria-expanded',on?'true':'false');
  btn.classList.toggle('primary',!on); btn.classList.toggle('soft',on);
  document.getElementById('mainToggleLabel').textContent=`${on?'收起':'展开'}当前主线 ${main.id}`;
}
function geometrySnapshot(){
  const snap=new Map();
  for(const n of layoutNodes)snap.set(n.id,{x:n.x,y:n.y,w:n.w,h:n.h,type:n.type,goalId:n.goal?n.goal.id:null});
  return snap;
}
function captureMapAnchor(id){
  const node=layoutNodes.find(n=>n.id===id); if(!node)return null;
  return {id,left:node.x*state.scale+state.x,top:node.y*state.scale+state.y,camera:{x:state.x,y:state.y,scale:state.scale}};
}
function settleMapCamera(anchor,animate){
  if(!anchor||!DATA||!DATA.goals.length)return;
  const node=layoutNodes.find(n=>n.id===anchor.id); if(!node)return;
  const scale=state.scale, vw=stage.clientWidth, vh=stage.clientHeight;
  if(vw<=0||vh<=0)return;
  const margin=12;
  const maxLeft=Math.max(margin,vw-node.w*scale-margin);
  const maxTop=Math.max(margin,vh-node.h*scale-margin);
  const left=Math.min(Math.max(anchor.left,margin),maxLeft);
  const top=Math.min(Math.max(anchor.top,margin),maxTop);
  const nx=left-node.x*scale, ny=top-node.y*scale;
  const moved=Math.abs(nx-anchor.camera.x)>.01||Math.abs(ny-anchor.camera.y)>.01;
  state.x=nx; state.y=ny;
  if(animate&&moved){
    trackMapAnimation(world,[
      {transform:`translate(${anchor.camera.x}px, ${anchor.camera.y}px) scale(${anchor.camera.scale})`},
      {transform:`translate(${nx}px, ${ny}px) scale(${scale})`}
    ]);
  }
  applyView();
}
function cameraForNodes(ids,base=null){
  const ns=ids.map(id=>layoutNodes.find(n=>n.id===id||n.id==='detail-'+id)).filter(Boolean);
  if(!ns.length)return {scale:state.scale,x:state.x,y:state.y};
  const origin=base||{scale:state.scale,x:state.x,y:state.y};
  const minX=Math.min(...ns.map(n=>n.x)), minY=Math.min(...ns.map(n=>n.y));
  const maxX=Math.max(...ns.map(n=>n.x+n.w)), maxY=Math.max(...ns.map(n=>n.y+n.h));
  const w=maxX-minX, h=maxY-minY, vw=stage.clientWidth, vh=stage.clientHeight;
  if(vw<=0||vh<=0||w<=0||h<=0)return {scale:state.scale,x:state.x,y:state.y};
  const padX=40, safeTop=46, safeBottom=68;
  const fit=Math.min((vw-2*padX)/w,(vh-safeTop-safeBottom)/h);
  const scale=Math.max(.35,Math.min(1.02,Math.min(origin.scale,fit)));
  const clampRange=(value,low,high)=>high<low?(low+high)/2:Math.min(Math.max(value,low),high);
  return {
    scale,
    x:clampRange(origin.x,padX-minX*scale,vw-padX-maxX*scale),
    y:clampRange(origin.y,safeTop-minY*scale,vh-safeBottom-maxY*scale)
  };
}
function moveCameraTo(target,animate){
  if(!target)return;
  const from=`translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
  const moved=Math.abs(target.x-state.x)>.01||Math.abs(target.y-state.y)>.01||Math.abs(target.scale-state.scale)>.0001;
  if(!moved)return;
  state.scale=target.scale; state.x=target.x; state.y=target.y;
  const to=`translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
  if(animate)trackMapAnimation(world,[{transform:from},{transform:to}]);
  applyView();
}
function animateMapLayout(oldGeom,oldEdges,oldEdgeEls,oldPanels){
  if(!oldGeom||!motionEnabled())return;
  const layer=motionGhostLayer(), newIds=new Set(layoutNodes.map(n=>n.id));
  const clipOpen='inset(0px 0px 0px 0px round 16px)', clipClosed='inset(0px 0px 100% 0px round 16px)';
  for(const n of layoutNodes){
    const old=oldGeom.get(n.id);
    const el=n.type==='root'?nodesEl.querySelector('[data-goal="root"]'):n.type==='goal'?nodesEl.querySelector(`[data-goal="${n.id}"]`):nodesEl.querySelector(`[data-detail-for="${n.goal?n.goal.id:''}"]`);
    if(!el)continue;
    if(!old){
      if(n.type==='detail'){
        el.classList.add('is-revealing');
        trackMapAnimation(el,[
          {opacity:0,clipPath:clipClosed,transform:'translateY(-8px)'},
          {opacity:1,clipPath:clipOpen,transform:'translateY(0px)'}
        ],{fill:'both'});
      }
      continue;
    }
    const dx=old.x-n.x, dy=old.y-n.y;
    if(Math.abs(dx)+Math.abs(dy)>.05){
      trackMapAnimation(el,[{transform:`translate(${dx}px, ${dy}px)`},{transform:'translate(0px, 0px)'}]);
    }
  }
  for(const [id,old] of oldGeom){
    if(old.type!=='detail'||newIds.has(id))continue;
    const ghost=oldPanels.get(id); if(!ghost)continue;
    ghost.removeAttribute('data-detail-for');
    ghost.querySelectorAll('[data-task],[data-goal-link]').forEach(x=>{x.removeAttribute('data-task');x.removeAttribute('data-goal-link');});
    ghost.style.left=old.x+'px'; ghost.style.top=old.y+'px'; ghost.style.width=old.w+'px'; ghost.style.height=old.h+'px';
    layer.appendChild(ghost);
    trackMapAnimation(ghost,[
      {opacity:1,clipPath:clipOpen,transform:'translateY(0px)'},
      {opacity:0,clipPath:clipClosed,transform:'translateY(-6px)'}
    ],{fill:'both'});
  }
  const newTargets=new Set();
  svg.querySelectorAll('path.edge').forEach(path=>{
    const target=path.dataset.target, nextD=path.getAttribute('d'); newTargets.add(target);
    const prevD=oldEdges.get(target);
    if(prevD&&prevD!==nextD){
      trackMapAnimation(path,[{d:`path("${prevD}")`},{d:`path("${nextD}")`}]);
    }else if(!prevD){
      trackMapAnimation(path,[{opacity:0},{opacity:1}]);
    }
  });
  const removedEdges=[...oldEdgeEls.entries()].filter(([target])=>!newTargets.has(target));
  if(removedEdges.length){
    const ns=svg.namespaceURI;
    const oldSvg=document.createElementNS(ns,'svg');
    oldSvg.setAttribute('width','2400'); oldSvg.setAttribute('height','2400'); oldSvg.setAttribute('aria-hidden','true'); oldSvg.setAttribute('class','motion-edge-layer');
    for(const [,clone] of removedEdges)oldSvg.appendChild(clone);
    layer.appendChild(oldSvg);
    trackMapAnimation(oldSvg,[{opacity:1},{opacity:0}],{fill:'both'});
  }
}
function draw(opts={}){
  stopMapAnimations();
  if(!DATA.goals.length){drawEmptyMap();return;}
  const animate=!!opts.animate&&motionEnabled();
  const oldGeom=animate?geometrySnapshot():null;
  const oldEdges=animate?new Map([...svg.querySelectorAll('path.edge')].map(p=>[p.dataset.target,p.getAttribute('d')])):null;
  const oldEdgeEls=animate?new Map([...svg.querySelectorAll('path.edge')].map(p=>[p.dataset.target,p.cloneNode(true)])):null;
  const oldPanels=animate?new Map([...nodesEl.querySelectorAll('[data-detail-for]')].map(el=>['detail-'+el.dataset.detailFor,el.cloneNode(true)])):null;
  document.getElementById('mapBlank').hidden=true;
  world.style.display=''; document.getElementById('legend').hidden=false;
  document.querySelector('.controls').hidden=false;
  document.querySelector('.canvas-chip').hidden=false;
  document.getElementById('mainToggle').hidden=false;
  const model=makeRoot();
  measure(model,0); place(model,0);
  layoutNodes=flatten(model);
  const sorted=[...layoutNodes].sort((a,b)=>a.type==='detail'?-1:b.type==='detail'?1:0);
  nodesEl.innerHTML=sorted.map(n=>n.type==='root'?rootCardHtml(n):n.type==='detail'?detailPanelHtml(n):goalCardHtml(n)).join('');
  drawEdges(model);
  const maxX=Math.max(...layoutNodes.map(n=>n.x+n.w));
  const maxY=Math.max(...layoutNodes.map(n=>n.y+n.h));
  const minY=Math.min(...layoutNodes.map(n=>n.y));
  bounds={minX:0,minY:0,maxX,maxY,w:maxX,h:maxY};
  applyFilter(); updateMainToggle();
  if(animate)animateMapLayout(oldGeom,oldEdges,oldEdgeEls,oldPanels);
  if(opts.anchor)settleMapCamera(opts.anchor,animate);
  if(activeMapAnimations.length)scheduleMapMotionCleanup();
}
function drawEmptyMap(){
  nodesEl.innerHTML=''; svg.innerHTML=''; world.style.display='none';
  document.getElementById('legend').hidden=true;
  document.querySelector('.controls').hidden=true;
  document.querySelector('.canvas-chip').hidden=true;
  document.getElementById('mainToggle').hidden=true;
  document.getElementById('collapseAll').hidden=true;
  const m=DATA.meta, blank=document.getElementById('mapBlank');
  blank.hidden=false;
  if(DATA.readError){
    document.getElementById('mapBlankTitle').textContent=`「${DATA.name}」读不到本项目`;
    document.getElementById('mapBlankText').textContent=`${DATA.readError}。不展示任何账本内容，也不借用其它项目的数据。`;
    document.getElementById('mapBlankStats').innerHTML='';
    document.getElementById('mapBlankActions').innerHTML='';
    return;
  }
  const treeError=DATA.goalTree&&DATA.goalTree.ok===false;
  const empty=!m.taskCount && !m.requirementCount && !m.openDebtCount && !m.decisionCount;
  document.getElementById('mapBlankTitle').textContent=treeError?`「${DATA.name}」目标树不可用`:(empty?`「${DATA.name}」账本已登记，暂无记录`:`「${DATA.name}」还没有目标树`);
  document.getElementById('mapBlankText').textContent=treeError
    ?`${DATA.goalTree.error||'目标树文件不可用'}。其它账本事实仍可查看，目标保持未归属/未归类。`
    :(empty
      ?'这个项目的账本已经接入，但目前没有环节、长期要求、未清待处理或决策，所以这里没有可展示的进展。'
      :'目标由用户定义，进度从账本自动派生。这个项目还没有经确认的目标树，所以这里不把环节列表自动拼成目标；账本里的真实记录可以直接从下面去看。');
  const items=[['stages','全部环节',m.taskCount],['requirements','长期要求',m.requirementCount],['debts','待处理',m.openDebtCount],['decisions','决策记录',m.decisionCount]];
  document.getElementById('mapBlankStats').innerHTML=items.map(([,label,n])=>`<div class="mb-stat"><b>${n}</b><span>${label}</span></div>`).join('');
  document.getElementById('mapBlankActions').innerHTML=items.filter(([, ,n])=>n>0).map(([view,label,n])=>`<button class="btn soft" type="button" data-jump-view="${view}">查看${label} <span>${n}</span> →</button>`).join('');
}
function applyView(){
  world.style.transform=`translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
  document.getElementById('zoomLabel').textContent=Math.round(state.scale*100)+'%';
}
function fit(){
  stopMapAnimations();
  const vw=stage.clientWidth, vh=stage.clientHeight, padX=38, padTop=36, padBottom=70;
  if(vw<=0||vh<=0) return;
  const sc=Math.max(.35,Math.min(1.06,Math.min((vw-2*padX)/bounds.w,(vh-padTop-padBottom)/bounds.h)));
  state.scale=sc; state.x=(vw-bounds.w*sc)/2-bounds.minX*sc; state.y=padTop+Math.max(0,(vh-padTop-padBottom-bounds.h*sc)/2)-bounds.minY*sc;
  applyView();
}
function focusNodes(ids,targetScale){
  stopMapAnimations();
  const ns=ids.map(id=>layoutNodes.find(n=>n.id===id||n.id==='detail-'+id)).filter(Boolean);
  if(!ns.length){fit();return;}
  const minX=Math.min(...ns.map(n=>n.x)), minY=Math.min(...ns.map(n=>n.y));
  const maxX=Math.max(...ns.map(n=>n.x+n.w)), maxY=Math.max(...ns.map(n=>n.y+n.h));
  const w=maxX-minX, h=maxY-minY;
  const vw=stage.clientWidth, vh=stage.clientHeight, pad=40, safeTop=46, safeBottom=68;
  if(vw<=0||vh<=0) return;
  let sc=targetScale??Math.min((vw-2*pad)/w,(vh-safeTop-safeBottom)/h);
  sc=Math.max(.48,Math.min(1.02,sc));
  state.scale=sc;
  state.x=Math.max(22,(vw-w*sc)/2)-minX*sc;
  state.y=safeTop+Math.max(0,(vh-safeTop-safeBottom-h*sc)/2)-minY*sc;
  applyView();
}
function revealGoal(id){
  const n=layoutNodes.find(x=>x.id===id); if(!n) return;
  if(stage.clientWidth<=0) return;
  const vw=stage.clientWidth;
  const left=n.x*state.scale+state.x, right=(n.x+n.w)*state.scale+state.x;
  const top=n.y*state.scale+state.y, bottom=(n.y+n.h)*state.scale+state.y;
  let dx=0,dy=0;
  if(right>vw-24) dx=vw-24-right;
  if(left+dx<24) dx=24-left;
  if(bottom>stage.clientHeight-72) dy=stage.clientHeight-72-bottom;
  if(top+dy<58) dy=58-top;
  if(dx||dy){state.x+=dx;state.y+=dy;applyView();}
}
function applyFilter(){
  const f=state.filter;
  nodesEl.querySelectorAll('[data-goal]').forEach(el=>{
    const id=el.dataset.goal;
    if(id==='root'){el.classList.toggle('is-dim',f!=='all'&&f!=='active');return;}
    const g=goalById.get(id); el.classList.toggle('is-dim',f!=='all'&&g.status!==f);
  });
  nodesEl.querySelectorAll('[data-detail-for]').forEach(el=>{
    const g=goalById.get(el.dataset.detailFor); el.classList.toggle('is-dim',f!=='all'&&g.status!==f);
  });
  svg.querySelectorAll('.edge').forEach(el=>{
    const g=goalById.get(el.dataset.target); const status=g?g.status:'active';
    el.classList.toggle('dim',f!=='all'&&status!==f);
  });
  document.querySelectorAll('.legend-btn').forEach(b=>b.classList.toggle('on',b.dataset.filter===f));
}
function renderLegend(){
  const counts={active:0,achieved:0,abandoned:0,adjusted:0};
  DATA.goals.forEach(g=>counts[g.status]++);
  const items=[['all','全部',DATA.goals.length,null],['active','进行中',counts.active,'ld-active'],['achieved','已达成',counts.achieved,'ld-achieved'],['abandoned','已放弃',counts.abandoned,'ld-abandoned'],['adjusted','已调整',counts.adjusted,'ld-adjusted']];
  document.getElementById('legend').innerHTML=items.map(([key,label,n,dot],i)=>`${i===1?'<span class="legend-sep"></span>':''}<button type="button" class="legend-btn${key==='all'?' on':''}" data-filter="${key}">${dot?`<span class="legend-dot ${dot}"></span>`:''}<span>${label}</span><span class="legend-n">${n}</span></button>`).join('');
}
function zoomAt(cx,cy,factor){
  stopMapAnimations();
  const next=Math.max(.35,Math.min(2.2,state.scale*factor));
  const wx=(cx-state.x)/state.scale, wy=(cy-state.y)/state.scale;
  state.scale=next;state.x=cx-wx*next;state.y=cy-wy*next;applyView();
}

/* ───────────── 右侧详情：目标 / 环节 / 决策 / 待办 / 要求 ───────────── */
function setInspectorOpen(open){
  app.classList.toggle('inspecting',open);
  inspector.classList.toggle('open',open);inspector.setAttribute('aria-hidden',open?'false':'true');
}
function reqHtml(r){
  const cls=r.status==='生效'?'':r.status==='已被取代'?' replaced':' off';
  return `<div class="req-card" data-related-req="${esc(r.id)}"><div class="req-top"><span class="req-id">${esc(r.id)}</span><span class="req-status${cls}">${esc(r.status)}</span><span class="req-status">${esc(r.strength)}</span></div>${reqShortBlockHtml(r,'related')}${r.note?`<div class="req-hint">${esc(r.note)}</div>`:''}${reqOriginalHtml(r,'related')}</div>`;
}
function cleanDebt(text){return (text||'').replace(/^【[^】]{1,4}】/,'');}
const EVIDENCE_FIELD_LIST=[['发单','发单'],['回执','员工回执'],['验收判定','验收判定']];
function evidenceDisplay(t,field){
  const entry=t&&t.evidence&&typeof t.evidence==='object'?t.evidence[field]:null;
  if(entry&&typeof entry==='object')return entry;
  return field==='验收判定'
    ?{field,registered:false,status:'unwritten',kind:'none',openable:false,text:'未单独成文（未登记）'}
    :{field,registered:false,status:'unregistered',kind:'none',openable:false,text:'未登记'};
}
/* P199：验收凭据只渲染 bundle 带下来的引用；可点文件由服务端按需读取，缺项/不存在/未单独成文都不生成链接。 */
function evidenceRowsHtml(t){
  return EVIDENCE_FIELD_LIST.map(([field,label])=>{
    const e=evidenceDisplay(t,field);
    let value='';
    if(e.openable===true&&e.status==='ready'&&e.kind==='file'){
      const name=e.name||e.ref||'凭据文件';
      value=`<button type="button" class="evidence-link" data-evidence-open="${esc(field)}" title="只读打开 ${esc(e.ref||name)}">${esc(name)}</button><span class="evidence-note">已登记</span>`;
    }else if(e.openable===true&&e.status==='decision'&&e.kind==='decision'){
      const did=e.decisionId||e.name||'';
      value=`<button type="button" class="evidence-link decision" data-evidence-decision="${esc(did)}" title="打开全景内的决策记录 ${esc(did)}">${esc(did)}</button><span class="evidence-note">已登记</span>`;
    }else{
      const muted=e.status==='unregistered'||e.status==='unwritten';
      const text=e.text||(muted?(field==='验收判定'?'未单独成文（未登记）':'未登记'):'登记值不可用');
      value=`<span class="evidence-state ${muted?'evidence-muted':'evidence-warn'}">${esc(text)}</span>`;
    }
    return `<div class="evidence-row" data-evidence-row="${esc(field)}"><span class="evidence-label">${esc(label)}</span><div class="evidence-value">${value}</div></div>`;
  }).join('');
}
let evidenceReadSeq=0;
function closeEvidenceDocument(){
  evidenceReadSeq+=1;
  const dlg=document.getElementById('evidenceDialog');
  if(dlg&&dlg.open)dlg.close();
}
function evidenceInline(text){
  return esc(text)
    .replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
}
/* 只读文档的最小安全排版：先转义再识别标题/列表/引用/代码块/粗体与行内代码，原始 HTML 永远只当文字。 */
function renderEvidenceMarkdown(text){
  const lines=String(text??'').replace(/\r\n?/g,'\n').split('\n');
  let html='',para=[],list='',inCode=false,code=[];
  const flushPara=()=>{if(para.length){html+=`<p>${para.map(evidenceInline).join('<br>')}</p>`;para=[];}};
  const closeList=()=>{if(list){html+=`</${list}>`;list='';}};
  const openList=kind=>{if(list!==kind){closeList();flushPara();list=kind;html+=`<${kind}>`;}};
  for(const line of lines){
    if(/^```/.test(line)){
      flushPara();closeList();
      if(inCode){html+=`<pre><code>${esc(code.join('\n'))}</code></pre>`;code=[];inCode=false;}
      else inCode=true;
      continue;
    }
    if(inCode){code.push(line);continue;}
    const heading=/^(#{1,6})\s+(.*)$/.exec(line);
    if(heading){flushPara();closeList();const n=Math.min(heading[1].length,4)+1;html+=`<h${n}>${evidenceInline(heading[2])}</h${n}>`;continue;}
    const bullet=/^\s*[-*+]\s+(.*)$/.exec(line);
    if(bullet){openList('ul');html+=`<li>${evidenceInline(bullet[1])}</li>`;continue;}
    const numbered=/^\s*\d+[.)]\s+(.*)$/.exec(line);
    if(numbered){openList('ol');html+=`<li>${evidenceInline(numbered[1])}</li>`;continue;}
    const quote=/^>\s?(.*)$/.exec(line);
    if(quote){flushPara();closeList();html+=`<blockquote>${evidenceInline(quote[1])}</blockquote>`;continue;}
    if(line.trim()===''){flushPara();closeList();continue;}
    closeList();para.push(line);
  }
  if(inCode){html+=`<pre><code>${esc(code.join('\n'))}</code></pre>`;}
  flushPara();closeList();
  return html||'<p class="evidence-muted">（文件内容为空）</p>';
}
function renderEvidenceText(text){
  return `<pre class="evidence-plain">${esc(String(text??''))}</pre>`;
}
function evidenceDocRefs(){
  return {
    dialog:document.getElementById('evidenceDialog'),
    title:document.getElementById('evidenceDocTitle'),
    sub:document.getElementById('evidenceDocSub'),
    meta:document.getElementById('evidenceDocMeta'),
    body:document.getElementById('evidenceDocBody'),
  };
}
function openEvidenceDocumentShell(title,sub){
  const d=evidenceDocRefs();if(!d.dialog)return false;
  d.title.textContent=title;d.sub.textContent=sub;d.meta.innerHTML='';d.body.innerHTML='<div class="evidence-loading">正在只读读取凭据…</div>';
  if(!d.dialog.open){if(typeof d.dialog.showModal==='function')d.dialog.showModal();else d.dialog.open=true;}
  return true;
}
function showEvidenceDocumentError(message){
  const d=evidenceDocRefs();d.body.innerHTML=`<div class="evidence-error" role="alert">${esc(message||'凭据读取失败')}</div>`;
}
function showEvidenceDocument(doc){
  const d=evidenceDocRefs();
  const label=EVIDENCE_FIELD_LIST.find(([field])=>field===doc.field);
  const fieldLabel=label?label[1]:doc.field;
  const name=doc.name||doc.ref||'凭据文件';
  d.title.textContent=fieldLabel+' · '+name;
  d.sub.textContent=[doc.id,doc.ref].filter(Boolean).join(' · ');
  const meta=[];
  if(Number.isFinite(doc.fileSize))meta.push(`文件大小 ${doc.fileSize} 字节`);
  if(Number.isFinite(doc.maxBytes))meta.push(`单次最多读取 ${doc.maxBytes} 字节`);
  meta.push('只读打开，不修改文件或账本');
  d.meta.innerHTML=meta.map(item=>`<span>${esc(item)}</span>`).join('');
  const notice=doc.truncated===true
    ?`<div class="evidence-truncated" role="status">文件较大，只显示前 ${esc(doc.bytesRead??doc.maxBytes??'')} 字节（上限 ${esc(doc.maxBytes??'')} 字节）；其余内容未读取。</div>`
    :'';
  const content=doc.format==='markdown'?renderEvidenceMarkdown(doc.content):renderEvidenceText(doc.content);
  d.body.innerHTML=notice+`<article class="evidence-doc-content">${content}</article>`;
  d.body.scrollTop=0;
}
async function openEvidenceDocument(field){
  const taskId=state.inspect&&state.inspect.kind==='task'?state.inspect.id:'';
  const t=tasks[taskId];if(!t)return;
  const ev=evidenceDisplay(t,field);
  if(ev.openable!==true||ev.status!=='ready'||ev.kind!=='file')return;
  const fieldLabel=(EVIDENCE_FIELD_LIST.find(([key])=>key===field)||[field,field])[1];
  if(!openEvidenceDocumentShell(fieldLabel+' · '+(ev.name||'凭据文件'),`${taskId} · ${ev.ref||''}`)){toast('凭据只读抽屉未加载');return;}
  const seq=++evidenceReadSeq;
  const sid=viewerSessionId()||(typeof BUNDLE!=='undefined'&&BUNDLE.viewerSessionId)||'';
  if(!sid){showEvidenceDocumentError('当前页面缺少会话身份，不能读取凭据。请从 DSH 的指挥全景入口打开。');return;}
  const params=new URLSearchParams({view:'panorama',op:'evidence-document',sessionId:sid,project:(DATA&&DATA.rootPath)||DATA.name||'',id:taskId,field});
  let resp=null,body=null;
  try{resp=await fetch('/api/p2-board?'+params.toString(),{method:'GET',cache:'no-store'});}
  catch(err){if(seq===evidenceReadSeq)showEvidenceDocumentError('凭据读取失败：'+((err&&err.message)||String(err)));return;}
  try{body=await resp.json();}catch(_){body=null;}
  if(seq!==evidenceReadSeq)return;
  if(!body||typeof body!=='object'){showEvidenceDocumentError(`凭据读取失败：服务端返回无法解析（HTTP ${resp.status}）`);return;}
  if(!resp.ok||body.ok!==true){showEvidenceDocumentError(body.error||`凭据读取失败（HTTP ${resp.status}）`);return;}
  if(body.kind==='decision'){openEvidenceDecision(body.decisionId);return;}
  showEvidenceDocument(body);
}
function openEvidenceDecision(decisionId){
  const id=String(decisionId||'');
  closeEvidenceDocument();
  if(!id||!DATA.decisions.some(item=>item.id===id)){toast('验收判定引用的决策记录不存在');return;}
  state.inspect={kind:'decision',id};renderInspector();
}
function renderInspector(){
  if(!state.inspect){setInspectorOpen(false);return;}
  setInspectorOpen(true);
  const {kind,id}=state.inspect;
  if(kind==='root'){
    if(!DATA.goals.length){
      inspEyebrow.textContent=DATA.readError?'项目 · 读取失败':'项目根 · 尚未建立目标树';
      const why=DATA.readError||DATA.goalTree?.error||'';
      inspBody.innerHTML=`<div class="insp-title">${esc(DATA.root.title)}</div><p class="insp-note">${esc(DATA.root.subtitle)}。${DATA.readError?'本项目暂时读不到，不展示任何账本内容。':'目标只来自本项目正式确认的目标树；当前不自动生成目标或归属，其它账本事实仍可只读查看。'}</p>${why?`<div class="insp-section"><h3>读取说明</h3><div class="text-block">${esc(why)}</div></div>`:''}${DATA.readError?'':`<div class="insp-section"><h3>账本事实</h3><div class="insp-stats"><div class="insp-stat"><b>${DATA.meta.taskCount}</b><span>员工环节</span></div><div class="insp-stat"><b>${DATA.meta.requirementCount}</b><span>长期要求</span></div><div class="insp-stat"><b>${DATA.meta.openDebtCount}</b><span>未清待处理</span></div><div class="insp-stat"><b>${DATA.meta.decisionCount}</b><span>决策记录</span></div></div></div>`}`;
      return;
    }
    inspEyebrow.textContent='项目根 · 只读导读';
    const m=DATA.meta;
    const main=mainlineGoal();
    const ultimate=DATA.root.ultimate;
    const ultimateHtml=ultimate?`<div class="insp-section"><h3>用户终极目标原话</h3><div class="quote-card"><div class="quote-text">${esc(ultimate.text)}</div>${ultimate.ref||ultimate.time||ultimate.session?`<div class="quote-foot">${[ultimate.ref?`<span class="quote-ref">${esc(ultimate.ref)}</span>`:'',ultimate.time?`<span>${esc(ultimate.time.replace('T',' ').slice(5,16))}</span>`:'',ultimate.session?`<span>会话 ${esc(ultimate.session)}</span>`:'',ultimate.seq!==null&&ultimate.seq!==undefined?`<span>seq ${esc(ultimate.seq)}</span>`:''].filter(Boolean).join('<span class="dot-sep"></span>')}</div>`:''}</div></div>`:'';
    inspBody.innerHTML=`
      <div class="insp-title">${esc(DATA.root.title)}</div>
      <p class="insp-note">${esc(DATA.root.subtitle)}。这张图只把正式确认的目标放在主干上；总控拆解与员工环节只在展开层出现。</p>
      ${ultimateHtml}
      <div class="insp-stats"><div class="insp-stat"><b>${m.goalCount}</b><span>已确认目标</span></div><div class="insp-stat"><b>${m.taskCount}</b><span>员工环节</span></div><div class="insp-stat"><b>${m.openDebtCount} / ${m.requirementCount}</b><span>未清待处理 / 长期要求</span></div><div class="insp-stat"><b>${m.decisionCount}</b><span>决策记录</span></div></div>
      <div class="insp-section"><h3>怎么读这张图</h3><div class="howto"><div class="howto-row"><span class="howto-ico">1</span><div><b>粗主干是已确认目标。</b>编号由父子关系与创建时间派生：G3.1 是 G3 的第一个子目标；内部 id 与 legacyId 保留用于核对。</div></div><div class="howto-row"><span class="howto-ico">2</span><div><b>点「展开」就地看员工环节。</b>可以同时展开多个目标，各自的面板挂在各自目标下面；点「收起全部展开」可一次收起。</div></div><div class="howto-row"><span class="howto-ico">3</span><div><b>灰色虚线是已放弃。</b>历史环节不删除；暖色虚线是已调整，不是失败。</div></div><div class="howto-row"><span class="howto-ico">4</span><div><b>蓝色粗线是当前主线。</b>${main?`当前主线为 ${esc(main.id)}`:'当前没有标记主线'}。</div></div></div></div>
      <div class="insp-section"><h3>怎么用这一页</h3><ul class="note-list"><li>左侧切换目标地图、全部环节、长期要求、待处理、决策记录；右侧始终是同一条详情栏。</li><li>长期要求由本项目总控在本页新增、编辑、停用或启用；保存经账本目录的 记账.py 校验并原子落盘，刷新后从真实账本恢复。</li><li>点「打开员工会话」在 DSH 里切到该员工会话；独立打开全景页时只给明确说明，不假装跳转。</li></ul></div>
      <div class="footnote">${esc(m.disclaimer)}</div>`;
    return;
  }
  if(kind==='goal'){
    const g=goalById.get(id); if(!g){setInspectorOpen(false);return;}
    inspEyebrow.textContent='用户目标 · '+g.id;
    const counts=g.counts||{}, total=g.tasks.length;
    const quotes=(g.quotes||[]).length?(g.quotes||[]).map(q=>{
      const meta=[];
      if(q.ref)meta.push(`<span class="quote-ref">${esc(q.ref)}</span>`);
      if(q.time)meta.push(`<span>${esc(q.time.replace('T',' ').slice(5,16))}</span>`);
      if(q.session)meta.push(`<span>会话 ${esc(q.session)}</span>`);
      if(q.seq!==null&&q.seq!==undefined)meta.push(`<span>seq ${esc(q.seq)}</span>`);
      if(q.excerpt)meta.push('<span>原话摘录</span>');
      return `<div class="quote-card"><div class="quote-text">${esc(q.text)}</div>${meta.length?`<div class="quote-foot">${meta.join('<span class="dot-sep"></span>')}</div>`:''}</div>`;
    }).join(''):'<div class="insp-empty">目标树文件中没有记录这条目标的原话或摘录。</div>';
    const reqBlock=g.reqDetails.length?g.reqDetails.map(reqHtml).join(''):'<div class="insp-empty">这条分支没有单独关联长期要求；它属于历史方向，保留供回看。</div>';
    const removed=g.removedStrategy?`<div class="req-hint" style="margin-top:0;margin-bottom:9px"><b>${esc(g.removedStrategy.title)}</b><br>${esc(g.removedStrategy.text)}</div>`:'';
    const expandAction=total?`<div class="insp-actions"><button class="btn soft" type="button" data-insp-expand="${esc(g.id)}">${isExpanded(g.id)?'收起员工环节':'就地展开员工环节'}</button></div>`:'';
    const pj=g.projection||{};
    const projectionHtml=`<div class="insp-section"><h3>进度投影（来自账本）</h3><div class="insp-stats"><div class="insp-stat"><b>${pj.total||0}</b><span>直接环节</span></div><div class="insp-stat"><b>${pj.passed||0}</b><span>已通过</span></div><div class="insp-stat"><b>${pj.running||0}</b><span>在跑</span></div><div class="insp-stat"><b>${pj.pendingAcceptance||0}</b><span>待验收</span></div><div class="insp-stat"><b>${pj.returned||0}</b><span>有退回</span></div></div><p class="insp-note">${pj.awaitingCompletionRecord?'所有直接环节都已结束，只表示出现可验收信号；目标状态仍是进行中，必须由总控或用户明确记录完成才达成，程序不自动推进。':'进度只是账本的只读投影，不自动把目标标为达成。'}</p></div>`;
    inspBody.innerHTML=`
      <div class="insp-title">${esc(g.title)}</div>
      <div class="insp-meta"><span class="insp-status ${g.status}"><span class="dot"></span>${esc(g.statusLabel)}</span><span class="insp-id">${esc(g.id)}</span><span class="insp-id" data-goal-origin="${esc(g.origin||'user')}" title="目标来源：用户 / 总控拆解">来源：${esc(g.originLabel||'用户')}</span>${g.legacyId?`<span class="insp-id" title="正式目标树保留的旧编号，仅供核对">旧号 ${esc(g.legacyId)}</span>`:''}${g.current?'<span class="insp-id" style="color:#2F5BEA;background:#EEF3FF;border-color:#D9E4FF">当前主线</span>':''}</div>
      ${expandAction}
      <p class="insp-note">${esc(g.statusNote)}</p>
      ${g.acceptance?`<div class="insp-section"><h3>验收口径</h3><div class="text-block">${esc(g.acceptance)}</div></div>`:''}
      ${g.basis?`<div class="insp-section" data-goal-basis><h3>拆解依据</h3><div class="text-block">${esc(g.basis)}</div></div>`:''}
      <div class="insp-section"><h3>你的原话</h3>${quotes}</div>
      ${projectionHtml}
      <div class="insp-section"><h3>总控拆解与进展</h3>${removed}<ul class="note-list">${g.notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul></div>
      <div class="insp-section"><h3>关联长期要求</h3>${reqBlock}</div>
      <div class="insp-section"><h3>员工环节</h3>${total?`<div class="insp-empty">共 ${total} 个环节：${counts.pass||0} 个已通过${counts['已发']?`，${counts['已发']} 个进行中`:''}${counts['作废']?`，${counts['作废']} 个作废`:''}。${isExpanded(g.id)?'已就地展开，点旁边任意环节可看详情。':'点上方「就地展开员工环节」，或切到「全部环节」按目标查看。'}</div>`:'<div class="insp-empty">这一层没有直接员工环节；它由下方子目标、常态执行或持续约束承接。</div>'}</div>
      <div class="footnote">目标、父子关系、状态与原话取自本项目正式确认的目标树文件；关联长期要求取自 要求.json 每条记录的 关联目标（目标稳定内部 id）；编号由结构与创建时间派生，内部标识与 legacyId 用于核对。</div>`;
    return;
  }
  if(kind==='task'){
    const t=tasks[id]; if(!t){setInspectorOpen(false);return;}
    const g=goalOfTask(t);
    inspEyebrow.textContent='员工环节 · '+t.id;
    const st=t.status==='pass'?'achieved':(t.status==='已发'||t.status==='进行中'||t.status==='待验收')?'active':'abandoned';
    inspBody.innerHTML=`
      ${g?`<button type="button" class="back-link" data-back-goal="${esc(g.id)}">← 返回所属目标 ${esc(g.id)}</button>`:''}
      <div class="insp-title" style="font-size:19px">${esc(t.name)}</div>
      <div class="insp-meta"><span class="insp-id">${esc(t.id)}</span><span class="insp-status ${st}"><span class="dot"></span>${esc(taskStatusLabel(t.status))}</span>${t.returns?`<span class="insp-id" style="color:#9A6517;background:#FFF4E2;border-color:#F1D9B8">退回 ${t.returns} 次</span>`:''}</div>
      <div class="insp-actions">${g?`<button class="btn soft" type="button" data-locate-task="${esc(t.id)}">在目标图中定位</button>`:''}<button class="btn" type="button" title="在 DSH 里打开该员工环节的会话窗口（独立打开时只给说明）" data-open-session="${esc(t.id)}" data-session-window="${esc(t.window||'')}">打开员工会话</button></div>
      <div class="task-detail-grid">
        <div class="task-detail-cell"><span>所属目标</span><b>${g?esc(g.id+' · '+g.title):'尚未归属目标'}</b></div>
        <div class="task-detail-cell"><span>账本状态</span><b>${esc(t.status+' · '+taskStatusLabel(t.status))}</b></div>
        <div class="task-detail-cell"><span>开窗日期</span><b>${esc(t.date||'—')}</b></div>
        <div class="task-detail-cell"><span>最近动作</span><b>${esc((t.last||'').replace('T',' ').slice(0,16)||'—')}</b></div>
      </div>
      <div class="insp-section" data-evidence-section><h3>验收凭据</h3><div class="evidence-list">${evidenceRowsHtml(t)}</div><p class="evidence-hint">发单、员工回执与验收判定只认本项目账本里的登记引用；文件在点击后按需只读打开，未登记、文件不存在或未单独成文都不以别的文件顶替。</p></div>
      <div class="insp-section"><h3>负责窗口</h3><div class="insp-empty"><span class="task-win">${esc(t.window||'未登记员工窗口')}</span></div></div>
      <div class="insp-section"><h3>在图上怎么看</h3><ul class="note-list">${g?'<li>环节挂在实现它的用户目标下面；展开该目标即可看到它。</li>':'<li>这个项目尚未建立已确认目标树，环节保持未归属；可在「全部环节」里查看账本事实。</li>'}<li>状态直接取自账本：pass 已通过、已发/进行中表示仍在运行、作废保留历史；没有改写状态。</li>${g?'<li>点「在目标图中定位」会切回地图、展开所属目标；点「打开员工会话」在 DSH 里切到该环节的会话窗口。</li>':'<li>点「打开员工会话」在 DSH 里切到该环节的会话窗口；独立打开全景页时只给说明。</li>'}</ul></div>
      ${taskUsageSectionHtml(t)}
      <div class="footnote">数据来源：${esc(DATA.name)} 账本\\账本.json · ${esc(DATA.meta.project)} · 真实账本只读</div>`;
    return;
  }
  if(kind==='usage-controller'){
    const u=usageProjectModel();
    const c=u&&u.controller?u.controller:null;
    if(!c){setInspectorOpen(false);return;}
    const openId=String(c.id||'');
    const openBtn=openId
      ?`<button class="btn" type="button" data-open-session="usage-controller" data-session-window="${esc(openId)}" title="在 DSH 里打开总控会话">打开总控会话</button>`
      :'<button class="btn" type="button" disabled title="账本未登记总控会话">打开总控会话</button>';
    inspEyebrow.textContent='用量与费用 · 总控会话';
    inspBody.innerHTML=`
      <div class="insp-title" style="font-size:19px">总控会话</div>
      <div class="insp-meta"><span class="insp-id">${esc(openId||'未登记总控会话')}</span><span class="insp-status neutral"><span class="dot"></span>单列统计</span></div>
      <div class="insp-actions">${openBtn}</div>
      <div class="insp-section" data-usage-detail="controller"><h3>用量汇总</h3>${usageGroupSummaryHtml(c)}</div>
      <div class="insp-section" data-usage-sessions="controller"><h3>逐会话明细</h3>${usageSessionsHtml(c)}</div>`;
    return;
  }
  if(kind==='usage-unassigned'){
    const u=usageProjectModel();
    if(!u){setInspectorOpen(false);return;}
    const group=u.unassigned||{};
    inspEyebrow.textContent='用量与费用 · 未挂环节会话';
    inspBody.innerHTML=`
      <div class="insp-title" style="font-size:19px">未挂环节会话</div>
      <div class="insp-meta"><span class="insp-status neutral"><span class="dot"></span>不含总控会话</span></div>
      <div class="insp-section" data-usage-detail="unassigned"><h3>用量汇总</h3>${usageGroupSummaryHtml(group)}</div>
      <div class="insp-section" data-usage-sessions="unassigned"><h3>逐会话明细</h3>${usageSessionsHtml(group)}</div>`;
    return;
  }
  if(kind==='decision'){
    const d=DATA.decisions.find(x=>x.id===id); if(!d){setInspectorOpen(false);return;}
    const linked=Array.isArray(d.relatedGoals)?d.relatedGoals.filter(gid=>goalById.has(gid)):[];
    const primary=d.goal&&goalById.has(d.goal)?d.goal:null;
    const related=linked.filter(gid=>gid!==primary);
    const decTokens=decKeywords();
    const classification=primary
      ?`<div class="tag-row">${goalPillHtml(primary)}</div>${related.length?`<div class="tag-row" style="margin-top:7px"><span class="req-tag may">兼及目标</span>${related.map(gid=>goalPillHtml(gid)).join('')}</div>`:''}`
      :`<div class="tag-row"><span class="req-tag may">${DATA.goals.length?'尚未归类':'尚未建立目标树'}</span></div>`;
    const rule=primary
      ?`主归类取最先提到的员工环节所属目标${Array.isArray(d.goalRefs)&&d.goalRefs.length?`（原文提到 ${esc(d.goalRefs.join('、'))}）`:''}；同一条决策可以兼及多个目标。`
      :(DATA.goals.length?'结论和影响面没有点到可归属于现有目标的员工环节，保持未归类，不强行分配。':'这个项目还没有目标树，决策保持未归类。');
    inspEyebrow.textContent='决策记录 · '+d.id;
    inspBody.innerHTML=`
      <div class="insp-title" style="font-size:20px">${esc(d.id)} · 决策记录</div>
      <div class="insp-meta"><span class="insp-status neutral"><span class="dot"></span>${esc(d.date)}</span><span class="insp-id">批次 ${esc(d.batch||'—')}</span><span class="insp-id">${esc(d.id)}</span></div>
      <div class="insp-section"><h3>目标分类</h3>${classification}<p class="insp-note">${rule}</p></div>
      <div class="insp-section"><h3>完整结论</h3><div class="text-block dec-insp-text">${decRenderRange(String(d.text??''),0,String(d.text??'').length,decTokens,d.id)}</div></div>
      <div class="insp-section"><h3>影响面</h3><div class="text-block impact dec-insp-impact">${d.impact?decRenderRange(String(d.impact),0,String(d.impact).length,decTokens,d.id):'未记录'}</div></div>
      <div class="footnote">取自账本决策记录的结论与影响面；原文原样展示，不改写。目标分类是按明确提到的环节号做的只读查阅辅助，不是账本原字段，不写回账本。</div>`;
    return;
  }
  if(kind==='debt'){
    const d=DATA.debts.find(x=>x.id===id); if(!d){setInspectorOpen(false);return;}
    const cat=d['分类']||'关联待核';
    const classified=(cat==='在途候选'||cat==='历史留存')&&!!d.goal&&goalById.has(d.goal);
    const debtRule=cat==='关联待核'
      ?'关联待核：缺关联目标、关联目标不存在/未确认/状态未知或存在冲突，不归入任何目标，也不按环节或批次兜底归属。'
      :cat==='历史留存'
        ?'历史留存：原目标已终态，保留原目标展示，不清偿、不自动复活。'
        :'在途候选：进行中目标下；可办需同时具备执行授权、前置条件已满足且无冲突。';
    const blockersText=Array.isArray(d.blockers)&&d.blockers.length?` 卡点：${esc(d.blockers.join('、'))}`:'';
    inspEyebrow.textContent='待处理 · '+d.id;
    const cls=d.severity==='中'?'mid':d.severity==='低'?'low':d.severity==='高'?'high':'none';
    const structured=!!(String(d.title||'').trim()||String(d.type||'').trim()||String(d.impact||'').trim()||String(d.nextStep||'').trim()||String(d.detail||'').trim());
    const legacySection=`<div class="insp-section"><h3>问题与细节</h3><div class="text-block">${esc(cleanDebt(d.text))}</div></div>`;
    const structuredSections=[
      d.title?`<div class="insp-section"><h3>标题</h3><div class="text-block">${esc(d.title)}</div></div>`:'',
      (d.impact||d.nextStep)?`<div class="insp-section"><h3>影响与下一步</h3><div class="text-block">${d.impact?`<div><b>影响：</b>${esc(d.impact)}</div>`:''}${d.nextStep?`<div><b>下一步：</b>${esc(d.nextStep)}</div>`:''}</div></div>`:'',
      d.detail?`<div class="insp-section"><h3>细节</h3><details class="debt-insp-detail"><summary>展开细节</summary><div class="text-block">${esc(d.detail)}</div></details></div>`:'',
    ].filter(Boolean).join('');
    inspBody.innerHTML=`
      <div class="insp-title" style="font-size:21px">${esc(d.id)}</div>
      <div class="insp-meta"><span class="insp-status ${cls==='none'?'neutral':'warn'}"><span class="dot"></span>${esc(d.severity)}</span><span class="insp-status abandoned"><span class="dot"></span>${esc(d.status)}</span>${d.type?`<span class="insp-tag">${esc(d.type)}</span>`:''}${d.sourceStage?`<span class="insp-id">来源 ${esc(d.sourceStage)}</span>`:''}<span class="insp-id">批次 ${esc(d.batch||'—')}</span></div>
      <div class="insp-actions">${d.task?`<button class="btn soft" type="button" data-open-task="${esc(d.task)}">查看环节 ${esc(d.task)}</button>`:''}${d.goal?`<button class="btn" type="button" data-goto-goal="${esc(d.goal)}">在目标图中定位</button>`:''}</div>
      <div class="insp-section"><h3>待处理分类</h3><div class="tag-row"><span class="req-tag" data-debt-category="${esc(cat)}">${esc(cat)}</span>${d.actionable===true?'<span class="req-tag" data-debt-actionable="true">可办</span>':''}${classified?goalPillHtml(d.goal):''}</div><p class="insp-note">${debtRule}${blockersText}待处理原文不改写。</p></div>
      ${structured&&structuredSections?structuredSections:legacySection}
      <div class="footnote">这条记录状态为「${esc(d.status)}」。保留它，表示问题还没有被当成已解决。</div>`;
    return;
  }
  if(kind==='requirement'){
    const r=DATA.requirements[id]; if(!r){setInspectorOpen(false);return;}
    inspEyebrow.textContent='长期要求 · '+r.id;
    const info=reqTypeInfo(r), goals=info.linked.map(gid=>goalById.get(gid)).filter(Boolean), linkedTasks=info.tasks;
    const terminal=r.status==='已被取代', autoStopped=r.autoStopped===true, writable=canWriteReqs();
    const toggleLabel=terminal?'已终态':autoStopped?'自动停用':(r.status==='生效'?'停用要求':'重新启用');
    const toggleDisabled=terminal||autoStopped||!writable;
    const toggleTitle=terminal?'已被取代 是历史终态，不能改回其他状态':autoStopped?'因关联对象结束自动停用：普通启用无效；只能凭用户明确指示走恢复入口':(writable?'经账本 记账.py 落盘并立即更新统计、分组与详情':'仅本项目总控会话可以停用或启用要求');
    const canEdit=writable&&!terminal;
    const editLabel=terminal?'查看 · 已终态':(writable?'编辑要求':'查看 · 只读');
    const editAttr=canEdit?`data-req-edit="${esc(r.id)}"`:`data-req-view="${esc(r.id)}"`;
    const flagText=writable?'账本授权写入':'只读 · 仅总控可写';
    const actionErr=state.reqActionError?`<div class="rd-error" role="alert">${esc(state.reqActionError)}</div>`:'';
    const stopInfo=autoStopped?`<div class="insp-section"><h3>自动停用记录</h3><ul class="note-list"><li>停用来源：关联对象结束</li><li>原因：${esc(r.stopReason||'关联对象全部到达终态')}</li><li>关联${info.scope==='task'?'任务':'目标'}：${esc((r.stopObjects&&r.stopObjects.length?r.stopObjects:(info.scope==='task'?linkedTasks:goals.map(g=>g.internalId))).join('、')||'—')}</li><li>触发事件：${esc(r.stopEvent||'—')} · 时间：${esc(r.stopTime||'—')} · 操作者：${esc(r.stopOperator||'—')}</li></ul></div>`:(r.restoreTime?`<div class="insp-section"><h3>最近恢复记录</h3><ul class="note-list"><li>恢复原因：${esc(r.restoreReason||'用户明确指示恢复')} · 时间：${esc(r.restoreTime)} · 操作者：${esc(r.restoreOperator||'—')}</li><li>用户原话：${esc(r.restoreQuote||'—')}（出处：${esc(r.restoreRef||'—')}）</li></ul></div>`:'');
    inspBody.innerHTML=`
      <div class="insp-title" style="font-size:21px">${esc(r.id)} · ${esc(info.strengthLabel)}</div>
      <div class="insp-meta"><span class="insp-status ${r.status==='生效'?'achieved':'abandoned'}"><span class="dot"></span>${esc(r.status)}</span><span class="insp-id">${esc(info.scopeLabel)}</span><span class="insp-id">${esc(info.strength)}</span><span class="insp-id">${esc(r.date||'')}</span></div>
      <div class="insp-actions"><button class="btn soft" type="button" ${editAttr} title="${terminal?'已被取代 是历史终态：只读查看，不能修改':(writable?'编辑要求字段与关联，经账本 记账.py 保存':'仅本项目总控会话可以编辑要求')}">${esc(editLabel)}</button><button class="btn" type="button" data-req-toggle="${esc(r.id)}"${toggleDisabled?' disabled':''} title="${esc(toggleTitle)}">${esc(toggleLabel)}</button>${autoStopped&&writable?`<button class="btn primary" type="button" data-req-restore="${esc(r.id)}" title="凭用户明确指示记录原话与出处后恢复；不改目标完成记录">记录用户指示恢复</button>`:''}<span class="readonly-flag">${esc(flagText)}</span></div>
      ${actionErr}
      <div class="insp-section"><h3>每轮注入用的短规则</h3>${reqShortBlockHtml(r,'detail')}</div>
      <div class="insp-section"><h3>类型</h3><div class="req-type-summary"><span class="req-tag ${reqStrengthClass(info.strength)}">${esc(info.strengthLabel)}</span><span class="req-tag">${esc(info.scopeLabel)}</span><span>${esc((REQ_TYPE_DEFS.find(t=>t.scope===info.scope&&t.strength===info.strength)||{}).hint||'')}</span></div></div>
      <div class="insp-section"><h3>要求原文 · 完整存档（不参与每轮注入）</h3><div class="text-block req-original-detail" data-req-original-detail="${esc(r.id)}">${esc(r.text)}</div></div>
      ${r.note?`<div class="insp-section"><h3>补充说明</h3><div class="text-block">${esc(r.note)}</div></div>`:''}
      <div class="insp-section"><h3>${info.scope==='task'?(r.status==='生效'?'约束哪些任务':'历史关联任务'):(goals.length?(r.status==='生效'?'约束哪些目标':'历史关联目标'):(r.status==='生效'?'适用范围':'历史范围'))}</h3><div class="tag-row">${info.scope==='task'?(linkedTasks.length?linkedTasks.map(taskChipHtml).join(''):'<span class="req-tag may">没有可显示的关联任务</span>'):(goals.length?goals.map(g=>goalPillHtml(g.id)).join(''):'<span class="req-tag may">全局适用，不绑定到某一条目标或任务</span>')}</div></div>
      ${stopInfo}
      <div class="footnote">要求与目标是两种记录：要求约束怎么做，目标说明用户想要什么结果。每条要求显式归属全局、指定目标或指定任务；关联只取自 要求.json 的 适用类型 / 关联目标（目标稳定内部 id）/ 关联环节（账本 P 号），不从目标树 requirementIds 或“用在哪”等文本猜测；保存经账本目录 记账.py 校验并原子落盘，刷新后从真实账本恢复。</div>`;
    return;
  }
  setInspectorOpen(false);
}
function closeInspector(){
  state.inspect=null; setInspectorOpen(false);
  if(state.view==='map') draw();
}
function selectGoal(id){
  stopMapAnimations();
  const anchor=captureMapAnchor(id==='root'?'root':id);
  state.inspect={kind:id==='root'?'root':'goal',id};
  renderInspector(); draw({animate:true,anchor});
}
function toggleExpand(id){
  stopMapAnimations();
  const focusFrom=document.activeElement&&document.activeElement.closest?document.activeElement.closest('[data-expand],[data-insp-expand]'):null;
  const restoreFocus=!!focusFrom&&(focusFrom.dataset.expand===id||focusFrom.dataset.inspExpand===id);
  const was=isExpanded(id);
  if(!was&&!state.expanded.length)expansionHome={scale:state.scale,x:state.x,y:state.y};
  state.expanded=was?state.expanded.filter(x=>x!==id):[...state.expanded,id];
  state.inspect={kind:id==='root'?'root':'goal',id};
  renderInspector(); draw({animate:true});
  if(restoreFocus){
    const nextFocus=nodesEl.querySelector(`[data-expand="${CSS.escape(id)}"]`)||inspBody.querySelector(`[data-insp-expand="${CSS.escape(id)}"]`);
    if(nextFocus)nextFocus.focus({preventScroll:true});
  }
  if(!was){
    moveCameraTo(cameraForNodes([id,'detail-'+id]),true);
  }else if(state.expanded.length){
    const next=state.expanded[state.expanded.length-1];
    moveCameraTo(cameraForNodes([next,'detail-'+next]),true);
  }else{
    const home=expansionHome||{scale:state.scale,x:state.x,y:state.y};
    expansionHome=null; moveCameraTo(cameraForNodes([id],home),true);
  }
  if(activeMapAnimations.length&&!mapMotionTimer)scheduleMapMotionCleanup();
  if(!was&&state.expanded.length>1)toast(`已同时展开 ${state.expanded.length} 个目标；点“适合屏幕”可一次看全。`);
}
function collapseAllExpanded(){
  if(!state.expanded.length)return;
  stopMapAnimations();
  const home=expansionHome||{scale:state.scale,x:state.x,y:state.y};
  expansionHome=null;
  state.expanded=[];
  const fallback=state.inspect&&state.inspect.kind==='goal'&&goalById.has(state.inspect.id)?state.inspect.id:mainlineId();
  draw({animate:true}); moveCameraTo(fallback?cameraForNodes([fallback],home):home,true);
  if(activeMapAnimations.length&&!mapMotionTimer)scheduleMapMotionCleanup();
}
function openTask(id,opts={}){
  const t=tasks[id]; if(!t) return;
  state.inspect={kind:'task',id}; renderInspector();
  if(state.view==='map'){
    nodesEl.querySelectorAll('.task-chip').forEach(el=>el.classList.toggle('selected',el.dataset.task===id));
    const g=goalOfTask(t); if(g) requestAnimationFrame(()=>revealGoal(g.id));
  }
  if(state.view==='stages') renderStages();
}
function locateTask(id){
  const t=tasks[id]; if(!t) return;
  const g=goalOfTask(t); if(!g) return;
  state.view='map'; syncViewChrome(); if(g.tasks.length&&!isExpanded(g.id))state.expanded=[...state.expanded,g.id]; state.inspect={kind:'task',id};
  renderInspector(); draw();
  requestAnimationFrame(()=>{ if(g.tasks.length)focusNodes([g.id,'detail-'+g.id],null); else revealGoal(g.id); });
}

/* ───────────── 导航与各明细视图 ───────────── */
const VIEW_NAMES=['map','stages','requirements','debts','decisions','recap','planTree','usage'];
function syncViewChrome(){
  document.querySelectorAll('.nav-btn').forEach(b=>{const on=b.dataset.nav===state.view;b.classList.toggle('on',on);if(on)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});
  document.querySelectorAll('[data-view-panel]').forEach(p=>p.classList.toggle('active',p.dataset.viewPanel===state.view));
}
function setView(name,opts={}){
  if(!VIEW_NAMES.includes(name)) return;
  closeGoalSelect(false);
  if(name!=='planTree'&&planTreeState.drawerOpen)closePlanTreeDrawer();
  state.view=name;
  if(!opts.keepInspector && state.inspect){state.inspect=null;setInspectorOpen(false);}
  syncViewChrome();
  if(name==='map'){draw();if(!opts.skipSettle)requestAnimationFrame(()=>fitOrFocusExpanded());}
  if(name==='stages'){renderStages();requestAnimationFrame(()=>applyColWidths());}
  if(name==='requirements') renderRequirements();
  if(name==='debts') renderDebts();
  if(name==='decisions') renderDecisions();
  if(name==='recap') renderRecap();
  if(name==='planTree') renderPlanTree();
  if(name==='usage') loadUsage();
}
function renderStages(){
  if(DATA.readError){
    document.getElementById('stageCount').textContent='读不到本项目';
    document.getElementById('stageRows').innerHTML=`<div class="empty-state data-error"><b>读不到环节</b>${esc(DATA.readError)}。不展示任何账本内容。</div>`;
    return;
  }
  const q=state.stageQ.trim().toLowerCase(), f=state.stageStatus, goal=state.stageGoal;
  const rows=Object.values(tasks).filter(t=>{
    if(f==='pass'&&t.status!=='pass')return false;
    if(f==='sent'&&t.status!=='已发'&&t.status!=='进行中'&&t.status!=='待验收')return false;
    if(f==='void'&&t.status!=='作废')return false;
    if(f==='returned'&&!(t.returns>0))return false;
    if(goal!=='all'&&t.goal!==goal)return false;
    if(q){const g=goalById.get(t.goal);const hay=(t.id+' '+t.name+' '+t.window+' '+(g?g.id+' '+g.title:'')).toLowerCase();if(!hay.includes(q))return false;}
    return true;
  }).sort((a,b)=>(b.time||'').localeCompare(a.time||''));
  document.getElementById('stageCount').innerHTML=`显示 <b>${rows.length}</b> / ${Object.keys(tasks).length} 个环节`;
  if(!rows.length){
    document.getElementById('stageRows').innerHTML=Object.keys(tasks).length?'<div class="empty-state"><b>没有匹配的环节</b>调整状态、目标或搜索词再试。</div>':'<div class="empty-state"><b>这个项目还没有环节记录</b>账本里尚未登记员工环节。</div>';
    return;
  }
  document.getElementById('stageRows').innerHTML=rows.map(t=>{
    const g=goalById.get(t.goal);const cls=[(t.status==='已发'||t.status==='进行中'||t.status==='待验收')?'running':t.status==='作废'?'void-row':''];if(isInspecting('task',t.id))cls.push('selected');
    return `<div class="stage-row ${cls.join(' ').trim()}" role="listitem" tabindex="0" data-stage-row="${esc(t.id)}" aria-label="${esc(t.id+' '+t.name+' '+taskStatusLabel(t.status))}">
      <span class="sid">${esc(t.id)}</span><span class="sname" title="${esc(t.name)}">${esc(t.name)}</span>
      <span><span class="status-badge ${taskDot(t.status)}"><i></i>${esc(taskStatusLabel(t.status))}</span></span>
      <span class="sgoal">${g?goalPillHtml(g.id):'<span class="muted-dash">—</span>'}</span>
      <span class="win-text">${esc(t.date||'—')}</span><span class="win-text">${esc(shortDateTime(t.last)||'—')}</span>
      <span>${t.returns>0?`<span class="return-pill" title="被退回 ${t.returns} 次">${t.returns}</span>`:'<span class="muted-dash">—</span>'}</span>
      <span class="win-text" title="${esc(t.window||'未登记')}">${esc(shortWindow(t.window))}</span>
    </div>`;
  }).join('');
}
const REQ_STRENGTHS=['必须','应当','可以'];
const REQ_STRENGTH_WORD={必须:'必须遵循',应当:'应当遵循',可以:'可以遵循'};
const REQ_TYPE_DEFS=[
  {scope:'global',strength:'必须',hint:'所有目标都必须遵守的硬约束'},
  {scope:'scoped',strength:'必须',hint:'绑定到指定目标，相关目标必须遵守'},
  {scope:'task',strength:'必须',hint:'绑定到指定账本任务，任务结束前必须遵守'},
  {scope:'global',strength:'应当',hint:'所有目标默认遵守，偏离时需要说明理由'},
  {scope:'scoped',strength:'应当',hint:'绑定到指定目标，默认遵守'},
  {scope:'task',strength:'应当',hint:'绑定到指定账本任务，默认遵守'},
  {scope:'global',strength:'可以',hint:'所有目标都可以酌情采用'},
  {scope:'scoped',strength:'可以',hint:'绑定到指定目标，可酌情采用'},
  {scope:'task',strength:'可以',hint:'绑定到指定账本任务，可酌情采用'}
];
const REQ_STATUS_RANK={'生效':0,'停用':1,'已被取代':2};
const REQ_AUDIENCES=['总控','员工','商讨窗'];
/* @generated 要求短规则 begin —— 勿手改；改 账本/记账.py 的 REQ_SHORT_RULE_MAX 后运行 node lib/common/生成要求短规则契约.mjs */
const REQ_SHORT_LIMIT=40;
/* @generated 要求短规则 end */
function reqStrengthClass(strength){return strength==='必须'?'must':strength==='应当'?'should':'may';}
function reqStatusClass(status){return status==='生效'?'ok':status==='已被取代'?'replaced':'off';}
function reqCodePointCount(text){return Array.from(typeof text==='string'?text:'').length;}
function reqShortRuleOf(r){return r&&typeof r['短规则']==='string'?r['短规则'].trim():'';}
function reqAudiencesOf(r){
  const value=r&&r['受众'];
  if(!Array.isArray(value))return [];
  const out=[];
  for(const item of value){if(typeof item==='string'&&REQ_AUDIENCES.includes(item)&&!out.includes(item))out.push(item);}
  return out;
}
function reqShortInfo(r){
  const short=reqShortRuleOf(r), count=reqCodePointCount(short), audiences=reqAudiencesOf(r);
  return {short,count,audiences,missingShort:count===0,overLimit:count>REQ_SHORT_LIMIT,missingAudience:audiences.length===0};
}
/* P213：短规则是每轮注入的第一阅读内容；原文 要求 全文只用 details/独立分区展开，绝不被短规则替换。 */
function reqShortBlockHtml(r,context='card'){
  const info=reqShortInfo(r);
  const label=info.missingShort?'未迁移 · 缺短规则':info.overLimit?'拟用于每轮注入 · 超出上限':'每轮注入用';
  const countLabel=`${info.count}/${REQ_SHORT_LIMIT} 字${info.overLimit?` · 超出 ${info.count-REQ_SHORT_LIMIT} 字`:''}`;
  const audHtml=info.audiences.length
    ?info.audiences.map(a=>`<span class="req-audience-chip" data-req-audience-tag="${esc(a)}">${esc(a)}</span>`).join('')
    :'<span class="req-audience-missing">未迁移 · 缺受众</span>';
  return `<div class="req-short${info.missingShort?' missing':''}${info.overLimit?' over':''}" data-req-short="${esc(r.id)}" data-req-short-context="${esc(context)}">
    <div class="req-short-meta"><span class="req-short-label">${esc(label)}</span><span class="req-short-count">${esc(countLabel)}</span></div>
    <div class="req-short-text">${info.missingShort?'还没有填写短规则：这是未迁移旧条，不能当作空规则用于每轮注入。':esc(info.short)}</div>
    <div class="req-audiences" aria-label="受众"><span class="req-audiences-label">受众</span>${audHtml}</div>
  </div>`;
}
function reqOriginalHtml(r,context='card'){
  const text=typeof r.text==='string'?r.text:'';
  return `<details class="req-original req-original-${esc(context)}" data-req-original="${esc(r.id)}"><summary>查看原文全文 <small>${reqCodePointCount(text)} 字 · 完整存档，不改写</small></summary><div class="req-original-text">${esc(text)}</div></details>`;
}
/* 目标关联的唯一真相源是 要求.json 每条记录的 关联目标（稳定内部 id）；任务关联只认 关联环节。 */
function reqGoalIds(rid){const r=DATA.requirements[rid];return r&&r.scopeType!=='任务'&&Array.isArray(r.linkedGoals)?r.linkedGoals.filter(id=>goalById.has(id)):[];}
function reqTaskIds(rid){const r=DATA.requirements[rid];return r&&r.scopeType==='任务'&&Array.isArray(r.linkedTaskIds)?r.linkedTaskIds.filter(id=>!!tasks[id]):[];}
function taskChipHtml(id){const t=tasks[id];return `<span class="req-task-chip" title="${esc(id+' · '+((t&&t.name)||'')+' · '+((t&&t.status)||''))}"><b>${esc(id)}</b>${t?` ${esc(t.name||'')}`:''}</span>`;}
function canWriteReqs(){return !!(DATA&&!DATA.readError&&DATA.canSaveRequirements===true);}
function compareGoalCode(a,b){
  const A=String(a&&a.id||a).replace(/^G/,'').split('.').map(Number);
  const B=String(b&&b.id||b).replace(/^G/,'').split('.').map(Number);
  for(let i=0;i<Math.min(A.length,B.length);i++){if(A[i]!==B[i])return A[i]-B[i];}
  return A.length-B.length;
}
function orderedGoals(){return [...DATA.goals].sort(compareGoalCode);}
function reqTypeInfo(r){
  const linked=reqGoalIds(r.id), linkedTasks=reqTaskIds(r.id);
  const scope=r.scopeType==='任务'?'task':(r.scopeType==='目标'?'scoped':'global');
  const strength=REQ_STRENGTHS.includes(r.strength)?r.strength:'应当';
  const scopeLabel=scope==='global'?'全局适用':scope==='scoped'?'目标专属':'任务专属';
  return {scope,scopeType:r.scopeType||'全局',strength,scopeLabel,strengthLabel:REQ_STRENGTH_WORD[strength],title:`${REQ_STRENGTH_WORD[strength]} · ${scopeLabel}`,linked,tasks:linkedTasks};
}
function syncGoalReqDetails(project){
  (project.goals||[]).forEach(g=>{g.reqDetails=(g.requirements||[]).map(rid=>project.requirements[rid]).filter(Boolean).map(r=>({...r}));});
}
/* P298：要求视图只读诊断区（文件状态 / 缺口 / 关键缺口 / 预算读数 / 预测注入，与评估同源；不改任何数据）。 */
function reqReasonLabel(reason){
  const map={'missing-short':'短规则缺失','short-empty':'短规则空白','short-over-40':`短规则超过 ${REQ_SHORT_LIMIT} 字`,'audience-missing':'缺受众','audience-invalid':'受众非法','scope-invalid':'范围非法','duplicate-conflict':'同编号内容冲突','scope-unconfirmed':'范围未确认','legacy-global':'旧条缺适用类型按全局读'};
  return map[reason]||reason;
}
function reqDiagHtml(){
  if(!DATA)return '';
  const fileStatus=DATA.requirementFileStatus||'ok';
  const fileLabel={ok:'正常',missing:'缺失（按可读空表）',unreadable:'读不到',broken:'已损坏'}[fileStatus]||fileStatus;
  const gaps=Array.isArray(DATA.requirementGaps)?DATA.requirementGaps:[];
  const critical=Array.isArray(DATA.requirementCriticalGaps)?DATA.requirementCriticalGaps:[];
  const criticalIds=new Set(critical.map(g=>g.id));
  const gapText=gaps.length?gaps.map(g=>`${g.id}${criticalIds.has(g.id)?'（关键授权）':''}：${(g.reasons||[]).map(r=>`${reqReasonLabel(r)}（${r}）`).join('、')}`).join('；'):'无';
  const budget=DATA.requirementBudget||{};
  const b=budget.requirements||{}, g=budget.goals||{}, pl=budget.plans||{};
  const chars=b.chars||0, limit=b.limit||1500, over=b.overBy||0;
  const budgetText=`要求列表 ${chars}/${limit} 字${over>0?`（超出 ${over} 字，只报告不截断）`:'（未超线）'}；目标 ${g.chars||0}/${g.limit||600} 字；计划 ${pl.chars||0}/${pl.limit||300} 字；整段 ${budget.sectionChars||0} 字（全量生效聚合，非某会话实际注入）`;
  const forecast=DATA.requirementForecast||{}, byAud=forecast.byAudience||{};
  const pickedAud=state.reqAudience&&state.reqAudience!=='all'?state.reqAudience:null;
  const audList=pickedAud?[pickedAud]:['总控','员工','商讨窗'];
  const forecastText=(pickedAud?`所选受众 ${pickedAud}：`:'')+audList.map(a=>{const x=byAud[a]||{};return `${a} ${x.count||0} 条 ${x.chars||0} 字${x.overBy>0?`（超 ${x.overBy} 字）`:''}`;}).join('；');
  const wins=Array.isArray(forecast.byWindow)?forecast.byWindow:[];
  const winText=wins.length?wins.map(w=>`${w.audience||'员工'}窗 ${String(w.window||'').replace('session-','').slice(0,8)}（环节 ${(w.stages||[]).join('、')||'—'}）${w.count||0} 条 ${w.chars||0} 字${w.overBy>0?`（超 ${w.overBy} 字）`:''}`).join('；'):'无可靠窗映射（不排除目标/任务条）';
  return `<section class="req-diag" data-req-diag>`
    +`<div data-req-diag-group="file">要求文件：${esc(fileLabel)}（${esc(fileStatus)}）</div>`
    +`<div data-req-diag-group="gaps">生效缺口：${esc(gapText)}</div>`
    +`<div data-req-diag-group="critical">关键授权缺口：${esc(critical.length?critical.map(x=>x.id).join('、'):'无')}</div>`
    +`<div data-req-diag-group="budget">预算读数：${esc(budgetText)}</div>`
    +`<div data-req-diag-group="forecast">预测注入（按受众，无上下文）：${esc(forecastText)}</div>`
    +`<div data-req-diag-group="windows">按环节窗上下文预测：${esc(winText)}</div></section>`;
}
function reqMatchesFilters(r,f){
  const info=reqTypeInfo(r);
  if(f.scope&&f.scope!=='all'&&info.scope!==f.scope)return false;
  if(f.audience&&f.audience!=='all'&&!reqAudiencesOf(r).includes(f.audience))return false;
  if(f.strength&&f.strength!=='all'&&info.strength!==f.strength)return false;
  if(f.status&&f.status!=='all'&&r.status!==f.status)return false;
  const q=String(f.q||'').trim().toLowerCase();
  if(q){
    const goalText=info.linked.map(id=>{const g=goalById.get(id);return id+' '+(g?g.title:'');}).join(' ');
    const taskText=info.tasks.map(id=>{const t=tasks[id];return id+' '+(t?t.name:'');}).join(' ');
    const shortInfo=reqShortInfo(r);
    const hay=(r.id+' '+r.text+' '+shortInfo.short+' '+shortInfo.audiences.join(' ')+' '+r.strength+' '+r.status+' '+(r.note||'')+' '+goalText+' '+taskText+' '+info.scopeLabel+' '+(r.stopReason||'')).toLowerCase();
    if(!hay.includes(q))return false;
  }
  return true;
}
function renderRequirements(){
  const listErr=document.getElementById('reqListErr');
  if(listErr){const msg=state.reqActionError||'';listErr.textContent=msg;listErr.hidden=!msg;}
  if(DATA.readError){
    document.getElementById('reqCount').textContent='读不到本项目';
    document.getElementById('reqList').innerHTML=`<div class="empty-state data-error"><b>读不到长期要求</b>${esc(DATA.readError)}。不展示任何账本内容。</div>`;
    return;
  }
  const diag=reqDiagHtml();
  if(DATA.requirementFileStatus==='broken'||DATA.requirementFileStatus==='unreadable'){
    document.getElementById('reqCount').textContent='要求文件读不到';
    document.getElementById('reqList').innerHTML=diag+`<div class="empty-state data-error" data-req-file-error><b>要求文件读不到或已损坏</b>（文件状态 ${esc(DATA.requirementFileStatus)}）。不展示任何要求正文；请总控核对修复 要求.json。</div>`;
    return;
  }
  const all=Object.values(DATA.requirements);
  const filters={scope:state.reqScope,audience:state.reqAudience,strength:state.reqStrength,status:state.reqStatus,q:state.reqQ};
  const rows=all.filter(r=>reqMatchesFilters(r,filters));
  const groups=REQ_TYPE_DEFS.map(type=>{
    const items=rows.filter(r=>{const info=reqTypeInfo(r);return info.scope===type.scope&&info.strength===type.strength;}).sort((a,b)=>(REQ_STATUS_RANK[a.status]-REQ_STATUS_RANK[b.status])||(parseInt(a.id.slice(1))-parseInt(b.id.slice(1))));
    return {...type,items};
  }).filter(g=>g.items.length);
  document.getElementById('reqCount').innerHTML=`按类型分组 · 显示 <b>${rows.length}</b> / ${all.length} 条${groups.length?` · ${groups.length} 个类型`:''}${state.reqAudience!=='all'?` · 受众 ${esc(state.reqAudience)}`:''}`;
  updateReqFilterCounts(all,filters);
  if(!rows.length){
    document.getElementById('reqList').innerHTML=diag+(all.length?'<div class="empty-state"><b>没有符合条件的要求</b>换个受众、范围、档位、状态或关键词再试；清空筛选可恢复全部。</div>':`<div class="empty-state"><b>这个项目还没有长期要求</b>${canWriteReqs()?'账本里尚未登记要求；点右上角「添加要求」，经账本 记账.py 校验落盘后会显示在这里。':'账本里尚未登记要求；仅本项目总控会话可新增。'}</div>`);
    return;
  }
  const writable=canWriteReqs();
  document.getElementById('reqList').innerHTML=diag+groups.map(group=>{
    const cards=group.items.map(r=>{
      const info=reqTypeInfo(r), scls=reqStrengthClass(info.strength), stcls=reqStatusClass(r.status);
      const cls=r.status==='停用'?'status-off':r.status==='已被取代'?'status-replaced':'';
      const goals=info.linked.map(id=>goalById.get(id)).filter(Boolean);
      const linkedTasks=info.tasks;
      const why=r.note||'';
      const terminal=r.status==='已被取代';
      const autoStopped=r.autoStopped===true;
      const editLabel=terminal?'查看 · 已终态':(writable?'编辑':'查看 · 只读');
      const editTitle=terminal?'已被取代 是历史终态：只读查看，不能改回其他状态或修改字段':(writable?`编辑 ${r.id}：经账本 记账.py 校验并保存`:'仅本项目总控会话可以编辑要求');
      /* P189：只有真正可写的本项目总控才渲染编辑入口；只读项目与终态只给「查看」，不出现可用的写控件。 */
      const editAttr=writable&&!terminal?`data-req-edit="${esc(r.id)}"`:`data-req-view="${esc(r.id)}"`;
      let toggleHtml='';
      if(terminal){
        toggleHtml=`<button class="req-mini-btn" type="button" data-req-toggle="${esc(r.id)}" disabled title="已被取代 是历史终态，只保留展示">已终态</button>`;
      }else if(autoStopped){
        toggleHtml=`<button class="req-mini-btn" type="button" data-req-toggle="${esc(r.id)}" disabled title="因关联对象结束自动停用：普通启用无效；只能由本项目总控凭用户明确指示走恢复入口">自动停用</button>${writable?`<button class="req-mini-btn" type="button" data-req-restore="${esc(r.id)}" title="记录用户明确指示、原话与出处后恢复 ${esc(r.id)}">记录用户指示恢复</button>`:''}`;
      }else{
        const target=r.status==='生效'?'停用':'启用';
        toggleHtml=`<button class="req-mini-btn" type="button" data-req-toggle="${esc(r.id)}"${writable?'':' disabled'} title="${writable?esc(`${target} ${r.id}：经账本 记账.py 落盘`):'仅本项目总控会话可以停用或启用要求'}">${target}</button>`;
      }
      const shortInfo=reqShortInfo(r);
      return `<article class="req-card-full ${scls} ${cls}" data-req-card="${esc(r.id)}" data-req-type="${info.scope}-${info.strength}" data-req-audiences="${esc(shortInfo.audiences.join(','))}" tabindex="0" aria-label="${esc(r.id+' · '+info.title+'，'+r.status+'，'+(shortInfo.short||'未迁移缺短规则'))}">
        <div class="req-head"><span class="req-big-id">${esc(r.id)}</span><span class="req-tag ${scls}">${esc(info.strength)}</span><span class="req-tag ${stcls}">${esc(r.status)}</span><span class="req-date">${esc(r.date||'')}</span><span class="req-card-tools"><button class="req-mini-btn" type="button" ${editAttr} title="${esc(editTitle)}">${esc(editLabel)}</button>${toggleHtml}</span></div>
        ${reqShortBlockHtml(r,'card')}
        ${why?`<div class="req-why" title="${esc(why)}">${esc(why)}</div>`:''}
        ${autoStopped?`<div class="req-why" title="${esc(r.stopReason||'关联对象结束')}">自动停用 · 关联对象结束${r.stopEvent?' · 事件 '+esc(r.stopEvent):''}${r.stopReason?'：'+esc(r.stopReason):''}</div>`:''}
        ${reqOriginalHtml(r,'card')}
        <div class="req-foot"><span>${info.scope==='task'?(r.status==='生效'?'任务专属 · 约束任务':'任务专属 · 历史关联'):(goals.length?(r.status==='生效'?(info.scope==='scoped'?'目标专属 · 约束目标':'约束目标'):'历史关联'):(r.status==='生效'?(info.scope==='scoped'?'目标专属':'适用范围'):'历史范围'))}</span>${info.scope==='task'?(linkedTasks.length?linkedTasks.map(taskChipHtml).join(''):'<span class="req-global-note">没有可显示的关联任务</span>'):(goals.length?goals.map(g=>goalPillHtml(g.id)).join(''):'<span class="req-global-note">全局适用，不绑定到某一条目标或任务</span>')}</div>
      </article>`;
    }).join('');
    return `<section class="req-group" data-req-group="${group.scope}-${group.strength}">
      <div class="req-group-head"><span class="req-type-mark ${reqStrengthClass(group.strength)}">${esc(group.strength)}</span><div class="req-group-copy"><h2>${esc(group.strength==='必须'?'必须遵循':group.strength==='应当'?'应当遵循':'可以遵循')} <i>·</i> ${group.scope==='global'?'全局适用':group.scope==='scoped'?'目标专属':'任务专属'}</h2><p>${esc(group.hint)}</p></div><span class="req-group-count"><b>${group.items.length}</b> 条</span></div>
      <div class="req-grid">${cards}</div>
    </section>`;
  }).join('');
}
function updateReqFilterCounts(all,filters){
  const tally=(overrides,counts,add)=>{const snapshot={...filters,...overrides};all.forEach(r=>{if(reqMatchesFilters(r,snapshot)){counts.all+=1;add(r,counts);}});};
  const scopeCounts={all:0,global:0,scoped:0,task:0},audienceCounts={all:0,总控:0,员工:0,商讨窗:0},strengthCounts={all:0,必须:0,应当:0,可以:0},statusCounts={all:0,生效:0,停用:0,'已被取代':0};
  tally({scope:'all'},scopeCounts,(r,c)=>{c[reqTypeInfo(r).scope]+=1;});
  tally({audience:'all'},audienceCounts,(r,c)=>{reqAudiencesOf(r).forEach(a=>{c[a]+=1;});});
  tally({strength:'all'},strengthCounts,(r,c)=>{c[reqTypeInfo(r).strength]+=1;});
  tally({status:'all'},statusCounts,(r,c)=>{c[r.status]+=1;});
  const set=(sel,attr,counts,labels)=>{document.querySelectorAll(sel+' .seg-btn').forEach(b=>{const key=b.dataset[attr];b.innerHTML=`${esc(labels[key])}<small>${counts[key]||0}</small>`;});};
  set('#reqScopeFilter','reqScope',scopeCounts,{all:'全部',global:'全局适用',scoped:'目标专属',task:'任务专属'});
  set('#reqAudienceFilter','reqAudience',audienceCounts,{all:'全部',总控:'总控',员工:'员工',商讨窗:'商讨窗'});
  set('#reqStrengthFilter','reqStrength',strengthCounts,{all:'全部',必须:'必须',应当:'应当',可以:'可以'});
  set('#reqStatusFilter','reqStatus',statusCounts,{all:'全部',生效:'生效',停用:'停用','已被取代':'已被取代'});
}
/* P218/R32：要求页不再渲染顶部读数栏；数据层的短规则/受众/总字数与卡片展示保持不变。 */

/* ───────────── 长期要求：正式账本授权写入（新增/编辑/停用/启用/补充说明/关联目标） ───────────── */
let reqPickerSelected=new Set();
let reqPickerExpanded=new Set();
let reqTaskSelected=new Set();
let reqDialogState={mode:'create',id:null,readOnly:false,busy:false,originalStatus:'',readbackFailed:false};
function fieldError(id,message){const el=document.getElementById(id);if(!el)return;el.textContent=message||'';el.hidden=!message;}
function clearReqErrors(){fieldError('reqTextErr','');fieldError('reqShortRuleErr','');fieldError('reqAudienceErr','');fieldError('reqGoalErr','');fieldError('reqTaskErr','');fieldError('reqFormErr','');}
function setReqFormError(message){fieldError('reqFormErr',message||'');}
function getCheckedReqStrength(){const el=document.querySelector('input[name="reqStrength"]:checked');return el?el.value:'应当';}
function getCheckedReqScope(){const el=document.querySelector('input[name="reqScope"]:checked');return el?el.value:'';}
function directChildGoals(id){return DATA.goals.filter(g=>g.parent===id).sort(compareGoalCode);}
function goalDescendantIds(id){const out=[];const walk=gid=>{for(const k of directChildGoals(gid)){out.push(k.id);walk(k.id);}};walk(id);return out;}
function reqGoalAncestorIds(id){const out=[];let g=goalById.get(id);while(g&&goalById.has(g.parent)){out.push(g.parent);g=goalById.get(g.parent);}return out;}
function reqPickerSubtreeFull(id){if(!reqPickerSelected.has(id))return false;return directChildGoals(id).every(k=>reqPickerSubtreeFull(k.id));}
function reqPickerSubtreeAny(id){if(reqPickerSelected.has(id))return true;return directChildGoals(id).some(k=>reqPickerSubtreeAny(k.id));}
function getSelectedReqGoals(){return orderedGoals().filter(g=>reqPickerSelected.has(g.id)).map(g=>g.id);}
/* 发送给账本的关联集合：选中项的稳定内部 id（不是派生显示编号，也不是 legacyId），按目标显示顺序去重保序。 */
function getSelectedReqInternalIds(){const out=[];for(const id of getSelectedReqGoals()){const g=goalById.get(id);if(g&&!out.includes(g.internalId))out.push(g.internalId);}return out;}
function reqLinkedDisplayIds(r){const internal=Array.isArray(r.linkedInternalIds)?r.linkedInternalIds:[];return orderedGoals().filter(g=>internal.includes(g.internalId)).map(g=>g.id);}
function updateTextCount(){
  const input=document.getElementById('reqText'),count=document.getElementById('reqTextCount');
  const len=input.value.length, editing=reqDialogState.mode==='edit';
  count.textContent=editing&&len>300?`${len} 字 · 旧正文原样保留`:`${len} / 300`;
  count.classList.toggle('near',len>=260);
}
function updateShortRuleCount(){
  const input=document.getElementById('reqShortRule'),count=document.getElementById('reqShortRuleCount');
  if(!input||!count)return;
  const n=reqCodePointCount(input.value.trim());
  count.textContent=n>REQ_SHORT_LIMIT?`${n}/${REQ_SHORT_LIMIT} 字 · 超出 ${n-REQ_SHORT_LIMIT} 字`:`${n}/${REQ_SHORT_LIMIT} 字`;
  count.classList.toggle('near',n>=REQ_SHORT_LIMIT-4&&n<=REQ_SHORT_LIMIT);
  count.classList.toggle('over',n>REQ_SHORT_LIMIT);
}
function getSelectedReqAudiences(){
  const chosen=new Set();
  document.querySelectorAll('#reqAudiencePicker input[name="reqAudience"]:checked').forEach(el=>{if(el.checked)chosen.add(el.value);});
  return REQ_AUDIENCES.filter(a=>chosen.has(a));
}
function updateReqTypePreview(){
  const strength=getCheckedReqStrength(),scope=getCheckedReqScope(),picked=getSelectedReqGoals().length;
  const pickedTasks=getSelectedReqTasks().length;
  const scopeText=scope==='global'?'全局适用':scope==='scoped'?'目标专属'+(picked?` · 已选 ${picked} 个目标`:' · 还没选目标'):scope==='task'?'任务专属'+(pickedTasks?` · 已选 ${pickedTasks} 个任务`:' · 还没选任务'):'尚未选择适用范围';
  document.getElementById('reqTypePreview').innerHTML=`<span>归档类型</span><b>${esc(REQ_STRENGTH_WORD[strength]||strength+'遵循')} · ${esc(scopeText)}</b>`;
}
function syncReqScopeUI(){
  const scoped=getCheckedReqScope()==='scoped';
  const taskMode=getCheckedReqScope()==='task';
  const picker=document.getElementById('reqGoalWrap'), taskWrap=document.getElementById('reqTaskWrap');
  if(picker)picker.hidden=!scoped;
  if(taskWrap)taskWrap.hidden=!taskMode;
  document.querySelectorAll('#reqGoalPicker input').forEach(i=>{i.disabled=!scoped||reqDialogState.readOnly||reqDialogState.busy;});
  document.querySelectorAll('#reqTaskPicker input').forEach(i=>{
    const ended=!!(i.dataset.taskEnded==='1');
    i.disabled=!taskMode||reqDialogState.readOnly||reqDialogState.busy||(ended&&!i.checked);
  });
  document.querySelectorAll('[data-req-task-all],[data-req-task-clear],[data-req-goal-all],[data-req-goal-clear]').forEach(b=>{b.disabled=reqDialogState.readOnly||reqDialogState.busy;});
  updateReqTypePreview();
}
function orderedTasks(){return Object.values(tasks).sort((a,b)=>(parseInt(String(a.id).replace(/\D+/g,''),10)||0)-(parseInt(String(b.id).replace(/\D+/g,''),10)||0));}
function taskEnded(t){return t&&(t.status==='pass'||t.status==='作废');}
function getSelectedReqTasks(){return orderedTasks().filter(t=>reqTaskSelected.has(t.id)).map(t=>t.id);}
function renderReqTaskPicker(selected){
  const picker=document.getElementById('reqTaskPicker'); if(!picker)return;
  reqTaskSelected=new Set((selected||[]).filter(id=>!!tasks[id]));
  const list=orderedTasks();
  if(!list.length){picker.innerHTML='<div class="insp-empty">账本里还没有员工环节；任务型要求需要先有任务。</div>';return;}
  picker.innerHTML=list.map(t=>{
    const ended=taskEnded(t), checked=reqTaskSelected.has(t.id);
    return `<label class="rd-task-opt${ended?' is-ended':''}" title="${esc(t.id+' '+t.name+' · '+taskStatusLabel(t.status)+(ended?'（已结束，不能新关联）':''))}"><input type="checkbox" data-task-check="${esc(t.id)}" data-task-ended="${ended?'1':'0'}"${checked?' checked':''}${ended&&!checked?' disabled':''}><span><b>${esc(t.id)}</b> ${esc(t.name||'')} <small>${esc(taskStatusLabel(t.status))}${t.returns?` · 退回 ${t.returns} 次`:''}</small></span></label>`;
  }).join('');
}
function renderReqGoalPicker(selected){
  const picker=document.getElementById('reqGoalPicker');
  reqPickerSelected=new Set((selected||[]).filter(id=>goalById.has(id)));
  reqPickerExpanded=new Set();
  reqPickerSelected.forEach(id=>{reqGoalAncestorIds(id).forEach(a=>reqPickerExpanded.add(a));});
  picker.setAttribute('role','tree'); picker.setAttribute('aria-multiselectable','true'); picker.setAttribute('aria-label','关联目标层级');
  picker.innerHTML=orderedGoals().filter(g=>!goalById.has(g.parent)).map(g=>reqGoalNodeHtml(g,0)).join('');
  syncReqGoalTree();
}
function reqGoalNodeHtml(g,depth){
  const kids=directChildGoals(g.id), has=kids.length>0, expanded=reqPickerExpanded.has(g.id);
  const check=`<input class="rd-tree-check" type="checkbox" data-goal-check="${esc(g.id)}" value="${esc(g.id)}" aria-label="${esc((has?'选择或取消 ':'选择 ')+g.id+' '+g.title)}">`;
  const body=has
    ?`<button type="button" class="rd-tree-toggle" data-goal-expand="${esc(g.id)}" aria-expanded="${expanded}"><span class="rd-goal-code">${esc(g.id)}</span><span class="rd-goal-name">${esc(g.title)}</span><span class="rd-tree-meta">${kids.length} 项子目标</span><svg class="rd-tree-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>`
    :`<span class="rd-tree-leaf"><span class="rd-goal-code">${esc(g.id)}</span><span class="rd-goal-name">${esc(g.title)}</span></span>`;
  return `<div class="rd-tree-node" role="treeitem" data-goal-node="${esc(g.id)}" aria-checked="false"${has?` aria-expanded="${expanded}"`:''}>
    <div class="rd-tree-row${depth===0?' top':''}" style="--tree-depth:${depth}" title="${esc(g.id+' '+g.title)}">${check}${body}</div>
    ${has?`<div class="rd-tree-children" role="group" style="--parent-depth:${depth}" ${expanded?'':'hidden'}>${kids.map(k=>reqGoalNodeHtml(k,depth+1)).join('')}</div>`:''}
  </div>`;
}
function syncReqGoalTree(){
  document.querySelectorAll('#reqGoalPicker .rd-tree-node').forEach(node=>{
    const id=node.dataset.goalNode, kids=directChildGoals(id), has=kids.length>0;
    const input=node.querySelector(':scope > .rd-tree-row > .rd-tree-check'); if(!input)return;
    const row=input.closest('.rd-tree-row');
    const full=has?reqPickerSubtreeFull(id):reqPickerSelected.has(id);
    const partial=has&&!full&&reqPickerSubtreeAny(id);
    input.checked=full; input.indeterminate=partial;
    row.classList.toggle('is-full',full); row.classList.toggle('is-partial',partial);
    node.classList.toggle('on',full||partial); node.setAttribute('aria-checked',partial?'mixed':full?'true':'false');
    if(has){
      const expanded=reqPickerExpanded.has(id), btn=node.querySelector(':scope > .rd-tree-row > .rd-tree-toggle'), wrap=node.querySelector(':scope > .rd-tree-children');
      node.setAttribute('aria-expanded',String(expanded)); btn.setAttribute('aria-expanded',String(expanded)); wrap.hidden=!expanded;
    }
  });
}
function reconcileReqGoalSelection(){
  const walk=g=>{const kids=directChildGoals(g.id);kids.forEach(walk);if(kids.length&&kids.every(k=>reqPickerSubtreeFull(k.id)))reqPickerSelected.add(g.id);};
  orderedGoals().filter(g=>!goalById.has(g.parent)).forEach(walk);
}
function handleReqGoalCheck(input){
  if(reqDialogState.readOnly||reqDialogState.busy){input.checked=!input.checked;return;}
  const id=input.dataset.goalCheck, descendants=goalDescendantIds(id), ids=[id,...descendants];
  if(input.checked){ids.forEach(x=>reqPickerSelected.add(x));if(descendants.length)reqPickerExpanded.add(id);}
  else ids.forEach(x=>reqPickerSelected.delete(x));
  reconcileReqGoalSelection(); syncReqGoalTree(); fieldError('reqGoalErr',''); updateReqTypePreview();
}
function openRequirementDialog(id){
  const editing=!!id;
  const r=editing?DATA.requirements[id]:null; if(editing&&!r)return;
  const writable=canWriteReqs();
  const terminal=!!r&&r.status==='已被取代';
  const readOnly=!writable||terminal;
  reqDialogState={mode:editing?'edit':'create',id:editing?id:null,readOnly,busy:false,originalStatus:r?r.status:'生效',readbackFailed:false};
  const dlg=document.getElementById('reqDialog'), form=document.getElementById('reqForm');
  form.reset();
  document.getElementById('reqDialogKicker').textContent=editing?(terminal?'长期要求 · 历史终态':'长期要求 · 编辑 '+r.id):'长期要求 · 新建';
  document.getElementById('reqDialogTitle').textContent=editing?(terminal?'只读 · '+r.id:'编辑要求 · '+r.id):'添加要求';
  const saveBtn=document.getElementById('reqSave');
  saveBtn.textContent=readOnly?'只读 · 不可保存':(editing?'保存修改':'保存要求');
  saveBtn.disabled=readOnly;
  saveBtn.title=readOnly?(terminal?'已被取代 是历史终态，不能修改':'仅本项目总控会话可以保存要求'):'经账本 记账.py 校验并原子落盘';
  document.getElementById('reqFootHint').textContent=readOnly?(terminal?'已被取代 是历史终态：只读保留，不能改回其他状态或修改字段。':'仅本项目总控会话可以保存要求；当前为只读查看。'):'保存经账本目录 记账.py 校验并原子落盘；短规则与受众必填；取消、关闭、Esc 或点击遮罩不保存。';
  const shortValue=r?reqShortRuleOf(r):'';
  document.getElementById('reqShortRule').value=shortValue;
  document.getElementById('reqText').value=r?r.text||'':'';
  const statusSel=document.getElementById('reqStatus');
  statusSel.value=r?r.status||'生效':'生效';
  statusSel.disabled=readOnly||!editing||!!(r&&r.autoStopped);
  statusSel.title=!editing?'新增要求初始状态固定为 生效，保存后可停用':(terminal?'已被取代 是历史终态，不可改回':(r&&r.autoStopped?'因关联对象结束自动停用：普通启用无效，只能走记录用户指示恢复入口':'状态迁移走账本状态机：生效↔停用；已被取代 需后继要求指定'));
  document.getElementById('reqNote').value=r?(r.note||''):'';
  const pickedAudiences=reqAudiencesOf(r);
  document.querySelectorAll('#reqAudiencePicker input[name="reqAudience"]').forEach(el=>{el.checked=pickedAudiences.includes(el.value);});
  const validationIssues=[];
  if(editing){
    const shortChars=reqCodePointCount(shortValue);
    if(!shortChars)validationIssues.push('缺短规则');
    else if(shortChars>REQ_SHORT_LIMIT)validationIssues.push(`短规则 ${shortChars} 字，超过 ${REQ_SHORT_LIMIT} 字上限`);
    if(!pickedAudiences.length)validationIssues.push('缺受众');
  }
  const formHint=document.getElementById('reqFormHint');
  if(formHint){
    formHint.hidden=!validationIssues.length;
    formHint.textContent=validationIssues.length?`${terminal?'历史终态记录':readOnly?'当前要求':'这条要求'}还有字段未填好：${validationIssues.join('、')}。${readOnly?(terminal?'已被取代 只读保留，不能修改。':'当前为只读查看，不能修改。'):'请补全后保存；短规则不会改写原文。'}`:'';
  }
  const strength=r&&REQ_STRENGTHS.includes(r.strength)?r.strength:'应当';
  document.querySelectorAll('input[name="reqStrength"]').forEach(i=>{i.checked=i.value===strength;});
  const canScope=DATA.goals.length>0;
  const linked=r?reqLinkedDisplayIds(r):[];
  const linkedTasks=r?reqTaskIds(r.id):[];
  const canTask=orderedTasks().length>0;
  document.querySelectorAll('input[name="reqScope"]').forEach(radio=>{radio.checked=false;});
  const scopedRadio=document.querySelector('input[name="reqScope"][value="scoped"]');
  scopedRadio.disabled=!canScope||readOnly;
  scopedRadio.closest('label').classList.toggle('is-disabled',!canScope||readOnly);
  scopedRadio.closest('label').title=!canScope?'本项目尚无已确认目标树，不能选指定目标；可选全局或指定任务':(readOnly?'当前只读，不能修改范围':'指定目标：可多选已确认目标');
  const globalRadio=document.querySelector('input[name="reqScope"][value="global"]');
  globalRadio.disabled=readOnly;
  const taskRadio=document.querySelector('input[name="reqScope"][value="task"]');
  if(taskRadio){
    taskRadio.disabled=!canTask||readOnly;
    taskRadio.closest('label').classList.toggle('is-disabled',!canTask||readOnly);
    taskRadio.closest('label').title=!canTask?'账本里还没有员工环节，不能选指定任务':(readOnly?'当前只读，不能修改范围':'指定任务：可多选账本 P 号，不依赖目标树');
  }
  const typeNow=r?(r.scopeType||'全局'):'';
  if(typeNow==='全局')globalRadio.checked=true;
  else if(typeNow==='目标')scopedRadio.checked=!scopedRadio.disabled||editing;
  else if(typeNow==='任务'&&taskRadio)taskRadio.checked=!taskRadio.disabled||editing;
  renderReqGoalPicker(canScope?linked:[]);
  renderReqTaskPicker(linkedTasks);
  document.querySelectorAll('#reqForm textarea,#reqForm input,#reqForm select').forEach(el=>{
    if(el.closest('#reqGoalPicker'))return;
    if(el.closest('#reqTaskPicker'))return;
    if(el.id==='reqStatus'||el.name==='reqScope')return;
    el.disabled=readOnly;
  });
  document.getElementById('reqCancel').textContent=readOnly?'关闭':'取消';
  clearReqErrors(); updateTextCount(); updateShortRuleCount(); syncReqScopeUI();
  if(!dlg.open)dlg.showModal();
  requestAnimationFrame(()=>{(readOnly?document.getElementById('reqDialogClose'):document.getElementById('reqText')).focus();});
}
function closeRequirementDialog(){const dlg=document.getElementById('reqDialog');if(dlg.open)dlg.close();}
function viewerSessionId(){try{return new URLSearchParams(location.search).get('sessionId')||'';}catch(_){return '';}}
/* P187 嵌入兼容：DSH 整页承载面里点「打开员工会话」走父窗既有的 dsh-board:open-session 消息链路；独立打开只给明确说明，不假装跳转、不产生第二套身份。 */
const EMBED_OPEN_CHANNEL='dsh-board:open-session', EMBED_RESULT_CHANNEL='dsh-board:open-session-result';
function openSessionFromPanorama(sessionId){
  const id=String(sessionId||'').trim();
  let embedded=false; try{embedded=!!(window.parent&&window.parent!==window);}catch(_){embedded=false;}
  if(!embedded){toast('当前独立打开全景页，没有 DSH 跳转上下文；请从 DSH 会话标题行点「看板」展开简略条，再点条内「指挥全景」打开后再点员工会话。');return;}
  if(!id){toast('这个环节没有登记员工窗口，无法跳转。');return;}
  try{window.parent.postMessage({type:EMBED_OPEN_CHANNEL,sessionId:id},location.origin);toast('正在请求打开员工会话 '+id+' …');}
  catch(_){toast('打开员工会话失败：无法向 DSH 发送跳转请求。');}
}
function onPanoramaHostMessage(e){
  if(e.origin!==location.origin)return;
  const d=e.data; if(!d||typeof d!=='object'||d.type!==EMBED_RESULT_CHANNEL)return;
  if(d.ok===true)toast('已打开员工会话 '+(d.sessionId||''));
  else toast('打开员工会话失败：'+(d.message||'会话不可用'));
}
/* 同源 POST 到看板路由；业务字段只经服务端 记账.py 落盘，页面不直接改 JSON、不写业务 localStorage。 */
async function postRequirementSave(payload,op='requirement-save'){
  const params=new URLSearchParams({view:'panorama',op:op==='requirement-restore'?op:'requirement-save'});
  const sid=viewerSessionId(); if(sid)params.set('sessionId',sid);
  if(DATA&&DATA.rootPath)params.set('cwd',DATA.rootPath);
  let resp=null;
  try{
    resp=await fetch('/api/p2-board?'+params.toString(),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),cache:'no-store'});
  }catch(err){return {ok:false,error:'保存失败：'+((err&&err.message)||String(err))};}
  let body=null; try{body=await resp.json();}catch(_){body=null;}
  if(!body||typeof body!=='object')return {ok:false,error:`保存失败：服务端返回无法解析（HTTP ${resp.status}）`};
  if(!resp.ok&&body.ok!==false)return {ok:false,error:`保存失败（HTTP ${resp.status}）`};
  return body;
}
function adoptBundle(bundle){
  if(!bundle||!Array.isArray(bundle.projects))return false;
  BUNDLE.projects=bundle.projects;
  if(bundle.defaultProject)BUNDLE.defaultProject=bundle.defaultProject;
  if(bundle.generatedAt)BUNDLE.generatedAt=bundle.generatedAt;
  return true;
}
/* P298：写后回读失败（服务端已写入但回读不到）：不返回假成功、不盲目重复新增，先重载核对。 */
function readbackFailedOf(result){return !!(result&&result.stage==='written_readback_failed');}
function readbackFailedText(result){
  const id=result&&result.id?String(result.id):'';
  const detail=result&&result.error?String(result.error):'写后回读失败';
  return `可能已写入，先重载核对，勿重复新增${id?'（'+id+'）':''}：${detail}`;
}
/* 保存成功后才调用：用服务端同一次请求回读的真实 bundle 重画当前项目，保留当前视图与要求筛选。 */
function reloadAfterSave(){
  if(!DATA)return;
  const ref=DATA.projectKey||DATA.name;
  const keep={inspect:state.inspect?{...state.inspect}:null,reqScope:state.reqScope,reqAudience:state.reqAudience,reqStrength:state.reqStrength,reqStatus:state.reqStatus,reqQ:state.reqQ};
  loadProject(ref);
  Object.assign(state,{reqScope:keep.reqScope,reqAudience:keep.reqAudience,reqStrength:keep.reqStrength,reqStatus:keep.reqStatus,reqQ:keep.reqQ});
  const q=document.getElementById('reqSearch');
  if(q){q.value=keep.reqQ||'';const clear=q.parentElement&&q.parentElement.querySelector('.search-clear');if(clear)clear.classList.toggle('show',!!(keep.reqQ||''));}
  for(const [id,attr,key] of [['reqScopeFilter','reqScope','reqScope'],['reqAudienceFilter','reqAudience','reqAudience'],['reqStrengthFilter','reqStrength','reqStrength'],['reqStatusFilter','reqStatus','reqStatus']]){
    document.querySelectorAll('#'+id+' .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset[attr]===state[key]));
  }
  const insp=keep.inspect;
  const validInsp=!!insp&&((insp.kind==='requirement'&&DATA.requirements[insp.id])||(insp.kind==='goal'&&goalById.has(insp.id))||insp.kind==='root'||(insp.kind==='task'&&tasks[insp.id])||(insp.kind==='debt'&&DATA.debts.some(d=>d.id===insp.id))||(insp.kind==='decision'&&DATA.decisions.some(d=>d.id===insp.id))||['usage-controller','usage-unassigned'].includes(insp.kind));
  if(validInsp){state.inspect=insp;renderInspector();if(state.view==='map')draw();}
  renderStages();renderRequirements();renderDebts();renderDecisions();renderRecap();renderPlanTree();renderUsage();
}
function showReqActionError(message){
  state.reqActionError=message||'';
  const el=document.getElementById('reqListErr'); if(el){el.textContent=state.reqActionError;el.hidden=!state.reqActionError;}
  if(state.inspect&&state.inspect.kind==='requirement')renderInspector();
  if(state.reqActionError)toast(state.reqActionError);
}
function clearReqActionError(){
  if(!state.reqActionError)return;
  state.reqActionError='';
  const el=document.getElementById('reqListErr'); if(el){el.textContent='';el.hidden=true;}
}
async function toggleRequirementStatus(id){
  const r=DATA.requirements[id]; if(!r)return;
  if(r.status!=='生效'&&r.status!=='停用'){toast('已被取代 是历史终态，不能切换状态');return;}
  if(r.autoStopped===true){showReqActionError(`${id} 因关联对象结束自动停用：普通启用无效，只能由本项目总控凭用户明确指示走恢复入口。`);return;}
  if(!canWriteReqs()){showReqActionError('仅本项目总控会话可以停用或启用要求。');return;}
  const target=r.status==='生效'?'停用':'生效';
  document.querySelectorAll(`[data-req-toggle="${CSS.escape(id)}"]`).forEach(b=>{b.disabled=true;});
  let result=null;
  try{result=await postRequirementSave({id,状态:target});}catch(err){result={ok:false,error:'保存失败：'+((err&&err.message)||String(err))};}
  if(result&&result.ok===true&&Array.isArray(result.projects)){
    adoptBundle(result); clearReqActionError(); reloadAfterSave();
    toast(`${id} ${target==='停用'?'已停用':'已启用'}（账本已落盘）`);
    return;
  }
  if(readbackFailedOf(result)){
    showReqActionError(readbackFailedText(result));
    return;
  }
  document.querySelectorAll(`[data-req-toggle="${CSS.escape(id)}"]`).forEach(b=>{b.disabled=false;});
  showReqActionError((result&&result.error)||'保存失败：服务端没有返回可读原因');
}
async function submitRequirementForm(e){
  e.preventDefault();
  if(reqDialogState.busy||reqDialogState.readOnly||reqDialogState.readbackFailed)return;
  clearReqErrors();
  const text=document.getElementById('reqText').value.trim();
  if(!text){fieldError('reqTextErr','要求正文不能为空');document.getElementById('reqText').focus();return;}
  const editing=reqDialogState.mode==='edit';
  const original=editing&&DATA.requirements[reqDialogState.id]?String(DATA.requirements[reqDialogState.id].text||''):'';
  const unchanged=editing&&text===original;
  if(!unchanged&&text.length>300){fieldError('reqTextErr',`要求正文最多 300 字（当前 ${text.length} 字）${editing?'；只改元数据/关联时请保持旧正文原样':''}`);document.getElementById('reqText').focus();return;}
  const shortRuleText=document.getElementById('reqShortRule').value.trim();
  const shortRuleChars=reqCodePointCount(shortRuleText);
  if(!shortRuleText){fieldError('reqShortRuleErr',`短规则不能为空：请用 1–${REQ_SHORT_LIMIT} 字写清每轮注入的精简规则，尽量短`);document.getElementById('reqShortRule').focus();return;}
  if(shortRuleChars>REQ_SHORT_LIMIT){fieldError('reqShortRuleErr',`短规则最多 ${REQ_SHORT_LIMIT} 字（按 Unicode 码点计，中文、标点、emoji 都算 1 字；当前 ${shortRuleChars} 字，超出 ${shortRuleChars-REQ_SHORT_LIMIT} 字；尽量短，不限总字数与条数）`);document.getElementById('reqShortRule').focus();return;}
  const audiences=getSelectedReqAudiences();
  if(!audiences.length){fieldError('reqAudienceErr','受众至少选一个：总控 / 员工 / 商讨窗');const first=document.querySelector('#reqAudiencePicker input[name="reqAudience"]');if(first)first.focus();return;}
  const strength=getCheckedReqStrength();
  if(!REQ_STRENGTHS.includes(strength)){setReqFormError('约束档位只能是 必须 / 应当 / 可以');return;}
  const scope=getCheckedReqScope();
  if(!['global','scoped','task'].includes(scope)){setReqFormError('请先明确选择适用范围：全局适用 / 指定目标 / 指定任务（不会默认全局）');return;}
  const selectedDisplay=getSelectedReqGoals();
  if(scope==='scoped'&&!DATA.goals.length){fieldError('reqGoalErr','本项目尚无已确认目标树，不能选指定目标；可选全局适用或指定任务');return;}
  if(scope==='scoped'&&!selectedDisplay.length){fieldError('reqGoalErr','已选择「指定目标」，请至少关联一个已确认目标；要全局适用请切换范围');return;}
  const selectedTasks=getSelectedReqTasks();
  if(scope==='task'&&!selectedTasks.length){fieldError('reqTaskErr','已选择「指定任务」，请至少关联一个账本任务；要全局适用请切换范围');return;}
  const note=document.getElementById('reqNote').value.trim();
  if(note.length>120){setReqFormError(`补充说明最多 120 字（当前 ${note.length} 字）`);return;}
  const typeLabel=scope==='global'?'全局':scope==='scoped'?'目标':'任务';
  const payload={要求:text,强度:strength,补充说明:note,短规则:shortRuleText,受众:audiences,适用类型:typeLabel,关联目标:scope==='scoped'?getSelectedReqInternalIds():[],关联环节:scope==='task'?selectedTasks:[]};
  if(editing){
    payload.id=reqDialogState.id;
    const newStatus=document.getElementById('reqStatus').value;
    const current=DATA.requirements[reqDialogState.id];
    if(newStatus!==reqDialogState.originalStatus&&!(current&&current.autoStopped))payload.状态=newStatus;
    /* P298：只改正文确认——正文变化且短规则 trim 后逐字不变时先弹确认；取消不提交、确认才 POST。 */
    const oldShort=current?reqShortRuleOf(current):'';
    if(text!==original&&shortRuleText===oldShort){
      const confirmed=typeof window!=='undefined'&&typeof window.confirm==='function'
        ? window.confirm('本次未修改短规则，下一轮要求块中的文字不变')===true
        : false;
      if(!confirmed)return;
    }
  }
  const saveBtn=document.getElementById('reqSave');
  reqDialogState.busy=true; saveBtn.disabled=true; saveBtn.textContent='保存中…';
  let result=null;
  try{result=await postRequirementSave(payload);}catch(err){result={ok:false,error:'保存失败：'+((err&&err.message)||String(err))};}
  reqDialogState.busy=false;
  if(result&&result.ok===true&&Array.isArray(result.projects)){
    const wasEdit=editing;
    const savedId=result.id||payload.id||'';
    adoptBundle(result);
    closeRequirementDialog();
    clearReqActionError();
    reloadAfterSave();
    toast(`${savedId||'要求'} ${wasEdit?'已保存修改':'已新增'}（账本已落盘）`);
    return;
  }
  /* 失败：保留原数据与表单内容，就地显示服务端可读原因；不 adopt 任何 bundle。 */
  if(readbackFailedOf(result)){
    reqDialogState.readbackFailed=true;
    saveBtn.disabled=true; saveBtn.textContent=reqDialogState.mode==='edit'?'保存修改':'保存要求';
    setReqFormError(readbackFailedText(result));
    toast('可能已写入，先重载核对，勿重复新增');
    return;
  }
  saveBtn.disabled=false; saveBtn.textContent=reqDialogState.mode==='edit'?'保存修改':'保存要求';
  setReqFormError((result&&result.error)||'保存失败：服务端没有返回可读原因');
}
/* ───────────── P186：自动停用要求只能凭用户明确指示走恢复入口（仅本项目总控可代记） ───────────── */
function closeRestoreDialog(){const dlg=document.getElementById('reqRestoreDialog');if(dlg&&dlg.open)dlg.close();}
function openRestoreDialog(id){
  const r=DATA.requirements[id]; if(!r)return;
  if(r.autoStopped!==true){toast('这条要求不是因关联对象结束自动停用的；手工停用照旧走启用即可。');return;}
  if(!canWriteReqs()){showReqActionError('只有本项目总控会话可以记录用户指示并恢复自动停用的要求。');return;}
  const dlg=document.getElementById('reqRestoreDialog'); if(!dlg)return;
  document.getElementById('reqRestoreId').value=id;
  document.getElementById('reqRestoreKicker').textContent='自动停用要求的恢复 · '+id;
  document.getElementById('reqRestoreTitle').textContent='记录用户明确指示恢复 '+id;
  document.getElementById('reqRestoreQuote').value='';
  document.getElementById('reqRestoreRef').value='';
  document.getElementById('reqRestoreReason').value='';
  fieldError('reqRestoreErr','');
  dlg.showModal();
  requestAnimationFrame(()=>document.getElementById('reqRestoreQuote').focus());
}
async function submitRestoreForm(e){
  e.preventDefault();
  const saveBtn=document.getElementById('reqRestoreSave');
  if(saveBtn.disabled)return;
  const id=document.getElementById('reqRestoreId').value.trim();
  const quote=document.getElementById('reqRestoreQuote').value.trim();
  const ref=document.getElementById('reqRestoreRef').value.trim();
  const reason=document.getElementById('reqRestoreReason').value.trim();
  fieldError('reqRestoreErr','');
  if(!id){fieldError('reqRestoreErr','缺少要求编号');return;}
  if(!quote){fieldError('reqRestoreErr','请填写用户明确指示的原话（例如：恢复 R13，这条继续生效）');document.getElementById('reqRestoreQuote').focus();return;}
  if(!ref){fieldError('reqRestoreErr','请填写原话的消息出处，恢复只认用户明确指示');document.getElementById('reqRestoreRef').focus();return;}
  saveBtn.disabled=true; saveBtn.textContent='记录中…';
  let result=null;
  try{result=await postRequirementSave({id,用户原话:quote,出处:ref,原因:reason},'requirement-restore');}catch(err){result={ok:false,error:'恢复失败：'+((err&&err.message)||String(err))};}
  saveBtn.disabled=false; saveBtn.textContent='记录并恢复';
  if(result&&result.ok===true&&Array.isArray(result.projects)){
    adoptBundle(result); closeRestoreDialog(); clearReqActionError(); reloadAfterSave();
    toast(`${id} 已按用户明确指示恢复生效（账本已落盘）`);
    return;
  }
  if(readbackFailedOf(result)){
    saveBtn.disabled=true;
    fieldError('reqRestoreErr',readbackFailedText(result));
    toast('可能已写入，先重载核对，勿重复新增');
    return;
  }
  fieldError('reqRestoreErr',(result&&result.error)||'恢复失败：服务端没有返回可读原因');
}
const SEV_RANK={'高':0,'中':1,'低':2,'未分级':3};
function recordGoalKey(item){return item.goal&&goalById.has(item.goal)?item.goal:UNASSIGNED_GOAL;}
function recordGoalRank(){const rank=new Map(orderedGoals().map((g,i)=>[g.id,i]));rank.set(UNASSIGNED_GOAL,100000);return rank;}
function classificationCounts(rows){const counts={};rows.forEach(d=>{const key=recordGoalKey(d);counts[key]=(counts[key]||0)+1;});return counts;}
const goalSelectOpenSet={debt:new Set(),dec:new Set()};
const goalSelectLast={};
let goalSelectOpen=null;
function goalChildren(id){return orderedGoals().filter(g=>g.parent===id);}
function goalWithinBranch(goalId,rootId){
  let g=goalById.get(goalId),guard=0;
  while(g&&guard++<20){if(g.id===rootId)return true;g=goalById.get(g.parent);}
  return false;
}
function recordMatchesGoal(item,selected){
  if(selected==='all')return true;
  const key=recordGoalKey(item);
  if(selected===UNASSIGNED_GOAL)return key===UNASSIGNED_GOAL;
  if(key===UNASSIGNED_GOAL)return false;
  return goalWithinBranch(key,selected);
}
function goalFilterCounts(rows){
  const counts={};
  for(const g of orderedGoals())counts[g.id]=rows.filter(d=>recordMatchesGoal(d,g.id)).length;
  counts[UNASSIGNED_GOAL]=rows.filter(d=>recordGoalKey(d)===UNASSIGNED_GOAL).length;
  return counts;
}
function goalSelectDom(kind){
  return {trigger:document.getElementById(kind+'GoalTrigger'),menu:document.getElementById(kind+'GoalMenu'),tree:document.getElementById(kind+'GoalTree'),label:document.getElementById(kind+'GoalTriggerLabel'),count:document.getElementById(kind+'GoalTriggerCount')};
}
function goalSelection(kind){return kind==='debt'?state.debtGoals:state.decGoals;}
function goalSubtreeIds(id){
  const ids=[id];
  for(const kid of goalChildren(id))ids.push(...goalSubtreeIds(kid.id));
  return ids;
}
function goalSelectionState(id,selectedSet){
  if(selectedSet.has(id))return 'checked';
  if(goalChildren(id).some(k=>goalSelectionState(k.id,selectedSet)!=='unchecked'))return 'mixed';
  return 'unchecked';
}
function goalCategoryKeys(kind){
  const rows=kind==='debt'?DATA.debts:DATA.decisions;
  const keys=orderedGoals().map(g=>g.id);
  if(rows.some(d=>recordGoalKey(d)===UNASSIGNED_GOAL))keys.push(UNASSIGNED_GOAL);
  return keys;
}
function recordMatchesSelection(item,selected){
  return !selected.length||selected.includes(recordGoalKey(item));
}
function goalTreeRowsHtml(kind,parentId,depth,counts,selected,openSet){
  const selectedSet=new Set(selected);
  return orderedGoals().filter(g=>g.parent===parentId).map(g=>{
    const kids=goalChildren(g.id), expanded=kids.length>0&&openSet.has(g.id);
    const state=goalSelectionState(g.id,selectedSet), checked=state==='checked', mixed=state==='mixed';
    const n=counts[g.id]||0, branch=kids.length?' · 整条分支':'', pickLabel='选择 '+g.id+' '+g.title+(kids.length?' 整条分支':'');
    return `<div class="gs-node">
      <div class="gs-row${checked?' is-checked':''}${mixed?' is-mixed':''}" role="treeitem" aria-level="${depth+1}" aria-checked="${checked?'true':mixed?'mixed':'false'}"${kids.length?` aria-expanded="${expanded}"`:''} data-gs-row="${esc(g.id)}" tabindex="-1" title="${esc(g.id+' '+g.title+'：'+n+' 条'+branch)}" style="--gs-depth:${depth}">
        ${kids.length?`<button type="button" class="gs-caret" data-gs-toggle="${esc(g.id)}" tabindex="-1" aria-expanded="${expanded}" aria-label="${expanded?'收起':'展开'} ${esc(g.id)} 的子目标"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg></button>`:'<span class="gs-caret-spacer" aria-hidden="true"></span>'}
        <input class="gs-check" type="checkbox" value="${esc(g.id)}" ${checked?'checked':''} ${mixed?'data-indeterminate="true"':''} tabindex="-1" aria-label="${esc(pickLabel)}">
        <span class="rd-goal-code">${esc(g.id)}</span><span class="gs-name" title="${esc(g.title)}">${esc(g.title)}</span>
        ${kids.length?`<span class="gs-kids">${kids.length} 项子目标</span>`:''}
        <span class="gs-rowcount" title="${esc(n+' 条'+branch)}">${n}</span>
      </div>
      ${kids.length?`<div class="gs-children" role="group" style="--gs-parent-depth:${depth}" ${expanded?'':'hidden'}>${goalTreeRowsHtml(kind,g.id,depth+1,counts,selected,openSet)}</div>`:''}
    </div>`;
  }).join('');
}
function renderGoalSelector(kind,counts,selectedCount,total,selected,unassignedLabel){
  const dom=goalSelectDom(kind), openSet=goalSelectOpenSet[kind], selectedSet=new Set(selected);
  goalSelectLast[kind]={counts:{...counts},selectedCount,total,selected:[...selected],unassignedLabel};
  const unLabel=unassignedLabel+'目标', unCount=counts[UNASSIGNED_GOAL]||0;
  const categoryKeys=goalCategoryKeys(kind);
  const allActive=!selectedSet.size||(categoryKeys.length>0&&categoryKeys.every(key=>selectedSet.has(key)));
  const fullRoot=selectedSet.size>1?orderedGoals().filter(g=>g.parent==='root').find(root=>{const ids=goalSubtreeIds(root.id);return ids.length===selectedSet.size&&ids.every(key=>selectedSet.has(key));}):null;
  if(allActive)dom.label.textContent='全部目标';
  else if(fullRoot)dom.label.innerHTML=`<b>${esc(fullRoot.id)}</b>${esc(fullRoot.title)}<i class="gs-branch-tag">含子目标</i>`;
  else if(selectedSet.size===1){
    const only=[...selectedSet][0];
    if(only===UNASSIGNED_GOAL)dom.label.textContent=unLabel;
    else{const g=goalById.get(only);dom.label.innerHTML=g?`<b>${esc(g.id)}</b>${esc(g.title)}`:esc(String(only));}
  }else dom.label.textContent=`已选 ${selectedSet.size} 个目标`;
  dom.count.textContent=String(selectedCount);
  const allRow=`<div class="gs-row gs-scope${allActive?' is-checked':''}" role="treeitem" aria-level="1" aria-checked="${allActive}" data-gs-row="all" tabindex="-1" title="不限目标，查看全部记录">
    <span class="gs-caret-spacer" aria-hidden="true"></span>
    <input class="gs-check" type="checkbox" value="all" ${allActive?'checked':''} tabindex="-1" aria-label="全部目标，不限目标筛选">
    <span class="gs-scope-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h9"/></svg></span>
    <span class="gs-option-label">全部目标</span><span class="gs-rowcount" title="${total} 条">${total}</span>
  </div>`;
  const unChecked=selectedSet.has(UNASSIGNED_GOAL), showUn=unCount||unChecked;
  const unRow=showUn?`<div class="gs-separator" role="separator"></div>
    <div class="gs-row gs-scope${unChecked?' is-checked':''}" role="treeitem" aria-level="1" aria-checked="${unChecked}" data-gs-row="${UNASSIGNED_GOAL}" tabindex="-1" title="选择${esc(unLabel)}">
      <span class="gs-caret-spacer" aria-hidden="true"></span>
      <input class="gs-check" type="checkbox" value="${UNASSIGNED_GOAL}" ${unChecked?'checked':''} tabindex="-1" aria-label="${esc(unLabel)}">
      <span class="gs-scope-mark unassigned" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 12h12"/></svg></span>
      <span class="gs-option-label">${esc(unLabel)}</span>${DATA.goals.length?'':`<span class="gs-option-note">项目尚未建立目标树</span>`}<span class="gs-rowcount" title="${unCount} 条">${unCount}</span>
    </div>`:'';
  dom.tree.setAttribute('aria-multiselectable','true');
  dom.tree.innerHTML=`${allRow}<div class="gs-separator" role="separator"></div>${goalTreeRowsHtml(kind,'root',0,counts,selected,openSet)}${unRow}`;
  dom.tree.querySelectorAll('input.gs-check[data-indeterminate="true"]').forEach(el=>{el.indeterminate=true;});
}
function goalSelectVisibleRows(kind){
  const dom=goalSelectDom(kind);
  return dom.menu.hidden?[]:[...dom.tree.querySelectorAll('[data-gs-row]')].filter(el=>el.offsetParent!==null);
}
function focusGoalSelectRow(kind,id,preventScroll=false){
  const dom=goalSelectDom(kind), row=dom.tree.querySelector(`[data-gs-row="${CSS.escape(id)}"]`);
  if(row){row.focus({preventScroll});if(!preventScroll)row.scrollIntoView({block:'nearest'});}
}
function closeGoalSelect(returnFocus){
  const kind=goalSelectOpen; if(!kind)return;
  const dom=goalSelectDom(kind); dom.menu.hidden=true; dom.trigger.setAttribute('aria-expanded','false'); goalSelectOpen=null;
  if(returnFocus)dom.trigger.focus();
}
function openGoalSelect(kind){
  const dom=goalSelectDom(kind); if(!dom.trigger)return;
  if(goalSelectOpen&&goalSelectOpen!==kind)closeGoalSelect(false);
  dom.menu.hidden=false; dom.trigger.setAttribute('aria-expanded','true'); goalSelectOpen=kind;
  const first=goalSelection(kind)[0]||'all';
  requestAnimationFrame(()=>{if(goalSelectOpen===kind)focusGoalSelectRow(kind,first);});
}
function toggleGoalSelect(kind){if(goalSelectOpen===kind)closeGoalSelect(false);else openGoalSelect(kind);}
function toggleGoalBranch(kind,id){
  const dom=goalSelectDom(kind), scroll=dom.tree.scrollTop, set=goalSelectOpenSet[kind];
  if(set.has(id))set.delete(id);else set.add(id);
  const last=goalSelectLast[kind]; if(!last)return;
  renderGoalSelector(kind,last.counts,last.selectedCount,last.total,last.selected,last.unassignedLabel);
  dom.tree.scrollTop=scroll; focusGoalSelectRow(kind,id,true);
}
function refreshRecordView(kind){
  if(kind==='debt'){renderDebts();document.getElementById('debtList').scrollTop=0;}
  else{state.decPage=1;renderDecisions();document.getElementById('decList').scrollTop=0;}
}
function toggleGoalCheck(kind,id){
  const selected=goalSelection(kind), dom=goalSelectDom(kind), scroll=dom.tree.scrollTop;
  if(id==='all')selected.splice(0,selected.length);
  else if(id===UNASSIGNED_GOAL){
    const index=selected.indexOf(id);
    if(index>=0)selected.splice(index,1);else selected.push(id);
  }else{
    const want=goalSelectionState(id,new Set(selected))!=='checked';
    for(const key of goalSubtreeIds(id)){
      const index=selected.indexOf(key);
      if(want){if(index<0)selected.push(key);}else if(index>=0)selected.splice(index,1);
    }
    let parent=goalById.get(id)?.parent;
    while(parent&&parent!=='root'){
      const allKids=goalChildren(parent).every(k=>selected.includes(k.id));
      const index=selected.indexOf(parent);
      if(allKids){if(index<0)selected.push(parent);}else if(index>=0)selected.splice(index,1);
      parent=goalById.get(parent)?.parent;
    }
  }
  refreshRecordView(kind);
  dom.tree.scrollTop=scroll; focusGoalSelectRow(kind,id,true);
}
function recordGroupHeaderHtml(key,count,kind,visibleCount){
  const un=key===UNASSIGNED_GOAL, label=kind==='debt'?'关联待核':'未归类';
  const g=un?null:goalById.get(key);
  const title=un?(kind==='debt'?'关联待核（未归入正式目标）':'尚未归类目标'):g.title;
  const note=un?(DATA.goals.length?(kind==='debt'?'缺关联目标、目标未确认或状态未知/冲突，不归入任何目标':'结论与影响面未点到可归属的环节'):'项目尚未建立目标树'):'';
  return `<header class="record-group-head">
    ${un?`<span class="rg-badge unassigned">${esc(label)}</span>`:`<span class="rg-badge${g.parent==='root'?' top':''}">${esc(g.id)}</span>`}
    <span class="rg-title" title="${esc(title)}">${esc(title)}</span>${un?`<span class="rg-note">${esc(note)}</span>`:''}
    <span class="rg-count">${visibleCount!=null&&visibleCount<count?`本页 ${visibleCount} / 共 <b>${count}</b> 条`:`共 <b>${count}</b> 条`}</span>
  </header>`;
}
function renderGroupedRecords(rows,kind,cardFn,totals){
  const parts=[];
  for(let i=0;i<rows.length;){
    const key=recordGoalKey(rows[i]), items=[];
    while(i<rows.length&&recordGoalKey(rows[i])===key){items.push(rows[i]);i++;}
    const total=totals?totals[key]||items.length:items.length;
    parts.push(`<section class="record-group" data-record-group="${esc(key)}">${recordGroupHeaderHtml(key,total,kind,totals?items.length:null)}${items.map(cardFn).join('')}</section>`);
  }
  return parts.join('');
}
function renderDebts(){
  if(DATA.readError){
    document.getElementById('debtCount').textContent='读不到本项目';
    document.getElementById('debtTotal').textContent='—';
    document.getElementById('debtGoalTriggerLabel').textContent='全部目标';
    document.getElementById('debtGoalTriggerCount').textContent='—';
    document.getElementById('debtList').innerHTML=`<div class="empty-state data-error"><b>读不到待处理</b>${esc(DATA.readError)}。不展示任何账本内容。</div>`;
    return;
  }
  const cat=state.debtCat||'all';
  const q=state.debtQ.trim().toLowerCase(), f=state.debtSev, selected=state.debtGoals;
  const base=DATA.debts.filter(d=>{
    if(f!=='all'&&d.severity!==f)return false;
    if(cat==='可办'){if(d.actionable!==true)return false;}
    else if(cat!=='all'&&(d['分类']||'关联待核')!==cat)return false;
    if(q){const g=goalById.get(d.goal);const hay=(d.id+' '+d.title+' '+d.text+' '+d.batch+' '+d.task+' '+d.type+' '+d.impact+' '+d.nextStep+' '+d.detail+' '+d.sourceStage+' '+d.goalInternalId+' '+(d['分类']||'')+' '+(d.actionable===true?'可办':'')+' '+(g?g.id+' '+g.title:'')+(d.goal?'':' 关联待核 未归属')).toLowerCase();if(!hay.includes(q))return false;}
    return true;
  });
  const proj=DATA.debtProjection&&DATA.debtProjection.counts?DATA.debtProjection.counts:null;
  const counts=proj||{open:DATA.debts.length,candidate:DATA.debts.filter(d=>d['分类']==='在途候选').length,historical:DATA.debts.filter(d=>d['分类']==='历史留存').length,unverified:DATA.debts.filter(d=>(d['分类']||'关联待核')==='关联待核').length,actionable:DATA.debts.filter(d=>d.actionable===true).length};
  const catDefs=[['all','全部',''],['在途候选','在途候选','candidate'],['历史留存','历史留存','historical'],['关联待核','关联待核','unverified'],['可办','可办','actionable']];
  const catBar=`<div class="debt-proj" data-debt-projection="">
    <div class="segmented" role="group" aria-label="按四类投影筛选待处理" data-debt-catbar="">${catDefs.map(([key,label,countKey])=>`<button class="seg-btn${cat===key?' on':''}" type="button" data-debt-cat="${esc(key)}">${esc(label)}${countKey?` <span class="muted">${counts[countKey]}</span>`:''}</button>`).join('')}</div>
    <span class="muted" data-debt-counts="">未清${counts.open}条｜在途候选${counts.candidate}｜历史留存${counts.historical}｜关联待核${counts.unverified}｜可办${counts.actionable}</span>
  </div>`;
  const rank=recordGoalRank();
  const rows=base.filter(d=>recordMatchesSelection(d,selected)).sort((a,b)=>(rank.get(recordGoalKey(a))-rank.get(recordGoalKey(b)))||(SEV_RANK[a.severity]-SEV_RANK[b.severity])||b.id.localeCompare(a.id,'zh',{numeric:true}));
  renderGoalSelector('debt',goalFilterCounts(base),rows.length,base.length,selected,'关联待核');
  const groupCount=new Set(rows.map(recordGoalKey)).size;
  document.getElementById('debtCount').innerHTML=`按目标分组 · 显示 <b>${rows.length}</b> / ${DATA.debts.length} 条待处理${groupCount?` · ${groupCount} 个分类`:''}`;
  if(!rows.length){document.getElementById('debtList').innerHTML=catBar+(DATA.debts.length?'<div class="empty-state"><b>没有符合条件的待处理</b>换个分类、分级、目标或关键词再试。</div>':'<div class="empty-state"><b>这个项目没有未清的待处理</b>账本里没有状态为未清的挂账记录。</div>');return;}
  const card=d=>{
    const cls=d.severity==='中'?'mid':d.severity==='低'?'low':d.severity==='高'?'high':'none';
    const structured=!!(String(d.title||'').trim()||String(d.type||'').trim()||String(d.impact||'').trim()||String(d.nextStep||'').trim()||String(d.detail||'').trim());
    const typeTag=d.type?`<span class="debt-tag">${esc(d.type)}</span>`:'';
    const catTag=d['分类']?`<span class="debt-tag" data-debt-category="${esc(d['分类'])}">${esc(d['分类'])}</span>`:'';
    const actTag=d.actionable===true?'<span class="debt-tag" data-debt-actionable="true">可办</span>':'';
    const sourceMeta=d.sourceStage?`　来源 ${esc(d.sourceStage)}`:'';
    const meta=d.batch?`批次 ${esc(d.batch)} · ${esc(d.status)}${sourceMeta}`:`${esc(d.status)}${sourceMeta}`;
    const body=structured
      ?`<p class="debt-title">${esc(d.title||cleanDebt(d.text))}</p>${d.impact?`<p class="debt-field"><span class="debt-field-label">影响</span>${esc(d.impact)}</p>`:''}${d.nextStep?`<p class="debt-field"><span class="debt-field-label">下一步</span>${esc(d.nextStep)}</p>`:''}${d.detail?`<details class="debt-detail"><summary>细节</summary><div class="debt-detail-body">${esc(d.detail)}</div></details>`:''}`
      :`<p class="debt-text">${esc(cleanDebt(d.text))}</p>`;
    return `<article class="debt-card" tabindex="0" role="button" data-debt="${esc(d.id)}" data-debt-class="${esc(d['分类']||'关联待核')}" data-debt-actionable="${d.actionable===true?'true':'false'}" aria-label="查看待处理 ${esc(d.id)}">
      <div class="debt-sev ${cls}">${d.severity==='未分级'?'未分级':esc(d.severity)}</div>
      <div class="debt-main"><div class="debt-top"><span class="debt-id">${esc(d.id)}</span>${typeTag}${catTag}${actTag}${d.goal?goalPillHtml(d.goal):''}<span class="debt-meta">${meta}</span></div>${body}</div>
      <span class="debt-arrow" aria-hidden="true">›</span>
    </article>`;
  };
  document.getElementById('debtList').innerHTML=catBar+renderGroupedRecords(rows,'debt',card,null);
}
/* ───────────── P215 R28：决策记录长页（按目标/按时间、日期分组吸顶、安全高亮搜索、可点引用） ───────────── */
const DEC_VIEWS=['goal','time'];
const DEC_DIRS=['desc','asc'];
const DEC_ISO_DATE=/^\d{4}-\d{2}-\d{2}$/u;
const DEC_LONG_TEXT=120;
const DEC_SNIPPET_SPAN=140;
const DEC_URL_KEYS=['decView','decDir','decQ','decStart','decEnd'];
let decUrlReady=false;
let decRefCache={data:null,maps:null};
function decKeywords(){
  const raw=String(state.decQ??'').replace(/[\s\u3000]+/gu,' ').trim();
  return raw?raw.split(' ').filter(Boolean):[];
}
function decRegexEsc(text){return String(text).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
function decValidDate(value){
  if(!DEC_ISO_DATE.test(value))return false;
  const [y,m,d]=value.split('-').map(Number);
  if(y<1900||y>9999||m<1||m>12||d<1||d>31)return false;
  const dt=new Date(Date.UTC(y,m-1,d));
  return dt.getUTCFullYear()===y&&dt.getUTCMonth()===m-1&&dt.getUTCDate()===d;
}
function decDateFilterState(){
  const start=String(state.decStart??'').trim(), end=String(state.decEnd??'').trim();
  if(!start&&!end)return {start:'',end:'',error:''};
  if(start&&!decValidDate(start))return {start:'',end:'',error:'起始日期无效：请使用 YYYY-MM-DD 格式的有效日期'};
  if(end&&!decValidDate(end))return {start:'',end:'',error:'结束日期无效：请使用 YYYY-MM-DD 格式的有效日期'};
  if(start&&end&&start>end)return {start:'',end:'',error:'起始日期不能晚于结束日期，请调整日期范围'};
  return {start,end,error:''};
}
function decNum(id){const m=/^D(\d+)$/iu.exec(String(id??''));return m?Number(m[1]):-1;}
function decDateOf(d){const v=String(d&&d.date||'');return DEC_ISO_DATE.test(v)?v:'';}
function decWeekday(date){
  const dt=new Date(date+'T00:00:00Z');
  if(Number.isNaN(dt.getTime()))return '';
  return '周'+'日一二三四五六'[dt.getUTCDay()];
}
function decGoalLinksOf(d){
  const byId=new Map();
  const push=(id,title)=>{
    const key=String(id??'');
    if(!key||key===UNASSIGNED_GOAL||byId.has(key))return;
    const g=goalById.get(key);
    byId.set(key,{id:key,title:(g&&g.title)||String(title||'')});
  };
  if(d.goal&&goalById.has(d.goal))push(d.goal,'');
  if(Array.isArray(d.relatedGoals))for(const gid of d.relatedGoals)push(gid,'');
  if(Array.isArray(d.goalLinks))for(const link of d.goalLinks)if(link&&typeof link==='object')push(link.id,link.title);
  return [...byId.values()].filter(item=>item.title||goalById.has(item.id));
}
function decPrimaryGoalOf(d){return d.goal&&goalById.has(d.goal)?goalById.get(d.goal):null;}
function decRelatedGoalsOf(d){const primary=decPrimaryGoalOf(d);return decGoalLinksOf(d).filter(item=>!primary||item.id!==primary.id);}
function decRefMaps(){
  if(decRefCache.data!==DATA||!decRefCache.maps){
    const maps={P:new Map(),R:new Map(),D:new Map(),G:new Map()};
    for(const key of Object.keys(tasks||{}))maps.P.set(String(key).toUpperCase(),key);
    for(const key of Object.keys((DATA&&DATA.requirements)||{}))maps.R.set(String(key).toUpperCase(),key);
    for(const item of (DATA&&DATA.decisions)||[])maps.D.set(String(item.id).toUpperCase(),item.id);
    for(const g of (DATA&&DATA.goals)||[])maps.G.set(String(g.id).toUpperCase(),g.id);
    decRefCache={data:DATA,maps};
  }
  return decRefCache.maps;
}
function decLookup(type,rawId){
  const kind=String(type||'').toUpperCase();
  const maps=decRefMaps(), m=maps[kind];
  if(!m)return null;
  let key=String(rawId??'').toUpperCase();
  if(!key.startsWith(kind))key=kind+key;
  return m.get(key)||null;
}
function decRefTokens(text,selfId){
  const s=String(text??''), out=[];
  const re=/([PRDG])(\d+(?:\.\d+)?)/gi;
  let m;
  while((m=re.exec(s))){
    const start=m.index, end=start+m[0].length;
    const before=start>0?s[start-1]:'', after=end<s.length?s[end]:'';
    if(before&&/[A-Za-z0-9_]/u.test(before))continue;
    if(after&&/[A-Za-z0-9_]/u.test(after))continue;
    const type=m[1].toUpperCase(), canonical=decLookup(type,m[2]);
    const isSelf=type==='D'&&selfId&&canonical&&String(canonical).toUpperCase()===String(selfId).toUpperCase();
    out.push({type,id:canonical||type+m[2],start,end,clickable:!!canonical&&!isSelf});
  }
  return out;
}
function decSearchHaystack(d){
  const primary=decPrimaryGoalOf(d);
  const parts=[d.id,d.date,d.batch,d.text,d.impact];
  parts.push(primary?primary.id+' '+primary.title:(DATA.goals.length?'未归类 尚未归类目标':'未归类 尚未建立目标树'));
  for(const link of decGoalLinksOf(d))parts.push(link.id+' '+link.title);
  if(Array.isArray(d.goalRefs))parts.push(d.goalRefs.join(' '));
  for(const ref of decRefTokens(String(d.text??'')+' '+String(d.impact??''),d.id))parts.push(ref.id);
  return parts.filter(v=>v!==undefined&&v!==null&&String(v)!=='').join('\n').toLowerCase();
}
function decMatchesKeywords(d,tokens){
  if(!tokens.length)return true;
  const hay=decSearchHaystack(d);
  return tokens.every(kw=>hay.includes(kw.toLowerCase()));
}
function decHighlightRanges(text,tokens){
  const s=String(text??''), ranges=[];
  if(!tokens||!tokens.length)return ranges;
  for(const kw of tokens){
    if(!kw)continue;
    let re=null;
    try{re=new RegExp(decRegexEsc(kw),'giu');}catch(_){continue;}
    let m, guard=0;
    while((m=re.exec(s))&&guard++<20000){
      if(!m[0].length){re.lastIndex+=1;continue;}
      ranges.push([m.index,m.index+m[0].length]);
    }
  }
  return ranges;
}
function decMergeRanges(ranges){
  const sorted=ranges.filter(r=>r[1]>r[0]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const out=[];
  for(const r of sorted){
    const last=out[out.length-1];
    if(last&&r[0]<=last[1]){if(r[1]>last[1])last[1]=r[1];}
    else out.push([r[0],r[1]]);
  }
  return out;
}
/* 先按原文切区间，再逐段转义并包 mark/button；任何原文 HTML 都只作为文字出现。 */
function decRenderRange(text,from,to,tokens,selfId){
  const s=String(text??'');
  const highlights=decMergeRanges(decHighlightRanges(s,tokens).filter(r=>r[1]>from&&r[0]<to).map(r=>[Math.max(r[0],from),Math.min(r[1],to)]));
  const refs=decRefTokens(s,selfId).filter(r=>r.clickable&&r.start<to&&r.end>from).map(r=>({...r,start:Math.max(r.start,from),end:Math.min(r.end,to)}));
  const bounds=new Set([from,to]);
  for(const r of highlights){bounds.add(r[0]);bounds.add(r[1]);}
  for(const r of refs){bounds.add(r.start);bounds.add(r.end);}
  const points=[...bounds].sort((a,b)=>a-b);
  let html='';
  for(let i=0;i<points.length-1;i++){
    const a=points[i], b=points[i+1];
    if(a>=b)continue;
    const chunk=s.slice(a,b);
    if(!chunk)continue;
    let inner=esc(chunk);
    if(highlights.some(r=>r[0]<=a&&r[1]>=b))inner=`<mark class="dec-hit">${inner}</mark>`;
    const ref=refs.find(r=>r.start<=a&&r.end>=b);
    if(ref)inner=`<button type="button" class="dec-ref dec-ref-${esc(ref.type.toLowerCase())}" data-dec-ref="${esc(ref.type)}" data-dec-ref-id="${esc(ref.id)}" title="查看 ${esc(ref.id)}">${inner}</button>`;
    html+=inner;
  }
  return html;
}
function decSnippetWindow(s,tokens,selfId){
  const hits=decMergeRanges(decHighlightRanges(s,tokens));
  if(!hits.length)return null;
  const len=s.length, first=hits[0], last=hits[hits.length-1];
  if(Array.from(s).length<=DEC_LONG_TEXT&&first[0]<=24)return null;
  let start, end;
  if(last[1]-first[0]<=DEC_SNIPPET_SPAN){start=first[0]-28;end=last[1]+76;}
  else{start=first[0]-28;end=first[1]+96;}
  start=Math.max(0,start); end=Math.min(len,end);
  const refs=decRefTokens(s,selfId).filter(r=>r.clickable);
  let changed=true, guard=0;
  while(changed&&guard++<24){
    changed=false;
    for(const [a,b] of hits){
      if(a<start&&b>start){start=a;changed=true;}
      if(a<end&&b>end){end=b;changed=true;}
    }
    for(const r of refs){
      if(r.start<start&&r.end>start){start=r.start;changed=true;}
      if(r.start<end&&r.end>end){end=r.end;changed=true;}
    }
    if(start>0&&/[\uD800-\uDBFF]/u.test(s[start-1]||'')&&/[\uDC00-\uDFFF]/u.test(s[start]||'')){start-=1;changed=true;}
    if(end<len&&/[\uD800-\uDBFF]/u.test(s[end-1]||'')&&/[\uDC00-\uDFFF]/u.test(s[end]||'')){end+=1;changed=true;}
    start=Math.max(0,start); end=Math.min(len,end);
  }
  if(start<=0&&end>=len)return null;
  return {start,end};
}
function decFieldHtml(text,tokens,selfId,field){
  const s=String(text??'');
  if(!s)return '';
  const full=()=>decRenderRange(s,0,s.length,tokens,selfId);
  if(!tokens.length)return full();
  const win=decSnippetWindow(s,tokens,selfId);
  if(!win)return full();
  const prefix=win.start>0?'…':'', suffix=win.end<s.length?'…':'';
  const snippet=`${prefix}${decRenderRange(s,win.start,win.end,tokens,selfId)}${suffix}`;
  return `<span class="dec-snippet" data-dec-snippet="${esc(field)}">${snippet}</span><details class="dec-full" data-dec-full="${esc(field)}"><summary>展开完整原文</summary><div class="dec-full-body">${full()}</div></details>`;
}
function decGoalButtonHtml(item,extraClass=''){
  return `<button type="button" class="dec-ref dec-goal-ref${extraClass?' '+extraClass:''}" data-dec-goal="${esc(item.id)}" title="在目标图中查看 ${esc(item.id+' '+item.title)}"><b>${esc(item.id)}</b><span>${esc(item.title)}</span></button>`;
}
function decisionCardHtml(d,tokens){
  const primary=decPrimaryGoalOf(d), related=decRelatedGoalsOf(d);
  const primaryItem=primary?{id:primary.id,title:primary.title}:null;
  const goalHtml=primaryItem?decGoalButtonHtml(primaryItem):`<span class="dec-unassigned">${DATA.goals.length?'未归类 · 尚未归类目标':'未归类 · 尚未建立目标树'}</span>`;
  const relatedHtml=related.length?`<div class="dec-also"><b>兼及目标</b>${related.map(item=>decGoalButtonHtml(item)).join('')}</div>`:'';
  const impactHtml=d.impact?`<div class="dec-impact"><b>影响面</b>${decFieldHtml(d.impact,tokens,d.id,'impact')}</div>`:'';
  return `<article class="decision-card" tabindex="0" role="button" data-decision="${esc(d.id)}" data-dec-date="${esc(d.date||'')}" data-dec-primary="${esc(primary?primary.id:UNASSIGNED_GOAL)}" aria-label="查看决策 ${esc(d.id)}">
    <div class="dec-top"><span class="dec-id">${esc(d.id)}</span><span class="dec-date">${esc(d.date||'日期未记录')}</span><span class="dec-batch">批次 ${esc(d.batch||'—')}</span><span class="dec-goal-line">${goalHtml}</span></div>
    <div class="dec-text">${decFieldHtml(d.text,tokens,d.id,'text')}</div>
    ${impactHtml}
    ${relatedHtml}
    <span class="dec-more">查看完整决策 →</span>
  </article>`;
}
function decGoalGroupHeaderHtml(key,count){
  const un=key===UNASSIGNED_GOAL;
  if(un){
    const title=DATA.goals.length?'尚未归类目标':'尚未建立目标树';
    const note=DATA.goals.length?'结论与影响面没有点到可归属于现有目标的员工环节，保持未归类，不强行分配。':'这个项目还没有正式目标树，决策保持未归类。';
    return `<header class="record-group-head dec-goal-head" data-dec-goal-head="${esc(UNASSIGNED_GOAL)}"><span class="rg-badge unassigned">未归类</span><span class="rg-title dec-goal-title">${esc(title)}</span><span class="rg-note">${esc(note)}</span><span class="rg-count">共 <b>${count}</b> 条</span></header>`;
  }
  const g=goalById.get(key);
  return `<header class="record-group-head dec-goal-head" data-dec-goal-head="${esc(key)}"><span class="rg-badge${g&&g.parent==='root'?' top':''}">${esc(g?g.id:key)}</span><span class="rg-title dec-goal-title" title="${esc((g?g.id:key)+' '+((g&&g.title)||''))}">${esc((g&&g.title)||'')}</span><span class="rg-count">共 <b>${count}</b> 条</span></header>`;
}
function decDateHeaderHtml(key,count){
  const valid=!!key;
  return `<header class="record-group-head dec-date-head" data-dec-date-head="${esc(key)}" data-dec-day-count="${count}"><span class="rg-badge dec-date-badge">${esc(valid?key:'日期未记录')}</span>${valid?`<span class="dec-weekday">${esc(decWeekday(key))}</span>`:''}<span class="rg-count">${valid?'当日':'共'} <b>${count}</b> 条</span></header>`;
}
function decCompareSameDay(a,b){
  const diff=decNum(b.id)-decNum(a.id);
  if(diff)return diff;
  return String(a.id).localeCompare(String(b.id),'en');
}
function syncDecisionControls(){
  const dirBox=document.getElementById('decDirFilter');
  if(dirBox)dirBox.hidden=state.decView!=='time';
  const mark=(rootId,selector,key,value)=>{
    const root=document.getElementById(rootId);
    if(!root||typeof root.querySelectorAll!=='function')return;
    root.querySelectorAll(selector).forEach(b=>{
      const on=b.dataset[key]===value;
      b.classList.toggle('on',on);
      b.setAttribute('aria-pressed',on?'true':'false');
    });
  };
  mark('decViewFilter','[data-dec-view]','decView',state.decView);
  mark('decDirFilter','[data-dec-dir]','decDir',state.decDir);
}
function syncDecUrl(){
  if(!decUrlReady)return;
  try{
    const hist=window.history;
    if(!hist||typeof hist.replaceState!=='function')return;
    const url=new URL(window.location.href);
    const params=url.searchParams;
    if(state.decView==='goal')params.delete('decView');else params.set('decView',state.decView);
    if(state.decDir==='desc')params.delete('decDir');else params.set('decDir',state.decDir);
    if(state.decQ)params.set('decQ',state.decQ);else params.delete('decQ');
    if(state.decStart)params.set('decStart',state.decStart);else params.delete('decStart');
    if(state.decEnd)params.set('decEnd',state.decEnd);else params.delete('decEnd');
    hist.replaceState(null,'',url.pathname+url.search+url.hash);
  }catch(_){}
}
function applyDecUrlState(){
  let params=null;
  try{params=new URLSearchParams((window.location&&window.location.search)||'');}catch(_){params=null;}
  if(!params)return;
  let touched=false;
  const view=params.get('decView'); if(DEC_VIEWS.includes(view)){state.decView=view;touched=true;}
  const dir=params.get('decDir'); if(DEC_DIRS.includes(dir)){state.decDir=dir;touched=true;}
  const q=params.get('decQ');
  if(typeof q==='string'&&q){state.decQ=q;const input=document.getElementById('decSearch');if(input){input.value=q;const clear=input.parentElement&&input.parentElement.querySelector('.search-clear');if(clear)clear.classList.add('show');}touched=true;}
  const start=params.get('decStart');
  if(typeof start==='string'&&start){state.decStart=start;const input=document.getElementById('decStart');if(input)input.value=start;touched=true;}
  const end=params.get('decEnd');
  if(typeof end==='string'&&end){state.decEnd=end;const input=document.getElementById('decEnd');if(input)input.value=end;touched=true;}
  if(touched)renderDecisions();
}
function setDecView(view){
  if(!DEC_VIEWS.includes(view)||state.decView===view)return;
  state.decView=view; state.decPage=1; renderDecisions();
  const list=document.getElementById('decList'); if(list)list.scrollTop=0;
}
function setDecDir(dir){
  if(!DEC_DIRS.includes(dir)||state.decDir===dir)return;
  state.decDir=dir; state.decPage=1; renderDecisions();
  const list=document.getElementById('decList'); if(list)list.scrollTop=0;
}
function refreshDecisionFilters(){
  state.decPage=1; renderDecisions();
  const list=document.getElementById('decList'); if(list)list.scrollTop=0;
}
function resetDecisionFilters(){
  state.decQ=''; state.decStart=''; state.decEnd=''; state.decDateError=''; state.decGoals.length=0; state.decPage=1;
  const search=document.getElementById('decSearch');
  if(search){search.value='';const clear=search.parentElement&&search.parentElement.querySelector('.search-clear');if(clear)clear.classList.remove('show');}
  for(const id of ['decStart','decEnd']){const input=document.getElementById(id);if(input)input.value='';}
  renderDecisions();
  const list=document.getElementById('decList'); if(list)list.scrollTop=0;
}
function openDecGoal(id){
  const gid=String(id??'');
  if(!gid||!goalById.has(gid)){toast('目标不存在或当前不可查看');return false;}
  setInspectorOpen(false);
  setView('map',{skipSettle:true});
  selectGoal(gid);
  return true;
}
/* P218/R32：决策记录引用 R# 时，在要求列表里滚动到对应卡片、聚焦并只高亮该卡；再次跳转先清旧高亮。 */
function clearReqJumpTarget(){
  const list=document.getElementById('reqList');
  if(!list||typeof list.querySelectorAll!=='function')return;
  list.querySelectorAll('.is-jump-target').forEach(el=>el.classList.remove('is-jump-target'));
}
function locateRequirementCard(id){
  clearReqJumpTarget();
  const list=document.getElementById('reqList');
  if(!list||typeof list.querySelector!=='function')return null;
  const target=list.querySelector(`[data-req-card="${CSS.escape(String(id))}"]`);
  if(!target)return null;
  target.classList.add('is-jump-target');
  if(typeof target.focus==='function')target.focus({preventScroll:true});
  if(typeof target.scrollIntoView==='function')target.scrollIntoView({block:'center',inline:'nearest'});
  return target;
}
function activateDecRef(type,rawId){
  const kind=String(type||'').toUpperCase(), id=decLookup(kind,rawId);
  if(!id){toast('引用的记录不存在或当前不可查看');return false;}
  if(kind==='G')return openDecGoal(id);
  if(kind==='P'){
    setView('stages',{keepInspector:true});
    openTask(id);
    return true;
  }
  if(kind==='R'){
    state.reqScope='all'; state.reqAudience='all'; state.reqStrength='all'; state.reqStatus='all'; state.reqQ='';
    const search=document.getElementById('reqSearch');
    if(search){search.value='';const clear=search.parentElement&&search.parentElement.querySelector('.search-clear');if(clear)clear.classList.remove('show');}
    for(const [groupId,attr] of [['reqScopeFilter','reqScope'],['reqAudienceFilter','reqAudience'],['reqStrengthFilter','reqStrength'],['reqStatusFilter','reqStatus']]){
      const box=document.getElementById(groupId);
      if(box&&typeof box.querySelectorAll==='function')box.querySelectorAll('.seg-btn').forEach(b=>b.classList.toggle('on',b.dataset[attr]==='all'));
    }
    setView('requirements',{keepInspector:true});
    state.inspect={kind:'requirement',id};
    renderInspector();
    locateRequirementCard(id);
    return true;
  }
  if(kind==='D'){
    if(state.view!=='decisions')setView('decisions',{keepInspector:true});
    state.inspect={kind:'decision',id};
    renderInspector();
    return true;
  }
  return false;
}
function renderDecisions(){
  syncDecisionControls();
  const list=document.getElementById('decList');
  if(DATA.readError){
    document.getElementById('decCount').textContent='读不到本项目';
    document.getElementById('decSummaryTags').innerHTML='';
    document.getElementById('decGoalTriggerLabel').textContent='全部目标';
    document.getElementById('decGoalTriggerCount').textContent='—';
    list.innerHTML=`<div class="empty-state data-error"><b>读不到决策记录</b>${esc(DATA.readError)}。不展示任何账本内容。</div>`;
    const errEl=document.getElementById('decDateError'); if(errEl){errEl.textContent='';errEl.hidden=true;}
    for(const id of ['decPrev','decNext','decFirst','decLast','decPageInput'])document.getElementById(id).disabled=true;
    document.getElementById('decPageInfo').textContent='没有匹配的记录';
    document.getElementById('decPageTotal').textContent='1';
    return;
  }
  const tokens=decKeywords();
  const dateFilter=decDateFilterState();
  state.decDateError=dateFilter.error;
  const errEl=document.getElementById('decDateError');
  if(errEl){errEl.textContent=dateFilter.error;errEl.hidden=!dateFilter.error;}
  for(const [id,bad] of [['decStart',dateFilter.error&&/起始日期/.test(dateFilter.error)],['decEnd',dateFilter.error&&/结束日期/.test(dateFilter.error)]]){
    const input=document.getElementById(id); if(input){if(bad)input.setAttribute('aria-invalid','true');else input.removeAttribute('aria-invalid');}
  }
  syncDecUrl();
  const base=DATA.decisions.filter(d=>{
    if(!decMatchesKeywords(d,tokens))return false;
    if(dateFilter.start||dateFilter.end){
      const day=decDateOf(d);
      if(!day)return false;
      if(dateFilter.start&&day<dateFilter.start)return false;
      if(dateFilter.end&&day>dateFilter.end)return false;
    }
    return true;
  });
  const rows=base.filter(d=>recordMatchesSelection(d,state.decGoals));
  renderGoalSelector('dec',goalFilterCounts(base),rows.length,base.length,state.decGoals,'未归类');
  /* P215：长记录页单页完整展示，分页控件保留在模板中但隐藏，不再截断 250 条记录。 */
  state.decPages=1; state.decPage=1;
  const dates=DATA.decisions.map(d=>d.date).filter(Boolean).sort();
  document.getElementById('decSummaryTags').innerHTML=`<span class="req-tag ok">共 ${DATA.decisions.length} 条</span>${dates.length?`<span class="req-tag may">${esc(dates[0])} 至 ${esc(dates[dates.length-1])}</span>`:''}${rows.length!==DATA.decisions.length?`<span class="req-tag may">当前显示 ${rows.length} 条</span>`:''}`;
  const pager=document.getElementById('decPager'); if(pager)pager.hidden=true;
  for(const id of ['decPrev','decNext','decFirst','decLast','decPageInput'])document.getElementById(id).disabled=true;
  document.getElementById('decPageTotal').textContent='1';
  const pageInput=document.getElementById('decPageInput');
  pageInput.value='1';
  pageInput.classList.remove('invalid');
  document.getElementById('decPageInfo').textContent=rows.length?`共 ${rows.length} 条 · 单页完整展示`:'没有匹配的记录';
  list.dataset.decView=state.decView; list.dataset.decDir=state.decDir;
  list.dataset.decVisible=String(rows.length); list.dataset.decTotal=String(DATA.decisions.length);
  list.setAttribute('data-dec-view',state.decView);
  list.setAttribute('data-dec-dir',state.decDir);
  if(!rows.length){
    list.innerHTML=DATA.decisions.length?'<div class="empty-state"><b>没有符合条件的决策</b>调整关键词、日期范围或目标筛选，或点「重置筛选」恢复全部。</div>':'<div class="empty-state"><b>这个项目还没有决策记录</b>账本里尚未登记决策。</div>';
    document.getElementById('decCount').innerHTML=`${state.decView==='time'?'按时间分组':'按目标分组'} · 找到 <b>0</b> / ${DATA.decisions.length} 条记录`;
    return;
  }
  const original=new Map(DATA.decisions.map((d,i)=>[d.id,i]));
  const stable=(a,b)=>decCompareSameDay(a,b)||((original.get(a.id)??0)-(original.get(b.id)??0));
  let html='', groupCount=0;
  if(state.decView==='time'){
    const sorted=[...rows].sort((a,b)=>{
      const da=decDateOf(a), db=decDateOf(b);
      if(da!==db){if(!da)return 1;if(!db)return -1;return state.decDir==='asc'?da.localeCompare(db):db.localeCompare(da);}
      return stable(a,b);
    });
    const order=[], map=new Map();
    for(const d of sorted){const key=decDateOf(d);if(!map.has(key)){map.set(key,[]);order.push(key);}map.get(key).push(d);}
    groupCount=order.length;
    html=order.map(key=>{
      const items=map.get(key);
      return `<section class="record-group dec-date-group" data-record-group="date:${esc(key)}" data-dec-date="${esc(key)}" data-dec-count="${items.length}">${decDateHeaderHtml(key,items.length)}${items.map(d=>decisionCardHtml(d,tokens)).join('')}</section>`;
    }).join('');
  }else{
    const rank=recordGoalRank();
    const sorted=[...rows].sort((a,b)=>{
      const ra=rank.has(recordGoalKey(a))?rank.get(recordGoalKey(a)):100000;
      const rb=rank.has(recordGoalKey(b))?rank.get(recordGoalKey(b)):100000;
      if(ra!==rb)return ra-rb;
      const da=decDateOf(a), db=decDateOf(b);
      if(da!==db){if(!da)return 1;if(!db)return -1;return db.localeCompare(da);}
      return stable(a,b);
    });
    const order=[], map=new Map();
    for(const d of sorted){const key=recordGoalKey(d);if(!map.has(key)){map.set(key,[]);order.push(key);}map.get(key).push(d);}
    groupCount=order.length;
    html=order.map(key=>{
      const items=map.get(key);
      return `<section class="record-group dec-goal-group" data-record-group="${esc(key)}" data-dec-goal-group="${esc(key)}" data-dec-count="${items.length}">${decGoalGroupHeaderHtml(key,items.length)}${items.map(d=>decisionCardHtml(d,tokens)).join('')}</section>`;
    }).join('');
  }
  const dirLabel=state.decView==='time'?(state.decDir==='asc'?' · 最早在前':' · 最新在前'):'';
  document.getElementById('decCount').innerHTML=`${state.decView==='time'?'按时间分组':'按目标分组'} · 找到 <b>${rows.length}</b> / ${DATA.decisions.length} 条记录${groupCount?` · ${groupCount} 个${state.decView==='time'?'日期':'目标'}分组`:''}${dirLabel}`;
  list.innerHTML=html;
}
/* P227：只读计划投影（P260 起在计划树视图的计划条目卡展示）。来源与承接环节只在真实存在时可点；不渲染任何写控件。 */
function planRefHtml(kind,rawId,text,extraClass){
  const id=decLookup(kind,rawId);
  if(!id)return '';
  return `<button type="button" class="plan-link${extraClass?' '+extraClass:''}" data-plan-ref="${esc(kind)}" data-plan-ref-id="${esc(id)}" title="查看 ${esc(id)}">${esc(text||id)}</button>`;
}
function planSourceHtml(p){
  const parts=[];
  const req=String(p['来源要求']??'').trim();
  if(req)parts.push(planRefHtml('R',req,req)||`<span class="plan-link-missing">${esc(req)}</span>`);
  const goal=String(p['来源目标']??'').trim();
  if(goal)parts.push(planRefHtml('G',goal,goal)||`<span class="plan-link-missing">${esc(goal)}</span>`);
  return parts.length?parts.join(' '):'<span class="plan-source-empty">无</span>';
}
function planStatusHtml(p){
  const status=String(p['状态']??'');
  let text=status||'—';
  if(status==='已排单'){
    const raw=String(p['承接环节']??'').trim();
    if(raw)text=`已排单 ${decLookup('P',raw)||raw}`;
  }
  const tone=status==='待办'?'todo':status==='已排单'?'scheduled':status==='完成'?'done':'dropped';
  return `<span class="plan-status ${tone}" data-plan-status="${esc(status)}">${esc(text)}</span>`;
}
function planItemHtml(p){
  const id=String(p['编号']??''), action=String(p['动作']??''), status=String(p['状态']??'');
  const stage=String(p['承接环节']??'').trim();
  const stageHtml=stage?`<span class="plan-meta-item" data-plan-stage><span class="plan-meta-label">承接环节</span> ${planRefHtml('P',stage,stage)||esc(stage)}</span>`:'';
  const updated=String(p['更新时间']??'').trim();
  const when=updated?(shortDateTime(updated)||updated):'—';
  return `<article class="plan-item" data-plan-item data-plan-id="${esc(id)}" data-plan-status="${esc(status)}">
    <div class="plan-item-head"><b class="plan-id">${esc(id)}</b><span class="plan-action">${esc(action)}</span>${planStatusHtml(p)}</div>
    <div class="plan-meta"><span class="plan-meta-item" data-plan-source><span class="plan-meta-label">来源</span> ${planSourceHtml(p)}</span>${stageHtml}<span class="plan-meta-item" data-plan-updated><span class="plan-meta-label">更新时间</span> ${esc(when)}</span></div>
  </article>`;
}
function planGroupHtml(g){
  const kind=String(g&&g.kind||'unclassified'), label=String(g&&g.label||'');
  const items=Array.isArray(g&&g.items)?g.items:[];
  let head='', extra='';
  if(kind==='requirement'){
    const id=decLookup('R',label);
    const r=id&&DATA.requirements?DATA.requirements[id]:null;
    head=id?planRefHtml('R',id,id,'plan-group-link'):`<span class="goal-pill plan-group-label">${esc(label||'来源要求未记录')}</span>`;
    if(r){const rule=reqShortRuleOf(r)||r.text||'';if(rule)extra=`<span class="plan-group-title">${esc(rule)}</span>`;}
  }else if(kind==='goal'){
    const id=decLookup('G',label);
    const gItem=id?goalById.get(id):null;
    head=id?planRefHtml('G',id,id,'plan-group-link'):`<span class="goal-pill plan-group-label">${esc(label||'来源目标不可用')}</span>`;
    if(gItem&&gItem.title)extra=`<span class="plan-group-title">${esc(gItem.title)}</span>`;
  }else{
    head='<span class="goal-pill plan-group-label">未归类</span>';
  }
  return `<section class="plan-group" data-plan-group="${esc(g&&g.key||kind)}" data-plan-group-kind="${esc(kind)}">
    <header class="plan-group-head">${head}${extra}<span class="plan-group-count">${items.length} 条</span></header>
    <div class="plan-group-body">${items.map(planItemHtml).join('')}</div>
  </section>`;
}
function planGroupsOfPlans(plans){
  const groups=[], seen=new Map();
  for(const p of plans){
    let kind='unclassified',label='未归类',key='unclassified';
    const req=String(p['来源要求']??'').trim(), goal=String(p['来源目标']??'').trim();
    if(req){kind='requirement';label=req;key='requirement:'+req;}
    else if(goal){kind='goal';label=goal;key='goal:'+goal;}
    if(!seen.has(key)){const g={key,kind,label,items:[]};seen.set(key,g);groups.push(g);}
    seen.get(key).items.push(p);
  }
  return groups;
}
function planEntriesHtml(plansArg,groupsArg){
  const rawPlans=Array.isArray(plansArg)?plansArg:(Array.isArray(DATA&&DATA.plans)?DATA.plans:[]);
  const plans=rawPlans.filter(p=>p&&String(p['状态']??'')==='待办');
  let groups=Array.isArray(groupsArg)?groupsArg:(Array.isArray(DATA&&DATA.planGroups)?DATA.planGroups:[]);
  groups=groups.map(g=>{
    const items=Array.isArray(g&&g.items)?g.items.filter(p=>p&&String(p['状态']??'')==='待办'):[];
    return Object.assign({},g||{}, {items});
  }).filter(g=>g.items.length>0);
  if(!groups.length&&plans.length)groups=planGroupsOfPlans(plans);
  if(!plans.length)return '<div class="plan-empty">暂无待办事项；开工或取消后移出，历史保留在回看</div>';
  return groups.map(planGroupHtml).join('');
}
function renderRecap(){
  const feed=document.getElementById('recapFeed'), nowBtn=document.getElementById('recapNowOpen'), watchBtn=document.getElementById('recapWatchOpen');
  if(DATA.readError){
    document.getElementById('recapCount').textContent='读不到本项目';
    feed.innerHTML=`<div class="empty-state data-error"><b>读不到回看事实</b>${esc(DATA.readError)}。不展示任何账本内容。</div>`;
    document.getElementById('recapNowBig').textContent='读不到本项目'; document.getElementById('recapNowText').textContent=''; nowBtn.hidden=true;
    document.getElementById('recapWatchBig').textContent='读不到本项目'; document.getElementById('recapWatchText').textContent=''; watchBtn.hidden=true;
    return;
  }
  const r=DATA.recap||{};
  const recent=Array.isArray(r.recent)?r.recent:[];
  const read=r.checkpointsRead||{ok:true,reason:'',badLines:0};
  document.getElementById('recapCount').innerHTML=`关键动态 <b>${recent.length}</b> 条${read.ok===false?' · 读不到检查点':(r.badLines?` · 跳过 ${r.badLines} 行坏行`:'')}`;
  feed.innerHTML=recent.length?recent.map(ev=>{
    const isPlan=ev.kind==='plan';
    const t=isPlan?null:tasks[ev.id], clickable=!!t;
    const tag=clickable?'article':'div';
    return `<${tag} class="recap-item"${clickable?` tabindex="0" role="button" data-recap-task="${esc(ev.id)}" aria-label="查看 ${esc(ev.id)} ${esc(t.name)}"`:''}>
      <span class="recap-time">${esc(shortDateTime(ev.at)||ev.at||'')}</span><span class="recap-mark ${isPlan?'plan':(clickable?taskDot(t.status):'void')}" aria-hidden="true"></span>
      <div class="recap-body"><h3>${esc(ev.text||'')}</h3><div class="recap-sub"><span>${ev.kind==='checkpoint'?'检查点':isPlan?'计划':'环节状态'}</span>${clickable?`<span>${esc(taskStatusLabel(t.status))}</span>`:''}</div></div>
    </${tag}>`;
  }).join(''):'<div class="empty-state recap-empty"><b>还没有动态</b>这个项目暂时没有状态迁移或检查点记录。</div>';
  const m=r.mainline||null;
  document.getElementById('recapNowBig').textContent=m?`${m.id} ${m.name}`:'现在没有在跑的环节';
  let nowText='账本里没有未通过且未作废的环节。';
  if(m){
    const parts=[taskStatusLabel(m.state)];
    if(m.openedAt)parts.push(`开窗 ${shortDateTime(m.openedAt)}`);
    if(read.ok===false)parts.push(`读不到检查点：${read.reason||''}`);
    else if(m.checkpoint)parts.push(`最新检查点 ${shortDateTime(m.checkpoint.at)}：${m.checkpoint.summary||''}`);
    else parts.push('还没有本轮检查点');
    nowText=parts.filter(Boolean).join(' · ');
  }
  document.getElementById('recapNowText').textContent=nowText;
  const main=mainlineGoal();
  nowBtn.hidden=!main; nowBtn.textContent='展开当前主线';
  const watch=Array.isArray(r.watch)?r.watch:[];
  document.getElementById('recapWatchBig').textContent=watch.length?`${watch.length} 条要留意`:'暂时没有要留意的';
  document.getElementById('recapWatchText').textContent=watch.length?watch.map(item=>item.text).filter(Boolean).join('；'):(read.ok===false?`读不到检查点：${read.reason||''}`:'没有已收工、检查点超时或派单超时未汇报的环节。');
  watchBtn.hidden=!DATA.debts.length; watchBtn.textContent='去看待处理';
}
function openMainline(){
  const main=mainlineGoal(); if(!main)return;
  setView('map',{skipSettle:true}); if(!isExpanded(main.id))state.expanded=[...state.expanded,main.id]; state.inspect={kind:'goal',id:main.id}; renderInspector(); draw();
  requestAnimationFrame(()=>focusNodes([main.id,'detail-'+main.id],null));
}

/* ───────────── P260：计划树只读视图（计划树界面演示稿的内容区与脚本原样并入） ─────────────
   数据只来自已注入的 DATA.planTree（目标/环节/队列/计数）与 DATA.plans / DATA.planGroups；
   切目标只在本地过滤，不发网络请求、不重读账本。整页只读，无任何写操作。 */
const NW = 136, NGAP = 6, ZPAD = 16, ZEMPTY = 152, STAGGER = 74;
const INDENT = 14, FW = 164;
function planTreeTs(iso){ const t=iso?new Date(iso).getTime():NaN; return Number.isFinite(t)?t:NaN; }
function planTreeShortTime(iso){
  if(!iso)return '—';
  const s=String(iso);
  if(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/u.test(s))return s.slice(5,10)+' '+s.slice(11,16);
  const d=new Date(s); if(!Number.isFinite(d.getTime()))return '—';
  const p=n=>String(n).padStart(2,'0');
  return p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function planTreeFullTime(iso){
  if(!iso)return '—';
  const s=String(iso);
  if(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/u.test(s))return s.slice(0,10)+' '+s.slice(11,16);
  const d=new Date(s); if(!Number.isFinite(d.getTime()))return '—';
  const p=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+':'+p(d.getMinutes());
}
function planTreeCmpTime(a,b){
  const ta=planTreeTs(a), tb=planTreeTs(b);
  const va=Number.isFinite(ta)?ta:Infinity, vb=Number.isFinite(tb)?tb:Infinity;
  return va===vb?0:va-vb;
}
function planTreeDotClass(g){
  if(!g)return 'active';
  if(g.status==='active')return 'active';
  if(g.status==='achieved')return 'done';
  if(g.status==='abandoned')return 'abandoned';
  if(g.status==='adjusted')return 'adjusted';
  return 'active';
}
function planTreeStatusTagClass(g){
  if(!g)return 'src';
  if(g.status==='achieved')return 'ok';
  if(g.status==='active')return 'goal';
  if(g.status==='adjusted')return 'adjusted';
  if(g.status==='abandoned')return 'abandoned';
  return 'src';
}
function planTreeSnapshotMs(pt){
  const raw=(pt&&pt.snapshotAt)||(DATA&&DATA.meta&&DATA.meta.snapshotAt)||'';
  const t=raw?new Date(raw).getTime():NaN;
  return Number.isFinite(t)?t:Date.now();
}
function planTreeMinutes(from,to){
  if(!from||!to)return null;
  const a=new Date(from).getTime(), b=(typeof to==='number')?to:new Date(to).getTime();
  if(!Number.isFinite(a)||!Number.isFinite(b))return null;
  return Math.max(0,Math.round((b-a)/60000));
}
function planTreeModel(){
  const pt=(DATA&&DATA.planTree&&typeof DATA.planTree==='object')?DATA.planTree:{};
  const rawGoals=Array.isArray(pt.goals)?pt.goals:[];
  const rawStages=Array.isArray(pt.stages)?pt.stages:[];
  const rawQueue=Array.isArray(pt.queue)?pt.queue:[];
  const counts=Object.assign({activeGoals:0,achievedGoals:0,doing:0,accepting:0,queued:0},pt.counts&&typeof pt.counts==='object'?pt.counts:{});
  const snapshotMs=planTreeSnapshotMs(pt);
  const idSet=new Set(rawGoals.filter(g=>g&&g.id).map(g=>String(g.id)));
  const goals=rawGoals.filter(g=>g&&g.id).map(g=>{
    const id=String(g.id);
    const parentId=String(g.parentId??'');
    const status=String(g.status||'active');
    return {
      key:id, number:String(g.number??''),
      parent:(parentId&&idSet.has(parentId)&&parentId!==id)?parentId:null,
      short:String(g.title??''), title:String(g.title??''), source:String(g.origin??''), status,
      statusLabel:String(g.statusLabel||STATUS_LABEL[status]||status),
      createdAt:String(g.createdAt??''), kou:String(g.acceptance??'')
    };
  });
  const goalSet=new Set(goals.map(g=>g.key));
  const stages=rawStages.filter(s=>s&&s.id).map(s=>{
    const rawPhase=String(s.phase||'other');
    const phase=['done','doing','accepting','other'].includes(rawPhase)?rawPhase:'other';
    const rawGoal=String(s.goalId??'');
    const goal=rawGoal&&goalSet.has(rawGoal)?rawGoal:'';
    const openedAt=String(s.openedAt??''), finishedAt=String(s.finishedAt??'');
    const row={
      key:String(s.id), id:String(s.id), title:String(s.name??''), goal, phase,
      status:phase==='done'?'done':phase==='doing'?'running':phase==='accepting'?'review':'other',
      rawStatus:String(s.status??''), start:openedAt, end:finishedAt, win:String(s.shortWindow??''),
      openedAt, finishedAt, durationMin:null, elapsedMin:null, waitedMin:null
    };
    if(phase==='done')row.durationMin=planTreeMinutes(openedAt,finishedAt);
    if(phase==='doing')row.elapsedMin=planTreeMinutes(openedAt,snapshotMs);
    if(phase==='accepting')row.waitedMin=planTreeMinutes(finishedAt||openedAt,snapshotMs);
    return row;
  });
  const queue=rawQueue.filter(Boolean).map((q,index)=>{
    const rawGoal=String(q.goalId??'');
    const waitedMs=Number.isFinite(q.waitedMs)&&q.waitedMs>=0?q.waitedMs:0;
    return {
      key:String(q.ticketId||('q'+index)), ticketId:String(q.ticketId??''),
      goal:goalSet.has(rawGoal)?rawGoal:'',
      pos:Number.isInteger(q.position)&&q.position>0?q.position:index+1,
      title:String(q.title??''), waitedMs, waitedMin:Math.max(0,Math.round(waitedMs/60000))
    };
  });
  return {
    ok:pt.ok!==false, reason:String(pt.reason??''), snapshotAt:String(pt.snapshotAt??''), snapshotMs,
    goals, stages, queue, counts, goalByKey:new Map(goals.map(g=>[g.key,g]))
  };
}
function planTreeKids(model,key){return model.goals.filter(g=>g.parent===key);}
function planTreePath(model,key){
  const out=[]; let cur=model.goalByKey.get(key); let guard=0;
  while(cur&&guard++<100){out.unshift(cur);cur=cur.parent?model.goalByKey.get(cur.parent):null;}
  return out;
}
function planTreeSubtreeKeys(model,key){
  const out=[], seen=new Set();
  (function walk(k){
    if(!k||seen.has(k))return;
    seen.add(k);
    if(!model.goalByKey.has(k))return;
    out.push(k);
    planTreeKids(model,k).forEach(c=>walk(c.key));
  })(key);
  return out;
}
function planTreeSortDone(list){return list.slice().sort((a,b)=>planTreeCmpTime(a.end,b.end)||String(a.id).localeCompare(String(b.id)));}
function planTreeSortRunning(list){return list.slice().sort((a,b)=>planTreeCmpTime(a.start,b.start)||String(a.id).localeCompare(String(b.id)));}
function planTreeSortReview(list){return list.slice().sort((a,b)=>planTreeCmpTime(a.end,b.end)||String(a.id).localeCompare(String(b.id)));}
function planTreeViewOf(model,key){
  const g=model.goalByKey.get(key)||null;
  const keys=g?planTreeSubtreeKeys(model,key):[];
  const set=new Set(keys);
  const stages=g?model.stages.filter(s=>set.has(s.goal)):[];
  const kids=g?planTreeKids(model,key):[];
  const desc=g?model.goals.filter(x=>x.key!==key&&set.has(x.key)):[];
  return {
    g, keys, stages, kids, desc,
    done:planTreeSortDone(stages.filter(s=>s.phase==='done')),
    running:planTreeSortRunning(stages.filter(s=>s.phase==='doing')),
    review:planTreeSortReview(stages.filter(s=>s.phase==='accepting')),
    queue:model.queue.filter(q=>set.has(q.goal)).sort((a,b)=>a.pos-b.pos||String(a.key).localeCompare(String(b.key))),
    other:stages.filter(s=>s.phase==='other')
  };
}
function planTreeUnassignedLists(model){
  const all=model.stages.filter(s=>s.goal==='');
  return {
    all,
    done:planTreeSortDone(all.filter(s=>s.phase==='done')),
    running:planTreeSortRunning(all.filter(s=>s.phase==='doing')),
    review:planTreeSortReview(all.filter(s=>s.phase==='accepting')),
    queue:[]
  };
}
function planTreeHierarchyView(model,v){
  const u=planTreeUnassignedLists(model);
  return {
    ...v,
    done:planTreeSortDone(v.done.concat(u.done)),
    running:planTreeSortRunning(v.running.concat(u.running)),
    review:planTreeSortReview(v.review.concat(u.review)),
    queue:v.queue,
    other:v.other.concat(u.all.filter(s=>s.phase==='other'))
  };
}
function planTreeUnassignedView(model){
  const u=planTreeUnassignedLists(model);
  if(!u.all.length)return null;
  return {
    g:{key:'',short:'未归属目标',title:'未归属目标',source:'',status:'unassigned',statusLabel:'未归属',createdAt:'',kou:''},
    keys:[],stages:u.all,kids:[],desc:[],done:u.done,running:u.running,review:u.review,queue:[],other:u.all.filter(s=>s.phase==='other')
  };
}
function renderPlanOverview(model){
  const el=document.getElementById('overview'); if(!el)return;
  const c=model.counts||{};
  const cells=[
    ['blue',Number(c.activeGoals)||0,'进行中目标'],
    ['green',Number(c.achievedGoals)||0,'已达成目标'],
    ['blue',Number(c.doing)||0,'正在进行'],
    ['amber',Number(c.accepting)||0,'待验收'],
    ['',Number(c.queued)||0,'排队']
  ];
  el.innerHTML=cells.map(c=>'<div class="ov '+c[0]+'"><b>'+c[1]+'</b><span>'+c[2]+'</span></div>').join('');
}
function planTreeNodeHTML(model,g){
  const kids=planTreeKids(model,g.key);
  const collapsed=!!planTreeState.collapsed[g.key];
  const sel=planTreeState.goalKey===g.key;
  const own=model.stages.filter(s=>s.goal===g.key).length+model.queue.filter(q=>q.goal===g.key).length;
  const sub=kids.length?kids.length+' 项':own+' 项';
  const cntTitle=kids.length?'下级目标 '+kids.length+' 个':'环节与排队 '+own+' 项';
  let html='<div class="tline'+(sel?' sel':'')+'">'+
    (kids.length
      ?'<button type="button" class="tcaret" data-caret="'+esc(g.key)+'" title="'+(collapsed?'展开':'折叠')+'">'+(collapsed?'▸':'▾')+'</button>'
      :'<span class="tcaret leaf"></span>')+
    '<button type="button" class="tmain" data-goal="'+esc(g.key)+'" title="'+esc(g.title)+'">'+
      '<i class="tdot '+planTreeDotClass(g)+'"></i>'+
      '<span class="tname">'+esc(g.short)+'</span>'+
      '<span class="tcnt" title="'+esc(cntTitle)+'">'+esc(sub)+'</span>'+
    '</button></div>';
  if(kids.length&&!collapsed)html+='<div class="tchildren">'+kids.map(k=>planTreeNodeHTML(model,k)).join('')+'</div>';
  return html;
}
function renderPlanTreeTree(model){
  const el=document.getElementById('tree'); if(!el)return;
  const roots=model.goals.filter(g=>!g.parent);
  el.innerHTML=roots.length?roots.map(g=>planTreeNodeHTML(model,g)).join(''):'<div class="drawer-note">暂无已确认目标</div>';
}
function renderPlanTreeGoalSide(model){
  const el=document.getElementById('goalSide'); if(!el)return;
  const key=planTreeState.goalKey;
  const v=key?planTreeViewOf(model,key):null;
  if(!v||!v.g){el.innerHTML='<div class="sg-title">当前目标</div><div class="drawer-note">暂无目标</div>';return;}
  const g=v.g;
  const doneCount=v.done.length;
  const rows=[
    ['g','已完成环节',doneCount],
    ['b','正在进行',v.running.length],
    ['a','待验收',v.review.length],
    ['','排队',v.queue.length],
    ['','包含下级目标',v.desc.length]
  ];
  el.innerHTML='<div class="sg-title">当前目标</div>'+
    '<div class="sg-row"><span>来源</span><b>'+esc(g.source||'—')+'</b></div>'+
    '<div class="sg-row"><span>状态</span><b>'+esc(g.statusLabel)+'</b></div>'+
    '<div class="sg-row"><span>创建</span><b>'+esc(planTreeFullTime(g.createdAt))+'</b></div>'+
    '<div class="sg-stats">'+rows.map(r=>'<div class="sg-stat '+r[0]+'"><span>'+r[1]+'</span><b>'+r[2]+'</b></div>').join('')+'</div>';
}
function planStageNodeHTML(model,s){
  const timeIso=s.phase==='doing'?s.start:(s.end||s.start);
  const g=model.goalByKey.get(s.goal);
  let kind='', metaParts=[];
  if(s.phase==='done'){
    kind='✓ 完成';
    if(s.win)metaParts.push('窗 '+s.win);
    if(s.durationMin!==null)metaParts.push(Math.max(1,s.durationMin)+' 分');
  }else if(s.phase==='doing'){
    kind='● 进行';
    if(s.win)metaParts.push('窗 '+s.win);
    if(s.elapsedMin!==null)metaParts.push('已跑 '+s.elapsedMin+' 分');
  }else if(s.phase==='accepting'){
    kind='◐ 待验收';
    if(s.win)metaParts.push('窗 '+s.win);
    if(s.waitedMin!==null)metaParts.push('已等 '+s.waitedMin+' 分');
  }else{
    kind='· 其它';
    if(s.win)metaParts.push('窗 '+s.win);
  }
  const meta=metaParts.length
    ?metaParts.map(x=>'<span>'+esc(x)+'</span>').join('<span class="sep">·</span>')
    :'<span>—</span>';
  const startTxt=s.openedAt?planTreeFullTime(s.openedAt):'—';
  const endTxt=s.finishedAt?' → '+planTreeFullTime(s.finishedAt):'';
  const tip=s.id+' '+(s.title||'')+'\n开窗 '+startTxt+endTxt+'\n目标：'+(g?g.title:'未归属目标')+'\n点开看只读详情';
  const timeTxt=planTreeShortTime(timeIso);
  return '<button type="button" class="node '+s.status+'" data-kind="stage" data-id="'+esc(s.id)+'" data-time="'+esc(timeTxt)+'" title="'+esc(tip)+'">'+
    '<div class="n-top"><span class="n-kind">'+kind+'</span><span class="n-time">'+esc(timeTxt)+'</span></div>'+
    '<div class="n-title"><span class="n-id">'+esc(s.id)+'</span>'+esc(s.title||'')+'</div>'+
    '<div class="n-meta">'+meta+'</div></button>';
}
function planQueueNodeHTML(model,q){
  const g=model.goalByKey.get(q.goal);
  const waited=q.waitedMin+' 分';
  const tip='第 '+q.pos+' 位：'+(q.title||'')+'\n已等 '+waited+'\n目标：'+(g?g.title:'未归属目标');
  return '<button type="button" class="node queue" data-kind="queue" data-qkey="'+esc(q.key)+'" data-pos="'+q.pos+'" data-time="第 '+q.pos+' 位" title="'+esc(tip)+'">'+
    '<div class="n-top"><span class="n-kind">⋯ 排队</span><span class="n-time">已等 '+esc(waited)+'</span></div>'+
    '<div class="n-title">'+esc(q.title||'（未命名票据）')+'</div>'+
    '<div class="n-meta"><span>待派单 · 窗未开</span></div></button>';
}
/* 最底层目标：单目标四区阶梯带 */
function leafZonesHTML(model,v){
  const zs=[
    ['done','已完成区',v.done.map(s=>planStageNodeHTML(model,s))],
    ['running','正在进行区',v.running.map(s=>planStageNodeHTML(model,s))],
    ['review','待验收区',v.review.map(s=>planStageNodeHTML(model,s))],
    ['queue','排队区',v.queue.map(q=>planQueueNodeHTML(model,q))]
  ];
  return zs.map(function(z,i){
    const count=z[2].length;
    const w=count?count*NW+(count-1)*NGAP+ZPAD:ZEMPTY;
    const body=count?z[2].join(''):'<div class="zone-empty">暂无</div>';
    return '<section class="zone '+z[0]+'" style="width:'+w+'px">'+
      '<div class="zone-head"><i class="dot '+z[0]+'"></i><span>'+z[1]+'</span><b>'+count+'</b></div>'+
      '<div class="zone-body" style="padding-top:'+(i*STAGGER)+'px">'+body+'</div></section>';
  }).join('');
}
function decorateRails(root){
  if(!root||typeof root.querySelectorAll!=='function')return;
  const bands=root.querySelectorAll('.band');
  Array.prototype.forEach.call(bands,function(band){
    const br=band.getBoundingClientRect();
    const nodes=band.querySelectorAll('.node[data-time]');
    Array.prototype.forEach.call(nodes,function(node){
      const nr=node.getBoundingClientRect();
      const x=nr.left+nr.width/2-br.left;
      ['top','bottom'].forEach(function(pos){
        const pill=document.createElement('span');
        pill.className='rail-pill '+pos;
        pill.style.left=x+'px';
        pill.textContent=node.getAttribute('data-time');
        band.appendChild(pill);
      });
    });
  });
}
function planTreeRows(model,key,includeUnassigned){
  const rows=[];
  if(key){
    (function walk(k,depth,root){
      const g=model.goalByKey.get(k); if(!g)return;
      rows.push({g:g,depth:depth,root:root,unassigned:false});
      planTreeKids(model,k).forEach(function(c){walk(c.key,depth+1,false);});
    })(key,0,true);
  }
  if(includeUnassigned&&model.stages.some(s=>s.goal==='')){
    rows.push({g:{key:'',short:'未归属目标',title:'未归属目标',source:'',status:'unassigned',statusLabel:'未归属',createdAt:''},depth:0,root:false,unassigned:true,config:{}});
  }
  return rows;
}
function hierarchyHTML(model,v,W,opts){
  const HEADH=24, ROWH=74, GBW=136;
  const rows=(opts&&Array.isArray(opts.rows))?opts.rows.slice():planTreeRows(model,v.g.key,true);
  const byKey={};
  rows.forEach(function(r,i){r.i=i;byKey[r.g.key]=r;});
  rows.forEach(function(r){r.indent=Math.min(r.depth,2)*INDENT;r.bw=GBW;});

  /* 已完成段：目标块 → 本目标完成环节 → 分支点 → 下级目标块 */
  const childX={};
  let maxRight=0;
  rows.forEach(function(r){
    r.goalX=(r.root||r.unassigned)?10:(childX[r.g.key]!==undefined?childX[r.g.key]:10);
    r.done=v.done.filter(s=>s.goal===r.g.key);
    let x=r.goalX+r.bw+(r.root?18:10);
    r.doneX=r.done.map(function(){const px=x;x+=NW+NGAP;return px;});
    let last=r.goalX+r.bw;
    if(r.done.length)last=r.doneX[r.doneX.length-1]+NW;
    r.lastRight=last;
    if(last>maxRight)maxRight=last;
    const kids=planTreeKids(model,r.g.key);
    if(kids.length){
      r.forkX=last+20;
      kids.forEach(function(k){childX[k.key]=r.forkX+16;});
    }
  });

  /* 后三段：已完成段右边依次排 正在进行 / 待验收 / 排队，每行同列起排 */
  const zones=[
    {id:'running',label:'正在进行区',list:v.running},
    {id:'review',label:'待验收区',list:v.review},
    {id:'queue',label:'排队区',list:v.queue}
  ];
  let cursor=maxRight+18;
  zones.forEach(function(z){
    z.start=cursor+28;
    z.maxCount=0;
    rows.forEach(function(r){
      const list=z.list.filter(s=>s.goal===r.g.key);
      r[z.id]=list;
      r[z.id+'X']=list.map(function(_,i){return z.start+i*(NW+NGAP);});
      if(list.length>z.maxCount)z.maxCount=list.length;
    });
    const width=z.maxCount?z.maxCount*NW+(z.maxCount-1)*NGAP+16:104;
    z.end=z.start+width;
    cursor=z.end;
  });
  let total=cursor+16;
  if(total<W)total=W;
  const H=HEADH+rows.length*ROWH+6;

  /* 段标题与虚线分隔（在时间线内部，随线横向滚动） */
  let labels='<div class="hz" style="left:12px"><i class="dot done"></i><span>已完成区</span><b>'+v.done.length+'</b></div>';
  let seps='';
  zones.forEach(function(z){
    labels+='<div class="hz" style="left:'+z.start+'px"><i class="dot '+z.id+'"></i><span>'+z.label+'</span><b>'+z.list.length+'</b></div>';
    seps+='<i class="zsep" style="left:'+(z.start-14)+'px"></i>';
  });

  let links='';
  let rowsHtml='';
  rows.forEach(function(r){
    const top=HEADH+r.i*ROWH;
    const titleTip=r.unassigned?'未归属目标':(r.g.title+'（'+(r.g.source||'来源未记录')+'，设定于 '+planTreeFullTime(r.g.createdAt)+'）');
    rowsHtml+='<div class="hrow2" style="top:'+top+'px;height:'+ROWH+'px;width:'+total+'px'+(r.i===0?';border-top:0':'')+'">'+
      '<button type="button" class="gblock'+(r.root?' sel':'')+(r.unassigned?' unassigned':'')+'" data-kind="'+(r.unassigned?'unassigned':'goal')+'" data-goal="'+esc(r.g.key)+'" style="margin-left:'+r.goalX+'px;left:'+r.indent+'px;width:'+r.bw+'px" title="'+esc(titleTip)+'">'+
        '<div class="gb-top"><span class="gb-kind">'+(r.unassigned?'◆ 未归属':'◆ 设定目标')+'</span><span class="gb-time">'+(r.unassigned?'':esc(planTreeShortTime(r.g.createdAt)))+'</span></div>'+
        '<div class="gb-name">'+(r.depth?'<span class="gb-lv">↳</span>':'')+esc(r.unassigned?'未归属目标':r.g.short)+'</div>'+
      '</button>';
    r.done.forEach(function(s,k){
      rowsHtml+='<span class="npos" style="left:'+r.doneX[k]+'px">'+planStageNodeHTML(model,s)+'</span>';
    });
    ['running','review','queue'].forEach(function(zid){
      const list=r[zid], xs=r[zid+'X'];
      list.forEach(function(s,k){
        const node=zid==='queue'?planQueueNodeHTML(model,s):planStageNodeHTML(model,s);
        rowsHtml+='<span class="npos" style="left:'+xs[k]+'px">'+node+'</span>';
      });
    });
    rowsHtml+='</div>';

    const kids=planTreeKids(model,r.g.key);
    if(kids.length){
      const py=top+ROWH/2;
      const cys=kids.map(k=>HEADH+byKey[k.key].i*ROWH+ROWH/2);
      const ys=cys.concat([py]);
      let d='M '+(r.lastRight+3)+' '+py+' H '+r.forkX;
      d+=' M '+r.forkX+' '+Math.min.apply(null,ys)+' V '+Math.max.apply(null,ys);
      kids.forEach(function(k){
        const cr=byKey[k.key];
        const cy=HEADH+cr.i*ROWH+ROWH/2;
        const cx=cr.goalX;
        d+=' M '+r.forkX+' '+cy+' H '+(cx-8);
        d+=' M '+(cx-8)+' '+(cy-4)+' L '+(cx-1)+' '+cy+' L '+(cx-8)+' '+(cy+4);
      });
      links+='<path d="'+d+'"/>';
    }
  });

  return '<div class="hier-scroll" id="hierScroll"><div class="hier-band" style="width:'+total+'px;height:'+H+'px">'+
    '<svg class="hlink" width="'+total+'" height="'+H+'" viewBox="0 0 '+total+' '+H+'" aria-hidden="true">'+links+'</svg>'+
    labels+seps+'<i class="frozen" style="height:'+(H-HEADH)+'px"></i>'+rowsHtml+
    '</div></div>';
}
function planTreeLegendHtml(hasKids,hasGoal){
  return '<span class="lg done">✓ 完成</span><span class="lg running">● 进行</span><span class="lg review">◐ 待验收</span>'+
    '<span class="lg queue">⋯ 排队</span><span class="lg goal-set">◆ 设定目标</span>'+
    '<span class="lg-tip">'+(hasKids
      ?'目标块跟着时间线走，滑到最左缘后钉在虚线左边的固定栏里；连线是到下级目标的分支；四段按 已完成 → 正在进行 → 待验收 → 排队'
      :(hasGoal?'上下两条线上的胶囊是节点的时刻；四个区从上到下完全错开':'目标树暂无可展示目标；已有环节按未归属行显示'))+'</span>';
}
function planTreeRenderTimeline(model,keepScroll){
  const key=planTreeState.goalKey;
  const v=key?planTreeViewOf(model,key):null;
  const g=v&&v.g?v.g:null;
  const hasKids=!!(g&&v.kids.length>0);
  const unassigned=model.stages.filter(s=>s.goal==='');
  const prev=document.getElementById(hasKids?'hierScroll':'bandScroll');
  const sx=keepScroll&&prev?prev.scrollLeft:0;
  const headEl=document.getElementById('tlHead'), bandEl=document.getElementById('bandRegion');
  const legendEl=document.getElementById('planLegend'), hintEl=document.getElementById('scrollHint');
  if(!headEl||!bandEl||!legendEl)return;
  if(!g){
    const unassignedView=unassigned.length?planTreeUnassignedView(model):null;
    if(unassignedView){
      headEl.innerHTML='<div class="crumbs"><b>未归属目标</b><span class="scope">· 未归属目标的环节按阶段显示</span></div>'+
        '<div class="gh-title"><h2>未归属目标</h2><span class="tag src">没有挂到已确认目标</span></div>'+
        '<div class="tl-kou"><b>说明</b>这些环节没有归属到已确认目标，按阶段分别列出，不丢失数据。</div>';
      const W=bandEl.clientWidth||900;
      bandEl.innerHTML=hierarchyHTML(model,unassignedView,W,{rows:planTreeRows(model,'',true)});
    }else{
      const reason=(DATA&&DATA.readError)?`读不到本项目：${DATA.readError}。不展示任何账本内容。`:(model.reason||'这个项目还没有已确认的目标树，计划树暂无可展示的目标。');
      headEl.innerHTML='<div class="crumbs"><b>计划树</b><span class="scope">· 只读</span></div>'+
        '<div class="gh-title"><h2>计划树</h2></div>';
      bandEl.innerHTML='<div class="pt-empty"><b>暂无目标</b>'+esc(reason)+'</div>';
    }
    legendEl.innerHTML=planTreeLegendHtml(false,false);
    if(hintEl)hintEl.hidden=true;
    return;
  }
  const path=planTreePath(model,g.key);
  const crumbs=path.map(function(p,i){
    return i===path.length-1
      ?'<b>'+esc(p.short)+'</b>'
      :'<button type="button" class="crumb-btn" data-goal="'+esc(p.key)+'">'+esc(p.short)+'</button>';
  }).join('<i class="crumb-sep">›</i>');
  const scope=hasKids?'· 含下级 '+v.desc.length+' 个目标；目标块随线滚动，滑到最左缘后固定在左':'· 最底层目标，直接看它的环节';
  headEl.innerHTML='<div class="crumbs">'+crumbs+'<span class="scope">'+scope+'</span></div>'+
    '<div class="gh-title"><h2>'+esc(g.title)+'</h2>'+
      '<span class="tag '+(g.source==='总控拆解'?'cut':'src')+'">'+esc(g.source||'来源未记录')+'</span>'+
      '<span class="tag '+planTreeStatusTagClass(g)+'">'+esc(g.statusLabel)+'</span>'+
    '</div>'+
    '<div class="tl-kou"><b>验收口径</b>'+esc(g.kou||'未记录')+'</div>';
  const W=bandEl.clientWidth||900;
  if(hasKids){
    const hv=planTreeHierarchyView(model,v);
    bandEl.innerHTML=hierarchyHTML(model,hv,W);
  }else{
    bandEl.innerHTML='<div class="band-scroll" id="bandScroll"><div class="band" data-band="'+esc(g.key)+'">'+leafZonesHTML(model,v)+'</div></div>';
    decorateRails(bandEl);
  }
  legendEl.innerHTML=planTreeLegendHtml(hasKids,true);
  const sc=document.getElementById(hasKids?'hierScroll':'bandScroll');
  if(sc)sc.scrollLeft=sx;
  if(hintEl)hintEl.hidden=sc?sc.scrollWidth<=sc.clientWidth+2:true;
}
function openPlanTreeDrawer(kicker,html){
  const k=document.getElementById('drawerKicker'); if(k)k.textContent=kicker;
  const b=document.getElementById('drawerBody'); if(b)b.innerHTML=html;
  const d=document.getElementById('drawer'); if(d)d.setAttribute('aria-hidden','false');
  document.body.classList.add('drawer-open');
  planTreeState.drawerOpen=true;
}
function closePlanTreeDrawer(){
  const d=document.getElementById('drawer'); if(d)d.setAttribute('aria-hidden','true');
  document.body.classList.remove('drawer-open');
  planTreeState.drawerOpen=false;
}
function planTreeKv(k,v){
  if(v===null||v===undefined||String(v)==='')return '';
  return '<div class="kv"><span>'+esc(k)+'</span><b>'+esc(v)+'</b></div>';
}
function planTreeStageStatusLabel(s){
  if(!s)return '';
  if(s.phase==='done')return '已通过';
  if(s.phase==='doing')return '正在进行';
  if(s.phase==='accepting')return '待验收';
  return s.rawStatus||'其它';
}
function openPlanTreeStage(id){
  const model=planTreeModel();
  const s=model.stages.find(x=>x.id===id);
  if(!s)return;
  const g=model.goalByKey.get(s.goal);
  let html='<h3>'+esc(s.title||s.id)+'</h3>';
  html+=planTreeKv('环节编号',s.id);
  html+=planTreeKv('状态',planTreeStageStatusLabel(s));
  html+=planTreeKv('所属目标',g?g.title:'未归属目标');
  if(s.win)html+=planTreeKv('员工窗','窗 '+s.win+'（短编号）');
  if(s.openedAt)html+=planTreeKv('开窗时间',planTreeFullTime(s.openedAt));
  if(s.phase==='done'){
    if(s.finishedAt)html+=planTreeKv('通过时间',planTreeFullTime(s.finishedAt));
    if(s.durationMin!==null)html+=planTreeKv('用时',Math.max(1,s.durationMin)+' 分');
  }else if(s.phase==='accepting'){
    if(s.finishedAt)html+=planTreeKv('收工时间',planTreeFullTime(s.finishedAt));
    if(s.waitedMin!==null)html+=planTreeKv('已等',s.waitedMin+' 分');
  }else if(s.phase==='doing'){
    if(s.elapsedMin!==null)html+=planTreeKv('已跑',s.elapsedMin+' 分');
  }
  html+='<div class="drawer-note">只读详情；数据来自本项目账本与目标树。</div>';
  openPlanTreeDrawer('员工执行 · 只读详情',html);
}
function openPlanTreeQueue(qkey){
  const model=planTreeModel();
  const q=model.queue.find(x=>x.key===qkey)||model.queue.find(x=>String(x.pos)===String(qkey));
  if(!q)return;
  const g=model.goalByKey.get(q.goal);
  let html='<h3>'+esc(q.title||'（未命名票据）')+'</h3>';
  if(q.ticketId)html+=planTreeKv('票据编号',q.ticketId);
  html+=planTreeKv('顺位','第 '+q.pos+' 位');
  html+=planTreeKv('已等',q.waitedMin+' 分');
  html+=planTreeKv('所属目标',g?g.title:'未归属目标');
  html+='<div class="drawer-note">只读详情；数据来自本项目队列快照。</div>';
  openPlanTreeDrawer('排队 · 只读详情',html);
}
function openPlanTreeGoal(key){
  const model=planTreeModel();
  const g=model.goalByKey.get(key);
  if(!g)return;
  const v=planTreeViewOf(model,key);
  let html='<h3>'+esc(g.title)+'</h3>';
  html+=planTreeKv('来源',g.source);
  html+=planTreeKv('状态',g.statusLabel);
  if(g.createdAt)html+=planTreeKv('设定时间',planTreeFullTime(g.createdAt));
  html+=planTreeKv('验收口径',g.kou);
  html+=planTreeKv('下级',v.desc.length+' 个目标');
  html+='<div class="drawer-act"><button type="button" class="jump-btn" data-jump="'+esc(g.key)+'">跳转到计划树 → 看它的时间线</button></div>';
  html+='<div class="drawer-note">只读详情；点上面的按钮会把主栏切到这个目标的计划树（和在右侧目标树里点它一样）。</div>';
  openPlanTreeDrawer('设定目标 · 右栏详情',html);
}
function openPlanTreeUnassigned(){
  const model=planTreeModel();
  const n=model.stages.filter(s=>s.goal==='').length;
  let html='<h3>未归属目标</h3>';
  html+=planTreeKv('环节数',n+' 个');
  html+='<div class="drawer-note">这些环节没有归属到已确认目标；按阶段显示，不丢失数据。只读详情。</div>';
  openPlanTreeDrawer('未归属目标 · 只读详情',html);
}
function planTreeSelectGoal(key){
  const model=planTreeModel();
  if(!key||!model.goalByKey.has(key))return;
  planTreeState.goalKey=key;
  let cur=model.goalByKey.get(key).parent;
  let guard=0;
  while(cur&&guard++<100){
    planTreeState.collapsed[cur]=false;
    cur=model.goalByKey.get(cur)?model.goalByKey.get(cur).parent:null;
  }
  closePlanTreeDrawer();
  renderPlanTreeTree(model);
  renderPlanTreeGoalSide(model);
  planTreeRenderTimeline(model,false);
}
function renderPlanEntries(){
  const el=document.getElementById('planItems'); if(!el)return;
  const plans=Array.isArray(DATA&&DATA.plans)?DATA.plans:[];
  const groups=Array.isArray(DATA&&DATA.planGroups)?DATA.planGroups:[];
  const todoPlans=plans.filter(p=>p&&String(p['状态']??'')==='待办');
  const countEl=document.getElementById('planItemCount');
  if(countEl)countEl.textContent=todoPlans.length?todoPlans.length+' 条':'0';
  el.innerHTML=planEntriesHtml(plans,groups);
}
function planTreeReset(){
  planTreeState.goalKey=null;
  planTreeState.collapsed={};
  planTreeState.drawerOpen=false;
  try{document.body.classList.remove('drawer-open');}catch(_){}
  const d=document.getElementById('drawer');
  if(d)d.setAttribute('aria-hidden','true');
}
function renderPlanTree(){
  let model=null;
  try{model=planTreeModel();}catch(_){
    model={ok:false,reason:'计划树数据不可用',goals:[],stages:[],queue:[],counts:{activeGoals:0,achievedGoals:0,doing:0,accepting:0,queued:0},goalByKey:new Map()};
  }
  if(!planTreeState.goalKey||!model.goalByKey.has(planTreeState.goalKey)){
    const roots=model.goals.filter(g=>!g.parent);
    planTreeState.goalKey=roots.length?roots[0].key:(model.goals[0]?model.goals[0].key:null);
  }
  renderPlanOverview(model);
  renderPlanTreeTree(model);
  renderPlanTreeGoalSide(model);
  planTreeRenderTimeline(model,false);
  renderPlanEntries();
}
function bindPlanTreeEvents(){
  const view=document.getElementById('view-planTree');
  if(!view||typeof view.addEventListener!=='function')return;
  view.addEventListener('click',e=>{
    const t=e.target;
    if(!t||typeof t.closest!=='function')return;
    const caret=t.closest('.tcaret');
    if(caret){
      if(!caret.classList.contains('leaf')){
        const ck=caret.getAttribute('data-caret');
        if(ck){
          planTreeState.collapsed[ck]=!planTreeState.collapsed[ck];
          renderPlanTreeTree(planTreeModel());
        }
      }
      return;
    }
    const tmain=t.closest('.tmain');
    if(tmain){
      const gk=tmain.getAttribute('data-goal');
      if(gk)planTreeSelectGoal(gk);
      return;
    }
    if(t.closest('#treeExpand')){planTreeState.collapsed={};renderPlanTreeTree(planTreeModel());return;}
    if(t.closest('#treeCollapse')){
      const model=planTreeModel();
      model.goals.forEach(g=>{if(planTreeKids(model,g.key).length)planTreeState.collapsed[g.key]=true;});
      renderPlanTreeTree(model);
      return;
    }
    const jump=t.closest('.jump-btn');
    if(jump){
      const jk=jump.getAttribute('data-jump');
      if(jk)planTreeSelectGoal(jk);
      return;
    }
    const node=t.closest('.node, .gblock');
    if(node){
      const kind=node.getAttribute('data-kind');
      if(kind==='goal')openPlanTreeGoal(node.getAttribute('data-goal'));
      else if(kind==='unassigned')openPlanTreeUnassigned();
      else if(kind==='stage')openPlanTreeStage(node.getAttribute('data-id'));
      else if(kind==='queue')openPlanTreeQueue(node.getAttribute('data-qkey'));
      return;
    }
    const crumb=t.closest('.crumb-btn');
    if(crumb){const ck=crumb.getAttribute('data-goal');if(ck)planTreeSelectGoal(ck);return;}
    if(t.closest('#drawerClose')||t.closest('#drawerMask'))closePlanTreeDrawer();
  });
  const planItems=document.getElementById('planItems');
  if(planItems&&typeof planItems.addEventListener==='function'){
    planItems.addEventListener('click',e=>{
      const t=e.target;
      const ref=t&&typeof t.closest==='function'?t.closest('[data-plan-ref]'):null;
      if(!ref)return;
      e.preventDefault(); e.stopPropagation();
      activateDecRef(ref.dataset.planRef,ref.dataset.planRefId);
    });
  }
}

/* ───────────── 事件绑定 ───────────── */
const SEARCH_FOR_VIEW={stages:'stageSearch',requirements:'reqSearch',debts:'debtSearch',decisions:'decSearch',usage:'usageSearch'};
const SCROLL_FOR_QUERY={stageQ:'stageScroller',reqQ:'reqList',debtQ:'debtList',decQ:'decList',usageQ:'usageTable'};
function isEditable(el){return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));}
function wireSearch(inputId,key,render){
  const input=document.getElementById(inputId); const clear=input.parentElement.querySelector('.search-clear');
  const refresh=()=>{if(key==='decQ')state.decPage=1;render();const sc=document.getElementById(SCROLL_FOR_QUERY[key]||'');if(sc)sc.scrollTop=0;};
  input.addEventListener('input',()=>{state[key]=input.value;clear.classList.toggle('show',!!input.value);refresh();});
  clear.addEventListener('click',()=>{input.value='';state[key]='';clear.classList.remove('show');input.focus();refresh();});
  input.addEventListener('keydown',e=>{
    if(e.key!=='Escape')return;
    e.stopPropagation();
    if(input.value){input.value='';state[key]='';clear.classList.remove('show');refresh();}
    else input.blur();
  });
}

/* ───────────── 左侧导航：只手动收放，偏好持久保存 ───────────── */
function applyRail(){
  const collapsed=app.classList.contains('rail-collapsed');
  const label=collapsed?'展开左侧导航':'收起左侧导航';
    const b=document.getElementById('railBtn');
    if(b){b.setAttribute('aria-expanded',String(!collapsed));b.setAttribute('aria-label',label);b.title=label;}
  document.querySelector('#railBtn .rail-toggle-label').textContent=collapsed?'展开导航':'收起导航';
}
function setRail(collapsed,persist){
  app.classList.toggle('rail-collapsed',collapsed);
  if(persist)savePrefs({rail:collapsed?'collapsed':'expanded'});
  applyRail();
  requestAnimationFrame(()=>{if(state.view==='map')fitOrFocusExpanded();});
}

/* ───────────── 多项目切换：顶部面包屑下拉；首屏默认由服务端当前项目决定 ───────────── */
function projectKeyOf(p){
  if(p&&typeof p.projectKey==='string'&&p.projectKey!=='')return p.projectKey;
  return 'name:'+(p&&p.name!==undefined?p.name:'');
}
function projectByRef(ref){
  if(ref&&typeof ref==='object')return BUNDLE.projects.includes(ref)?ref:null;
  const text=typeof ref==='string'?ref:'';
  if(text==='')return null;
  const byKey=BUNDLE.projects.find(p=>p.projectKey===text);
  if(byKey)return byKey;
  const byLegacyKey=BUNDLE.projects.find(p=>projectKeyOf(p)===text);
  if(byLegacyKey)return byLegacyKey;
  const byName=BUNDLE.projects.filter(p=>p.name===text);
  return byName.length===1?byName[0]:null;
}
function defaultBundleProject(){
  const marked=BUNDLE.projects.find(p=>p.current===true);
  if(marked)return marked;
  if(BUNDLE.defaultProjectKey){const byKey=BUNDLE.projects.find(p=>p.projectKey===BUNDLE.defaultProjectKey);if(byKey)return byKey;}
  if(BUNDLE.defaultProject){const byName=BUNDLE.projects.filter(p=>p.name===BUNDLE.defaultProject);if(byName.length===1)return byName[0];}
  return BUNDLE.projects[0]||null;
}
function projectMetaLine(p){
  if(p.readError)return `读不到：${p.readError}`;
  const m=p.meta, parts=[];
  if(p.batch&&p.batch!=='—')parts.push('批次 '+p.batch);
  if(m.taskCount)parts.push(m.taskCount+' 环节');
  if(m.openDebtCount)parts.push(m.openDebtCount+' 待处理');
  if(!parts.length)parts.push('暂无记录');
  parts.push(p.hasGoalTree?'已有目标树':'尚无目标树');
  return parts.join(' · ');
}
function renderProjectMenu(){
  document.getElementById('projectMenuCount').textContent=`${BUNDLE.projects.length} 个已登记`;
  document.getElementById('projectList').innerHTML=BUNDLE.projects.map(p=>{
    const on=!!DATA&&p===DATA;
    return `<button class="pm-item${on?' on':''}${p.readError?' unreadable':''}" type="button" role="menuitemradio" aria-checked="${on}" tabindex="-1" data-project-key="${esc(projectKeyOf(p))}">
      <span class="pm-logo" aria-hidden="true">${esc(p.name.slice(0,1))}</span>
      <span class="pm-copy"><span class="pm-name">${esc(p.name)}${on?'<span class="pm-here">当前</span>':''}</span><span class="pm-meta">${esc(projectMetaLine(p))}</span></span>
      <span class="pm-check" aria-hidden="true">✓</span>
    </button>`;
  }).join('');
}
let menuButtons=()=>[...document.querySelectorAll('#projectList [data-project-key]')];
function focusProjectItem(index){
  const btns=menuButtons(); if(!btns.length)return;
  const i=(index+btns.length)%btns.length;
  btns.forEach((b,k)=>{b.tabIndex=k===i?0:-1;}); btns[i].focus();
}
function openProjectMenu(){
  const menu=document.getElementById('projectMenu'), trigger=document.getElementById('projectTrigger');
  menu.hidden=false; trigger.setAttribute('aria-expanded','true');
  const active=BUNDLE.projects.indexOf(DATA);
  focusProjectItem(active<0?0:active);
}
function closeProjectMenu(returnFocus){
  const menu=document.getElementById('projectMenu'), trigger=document.getElementById('projectTrigger');
  if(menu.hidden)return;
  menu.hidden=true; trigger.setAttribute('aria-expanded','false');
  if(returnFocus)trigger.focus();
}
function toggleProjectMenu(){document.getElementById('projectMenu').hidden?openProjectMenu():closeProjectMenu(false);}

/* ───────────── 列宽调整：采用 GitHub 开源库 columns-resize 的“相邻列让位”模型 ─────────────
   参考：github.com/gVguy/columns-resize （ISC，v0.1.6）
   核心：表格总宽始终等于容器；向右拖，左侧列变宽、右侧最近的列依次让位；向左拖，本列变窄、右侧邻列变宽。
   每列有最小宽度，不产生横向滚动条；补充键盘微调、双击还原、重置与本地持久化。 */
function parseTracks(value){
  const parts=String(value||'').trim().split(/\s+/).map(v=>parseFloat(v)).filter(Number.isFinite);
  return parts.length===8?parts.map(v=>Math.round(v)):null;
}
function currentTrackWidths(){return parseTracks(getComputedStyle(document.getElementById('stageHead')).gridTemplateColumns);}
function availableTrackWidth(){
  const head=document.getElementById('stageHead'), rect=head.getBoundingClientRect();
  if(!rect.width)return 0;
  const cs=getComputedStyle(head), gap=parseFloat(cs.columnGap)||0;
  return Math.round(rect.width-(parseFloat(cs.paddingLeft)||0)-(parseFloat(cs.paddingRight)||0)-gap*7);
}
function normalizeColWidths(input,available){
  const w=input.map((v,i)=>Math.max(COL_MIN[i],Math.round(v)));
  if(!available)return w;
  let diff=Math.round(available)-w.reduce((s,v)=>s+v,0);
  if(diff>0){w[1]+=diff;return w;}
  if(diff<0){
    let need=-diff;
    for(const i of [1,3,4,5,2,6,7,0]){
      if(need<=0)break;
      const take=Math.min(need,w[i]-COL_MIN[i]); w[i]-=take; need-=take;
    }
  }
  return w;
}
function measureDefaultCols(){
  const table=document.getElementById('stageTable');
  const had=Array.isArray(state.colWidths);
  table.classList.remove('cols-custom');
  for(let i=0;i<8;i++)table.style.removeProperty('--col-'+i);
  const widths=currentTrackWidths();
  if(had){state.colWidths.forEach((w,i)=>table.style.setProperty('--col-'+i,w+'px'));table.classList.add('cols-custom');}
  return widths;
}
function updateColResetButton(){
  const btn=document.getElementById('stageColReset'), on=Array.isArray(state.colWidths)&&state.colWidths.length===8;
  btn.disabled=!on; btn.classList.toggle('on',on);
  btn.title=on?'恢复默认列宽（也可双击表头列边线）':'当前为默认列宽；拖动表头列边线可调宽';
}
function applyColWidths(normalize=true){
  const table=document.getElementById('stageTable');
  const on=Array.isArray(state.colWidths)&&state.colWidths.length===8;
  if(on){
    if(normalize){const avail=availableTrackWidth();if(avail)state.colWidths=normalizeColWidths(state.colWidths,avail);}
    state.colWidths.forEach((w,i)=>table.style.setProperty('--col-'+i,w+'px'));
    table.classList.add('cols-custom');
  }else{
    table.classList.remove('cols-custom');
    for(let i=0;i<8;i++)table.style.removeProperty('--col-'+i);
  }
  const widths=on?state.colWidths:currentTrackWidths();
  if(widths)document.querySelectorAll('[data-col-resizer]').forEach((h,i)=>{
    h.setAttribute('aria-valuenow',Math.round(widths[i]));h.setAttribute('aria-valuemin',COL_MIN[i]);h.setAttribute('aria-valuemax',720);
  });
  updateColResetButton();
}
function reflowColumnWidths(){
  if(!Array.isArray(state.colWidths)||!state.colWidths.length)return;
  const avail=availableTrackWidth(); if(!avail)return;
  state.colWidths=normalizeColWidths(state.colWidths,avail);
  applyColWidths(false); savePrefs({cols:state.colWidths.slice()});
}
function resetOneColumn(index){
  const defaults=measureDefaultCols(); if(!defaults)return;
  const next=(Array.isArray(state.colWidths)?state.colWidths:defaults).slice();
  const delta=defaults[index]-next[index];
  if(delta>0){const grown=resizeColsBy(index,delta,next);if(grown)state.colWidths=grown;else{next[index]=defaults[index];state.colWidths=normalizeColWidths(next,availableTrackWidth()||defaults.reduce((s,v)=>s+v,0));}}
  else{next[index]=defaults[index];next[index+1]+=-delta;state.colWidths=next;}
  applyColWidths(false); savePrefs({cols:state.colWidths.slice()});
}
function resizeColsBy(index,delta,startWidths){
  const w=startWidths.slice();
  if(delta>0){
    let need=delta, capacity=0;
    for(let j=index+1;j<8;j++)capacity+=Math.max(0,w[j]-COL_MIN[j]);
    const grow=Math.min(need,capacity); if(grow<=0)return null;
    w[index]+=grow; need=grow;
    for(let j=index+1;j<8&&need>0;j++){const take=Math.min(need,Math.max(0,w[j]-COL_MIN[j]));w[j]-=take;need-=take;}
    return need>0?null:w;
  }
  if(delta<0){
    const shrink=Math.min(-delta,Math.max(0,w[index]-COL_MIN[index]));
    if(shrink<=0)return null;
    w[index]-=shrink; w[index+1]+=shrink;
    return w;
  }
  return null;
}
function bindColumnResize(){
  const head=document.getElementById('stageHead'); let drag=null;
  head.addEventListener('pointerdown',e=>{
    const h=e.target.closest('[data-col-resizer]'); if(!h||e.button!==0)return;
    e.preventDefault(); e.stopPropagation();
    const wasDefault=!(Array.isArray(state.colWidths)&&state.colWidths.length===8);
    if(wasDefault){const d=measureDefaultCols(); if(!d)return; state.colWidths=d;}
    const i=Number(h.dataset.colResizer);
    drag={i,startX:e.clientX,startWidths:state.colWidths.slice(),id:e.pointerId,wasDefault,moved:false,handle:h};
    try{h.setPointerCapture(e.pointerId);}catch(_){}
    h.classList.add('active'); document.body.classList.add('col-resizing');
  });
  head.addEventListener('pointermove',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const next=resizeColsBy(drag.i,Math.round(e.clientX-drag.startX),drag.startWidths);
    if(next){state.colWidths=next;drag.moved=true;applyColWidths(false);}
  });
  const end=e=>{
    if(!drag||(e&&e.pointerId!==undefined&&e.pointerId!==drag.id))return;
    try{drag.handle.releasePointerCapture(drag.id);}catch(_){}
    drag.handle.classList.remove('active'); document.body.classList.remove('col-resizing');
    if(!drag.moved&&drag.wasDefault){state.colWidths=null;applyColWidths(false);}
    else if(drag.moved)savePrefs({cols:state.colWidths.slice()});
    drag=null;
  };
  head.addEventListener('pointerup',end); head.addEventListener('pointercancel',end);
  head.addEventListener('dblclick',e=>{
    const h=e.target.closest('[data-col-resizer]'); if(!h)return;
    e.preventDefault(); e.stopPropagation();
    if(state.colWidths)resetOneColumn(Number(h.dataset.colResizer));
  });
  head.addEventListener('keydown',e=>{
    const h=e.target.closest('[data-col-resizer]'); if(!h)return;
    const i=Number(h.dataset.colResizer);
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      e.preventDefault(); e.stopPropagation();
      if(!Array.isArray(state.colWidths)||state.colWidths.length!==8){const d=measureDefaultCols();if(!d)return;state.colWidths=d.slice();}
      const step=e.shiftKey?24:8;
      const next=resizeColsBy(i,e.key==='ArrowRight'?step:-step,state.colWidths);
      if(next){state.colWidths=next;applyColWidths(false);savePrefs({cols:state.colWidths.slice()});}
    }else if(e.key==='Home'){e.preventDefault();resetOneColumn(i);}
  });
  document.getElementById('stageColReset').addEventListener('click',()=>{state.colWidths=null;applyColWidths(false);savePrefs({cols:null});toast('已恢复默认列宽');});
}

/* ───────────── 决策分页：手动输入页码，回车或失焦跳转 ───────────── */
let pageWarnTimer=null;
function rejectPageJump(message){
  const input=document.getElementById('decPageInput');
  input.value=String(state.decPage); input.classList.add('invalid'); toast(message);
  clearTimeout(pageWarnTimer); pageWarnTimer=setTimeout(()=>input.classList.remove('invalid'),1100);
}
function commitPageJump(){
  const input=document.getElementById('decPageInput'); if(input.disabled)return;
  const raw=input.value.trim(), pages=state.decPages||1;
  if(!/^\d+$/.test(raw)||Number(raw)<1||Number(raw)>pages){
    rejectPageJump(pages>1?`请输入 1–${pages} 之间的页码`:'只有一页，无需跳转'); return;
  }
  const next=Number(raw);
  if(next===state.decPage){input.value=String(next);return;}
  state.decPage=next; renderDecisions(); document.getElementById('decList').scrollTop=0;
}
function bindMapEvents(){
  nodesEl.addEventListener('click',e=>{
    const exp=e.target.closest('[data-expand]'); if(exp){e.stopPropagation();toggleExpand(exp.dataset.expand);return;}
    const task=e.target.closest('[data-task]'); if(task){e.stopPropagation();openTask(task.dataset.task);return;}
    const card=e.target.closest('[data-goal]'); if(card)selectGoal(card.dataset.goal);
  });
  nodesEl.addEventListener('keydown',e=>{
    if(e.key!=='Enter'&&e.key!==' ')return;
    if(e.target.closest('button'))return;
    const card=e.target.closest('[data-goal]'); if(card){e.preventDefault();selectGoal(card.dataset.goal);}
  });
  document.getElementById('mainToggle').addEventListener('click',()=>{ const main=mainlineGoal();if(!main)return;if(state.view!=='map'){setView('map',{skipSettle:true});requestAnimationFrame(()=>fit());}toggleExpand(main.id); });
  document.getElementById('collapseAll').addEventListener('click',collapseAllExpanded);
  document.getElementById('legend').addEventListener('click',e=>{const b=e.target.closest('[data-filter]');if(!b)return;state.filter=b.dataset.filter;applyFilter();});
  document.getElementById('fitBtn').addEventListener('click',()=>{if(DATA&&DATA.goals.length)fit();});
  document.getElementById('zoomIn').addEventListener('click',()=>zoomAt(stage.clientWidth/2,stage.clientHeight/2,1.16));
  document.getElementById('zoomOut').addEventListener('click',()=>zoomAt(stage.clientWidth/2,stage.clientHeight/2,1/1.16));
  stage.addEventListener('wheel',e=>{if(e.target.closest('#inspector'))return;e.preventDefault();const r=stage.getBoundingClientRect();const factor=Math.exp(-e.deltaY*.0014);zoomAt(e.clientX-r.left,e.clientY-r.top,factor);},{passive:false});
  let dragStart=null;
  stage.addEventListener('pointerdown',e=>{
    if(e.button!==0)return;
    if(!DATA||!DATA.goals.length)return;
    if(e.target.closest('.goal-card,.root-card,.detail-panel,.legend,.controls,.expand-btn,.task-chip,.map-blank'))return;
    stopMapAnimations();
    dragStart={x:e.clientX,y:e.clientY,ox:state.x,oy:state.y,id:e.pointerId,moved:false};
    try{stage.setPointerCapture(e.pointerId);}catch(_){}
  });
  stage.addEventListener('pointermove',e=>{
    if(!dragStart)return;
    const dx=e.clientX-dragStart.x,dy=e.clientY-dragStart.y;
    if(Math.abs(dx)+Math.abs(dy)>3){dragStart.moved=true;stage.classList.add('dragging');}
    if(dragStart.moved){state.x=dragStart.ox+dx;state.y=dragStart.oy+dy;applyView();}
  });
  const endDrag=e=>{if(!dragStart)return;try{stage.releasePointerCapture(dragStart.id);}catch(_){}dragStart=null;stage.classList.remove('dragging');};
  stage.addEventListener('pointerup',endDrag);stage.addEventListener('pointercancel',endDrag);
}
function bindGoalSelectors(){
  for(const kind of ['debt','dec']){
    const dom=goalSelectDom(kind);
    dom.trigger.addEventListener('click',()=>toggleGoalSelect(kind));
    dom.trigger.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&goalSelectOpen===kind){e.preventDefault();e.stopPropagation();closeGoalSelect(true);}
      else if(e.key==='ArrowDown'&&goalSelectOpen!==kind){e.preventDefault();openGoalSelect(kind);}
    });
    dom.tree.addEventListener('click',e=>{
      const toggle=e.target.closest('[data-gs-toggle]');
      if(toggle){e.preventDefault();e.stopPropagation();toggleGoalBranch(kind,toggle.dataset.gsToggle);return;}
      const check=e.target.closest('input.gs-check');
      if(check){e.preventDefault();toggleGoalCheck(kind,check.value);return;}
      const row=e.target.closest('[data-gs-row]');if(!row)return;
      const id=row.dataset.gsRow;
      if(id==='all'||id===UNASSIGNED_GOAL||!goalChildren(id).length)toggleGoalCheck(kind,id);
      else toggleGoalBranch(kind,id);
    });
    dom.tree.addEventListener('keydown',e=>{
      const row=e.target.closest('[data-gs-row]');if(!row)return;
      const id=row.dataset.gsRow, visible=goalSelectVisibleRows(kind), index=visible.indexOf(row), set=goalSelectOpenSet[kind];
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault(); if(!visible.length)return;
        const next=visible[(index+(e.key==='ArrowDown'?1:-1)+visible.length)%visible.length]; next.focus(); next.scrollIntoView({block:'nearest'});
      }else if(e.key==='Home'||e.key==='End'){
        e.preventDefault(); if(!visible.length)return; const next=visible[e.key==='Home'?0:visible.length-1]; next.focus(); next.scrollIntoView({block:'nearest'});
      }else if(e.key==='ArrowRight'){
        e.preventDefault();
        if(goalChildren(id).length){if(!set.has(id))toggleGoalBranch(kind,id);else if(visible[index+1]){visible[index+1].focus();visible[index+1].scrollIntoView({block:'nearest'});}}
      }else if(e.key==='ArrowLeft'){
        e.preventDefault();
        if(goalChildren(id).length&&set.has(id))toggleGoalBranch(kind,id);
        else{const g=id===UNASSIGNED_GOAL?null:goalById.get(id);if(g&&g.parent&&g.parent!=='root')focusGoalSelectRow(kind,g.parent);}
      }else if(e.key==='Enter'||e.key===' '){
        e.preventDefault();toggleGoalCheck(kind,id);
      }else if(e.key==='Escape'){
        e.preventDefault();e.stopPropagation();closeGoalSelect(true);
      }
    });
  }
}
function bindEvents(){
  bindMapEvents();
  bindGoalSelectors();
  bindPlanTreeEvents();
  bindColumnResize();
  document.getElementById('nav').addEventListener('click',e=>{const b=e.target.closest('[data-nav]');if(b)setView(b.dataset.nav);});
  document.getElementById('railBtn').addEventListener('click',()=>setRail(!app.classList.contains('rail-collapsed'),true));
  const projectSwitch=document.getElementById('projectSwitch'), projectTrigger=document.getElementById('projectTrigger'), projectMenu=document.getElementById('projectMenu');
  projectTrigger.addEventListener('click',toggleProjectMenu);
  projectTrigger.addEventListener('keydown',e=>{if(e.key==='ArrowDown'){e.preventDefault();openProjectMenu();}});
  projectMenu.addEventListener('click',e=>{const b=e.target.closest('[data-project-key]');if(!b)return;const key=b.dataset.projectKey;closeProjectMenu(false);loadProject(key,{persist:true});projectTrigger.focus();});
  projectMenu.addEventListener('keydown',e=>{
    const items=menuButtons(); if(!items.length)return;
    const at=items.indexOf(document.activeElement);
    if(e.key==='ArrowDown'){e.preventDefault();focusProjectItem(at+1);}
    else if(e.key==='ArrowUp'){e.preventDefault();focusProjectItem(at-1);}
    else if(e.key==='Home'){e.preventDefault();focusProjectItem(0);}
    else if(e.key==='End'){e.preventDefault();focusProjectItem(items.length-1);}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeProjectMenu(true);}
    else if(e.key==='Tab'){closeProjectMenu(false);}
  });
  document.addEventListener('pointerdown',e=>{if(!projectMenu.hidden&&!projectSwitch.contains(e.target))closeProjectMenu(false);});
  document.addEventListener('pointerdown',e=>{if(goalSelectOpen&&!e.target.closest('.goal-select'))closeGoalSelect(false);});
  document.getElementById('inspClose').addEventListener('click',closeInspector);
  const handleReqAction=e=>{
    const edit=e.target.closest('[data-req-edit]');
    if(edit){e.preventDefault();e.stopPropagation();openRequirementDialog(edit.dataset.reqEdit);return true;}
    const view=e.target.closest('[data-req-view]');
    if(view){e.preventDefault();e.stopPropagation();openRequirementDialog(view.dataset.reqView);return true;}
    const restore=e.target.closest('[data-req-restore]');
    if(restore){e.preventDefault();e.stopPropagation();openRestoreDialog(restore.dataset.reqRestore);return true;}
    const toggle=e.target.closest('[data-req-toggle]');
    if(toggle){e.preventDefault();e.stopPropagation();if(!toggle.disabled)toggleRequirementStatus(toggle.dataset.reqToggle);return true;}
    return false;
  };
  inspBody.addEventListener('click',e=>{
    if(handleReqAction(e))return;
    const decRef=e.target.closest('[data-dec-ref]'); if(decRef){e.preventDefault();e.stopPropagation();activateDecRef(decRef.dataset.decRef,decRef.dataset.decRefId);return;}
    const evOpen=e.target.closest('[data-evidence-open]'); if(evOpen){e.preventDefault();e.stopPropagation();openEvidenceDocument(evOpen.dataset.evidenceOpen);return;}
    const evDec=e.target.closest('[data-evidence-decision]'); if(evDec){e.preventDefault();e.stopPropagation();openEvidenceDecision(evDec.dataset.evidenceDecision);return;}
    const back=e.target.closest('[data-back-goal]'); if(back){const id=back.dataset.backGoal;if(id){state.inspect={kind:'goal',id};renderInspector();draw();requestAnimationFrame(()=>revealGoal(id));}return;}
    const ex=e.target.closest('[data-insp-expand]'); if(ex){toggleExpand(ex.dataset.inspExpand);return;}
    const loc=e.target.closest('[data-locate-task]'); if(loc){locateTask(loc.dataset.locateTask);return;}
    const os=e.target.closest('[data-open-session]'); if(os){openSessionFromPanorama(os.dataset.sessionWindow);return;}
    const tg=e.target.closest('[data-goto-goal]'); if(tg){setView('map',{skipSettle:true});selectGoal(tg.dataset.gotoGoal);return;}
    const ot=e.target.closest('[data-open-task]'); if(ot){state.inspect={kind:'task',id:ot.dataset.openTask};renderInspector();if(state.view==='map')draw();return;}
    const gl=e.target.closest('[data-goal-link]'); if(gl){setInspectorOpen(false);setView('map',{skipSettle:true});selectGoal(gl.dataset.goalLink);return;}
  });
  document.addEventListener('click',e=>{
    const gp=e.target.closest('[data-goal-link]'); if(gp && !inspBody.contains(gp)){e.stopPropagation();setView('map',{skipSettle:true});selectGoal(gp.dataset.goalLink);}
  });
  wireSearch('stageSearch','stageQ',renderStages); wireSearch('reqSearch','reqQ',renderRequirements); wireSearch('debtSearch','debtQ',renderDebts); wireSearch('decSearch','decQ',renderDecisions); wireSearch('usageSearch','usageQ',renderUsage);
  const usageSort=document.getElementById('usageSort');
  if(usageSort&&typeof usageSort.addEventListener==='function')usageSort.addEventListener('change',()=>{state.usageSort=usageSort.value||'cost';renderUsage();});
  const usageViewEl=document.getElementById('usageView');
  if(usageViewEl&&typeof usageViewEl.addEventListener==='function'){
    usageViewEl.addEventListener('click',e=>{
      const target=e&&e.target;
      if(!target||typeof target.closest!=='function')return;
      if(target.closest('[data-usage-retry]')){loadUsage({force:true});return;}
      if(target.closest('[data-usage-controller]')){openUsageController();return;}
      if(target.closest('[data-usage-unassigned]')){openUsageUnassigned();return;}
      const row=target.closest('[data-usage-row]');
      if(row&&row.dataset&&row.dataset.usageRow)openTask(row.dataset.usageRow);
    });
    usageViewEl.addEventListener('keydown',e=>{
      if(e.key!=='Enter'&&e.key!==' ')return;
      const target=e&&e.target;
      if(!target||typeof target.closest!=='function')return;
      if(target.closest('button,input,select,textarea,a'))return;
      if(target.closest('[data-usage-controller]')){e.preventDefault();openUsageController();return;}
      if(target.closest('[data-usage-unassigned]')){e.preventDefault();openUsageUnassigned();return;}
      const row=target.closest('[data-usage-row]');
      if(row&&row.dataset&&row.dataset.usageRow){e.preventDefault();openTask(row.dataset.usageRow);}
    });
  }
  document.getElementById('decViewFilter').addEventListener('click',e=>{const b=e.target.closest('[data-dec-view]');if(!b)return;setDecView(b.dataset.decView);});
  document.getElementById('decDirFilter').addEventListener('click',e=>{const b=e.target.closest('[data-dec-dir]');if(!b)return;setDecDir(b.dataset.decDir);});
  for(const id of ['decStart','decEnd']){
    const input=document.getElementById(id);
    const onDate=()=>{state[id]=input.value;refreshDecisionFilters();};
    input.addEventListener('input',onDate); input.addEventListener('change',onDate);
  }
  document.getElementById('decReset').addEventListener('click',resetDecisionFilters);
  document.getElementById('stageFilters').addEventListener('click',e=>{const b=e.target.closest('[data-stage-filter]');if(!b)return;state.stageStatus=b.dataset.stageFilter;document.querySelectorAll('#stageFilters .seg-btn').forEach(x=>x.classList.toggle('on',x===b));renderStages();document.getElementById('stageScroller').scrollTop=0;});
  document.getElementById('stageGoalFilter').addEventListener('change',e=>{state.stageGoal=e.target.value;renderStages();document.getElementById('stageScroller').scrollTop=0;});
  const stageRows=document.getElementById('stageRows');
  stageRows.addEventListener('click',e=>{if(e.target.closest('[data-goal-link]'))return;const row=e.target.closest('[data-stage-row]');if(row)openTask(row.dataset.stageRow);});
  stageRows.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;if(e.target.closest('[data-goal-link]'))return;const row=e.target.closest('[data-stage-row]');if(row){e.preventDefault();openTask(row.dataset.stageRow);}});
  const bindReqFilter=(groupId,attr,stateKey)=>{document.getElementById(groupId).addEventListener('click',e=>{const b=e.target.closest('.seg-btn');if(!b)return;state[stateKey]=b.dataset[attr];document.querySelectorAll('#'+groupId+' .seg-btn').forEach(x=>x.classList.toggle('on',x===b));renderRequirements();document.getElementById('reqList').scrollTop=0;});};
  bindReqFilter('reqScopeFilter','reqScope','reqScope'); bindReqFilter('reqAudienceFilter','reqAudience','reqAudience'); bindReqFilter('reqStrengthFilter','reqStrength','reqStrength'); bindReqFilter('reqStatusFilter','reqStatus','reqStatus');
  document.getElementById('debtFilters').addEventListener('click',e=>{const b=e.target.closest('[data-debt-filter]');if(!b)return;state.debtSev=b.dataset.debtFilter;document.querySelectorAll('#debtFilters .seg-btn').forEach(x=>x.classList.toggle('on',x===b));renderDebts();});
  const debtList=document.getElementById('debtList');
  debtList.addEventListener('click',e=>{
    if(e.target.closest('[data-goal-link]'))return;
    const catBtn=e.target.closest('[data-debt-cat]');
    if(catBtn){e.preventDefault();state.debtCat=catBtn.dataset.debtCat;renderDebts();debtList.scrollTop=0;return;}
    const c=e.target.closest('[data-debt]');if(c){state.inspect={kind:'debt',id:c.dataset.debt};renderInspector();}
  });
  debtList.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;if(e.target.closest('[data-goal-link]'))return;const c=e.target.closest('[data-debt]');if(c){e.preventDefault();state.inspect={kind:'debt',id:c.dataset.debt};renderInspector();}});
  const decList=document.getElementById('decList');
  decList.addEventListener('click',e=>{
    const ref=e.target.closest('[data-dec-ref]'); if(ref){e.preventDefault();e.stopPropagation();activateDecRef(ref.dataset.decRef,ref.dataset.decRefId);return;}
    const goalBtn=e.target.closest('[data-dec-goal]'); if(goalBtn){e.preventDefault();e.stopPropagation();openDecGoal(goalBtn.dataset.decGoal);return;}
    if(e.target.closest('details'))return;
    const c=e.target.closest('[data-decision]');if(c){state.inspect={kind:'decision',id:c.dataset.decision};renderInspector();}
  });
  decList.addEventListener('keydown',e=>{
    if(e.key!=='Enter'&&e.key!==' ')return;
    if(e.target.closest('button,a,summary,details,input'))return;
    const c=e.target.closest('[data-decision]');if(c){e.preventDefault();state.inspect={kind:'decision',id:c.dataset.decision};renderInspector();}
  });
  const goPage=next=>{const pages=state.decPages||1;next=Math.max(1,Math.min(pages,next));if(next===state.decPage)return;state.decPage=next;renderDecisions();document.getElementById('decList').scrollTop=0;};
  document.getElementById('decPrev').addEventListener('click',()=>goPage(state.decPage-1));
  document.getElementById('decNext').addEventListener('click',()=>goPage(state.decPage+1));
  document.getElementById('decFirst').addEventListener('click',()=>goPage(1));
  document.getElementById('decLast').addEventListener('click',()=>goPage(state.decPages||1));
  const pageInput=document.getElementById('decPageInput');
  pageInput.addEventListener('input',()=>{const clean=pageInput.value.replace(/\D+/g,'');if(clean!==pageInput.value)pageInput.value=clean;pageInput.classList.remove('invalid');});
  pageInput.addEventListener('focus',()=>pageInput.select());
  pageInput.addEventListener('keydown',e=>{
    if(e.key==='Enter'){e.preventDefault();commitPageJump();if(!pageInput.disabled)pageInput.select();}
    else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();pageInput.value=String(state.decPage);pageInput.classList.remove('invalid');pageInput.blur();}
  });
  pageInput.addEventListener('blur',()=>{if(pageInput.value.trim()!==String(state.decPage))commitPageJump();});
  const reqList=document.getElementById('reqList');
  reqList.addEventListener('click',e=>{if(handleReqAction(e))return;if(e.target.closest('[data-goal-link],.req-original'))return;const c=e.target.closest('[data-req-card]');if(c){state.inspect={kind:'requirement',id:c.dataset.reqCard};renderInspector();}});
  reqList.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;if(e.target.closest('button,[data-goal-link],.req-original'))return;const c=e.target.closest('[data-req-card]');if(c){e.preventDefault();state.inspect={kind:'requirement',id:c.dataset.reqCard};renderInspector();}});
  // 长期要求正式管理：新增/编辑/停用/启用都经同源 POST → 账本目录 记账.py 校验落盘；演示用还原入口不进入正式页
  document.getElementById('reqAddBtn').addEventListener('click',()=>{if(canWriteReqs())openRequirementDialog(null);else toast('仅本项目总控会话可以新增要求。');});
  document.getElementById('reqResetDemo').addEventListener('click',()=>toast('演示用还原入口不进入正式页；要求只经账本写入与状态迁移。'));
  document.getElementById('reqDialogClose').addEventListener('click',closeRequirementDialog);
  document.getElementById('reqCancel').addEventListener('click',closeRequirementDialog);
  document.getElementById('reqDialog').addEventListener('click',e=>{if(e.target===e.currentTarget)closeRequirementDialog();});
  document.getElementById('reqDialog').addEventListener('cancel',e=>{if(reqDialogState.busy)e.preventDefault();});
  document.getElementById('reqForm').addEventListener('submit',submitRequirementForm);
  document.getElementById('reqText').addEventListener('input',()=>{updateTextCount();fieldError('reqTextErr','');});
  document.getElementById('reqShortRule').addEventListener('input',()=>{updateShortRuleCount();fieldError('reqShortRuleErr','');setReqFormError('');});
  document.getElementById('reqForm').addEventListener('change',e=>{
    if(e.target.name==='reqScope')syncReqScopeUI();
    if(e.target.name==='reqStrength')updateReqTypePreview();
    if(e.target.name==='reqAudience')fieldError('reqAudienceErr','');
    if(e.target.matches('#reqGoalPicker .rd-tree-check')){handleReqGoalCheck(e.target);}
    if(e.target.matches('#reqTaskPicker [data-task-check]')){
      const tid=e.target.dataset.taskCheck;
      if(e.target.checked)reqTaskSelected.add(tid);else reqTaskSelected.delete(tid);
      fieldError('reqTaskErr',''); updateReqTypePreview();
    }
    setReqFormError('');
  });
  document.getElementById('reqTaskWrap').addEventListener('click',e=>{
    const btn=e.target.closest('[data-req-task-all],[data-req-task-clear]'); if(!btn)return;
    const on=btn.hasAttribute('data-req-task-all');
    reqTaskSelected=on?new Set(orderedTasks().filter(t=>!taskEnded(t)).map(t=>t.id)):new Set();
    renderReqTaskPicker([...reqTaskSelected]); syncReqScopeUI(); fieldError('reqTaskErr','');
  });
  document.getElementById('reqRestoreClose').addEventListener('click',closeRestoreDialog);
  document.getElementById('reqRestoreCancel').addEventListener('click',closeRestoreDialog);
  document.getElementById('reqRestoreDialog').addEventListener('click',e=>{if(e.target===e.currentTarget)closeRestoreDialog();});
  document.getElementById('reqRestoreForm').addEventListener('submit',submitRestoreForm);
  document.getElementById('evidenceDocClose').addEventListener('click',closeEvidenceDocument);
  document.getElementById('evidenceDocDone').addEventListener('click',closeEvidenceDocument);
  const evidenceDialog=document.getElementById('evidenceDialog');
  evidenceDialog.addEventListener('click',e=>{if(e.target===e.currentTarget)closeEvidenceDocument();});
  document.getElementById('reqGoalWrap').addEventListener('click',e=>{
    const exp=e.target.closest('[data-goal-expand]');
    if(exp){const id=exp.dataset.goalExpand;if(reqPickerExpanded.has(id))reqPickerExpanded.delete(id);else reqPickerExpanded.add(id);syncReqGoalTree();return;}
    const btn=e.target.closest('[data-req-goal-all],[data-req-goal-clear]'); if(!btn)return;
    const on=btn.hasAttribute('data-req-goal-all');
    reqPickerSelected=on?new Set(orderedGoals().map(g=>g.id)):new Set();
    syncReqGoalTree(); fieldError('reqGoalErr',''); updateReqTypePreview();
  });
  const recapFeed=document.getElementById('recapFeed');
  recapFeed.addEventListener('click',e=>{if(e.target.closest('[data-goal-link]'))return;const it=e.target.closest('[data-recap-task]');if(it){state.inspect={kind:'task',id:it.dataset.recapTask};renderInspector();}});
  recapFeed.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;if(e.target.closest('[data-goal-link]'))return;const it=e.target.closest('[data-recap-task]');if(it){e.preventDefault();state.inspect={kind:'task',id:it.dataset.recapTask};renderInspector();}});
  document.getElementById('recapNowOpen').addEventListener('click',openMainline);
  document.getElementById('recapWatchOpen').addEventListener('click',()=>{
    const target=DATA.debts.some(d=>d.severity==='中')?'中':'all';
    setView('debts');state.debtSev=target;document.querySelectorAll('#debtFilters .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.debtFilter===target));renderDebts();document.getElementById('debtList').scrollTop=0;
  });
  document.getElementById('mapBlank').addEventListener('click',e=>{const b=e.target.closest('[data-jump-view]');if(b)setView(b.dataset.jumpView);});
  window.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&state.inspect&&!isEditable(document.activeElement)&&projectMenu.hidden&&!document.getElementById('reqDialog').open)closeInspector();
    if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!isEditable(document.activeElement)&&projectMenu.hidden&&!document.getElementById('reqDialog').open){
      const id=SEARCH_FOR_VIEW[state.view]; if(id){e.preventDefault();const input=document.getElementById(id);input.focus();input.select();}
    }
  });
  let resizeTimer=null;
  const refitMap=()=>{if(state.view==='map')fitOrFocusExpanded();};
  window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(refitMap,140);});
  let planResizeTimer=null;
  window.addEventListener('resize',()=>{
    clearTimeout(planResizeTimer);
    planResizeTimer=setTimeout(()=>{if(state.view==='planTree')planTreeRenderTimeline(planTreeModel(),true);},120);
  });
  window.addEventListener('keydown',e=>{if(e.key==='Escape'&&planTreeState.drawerOpen)closePlanTreeDrawer();});
  if('ResizeObserver' in window)new ResizeObserver(()=>{if(state.view==='stages'&&Array.isArray(state.colWidths))requestAnimationFrame(reflowColumnWidths);}).observe(document.getElementById('stageScroller'));
}

/* ───────────── P318/P319：用量与费用只读视图（按需同源只读 GET 当前项目，无写操作） ───────────── */
function usageMoneyText(value){const n=Number(value);return '¥'+(Number.isFinite(n)?n.toFixed(4):'0.0000');}
function usageNumberText(value,digits=0){
  const n=Number(value);
  if(!Number.isFinite(n))return '—';
  if(digits>0)return n.toFixed(digits);
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g,',');
}
function usageRateText(value){const n=Number(value);return Number.isFinite(n)?(n*100).toFixed(1)+'%':'—';}
function usageHitRateOf(group){
  const input=Number(group&&group.input),cacheRead=Number(group&&group.cacheRead),cacheWrite=Number(group&&group.cacheWrite);
  const denominator=(Number.isFinite(input)?input:0)+(Number.isFinite(cacheRead)?cacheRead:0)+(Number.isFinite(cacheWrite)?cacheWrite:0);
  return denominator>0&&Number.isFinite(cacheRead)?cacheRead/denominator:null;
}
function usageShareOf(part,total){
  const p=Number(part),t=Number(total);
  if(!Number.isFinite(p)||!Number.isFinite(t)||t<=0)return 0;
  return Math.max(0,Math.min(1,p/t));
}
function usageBadgeText(){
  const entry=usageEntryOf(DATA&&DATA.name);
  const u=entry&&entry.usage;
  if(!u||u.state!=='ok')return '—';
  const cost=Number(u.totals&&u.totals.cost);
  return Number.isFinite(cost)?usageMoneyText(cost):'—';
}
function usageEntryOf(name){return usageStore.entries.get(String(name||''))||null;}
function usageRequestParams(project){
  const params=new URLSearchParams({
    view:'panorama',op:'usage',format:'json',
    project:String(project&&(project.rootPath||project.name)||'')
  });
  const sid=viewerSessionId()||(typeof BUNDLE!=='undefined'&&BUNDLE.viewerSessionId)||'';
  if(sid)params.set('sessionId',sid);
  return params;
}
function loadUsage(opts={}){
  if(!DATA||DATA.readError){
    if(state.view==='usage')renderUsage();
    return Promise.resolve();
  }
  const name=DATA.name, entryKey=String(name||'');
  const force=opts.force===true;
  if(!force&&usageStore.inflight.has(entryKey))return usageStore.inflight.get(entryKey);
  const seq=++usageStore.seq;
  usageStore.entries.set(entryKey,{status:'loading',usage:null,reason:'',seq});
  if(state.view==='usage')renderUsage();
  const params=usageRequestParams(DATA);
  const promise=(async()=>{
    let resp=null,body=null,reason='';
    try{
      resp=await fetch('/api/p2-board?'+params.toString(),{method:'GET',cache:'no-store'});
      try{body=await resp.json();}catch(_){body=null;}
    }catch(err){
      reason='用量读取失败：'+((err&&err.message)||String(err));
    }
    const current=usageStore.entries.get(entryKey);
    if(current&&current.seq===seq){
      if(reason!==''){
        usageStore.entries.set(entryKey,{status:'error',usage:null,reason,seq});
      }else if(!resp||!resp.ok){
        usageStore.entries.set(entryKey,{status:'error',usage:null,reason:`用量读取失败（HTTP ${resp?resp.status:'?'}）：${(body&&body.error)||'服务端拒绝读取'}`,seq});
      }else if(!body||typeof body!=='object'){
        usageStore.entries.set(entryKey,{status:'error',usage:null,reason:'用量读取失败：服务端返回无法解析',seq});
      }else if(body.ok!==true){
        usageStore.entries.set(entryKey,{status:'error',usage:null,reason:String(body.error||body.reason||'服务端拒绝读取用量'),seq});
      }else if(!body.usage||typeof body.usage!=='object'){
        usageStore.entries.set(entryKey,{status:'error',usage:null,reason:'服务端未返回 usage 数据',seq});
      }else{
        usageStore.entries.set(entryKey,{status:'ready',usage:body.usage,reason:'',seq});
      }
    }
    if(DATA&&DATA.name===name){
      const badge=document.getElementById('navUsage');
      if(badge)badge.textContent=usageBadgeText();
      if(state.view==='usage')renderUsage();
    }
  })();
  usageStore.inflight.set(entryKey,promise);
  const done=()=>{if(usageStore.inflight.get(entryKey)===promise)usageStore.inflight.delete(entryKey);};
  promise.then(done,done);
  return promise;
}
function usageSortOf(){
  return state.usageSort==='tokens'?'tokens':state.usageSort==='calls'?'calls':'cost';
}
function usageSortLabel(key){
  return key==='tokens'?'Token':key==='calls'?'调用次数':'费用';
}
function usageStageRows(u,totalCost){
  const q=String(state.usageQ||'').trim().toLowerCase();
  const stages=Array.isArray(u.stages)?u.stages:[];
  const rows=stages.map(stage=>{
    const task=tasks&&stage&&tasks[stage.id]?tasks[stage.id]:null;
    return {
      raw:stage,
      id:String(stage&&stage.id!==undefined&&stage.id!==null?stage.id:''),
      name:task&&task.name?String(task.name):String(stage&&stage.id!==undefined&&stage.id!==null?stage.id:''),
      status:task&&task.status?String(task.status):'',
      hasTask:!!task
    };
  });
  const filtered=q?rows.filter(row=>(row.id+' '+row.name).toLowerCase().includes(q)):rows;
  const key=usageSortOf();
  filtered.sort((a,b)=>{
    const av=Number(a.raw&&a.raw[key]),bv=Number(b.raw&&b.raw[key]);
    const diff=(Number.isFinite(bv)?bv:0)-(Number.isFinite(av)?av:0);
    if(diff!==0)return diff;
    return a.id.localeCompare(b.id,'en',{numeric:true});
  });
  return {rows:filtered,total:stages.length,key};
}
function usageProjectModel(){
  const entry=usageEntryOf(DATA&&DATA.name);
  const u=entry&&entry.status==='ready'?entry.usage:null;
  return u&&u.state==='ok'?u:null;
}
function taskUsageSectionHtml(t){
  const u=usageProjectModel();
  if(!u||!t)return '';
  const stage=(Array.isArray(u.stages)?u.stages:[]).find(item=>String(item&&item.id)===String(t.id));
  if(!stage)return '';
  const win=String(t.window||'');
  const openBtn=win
    ?`<button class="btn soft" type="button" data-open-session="usage-stage" data-session-window="${esc(win)}" title="在 DSH 里打开该员工会话">打开员工会话</button>`
    :'<button class="btn soft" type="button" disabled title="该环节未登记员工窗口，无法跳转">打开员工会话</button>';
  return `<div class="insp-section" data-usage-detail="stage" data-usage-stage-id="${esc(t.id)}">
    <h3>用量与费用</h3>
    <div class="insp-actions">${openBtn}</div>
    ${usageGroupSummaryHtml(stage)}
    <div data-usage-sessions="stage"><h3 class="usage-session-heading">逐会话明细</h3>${usageSessionsHtml(stage)}</div>
  </div>`;
}
function usageGroupSummaryHtml(group){
  const g=group&&typeof group==='object'?group:{};
  const found=g.found===true;
  const value=(text)=>found?text:'无记录';
  const cells=[
    ['Token 合计',value(usageNumberText(g.tokens))],
    ['费用',value(usageMoneyText(g.cost))],
    ['API 费用',value(usageMoneyText(g.apiCost))],
    ['调用次数',value(usageNumberText(g.calls))],
    ['会话数',value(usageNumberText(g.sessionCount))],
    ['缓存命中率',found?usageRateText(usageHitRateOf(g)):'无记录'],
    ['输入',found?usageNumberText(g.input):'无记录'],
    ['输出',found?usageNumberText(g.output):'无记录'],
    ['缓存读',found?usageNumberText(g.cacheRead):'无记录'],
    ['缓存写',found?usageNumberText(g.cacheWrite):'无记录'],
    ['推理',found?usageNumberText(g.reasoning):'无记录'],
  ];
  return `<div class="usage-detail-grid">${cells.map(([label,text])=>`<div class="usage-detail-cell"><span>${esc(label)}</span><b>${esc(text)}</b></div>`).join('')}</div>`;
}
function usageSessionRowHtml(session){
  const s=session&&typeof session==='object'?session:{};
  const id=String(s.id||'');
  const found=s.found===true;
  const openBtn=id
    ?`<button type="button" class="usage-session-open" data-open-session="usage-session" data-session-window="${esc(id)}" title="在 DSH 里打开这个会话">打开对话</button>`
    :'<button type="button" class="usage-session-open" disabled>打开对话</button>';
  const body=found
    ?`<div class="usage-session-tokens"><span>输入 ${esc(usageNumberText(s.input))}</span><span>输出 ${esc(usageNumberText(s.output))}</span><span>缓存读 ${esc(usageNumberText(s.cacheRead))}</span><span>缓存写 ${esc(usageNumberText(s.cacheWrite))}</span><span>推理 ${esc(usageNumberText(s.reasoning))}</span></div>
      <div class="usage-session-meta">调用 ${esc(usageNumberText(s.calls))} 次 · 费用 ${esc(usageMoneyText(s.cost))} · API ${esc(usageMoneyText(s.apiCost))} · 最近 <span title="${esc(s.lastAt||'')}">${esc(shortDateTime(s.lastAt)||'—')}</span></div>`
    :'<div class="usage-session-meta"><span class="usage-norecord">无记录</span></div>';
  return `<div class="usage-session-row" data-usage-session="${esc(id)}">
    <div class="usage-session-top"><span class="usage-session-id">${esc(id||'未知会话')}</span>${openBtn}</div>
    ${body}
  </div>`;
}
function usageSessionsHtml(group){
  const sessions=Array.isArray(group&&group.sessions)?group.sessions:[];
  if(!sessions.length||group.found!==true)return '<div class="insp-empty" data-usage-no-record="1">无记录</div>';
  return `<div class="usage-session-list">${sessions.map(usageSessionRowHtml).join('')}</div>`;
}
function openUsageController(){
  const u=usageProjectModel(); if(!u)return;
  const c=u.controller||{};
  state.inspect={kind:'usage-controller',id:String(c.id||'')}; renderInspector();
}
function openUsageUnassigned(){
  const u=usageProjectModel(); if(!u)return;
  state.inspect={kind:'usage-unassigned',id:'unassigned'}; renderInspector();
}
function renderUsage(){
  const unavailable=document.getElementById('usageUnavailable');
  const summary=document.getElementById('usageSummary');
  const mix=document.getElementById('usageMix');
  const table=document.getElementById('usageTable');
  const controller=document.getElementById('usageController');
  const unassigned=document.getElementById('usageUnassigned');
  const count=document.getElementById('usageCount');
  const clearViews=()=>{
    if(summary)summary.innerHTML='';
    if(mix)mix.innerHTML='';
    if(table)table.innerHTML='';
    if(controller)controller.innerHTML='';
    if(unassigned)unassigned.innerHTML='';
    if(count)count.textContent='';
  };
  const showStatus=(status,title,message,retry)=>{
    clearViews();
    if(unavailable){
      unavailable.hidden=false;
      unavailable.dataset.usageState=status;
      unavailable.innerHTML=`<b>${esc(title)}</b><span>${esc(message||'费用统计暂不可用')}</span>${retry?'<button type="button" class="btn soft usage-retry" data-usage-retry="1">重试</button>':''}`;
    }
  };
  if(DATA&&DATA.readError){showStatus('error','用量与费用暂不可用','读不到本项目：'+(DATA.readError||''),false);return;}
  const entry=usageEntryOf(DATA&&DATA.name);
  if(!entry||entry.status==='loading'){
    showStatus('loading','正在读取用量与费用','正在加载当前项目的 Token 用量与费用，其它视图可正常使用。',false);
    return;
  }
  if(entry.status==='error'){
    showStatus('error','用量与费用暂不可用',entry.reason||'用量读取失败',true);
    return;
  }
  const u=entry.usage;
  if(!u){showStatus('error','用量与费用暂不可用','服务端未返回 usage 数据',true);return;}
  if(u.state!=='ok'){showStatus('error','用量与费用暂不可用',u.reason||'费用统计暂不可用',true);return;}
  if(unavailable){
    const skipped=Number(u.skippedSessions)||0;
    unavailable.hidden=skipped<=0;
    unavailable.dataset.usageState=skipped>0?'partial':'ok';
    unavailable.innerHTML=skipped>0?`<b>部分费用尚未计入</b><span>${esc(String(skipped))} 个会话未能读取，以下合计仅含已读取会话。</span><button type="button" class="btn soft usage-retry" data-usage-retry="1">重试</button>`:'';
  }
  const totals=u.totals||{};
  const stageCount=Array.isArray(u.stages)?u.stages.length:0;
  if(summary){
    const cards=[
      ['cost',usageMoneyText(totals.cost),'费用（估算，¥）'],
      ['api',usageMoneyText(totals.apiCost),'API 按量费用（¥）'],
      ['tokens',usageNumberText(totals.tokens),'Token 合计'],
      ['calls',usageNumberText(totals.calls),'调用次数'],
      ['sessions',usageNumberText(totals.sessionCount),'会话数'],
      ['hit',totals.cacheHitRate===null||totals.cacheHitRate===undefined?'—':usageRateText(totals.cacheHitRate),'缓存命中率']
    ];
    summary.innerHTML=`<div class="stat-strip usage-cards">${cards.map(card=>`<div class="stat-cell usage-card" data-usage-card="${card[0]}"><b>${esc(card[1])}</b><span>${esc(card[2])}</span></div>`).join('')}</div>`;
  }
  if(mix){
    const parts=[
      ['input','输入',totals.input],
      ['output','输出',totals.output],
      ['cacheRead','缓存读',totals.cacheRead],
      ['cacheWrite','缓存写',totals.cacheWrite],
      ['reasoning','推理（已含在输出，不重复计）',totals.reasoning]
    ];
    const maxPart=Math.max(1,Number(totals.tokens)||0,Number(totals.reasoning)||0);
    const mixHtml=`<div class="panel usage-mix-panel"><div class="usage-panel-head"><h2>Token 构成</h2><span>Token 合计 = 输入 + 输出 + 缓存读 + 缓存写；推理属于输出，不另加到合计</span></div><div class="usage-mix-list">${parts.map(part=>{
      const value=Number(part[2])||0;
      const width=usageShareOf(value,maxPart)*100;
      return `<div class="usage-mix-row" data-usage-mix="${part[0]}"><span class="usage-mix-label">${esc(part[1])}</span><span class="usage-bar"><i style="width:${width.toFixed(1)}%"></i></span><span class="usage-mix-value">${esc(usageNumberText(value))}</span></div>`;
    }).join('')}</div></div>`;
    mix.innerHTML=mixHtml;
  }
  const totalCost=Number(totals.cost)||0;
  const {rows,total,key}=usageStageRows(u,totalCost);
  if(count)count.innerHTML=`显示 <b>${rows.length}</b> / ${total} 个环节 · 按${esc(usageSortLabel(key))}倒序`;
  if(table){
    const head=`<div class="usage-row usage-row-head" role="row"><span>环节号</span><span>名称</span><span>状态</span><span class="usage-num">Token</span><span class="usage-num">费用</span><span class="usage-num">API 费用</span><span class="usage-num">调用次数</span><span>占比</span></div>`;
    if(!rows.length){
      const emptyText=stageCount?'没有匹配的环节':'这个项目还没有环节记录';
      table.innerHTML=`<div class="usage-table-inner">${head}<div class="empty-state usage-empty"><b>${emptyText}</b>${stageCount?'调整搜索词再试。':'账本里尚未登记员工环节。'}</div></div>`;
    }else{
      const body=rows.map(row=>{
        const stage=row.raw||{};
        const found=stage.found===true;
        const share=usageShareOf(stage.cost,totalCost);
        const statusText=row.hasTask?taskStatusLabel(row.status):'未登记';
        return `<div class="usage-row${found?'':' usage-row-missing'}" role="row" tabindex="0" aria-label="查看环节 ${esc(row.id)} 用量详情" data-usage-row="${esc(row.id)}" data-usage-found="${found?'1':'0'}">
          <span class="usage-id">${esc(row.id)}</span><span class="usage-name" title="${esc(row.name)}">${esc(row.name)}</span>
          <span class="usage-status">${esc(statusText)}</span>
          <span class="usage-num">${found?esc(usageNumberText(stage.tokens)):'—'}</span>
          <span class="usage-num">${found?esc(usageMoneyText(stage.cost)):'<span class="usage-norecord">无记录</span>'}</span>
          <span class="usage-num">${found?esc(usageMoneyText(stage.apiCost)):'—'}</span>
          <span class="usage-num">${found?esc(usageNumberText(stage.calls)):'—'}</span>
          <span class="usage-share"><span class="usage-bar"><i style="width:${(share*100).toFixed(1)}%"></i></span><span class="usage-pct">${(share*100).toFixed(1)}%</span></span>
        </div>`;
      }).join('');
      table.innerHTML=`<div class="usage-table-inner">${head}${body}</div>`;
    }
  }
  if(controller){
    const ctrl=u.controller&&typeof u.controller==='object'?u.controller:{};
    const cFound=ctrl.found===true;
    controller.innerHTML=`<div class="usage-controller" data-usage-controller="1" role="button" tabindex="0" aria-label="查看总控会话用量详情">
      <div class="usage-controller-head"><b>总控会话</b><span>${esc(ctrl.id||'未登记总控会话')}</span><span>单列统计，不重复计入未挂环节；项目总 = 环节合计 + 总控会话 + 未挂环节</span>${cFound?'':'<span class="usage-norecord">无记录</span>'}</div>
      <div class="usage-controller-grid">
        <span><em>Token</em><b>${esc(usageNumberText(ctrl.tokens))}</b></span>
        <span><em>费用</em><b>${esc(usageMoneyText(ctrl.cost))}</b></span>
        <span><em>API 费用</em><b>${esc(usageMoneyText(ctrl.apiCost))}</b></span>
        <span><em>调用次数</em><b>${esc(usageNumberText(ctrl.calls))}</b></span>
        <span><em>会话数</em><b>${esc(usageNumberText(ctrl.sessionCount))}</b></span>
      </div>
    </div>`;
  }
  if(unassigned){
    const un=u.unassigned||{};
    const unFound=un.found===true;
    unassigned.innerHTML=`<div class="usage-unassigned" data-usage-unassigned="1" role="button" tabindex="0" aria-label="查看未挂环节会话用量详情">
      <div class="usage-unassigned-head"><b>未挂环节会话</b><span>不含总控会话；项目总 = 环节合计 + 总控会话 + 未挂环节</span>${unFound?'':'<span class="usage-norecord">无记录</span>'}</div>
      <div class="usage-unassigned-grid">
        <span><em>Token</em><b>${esc(usageNumberText(un.tokens))}</b></span>
        <span><em>费用</em><b>${esc(usageMoneyText(un.cost))}</b></span>
        <span><em>API 费用</em><b>${esc(usageMoneyText(un.apiCost))}</b></span>
        <span><em>调用次数</em><b>${esc(usageNumberText(un.calls))}</b></span>
        <span><em>会话数</em><b>${esc(usageNumberText(un.sessionCount))}</b></span>
      </div>
    </div>`;
  }
}

/* ───────────── 初始化 ───────────── */
function syncProjectChrome(){
  const m=DATA.meta||{};
  document.title=`${DATA.name} · 指挥全景（正式账本）`;
  document.getElementById('crumbProject').textContent=DATA.name;
  document.getElementById('sideProject').textContent=DATA.name;
  document.getElementById('sidePhase').textContent=DATA.batch||'—';
  document.getElementById('sideDesc').textContent=DATA.tagline||'';
  document.getElementById('snapTime').textContent=m.snapshotAt||DATA.snapshotAt||'—';
  const treeError=DATA.goalTree&&DATA.goalTree.ok===false;
  document.getElementById('mapDesc').textContent=DATA.readError?'本项目暂时读不到；不会展示任何账本内容，也不会借用其它项目的数据。':treeError?'目标树文件不可用；其它账本事实仍可查看，目标保持未归属/未归类。':(DATA.goals.length?'目标来自本项目正式确认的目标树；编号按父子关系与创建时间派生。点“展开”可就地打开多个目标的员工环节。':'这个项目还没有经确认的目标树；先从下方看账本里的真实记录，不会用环节列表冒充目标。');
  const allTasks=Object.values(tasks);
  const reqs=Object.values(DATA.requirements);
  const setText=(id,value)=>{const el=document.getElementById(id);if(el)el.textContent=String(value);};
  if(DATA.readError){
    for(const id of ['navMap','navStages','navReqs','navDebts','navDecisions','navPlanTree','navUsage','stTotal','stPass','stSent','stVoid','stReturns','reqTotal','reqActive','reqGlobal','reqScoped','reqTaskScoped','reqMust','reqShould','reqMay','debtTotal','debtMid','debtLow','debtNone','debtHigh'])setText(id,'—');
    for(const id of ['reqScopeFilter','reqAudienceFilter','reqStrengthFilter','reqStatusFilter'])document.querySelectorAll(`#${id} .seg-btn small`).forEach(el=>{el.textContent='—';});
  }else{
    m.requirementCount=reqs.length;m.goalCount=DATA.goals.length;
    setText('navMap',DATA.goals.length);setText('navStages',allTasks.length);setText('navReqs',reqs.length);setText('navDebts',DATA.debts.length);setText('navDecisions',DATA.decisions.length);
    const ptGoals=DATA.planTree&&Array.isArray(DATA.planTree.goals)?DATA.planTree.goals:[];setText('navPlanTree',ptGoals.length);
    setText('navUsage',usageBadgeText());
    setText('stTotal',allTasks.length);
    setText('stPass',allTasks.filter(t=>t.status==='pass').length);
    setText('stSent',allTasks.filter(t=>t.status==='已发'||t.status==='进行中').length);
    setText('stVoid',allTasks.filter(t=>t.status==='作废').length);
    setText('stReturns',allTasks.filter(t=>t.returns>0).length);
    setText('reqTotal',reqs.length);
    setText('reqActive',reqs.filter(r=>r.status==='生效').length);
    setText('reqGlobal',reqs.filter(r=>reqTypeInfo(r).scope==='global').length);
    setText('reqScoped',reqs.filter(r=>reqTypeInfo(r).scope==='scoped').length);
    setText('reqTaskScoped',reqs.filter(r=>reqTypeInfo(r).scope==='task').length);
    setText('reqMust',reqs.filter(r=>r.strength==='必须').length);
    setText('reqShould',reqs.filter(r=>r.strength==='应当').length);
    setText('reqMay',reqs.filter(r=>r.strength==='可以').length);
    setText('debtTotal',DATA.debts.length);
    for(const sev of ['中','低','未分级','高']){const map={'中':'debtMid','低':'debtLow','未分级':'debtNone','高':'debtHigh'};setText(map[sev],DATA.debts.filter(d=>d.severity===sev).length);}
  }
  const reqReset=document.getElementById('reqResetDemo');
  reqReset.hidden=true; reqReset.disabled=true;
  const reqAdd=document.getElementById('reqAddBtn'), writable=canWriteReqs();
  if(reqAdd){reqAdd.disabled=!writable;reqAdd.title=writable?'新增一条长期要求：经账本目录 记账.py 校验并原子落盘':'仅本项目总控会话可以新增要求';}
  const sel=document.getElementById('stageGoalFilter');
  sel.innerHTML='<option value="all">全部目标</option>';
  const options=orderedGoals();
  if(!DATA.readError)for(const g of options){const o=document.createElement('option');o.value=g.id;o.textContent=g.id+' · '+g.title;sel.appendChild(o);}
  sel.value='all';sel.disabled=DATA.readError||!options.length;sel.title=DATA.readError?'读不到本项目':(options.length?'':'这个项目尚未建立目标树');
  renderLegend();renderProjectMenu();
}
function resetViewControls(){
  for(const [inputId,key] of [['stageSearch','stageQ'],['reqSearch','reqQ'],['debtSearch','debtQ'],['decSearch','decQ'],['usageSearch','usageQ']]){
    const input=document.getElementById(inputId);input.value='';input.parentElement.querySelector('.search-clear').classList.remove('show');
  }
  document.querySelectorAll('#stageFilters .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.stageFilter==='all'));
  document.querySelectorAll('#reqScopeFilter .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.reqScope==='all'));
  document.querySelectorAll('#reqAudienceFilter .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.reqAudience==='all'));
  document.querySelectorAll('#reqStrengthFilter .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.reqStrength==='all'));
  document.querySelectorAll('#reqStatusFilter .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.reqStatus==='all'));
  document.querySelectorAll('#debtFilters .seg-btn').forEach(x=>x.classList.toggle('on',x.dataset.debtFilter==='all'));
  document.getElementById('stageGoalFilter').value='all';
  const usageSort=document.getElementById('usageSort');if(usageSort)usageSort.value='cost';
  const decStart=document.getElementById('decStart');if(decStart)decStart.value='';
  const decEnd=document.getElementById('decEnd');if(decEnd)decEnd.value='';
  const decDateError=document.getElementById('decDateError');if(decDateError){decDateError.textContent='';decDateError.hidden=true;}
  document.getElementById('stageScroller').scrollTop=0;document.getElementById('reqList').scrollTop=0;document.getElementById('debtList').scrollTop=0;document.getElementById('decList').scrollTop=0;
}
function loadProject(ref,opts={}){
  const project=projectByRef(ref)||defaultBundleProject();
  if(!project)return;
  stopMapAnimations();
  closeRequirementDialog();
  closeRestoreDialog();
  closeEvidenceDocument();
  reqDialogState={mode:'create',id:null,readOnly:false,busy:false,originalStatus:'',readbackFailed:false};
  expansionHome=null;
  closeGoalSelect(false);goalSelectOpenSet.debt.clear();goalSelectOpenSet.dec.clear();
  syncGoalReqDetails(project);
  DATA=project; goalById=new Map(DATA.goals.map(g=>[g.id,g])); tasks=DATA.tasks||{};
  planTreeReset();
  Object.assign(state,{expanded:[],inspect:null,filter:'all',scale:1,x:0,y:0,stageStatus:'all',stageGoal:'all',stageQ:'',reqScope:'all',reqAudience:'all',reqStrength:'all',reqStatus:'all',reqQ:'',reqActionError:'',debtSev:'all',debtCat:'all',debtGoals:[],debtQ:'',decGoals:[],decQ:'',decPage:1,decPages:1,decView:'goal',decDir:'desc',decStart:'',decEnd:'',decDateError:'',usageQ:'',usageSort:'cost'});
  setInspectorOpen(false);resetViewControls();syncProjectChrome();syncViewChrome();
  inspBody.innerHTML=''; inspEyebrow.textContent='详情';
  draw();applyView();
  renderStages(); renderRequirements(); renderDebts(); renderDecisions(); renderRecap(); renderPlanTree(); renderUsage();
  if(state.view==='usage')loadUsage();
  if(opts.persist)savePrefs({project:projectKeyOf(DATA)});
  if(state.view==='map'&&DATA.goals.length)requestAnimationFrame(()=>fit());
}
function init(){
  if(Array.isArray(prefs.cols)&&prefs.cols.length===8&&prefs.cols.every(n=>Number.isFinite(n)&&n>=40&&n<=720))state.colWidths=prefs.cols.map(n=>Math.round(n));
  app.classList.toggle('rail-collapsed',prefs.rail==='collapsed');applyRail();
  bindEvents();
  loadProject(defaultBundleProject());
  decUrlReady=true;
  applyDecUrlState();
  applyColWidths();
  inspBody.addEventListener('scroll',()=>{}, {passive:true});
  requestAnimationFrame(()=>{if(state.view==='map'&&DATA.goals.length)fit();applyColWidths();});
  document.documentElement.dataset.ready='1';
}
window.addEventListener('message',onPanoramaHostMessage);
init();
