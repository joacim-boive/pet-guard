const version=12;
const shell='pet-guard-v'+version;
const assets=['/','/app.js','/style.css','/manifest.webmanifest','/icon.svg','/icon-180.png','/icon-192.png','/icon-512.png','/maskable.png'];
const titles={cat:'Cat on the bench',hand:'Hand detected',test:'Test notification',outage:'Monitoring unavailable'};
// Only an opaque event ID goes into the link. Permission and key stay in IndexedDB.
function alertURL(id){
  const url=new URL('/',self.location.origin);
  url.searchParams.set('alert',id);
  return url.href;
}

self.addEventListener('install',event=>event.waitUntil((async()=>{
  const cache=await caches.open(shell);
  await cache.addAll(assets.map(url=>new Request(url,{cache:'reload'})));
  await self.skipWaiting();
})()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const previous=(await caches.keys()).filter(name=>name.startsWith('pet-guard-')&&name!==shell);
  if(previous.some(name=>/^pet-guard-v\d+$/.test(name))){
    // A local history entry only. Bypass push delivery and badge writes entirely.
    const background=!(await windows()).some(client=>client.visibilityState==='visible');
    await transaction({id:'update-v'+version,kind:'update',version,background,time:Date.now(),read:true})
      .catch(()=>{}); // Unavailable inbox storage must not block activation.
  }
  for(const name of previous)await caches.delete(name);
  await self.clients.claim();
  // The original shell predates controllerchange handling. Upgrade open v1 windows once.
  if(previous.includes('pet-guard-v1')){
    // Navigation waits on activation, so activation cannot await navigation.
    for(const client of await windows())void client.navigate(client.url).catch(()=>{});
  }
})()));
self.addEventListener('fetch',event=>{
  const url=new URL(event.request.url);
  if(event.request.method!=='GET'||url.origin!==self.location.origin||!assets.includes(url.pathname))return;
  // Only public application files can enter the offline cache.
  event.respondWith(caches.open(shell).then(async cache=>(await cache.match(url.pathname))||fetch(event.request)));
});

function transaction(add,mark,openId,ack){
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('pet-guard',1);
    open.onupgradeneeded=()=>open.result.createObjectStore('alerts',{keyPath:'id'});
    open.onerror=()=>reject(open.error);
    open.onsuccess=()=>{
      const db=open.result,tx=db.transaction('alerts','readwrite');
      const store=tx.objectStore('alerts'),query=store.getAll();
      let rows,fresh=false;
      query.onsuccess=()=>{
        const cutoff=Date.now()-48*3600000;
        rows=[];
        for(const row of query.result){
          if(row.time<cutoff){store.delete(row.id);continue;}
          let changed=false;
          if(mark==='all'||mark===row.id){row.read=true;changed=true;}
          // A notification tap can start a new window before its script is
          // listening. Keep that selection until a visible app acknowledges it.
          if(openId&&row.id===openId&&row.photo){row.opened=Date.now();changed=true;}
          else if(row.opened&&(openId||ack===row.opened||Date.now()-row.opened>120000)){
            delete row.opened;
            changed=true;
          }
          if(changed)store.put(row);
          rows.push(row);
        }
        if(add&&add.time>=cutoff&&!rows.some(row=>row.id===add.id)){
          fresh=true;
          store.add(add);
          rows.push(add);
        }
        rows.sort((a,b)=>b.time-a.time);
      };
      tx.oncomplete=()=>{db.close();resolve({rows,fresh});};
      tx.onabort=()=>{db.close();reject(tx.error);};
    };
  });
}
async function windows(){
  return self.clients.matchAll({type:'window',includeUncontrolled:true});
}
async function update({add,mark,port,open,ack}){
  let result;
  try {result=await transaction(add,mark,open,ack);}
  catch{
    port?.postMessage({version,error:'Allow website storage to use the inbox.'});
    // A visible alert is still useful if device storage was evicted or full.
    if(add)await self.registration.showNotification(titles[add.kind],{body:'Pet Guard',tag:add.id});
    return;
  }
  const {rows,fresh}=result;
  const count=rows.filter(row=>!row.read).length;
  if(fresh){
    const stamp=new Date(add.time).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'});
    await self.registration.showNotification(titles[add.kind],{
      body:(add.kind==='outage'?'No live video. Pet Guard is reconnecting.':add.photo?(add.kind==='test'||add.video===false?'Tap to view photo':'Tap for photo and video'):add.kind==='test'?'Pet Guard is connected':'Kitchen bench')+' · '+stamp,
      timestamp:add.time,icon:'/icon-192.png',tag:add.id,data:{id:add.id},
      ...(add.photo?{navigate:alertURL(add.id)}:{})
    });
  }
  if(mark&&self.registration.getNotifications){
    const active=await self.registration.getNotifications().catch(()=>[]);
    for(const n of active)if(mark==='all'||n.data?.id===mark)n.close();
  }
  try{
    if(count)await navigator.setAppBadge?.(count);
    else await navigator.clearAppBadge?.();
  }catch{/* The inbox also shows the exact count on devices without icon badges. */}
  const message={type:'inbox',version,rows,count};
  if(port)port.postMessage(message);
  if(mark||add)for(const client of await windows())client.postMessage(message);
}
// Serialize badge writes as well as storage transactions when notifications overlap.
let pending=Promise.resolve();
function queue(options){
  pending=pending.catch(()=>{}).then(()=>update(options));
  return pending;
}
self.addEventListener('message',event=>{
  if(event.data?.type!=='inbox'||!event.ports[0])return;
  event.waitUntil(queue({mark:event.data.mark,ack:event.data.ack,port:event.ports[0]}));
});
self.addEventListener('push',event=>{
  const {id,kind,time,photo,video}=event.data.json();
  if(!Object.hasOwn(titles,kind)||typeof id!=='string'||!Number.isFinite(time))return;
  // Show the alert first. Keep the network check outside the inbox queue so
  // a slow or offline update never holds up a second notification.
  event.waitUntil(queue({add:{id,kind,time,photo,video,read:false}}).then(async()=>{
    try{await self.registration.update();}
    catch{/* Keep the installed version and retry on the next push or app check. */}
  }));
});
self.addEventListener('notificationclick',event=>{
  // Browsers with native notification navigation can skip this event.
  const id=event.notification.data?.id||event.notification.tag;
  event.notification.close();
  event.waitUntil((async()=>{
    const saved=queue({mark:id,open:id});
    const [client]=await windows();
    const url=id?alertURL(id):self.location.origin+'/';
    const reveal=async()=>{
      if(!client)return self.clients.openWindow(url);
      // When a suspended Home Screen app wakes, the push worker may be
      // running in another process. A URL survives a lost postMessage.
      if(client.visibilityState!=='visible'&&client.navigate){
        try{
          const target=await client.navigate(url);
          if(target)return await target.focus();
        }catch{/* Fall back to the stored selection. */}
      }
      return client.focus().catch(()=>self.clients.openWindow(url));
    };
    await Promise.allSettled([reveal(),saved]);
  })());
});
