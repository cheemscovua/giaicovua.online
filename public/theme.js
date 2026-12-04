// Chế độ sáng/tối dùng chung hệ sinh thái (thuộc tính data-ui giống covua.online). Nạp trong <head> để không nháy màu.
(function(){
  var root=document.documentElement,saved=null;
  try{saved=localStorage.getItem('ui');}catch(e){}
  root.dataset.ui=saved||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
  document.addEventListener('DOMContentLoaded',function(){
    var btn=document.getElementById('ui-theme');
    if(btn)btn.addEventListener('click',function(){
      var next=root.dataset.ui==='dark'?'light':'dark';root.dataset.ui=next;
      try{localStorage.setItem('ui',next);}catch(e){}
    });
    var menu=document.getElementById('nav-toggle'),nav=document.getElementById('nav');
    if(menu&&nav)menu.addEventListener('click',function(){var open=nav.classList.toggle('open');menu.setAttribute('aria-expanded',String(open));});
    // Đánh dấu mục menu đang xem.
    var here=location.pathname+location.hash;
    document.querySelectorAll('#nav a').forEach(function(a){if(a.getAttribute('href')===here||(here==='/'&&a.getAttribute('href')==='/'))a.setAttribute('aria-current','page');});
  });
})();
