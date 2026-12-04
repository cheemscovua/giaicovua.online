'use strict';
// Hồ sơ kỳ thủ: thống kê, danh hiệu, phần thưởng, biểu đồ, lịch sử và ảnh vinh danh.
const $=id=>document.getElementById(id);
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
const icon=name=>{const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('class','ui-icon');s.setAttribute('aria-hidden','true');const u=document.createElementNS('http://www.w3.org/2000/svg','use');u.setAttribute('href','/icons.svg#'+name);s.append(u);return s;};
const username=new URLSearchParams(location.search).get('user')||'';
const levels=[[5,'Tân binh Logic'],[10,'Chiến binh Đồng'],[25,'Chiến binh Bạc'],[50,'Chiến binh Vàng'],[100,'Chiến binh Kim Cương'],[200,'Kiện tướng Đấu Trường'],[500,'Huyền thoại Logic']];
const date=t=>new Date(t).toLocaleDateString('vi-VN',{timeZone:'Asia/Ho_Chi_Minh'});
const css=name=>getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const PAGE=30;

// Ảnh vinh danh 1080×1080 theo bộ màu hệ sinh thái.
function poster(p){
  const c=document.createElement('canvas');c.width=c.height=1080;const x=c.getContext('2d');
  const g=x.createLinearGradient(0,0,0,1080);g.addColorStop(0,'#1d1b16');g.addColorStop(1,'#1f4d3a');
  x.fillStyle=g;x.fillRect(0,0,1080,1080);
  x.strokeStyle='#c99a2e';x.lineWidth=4;x.strokeRect(38,38,1004,1004);x.lineWidth=1.5;x.strokeRect(54,54,972,972);
  x.textAlign='center';
  const txt=(t,y,size,color='#fffdf8',font='bold',family='Georgia, serif')=>{x.fillStyle=color;x.font=`${font} ${size}px ${family}`;x.fillText(t,540,y,930);};
  txt('GIẢI CỜ VUA.ONLINE',140,36,'#c99a2e','800','Arial, sans-serif');
  txt('VINH DANH KỲ THỦ',245,58);
  txt(p.username,365,76,'#e8c766');
  txt(String(p.top20),580,180);
  txt('LẦN LỌT TOP 20',650,40,'#efe7d6','600','Arial, sans-serif');
  txt(p.badge,740,46,'#e8c766');
  txt(`Hạng ${p.rank}  •  ${p.champion} lần vô địch  •  Chuỗi kỷ lục ${p.bestStreak} ngày`,830,32,'#efe7d6','500','Arial, sans-serif');
  txt('CLB Cờ Vua Logic · Đấu trường hằng ngày trên Lichess',975,28,'#bdb39c','500','Arial, sans-serif');
  c.toBlob(b=>{if(!b)return;const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='vinh-danh-'+p.username+'.png';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);},'image/png');
}

function chart(events){
  const c=$('chart'),x=c.getContext('2d'),w=c.width,h=c.height,n=events.length,L=60,R=20,T=20,B=50;
  x.clearRect(0,0,w,h);x.font='20px system-ui, sans-serif';x.lineWidth=1;
  for(let i=0;i<=4;i++){
    const y=T+(h-T-B)*i/4;x.strokeStyle=css('--line');x.beginPath();x.moveTo(L,y);x.lineTo(w-R,y);x.stroke();
    x.fillStyle=css('--muted');x.textAlign='right';x.fillText(Math.round(n*(1-i/4)),L-10,y+7);
  }
  if(!n){x.textAlign='center';x.fillText('Chưa có lượt Top 20',w/2,h/2);return;}
  const px=i=>L+(w-L-R)*(i+1)/n,py=i=>h-B-(h-T-B)*(i+1)/n;
  // Vùng tô dưới đường.
  x.beginPath();x.moveTo(L,h-B);events.forEach((_,i)=>x.lineTo(px(i),py(i)));x.lineTo(px(n-1),h-B);x.closePath();
  x.fillStyle=css('--gold-soft');x.fill();
  x.beginPath();x.moveTo(L,h-B);events.forEach((_,i)=>x.lineTo(px(i),py(i)));x.strokeStyle=css('--primary');x.lineWidth=4;x.stroke();
  x.fillStyle=css('--muted');x.textAlign='left';x.fillText(date(events[0].startsAt),L,h-14);x.textAlign='right';x.fillText(date(events.at(-1).startsAt),w-R,h-14);
}

(async()=>{
  try{
    if(!username)throw Error('Chưa nhập tài khoản Lichess.');
    const r=await fetch('/api/profile?user='+encodeURIComponent(username));
    if(!r.ok)throw Error((await r.json().catch(()=>({}))).error||'Không tải được dữ liệu');
    const d=await r.json(),p=d.player;
    document.title=p.username+' · Hồ sơ kỳ thủ · GIẢI CỜ VUA.ONLINE';
    const notes=[];
    if(!d.total)notes.push('Chưa tìm thấy kết quả của tài khoản trong các giải đã công khai.');
    if(d.pending)notes.push('Còn '+d.pending+' giải chỉ có Top 20; cần đồng bộ bổ sung để thống kê đầy đủ.');
    $('status').textContent=notes.join(' ');
    $('name').textContent=p.username;
    $('subtitle').textContent=(p.rank?'Hạng '+p.rank+' bảng tích lũy':'Chưa vào bảng Top 20')+' · '+p.badge;
    $('lichess').href='https://lichess.org/@/'+encodeURIComponent(p.username);

    for(const [label,v] of [['Giải tham gia',d.total],['Top 20',p.top20],['Top 10',p.top10],['Top 3',p.top3],['Vô địch',p.champion],['Tỷ lệ Top 20',d.rate===null?'—':d.rate+'%'],['Chuỗi gần nhất',p.lastStreak+' ngày'],['Chuỗi kỷ lục',p.bestStreak+' ngày']]){
      const card=el('div');card.append(el('b',v),el('span',label));$('stats').append(card);
    }

    for(const [n,label] of levels){const got=p.top20>=n,b=el('span',null,got?'earned':'');b.append(icon(got?'i-medal':'i-star'),label+' · '+n);$('badges').append(b);}
    const next=levels.find(l=>l[0]>p.top20),prev=[...levels].reverse().find(l=>l[0]<=p.top20)?.[0]||0;
    $('progress').style.width=next?Math.round((p.top20-prev)/(next[0]-prev)*100)+'%':'100%';
    $('next').textContent=next?`Cần thêm ${next[0]-p.top20} lượt Top 20 để đạt ${next[1]}.`:'Đã đạt danh hiệu cao nhất.';

    const kind={cup:['i-trophy','Cúp'],medal:['i-medal','Huy chương'],gift:['i-gift','Quà tặng']};
    for(const rw of d.rewards){const row=el('div');row.append(icon((kind[rw.type]||kind.gift)[0]),el('span',rw.title),el('small',' · '+rw.date.split('-').reverse().join('/')));$('rewards').append(row);}
    if(!d.rewards.length)$('rewards').append(el('p','Chưa có phần thưởng được ghi nhận.','muted'));

    const events=d.events,top=events.filter(t=>t.rank<=20);
    chart(top);new MutationObserver(()=>chart(top)).observe(document.documentElement,{attributes:true,attributeFilter:['data-ui']});

    let shown=PAGE;
    function render(){
      const mode=$('event-filter').value,rows=[...events].reverse().filter(t=>mode==='all'||(mode==='top'?t.rank<=20:t.rank>20));
      const frag=document.createDocumentFragment();
      for(const t of rows.slice(0,shown)){
        const li=el('li'),left=el('div'),a=el('a',t.name);
        a.href='https://lichess.org/tournament/'+encodeURIComponent(t.id);a.target='_blank';a.rel='noopener';
        left.append(a,el('small',date(t.startsAt)+(t.score!=null?' · '+t.score+' điểm':'')));
        const pill=el('span','Hạng '+t.rank+(t.nbPlayers?' / '+t.nbPlayers:''),'pill rank-pill '+(t.rank===1?'':t.rank<=20?'ok':'soft'));
        li.append(left,pill);frag.append(li);
      }
      if(!rows.length)frag.append(el('li','Không có kết quả phù hợp.','empty'));
      $('events').replaceChildren(frag);
      $('events-count').textContent=rows.length?`Hiển thị ${Math.min(shown,rows.length)}/${rows.length} giải`:'';
      $('events-more').hidden=shown>=rows.length;
    }
    $('event-filter').onchange=()=>{shown=PAGE;render();};
    $('events-more').onclick=()=>{shown+=PAGE;render();};
    render();
    $('poster').disabled=!p.rank;$('poster').onclick=()=>poster(p);
  }catch(e){$('status').textContent=e.message;}
})();
