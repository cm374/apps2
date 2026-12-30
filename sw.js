const C="nutrition-v21",FILES=["./","index.html","plan.json","manifest.webmanifest","icon-192.png","icon-512.png","apple-touch-icon.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x.startsWith("nutrition-")&&x!==C&&x!=="nutrition-photos").map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{
 const r=e.request,u=new URL(r.url);if(r.method!=="GET")return;
 if(u.pathname.includes("/crm/"))return;
 if(u.pathname.includes("/gym/"))return;
 if(u.pathname.includes("/hq/"))return;
 if(u.hostname==="images.unsplash.com"){e.respondWith(caches.open("nutrition-photos").then(c=>c.match(r).then(h=>h||fetch(r).then(res=>{c.put(r,res.clone());return res}))));return}
 if(u.origin!==location.origin)return;
 if(r.mode==="navigate"||u.pathname.endsWith(".json")){
  const key=r.mode==="navigate"?"index.html":u.pathname.split("/").pop();
  e.respondWith(fetch(r,{cache:"no-store"}).then(res=>{if(res.ok){const cp=res.clone();caches.open(C).then(c=>c.put(key,cp))}return res}).catch(()=>caches.match(key,{ignoreSearch:true}).then(h=>h||caches.match("./"))));
  return;
 }
 e.respondWith(caches.match(r,{ignoreSearch:true}).then(hit=>{const net=fetch(r).then(res=>{if(res&&(res.ok||res.type==="opaque")){const cp=res.clone();caches.open(C).then(c=>c.put(r,cp))}return res}).catch(()=>hit);return hit||net}));
});
