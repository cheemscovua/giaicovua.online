'use strict';
// Lớp dữ liệu SQLite: mỗi giải, mỗi kết quả, phần thưởng và cài đặt là một dòng riêng.
// Ghi dữ liệu chỉ chạm vào các dòng thay đổi; đọc dữ liệu công khai được lưu đệm cho tới lần ghi kế tiếp.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {dateVN,norm}=require('../metrics');

const SCHEMA=`
CREATE TABLE IF NOT EXISTS tournament(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  start_date TEXT NOT NULL,
  nb_players INTEGER,
  is_excluded INTEGER NOT NULL DEFAULT 0,
  is_daily INTEGER NOT NULL DEFAULT 0,
  full_results INTEGER NOT NULL DEFAULT 0,
  creator TEXT,
  minutes INTEGER,
  clock_limit INTEGER,
  clock_increment INTEGER,
  note TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tournament_public ON tournament(is_excluded,start_date);
CREATE TABLE IF NOT EXISTS result(
  tournament_id TEXT NOT NULL REFERENCES tournament(id) ON DELETE CASCADE,
  user_key TEXT NOT NULL,
  username TEXT NOT NULL,
  rank INTEGER NOT NULL,
  score INTEGER,
  PRIMARY KEY(tournament_id,user_key)
);
CREATE INDEX IF NOT EXISTS result_rank ON result(tournament_id,rank);
CREATE INDEX IF NOT EXISTS result_user ON result(user_key);
CREATE TABLE IF NOT EXISTS reward(
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deleted_tournament(
  id TEXT PRIMARY KEY,
  name TEXT,
  starts_at INTEGER,
  deleted_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const toMs=v=>typeof v==='number'?v:new Date(v).getTime();
const ID=/^[a-zA-Z0-9]{8}$/;
const inRange=(d,s)=>(!s.from||d>=s.from)&&(!s.to||d<=s.to);

// Chuyển "phạm vi hiển thị" + "khoảng đề xuất" (V2.5–V3.0) thành Đợt giải.
function seasonsFrom(display,preset){
  const seasons=[];
  const limited=!!(display&&(display.from||display.to));
  if(limited)seasons.push({id:'pham-vi',name:'Phạm vi hiển thị',from:display.from||'',to:display.to||'',published:true,isDefault:!preset?.isDefault});
  if(preset&&preset.from&&preset.to)seasons.push({id:'de-xuat',name:preset.label||'Đề xuất',from:preset.from,to:preset.to,published:true,isDefault:!!preset.isDefault});
  return {seasons,showAll:!limited};
}

class Store{
  constructor(dir){
    fs.mkdirSync(dir,{recursive:true});
    this.dir=dir;
    this.db=new DatabaseSync(path.join(dir,'arena.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
    // V4: cờ "đã duyệt". Giải có sẵn khi nâng cấp coi như đã duyệt.
    if(!this.db.prepare('PRAGMA table_info(tournament)').all().some(c=>c.name==='is_reviewed'))
      this.db.exec('ALTER TABLE tournament ADD COLUMN is_reviewed INTEGER NOT NULL DEFAULT 0; UPDATE tournament SET is_reviewed=1;');
    this.cache=new Map();this.hold=0;this.dirty=false;this.onClear=null;
    const p=sql=>this.db.prepare(sql);
    this.q={
      upsert:p(`INSERT INTO tournament(id,name,starts_at,start_date,nb_players,is_excluded,is_daily,full_results,creator,minutes,clock_limit,clock_increment,note,is_reviewed,updated_at)
        VALUES (:id,:name,:starts_at,:start_date,:nb_players,:is_excluded,:is_daily,:full_results,:creator,:minutes,:clock_limit,:clock_increment,:note,:is_reviewed,:updated_at)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,starts_at=excluded.starts_at,start_date=excluded.start_date,nb_players=excluded.nb_players,
        is_excluded=excluded.is_excluded,is_daily=excluded.is_daily,full_results=excluded.full_results,creator=excluded.creator,minutes=excluded.minutes,
        clock_limit=excluded.clock_limit,clock_increment=excluded.clock_increment,note=excluded.note,is_reviewed=excluded.is_reviewed,updated_at=excluded.updated_at`),
      delResults:p('DELETE FROM result WHERE tournament_id=?'),
      addResult:p('INSERT OR IGNORE INTO result(tournament_id,user_key,username,rank,score) VALUES (?,?,?,?,?)'),
      resultsOf:p('SELECT username,rank,score FROM result WHERE tournament_id=? ORDER BY rank'),
      get:p('SELECT * FROM tournament WHERE id=?'),
      count:p('SELECT count(*) n FROM tournament'),
      list:p(`SELECT t.*,(SELECT count(*) FROM result r WHERE r.tournament_id=t.id) result_count,
        (SELECT username FROM result r WHERE r.tournament_id=t.id AND r.rank=1) winner FROM tournament t ORDER BY t.starts_at DESC`),
      publicRows:p(`SELECT t.*,r.username,r.rank,r.score FROM tournament t LEFT JOIN result r ON r.tournament_id=t.id AND (r.rank<=:max OR r.user_key=:user)
        WHERE t.is_excluded=0 AND (:from='' OR t.start_date>=:from) AND (:to='' OR t.start_date<=:to) ORDER BY t.starts_at DESC,r.rank`),
      includedDates:p('SELECT start_date FROM tournament WHERE is_excluded=0'),
      allResults:p('SELECT tournament_id,username,rank,score FROM result ORDER BY tournament_id,rank'),
      setExcluded:p('UPDATE tournament SET is_excluded=?,is_reviewed=1 WHERE id=?'),
      setNote:p('UPDATE tournament SET note=? WHERE id=?'),
      delT:p('DELETE FROM tournament WHERE id=?'),
      addDeleted:p('INSERT OR REPLACE INTO deleted_tournament(id,name,starts_at,deleted_at) VALUES (?,?,?,?)'),
      undelete:p('DELETE FROM deleted_tournament WHERE id=?'),
      deleted:p('SELECT * FROM deleted_tournament ORDER BY deleted_at DESC'),
      rewards:p('SELECT * FROM reward ORDER BY date DESC,rowid DESC'),
      getReward:p('SELECT * FROM reward WHERE id=?'),
      putReward:p('INSERT OR REPLACE INTO reward(id,username,type,status,title,date) VALUES (:id,:username,:type,:status,:title,:date)'),
      delReward:p('DELETE FROM reward WHERE id=?'),
      getSetting:p('SELECT value FROM setting WHERE key=?'),
      setSetting:p('INSERT OR REPLACE INTO setting(key,value) VALUES (?,?)'),
    };
    this.migrateLegacy();
    if(!this.q.getSetting.get('seasons'))this._migrateSeasons();
  }

  close(){this.db.close();}
  // Bộ đệm bị xóa sau mỗi lần ghi. Khi đang đồng bộ (pause), chỉ xóa MỘT lần lúc resume.
  touch(){if(this.hold){this.dirty=true;return;}this.cache.clear();this.onClear?.();}
  pause(){this.hold++;}
  resume(){this.hold=Math.max(0,this.hold-1);if(!this.hold&&this.dirty){this.dirty=false;this.touch();}}
  cached(key,fn){if(this.cache.size>500)this.cache.clear();if(!this.cache.has(key))this.cache.set(key,fn());return this.cache.get(key);}
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const r=fn();this.db.exec('COMMIT');this.touch();return r;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }

  // ---------- cài đặt ----------
  setting(key,def=null){const r=this.q.getSetting.get(key);return r?JSON.parse(r.value):def;}
  setSetting(key,value){this.q.setSetting.run(key,JSON.stringify(value??null));this.touch();}
  get lastSync(){return this.setting('lastSync',null);}

  // ---------- đợt giải ----------
  get seasons(){return this.setting('seasons',[])||[];}
  get showAll(){return this.setting('showAll',true)!==false;}
  publishedSeasons(){return this.seasons.filter(s=>s.published);}
  defaultSeason(){return this.publishedSeasons().find(s=>s.isDefault)||null;}
  setSeasons(seasons,showAll){this.tx(()=>{this.q.setSetting.run('seasons',JSON.stringify(seasons));this.q.setSetting.run('showAll',JSON.stringify(!!showAll));});}
  _migrateSeasons(){
    const {seasons,showAll}=seasonsFrom(this.setting('display'),this.setting('preset'));
    this.q.setSetting.run('seasons',JSON.stringify(seasons));this.q.setSetting.run('showAll',JSON.stringify(showAll));
  }
  // Giải (đang tính) có được công khai theo ngày? Có nếu bật "Toàn bộ" hoặc nằm trong một đợt đã công khai.
  isPublicDate(date){return this.showAll||this.publishedSeasons().some(s=>inRange(date,s));}

  // ---------- giải đấu ----------
  static fromRow(r){
    return {id:r.id,name:r.name,startsAt:r.starts_at,startDate:r.start_date,nbPlayers:r.nb_players,excluded:!!r.is_excluded,daily:!!r.is_daily,
      fullResults:!!r.full_results,reviewed:!!r.is_reviewed,creator:r.creator,minutes:r.minutes,clock:{limit:r.clock_limit,increment:r.clock_increment},note:r.note||undefined};
  }
  getTournament(id){const r=this.q.get.get(id);return r?Store.fromRow(r):null;}
  tournamentDetail(id){const t=this.getTournament(id);return t?{...t,results:this.q.resultsOf.all(id).map(r=>({...r}))}:null;}
  count(){return this.q.count.get().n;}
  // Ghi một giải; results=null giữ nguyên kết quả cũ.
  _put(t,results){
    const startsAt=toMs(t.startsAt);
    if(!ID.test(t.id)||!Number.isFinite(startsAt))throw Error('Giải không hợp lệ: '+t.id);
    this.q.upsert.run({id:t.id,name:String(t.name||t.id),starts_at:startsAt,start_date:dateVN(startsAt),nb_players:t.nbPlayers??null,
      is_excluded:t.excluded?1:0,is_daily:t.daily?1:0,full_results:t.fullResults?1:0,creator:t.creator??null,minutes:t.minutes??null,
      clock_limit:t.clock?.limit??null,clock_increment:t.clock?.increment??null,note:t.note||null,is_reviewed:t.reviewed===false?0:1,updated_at:new Date().toISOString()});
    if(results){
      this.q.delResults.run(t.id);
      for(const p of [...results].sort((a,b)=>a.rank-b.rank)){
        const key=norm(p.username);
        if(key&&Number.isInteger(p.rank)&&p.rank>=1)this.q.addResult.run(t.id,key,p.username,p.rank,Number.isFinite(p.score)?p.score:null);
      }
    }
  }
  putTournament(t,results=null){this.tx(()=>this._put(t,results));}
  listTournaments(){return this.q.list.all().map(r=>({...Store.fromRow(r),resultCount:r.result_count,winner:r.winner}));}
  setExcluded(ids,value){this.tx(()=>{for(const id of ids)this.q.setExcluded.run(value?1:0,id);});}
  setNote(id,note){this.q.setNote.run(note||null,id);this.touch();}
  // Xóa và chặn nhập lại. Trả về bản chụp để có thể hoàn tác.
  deleteTournaments(ids){
    return this.tx(()=>{
      const now=new Date().toISOString(),snaps=[];
      for(const id of ids){const t=this.tournamentDetail(id);if(!t)continue;snaps.push(t);this.q.addDeleted.run(id,t.name,t.startsAt,now);this.q.delResults.run(id);this.q.delT.run(id);}
      return snaps;
    });
  }
  restoreTournaments(snaps){this.tx(()=>{for(const t of snaps){this._put(t,t.results);this.q.undelete.run(t.id);}});}
  undelete(ids){this.tx(()=>{for(const id of ids)this.q.undelete.run(id);});}
  listDeleted(){return this.q.deleted.all().map(d=>({id:d.id,name:d.name,startsAt:d.starts_at,deletedAt:d.deleted_at}));}
  deletedIds(){return new Set(this.q.deleted.all().map(d=>d.id));}

  publicCount(){return this.q.includedDates.all().filter(r=>this.isPublicDate(r.start_date)).length;}
  // Giải đang tính trong [from,to] kèm Top `max` (và mọi kết quả của `user`).
  // all=false: chỉ giải được công khai (theo đợt giải); all=true dùng cho xem trước trong quản trị.
  publicTournaments(from='',to='',{max=20,user='',all=false}={}){
    const map=new Map();
    for(const r of this.q.publicRows.all({from,to,max,user:norm(user)})){
      let t=map.get(r.id);
      if(!t){if(!all&&!this.isPublicDate(r.start_date))continue;t={...Store.fromRow(r),results:[]};map.set(r.id,t);}
      if(r.username!==null)t.results.push({username:r.username,rank:r.rank,score:r.score});
    }
    return [...map.values()];
  }

  // ---------- phần thưởng ----------
  rewards(){return this.q.rewards.all().map(r=>({...r}));}
  getReward(id){const r=this.q.getReward.get(id);return r?{...r}:null;}
  putReward(r){this.q.putReward.run(r);this.touch();}
  deleteReward(id){this.q.delReward.run(id);this.touch();}

  // ---------- sao lưu / phục hồi (đọc được bản sao lưu V1–V3) ----------
  exportStore(){
    const results=new Map();
    for(const r of this.q.allResults.all()){if(!results.has(r.tournament_id))results.set(r.tournament_id,[]);results.get(r.tournament_id).push({username:r.username,rank:r.rank,score:r.score});}
    const tournaments={};
    for(const t of this.listTournaments()){const {resultCount,winner,startDate,...rest}=t;tournaments[t.id]={...rest,results:results.get(t.id)||[]};}
    return {version:4,tournaments,lastSync:this.lastSync,rewards:this.rewards(),seasons:this.seasons,showAll:this.showAll,deleted:this.listDeleted()};
  }
  static validate(s){
    if(!s||!s.tournaments||typeof s.tournaments!=='object'||Array.isArray(s.tournaments))throw Error('Bản sao lưu không hợp lệ');
    for(const [id,t] of Object.entries(s.tournaments))if(!ID.test(id)||t.id!==id||!Array.isArray(t.results)||!Number.isFinite(toMs(t.startsAt)))throw Error('Giải không hợp lệ '+id);
  }
  _import(s){
    Store.validate(s);
    this.db.exec('DELETE FROM result; DELETE FROM tournament; DELETE FROM reward; DELETE FROM deleted_tournament; DELETE FROM setting;');
    for(const t of Object.values(s.tournaments))this._put(t,t.results);
    for(const r of s.rewards||[])if(r&&r.id&&r.username)this.q.putReward.run({id:r.id,username:r.username,type:r.type||'gift',status:r.status||'pending',title:r.title||'',date:r.date||''});
    for(const d of s.deleted||[])if(d&&d.id)this.q.addDeleted.run(d.id,d.name??null,d.startsAt!=null?toMs(d.startsAt):null,d.deletedAt||new Date().toISOString());
    const v=Array.isArray(s.seasons)?{seasons:s.seasons,showAll:s.showAll!==false}:seasonsFrom(s.display,s.preset);
    this.q.setSetting.run('lastSync',JSON.stringify(s.lastSync||null));
    this.q.setSetting.run('seasons',JSON.stringify(v.seasons));
    this.q.setSetting.run('showAll',JSON.stringify(v.showAll));
  }
  importStore(s){this.tx(()=>this._import(s));return Object.keys(s.tournaments).length;}

  // Nâng cấp tự động: dữ liệu V2 (bảng tournaments/meta lưu JSON) hoặc V1 (store.json).
  migrateLegacy(){
    const has=name=>!!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    if(this.count())return;
    if(has('tournaments')){
      const meta=has('meta')?Object.fromEntries(this.db.prepare('SELECT key,value FROM meta').all().map(r=>[r.key,JSON.parse(r.value)])):{};
      const tournaments={};
      for(const r of this.db.prepare('SELECT body FROM tournaments').all()){const t=JSON.parse(r.body);tournaments[t.id]=t;}
      this.tx(()=>{
        this._import({tournaments,lastSync:meta.lastSync,rewards:meta.rewards,display:meta.display,preset:meta.preset,deleted:meta.deleted});
        this.db.exec('ALTER TABLE tournaments RENAME TO legacy_tournaments');
        if(has('meta'))this.db.exec('ALTER TABLE meta RENAME TO legacy_meta');
      });
      console.log(`Đã chuyển ${Object.keys(tournaments).length} giải sang cấu trúc cơ sở dữ liệu mới (bảng cũ giữ lại: legacy_tournaments).`);
      return;
    }
    const file=path.join(this.dir,'store.json');
    if(fs.existsSync(file)){const n=this.importStore({rewards:[],...JSON.parse(fs.readFileSync(file,'utf8'))});console.log(`Đã nhập ${n} giải từ store.json`);}
  }
}

const newId=()=>crypto.randomUUID().slice(0,8);
module.exports={Store,seasonsFrom,newId};
