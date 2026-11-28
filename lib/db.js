'use strict';
// Lớp dữ liệu SQLite: mỗi giải, mỗi kết quả, phần thưởng và cài đặt là một dòng riêng.
// Ghi dữ liệu chỉ chạm vào các dòng thay đổi; đọc dữ liệu công khai được lưu đệm cho tới lần ghi kế tiếp.
const fs=require('node:fs'), path=require('node:path');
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

class Store{
  constructor(dir){
    fs.mkdirSync(dir,{recursive:true});
    this.dir=dir;
    this.db=new DatabaseSync(path.join(dir,'arena.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(SCHEMA);
    this.cache=new Map();
    const p=sql=>this.db.prepare(sql);
    this.q={
      upsert:p(`INSERT INTO tournament(id,name,starts_at,start_date,nb_players,is_excluded,is_daily,full_results,creator,minutes,clock_limit,clock_increment,note,updated_at)
        VALUES (:id,:name,:starts_at,:start_date,:nb_players,:is_excluded,:is_daily,:full_results,:creator,:minutes,:clock_limit,:clock_increment,:note,:updated_at)
        ON CONFLICT(id) DO UPDATE SET name=excluded.name,starts_at=excluded.starts_at,start_date=excluded.start_date,nb_players=excluded.nb_players,
        is_excluded=excluded.is_excluded,is_daily=excluded.is_daily,full_results=excluded.full_results,creator=excluded.creator,minutes=excluded.minutes,
        clock_limit=excluded.clock_limit,clock_increment=excluded.clock_increment,note=excluded.note,updated_at=excluded.updated_at`),
      delResults:p('DELETE FROM result WHERE tournament_id=?'),
      addResult:p('INSERT OR IGNORE INTO result(tournament_id,user_key,username,rank,score) VALUES (?,?,?,?,?)'),
      get:p('SELECT * FROM tournament WHERE id=?'),
      count:p('SELECT count(*) n FROM tournament'),
      list:p(`SELECT t.*,(SELECT count(*) FROM result r WHERE r.tournament_id=t.id) result_count,
        (SELECT username FROM result r WHERE r.tournament_id=t.id AND r.rank=1) winner FROM tournament t ORDER BY t.starts_at DESC`),
      publicRows:p(`SELECT t.*,r.username,r.rank,r.score FROM tournament t LEFT JOIN result r ON r.tournament_id=t.id AND (r.rank<=:max OR r.user_key=:user)
        WHERE t.is_excluded=0 AND (:from='' OR t.start_date>=:from) AND (:to='' OR t.start_date<=:to) ORDER BY t.starts_at DESC,r.rank`),
      publicCount:p(`SELECT count(*) n FROM tournament WHERE is_excluded=0 AND (:from='' OR start_date>=:from) AND (:to='' OR start_date<=:to)`),
      allResults:p('SELECT tournament_id,username,rank,score FROM result ORDER BY tournament_id,rank'),
      setExcluded:p('UPDATE tournament SET is_excluded=? WHERE id=?'),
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
  }

  close(){this.db.close();}
  touch(){this.cache.clear();}
  cached(key,fn){if(this.cache.size>500)this.cache.clear();if(!this.cache.has(key))this.cache.set(key,fn());return this.cache.get(key);}
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE');
    try{const r=fn();this.db.exec('COMMIT');this.touch();return r;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }

  // ---------- cài đặt ----------
  setting(key,def=null){const r=this.q.getSetting.get(key);return r?JSON.parse(r.value):def;}
  setSetting(key,value){this.q.setSetting.run(key,JSON.stringify(value??null));this.touch();}
  get display(){return this.setting('display',{from:'',to:''})||{from:'',to:''};}
  get preset(){return this.setting('preset',null);}
  get lastSync(){return this.setting('lastSync',null);}

  // ---------- giải đấu ----------
  static fromRow(r){
    return {id:r.id,name:r.name,startsAt:r.starts_at,startDate:r.start_date,nbPlayers:r.nb_players,excluded:!!r.is_excluded,daily:!!r.is_daily,
      fullResults:!!r.full_results,creator:r.creator,minutes:r.minutes,clock:{limit:r.clock_limit,increment:r.clock_increment},note:r.note||undefined};
  }
  getTournament(id){const r=this.q.get.get(id);return r?Store.fromRow(r):null;}
  count(){return this.q.count.get().n;}
  // Ghi một giải; results=null giữ nguyên kết quả cũ.
  _put(t,results){
    const startsAt=toMs(t.startsAt);
    if(!ID.test(t.id)||!Number.isFinite(startsAt))throw Error('Giải không hợp lệ: '+t.id);
    this.q.upsert.run({id:t.id,name:String(t.name||t.id),starts_at:startsAt,start_date:dateVN(startsAt),nb_players:t.nbPlayers??null,
      is_excluded:t.excluded?1:0,is_daily:t.daily?1:0,full_results:t.fullResults?1:0,creator:t.creator??null,minutes:t.minutes??null,
      clock_limit:t.clock?.limit??null,clock_increment:t.clock?.increment??null,note:t.note||null,updated_at:new Date().toISOString()});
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
  deleteTournaments(ids){
    this.tx(()=>{const now=new Date().toISOString();for(const id of ids){const t=this.q.get.get(id);if(!t)continue;this.q.addDeleted.run(id,t.name,t.starts_at,now);this.q.delResults.run(id);this.q.delT.run(id);}});
  }
  undelete(ids){this.tx(()=>{for(const id of ids)this.q.undelete.run(id);});}
  listDeleted(){return this.q.deleted.all().map(d=>({id:d.id,name:d.name,startsAt:d.starts_at,deletedAt:d.deleted_at}));}
  deletedIds(){return new Set(this.q.deleted.all().map(d=>d.id));}

  // Khoảng ngày công khai = khoảng người xem chọn giao với phạm vi hiển thị.
  publicRange(from='',to=''){
    const w=this.display;
    if(w.from&&(!from||from<w.from))from=w.from;
    if(w.to&&(!to||to>w.to))to=w.to;
    return {from:from||'',to:to||''};
  }
  publicCount(){const {from,to}=this.publicRange();return this.q.publicCount.get({from,to}).n;}
  // Giải công khai kèm kết quả Top `max` (và mọi kết quả của `user` nếu có).
  publicTournaments(from,to,{max=20,user=''}={}){
    const map=new Map();
    for(const r of this.q.publicRows.all({from,to,max,user:norm(user)})){
      let t=map.get(r.id);
      if(!t){t={...Store.fromRow(r),results:[]};map.set(r.id,t);}
      if(r.username!==null)t.results.push({username:r.username,rank:r.rank,score:r.score});
    }
    return [...map.values()];
  }

  // ---------- phần thưởng ----------
  rewards(){return this.q.rewards.all().map(r=>({...r}));}
  getReward(id){const r=this.q.getReward.get(id);return r?{...r}:null;}
  putReward(r){this.q.putReward.run(r);this.touch();}
  deleteReward(id){this.q.delReward.run(id);this.touch();}

  // ---------- sao lưu / phục hồi (định dạng JSON tương thích các bản trước) ----------
  exportStore(){
    const results=new Map();
    for(const r of this.q.allResults.all()){if(!results.has(r.tournament_id))results.set(r.tournament_id,[]);results.get(r.tournament_id).push({username:r.username,rank:r.rank,score:r.score});}
    const tournaments={};
    for(const t of this.listTournaments()){const {resultCount,winner,startDate,...rest}=t;tournaments[t.id]={...rest,results:results.get(t.id)||[]};}
    return {version:3,tournaments,lastSync:this.lastSync,rewards:this.rewards(),display:this.display,preset:this.preset,deleted:this.listDeleted()};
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
    this.q.setSetting.run('lastSync',JSON.stringify(s.lastSync||null));
    this.q.setSetting.run('display',JSON.stringify(s.display||{from:'',to:''}));
    this.q.setSetting.run('preset',JSON.stringify(s.preset||null));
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

module.exports={Store};
