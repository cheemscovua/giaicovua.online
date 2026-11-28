'use strict';
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {Store}=require('./lib/db');
const {rank,profile,dateVN,norm:normalize}=require('./metrics');

const env=process.env, team=env.TEAM_ID||'covualogic', creator=env.CREATOR||'thaytoancovua', name=env.TOURNAMENT_NAME||'Luyện Tập Hằng Ngày';
const dir=env.DATA_DIR||path.join(__dirname,'data');
let store;
let job={running:false,message:'Chưa đồng bộ',done:0,total:0,errors:[]};

// ---------- quy tắc nghiệp vụ ----------
function finished(t){return t.status===30||t.status==='finished'||t.isFinished===true;}
function matches(t){return finished(t)&&Number(t.minutes)===90&&Number(t.clock?.limit)===600&&Number(t.clock?.increment)===0&&normalize(t.createdBy)===normalize(creator)&&normalize(t.fullName||t.name).includes(normalize(name));}
function validDate(d){return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;}
function dateRange(from,to){
  from=String(from||'');to=String(to||'');
  for(const d of [from,to])if(d&&!validDate(d))throw Error('Ngày không hợp lệ');
  if(from&&to&&from>to)throw Error('Ngày bắt đầu phải trước hoặc bằng ngày kết thúc');
  return {from,to};
}
function scanFilters(q){const {from,to}=dateRange(q.get('from'),q.get('to')),title=(q.get('title')||'').trim();if(title.length>200)throw Error('Tên giải quá dài');return {from,to,title};}
function scanMatch(t,f={}){const d=dateVN(t.startsAt);return (!f.from||d>=f.from)&&(!f.to||d<=f.to)&&(!f.title||normalize(t.fullName||t.name).includes(normalize(f.title)));}
function inRange(date,w){return (!w?.from||date>=w.from)&&(!w?.to||date<=w.to);}
function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
const validUser=u=>/^[a-zA-Z0-9_-]{2,30}$/.test(u||'');
const safeDate=d=>validDate(d)?d:'';

// ---------- dữ liệu công khai (lưu đệm tới lần ghi kế tiếp) ----------
function publicData(qFrom,qTo){
  const {from,to}=store.publicRange(safeDate(qFrom),safeDate(qTo));
  return store.cached(`data|${from}|${to}`,()=>{
    const ts=store.publicTournaments(from,to),ranking=rank(ts);
    const body=JSON.stringify({tournaments:ts.map(({note,...t})=>t),ranking,lastSync:store.lastSync,display:store.display,preset:store.preset,
      rewards:store.rewards().filter(r=>r.status==='awarded'),entries:ranking.reduce((s,p)=>s+p.top20,0)});
    return {ranking,body};
  });
}
function publicProfile(user){
  const {from,to}=store.publicRange();
  return store.cached(`profile|${normalize(user)}|${from}|${to}`,()=>{
    const p=profile(store.publicTournaments(from,to,{user}),user);
    return JSON.stringify({...p,rewards:store.rewards().filter(r=>r.status==='awarded'&&normalize(r.username)===normalize(user))});
  });
}

// ---------- sao lưu ----------
const backupDir=()=>path.join(dir,'backups');
function backup(){
  const folder=backupDir();fs.mkdirSync(folder,{recursive:true});
  const dest=path.join(folder,dateVN(Date.now())+'.json');
  fs.writeFileSync(dest+'.tmp',JSON.stringify(store.exportStore(),null,1),{mode:0o600});fs.renameSync(dest+'.tmp',dest);
  for(const f of listBackups().slice(30))fs.unlinkSync(path.join(folder,f.name));
  return dest;
}
function listBackups(){
  const folder=backupDir();if(!fs.existsSync(folder))return [];
  return fs.readdirSync(folder).filter(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse().map(name=>({name,size:fs.statSync(path.join(folder,name)).size}));
}

// ---------- Lichess ----------
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function ndjson(url){
  for(let i=0;i<3;i++){
    const r=await fetch('https://lichess.org'+url,{headers:{Accept:'application/x-ndjson'},signal:AbortSignal.timeout(90000)});
    if(r.status===429){await r.body?.cancel();await sleep(61000);continue;}
    if(!r.ok)throw Error('HTTP '+r.status+' '+url);
    return (await r.text()).split('\n').filter(x=>x.trim()).map(JSON.parse);
  }
  throw Error('Lichess giới hạn truy cập');
}
async function fetchResults(id,nbPlayers){
  const rows=await ndjson(`/api/tournament/${encodeURIComponent(id)}/results`);
  if(rows.some(p=>!p.username||!Number.isInteger(p.rank)))throw Error('Dữ liệu kết quả không hợp lệ');
  if(rows.length<Math.min(20,Number(nbPlayers)||0))throw Error('Kết quả chưa đủ; cần đồng bộ lại');
  return rows.filter(p=>p.rank>=1).map(({username,rank,score})=>({username,rank,score}));
}
async function sync(refresh=false,scanAll=false,filters={}){
  if(job.running)return;
  job={running:true,message:'Đang tìm giải đấu',done:0,total:0,errors:[],startedAt:new Date().toISOString()};
  try{
    const deleted=store.deletedIds();
    const all=await ndjson(`/api/team/${encodeURIComponent(team)}/arena?status=finished&max=2147483647`);
    const found=[...new Map(all.filter(t=>/^[a-zA-Z0-9]{8}$/.test(t.id)&&finished(t)&&!deleted.has(t.id)&&(scanAll||matches(t))&&scanMatch(t,filters)).map(t=>[t.id,t])).values()];
    Object.assign(job,{filters,total:found.length,discovered:all.length,skippedDeleted:all.filter(t=>deleted.has(t.id)).length,mode:scanAll?'Toàn bộ Arena':'Luyện tập hằng ngày',message:'Đang tải kết quả'});
    for(const t of found){
      try{
        const old=store.getTournament(t.id);
        if(refresh||!old?.fullResults){
          const results=await fetchResults(t.id,t.nbPlayers);
          store.putTournament({id:t.id,name:t.fullName||t.name,startsAt:t.startsAt,nbPlayers:t.nbPlayers,fullResults:true,excluded:old?old.excluded:!matches(t),
            daily:matches(t),creator:t.createdBy,minutes:t.minutes,clock:t.clock,note:old?.note},results);
          job.imported=(job.imported||0)+1;
          await sleep(1000);
        }
      }catch(e){job.errors.push(t.id+': '+e.message);}
      job.done++;
    }
    if(!job.errors.length&&found.length&&!filters.from&&!filters.to&&!filters.title)store.setSetting('lastSync',new Date().toISOString());
    backup();
    job.message=found.length?`Tìm thấy ${found.length} giải, tải mới ${job.imported||0} (${job.errors.length} lỗi)`:'Không tìm thấy giải phù hợp; kiểm tra cấu hình bộ lọc';
  }catch(e){job.errors.push(e.message);job.message='Đồng bộ thất bại';}
  finally{job.running=false;job.finishedAt=new Date().toISOString();}
}
async function refreshTournaments(ids){
  if(job.running)return;
  job={running:true,message:'Đang tải lại giải đã chọn',done:0,total:ids.length,errors:[],mode:'Tải lại giải đã chọn',startedAt:new Date().toISOString()};
  try{
    for(const id of ids){
      const t=store.getTournament(id);
      try{if(t){store.putTournament({...t,fullResults:true},await fetchResults(id,t.nbPlayers));await sleep(1000);}}
      catch(e){job.errors.push(id+': '+e.message);}
      job.done++;
    }
    backup();
    job.message=`Đã tải lại ${ids.length} giải (${job.errors.length} lỗi)`;
  }catch(e){job.errors.push(e.message);job.message='Tải lại thất bại';}
  finally{job.running=false;job.finishedAt=new Date().toISOString();}
}

// ---------- quản trị ----------
function auth(req){const pw=env.ADMIN_PASSWORD;if(!pw||pw.length<12||pw==='replace-with-a-long-random-password')return false;const given=Buffer.from(req.headers.authorization||'');const expected=Buffer.from('Basic '+Buffer.from('admin:'+pw).toString('base64'));return given.length===expected.length&&crypto.timingSafeEqual(given,expected);}
async function body(req){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>262144)throw Error('Yêu cầu quá lớn');}return JSON.parse(raw||'{}');}

function adminStatus(){
  const display=store.display,tournaments=store.listTournaments().map(t=>({...t,inDisplay:inRange(t.startDate,display)}));
  return {job,config:{team,creator,name},lastSync:store.lastSync,display,preset:store.preset,publicCount:store.publicCount(),
    tournaments,rewards:store.rewards(),deleted:store.listDeleted(),backups:listBackups()};
}

async function adminPost(req,u,send){
  const p=['/api/admin/backup','/api/admin/sync'].includes(u.pathname)?{}:await body(req);
  const busy=()=>job.running&&send({error:'Đang đồng bộ, vui lòng chờ'},409);
  switch(u.pathname){
    case '/api/admin/backup':return send({ok:true,file:path.basename(backup())});
    case '/api/admin/reward':{
      if(!validUser(p.username)||!['cup','medal','gift'].includes(p.type)||!['pending','awarded'].includes(p.status)||typeof p.title!=='string'||!p.title.trim()||p.title.length>120)return send({error:'Thông tin phần thưởng không hợp lệ'},400);
      const old=p.id?store.getReward(p.id):null;
      if(p.id&&!old)return send({error:'Không tìm thấy phần thưởng'},404);
      store.putReward({id:old?.id||crypto.randomUUID(),username:p.username,type:p.type,status:p.status,title:p.title.trim(),date:old?.date||dateVN(Date.now())});
      return send({ok:true});
    }
    case '/api/admin/reward-delete':store.deleteReward(String(p.id||''));return send({ok:true});
    case '/api/admin/sync':{
      if(job.running)return send({error:'Đang đồng bộ'},409);
      let filters;try{filters=scanFilters(u.searchParams);}catch(e){return send({error:e.message},400);}
      if(u.searchParams.get('setDisplay')==='1')store.setSetting('display',{from:filters.from,to:filters.to});
      sync(u.searchParams.get('refresh')==='1',u.searchParams.get('all')==='1',filters);return send({ok:true},202);
    }
    case '/api/admin/display':{
      let r;try{r=dateRange(p.from,p.to);}catch(e){return send({error:e.message},400);}
      store.setSetting('display',r);return send({ok:true,display:r});
    }
    case '/api/admin/preset':{
      if(p.clear){store.setSetting('preset',null);return send({ok:true,preset:null});}
      let r;try{r=dateRange(p.from,p.to);}catch(e){return send({error:e.message},400);}
      if(!r.from||!r.to)return send({error:'Cần chọn đủ ngày bắt đầu và ngày kết thúc'},400);
      const label=typeof p.label==='string'?p.label.trim():'';
      if(label.length>60)return send({error:'Tên khoảng đề xuất tối đa 60 ký tự'},400);
      const preset={...r,label,isDefault:p.isDefault===true};store.setSetting('preset',preset);return send({ok:true,preset});
    }
    case '/api/admin/note':{
      if(!store.getTournament(String(p.id||'')))return send({error:'Không tìm thấy giải'},404);
      if(typeof p.note!=='string'||p.note.length>200)return send({error:'Ghi chú tối đa 200 ký tự'},400);
      if(busy())return;store.setNote(p.id,p.note.trim());return send({ok:true});
    }
    case '/api/admin/bulk':{
      if(busy())return;
      const ids=Array.isArray(p.ids)?[...new Set(p.ids)].filter(id=>typeof id==='string'&&store.getTournament(id)):[];
      if(!ids.length)return send({error:'Chưa chọn giải nào'},400);
      if(p.action==='include'||p.action==='exclude')store.setExcluded(ids,p.action==='exclude');
      else if(p.action==='delete')store.deleteTournaments(ids);
      else if(p.action==='refresh'){refreshTournaments(ids);return send({ok:true,count:ids.length},202);}
      else return send({error:'Thao tác không hợp lệ'},400);
      return send({ok:true,count:ids.length});
    }
    case '/api/admin/undelete':store.undelete(Array.isArray(p.ids)?p.ids.map(String):[]);return send({ok:true});
  }
  return send({error:'Không tìm thấy'},404);
}

// ---------- HTTP ----------
const types={'.svg':'image/svg+xml','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8'};
const assets={'/':'index.html','/admin':'admin.html','/profile':'profile.html','/favicon.svg':'favicon.svg','/style.css':'style.css','/admin.css':'admin.css','/app.js':'app.js','/admin.js':'admin.js','/profile.js':'profile.js'};
const assetCache=new Map();
function asset(f){
  if(env.NODE_ENV!=='production'||!assetCache.has(f)){const data=fs.readFileSync(path.join(__dirname,'public',f));assetCache.set(f,{data,etag:'"'+crypto.createHash('sha1').update(data).digest('base64url').slice(0,16)+'"'});}
  return assetCache.get(f);
}

async function handle(req,res){
  const u=new URL(req.url,'http://localhost');
  const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(typeof data==='string'?data:JSON.stringify(data));};
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(u.pathname.startsWith('/api/admin')||u.pathname==='/admin'){
    if(!auth(req)){res.setHeader('WWW-Authenticate','Basic realm="Logic Arena Admin"');return send({error:'Yêu cầu mật khẩu quản trị'},401);}
  }
  if(req.method==='GET'){
    switch(u.pathname){
      case '/api/data':return send(publicData(u.searchParams.get('from'),u.searchParams.get('to')).body);
      case '/api/profile':{const user=u.searchParams.get('user')||'';if(!validUser(user))return send({error:'Tài khoản không hợp lệ'},400);return send(publicProfile(user));}
      case '/api/admin/status':return send(adminStatus());
      case '/api/admin/job':return send(job);
      case '/api/admin/backup-file':{
        const f=u.searchParams.get('name')||'';if(!listBackups().some(b=>b.name===f))return send({error:'Không tìm thấy bản sao lưu'},404);
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="logic-arena-${f}"`,'Cache-Control':'no-store'});
        return fs.createReadStream(path.join(backupDir(),f)).pipe(res);
      }
      case '/export.csv':{
        const rows=publicData(u.searchParams.get('from'),u.searchParams.get('to')).ranking;
        res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="logic-ranking.csv"'});
        return res.end('﻿'+[['Hạng','Tài khoản','Top 20','Top 10','Top 3','Vô địch','Chuỗi dài nhất','Danh hiệu'],...rows.map(p=>[p.rank,p.username,p.top20,p.top10,p.top3,p.champion,p.bestStreak,p.badge])].map(r=>r.map(csvCell).join(',')).join('\r\n'));
      }
    }
    const f=assets[u.pathname];
    if(f){
      const a=asset(f);
      res.setHeader('ETag',a.etag);res.setHeader('Cache-Control','no-cache');res.setHeader('Content-Type',types[path.extname(f)]);
      if(req.headers['if-none-match']===a.etag){res.writeHead(304);return res.end();}
      return res.end(a.data);
    }
  }
  if(req.method==='POST'&&u.pathname.startsWith('/api/admin/')){
    if(req.headers['x-logic-action']!=='1')return send({error:'Thiếu header bảo vệ'},403);
    return await adminPost(req,u,send);
  }
  send({error:'Không tìm thấy'},404);
}

function start(){
  store=new Store(dir);
  const server=http.createServer((req,res)=>handle(req,res).catch(e=>{
    const bad=e instanceof SyntaxError;if(!bad)console.error(e);
    if(!res.headersSent)res.writeHead(bad?400:500);res.end(bad?'Bad request':'Server error');
  }));
  server.listen(Number(env.PORT||3010),env.HOST||'127.0.0.1',()=>console.log('Logic Arena: http://localhost:'+(env.PORT||3010)));
  let lastAttempt=0;
  const timer=setInterval(()=>{
    const now=new Date(),time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now),last=store.lastSync;
    if(time>=(env.DAILY_SYNC||'21:45')&&Date.now()-lastAttempt>30*60000&&!job.running&&(!last||dateVN(last)!==dateVN(now))){lastAttempt=Date.now();sync(false,true);}
  },30000);
  server.on('close',()=>{clearInterval(timer);store.close();});
  return server;
}
// Dùng cho kiểm thử.
function _useStore(s){store=s;}
if(require.main===module)start();
module.exports={rank,matches,finished,dateVN,csvCell,start,scanFilters,scanMatch,dateRange,publicData,_useStore};
