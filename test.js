'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const os=require('node:os'),fs=require('node:fs'),path=require('node:path');
const {rank,matches,dateVN,csvCell,scanFilters,scanMatch,dateRange,publicData,cleanSeasons,_useStore}=require('./server');
const {streak,profile}=require('./metrics');
const {Store}=require('./lib/db');

test('ranking counts unique players per tournament and ignores ranks outside top 20',()=>{
  const a=rank([{startsAt:'2026-11-28',results:[{username:'A',rank:1},{username:'a',rank:2},{username:'B',rank:20},{username:'C',rank:21}]},{startsAt:'2026-11-28',results:[{username:'a',rank:20},{username:'B',rank:2}]}]);
  assert.equal(a.length,2);assert.equal(a[0].username,'A');assert.equal(a[0].top20,2);assert.equal(a[0].champion,1);assert.equal(a[1].top20,2);
});
test('filter',()=>{
  const t={status:30,minutes:90,clock:{limit:600,increment:0},createdBy:'thaytoancovua',fullName:'Luyện Tập Hằng Ngày Arena'};
  assert.ok(matches(t));assert.ok(!matches({...t,status:20}));assert.ok(!matches({...t,minutes:60}));
});
test('timezone and csv safety',()=>{assert.equal(dateVN('2026-11-27T18:00:00Z'),'2026-11-28');assert.equal(csvCell('=1'),'"\'=1"');});
test('streak deduplicates same day and breaks on gaps',()=>assert.deepEqual(streak(['2026-11-25','2026-11-25','2026-11-26','2026-11-28']),{bestStreak:2,lastStreak:1,lastDay:'2026-11-28'}));
test('badge thresholds',()=>{
  const ts=Array.from({length:10},(_,i)=>({startsAt:new Date(Date.UTC(2026,10,i+1)),results:[{username:'A',rank:20}]}));
  assert.equal(rank(ts)[0].badge,'Chiến binh Đồng');assert.equal(rank(ts)[0].bestStreak,10);
});
test('ranking uses stored VN start date when present',()=>{
  const r=rank([{startDate:'2026-11-01',startsAt:'2026-01-01',results:[{username:'A',rank:1}]},{startDate:'2026-11-02',startsAt:'2026-01-01',results:[{username:'A',rank:1}]}]);
  assert.equal(r[0].bestStreak,2);
});
test('ranking 1000 tournaments is fast',()=>{
  const ts=Array.from({length:1000},(_,i)=>({startsAt:Date.UTC(2024,0,1)+i*86400000,results:Array.from({length:20},(_,r)=>({username:'u'+((i*7+r*13)%400),rank:r+1}))}));
  const t=performance.now();rank(ts);assert.ok(performance.now()-t<400,'rank() chậm hơn 400 ms');
});
test('custom scan inclusive VN dates and case insensitive name',()=>{
  const f=scanFilters(new URLSearchParams({from:'2026-11-28',to:'2026-11-28',title:'LUYỆN TẬP'}));
  assert.ok(scanMatch({startsAt:'2026-11-27T18:00:00Z',fullName:'Luyện Tập Hằng Ngày'},f));
  assert.ok(!scanMatch({startsAt:'2026-11-28T18:00:00Z',name:'Luyện Tập'},f));
  assert.ok(!scanMatch({startsAt:'2026-11-28T01:00:00Z',name:'Khác'},f));
  assert.ok(scanMatch({startsAt:'2026-11-28',name:'Khác'},{}));
});
test('reject invalid scan dates',()=>{
  assert.throws(()=>scanFilters(new URLSearchParams({from:'2026-02-30'})));
  assert.throws(()=>scanFilters(new URLSearchParams({from:'2026-11-29',to:'2026-11-28'})));
});
test('profile includes outside top 20 without changing ranking',()=>{
  const ts=[{id:'a',startsAt:'2026-11-27',fullResults:true,results:[{username:'A',rank:21},{username:'B',rank:1}]},{id:'b',startsAt:'2026-11-28',fullResults:true,results:[{username:'a',rank:10},{username:'C',rank:40}]}];
  const p=profile(ts,'A');
  assert.equal(p.total,2);assert.equal(p.outside,1);assert.equal(p.rate,50);assert.equal(p.player.top20,1);
  assert.equal(profile(ts,'C').player.rank,null);assert.equal(profile(ts,'C').total,1);
  assert.equal(profile([...ts,{startsAt:'2026-11-29',results:[]}],'A').rate,null);
});
test('season validation',()=>{
  const s=cleanSeasons([{name:' HK1 ',from:'2026-09-01',to:'2026-12-31',published:true,isDefault:true},{name:'HK2',from:'2027-01-01',published:true,isDefault:true},{name:'Nháp',to:'2026-01-01',isDefault:true}]);
  assert.equal(s[0].name,'HK1');assert.equal(s[0].isDefault,true);assert.equal(s[1].isDefault,false);assert.equal(s[2].published,false);assert.equal(s[2].isDefault,false);
  assert.equal(new Set(s.map(x=>x.id)).size,3);
  assert.throws(()=>cleanSeasons([{name:'x'}]));assert.throws(()=>cleanSeasons([{name:'',from:'2026-01-01'}]));assert.throws(()=>cleanSeasons([{name:'x',from:'2026-02-01',to:'2026-01-01'}]));
});

function tempStore(){const d=fs.mkdtempSync(path.join(os.tmpdir(),'arena-'));const s=new Store(d);return {s,done:()=>{s.close();fs.rmSync(d,{recursive:true,force:true});}};}
const mk=(id,startsAt,excluded=false,results=[{username:'A',rank:1},{username:'B',rank:25}])=>({id,name:'Giải '+id,startsAt,excluded,fullResults:true,daily:true,results});
const fiveTournaments=()=>Object.fromEntries([mk('aaaaaaaa','2026-09-21T10:00:00Z'),mk('bbbbbbbb','2026-09-22T10:00:00Z'),mk('cccccccc','2026-11-28T10:00:00Z'),mk('dddddddd','2026-11-29T10:00:00Z'),mk('eeeeeeee','2026-10-01T10:00:00Z',true)].map(t=>[t.id,t]));

test('old display window becomes a published season and limits the public view',()=>{
  const {s,done}=tempStore();
  try{
    _useStore(s);
    s.importStore({tournaments:fiveTournaments(),display:{from:'2026-09-22',to:'2026-11-28'}});
    assert.equal(s.showAll,false);assert.equal(s.seasons.length,1);assert.equal(s.defaultSeason().from,'2026-09-22');
    const data=(f,t)=>JSON.parse(publicData(f,t).body);
    const ids=(f,t)=>data(f,t).tournaments.map(t=>t.id).sort();
    assert.deepEqual(ids(),['bbbbbbbb','cccccccc']);
    assert.deepEqual(ids('2026-01-01','2026-10-01'),['bbbbbbbb']);
    assert.deepEqual(ids('2026-11-01'),['cccccccc']);
    // Dữ liệu gọn: chỉ người vô địch, không gửi Top 20 của từng giải.
    const t0=data().tournaments[0];assert.equal(t0.winner,'A');assert.equal(t0.results,undefined);
    assert.equal(data().ranking[0].badges,undefined);
    s.setSeasons(s.seasons,true);assert.equal(ids().length,4);
    s.setSeasons([{id:'x',name:'Tháng 9',from:'2026-09-01',to:'2026-09-30',published:false}],false);assert.equal(ids().length,0);
    assert.equal(s.publicTournaments('2026-09-01','2026-09-30',{all:true}).length,2);
    assert.throws(()=>dateRange('2026-11-29','2026-11-28'));
  }finally{done();}
});
test('public data is gzipped with a stable etag and cache is held during sync',()=>{
  const {s,done}=tempStore();
  try{
    _useStore(s);s.importStore({tournaments:fiveTournaments()});
    const a=publicData(),b=publicData();assert.equal(a,b);assert.ok(a.etag.startsWith('W/"'));
    s.pause();s.setNote('aaaaaaaa','x');assert.equal(publicData(),a,'không xóa bộ đệm khi đang đồng bộ');
    s.resume();assert.notEqual(publicData(),a);
  }finally{done();}
});
test('store round trip, delete blacklist, undo delete, legacy migration',()=>{
  const {s,done}=tempStore();
  try{
    const src={tournaments:{aaaaaaaa:mk('aaaaaaaa',1790859600000),bbbbbbbb:mk('bbbbbbbb',1790946000000)},rewards:[{id:'r1',username:'A',type:'cup',status:'awarded',title:'Cúp',date:'2026-11-28'}],preset:{from:'2026-09-22',to:'2026-11-28',label:'',isDefault:true}};
    s.importStore(src);
    const out=s.exportStore();
    assert.equal(Object.keys(out.tournaments).length,2);assert.equal(out.tournaments.aaaaaaaa.results.length,2);assert.equal(out.rewards[0].title,'Cúp');
    assert.equal(out.seasons[0].isDefault,true);assert.equal(out.showAll,true);
    const snaps=s.deleteTournaments(['aaaaaaaa']);
    assert.equal(s.count(),1);assert.ok(s.deletedIds().has('aaaaaaaa'));assert.equal(s.exportStore().deleted.length,1);
    s.restoreTournaments(snaps);assert.equal(s.count(),2);assert.equal(s.deletedIds().size,0);assert.equal(s.tournamentDetail('aaaaaaaa').results.length,2);
    s.deleteTournaments(['aaaaaaaa']);s.undelete(['aaaaaaaa']);assert.equal(s.deletedIds().size,0);
    s.setExcluded(['bbbbbbbb'],true);assert.equal(s.getTournament('bbbbbbbb').reviewed,true);
  }finally{done();}
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'arena-legacy-'));
  try{
    const {DatabaseSync}=require('node:sqlite');
    const old=new DatabaseSync(path.join(d,'arena.sqlite'));
    old.exec('CREATE TABLE tournaments(id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    old.prepare('INSERT INTO tournaments VALUES (?,?)').run('aaaaaaaa',JSON.stringify(mk('aaaaaaaa',1790859600000)));
    old.prepare('INSERT INTO meta VALUES (?,?)').run('display',JSON.stringify({from:'2026-09-01',to:''}));
    old.close();
    const s2=new Store(d);assert.equal(s2.count(),1);assert.equal(s2.seasons[0].from,'2026-09-01');assert.equal(s2.showAll,false);s2.close();
    const s3=new Store(d);assert.equal(s3.count(),1);s3.close();
  }finally{fs.rmSync(d,{recursive:true,force:true});}
});
test('V3 database gains reviewed column and seasons on upgrade',()=>{
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'arena-v3-'));
  try{
    const {DatabaseSync}=require('node:sqlite');
    const old=new DatabaseSync(path.join(d,'arena.sqlite'));
    old.exec(`CREATE TABLE tournament(id TEXT PRIMARY KEY,name TEXT NOT NULL,starts_at INTEGER NOT NULL,start_date TEXT NOT NULL,nb_players INTEGER,is_excluded INTEGER NOT NULL DEFAULT 0,is_daily INTEGER NOT NULL DEFAULT 0,full_results INTEGER NOT NULL DEFAULT 0,creator TEXT,minutes INTEGER,clock_limit INTEGER,clock_increment INTEGER,note TEXT,updated_at TEXT NOT NULL);
      CREATE TABLE setting(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO tournament(id,name,starts_at,start_date,is_daily,updated_at) VALUES ('aaaaaaaa','X',1790859600000,'2026-10-01',0,'x');
      INSERT INTO setting VALUES ('preset','{"from":"2026-09-01","to":"2026-10-31","label":"HK1","isDefault":true}');`);
    old.close();
    const s=new Store(d);
    try{assert.equal(s.getTournament('aaaaaaaa').reviewed,true);assert.equal(s.defaultSeason().name,'HK1');assert.equal(s.showAll,true);}finally{s.close();}
  }finally{fs.rmSync(d,{recursive:true,force:true});}
});
