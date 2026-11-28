'use strict';
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined&&text!==null)n.textContent=text;if(cls)n.className=cls;return n;};
const dateVN=t=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const timeVN=t=>new Date(t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',year:'numeric'});
const showDate=d=>d?d.split('-').reverse().join('/'):'';
const PAGE=50;

let state={tournaments:[],rewards:[],deleted:[],backups:[],display:{from:'',to:''},preset:null,job:{}};
let selected=new Set(),page=0,formsLoaded=false,lastJobRunning=null,lastFull=0;

// ---------- tiện ích ----------
let toastTimer;
function toast(msg,error=false){const t=$('toast');t.textContent=msg;t.className='toast'+(error?' error':'');t.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.hidden=true,error?6000:3000);}
async function action(url,payload,okMsg){
  try{
    const r=await fetch(url,{method:'POST',headers:{'X-Logic-Action':'1','Content-Type':'application/json'},body:payload?JSON.stringify(payload):undefined});
    const j=await r.json().catch(()=>({}));
    if(!r.ok)throw Error(j.error||'Lỗi '+r.status);
    if(okMsg)toast(okMsg);
    await loadAll();
    return j;
  }catch(e){toast(e.message,true);}
}
const isPublic=t=>!t.excluded&&t.inDisplay;

// ---------- tab ----------
function showTab(){
  const name=(location.hash||'#overview').slice(1),exists=!!$('tab-'+name),cur=exists?name:'overview';
  for(const s of document.querySelectorAll('.tab'))s.hidden=s.id!=='tab-'+cur;
  for(const a of document.querySelectorAll('[data-tab]'))a.classList.toggle('active',a.dataset.tab===cur);
}
addEventListener('hashchange',showTab);

// ---------- tổng quan ----------
function renderJob(){
  const job=state.job;
  const pill=$('job-pill');
  pill.textContent=job.running?`Đang chạy ${job.done}/${job.total||'?'}`:job.errors?.length?`${job.errors.length} lỗi lần trước`:'Sẵn sàng';
  pill.className='pill'+(job.running?' running':job.errors?.length?' error':'');
  $('status').textContent=[job.mode,job.message,job.discovered!=null?`API trả ${job.discovered} giải`:'',job.skippedDeleted?`bỏ qua ${job.skippedDeleted} giải đã xóa`:'',job.total?`${job.done}/${job.total}`:'',job.finishedAt&&!job.running?'xong lúc '+timeVN(job.finishedAt):''].filter(Boolean).join(' · ');
  $('scan-summary').textContent=job.filters&&(job.filters.from||job.filters.to||job.filters.title)?`Bộ lọc lần quét: ${showDate(job.filters.from)||'không giới hạn'} → ${showDate(job.filters.to)||'không giới hạn'} · ${job.filters.title||'mọi tên giải'}`:'';
  $('progress').max=job.total||1;$('progress').value=job.done||0;
  $('errors-box').hidden=!job.errors?.length;$('error-count').textContent=job.errors?.length||0;$('errors').textContent=(job.errors||[]).join('\n');
  for(const b of document.querySelectorAll('[data-job]'))b.disabled=!!job.running;
  for(const b of document.querySelectorAll('[data-bulk]'))b.disabled=!selected.size||!!job.running;
}
function renderStats(){
  const ts=state.tournaments,included=ts.filter(t=>!t.excluded).length,outside=ts.filter(t=>!t.excluded&&!t.inDisplay).length,partial=ts.filter(t=>!t.fullResults).length;
  $('stats').replaceChildren();
  for(const [label,value,sub] of [['Giải đã lưu',ts.length,`${ts.filter(t=>t.daily).length} thuộc chuỗi hằng ngày`],['Đang tính',included,`${ts.length-included} bị loại trừ`],['Hiện trên trang chủ',state.publicCount,outside?`${outside} ngoài phạm vi hiển thị`:'Không có giải bị ẩn'],['Thiếu dữ liệu',partial,partial?'Cần tải lại kết quả':'Đầy đủ'],['Đồng bộ gần nhất',state.lastSync?timeVN(state.lastSync):'Chưa có','Tự đồng bộ sau 21:45']]){
    const k=el('div',undefined,'kpi');k.append(el('span',label),el('strong',String(value)),el('small',sub));$('stats').append(k);
  }
  $('stats').lastChild.querySelector('strong').classList.add('text');
  $('config').textContent=`CLB ${state.config.team} · ${state.config.creator} · ${state.config.name} · 10+0 · 90 phút`;
  $('tab-count').textContent=ts.length;
}

// ---------- giải đấu ----------
function filtered(){
  const q=$('m-search').value.trim().toLowerCase(),from=$('m-from').value,to=$('m-to').value,status=$('m-status').value;
  return state.tournaments.filter(t=>{
    if(q&&!(t.name.toLowerCase().includes(q)||t.id.toLowerCase().includes(q)||(t.note||'').toLowerCase().includes(q)))return false;
    if(from&&t.startDate<from||to&&t.startDate>to)return false;
    switch(status){
      case 'public':return isPublic(t);
      case 'included':return !t.excluded;
      case 'excluded':return t.excluded;
      case 'outside':return !t.inDisplay;
      case 'other':return !t.daily;
      case 'partial':return !t.fullResults;
    }
    return true;
  });
}
const tag=(text,cls)=>el('span',text,'tag '+cls);
function btn(text,cls,onclick,title){const b=el('button',text,'small '+(cls||''));b.type='button';b.onclick=onclick;if(title)b.title=title;b.disabled=!!state.job.running;return b;}
function renderList(){
  const rows=filtered(),pages=Math.max(1,Math.ceil(rows.length/PAGE));
  if(page>=pages)page=pages-1;
  const tbody=$('events');tbody.replaceChildren();
  for(const t of rows.slice(page*PAGE,(page+1)*PAGE)){
    const tr=el('tr');if(selected.has(t.id))tr.classList.add('selected');
    const cb=el('input');cb.type='checkbox';cb.checked=selected.has(t.id);cb.setAttribute('aria-label','Chọn '+t.name);
    cb.onchange=()=>{cb.checked?selected.add(t.id):selected.delete(t.id);tr.classList.toggle('selected',cb.checked);updateBulk();};
    const c0=el('td',undefined,'c-check');c0.append(cb);
    const name=el('td',undefined,'name');
    const a=el('a',t.name);a.href='https://lichess.org/tournament/'+encodeURIComponent(t.id);a.target='_blank';a.rel='noopener';
    name.append(a,el('small',t.id+(t.note?' · '+t.note:'')));
    const st=el('td');
    st.append(isPublic(t)?tag('Hiện trang chủ','ok'):t.excluded?tag('Không tính','off'):tag('Ngoài phạm vi','warn'));
    if(!t.daily)st.append(tag('Ngoài chuỗi','info'));
    if(!t.fullResults)st.append(tag('Thiếu dữ liệu','warn'));
    const acts=el('td',undefined,'actions-cell'),box=el('div',undefined,'actions');
    box.append(
      btn(t.excluded?'Khôi phục':'Loại trừ',t.excluded?'':'secondary',()=>action('/api/admin/bulk',{ids:[t.id],action:t.excluded?'include':'exclude'},t.excluded?'Đã khôi phục giải':'Đã loại trừ giải')),
      btn('Tải lại','secondary',()=>action('/api/admin/bulk',{ids:[t.id],action:'refresh'},'Đang tải lại kết quả'),'Tải lại kết quả từ Lichess'),
      btn('Ghi chú','ghost',()=>{const v=prompt('Ghi chú nội bộ (tối đa 200 ký tự, để trống để xóa):',t.note||'');if(v!==null)action('/api/admin/note',{id:t.id,note:v},'Đã lưu ghi chú');}),
      btn('Xóa','danger',()=>{if(confirm(`Xóa giải "${t.name}" (${showDate(t.startDate)})?\nGiải sẽ không được nhập lại khi quét cho tới khi bỏ chặn.`))action('/api/admin/bulk',{ids:[t.id],action:'delete'},'Đã xóa giải');}),
    );
    acts.append(box);
    tr.append(c0,name,el('td',timeVN(t.startsAt),'date'),el('td',String(t.nbPlayers??t.resultCount),'num'),el('td',t.winner||'—','win'),st,acts);
    tbody.append(tr);
  }
  if(!rows.length){const tr=el('tr'),td=el('td','Không có giải phù hợp bộ lọc','empty');td.colSpan=7;tr.append(td);tbody.append(tr);}
  const pager=$('pager');pager.replaceChildren();
  if(pages>1){
    const prev=btn('‹ Trước','ghost',()=>{page--;renderList();}),next=btn('Sau ›','ghost',()=>{page++;renderList();});
    prev.disabled=page===0;next.disabled=page>=pages-1;
    pager.append(prev,el('span',`Trang ${page+1}/${pages}`),next);
  }
  updateBulk(rows);
}
function updateBulk(rows=filtered()){
  for(const id of [...selected])if(!state.tournaments.some(t=>t.id===id))selected.delete(id);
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
    row.append(el('span',`${d.name||d.id} · ${d.startsAt?showDate(dateVN(d.startsAt)):''} · ${d.id}`),btn('Bỏ chặn','secondary',()=>action('/api/admin/undelete',{ids:[d.id]},'Đã bỏ chặn. Quét lại để nhập giải.')));
    box.append(row);
  }
  if(!state.deleted.length)box.append(el('p','Chưa có giải nào bị xóa.','muted'));
}

// ---------- trang chủ ----------
const presetText=p=>(p.label||'Đề xuất')+' ('+showDate(p.from)+' – '+showDate(p.to)+')';
function renderHomepage(){
  const {from,to}=state.display,p=state.preset;
  if(!formsLoaded){
    $('display-from').value=from;$('display-to').value=to;
    $('preset-from').value=p?.from||'';$('preset-to').value=p?.to||'';$('preset-label').value=p?.label||'';$('preset-default').checked=!!p?.isDefault;
    formsLoaded=true;
  }
  const range=from||to?`từ ${showDate(from)||'(không giới hạn)'} đến ${showDate(to)||'(không giới hạn)'}`:'tất cả các ngày';
  const hidden=state.tournaments.filter(t=>!t.excluded&&!t.inDisplay).length;
  $('display-summary').textContent=`Trang chủ đang hiển thị ${state.publicCount} giải, ${range}.`+(hidden?` ${hidden} giải đang tính bị ẩn vì nằm ngoài phạm vi.`:'');
  $('preset-summary').textContent=p?'Trang chủ đang có lựa chọn: '+presetText(p)+(p.isDefault?' · chọn sẵn khi mở trang.':'.'):'Chưa bật khoảng đề xuất.';
}

// ---------- phần thưởng ----------
const rewardType={cup:'Cúp',medal:'Huy chương',gift:'Quà tặng'};
function renderRewards(){
  const tb=$('rewards');tb.replaceChildren();
  for(const r of state.rewards){
    const tr=el('tr'),acts=el('td'),box=el('div',undefined,'actions');
    box.append(btn(r.status==='awarded'?'Chuyển chờ trao':'Xác nhận đã trao','secondary',()=>action('/api/admin/reward',{...r,status:r.status==='awarded'?'pending':'awarded'},'Đã cập nhật')),
      btn('Xóa','danger',()=>{if(confirm('Xóa phần thưởng này?'))action('/api/admin/reward-delete',{id:r.id},'Đã xóa phần thưởng');}));
    acts.append(box);
    const st=el('td');st.append(r.status==='awarded'?tag('Đã trao','ok'):tag('Chờ trao','warn'));
    const user=el('td'),a=el('a',r.username);a.href='/profile?user='+encodeURIComponent(r.username);a.target='_blank';user.append(a);
    tr.append(el('td',showDate(r.date)),user,el('td',rewardType[r.type]||r.type),el('td',r.title),st,acts);
    tb.append(tr);
  }
  if(!state.rewards.length){const tr=el('tr'),td=el('td','Chưa có phần thưởng','empty');td.colSpan=6;tr.append(td);tb.append(tr);}
}

// ---------- sao lưu ----------
function renderBackups(){
  const box=$('backups');box.replaceChildren();
  for(const b of state.backups){
    const row=el('div'),a=el('a','Tải về');a.href='/api/admin/backup-file?name='+encodeURIComponent(b.name);a.className='button';
    row.append(el('span',`${showDate(b.name.slice(0,10))} · ${(b.size/1024).toFixed(0)} KB`),a);box.append(row);
  }
  if(!state.backups.length)box.append(el('p','Chưa có bản sao lưu.','muted'));
}

// ---------- tải dữ liệu ----------
async function loadAll(){
  try{
    const r=await fetch('/api/admin/status');if(!r.ok)throw Error('Không thể tải dữ liệu quản trị');
    state=await r.json();lastFull=Date.now();lastJobRunning=state.job.running;
    renderStats();renderJob();renderList();renderDeleted();renderHomepage();renderRewards();renderBackups();
  }catch(e){$('status').textContent=e.message;}
}
// Hỏi nhẹ trạng thái tiến trình; chỉ tải toàn bộ khi tiến trình vừa kết thúc hoặc định kỳ khi đang chạy.
async function poll(){
  try{
    const r=await fetch('/api/admin/job');
    if(r.ok){
      const job=await r.json();state.job=job;renderJob();
      if(lastJobRunning&&!job.running){toast(job.message,!!job.errors?.length);await loadAll();}
      else if(job.running&&Date.now()-lastFull>8000)await loadAll();
      lastJobRunning=job.running;
    }
  }catch{}
  setTimeout(poll,state.job.running?1500:8000);
}

// ---------- sự kiện ----------
$('sync').onclick=()=>action('/api/admin/sync',null,'Bắt đầu đồng bộ');
$('scan-all').onclick=()=>action('/api/admin/sync?all=1',null,'Bắt đầu quét toàn bộ');
$('refresh').onclick=()=>{if(confirm('Tải lại kết quả tất cả giải thuộc chuỗi hằng ngày?'))action('/api/admin/sync?refresh=1',null,'Bắt đầu tải lại');};
$('refresh-all').onclick=()=>{if(confirm('Tải lại kết quả mọi giải Arena đã kết thúc? Việc này có thể mất nhiều phút.'))action('/api/admin/sync?all=1&refresh=1',null,'Bắt đầu tải lại');};
$('scan-form').onsubmit=async e=>{
  e.preventDefault();
  const from=$('scan-from').value,to=$('scan-to').value;
  if(from&&to&&from>to)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',true);
  const setDisplay=$('scan-display').checked;
  const q=new URLSearchParams({all:'1',from,to,title:$('scan-title').value.trim(),refresh:$('scan-mode').value==='refresh'?'1':'0',setDisplay:setDisplay?'1':'0'});
  if(setDisplay)formsLoaded=false;
  await action('/api/admin/sync?'+q,null,setDisplay?'Bắt đầu quét; đã đặt phạm vi hiển thị':'Bắt đầu quét');
};

for(const id of ['m-search','m-from','m-to','m-status'])$(id).addEventListener(id==='m-search'?'input':'change',()=>{page=0;renderList();});
$('m-reset').onclick=()=>{$('m-search').value=$('m-from').value=$('m-to').value='';$('m-status').value='all';page=0;renderList();};
$('m-all').onchange=()=>{const on=$('m-all').checked;for(const t of filtered())on?selected.add(t.id):selected.delete(t.id);renderList();};
const bulkText={include:'Tính vào thống kê',exclude:'Loại trừ',refresh:'Tải lại kết quả',delete:'XÓA'};
for(const b of document.querySelectorAll('[data-bulk]'))b.onclick=async()=>{
  const act=b.dataset.bulk,ids=[...selected];if(!ids.length)return;
  const extra=act==='delete'?'\nCác giải bị xóa sẽ không được nhập lại khi quét cho tới khi bỏ chặn.':'';
  if(!confirm(`${bulkText[act]} ${ids.length} giải đã chọn?${extra}`))return;
  const j=await action('/api/admin/bulk',{ids,action:act},`${bulkText[act]}: ${ids.length} giải`);
  if(j&&act!=='refresh')selected.clear(),renderList();
};

$('display-form').onsubmit=e=>{
  e.preventDefault();
  const from=$('display-from').value,to=$('display-to').value;
  if(from&&to&&from>to)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',true);
  action('/api/admin/display',{from,to},'Đã lưu phạm vi hiển thị');
};
$('display-clear').onclick=()=>{if(!confirm('Hiển thị tất cả giải đang tính, không giới hạn ngày?'))return;$('display-from').value=$('display-to').value='';action('/api/admin/display',{from:'',to:''},'Trang chủ hiển thị tất cả giải');};
$('preset-form').onsubmit=e=>{
  e.preventDefault();
  const from=$('preset-from').value,to=$('preset-to').value;
  if(from>to)return toast('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc',true);
  action('/api/admin/preset',{from,to,label:$('preset-label').value,isDefault:$('preset-default').checked},'Đã lưu khoảng đề xuất');
};
$('preset-clear').onclick=()=>{if(!confirm('Tắt lựa chọn Đề xuất trên trang chủ?'))return;formsLoaded=false;action('/api/admin/preset',{clear:true},'Đã tắt đề xuất');};

$('reward-form').onsubmit=async e=>{
  e.preventDefault();
  const j=await action('/api/admin/reward',{username:$('username').value.trim(),type:$('type').value,title:$('title').value,status:$('reward-status').value},'Đã lưu phần thưởng');
  if(j)$('reward-form').reset();
};
$('backup').onclick=()=>action('/api/admin/backup',null,'Đã tạo bản sao lưu');

showTab();loadAll().then(()=>setTimeout(poll,state.job.running?1500:8000));
