'use strict';
// Trang chủ: đợt giải, thống kê, vinh danh, bảng xếp hạng (phân trang), lịch sử giải.
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
const icon=name=>{const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('class','ui-icon');s.setAttribute('aria-hidden','true');const u=document.createElementNS('http://www.w3.org/2000/svg','use');u.setAttribute('href','/icons.svg#'+name);s.append(u);return s;};
const timeVN=t=>new Date(t).toLocaleString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit',year:'numeric'});
const fmt=d=>d?d.split('-').reverse().join('/'):'';
const profileUrl=u=>'/profile?user='+encodeURIComponent(u);
const RANK_PAGE=50,HISTORY_PAGE=20;

const params=new URLSearchParams(location.search);
const preview=params.get('preview')==='1';
let data={ranking:[],tournaments:[],seasons:[]},seq=0,rankShown=RANK_PAGE,historyShown=HISTORY_PAGE,searchTimer;

// ---------- khoảng thời gian ----------
function todayVN(){return new Date(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Ho_Chi_Minh'})+'T00:00:00Z');}
function quickRange(kind){
  const d=todayVN(),end=d.toISOString().slice(0,10);
  if(kind==='week')d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
  if(kind==='month')d.setUTCDate(1);
  if(kind==='year')d.setUTCMonth(0,1);
  return {from:d.toISOString().slice(0,10),to:end};
}
function fillPeriods(){
  const sel=$('period'),from=$('from').value,to=$('to').value;sel.replaceChildren();
  const add=(value,text)=>{const o=el('option',text);o.value=value;sel.append(o);return o;};
  if(data.seasons.length){
    const g=el('optgroup');g.label='Đợt giải';sel.append(g);
    for(const s of data.seasons){const o=el('option',s.name+(s.from||s.to?` (${fmt(s.from)||'…'} – ${fmt(s.to)||'nay'})`:''));o.value='season:'+s.id;g.append(o);}
  }
  add('all',data.showAll?'Toàn bộ':'Tất cả đợt giải');
  add('week','Tuần này');add('month','Tháng này');add('year','Năm nay');
  // Chọn đúng mục với khoảng ngày hiện tại; không khớp thì hiện "Tùy chọn".
  let match=!from&&!to?'all':'';
  for(const s of data.seasons)if(!match&&s.from===from&&s.to===to)match='season:'+s.id;
  for(const k of ['week','month','year']){const r=quickRange(k);if(!match&&r.from===from&&r.to===to)match=k;}
  if(!match)add('custom','Tùy chọn ('+(fmt(from)||'…')+' – '+(fmt(to)||'…')+')');
  sel.value=match||'custom';
}
function setRange(from,to){$('from').value=from||'';$('to').value=to||'';load();}

// ---------- vẽ ----------
function renderStats(){
  const box=$('stats');box.replaceChildren();
  for(const [label,value] of [['Giải đã tính',data.tournaments.length],['Kỳ thủ vào Top 20',data.ranking.length],['Tổng lượt Top 20',data.entries],['Kỷ lục Top 20',data.ranking[0]?.top20||0]]){
    const d=el('div');d.append(el('b',value.toLocaleString('vi-VN')),el('span',label));box.append(d);
  }
}
function renderPodium(){
  const box=$('podium');box.replaceChildren();
  const names=['Hạng nhất','Hạng nhì','Hạng ba'];
  for(const i of [1,0,2]){
    const p=data.ranking[i];if(!p)continue;
    const c=el('a',null,'podium-card place'+(i+1));c.href=profileUrl(p.username);
    c.append(el('span',String(i+1),'medal'),el('span',names[i],'eyebrow'),el('strong',p.username,'who'),el('span',p.top20+' lần Top 20','score'),el('small',p.champion+' lần vô địch · '+p.badge));
    box.append(c);
  }
  if(!box.children.length)box.append(el('p','Chưa có kết quả trong khoảng thời gian này.','muted'));
}
function renderRanking(){
  const q=$('search').value.trim().toLowerCase();
  const rows=q?data.ranking.filter(p=>p.username.toLowerCase().includes(q)):data.ranking;
  const frag=document.createDocumentFragment();
  for(const p of rows.slice(0,rankShown)){
    const tr=el('tr');if(p.rank<=3)tr.className='top'+p.rank;
    const who=el('td'),a=el('a',p.username,'player');a.href=profileUrl(p.username);who.append(a);
    const badge=el('td');badge.append(el('span',p.badge,'pill'+(p.top20<5?' soft':'')));
    tr.append(el('td',p.rank,'r rank'),who,el('td',p.top20,'r strong'),el('td',p.top10,'r'),el('td',p.top3,'r'),el('td',p.champion,'r'),el('td',p.bestStreak+' ngày','r'),badge);
    frag.append(tr);
  }
  if(!rows.length){const tr=el('tr'),td=el('td',q?'Không tìm thấy kỳ thủ phù hợp.':'Chưa có kết quả.','empty');td.colSpan=8;tr.append(td);frag.append(tr);}
  $('ranking').replaceChildren(frag);
  const shown=Math.min(rankShown,rows.length);
  $('ranking-count').textContent=rows.length?`Hiển thị ${shown}/${rows.length} kỳ thủ`:'';
  $('ranking-more').hidden=shown>=rows.length;
}
function renderHistory(){
  const frag=document.createDocumentFragment(),ts=data.tournaments;
  for(const t of ts.slice(0,historyShown)){
    const li=el('li'),left=el('div'),a=el('a',t.name);
    a.href='https://lichess.org/tournament/'+encodeURIComponent(t.id);a.target='_blank';a.rel='noopener';
    left.append(a,el('small',timeVN(t.startsAt)+' · '+(t.nbPlayers??'—')+' kỳ thủ'));
    const win=el('span',null,'winner');win.append(icon('i-trophy'));
    if(t.winner){const w=el('a',t.winner);w.href=profileUrl(t.winner);win.append(w);}else win.append('—');
    li.append(left,win);frag.append(li);
  }
  if(!ts.length)frag.append(el('li','Chưa có giải nào trong khoảng thời gian này.','empty'));
  $('history').replaceChildren(frag);
  const shown=Math.min(historyShown,ts.length);
  $('history-count').textContent=ts.length?`Hiển thị ${shown}/${ts.length} giải`:'';
  $('history-more').hidden=shown>=ts.length;
}

// ---------- tải dữ liệu ----------
async function load(first=false){
  const n=++seq,q=new URLSearchParams();
  for(const k of ['from','to'])if($(k).value)q.set(k,$(k).value);
  if(first&&!String(q)&&!preview)q.set('default','1');
  $('status').textContent='Đang tải…';
  try{
    const res=await fetch((preview?'/api/admin/preview?':'/api/data?')+q);
    if(!res.ok)throw Error('Không tải được dữ liệu');
    const next=await res.json();if(n!==seq)return;
    data=next;
    $('from').value=data.range.from;$('to').value=data.range.to;
    // Giữ khoảng ngày trên địa chỉ trang để chia sẻ được đường link.
    const url=new URLSearchParams();if(preview)url.set('preview','1');
    if(data.range.from)url.set('from',data.range.from);if(data.range.to)url.set('to',data.range.to);
    history.replaceState(null,'',location.pathname+(String(url)?'?'+url:'')+location.hash);
    const ex=new URLSearchParams();if(data.range.from)ex.set('from',data.range.from);if(data.range.to)ex.set('to',data.range.to);
    $('export').href='/export.csv'+(String(ex)?'?'+ex:'');
    rankShown=RANK_PAGE;historyShown=HISTORY_PAGE;
    fillPeriods();renderStats();renderPodium();renderRanking();renderHistory();
    $('status').textContent=data.lastSync?'Cập nhật từ Lichess lúc '+timeVN(data.lastSync):'Chưa có dữ liệu. Quản trị viên cần đồng bộ Lichess.';
  }catch(e){if(n===seq)$('status').textContent=e.message;}
}

// ---------- sự kiện ----------
$('period').onchange=()=>{
  const v=$('period').value;
  if(v.startsWith('season:')){const s=data.seasons.find(s=>'season:'+s.id===v);if(s)return setRange(s.from,s.to);}
  if(v==='all')return setRange('','');
  if(v==='custom')return;
  const r=quickRange(v);setRange(r.from,r.to);
};
for(const k of ['from','to'])$(k).onchange=()=>load();
$('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(()=>{rankShown=RANK_PAGE;renderRanking();},150);};
$('ranking-more').onclick=()=>{rankShown+=RANK_PAGE;renderRanking();};
$('history-more').onclick=()=>{historyShown+=HISTORY_PAGE;renderHistory();};
$('preview-banner').hidden=!preview;
$('from').value=params.get('from')||'';$('to').value=params.get('to')||'';
load(true);
