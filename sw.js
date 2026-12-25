// 讓糰糰日記沒有網路也能打開。日記內容不經過這裡，只存在手機的 IndexedDB。
const CACHE='tuantuan-v37',FONTS='tuantuan-fonts',TUNES='tuantuan-music-2',PAGE='./index.html';
const CORE=['./','./index.html','./manifest.webmanifest','./apple-touch-icon.png','./icon-192.png','./icon-512.png','./launch-light.png','./launch-dark.png','./img/back.webp','./img/blue.webp','./img/flap-a.webp','./img/flap-b.webp','./img/flap-c.webp','./img/flapin.webp','./img/front-a.webp','./img/front-b.webp','./img/front-c.webp','./img/seal.webp','./img/tree.webp','./img/leather.webp','./img/suede.webp'];
let changed=null; // 最近一次打開時，背景抓到的版本是不是比存的新
self.addEventListener('message',e=>{if(e.data==='is-there-new'&&changed)e.waitUntil(changed.then(c=>{if(c)e.source.postMessage('new-version')}))});
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE&&k!==FONTS&&k!==TUNES).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
// 回信時間到了的通知，由 notify/send.mjs 傳來
self.addEventListener('push',e=>{
  let n={};try{n=e.data.json().notification}catch{}
  e.waitUntil(self.registration.showNotification(n.title||'可以收回信了',{body:n.body||'你寄給小樹洞的信，回信時間到了。',icon:'./icon-192.png',tag:'tree'}));
});
self.addEventListener('notificationclick',e=>{
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l=>{
    if(!l.length)return self.clients.openWindow('./#tree');
    l[0].postMessage('open-tree');return l[0].focus();
  }));
});
self.addEventListener('fetch',e=>{
  const r=e.request;if(r.method!=='GET')return;
  const u=new URL(r.url);
  if(r.mode==='navigate'&&u.origin===location.origin){
    // 打開 App：先用手機裡存好的，不用等網路；同時在背景抓最新版，頁面問起時再告訴它有沒有變
    e.respondWith(caches.open(CACHE).then(async c=>{
      const hit=await c.match(PAGE),old=hit?hit.clone().text():null;
      const net=fetch(PAGE,{cache:'no-cache'}).then(async res=>{
        if(res.ok){
          const copy=res.clone(),now=res.clone().text();
          await c.put(PAGE,copy);
          return[res,!!old&&await old!==await now];
        }
        return[res,false];
      });
      if(hit){changed=net.then(x=>x[1],()=>false);e.waitUntil(changed);return hit}
      return(await net)[0];
    }));
  }else if(u.origin===location.origin&&u.pathname.includes('/music/')){
    // 小樹洞的背景音樂：放過一次就存起來。iPhone 會一段一段要，所以存整首、照它要的範圍切給它。換音檔時要換檔名
    e.respondWith(caches.open(TUNES).then(async c=>{
      const hit=await c.match(u.href);
      if(!hit){e.waitUntil(fetch(u.href).then(res=>res.status===200?c.put(u.href,res):0).catch(()=>{}));return fetch(r)}
      const m=/^bytes=(\d*)-(\d*)$/.exec(r.headers.get('range')||'');if(!m||!m[1]&&!m[2])return hit;
      const b=await hit.blob(),n=b.size,s=m[1]?+m[1]:Math.max(0,n-m[2]),t=m[1]&&m[2]?Math.min(+m[2],n-1):n-1;
      if(s>t)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${n}`}});
      return new Response(b.slice(s,t+1),{status:206,headers:{'Content-Type':'audio/mpeg','Accept-Ranges':'bytes','Content-Length':String(t-s+1),'Content-Range':`bytes ${s}-${t}/${n}`}});
    }));
  }else if(u.origin===location.origin&&u.pathname.includes('/img/')){
    // 圖片：手機裡有就直接用，不等網路。換圖時記得把 CACHE 的號碼加一
    e.respondWith(caches.open(CACHE).then(c=>c.match(r).then(m=>m||fetch(r).then(res=>{if(res.ok)c.put(r,res.clone());return res}))));
  }else if(u.origin===location.origin){
    // 自己的檔案：先拿最新的，沒網路就用存好的
    e.respondWith(fetch(r).then(res=>{const c=res.clone();caches.open(CACHE).then(x=>x.put(r,c));return res}).catch(()=>caches.match(r).then(m=>m||caches.match('./index.html'))));
  }else if(/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)){
    // 字型：存一次就一直用
    e.respondWith(caches.match(r).then(m=>m||fetch(r).then(res=>{const c=res.clone();caches.open(FONTS).then(x=>x.put(r,c));return res})));
  }
});
