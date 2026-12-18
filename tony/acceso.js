// El navegador entrega la invitación una sola vez al servidor, nunca a Stripe ni a la analítica.
(async () => {
  const codigo = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  if (!codigo) { location.replace('/'); return; }
  const estado = document.getElementById('estado');
  try {
    const r = await fetch('/api/tienda/invitacion', {
      method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ codigo }),
    });
    const d = await r.json();
    if (r.ok && d.ok) { location.replace('/merch'); return; }
    estado.textContent = d.mensaje || 'No pudimos abrir esta invitación.';
  } catch {
    estado.textContent = 'Revisa tu conexión y vuelve a abrir el enlace original.';
  }
})();
