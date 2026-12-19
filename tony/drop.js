// El reloj del servidor manda. El fin del contador por sí solo nunca habilita una compra.
(() => {
  const byId = id => document.getElementById(id);
  const box = byId('countdown'), fecha = byId('cdFecha'), titulo = byId('cdKicker');
  const lista = byId('lista'), enlace = byId('comprar'), explorar = byId('explorar');
  const destino = API ? 'https://tonyaguirre.com.mx/merch' : '/merch';
  const cifras = Array.from(box.querySelectorAll('.cd-num'));
  const cdmx = (ms, idioma, opciones) => new Intl.DateTimeFormat(idioma, {
    ...opciones, timeZone: 'America/Mexico_City',
  }).format(new Date(ms));
  let timer, pendiente = false, desde = 0, quedan = 0, abierta = false;
  function pintar() {
    const segundos = Math.ceil((quedan - (performance.now() - desde)) / 1000);
    if (segundos <= 0) return consultar();
    const valores = { d: Math.floor(segundos/86400), h: Math.floor(segundos/3600)%24,
      m: Math.floor(segundos/60)%60, s: segundos%60 };
    for (const el of cifras) el.textContent = String(valores[el.dataset.k]).padStart(2, '0');
    timer = setTimeout(pintar, 1000);
  }
  function esperar(mensaje) {
    box.hidden = true;
    fecha.textContent = mensaje;
    timer = setTimeout(consultar, 30000);
  }
  async function consultar() {
    if (pendiente || document.hidden) return;
    pendiente = true;
    clearTimeout(timer);
    try {
      const r = await fetch(API + '/api/config', { cache:'no-store', headers:{Accept:'application/json'}, signal:window.AbortSignal?.timeout?.(9000) });
      if (!r.ok) throw Error();
      const c = await r.json();
      const objetivo = Date.parse(c.drop), ahora = Date.parse(c.ahora);
      const abierto = c.merch === 'abierta' && ahora >= objetivo;
      abierta = abierto && c.venta === true;
      const soloCatalogo = abierto && c.venta === false && explorar;
      if (abierto && c.soldout === true) {
        abierta = false;
        if (explorar) { explorar.hidden = true; explorar.removeAttribute('href'); }
        enlace.hidden = true;
        enlace.removeAttribute('href');
        lista.hidden = false;
        box.hidden = true;
        titulo.textContent = 'Sold out';
        titulo.style.cssText = 'font-family:"Rubik Beastly","Bungee",sans-serif;font-size:clamp(52px,6vw,96px);color:#e3141b;letter-spacing:.02em;line-height:1;text-transform:uppercase;text-shadow:0 0 24px rgba(227,20,27,.65),0 3px 0 rgba(90,0,0,.7);margin:.1em 0 .15em';
        fecha.textContent = 'Gracias. El drop se agotó. Déjanos tu correo para el próximo.';
        timer = setTimeout(consultar, 60000);
        return;
      }
      if (explorar) {
        explorar.hidden = !soloCatalogo;
        if (soloCatalogo) explorar.href = destino;
        else explorar.removeAttribute('href');
      }
      enlace.hidden = !abierta;
      lista.hidden = abierta;
      titulo.textContent = abierta ? 'Drop disponible' : 'Próximo drop';
      if (abierta) {
        box.hidden = true;
        fecha.textContent = '';
        enlace.href = destino;
        return;
      }
      enlace.removeAttribute('href');
      if (!Number.isFinite(objetivo) || !Number.isFinite(ahora)) return esperar('Fecha por anunciar');
      quedan = objetivo - ahora;
      desde = performance.now();
      if (soloCatalogo) {
        titulo.textContent = 'Catálogo abierto';
        return esperar('Elige tus playeras mientras activamos los pagos. Agregarlas al carrito no las aparta.');
      }
      if (quedan <= 0) return esperar('La tienda aún no abre. Vuelve en unos minutos.');
      fecha.textContent = cdmx(objetivo,'es-MX',{weekday:'long',day:'numeric',month:'long'}).replace(',', '') + ' · '
        + cdmx(objetivo,'en-US',{hour:'numeric',minute:'2-digit'}).replace(/\s/g, ' ') + ' · hora CDMX';
      box.hidden = false;
      pintar();
    } catch {
      abierta = false;
      if (explorar) { explorar.hidden = true; explorar.removeAttribute('href'); }
      enlace.hidden = true;
      enlace.removeAttribute('href');
      lista.hidden = false;
      titulo.textContent = 'Próximo drop';
      esperar('Vuelve en unos momentos');
    } finally {
      pendiente = false;
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else consultar();
  });
  window.addEventListener('pageshow', e => { if (e.persisted) consultar(); });
  consultar();
})();
