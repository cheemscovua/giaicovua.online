const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const env=process.env, team=env.TEAM_ID||'covualogic', creator=env.CREATOR||'thaytoancovua', name=env.TOURNAMENT_NAME||'Luyện Tập Hằng Ngày';
const dir=process.env.DATA_DIR||path.join(__dirname,'data'), file=path.join(dir,'store.json');
const {DatabaseSync}=require('node:sqlite'); let db;
const {rank: rankV2, profile}=require('./metrics');
const rank=rankV2;

let store=emptyStore();
let job={running:false,message:'Chưa đồng bộ',done:0,total:0,errors:[]};

function emptyStore(){return {tournaments:{},lastSync:null,rewards:[],display:{from:'',to:''},deleted:[],preset:null};}
function initDB(){
  fs.mkdirSync(dir,{recursive:true});
  db=new DatabaseSync(path.join(dir,'arena.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS tournaments(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);');
  const rows=db.prepare('SELECT body FROM tournaments').all();
  const meta=db.prepare('SELECT value FROM meta WHERE key=?');
  const read=(k,def)=>JSON.parse(meta.get(k)?.value||JSON.stringify(def));
  if(rows.length||meta.get('lastSync')){
    store={tournaments:Object.fromEntries(rows.map(r=>{const t=JSON.parse(r.body);return [t.id,t];})),lastSync:read('lastSync',null),rewards:read('rewards',[]),display:read('display',{from:'',to:''}),deleted:read('deleted',[]),preset:read('preset',null)};
  }else if(fs.existsSync(file)){
    store={...emptyStore(),...JSON.parse(fs.readFileSync(file,'utf8'))};save();
  }
}

const normalize=s=>String(s||'').normalize('NFC').toLowerCase().trim();
const dateVN=t=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
function finished(t){return t.status===30||t.status==='finished'||t.isFinished===true;}
function matches(t){return finished(t)&&Number(t.minutes)===90&&Number(t.clock?.limit)===600&&Number(t.clock?.increment)===0&&normalize(t.createdBy)===normalize(creator)&&normalize(t.fullName||t.name).includes(normalize(name));}

function save(){
  db.exec('BEGIN IMMEDIATE');
  try{
    const put=db.prepare('INSERT OR REPLACE INTO tournaments VALUES (?,?)');
    for(const t of Object.values(store.tournaments))put.run(t.id,JSON.stringify(t));
    const meta=db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)');
    meta.run('lastSync',JSON.stringify(store.lastSync));
    meta.run('rewards',JSON.stringify(store.rewards||[]));
    meta.run('display',JSON.stringify(store.display||{from:'',to:''}));
    meta.run('deleted',JSON.stringify(store.deleted||[]));meta.run('preset',JSON.stringify(store.preset||null));
    db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e;}
}
function removeTournaments(ids){
  const del=db.prepare('DELETE FROM tournaments WHERE id=?');
  store.deleted ||= [];
  for(const id of ids){
    const t=store.tournaments[id];if(!t)continue;
    delete store.tournaments[id];del.run(id);
    if(!store.deleted.some(d=>d.id===id))store.deleted.push({id,name:t.name,startsAt:t.startsAt,deletedAt:new Date().toISOString()});
  }
  save();
}
function backup(){const folder=path.join(dir,'backups');fs.mkdirSync(folder,{recursive:true});const dest=path.join(folder,dateVN(Date.now())+'.json');fs.writeFileSync(dest+'.tmp',JSON.stringify(store,null,2),{mode:0o600});fs.renameSync(dest+'.tmp',dest);for(const f of fs.readdirSync(folder).filter(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse().slice(30))fs.unlinkSync(path.join(folder,f));return dest;}
async function body(req){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>262144)throw Error('Yêu cầu quá lớn');}return JSON.parse(raw||'{}');}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function ndjson(url){for(let i=0;i<3;i++){const r=await fetch('https://lichess.org'+url,{headers:{Accept:'application/x-ndjson'},signal:AbortSignal.timeout(90000)});if(r.status===429){await r.body?.cancel();await sleep(61000);continue;}if(!r.ok)throw Error('HTTP '+r.status+' '+url);return (await r.text()).split('\n').filter(x=>x.trim()).map(JSON.parse);}throw Error('Lichess giới hạn truy cập');}

function validDate(d){return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;}
function dateRange(from,to){
  from=String(from||'');to=String(to||'');
  for(const d of [from,to])if(d&&!validDate(d))throw Error('Ngày không hợp lệ');
  if(from&&to&&from>to)throw Error('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  return {from,to};
}
function scanFilters(q){const {from,to}=dateRange(q.get('from'),q.get('to')),title=(q.get('title')||'').trim();if(title.length>200)throw Error('Tên giải quá dài');return {from,to,title};}
function scanMatch(t,f={}){const d=dateVN(t.startsAt);return (!f.from||d>=f.from)&&(!f.to||d<=f.to)&&(!f.title||normalize(t.fullName||t.name).includes(normalize(f.title)));}
function inDisplay(t,w=store.display){const d=dateVN(t.startsAt);return (!w?.from||d>=w.from)&&(!w?.to||d<=w.to);}

async function fetchResults(id,nbPlayers){
  const rows=await ndjson(`/api/tournament/${encodeURIComponent(id)}/results`);
  if(rows.some(p=>!p.username||!Number.isInteger(p.rank)))throw Error('Dữ liệu kết quả không hợp lệ');
  if(rows.length<Math.min(20,Number(nbPlayers)||0))throw Error('Kết quả chưa đủ; cần đồng bộ lại');
  return rows.filter(p=>p.rank>=1).map(({username,rank,score})=>({username,rank,score}));
}
async function sync(refresh=false,scanAll=false,filters={}){
  if(job.running)return;
  job={running:true,message:'Đang tìm giải đấu',done:0,total:0,errors:[]};
  try{
    const deleted=new Set((store.deleted||[]).map(d=>d.id));
    const all=await ndjson(`/api/team/${encodeURIComponent(team)}/arena?status=finished&max=2147483647`);
    const found=[...new Map(all.filter(t=>/^[a-zA-Z0-9]{8}$/.test(t.id)&&finished(t)&&!deleted.has(t.id)&&(scanAll||matches(t))&&scanMatch(t,filters)).map(t=>[t.id,t])).values()];
    job.filters=filters;job.total=found.length;job.discovered=all.length;job.skippedDeleted=all.filter(t=>deleted.has(t.id)).length;job.mode=scanAll?'Toàn bộ Arena':'Luyện tập hằng ngày';
    for(const t of found){
      try{
        if(refresh||!store.tournaments[t.id]?.fullResults){
          const results=await fetchResults(t.id,t.nbPlayers);
          store.tournaments[t.id]={id:t.id,name:t.fullName||t.name,startsAt:t.startsAt,nbPlayers:t.nbPlayers,results,fullResults:true,excluded:store.tournaments[t.id]?.excluded??!matches(t),daily:matches(t),creator:t.createdBy,minutes:t.minutes,clock:t.clock,note:store.tournaments[t.id]?.note};
          save();await sleep(1000);
        }
      }catch(e){job.errors.push(t.id+': '+e.message);}
      job.done++;
    }
    if(!job.errors.length&&found.length&&!filters.from&&!filters.to&&!filters.title)store.lastSync=new Date().toISOString();
    save();backup();
    job.message=found.length?`Tìm thấy ${found.length} giải (${job.errors.length} lỗi)`:'Không tìm thấy giải phù hợp; kiểm tra cấu hình bộ lọc';
  }catch(e){job.errors.push(e.message);job.message='Đồng bộ thất bại';}
  finally{job.running=false;}
}
async function refreshTournaments(ids){
  if(job.running)return;
  job={running:true,message:'Đang tải lại giải đã chọn',done:0,total:ids.length,errors:[],mode:'Tải lại giải đã chọn'};
  try{
    for(const id of ids){
      const t=store.tournaments[id];
      try{if(t){t.results=await fetchResults(id,t.nbPlayers);t.fullResults=true;save();await sleep(1000);}}
      catch(e){job.errors.push(id+': '+e.message);}
      job.done++;
    }
    backup();
    job.message=`Đã tải lại ${ids.length} giải (${job.errors.length} lỗi)`;
  }catch(e){job.errors.push(e.message);job.message='Tải lại thất bại';}
  finally{job.running=false;}
}

// Giải công khai: không bị loại trừ, nằm trong phạm vi hiển thị do quản trị viên đặt, và trong khoảng người xem chọn.
function selected(q){
  const w=store.display||{};let from=q.get('from')||'',to=q.get('to')||'';
  if(w.from&&(!from||from<w.from))from=w.from;
  if(w.to&&(!to||to>w.to))to=w.to;
  return Object.values(store.tournaments).filter(t=>{if(t.excluded)return false;const d=dateVN(t.startsAt);return (!from||d>=from)&&(!to||d<=to);}).sort((a,b)=>new Date(b.startsAt)-new Date(a.startsAt));
}
function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
function auth(req){const pw=env.ADMIN_PASSWORD;if(!pw||pw.length<12||pw==='replace-with-a-long-random-password')return false;const given=Buffer.from(req.headers.authorization||'');const expected=Buffer.from('Basic '+Buffer.from('admin:'+pw).toString('base64'));return given.length===expected.length&&crypto.timingSafeEqual(given,expected);}
const validUser=u=>/^[a-zA-Z0-9_-]{2,30}$/.test(u||'');

function adminStatus(){
  return {
    job,lastSync:store.lastSync,rewards:store.rewards||[],config:{team,creator,name},
    display:store.display||{from:'',to:''},deleted:store.deleted||[],preset:store.preset||null,
    publicCount:selected(new URLSearchParams()).length,
    tournaments:Object.values(store.tournaments).map(({results,...t})=>({...t,resultCount:results.length,winner:results.find(r=>r.rank===1)?.username||null,inDisplay:inDisplay(t)})),
  };
}

async function adminPost(req,u,send){
  const p=['/api/admin/backup','/api/admin/sync','/api/admin/toggle'].includes(u.pathname)?{}:await body(req);
  const busy=()=>job.running&&send({error:'Đang đồng bộ, vui lòng chờ'},409);
  switch(u.pathname){
    case '/api/admin/backup':backup();return send({ok:true});
    case '/api/admin/reward':{
      if(!validUser(p.username)||!['cup','medal','gift'].includes(p.type)||!['pending','awarded'].includes(p.status)||typeof p.title!=='string'||!p.title.trim()||p.title.length>120)return send({error:'Thông tin phần thưởng không hợp lệ'},400);
      store.rewards ||= [];const old=store.rewards.find(r=>r.id===p.id);
      if(p.id&&!old)return send({error:'Không tìm thấy phần thưởng'},404);
      const r={id:old?.id||crypto.randomUUID(),username:p.username,type:p.type,status:p.status,title:p.title.trim(),date:dateVN(Date.now())};
      if(old)Object.assign(old,r);else store.rewards.push(r);save();return send({ok:true});
    }
    case '/api/admin/reward-delete':store.rewards=(store.rewards||[]).filter(r=>r.id!==p.id);save();return send({ok:true});
    case '/api/admin/sync':{
      if(job.running)return send({error:'Đang đồng bộ'},409);
      let filters;try{filters=scanFilters(u.searchParams);}catch(e){return send({error:e.message},400);}
      if(u.searchParams.get('setDisplay')==='1'){store.display={from:filters.from,to:filters.to};save();}
      sync(u.searchParams.get('refresh')==='1',u.searchParams.get('all')==='1',filters);return send({ok:true},202);
    }
    case '/api/admin/toggle':{
      const t=store.tournaments[u.searchParams.get('id')];if(!t)return send({error:'Không tìm thấy'},404);
      if(busy())return;t.excluded=!t.excluded;save();return send({ok:true});
    }
    case '/api/admin/display':{
      try{store.display=dateRange(p.from,p.to);}catch(e){return send({error:e.message},400);}
      save();return send({ok:true,display:store.display});
    }
    case '/api/admin/preset':{
      if(p.clear){store.preset=null;save();return send({ok:true,preset:null});}
      let r;try{r=dateRange(p.from,p.to);}catch(e){return send({error:e.message},400);}
      if(!r.from||!r.to)return send({error:'Cần chọn đủ ngày bắt đầu và ngày kết thúc'},400);
      const label=typeof p.label==='string'?p.label.trim():'';
      if(label.length>60)return send({error:'Tên khoảng đề xuất tối đa 60 ký tự'},400);
      store.preset={...r,label,isDefault:p.isDefault===true};save();return send({ok:true,preset:store.preset});
    }
    case '/api/admin/note':{
      const t=store.tournaments[p.id];if(!t)return send({error:'Không tìm thấy giải'},404);
      if(typeof p.note!=='string'||p.note.length>200)return send({error:'Ghi chú tối đa 200 ký tự'},400);
      if(busy())return;t.note=p.note.trim()||undefined;save();return send({ok:true});
    }
    case '/api/admin/bulk':{
      if(busy())return;
      const ids=Array.isArray(p.ids)?[...new Set(p.ids)].filter(id=>typeof id==='string'&&store.tournaments[id]):[];
      if(!ids.length)return send({error:'Chưa chọn giải nào'},400);
      if(p.action==='include'||p.action==='exclude'){for(const id of ids)store.tournaments[id].excluded=p.action==='exclude';save();}
      else if(p.action==='delete'){removeTournaments(ids);}
      else if(p.action==='refresh'){refreshTournaments(ids);return send({ok:true,count:ids.length},202);}
      else return send({error:'Thao tác không hợp lệ'},400);
      return send({ok:true,count:ids.length});
    }
    case '/api/admin/undelete':{
      const ids=new Set(Array.isArray(p.ids)?p.ids:[]);
      store.deleted=(store.deleted||[]).filter(d=>!ids.has(d.id));save();return send({ok:true});
    }
  }
  return send({error:'Không tìm thấy'},404);
}

function start(){
  initDB();
  const server=http.createServer(async(req,res)=>{try{
    const u=new URL(req.url,'http://localhost');
    const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if(u.pathname.startsWith('/api/admin')||u.pathname==='/admin'){if(!auth(req)){res.setHeader('WWW-Authenticate','Basic realm="Logic Arena Admin"');return send({error:'Yêu cầu mật khẩu quản trị'},401);}}
    if(req.method==='GET'&&u.pathname==='/api/data'){
      const ts=selected(u.searchParams),ranking=rank(ts);
      return send({tournaments:ts.map(t=>({...t,note:undefined,results:t.results.filter(p=>p.rank<=20)})),ranking,lastSync:store.lastSync,display:store.display||{from:'',to:''},preset:store.preset||null,rewards:(store.rewards||[]).filter(r=>r.status==='awarded'),entries:ranking.reduce((s,p)=>s+p.top20,0)});
    }
    if(req.method==='GET'&&u.pathname==='/api/profile'){
      const user=u.searchParams.get('user')||'';if(!validUser(user))return send({error:'Tài khoản không hợp lệ'},400);
      const p=profile(selected(new URLSearchParams()),user);
      return send({...p,rewards:(store.rewards||[]).filter(r=>r.status==='awarded'&&normalize(r.username)===normalize(user))});
    }
    if(req.method==='GET'&&u.pathname==='/api/admin/status')return send(adminStatus());
    if(req.method==='POST'&&u.pathname.startsWith('/api/admin/')){
      if(req.headers['x-logic-action']!=='1')return send({error:'Thiếu header bảo vệ'},403);
      return await adminPost(req,u,send);
    }
    if(req.method==='GET'&&u.pathname==='/export.csv'){
      const rows=rank(selected(u.searchParams));
      res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="logic-ranking.csv"'});
      return res.end('﻿'+[['Hạng','Tài khoản','Top 20','Top 10','Top 3','Vô địch','Chuỗi dài nhất','Danh hiệu'],...rows.map(p=>[p.rank,p.username,p.top20,p.top10,p.top3,p.champion,p.bestStreak,p.badge])].map(r=>r.map(csvCell).join(',')).join('\r\n'));
    }
    const assets={'/favicon.svg':'favicon.svg','/':'index.html','/admin':'admin.html','/style.css':'style.css','/app.js':'app.js','/admin.js':'admin.js','/profile':'profile.html','/profile.js':'profile.js'};
    if(req.method==='GET'&&assets[u.pathname]){const f=assets[u.pathname];res.setHeader('Content-Type',f.endsWith('.svg')?'image/svg+xml':f.endsWith('.js')?'text/javascript; charset=utf-8':f.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');return res.end(fs.readFileSync(path.join(__dirname,'public',f)));}
    send({error:'Không tìm thấy'},404);
  }catch(e){console.error(e);if(!res.headersSent){res.writeHead(e instanceof SyntaxError?400:500);}res.end(e instanceof SyntaxError?'Bad request':'Server error');}});
  server.listen(Number(env.PORT||3010),env.HOST||'127.0.0.1',()=>console.log('Logic Arena: http://localhost:'+(env.PORT||3010)));
  let lastAttempt=0;
  setInterval(()=>{const now=new Date(),time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now),day=dateVN(now);if(time>=(env.DAILY_SYNC||'21:45')&&Date.now()-lastAttempt>30*60000&&!job.running&&(!store.lastSync||dateVN(store.lastSync)!==day)){lastAttempt=Date.now();sync(false,true);}},30000);
  return server;
}
// Dùng cho kiểm thử: thay dữ liệu trong bộ nhớ mà không cần SQLite.
function _setStore(s){store={...emptyStore(),...s};}
if(require.main===module)start();
module.exports={rank,matches,finished,dateVN,csvCell,start,scanFilters,scanMatch,selected,inDisplay,dateRange,_setStore};
