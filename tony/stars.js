/* Subtle twinkling starfield behind everything (fades out toward the planet) */
(function(){
  const stage = document.getElementById('stage'); if (!stage) return;
  const cv = document.createElement('canvas');
  cv.className = 'stars'; cv.setAttribute('aria-hidden','true');
  stage.insertBefore(cv, stage.firstChild);
  const ctx = cv.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W=0,H=0,dpr=1,stars=[];

  function build(){
    dpr = Math.min(2, devicePixelRatio||1);
    W = stage.clientWidth; H = stage.clientHeight;
    cv.width = W*dpr; cv.height = H*dpr; cv.style.width=W+'px'; cv.style.height=H+'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const n = Math.round(Math.min(260, W*H/7000));
    stars = Array.from({length:n},()=>{
      const r = Math.random();
      return {
        x: Math.random()*W, y: Math.random()*H*0.82,
        s: r<0.86 ? 0.4+Math.random()*0.7 : 1.1+Math.random()*0.8,   // a few bigger ones
        base: 0.15+Math.random()*0.35,
        amp: 0.25+Math.random()*0.5,
        sp: 0.25+Math.random()*1.1, ph: Math.random()*6.28,
        c: Math.random()<0.18 ? '255,90,90' : (Math.random()<0.3 ? '244,235,221' : '255,255,255')
      };
    });
  }
  function draw(t){
    ctx.clearRect(0,0,W,H);
    const fadeStart = H*0.55, fadeEnd = H*0.8;
    for (const s of stars){
      let a = s.base + s.amp*(0.5+0.5*Math.sin(t*s.sp + s.ph));
      a = Math.pow(a, 1.6);                                   // more time "off", short flashes
      if (s.y > fadeStart) a *= Math.max(0, 1-(s.y-fadeStart)/(fadeEnd-fadeStart));
      if (a < 0.02) continue;
      ctx.fillStyle = `rgba(${s.c},${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(s.x, s.y, s.s, 0, 6.283); ctx.fill();
      if (s.s > 1.1 && a > 0.5){                              // tiny glint on the bright ones
        ctx.fillStyle = `rgba(${s.c},${(a*0.12).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.s*3.2, 0, 6.283); ctx.fill();
      }
    }
  }
  function loop(now){ draw(now/1000); requestAnimationFrame(loop); }
  build();
  if (reduce) draw(0); else requestAnimationFrame(loop);
  let rt; addEventListener('resize',()=>{clearTimeout(rt); rt=setTimeout(()=>{build(); if(reduce) draw(0);},150);});
})();
