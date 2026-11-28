const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
const dateVN=t=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const showDate=d=>d?d.split('-').reverse().join('/'):'';
let presetLoaded=false;
const presetText=p=>(p.label||'Đề xuất')+' ('+showDate(p.from)+' – '+showDate(p.to)+')';
function renderPreset(){
  const p=state.preset;
  if(!presetLoaded){$('preset-from').value=p?.from||'';$('preset-to').value=p?.to||'';$('preset-label').value=p?.label||'';$('preset-default').checked=!!p?.isDefault;presetLoaded=true;}
  $('preset-summary').textContent=p?'Trang chủ đang có lựa chọn: '+presetText(p)+(p.isDefault?' · được chọn sẵn khi mở trang.':'.'):'Chưa bật khoảng đề xuất.';
}
let state={tournaments:[],display:{from:'',to:''},deleted:[],job:{}},selected=new Set(),listKey='',displayLoaded=false;

async function action(url,payload,{reload=true}={}){
  try{
    const r=await fetch(url,{method:'POST',headers:{'X-Logic-Action':'1','Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(j.error||'Lỗi '+r.status);
    if(reload)await load(true);
    return j;
  }catch(e){alert(e.message);}
}

function renderRewards(rewards){
  $('rewards').replaceChildren();
  for(const p of rewards){
    const row=el('div',undefined,'event');
    const b=el('button',p.status==='awarded'?'Chuyển chờ trao':'Xác nhận đã trao');
    b.onclick=()=>action('/api/admin/reward',{...p,status:p.status==='awarded'?'pending':'awarded'});
    const del=el('button','Xóa','danger');
    del.onclick=()=>{if(confirm('Xóa phần thưởng này?'))action('/api/admin/reward-delete',{id:p.id});};
    row.append(el('span',p.username+' · '+p.title+' · '+(p.status==='awarded'?'Đã trao':'Chờ trao')),b,del);
    $('rewards').append(row);
  }
}

function isPublic(t){return !t.excluded&&t.inDisplay;}
function filtered(){
  const q=$('m-search').value.trim().toLowerCase(),from=$('m-from').value,to=$('m-to').value,status=$('m-status').value;
  return state.tournaments.filter(t=>{
    const d=dateVN(t.startsAt);
    if(q&&!(t.name.toLowerCase().includes(q)||t.id.toLowerCase().includes(q)||(t.note||'').toLowerCase().includes(q)))return false;
    if(from&&d<from||to&&d>to)return false;
    switch(status){
      case 'public':return isPublic(t);
      case 'included':return !t.excluded;
      case 'excluded':return t.excluded;
      case 'outside':return !t.inDisplay;
      case 'other':return !t.daily;
      case 'partial':return !t.fullResults;
    }
    return true;
  }).sort((a,b)=>new Date(b.startsAt)-new Date(a.startsAt));
}

function tag(text,cls){return el('span',text,'tag '+cls);}
function renderList(){
  const rows=filtered(),busy=state.job.running;
  for(const id of [...selected])if(!state.tournaments.some(t=>t.id===id))selected.delete(id);
  $('events').replaceChildren();
  for(const t of rows){
    const tr=el('tr');
    const cb=el('input');cb.type='checkbox';cb.checked=selected.has(t.id);cb.setAttribute('aria-label','Chọn '+t.name);
    cb.onchange=()=>{cb.checked?selected.add(t.id):selected.delete(t.id);updateBulk();};
    const nameCell=el('td');
    const a=el('a',t.name);a.href='https://lichess.org/tournament/'+encodeURIComponent(t.id);a.target='_blank';a.rel='noopener';
    nameCell.append(a,el('small',t.id+(t.note?' · '+t.note:'')));
    const status=el('td');
    status.append(isPublic(t)?tag('Hiện trang chủ','ok'):t.excluded?tag('Không tính','off'):tag('Ngoài phạm vi','warn'));
    if(!t.daily)status.append(tag('Ngoài chuỗi','info'));
    if(!t.fullResults)status.append(tag('Thiếu dữ liệu','warn'));
    const acts=el('td',undefined,'actions');
    const tog=el('button',t.excluded?'Khôi phục':'Loại trừ',t.excluded?'':'secondary');tog.disabled=busy;
    tog.onclick=()=>action('/api/admin/bulk',{ids:[t.id],action:t.excluded?'include':'exclude'});
    const ref=el('button','Tải lại','secondary');ref.disabled=busy;ref.title='Tải lại kết quả từ Lichess';
    ref.onclick=()=>action('/api/admin/bulk',{ids:[t.id],action:'refresh'});
    const note=el('button','Ghi chú','secondary');note.disabled=busy;
    note.onclick=()=>{const v=prompt('Ghi chú nội bộ cho giải (tối đa 200 ký tự, để trống để xóa):',t.note||'');if(v!==null)action('/api/admin/note',{id:t.id,note:v});};
    const del=el('button','Xóa','danger');del.disabled=busy;
    del.onclick=()=>{if(confirm(`Xóa giải "${t.name}" (${showDate(dateVN(t.startsAt))})?\nGiải sẽ không được nhập lại khi quét cho tới khi bỏ chặn.`))action('/api/admin/bulk',{ids:[t.id],action:'delete'});};
    acts.append(tog,ref,note,del);
    const c0=el('td');c0.append(cb);
    tr.append(c0,nameCell,el('td',new Date(t.startsAt).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'})),el('td',String(t.nbPlayers??t.resultCount)),el('td',t.winner||'—'),status,acts);
    $('events').append(tr);
  }
  if(!rows.length){const tr=el('tr'),td=el('td','Không có giải phù hợp bộ lọc');td.colSpan=7;tr.append(td);$('events').append(tr);}
  updateBulk();
}
function updateBulk(){
  const rows=filtered(),inView=rows.filter(t=>selected.has(t.id)).length;
  $('m-count').textContent=`Đang lọc ${rows.length}/${state.tournaments.length} giải · Đã chọn ${selected.size}`;
  $('m-all').checked=rows.length>0&&inView===rows.length;
  $('m-all').indeterminate=inView>0&&inView<rows.length;
  for(const b of document.querySelectorAll('[data-bulk]'))b.disabled=!selected.size||state.job.running;
}

function renderDisplay(){
  const {from,to}=state.display;
  if(!displayLoaded){$('display-from').value=from;$('display-to').value=to;displayLoaded=true;}
  const range=from||to?`từ ${from?showDate(from):'(không giới hạn)'} đến ${to?showDate(to):'(không giới hạn)'}`:'tất cả các ngày';
  const outside=state.tournaments.filter(t=>!t.excluded&&!t.inDisplay).length;
  $('display-summary').textContent=`Trang chủ đang hiển thị ${state.publicCount} giải, ${range}.`+(outside?` ${outside} giải đang tính nằm ngoài phạm vi nên bị ẩn.`:'');
}

function renderDeleted(){
  $('deleted-count').textContent=state.deleted.length;
  $('deleted').replaceChildren();
  for(const d of state.deleted){
    const row=el('div',undefined,'event');
    const b=el('button','Bỏ chặn','secondary');
    b.onclick=()=>action('/api/admin/undelete',{ids:[d.id]});
    row.append(el('span',`${d.name||d.id} · ${d.startsAt?showDate(dateVN(d.startsAt)):''} · ${d.id}`),b);
    $('deleted').append(row);
  }
  if(!state.deleted.length)$('deleted').append(el('p','Chưa có giải nào bị xóa.'));
  else $('deleted').append(el('p','Sau khi bỏ chặn, chạy quét lại để nhập giải.'));
}

async function load(force=false){
  try{
    const r=await fetch('/api/admin/status');if(!r.ok)throw Error('Không thể tải quản trị');
    const s=await r.json(),{job,tournaments,config,rewards}=s;
    state=s;
    renderRewards(rewards);
    $('config').textContent=`CLB ${config.team} · ${config.creator} · ${config.name} · 10+0 · 90 phút`;
    $('status').textContent=`${job.mode||''} | ${job.message} | API trả ${job.discovered??0} giải${job.skippedDeleted?` (bỏ qua ${job.skippedDeleted} giải đã xóa)`:''} | ${job.done}/${job.total} | Đã lưu ${tournaments.length} giải (${tournaments.filter(t=>!t.excluded).length} được tính, ${s.publicCount} hiện trang chủ)`;
    $('scan-summary').textContent=job.filters?`Bộ lọc lần quét: ${job.filters.from||'Không giới hạn'} → ${job.filters.to||'Không giới hạn'} · ${job.filters.title||'Mọi tên giải'}`:'';
    $('progress').max=job.total||1;$('progress').value=job.done;
    $('errors').textContent=job.errors.join('\n');
    for(const id of ['scan-custom','sync','refresh','scan-all','refresh-all'])$(id).disabled=job.running;
    renderDisplay();renderPreset();renderDeleted();
    // Chỉ vẽ lại danh sách khi dữ liệu thay đổi để không mất thao tác đang dở.
    const key=JSON.stringify([tournaments,job.running,s.display]);
    if(force||key!==listKey){listKey=key;renderList();}
  }catch(e){$('status').textContent=e.message;}
}

$('sync').onclick=()=>action('/api/admin/sync');
$('refresh').onclick=()=>{if(confirm('Tải lại kết quả tất cả giải phù hợp?'))action('/api/admin/sync?refresh=1');};
$('scan-all').onclick=()=>action('/api/admin/sync?all=1');
$('refresh-all').onclick=()=>{if(confirm('Tải lại kết quả mọi giải Arena đã kết thúc?'))action('/api/admin/sync?all=1&refresh=1');};
$('reward-form').onsubmit=e=>{e.preventDefault();action('/api/admin/reward',{username:$('username').value,type:$('type').value,title:$('title').value,status:$('reward-status').value});};
$('backup').onclick=()=>action('/api/admin/backup');

$('scan-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('scan-from').value,to=$('scan-to').value;
  if(from&&to&&from>to)return alert('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  const setDisplay=$('scan-display').checked;
  const q=new URLSearchParams({all:'1',from,to,title:$('scan-title').value.trim(),refresh:$('scan-mode').value==='refresh'?'1':'0',setDisplay:setDisplay?'1':'0'});
  if(setDisplay){displayLoaded=false;$('m-from').value=from;$('m-to').value=to;}
  await action('/api/admin/sync?'+q);
};

$('display-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('display-from').value,to=$('display-to').value;
  if(from&&to&&from>to)return alert('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  const j=await action('/api/admin/display',{from,to});
  if(j)alert('Đã lưu phạm vi hiển thị trang chủ.');
};
$('display-clear').onclick=async()=>{
  if(!confirm('Hiển thị tất cả giải đang tính trên trang chủ, không giới hạn ngày?'))return;
  $('display-from').value=$('display-to').value='';
  await action('/api/admin/display',{from:'',to:''});
};

for(const id of ['m-search','m-from','m-to','m-status'])$(id).addEventListener(id==='m-search'?'input':'change',renderList);
$('m-reset').onclick=()=>{$('m-search').value=$('m-from').value=$('m-to').value='';$('m-status').value='all';renderList();};
$('m-all').onchange=()=>{for(const t of filtered())$('m-all').checked?selected.add(t.id):selected.delete(t.id);renderList();};

const bulkText={include:'Tính vào thống kê',exclude:'Loại trừ',refresh:'Tải lại kết quả',delete:'XÓA'};
for(const b of document.querySelectorAll('[data-bulk]'))b.onclick=async()=>{
  const act=b.dataset.bulk,ids=[...selected];
  if(!ids.length)return;
  const extra=act==='delete'?'\nCác giải bị xóa sẽ không được nhập lại khi quét cho tới khi bỏ chặn.':'';
  if(!confirm(`${bulkText[act]} ${ids.length} giải đã chọn?${extra}`))return;
  const j=await action('/api/admin/bulk',{ids,action:act});
  if(j&&act==='delete')selected.clear();
};

load(true);setInterval(load,2500);

$('preset-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('preset-from').value,to=$('preset-to').value;
  if(from>to)return alert('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  const j=await action('/api/admin/preset',{from,to,label:$('preset-label').value,isDefault:$('preset-default').checked});
  if(j)alert('Đã lưu: '+presetText(j.preset));
};
$('preset-clear').onclick=async()=>{
  if(!confirm('Tắt lựa chọn Đề xuất trên trang chủ?'))return;
  presetLoaded=false;
  await action('/api/admin/preset',{clear:true});
};
