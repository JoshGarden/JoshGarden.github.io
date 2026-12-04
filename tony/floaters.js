/* Zero-G floaters — config in window.FLOAT_LAYOUT */
(function(){
  const stage = document.getElementById('stage');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Composition (center of each element, as % of the stage) + width in vw — desktop and portrait/mobile.
  const LAYOUT = window.FLOAT_LAYOUT;
  // personality: spin speed (deg/s), wobble, mass
  const FEEL = {
    tazo:{spin:7,mass:1},
    corazon:{spin: 9, mass:1},  espada:{spin:-11,mass:1}, ta:{spin:-8,mass:1}, kmusic:{spin:10,mass:1},
    lego:{spin:2.5, mass:2.6},  heroe:{spin:-2,mass:2.6}, lambo:{spin:3,mass:2.0}
  };

  const bodies = [...document.querySelectorAll('.fl')].filter(el=>LAYOUT.wide[el.dataset.id]).map((el,i)=>({
    el, id:el.dataset.id, x:0,y:0,vx:0,vy:0, a:0, va:0, hx:0,hy:0, r:40, w:0,h:0,
    phase: i*1.7, spin: (FEEL[el.dataset.id]||FEEL.tazo).spin, m: (FEEL[el.dataset.id]||FEEL.tazo).mass, ready:false
  }));

  let W=0,H=0,mode='wide';
  function layout(){
    const rect = stage.getBoundingClientRect();
    W = rect.width; H = rect.height;
    mode = (W/innerHeight < 0.8 || W <= 720) ? 'tall' : 'wide';
    const L = LAYOUT[mode];
    // in tall mode, y% is relative to the viewport height region on top, not the whole long page
    const refH = mode==='tall' ? Math.max(innerHeight, 640) : H;
    bodies.forEach(b=>{
      const c = L[b.id];
      const wpx = c.w/100 * W;
      const ratio = (b.el.naturalHeight||1)/(b.el.naturalWidth||1);
      b.w = wpx; b.h = wpx*ratio;
      b.el.style.width = wpx+'px';
      b.hx = c.x/100*W; b.hy = c.y/100*refH;
      b.baseRot = c.rot;
      b.far=!!c.far; b.el.classList.toggle('far', b.far);
      // collision radius: roughly the visible body
      b.r = Math.min(b.w,b.h)*0.46 + (b.id==='lambo'? b.w*0.08:0);
      if (!b.ready){ b.x=b.hx; b.y=b.hy; b.a=c.rot; b.ready=true; }
    });
  }

  // pointer (mouse or touch) as a moving "asteroid"
  const P = {x:-9999,y:-9999,vx:0,vy:0,active:false,r:46,lt:0};
  function setPointer(cx,cy){
    const r = stage.getBoundingClientRect();
    const x = cx - r.left, y = cy - r.top, t = performance.now();
    if (P.active){
      const dt = Math.max(8, t-P.lt);
      P.vx = P.vx*0.5 + ((x-P.x)/dt*16)*0.5;
      P.vy = P.vy*0.5 + ((y-P.y)/dt*16)*0.5;
    }
    P.x=x; P.y=y; P.lt=t; P.active=true;
  }
  addEventListener('pointermove', e=>setPointer(e.clientX,e.clientY), {passive:true});
  addEventListener('pointerdown', e=>setPointer(e.clientX,e.clientY), {passive:true});
  addEventListener('touchmove', e=>{const t=e.touches[0]; if(t) setPointer(t.clientX,t.clientY);}, {passive:true});
  document.addEventListener('pointerleave', ()=>{P.active=false; P.x=P.y=-9999;});
  addEventListener('touchend', ()=>{P.active=false; P.x=P.y=-9999;});

  // physics constants — tuned for "slow motion in space"
  const SPRING = 0.00045;   // pull back toward home composition
  const DAMP   = 0.992;     // very little drag (space)
  const ANG_DAMP = 0.994;
  const MAXV   = 3.2;       // px per frame cap → slow-mo
  const BOB    = 14;        // px of idle drift

  let last = performance.now(), t0 = last;
  function step(now){
    let dt = Math.min(48, now-last)/16.667; last = now;
    const t = (now - t0)/1000;

    for (const b of bodies){
      // idle drift target: a slow lissajous around home
      const tx = b.hx + Math.sin(t*0.23 + b.phase)*BOB;
      const ty = b.hy + Math.cos(t*0.31 + b.phase*1.3)*BOB*1.2;
      b.vx += (tx-b.x)*SPRING*dt / (b.m*0.6);
      b.vy += (ty-b.y)*SPRING*dt / (b.m*0.6);

      // cursor collision
      if (P.active && !b.far){
        const dx=b.x-P.x, dy=b.y-P.y, d=Math.hypot(dx,dy)||1, min=b.r+P.r;
        if (d<min){
          const nx=dx/d, ny=dy/d, push=(min-d);
          b.x += nx*push*0.35; b.y += ny*push*0.35;
          const pv = Math.max(0, P.vx*nx + P.vy*ny);       // pointer speed toward the body
          const imp = (0.9 + pv*0.55)/b.m;
          b.vx += nx*imp; b.vy += ny*imp;
          // glancing hits make it tumble
          b.va += ((P.vx*-ny + P.vy*nx)*0.35 + (Math.random()-.5)*0.4)/b.m;
        }
      }
    }

    // body-body collisions (elastic-ish)
    for (let i=0;i<bodies.length;i++) for (let j=i+1;j<bodies.length;j++){
      const A=bodies[i], B=bodies[j]; if (A.far||B.far) continue;
      const dx=B.x-A.x, dy=B.y-A.y, d=Math.hypot(dx,dy)||1, min=A.r+B.r;
      if (d<min){
        const nx=dx/d, ny=dy/d, overlap=min-d, tot=A.m+B.m;
        A.x -= nx*overlap*(B.m/tot); A.y -= ny*overlap*(B.m/tot);
        B.x += nx*overlap*(A.m/tot); B.y += ny*overlap*(A.m/tot);
        const rv = (B.vx-A.vx)*nx + (B.vy-A.vy)*ny;
        if (rv<0){
          const e=0.85, jimp = -(1+e)*rv/(1/A.m+1/B.m);
          A.vx -= jimp*nx/A.m; A.vy -= jimp*ny/A.m;
          B.vx += jimp*nx/B.m; B.vy += jimp*ny/B.m;
          const tang = (B.vx-A.vx)*-ny + (B.vy-A.vy)*nx;
          A.va -= tang*0.25/A.m; B.va += tang*0.25/B.m;
        }
      }
    }

    for (const b of bodies){
      b.vx*=Math.pow(DAMP,dt); b.vy*=Math.pow(DAMP,dt);
      const sp=Math.hypot(b.vx,b.vy); if (sp>MAXV){ b.vx*=MAXV/sp; b.vy*=MAXV/sp; }
      b.x += b.vx*dt; b.y += b.vy*dt;

      // soft walls
      const pad = b.r*0.6;
      if (b.x<pad){b.x=pad; b.vx=Math.abs(b.vx)*0.8;}
      if (b.x>W-pad){b.x=W-pad; b.vx=-Math.abs(b.vx)*0.8;}
      if (b.y<pad){b.y=pad; b.vy=Math.abs(b.vy)*0.8;}
      if (b.y>H-pad){b.y=H-pad; b.vy=-Math.abs(b.vy)*0.8;}

      // rotation: constant lazy spin + impulse spin that decays
      b.va = Math.max(-4, Math.min(4, b.va*Math.pow(ANG_DAMP,dt)));
      if (b.m>1.5){
        // characters/car: gentle tumble that eases back toward their pose
        const sway = Math.sin(t*0.4 + b.phase)*6;
        b.a += (b.spin/60 + b.va)*dt + ((b.baseRot + sway) - (b.a % 360)) * 0.002*dt;
      } else {
        b.a += (b.spin/60 + b.va)*dt;   // tazos keep spinning
      }
      b.el.style.transform = `translate3d(${b.x-b.w/2}px,${b.y-b.h/2}px,0) rotate(${b.a}deg)`;
    }
    requestAnimationFrame(step);
  }

  function start(){
    layout();
    if (reduce){ bodies.forEach(b=>b.el.style.transform=`translate3d(${b.hx-b.w/2}px,${b.hy-b.h/2}px,0) rotate(${b.baseRot}deg)`); return; }
    requestAnimationFrame(step);
  }
  let rT; addEventListener('resize', ()=>{ clearTimeout(rT); rT=setTimeout(layout,120); });
  Promise.all(bodies.map(b=>b.el.decode ? b.el.decode().catch(()=>{}) : 0)).then(start);
})();
