'use strict';
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
const icon=name=>{const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('class','ui-icon');s.setAttribute('aria-hidden','true');const u=document.createElementNS('http://www.w3.org/2000/svg','use');u.setAttribute('href','/icons.svg#'+name);s.append(u);return s;};
const fmtVN=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'});
const dateVN=t=>fmtVN.format(new Date(t));
const timeVN=t=>new Date(t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',year:'numeric'});
const showDate=d=>d?d.split('-').reverse().join('/'):'';
const rangeText=(from,to)=>from||to?`${showDate(from)||'…'} – ${showDate(to)||'nay'}`:'mọi ngày';
const inRange=(d,s)=>(!s.from||d>=s.from)&&(!s.to||d<=s.to);
const PAGE=50;

let state={tournaments:[],rewards:[],deleted:[],backups:[],seasons:[],showAll:true,job:{},config:{}};
let selected=new Set(),page=0,lastJobRunning=null,lastFull=0,drawerId=null;

// ---------- tiện ích ----------
let toastTimer;
function toast(msg,{error=false,action=null}={}){
  const t=$('toast'),b=$('toast-action');
  $('toast-text').textContent=msg;t.className='toast'+(error?' error':'');t.hidden=false;
  b.hidden=!action;if(action){b.textContent=action.label;b.onclick=async()=>{t.hidden=true;await action.run();};}
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,action?10000:error?6000:3000);
}
async function api(url,payload){
  const r=await fetch(url,{method:'POST',headers:{'X-Logic-Action':'1','Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
  const j=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(j.error||'Lỗi '+r.status);
  return j;
}
async function action(url,payload,okMsg,opts){
  try{const j=await api(url,payload);await loadAll();if(okMsg)toast(typeof okMsg==='function'?okMsg(j):okMsg,opts?.(j));return j;}
  catch(e){toast(e.message,{error:true});}
}
function btn(text,cls,onclick,title){const b=el('button',text,'small '+(cls||''));b.type='button';b.onclick=onclick;if(title)b.title=title;return b;}
const isPublic=t=>!t.excluded&&t.inPublic;
const byId=id=>state.tournaments.find(t=>t.id===id);

// Tính / loại trừ có hoàn tác.
async function setIncluded(ids,include){
  const n=ids.length;
  return action('/api/admin/bulk',{ids,action:include?'include':'exclude'},(include?'Đã tính ':'Đã loại trừ ')+n+' giải',
    j=>({action:{label:'Hoàn tác',run:()=>restoreExcluded(j.previous)}}));
}
async function restoreExcluded(previous){
  try{
    const on=Object.keys(previous).filter(id=>!previous[id]),off=Object.keys(previous).filter(id=>previous[id]);
    if(on.length)await api('/api/admin/bulk',{ids:on,action:'include'});
    if(off.length)await api('/api/admin/bulk',{ids:off,action:'exclude'});
    await loadAll();toast('Đã hoàn tác');
  }catch(e){toast(e.message,{error:true});}
}
async function deleteIds(ids,label){
  if(!confirm(`Xóa ${label}?\nGiải bị xóa sẽ không được nhập lại khi quét cho tới khi bỏ chặn. Có thể hoàn tác trong 15 phút.`))return;
  const j=await action('/api/admin/bulk',{ids,action:'delete'},`Đã xóa ${ids.length} giải`,
    j=>({action:{label:'Hoàn tác',run:()=>action('/api/admin/undo-delete',{token:j.undo},'Đã khôi phục giải')}}));
  if(j){for(const id of ids)selected.delete(id);if(ids.includes(drawerId))closeDrawer();renderList();}
}
const refreshIds=ids=>action('/api/admin/bulk',{ids,action:'refresh'},`Đang tải lại ${ids.length} giải`);
const startSync=(q,msg)=>action('/api/admin/sync'+(q?'?'+q:''),null,msg);

// ---------- tab ----------
function showTab(){
  const name=(location.hash||'#overview').slice(1),cur=$('tab-'+name)?name:'overview';
  for(const s of document.querySelectorAll('.tab'))s.hidden=s.id!=='tab-'+cur;
  for(const a of document.querySelectorAll('[data-tab]')){a.classList.toggle('active',a.dataset.tab===cur);a.toggleAttribute('aria-current',a.dataset.tab===cur);}
}
addEventListener('hashchange',showTab);
const goTab=name=>{location.hash='#'+name;};

// ---------- tổng quan ----------
function renderJob(){
  const job=state.job,pill=$('job-pill');
  pill.textContent=job.running?`Đang đồng bộ ${job.done}/${job.total||'?'}`:job.errors?.length?`${job.errors.length} lỗi lần trước`:'Sẵn sàng';
  pill.className='pill '+(job.running?'running':job.errors?.length?'error':'soft');
  $('status').textContent=[job.mode,job.message,job.discovered!=null?`API trả ${job.discovered} giải`:'',job.skippedDeleted?`bỏ qua ${job.skippedDeleted} giải đã xóa`:'',job.total?`${job.done}/${job.total}`:'',job.finishedAt&&!job.running?'xong lúc '+timeVN(job.finishedAt):''].filter(Boolean).join(' · ');
  $('scan-summary').textContent=job.filters&&(job.filters.from||job.filters.to||job.filters.title)?`Bộ lọc lần quét: ${rangeText(job.filters.from,job.filters.to)} · ${job.filters.title||'mọi tên giải'}`:'';
  $('progress').max=job.total||1;$('progress').value=job.done||0;$('progress').hidden=!job.running;
  $('errors-box').hidden=!job.errors?.length;$('error-count').textContent=job.errors?.length||0;$('errors').textContent=(job.errors||[]).join('\n');
  for(const b of document.querySelectorAll('[data-job]'))b.disabled=!!job.running;
  updateBulk();
}
function renderStats(){
  const ts=state.tournaments,included=ts.filter(t=>!t.excluded).length,review=ts.filter(t=>!t.reviewed).length;
  $('stats').replaceChildren();
  for(const [label,value,sub] of [
    ['Giải đã lưu',ts.length,`${ts.filter(t=>t.daily).length} thuộc chuỗi hằng ngày`],
    ['Đang tính',included,`${ts.length-included} không tính`],
    ['Đang công khai',state.publicCount,state.showAll?'Cho xem Toàn bộ':`${state.seasons.filter(s=>s.published).length} đợt công khai`],
    ['Chờ duyệt',review,review?'Giải ngoài chuỗi mới nhập':'Không có'],
    ['Đồng bộ gần nhất',state.lastSync?timeVN(state.lastSync):'Chưa có',`Tự đồng bộ sau ${state.config.dailySync||'21:45'}`]]){
    const k=el('div',null,'kpi');k.append(el('span',label),el('strong',String(value)),el('small',sub));$('stats').append(k);
  }
  $('stats').lastChild.querySelector('strong').classList.add('text');
  const c=state.config;
  $('config').textContent=`CLB ${c.team} · ${c.creator} · ${c.name} · 10+0 · 90 phút · lấy ${c.recent} giải gần nhất`;
  $('tab-count').textContent=ts.length;
  $('season-count').textContent=state.seasons.length;
  const pending=state.rewards.filter(r=>r.status!=='awarded').length;
  $('reward-count').hidden=!pending;$('reward-count').textContent=pending;
}
function renderTodo(){
  const ts=state.tournaments,items=[];
  const add=(kind,iconName,text,buttons=[])=>items.push({kind,iconName,text,buttons});
  const job=state.job;
  if(!job.running&&job.errors?.length)add('bad','i-alert',`Lần đồng bộ trước có ${job.errors.length} lỗi.`,[
    ['Xem lỗi','',()=>{$('errors-box').open=true;$('errors-box').scrollIntoView({behavior:'smooth'});}],['Thử lại','primary',()=>startSync('all=1&recent=1','Bắt đầu đồng bộ')]]);
  const review=ts.filter(t=>!t.reviewed).map(t=>t.id);
  if(review.length)add('warn','i-alert',`${review.length} giải ngoài chuỗi hằng ngày mới nhập, chờ duyệt (đang chưa tính).`,[
    ['Xem','',()=>{$('m-status').value='review';page=0;goTab('tournaments');renderList();}],
    ['Tính tất cả','primary',()=>setIncluded(review,true)],['Bỏ qua tất cả','',()=>setIncluded(review,false)]]);
  const partial=ts.filter(t=>!t.fullResults).map(t=>t.id);
  if(partial.length)add('warn','i-alert',`${partial.length} giải thiếu dữ liệu (chỉ có Top 20 hoặc tải chưa đủ).`,[['Tải lại','primary',()=>refreshIds(partial)]]);
  const hidden=ts.filter(t=>!t.excluded&&!t.inPublic).length;
  if(hidden)add('warn','i-eye',`${hidden} giải đang tính nhưng không thuộc đợt giải công khai nào, khách không thấy.`,[['Mở Đợt giải','',()=>goTab('seasons')]]);
  if(!state.showAll&&!state.seasons.some(s=>s.published))add('bad','i-alert','Trang chủ đang trống: chưa có đợt giải công khai và không cho xem Toàn bộ.',[['Mở Đợt giải','primary',()=>goTab('seasons')]]);
  const pending=state.rewards.filter(r=>r.status!=='awarded').length;
  if(pending)add('warn','i-gift',`${pending} phần thưởng chờ trao.`,[['Xem','',()=>goTab('rewards')]]);
  const stale=!state.lastSync||Date.now()-new Date(state.lastSync)>36*3600e3;
  if(stale&&!job.running)add('warn','i-sync',state.lastSync?'Hơn 36 giờ chưa đồng bộ thành công.':'Chưa đồng bộ lần nào.',[['Đồng bộ ngay','primary',()=>startSync('all=1&recent=1','Bắt đầu đồng bộ')]]);
  const ul=$('todo');ul.replaceChildren();
  for(const it of items){
    const li=el('li',null,it.kind),row=el('div',null,'row');
    for(const [t,c,f] of it.buttons){const b=btn(t,c,f);if(job.running&&t!=='Xem'&&t!=='Xem lỗi'&&!t.startsWith('Mở'))b.disabled=true;row.append(b);}
    li.append(icon(it.iconName),el('span',it.text),row);ul.append(li);
  }
  if(!items.length){const li=el('li',null,'ok');li.append(icon('i-check'),el('span','Mọi thứ đã ổn. Không có việc cần xử lý.'));ul.append(li);}
  $('todo-count').hidden=!items.length;$('todo-count').textContent=items.length;
}

// ---------- giải đấu ----------
function filtered(){
  const q=$('m-search').value.trim().toLowerCase(),from=$('m-from').value,to=$('m-to').value,status=$('m-status').value;
  return state.tournaments.filter(t=>{
    if(q&&!(t.name.toLowerCase().includes(q)||t.id.toLowerCase().includes(q)||(t.note||'').toLowerCase().includes(q)))return false;
    if(from&&t.startDate<from||to&&t.startDate>to)return false;
    switch(status){
      case 'public':return isPublic(t);
      case 'review':return !t.reviewed;
      case 'included':return !t.excluded;
      case 'excluded':return t.excluded;
      case 'hidden':return !t.excluded&&!t.inPublic;
      case 'other':return !t.daily;
      case 'partial':return !t.fullResults;
    }
    return true;
  });
}
const tag=(text,cls)=>el('span',text,'tag '+cls);
function statusTags(t){
  const out=[];
  out.push(isPublic(t)?tag('Công khai','ok'):t.excluded?tag('Không tính','off'):tag('Chưa công khai','warn'));
  if(!t.reviewed)out.push(tag('Chờ duyệt','bad'));
  if(!t.daily)out.push(tag('Ngoài chuỗi','info'));
  if(!t.fullResults)out.push(tag('Thiếu dữ liệu','warn'));
  return out;
}
function toggle(t){
  const b=el('button',null,'toggle');b.type='button';b.setAttribute('role','switch');b.setAttribute('aria-checked',String(!t.excluded));
  b.setAttribute('aria-label',(t.excluded?'Tính ':'Loại trừ ')+t.name);b.title=t.excluded?'Đang không tính: bấm để tính':'Đang tính: bấm để loại trừ';
  b.disabled=!!state.job.running;b.onclick=()=>setIncluded([t.id],t.excluded);return b;
}
function renderList(){
  const rows=filtered(),pages=Math.max(1,Math.ceil(rows.length/PAGE));
  if(page>=pages)page=pages-1;
  const frag=document.createDocumentFragment();
  for(const t of rows.slice(page*PAGE,(page+1)*PAGE)){
    const tr=el('tr');if(selected.has(t.id))tr.classList.add('selected');
    const cb=el('input');cb.type='checkbox';cb.checked=selected.has(t.id);cb.setAttribute('aria-label','Chọn '+t.name);
    cb.onchange=()=>{cb.checked?selected.add(t.id):selected.delete(t.id);tr.classList.toggle('selected',cb.checked);updateBulk();};
    const c0=el('td',null,'c-check');c0.append(cb);
    const name=el('td',null,'name'),open=el('button',t.name,'linkish');open.type='button';open.onclick=()=>openDrawer(t.id);
    name.append(open,el('small',t.id+(t.note?' · '+t.note:''),'muted'));
    const st=el('td');st.append(...statusTags(t));
    const tg=el('td',null,'c-toggle');tg.append(toggle(t));
    tr.append(c0,name,el('td',timeVN(t.startsAt),'date'),el('td',String(t.nbPlayers??t.resultCount),'num'),el('td',t.winner||'—','win'),st,tg);
    frag.append(tr);
  }
  if(!rows.length){const tr=el('tr'),td=el('td','Không có giải phù hợp bộ lọc','empty');td.colSpan=7;tr.append(td);frag.append(tr);}
  $('events').replaceChildren(frag);
  const pager=$('pager');pager.replaceChildren();
  if(pages>1){
    const prev=btn('‹ Trước','ghost',()=>{page--;renderList();}),next=btn('Sau ›','ghost',()=>{page++;renderList();});
    prev.disabled=page===0;next.disabled=page>=pages-1;
    pager.append(prev,el('span',`Trang ${page+1}/${pages}`),next);
  }
  updateBulk(rows);
}
function updateBulk(rows=filtered()){
  for(const id of [...selected])if(!byId(id))selected.delete(id);
  const inView=rows.filter(t=>selected.has(t.id)).length;
  $('m-count').textContent=`Hiển thị ${rows.length}/${state.tournaments.length} giải · đã chọn ${selected.size}`;
  $('m-all').checked=rows.length>0&&inView===rows.length;
  $('m-all').indeterminate=inView>0&&inView<rows.length;
  for(const b of document.querySelectorAll('[data-bulk]'))b.disabled=!selected.size||!!state.job.running;
}
function renderDeleted(){
  $('deleted-count').textContent=state.deleted.length;
  const box=$('deleted');box.replaceChildren();
  for(const d of state.deleted){
    const row=el('div');
    row.append(el('span',`${d.name||d.id} · ${d.startsAt?showDate(dateVN(d.startsAt)):''} · ${d.id}`),btn('Bỏ chặn','',()=>action('/api/admin/undelete',{ids:[d.id]},'Đã bỏ chặn. Quét lại để nhập giải.')));
    box.append(row);
  }
  if(!state.deleted.length)box.append(el('p','Chưa có giải nào bị xóa.','muted'));
}

// ---------- ngăn chi tiết giải ----------
let drawerResults=[];
async function openDrawer(id){
  drawerId=id;
  try{
    const r=await fetch('/api/admin/tournament?id='+encodeURIComponent(id));if(!r.ok)throw Error('Không tải được giải');
    const d=await r.json();drawerResults=d.results;
    const t={...byId(id),...d};
    $('d-title').textContent=t.name;$('d-date').textContent=timeVN(t.startsAt)+' · '+t.id;
    $('d-tags').replaceChildren(...statusTags(t));
    const acts=$('d-actions');acts.replaceChildren();
    const lichess=el('a','Mở trên Lichess','btn small ghost');lichess.href='https://lichess.org/tournament/'+encodeURIComponent(id);lichess.target='_blank';lichess.rel='noopener';
    acts.append(lichess,btn(t.excluded?'Tính vào thống kê':'Loại trừ',t.excluded?'primary':'',async()=>{await setIncluded([id],t.excluded);openDrawer(id);}),
      btn('Tải lại kết quả','',()=>refreshIds([id])),btn('Xóa','danger',()=>deleteIds([id],`giải "${t.name}"`)));
    for(const b of acts.querySelectorAll('button'))b.disabled=!!state.job.running;
    $('d-note').value=t.note||'';
    $('d-meta').textContent=`${t.nbPlayers??'—'} kỳ thủ · ${d.results.length} kết quả đã lưu`+(t.minutes?` · ${t.clock?.limit/60}+${t.clock?.increment} · ${t.minutes} phút`:'');
    renderDrawerResults(20);
    $('drawer').hidden=$('drawer-backdrop').hidden=false;$('d-close').focus();
  }catch(e){toast(e.message,{error:true});}
}
function renderDrawerResults(limit){
  const frag=document.createDocumentFragment();
  for(const r of drawerResults.slice(0,limit)){const tr=el('tr'),u=el('td'),a=el('a',r.username);a.href='/profile?user='+encodeURIComponent(r.username);a.target='_blank';u.append(a);tr.append(el('td',r.rank,'num'),u,el('td',r.score??'—','num'));frag.append(tr);}
  if(!drawerResults.length){const tr=el('tr'),td=el('td','Chưa có kết quả','empty');td.colSpan=3;tr.append(td);frag.append(tr);}
  $('d-results').replaceChildren(frag);
  $('d-more').hidden=drawerResults.length<=limit;$('d-more').textContent=`Xem tất cả ${drawerResults.length} kỳ thủ`;
}
function closeDrawer(){drawerId=null;$('drawer').hidden=$('drawer-backdrop').hidden=true;}
$('d-close').onclick=closeDrawer;$('drawer-backdrop').onclick=closeDrawer;
addEventListener('keydown',e=>{if(e.key==='Escape'&&drawerId)closeDrawer();});
$('d-more').onclick=()=>renderDrawerResults(Infinity);
$('d-note-save').onclick=async()=>{if(!drawerId)return;await action('/api/admin/note',{id:drawerId,note:$('d-note').value},'Đã lưu ghi chú');};

// ---------- đợt giải ----------
const seasonCount=s=>state.tournaments.filter(t=>!t.excluded&&inRange(t.startDate,s)).length;
async function saveSeasons(seasons,showAll=state.showAll,msg='Đã lưu đợt giải'){return action('/api/admin/seasons',{seasons,showAll},msg);}
function renderSeasons(){
  $('show-all').checked=state.showAll;
  const pub=state.seasons.filter(s=>s.published),def=pub.find(s=>s.isDefault);
  $('season-summary').textContent=`Trang chủ đang công khai ${state.publicCount} giải. `+
    (pub.length?`Đợt công khai: ${pub.map(s=>s.name).join(', ')}. `:'Chưa có đợt công khai. ')+
    (def?`Mở trang sẽ chọn sẵn “${def.name}”.`:state.showAll?'Mở trang sẽ hiện Toàn bộ.':'');
  const box=$('seasons');box.replaceChildren();
  state.seasons.forEach((s,i)=>{
    const card=el('div',null,'season'+(s.published?' published':'')+(s.isDefault?' is-default':''));
    const name=el('input');name.value=s.name;name.maxLength=80;name.required=true;
    const from=el('input');from.type='date';from.value=s.from;
    const to=el('input');to.type='date';to.value=s.to;
    const save=btn('Lưu','primary',()=>{
      if(from.value&&to.value&&from.value>to.value)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',{error:true});
      const list=state.seasons.map((x,j)=>j===i?{...x,name:name.value.trim(),from:from.value,to:to.value}:x);saveSeasons(list);
    });save.disabled=true;
    for(const inp of [name,from,to])inp.oninput=()=>{save.disabled=false;};
    const wrap=(label,input)=>{const l=el('label',label);l.append(input);return l;};
    const pubBox=el('input');pubBox.type='checkbox';pubBox.checked=s.published;
    pubBox.onchange=()=>saveSeasons(state.seasons.map((x,j)=>j===i?{...x,published:pubBox.checked,isDefault:pubBox.checked&&x.isDefault}:x),state.showAll,pubBox.checked?'Đã công khai đợt':'Đã ẩn đợt');
    const defBox=el('input');defBox.type='checkbox';defBox.checked=!!s.isDefault;defBox.disabled=!s.published;
    defBox.onchange=()=>saveSeasons(state.seasons.map((x,j)=>({...x,isDefault:j===i?defBox.checked:false})),state.showAll,defBox.checked?'Đã đặt đợt mặc định':'Đã bỏ mặc định');
    const pubL=el('label',null,'check');pubL.append(pubBox,'Công khai');
    const defL=el('label',null,'check');defL.append(defBox,'Chọn sẵn khi mở trang');
    const preview=el('a',null,'btn small ghost');preview.append(icon('i-eye'),'Xem trước');
    preview.href='/?preview=1'+(s.from?'&from='+s.from:'')+(s.to?'&to='+s.to:'');preview.target='_blank';preview.rel='noopener';
    const img=btn('Ảnh Top 10','',()=>seasonPoster(s));img.prepend(icon('i-image'));
    const award=btn('Trao thưởng','',()=>{$('award-season').value=s.id;goTab('rewards');loadAward();});award.prepend(icon('i-trophy'));
    const del=btn('Xóa','danger',()=>{if(confirm(`Xóa đợt “${s.name}”? Giải đấu không bị ảnh hưởng.`))saveSeasons(state.seasons.filter((_,j)=>j!==i),state.showAll,'Đã xóa đợt');});
    const meta=el('div',null,'meta'),acts=el('div',null,'row');
    acts.append(preview,img,award,del);
    meta.append(pubL,defL,el('span',`${seasonCount(s)} giải đang tính trong đợt`),acts);
    card.append(wrap('Tên đợt',name),wrap('Từ ngày',from),wrap('Đến ngày',to),save,meta);
    box.append(card);
  });
  if(!state.seasons.length)box.append(el('p','Chưa có đợt giải nào. Thêm đợt ở bên dưới.','muted'));
}
$('show-all').onchange=()=>{
  const on=$('show-all').checked;
  if(!on&&!state.seasons.some(s=>s.published)&&!confirm('Chưa có đợt công khai nào: trang chủ sẽ trống. Vẫn tắt?')){$('show-all').checked=true;return;}
  saveSeasons(state.seasons,on,on?'Khách xem được Toàn bộ':'Khách chỉ xem các đợt công khai');
};
$('season-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('season-from').value,to=$('season-to').value;
  if(!from&&!to)return toast('Cần ít nhất một ngày',{error:true});
  if(from&&to&&from>to)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',{error:true});
  const j=await saveSeasons([...state.seasons,{name:$('season-name').value.trim(),from,to,published:$('season-published').checked}],state.showAll,'Đã thêm đợt giải');
  if(j)$('season-form').reset();
};
async function previewData(from,to){
  const q=new URLSearchParams();if(from)q.set('from',from);if(to)q.set('to',to);
  const r=await fetch('/api/admin/preview?'+q);if(!r.ok)throw Error('Không tải được bảng xếp hạng');return r.json();
}
// Ảnh Top 10 của một đợt (1080×1350) để đăng mạng xã hội.
async function seasonPoster(s){
  try{
    const d=await previewData(s.from,s.to),top=d.ranking.slice(0,10);
    if(!top.length)return toast('Đợt này chưa có kết quả',{error:true});
    const c=document.createElement('canvas');c.width=1080;c.height=1350;const x=c.getContext('2d');
    const g=x.createLinearGradient(0,0,0,1350);g.addColorStop(0,'#1d1b16');g.addColorStop(1,'#1f4d3a');x.fillStyle=g;x.fillRect(0,0,1080,1350);
    x.strokeStyle='#c99a2e';x.lineWidth=4;x.strokeRect(36,36,1008,1278);
    x.textAlign='center';
    const txt=(t,X,y,size,color,font='bold',family='Georgia, serif',align='center')=>{x.textAlign=align;x.fillStyle=color;x.font=`${font} ${size}px ${family}`;x.fillText(t,X,y,align==='center'?960:520);};
    txt('GIẢI CỜ VUA.ONLINE',540,118,32,'#c99a2e','800','Arial, sans-serif');
    txt('BẢNG VINH DANH',540,200,60,'#fffdf8');
    txt(s.name,540,268,40,'#e8c766');
    txt(`${rangeText(s.from,s.to)} · ${d.tournaments.length} giải`,540,316,26,'#bdb39c','500','Arial, sans-serif');
    const medal=['#c99a2e','#b9bec2','#d08a52'];
    top.forEach((p,i)=>{
      const y=400+i*88;
      x.fillStyle=i<3?'rgba(201,154,46,.14)':'rgba(255,255,255,.05)';x.fillRect(90,y-50,900,74);
      x.beginPath();x.arc(150,y-13,26,0,Math.PI*2);x.fillStyle=medal[i]||'rgba(255,255,255,.15)';x.fill();
      txt(String(i+1),150,y-2,28,i<3?'#1d1b16':'#fffdf8');
      txt(p.username,200,y,34,'#fffdf8','700','Arial, sans-serif','left');
      txt(`${p.top20} lượt Top 20`,960,y-8,28,'#e8c766','700','Arial, sans-serif','right');
      txt(`${p.champion} vô địch · ${p.badge}`,960,y+18,19,'#bdb39c','500','Arial, sans-serif','right');
    });
    txt('CLB Cờ Vua Logic · Đấu trường hằng ngày trên Lichess',540,1290,24,'#bdb39c','500','Arial, sans-serif');
    c.toBlob(b=>{if(!b)return;const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='top10-'+(s.name||'dot-giai').replace(/[^\p{L}\p{N}]+/gu,'-')+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);},'image/png');
  }catch(e){toast(e.message,{error:true});}
}

// ---------- phần thưởng ----------
const rewardType={cup:'Cúp',medal:'Huy chương',gift:'Quà tặng'};
function fillAwardSeasons(){
  const sel=$('award-season'),cur=sel.value;sel.replaceChildren();
  for(const s of state.seasons){const o=el('option',`${s.name} (${rangeText(s.from,s.to)})`);o.value=s.id;sel.append(o);}
  const all=el('option','Toàn bộ giải đang tính');all.value='';sel.append(all);
  sel.value=awardInit&&[...sel.options].some(o=>o.value===cur)?cur:(state.seasons.find(s=>s.isDefault)?.id??state.seasons[0]?.id??'');
  awardInit=true;
}
let awardInit=false;
let awardSeq=0;
async function loadAward(){
  const n=++awardSeq,s=state.seasons.find(x=>x.id===$('award-season').value)||{name:'Toàn bộ',from:'',to:''};
  const list=$('award-list');list.replaceChildren(el('li','Đang tải…','muted'));
  try{
    const d=await previewData(s.from,s.to);if(n!==awardSeq)return;
    list.replaceChildren();
    d.ranking.slice(0,10).forEach((p,i)=>{
      const li=el('li'),has=state.rewards.some(r=>r.username.toLowerCase()===p.username.toLowerCase()&&r.title.includes(s.name));
      li.append(el('span',String(i+1),'pos'),el('span',p.username,'who'),el('span',`${p.top20} Top 20 · ${p.champion} vô địch`,'muted small'));
      if(has)li.append(el('span','Đã ghi nhận','tag ok done'));
      else li.append(btn('Trao','primary',()=>{
        $('username').value=p.username;$('type').value=i===0?'cup':i<3?'medal':'gift';
        $('title').value=`Hạng ${i+1} · ${s.name}`;$('reward-status').value='pending';
        const card=$('reward-card');card.scrollIntoView({behavior:'smooth',block:'center'});card.classList.remove('flash');void card.offsetWidth;card.classList.add('flash');$('title').focus();
      }));
      list.append(li);
    });
    if(!d.ranking.length)list.append(el('li','Chưa có kết quả trong đợt này.','muted'));
  }catch(e){if(n===awardSeq)list.replaceChildren(el('li',e.message,'muted'));}
}
$('award-season').onchange=loadAward;
function renderRewards(){
  const frag=document.createDocumentFragment();
  for(const r of state.rewards){
    const tr=el('tr'),acts=el('td'),box=el('div',null,'actions');
    box.append(btn(r.status==='awarded'?'Chuyển chờ trao':'Xác nhận đã trao',r.status==='awarded'?'':'primary',()=>action('/api/admin/reward',{...r,status:r.status==='awarded'?'pending':'awarded'},'Đã cập nhật')),
      btn('Xóa','danger',()=>{if(confirm('Xóa phần thưởng này?'))action('/api/admin/reward-delete',{id:r.id},'Đã xóa phần thưởng');}));
    acts.append(box);
    const st=el('td');st.append(r.status==='awarded'?tag('Đã trao','ok'):tag('Chờ trao','warn'));
    const user=el('td'),a=el('a',r.username);a.href='/profile?user='+encodeURIComponent(r.username);a.target='_blank';user.append(a);
    tr.append(el('td',showDate(r.date)),user,el('td',rewardType[r.type]||r.type),el('td',r.title),st,acts);
    frag.append(tr);
  }
  if(!state.rewards.length){const tr=el('tr'),td=el('td','Chưa có phần thưởng','empty');td.colSpan=6;tr.append(td);frag.append(tr);}
  $('rewards').replaceChildren(frag);
}

// ---------- sao lưu ----------
function renderBackups(){
  const box=$('backups');box.replaceChildren();
  for(const b of state.backups){
    const row=el('div'),a=el('a','Tải về','btn small');a.href='/api/admin/backup-file?name='+encodeURIComponent(b.name);
    row.append(el('span',`${showDate(b.name.slice(0,10))} · ${(b.size/1024).toFixed(0)} KB`),a);box.append(row);
  }
  if(!state.backups.length)box.append(el('p','Chưa có bản sao lưu.','muted'));
}

// ---------- tải dữ liệu ----------
async function loadAll(){
  try{
    const r=await fetch('/api/admin/status');if(!r.ok)throw Error('Không thể tải dữ liệu quản trị');
    state=await r.json();lastFull=Date.now();lastJobRunning=state.job.running;
    renderStats();renderJob();renderTodo();renderList();renderDeleted();renderSeasons();renderRewards();renderBackups();
    const before=$('award-season').value;fillAwardSeasons();if(!$('tab-rewards').hidden&&before!==$('award-season').value)loadAward();
  }catch(e){$('status').textContent=e.message;}
}
// Hỏi nhẹ trạng thái tiến trình; chỉ tải toàn bộ khi tiến trình vừa kết thúc hoặc định kỳ khi đang chạy.
async function poll(){
  try{
    const r=await fetch('/api/admin/job');
    if(r.ok){
      const job=await r.json();state.job=job;renderJob();
      if(lastJobRunning&&!job.running){toast(job.message,{error:!!job.errors?.length});await loadAll();}
      else if(job.running&&Date.now()-lastFull>8000)await loadAll();
      lastJobRunning=job.running;
    }
  }catch{}
  setTimeout(poll,state.job.running?1500:8000);
}

// ---------- sự kiện ----------
$('sync').onclick=()=>startSync('all=1&recent=1','Bắt đầu đồng bộ các giải gần nhất');
$('scan-all').onclick=()=>{if(confirm('Quét toàn bộ lịch sử Arena của CLB? Có thể mất nhiều phút.'))startSync('all=1','Bắt đầu quét toàn bộ');};
$('refresh').onclick=()=>{if(confirm('Tải lại kết quả tất cả giải thuộc chuỗi hằng ngày?'))startSync('refresh=1','Bắt đầu tải lại');};
$('refresh-all').onclick=()=>{if(confirm('Tải lại kết quả mọi giải Arena đã kết thúc? Việc này có thể mất nhiều phút.'))startSync('all=1&refresh=1','Bắt đầu tải lại');};
$('scan-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('scan-from').value,to=$('scan-to').value,title=$('scan-title').value.trim();
  if(from&&to&&from>to)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',{error:true});
  const j=await startSync(new URLSearchParams({all:'1',from,to,title,refresh:$('scan-mode').value==='refresh'?'1':'0'}),'Bắt đầu quét theo bộ lọc');
  if(j&&$('scan-season').checked){
    if(!from&&!to)return toast('Cần chọn ngày để tạo đợt giải',{error:true});
    await saveSeasons([...state.seasons,{name:title||`Đợt ${rangeText(from,to)}`,from,to,published:false}],state.showAll,'Đã tạo đợt giải (chưa công khai)');
  }
};

for(const id of ['m-search','m-from','m-to','m-status'])$(id).addEventListener(id==='m-search'?'input':'change',()=>{page=0;renderList();});
$('m-reset').onclick=()=>{$('m-search').value=$('m-from').value=$('m-to').value='';$('m-status').value='all';page=0;renderList();};
$('m-all').onchange=()=>{const on=$('m-all').checked;for(const t of filtered())on?selected.add(t.id):selected.delete(t.id);renderList();};
for(const b of document.querySelectorAll('[data-bulk]'))b.onclick=async()=>{
  const act=b.dataset.bulk,ids=[...selected];if(!ids.length)return;
  if(act==='delete')return deleteIds(ids,ids.length+' giải đã chọn');
  if(act==='refresh'){if(confirm(`Tải lại kết quả ${ids.length} giải đã chọn?`))refreshIds(ids);return;}
  const j=await setIncluded(ids,act==='include');if(j){selected.clear();renderList();}
};

$('reward-form').onsubmit=async e=>{
  e.preventDefault();
  const j=await action('/api/admin/reward',{username:$('username').value.trim(),type:$('type').value,title:$('title').value,status:$('reward-status').value},'Đã lưu phần thưởng');
  if(j){$('reward-form').reset();loadAward();}
};
$('backup').onclick=()=>action('/api/admin/backup',null,'Đã tạo bản sao lưu');
addEventListener('hashchange',()=>{if(location.hash==='#rewards')loadAward();});

showTab();
loadAll().then(()=>{if(location.hash==='#rewards')loadAward();setTimeout(poll,state.job.running?1500:8000);});
