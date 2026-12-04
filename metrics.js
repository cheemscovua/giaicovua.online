'use strict';
// Xếp hạng, chuỗi ngày, danh hiệu và hồ sơ kỳ thủ.
const norm=s=>String(s||'').normalize('NFC').toLowerCase().trim();
// Tạo bộ định dạng ngày MỘT lần: tạo Intl.DateTimeFormat ở mỗi lần gọi rất chậm (hàng chục nghìn lần khi xếp hạng).
const fmtVN=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Ho_Chi_Minh',year:'numeric',month:'2-digit',day:'2-digit'});
const dateVN=t=>fmtVN.format(new Date(t));
const badges=[[5,'Tân binh Logic'],[10,'Chiến binh Đồng'],[25,'Chiến binh Bạc'],[50,'Chiến binh Vàng'],[100,'Chiến binh Kim Cương'],[200,'Kiện tướng Đấu Trường'],[500,'Huyền thoại Logic']];

function streak(days){
  const dates=[...new Set(days)].sort();let best=0,current=0,prev=0;
  for(const d of dates){const n=Date.parse(d)/86400000;current=n===prev+1?current+1:1;best=Math.max(best,current);prev=n;}
  return {bestStreak:best,lastStreak:current,lastDay:dates.at(-1)||null};
}
// Ngày giờ VN của giải: dùng start_date đã lưu trong CSDL nếu có.
const dayOf=t=>t.startDate||dateVN(t.startsAt);
const earned=n=>badges.filter(b=>b[0]<=n).map(b=>b[1]);

function rank(ts){
  const map=new Map();
  for(const t of ts){
    const seen=new Set(),day=dayOf(t);
    for(const p of [...t.results].sort((a,b)=>a.rank-b.rank)){
      const k=norm(p.username);
      if(!k||seen.has(k)||!Number.isInteger(p.rank)||p.rank<1||p.rank>20)continue;
      seen.add(k);
      let a=map.get(k);
      if(!a){a={username:p.username,top20:0,top10:0,top3:0,champion:0,days:[]};map.set(k,a);}
      a.top20++;a.top10+=+(p.rank<=10);a.top3+=+(p.rank<=3);a.champion+=+(p.rank===1);a.days.push(day);
    }
  }
  return [...map.values()]
    .sort((a,b)=>b.top20-a.top20||b.champion-a.champion||b.top3-a.top3||b.top10-a.top10||a.username.localeCompare(b.username))
    .map(({days,...p},i)=>{const got=earned(p.top20);return {...p,rank:i+1,...streak(days),badge:got.at(-1)||'Đang tích lũy',badges:got};});
}

function profile(ts,user){
  const key=norm(user),events=[];
  for(const t of ts){
    let best=null;
    for(const r of t.results)if(norm(r.username)===key&&(!best||r.rank<best.rank))best=r;
    if(best)events.push({id:t.id,name:t.name,startsAt:t.startsAt,rank:best.rank,score:best.score,nbPlayers:t.nbPlayers});
  }
  events.sort((a,b)=>new Date(a.startsAt)-new Date(b.startsAt));
  const player=rank(ts).find(p=>norm(p.username)===key)||{username:user,rank:null,top20:0,top10:0,top3:0,champion:0,bestStreak:0,lastStreak:0,badge:'Đang tích lũy',badges:[]};
  const pending=ts.filter(t=>!t.fullResults).length;
  return {player,events,total:events.length,outside:events.filter(e=>e.rank>20).length,pending,
    rate:pending?null:events.length?Math.round(player.top20/events.length*1000)/10:0};
}

module.exports={rank,streak,badges,dateVN,norm,profile};
