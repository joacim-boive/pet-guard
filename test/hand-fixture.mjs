// Synthetic Vision landmarks, in image pixels relative to the centre of a palm.
export function handFixture({x=.5,y=.5,scale=1,angle=0,mirror=false,shape='spread',aspect=16/9}={}) {
  const joints=[[0,53],[-29,40],[-50,24],[-71,9],[-91,-5]];
  const roots=[[-33,-36],[-11,-43],[12,-40],[34,-30]];
  const tips=[[-64,-105],[-21,-123],[24,-115],[67,-80]];
  for (const [i,[u,v]] of roots.entries()) {
    const [tx,ty]=tips[i];
    joints.push([u,v]);
    if (shape==='fist' || (shape==='curled' && i===2)) {
      joints.push([u,v-24],[u+2,v-5],[u+3,v+16]);
    } else {
      for (const t of [.45,.76,1]) joints.push([shape==='together'?u:u+(tx-u)*t,v+(ty-v)*t]);
    }
  }
  const pose=joints.map(([u,v])=>{
    if (mirror) u=-u;
    return [x+scale*(u*Math.cos(angle)-v*Math.sin(angle))/(540*aspect),
      y+scale*(u*Math.sin(angle)+v*Math.cos(angle))/540,.95];
  });
  const xs=pose.map(p=>p[0]),ys=pose.map(p=>p[1]);
  return {x:Math.min(...xs),y:Math.min(...ys),w:Math.max(...xs)-Math.min(...xs),
    h:Math.max(...ys)-Math.min(...ys),hand:true,confidence:.95,pose,aspect};
}
