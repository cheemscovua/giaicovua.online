'use strict';
const http=require('node:http'), fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto'), zlib=require('node:zlib');
const {Store,newId}=require('./lib/db');
const {rank,profile,dateVN,norm:normalize}=require('./metrics');

const env=process.env, team=env.TEAM_ID||'covualogic', creator=env.CREATOR||'thaytoancovua', name=env.TOURNAMENT_NAME||'Luyện Tập Hằng Ngày';
const dir=env.DATA_DIR||path.join(__dirname,'data');
// Đồng bộ thường chỉ lấy các giải gần nhất; "Quét toàn bộ" mới lấy hết lịch sử.
const RECENT=Number(env.SYNC_RECENT)||100;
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
function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
const validUser=u=>/^[a-zA-Z0-9_-]{2,30}$/.test(u||'');
const safeDate=d=>validDate(d)?d:'';

// ---------- phản hồi đã nén + ETag ----------
// Mỗi phản hồi lưu đệm giữ sẵn bản gốc, bản gzip và ETag để trả 304 khi trình duyệt đã có.
function pack(body,type='application/json; charset=utf-8'){
  const buf=Buffer.isBuffer(body)?body:Buffer.from(body);
  return {body:buf,gz:buf.length>1024?zlib.gzipSync(buf):null,etag:'W/"'+crypto.createHash('sha1').update(buf).digest('base64url').slice(0,20)+'"',type};
}
function sendPacked(req,res,p,cache='no-cache'){
  res.setHeader('ETag',p.etag);res.setHeader('Cache-Control',cache);res.setHeader('Content-Type',p.type);res.setHeader('Vary','Accept-Encoding');
  if(req.headers['if-none-match']===p.etag){res.writeHead(304);return res.end();}
  if(p.gz&&/\bgzip\b/.test(req.headers['accept-encoding']||'')){res.setHeader('Content-Encoding','gzip');return res.end(p.gz);}
  res.end(p.body);
}

// ---------- dữ liệu công khai (lưu đệm tới lần ghi kế tiếp) ----------
const slimRanking=r=>r.map(({badges,lastDay,...p})=>p);
const slimTournaments=ts=>ts.map(t=>({id:t.id,name:t.name,startsAt:t.startsAt,nbPlayers:t.nbPlayers,winner:t.results.find(r=>r.rank===1)?.username||null}));
const seasonView=s=>({id:s.id,name:s.name,from:s.from,to:s.to,isDefault:!!s.isDefault});
function buildData(from,to,all){
  const ts=store.publicTournaments(from,to,{all}),ranking=rank(ts);
  const body=JSON.stringify({range:{from,to},tournaments:slimTournaments(ts),ranking:slimRanking(ranking),lastSync:store.lastSync,
    seasons:store.publishedSeasons().map(seasonView),showAll:store.showAll,entries:ranking.reduce((s,p)=>s+p.top20,0)});
  return {ranking,...pack(body)};
}
function publicData(qFrom,qTo){
  const from=safeDate(qFrom),to=safeDate(qTo);
  return store.cached(`data|${from}|${to}`,()=>buildData(from,to,false));
}
function publicProfile(user){
  return store.cached(`profile|${normalize(user)}`,()=>{
    const p=profile(store.publicTournaments('','',{user}),user);
    return pack(JSON.stringify({...p,rewards:store.rewards().filter(r=>r.status==='awarded'&&normalize(r.username)===normalize(user))}));
  });
}
// Tính sẵn trang chủ và các đợt đã công khai để khách đầu tiên không phải chờ.
let warmTimer=null;
function warm(){
  clearTimeout(warmTimer);
  warmTimer=setTimeout(()=>{try{publicData();for(const s of store.publishedSeasons())publicData(s.from,s.to);}catch(e){console.error(e);}},200);
  warmTimer.unref?.();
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
// recent=true: chỉ lấy RECENT giải mới nhất (đồng bộ hằng ngày). recent=false: toàn bộ lịch sử.
async function sync({refresh=false,scanAll=false,filters={},recent=false}={}){
  if(job.running)return;
  job={running:true,message:'Đang tìm giải đấu',done:0,total:0,errors:[],startedAt:new Date().toISOString()};
  store.pause();
  try{
    const deleted=store.deletedIds();
    const all=await ndjson(`/api/team/${encodeURIComponent(team)}/arena?status=finished&max=${recent?RECENT:2147483647}`);
    const found=[...new Map(all.filter(t=>/^[a-zA-Z0-9]{8}$/.test(t.id)&&finished(t)&&!deleted.has(t.id)&&(scanAll||matches(t))&&scanMatch(t,filters)).map(t=>[t.id,t])).values()];
    Object.assign(job,{filters,total:found.length,discovered:all.length,skippedDeleted:all.filter(t=>deleted.has(t.id)).length,
      mode:recent?`Đồng bộ ${RECENT} giải gần nhất`:scanAll?'Toàn bộ Arena':'Luyện tập hằng ngày',message:'Đang tải kết quả'});
    for(const t of found){
      try{
        const old=store.getTournament(t.id);
        if(refresh||!old?.fullResults){
          const results=await fetchResults(t.id,t.nbPlayers),daily=matches(t);
          store.putTournament({id:t.id,name:t.fullName||t.name,startsAt:t.startsAt,nbPlayers:t.nbPlayers,fullResults:true,excluded:old?old.excluded:!daily,
            reviewed:old?old.reviewed:daily,daily,creator:t.createdBy,minutes:t.minutes,clock:t.clock,note:old?.note},results);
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
  finally{job.running=false;job.finishedAt=new Date().toISOString();store.resume();}
}
async function refreshTournaments(ids){
  if(job.running)return;
  job={running:true,message:'Đang tải lại giải đã chọn',done:0,total:ids.length,errors:[],mode:'Tải lại giải đã chọn',startedAt:new Date().toISOString()};
  store.pause();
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
  finally{job.running=false;job.finishedAt=new Date().toISOString();store.resume();}
}

// ---------- quản trị ----------
function auth(req){const pw=env.ADMIN_PASSWORD;if(!pw||pw.length<12||pw==='replace-with-a-long-random-password')return false;const given=Buffer.from(req.headers.authorization||'');const expected=Buffer.from('Basic '+Buffer.from('admin:'+pw).toString('base64'));return given.length===expected.length&&crypto.timingSafeEqual(given,expected);}
async function body(req){let raw='';for await(const c of req){raw+=c;if(Buffer.byteLength(raw)>262144)throw Error('Yêu cầu quá lớn');}return JSON.parse(raw||'{}');}

// Kiểm tra danh sách đợt giải do quản trị gửi lên.
function cleanSeasons(list){
  if(!Array.isArray(list)||list.length>50)throw Error('Danh sách đợt giải không hợp lệ (tối đa 50)');
  let hasDefault=false;const ids=new Set();
  return list.map(s=>{
    const nm=typeof s?.name==='string'?s.name.trim():'';
    if(!nm||nm.length>80)throw Error('Tên đợt giải cần 1–80 ký tự');
    const {from,to}=dateRange(s.from,s.to);
    if(!from&&!to)throw Error(`Đợt "${nm}" cần ít nhất một ngày`);
    let id=typeof s.id==='string'&&/^[a-z0-9-]{1,40}$/.test(s.id)?s.id:newId();
    while(ids.has(id))id=newId();ids.add(id);
    const published=s.published===true,isDefault=published&&s.isDefault===true&&!hasDefault;
    if(isDefault)hasDefault=true;
    return {id,name:nm,from,to,published,isDefault};
  });
}

// Bản chụp các giải vừa xóa, giữ 15 phút để hoàn tác.
const trash=new Map();
function keepTrash(snaps){
  const now=Date.now();for(const [k,v] of trash)if(v.expires<now)trash.delete(k);
  const token=crypto.randomUUID();trash.set(token,{snaps,expires:now+15*60000});return token;
}

function adminStatus(){
  const tournaments=store.listTournaments().map(t=>({...t,inPublic:store.isPublicDate(t.startDate)}));
  return {job,config:{team,creator,name,recent:RECENT,dailySync:env.DAILY_SYNC||'21:45'},lastSync:store.lastSync,seasons:store.seasons,showAll:store.showAll,
    publicCount:store.publicCount(),tournaments,rewards:store.rewards(),deleted:store.listDeleted(),backups:listBackups()};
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
      const q=k=>u.searchParams.get(k)==='1';
      sync({refresh:q('refresh'),scanAll:q('all'),filters,recent:q('recent')});return send({ok:true},202);
    }
    case '/api/admin/seasons':{
      let seasons;try{seasons=cleanSeasons(p.seasons);}catch(e){return send({error:e.message},400);}
      store.setSeasons(seasons,p.showAll!==false);return send({ok:true,seasons,showAll:store.showAll});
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
      if(p.action==='include'||p.action==='exclude'){
        const previous=Object.fromEntries(ids.map(id=>[id,store.getTournament(id).excluded]));
        store.setExcluded(ids,p.action==='exclude');return send({ok:true,count:ids.length,previous});
      }
      if(p.action==='delete')return send({ok:true,count:ids.length,undo:keepTrash(store.deleteTournaments(ids))});
      if(p.action==='refresh'){refreshTournaments(ids);return send({ok:true,count:ids.length},202);}
      return send({error:'Thao tác không hợp lệ'},400);
    }
    case '/api/admin/undo-delete':{
      if(busy())return;
      const t=trash.get(String(p.token||''));if(!t)return send({error:'Đã hết hạn hoàn tác'},410);
      trash.delete(p.token);store.restoreTournaments(t.snaps);return send({ok:true,count:t.snaps.length});
    }
    case '/api/admin/undelete':store.undelete(Array.isArray(p.ids)?p.ids.map(String):[]);return send({ok:true});
  }
  return send({error:'Không tìm thấy'},404);
}

// ---------- HTTP ----------
const types={'.svg':'image/svg+xml','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.html':'text/html; charset=utf-8'};
const assets={'/':'index.html','/admin':'admin.html','/profile':'profile.html','/favicon.svg':'favicon.svg','/icons.svg':'icons.svg',
  '/ecosystem.css':'ecosystem.css','/style.css':'style.css','/admin.css':'admin.css','/theme.js':'theme.js','/app.js':'app.js','/admin.js':'admin.js','/profile.js':'profile.js'};
const assetCache=new Map();
function asset(f){
  if(env.NODE_ENV!=='production'||!assetCache.has(f))assetCache.set(f,pack(fs.readFileSync(path.join(__dirname,'public',f)),types[path.extname(f)]));
  return assetCache.get(f);
}

async function handle(req,res){
  const u=new URL(req.url,'http://localhost');
  const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(typeof data==='string'?data:JSON.stringify(data));};
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','same-origin');res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(u.pathname.startsWith('/api/admin')||u.pathname==='/admin'){
    if(!auth(req)){res.setHeader('WWW-Authenticate','Basic realm="Giai Co Vua Admin"');return send({error:'Yêu cầu mật khẩu quản trị'},401);}
  }
  if(req.method==='GET'){
    const q=k=>u.searchParams.get(k);
    switch(u.pathname){
      case '/api/data':{
        // default=1: mở trang lần đầu, dùng đợt giải mặc định nếu có.
        const d=q('default')==='1'&&!q('from')&&!q('to')?store.defaultSeason():null;
        return sendPacked(req,res,d?publicData(d.from,d.to):publicData(q('from'),q('to')));
      }
      case '/api/profile':{const user=q('user')||'';if(!validUser(user))return send({error:'Tài khoản không hợp lệ'},400);return sendPacked(req,res,publicProfile(user));}
      case '/api/admin/status':return sendPacked(req,res,pack(JSON.stringify(adminStatus())),'no-store');
      case '/api/admin/job':return send(job);
      case '/api/admin/tournament':{const t=store.tournamentDetail(q('id')||'');return t?send(t):send({error:'Không tìm thấy giải'},404);}
      // Xem trước một khoảng ngày như khách thấy, kể cả khi đợt chưa công khai.
      case '/api/admin/preview':return sendPacked(req,res,buildData(safeDate(q('from')),safeDate(q('to')),true),'no-store');
      case '/api/admin/backup-file':{
        const f=q('name')||'';if(!listBackups().some(b=>b.name===f))return send({error:'Không tìm thấy bản sao lưu'},404);
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="giaicovua-${f}"`,'Cache-Control':'no-store'});
        return fs.createReadStream(path.join(backupDir(),f)).pipe(res);
      }
      case '/export.csv':{
        const rows=publicData(q('from'),q('to')).ranking;
        res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="bang-xep-hang.csv"'});
        return res.end('﻿'+[['Hạng','Tài khoản','Top 20','Top 10','Top 3','Vô địch','Chuỗi dài nhất','Danh hiệu'],...rows.map(p=>[p.rank,p.username,p.top20,p.top10,p.top3,p.champion,p.bestStreak,p.badge])].map(r=>r.map(csvCell).join(',')).join('\r\n'));
      }
    }
    const f=assets[u.pathname];
    if(f)return sendPacked(req,res,asset(f));
  }
  if(req.method==='POST'&&u.pathname.startsWith('/api/admin/')){
    if(req.headers['x-logic-action']!=='1')return send({error:'Thiếu header bảo vệ'},403);
    return await adminPost(req,u,send);
  }
  send({error:'Không tìm thấy'},404);
}

function start(){
  store=new Store(dir);store.onClear=warm;warm();
  const server=http.createServer((req,res)=>handle(req,res).catch(e=>{
    const bad=e instanceof SyntaxError;if(!bad)console.error(e);
    if(!res.headersSent)res.writeHead(bad?400:500);res.end(bad?'Bad request':'Server error');
  }));
  server.listen(Number(env.PORT||3010),env.HOST||'127.0.0.1',()=>console.log('Giải Cờ Vua Online: http://localhost:'+(env.PORT||3010)));
  let lastAttempt=0;
  const timer=setInterval(()=>{
    const now=new Date(),time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Ho_Chi_Minh',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(now),last=store.lastSync;
    if(time>=(env.DAILY_SYNC||'21:45')&&Date.now()-lastAttempt>30*60000&&!job.running&&(!last||dateVN(last)!==dateVN(now))){lastAttempt=Date.now();sync({scanAll:true,recent:true});}
  },30000);
  server.on('close',()=>{clearInterval(timer);store.close();});
  return server;
}
// Dùng cho kiểm thử.
function _useStore(s){store=s;}
if(require.main===module)start();
module.exports={rank,matches,finished,dateVN,csvCell,start,scanFilters,scanMatch,dateRange,publicData,cleanSeasons,_useStore};
