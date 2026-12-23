/* ======================================================
   DISTRIJAM — vacaciones.js
   Flyer de vacaciones de la pantalla principal.
   Sale una vez por visita, se cierra solo a los 10 segundos y deja
   de salir después de HASTA.
   Para otro año: cambiar HASTA y las fechas del texto.
   ====================================================== */
(function () {
  // Último instante en que se muestra (hora de Argentina)
  const HASTA = new Date('2027-01-17T23:59:59-03:00');
  const CLAVE = 'distrijam_vacaciones_2027';

  if (new Date() > HASTA) return;
  if (typeof HTMLDialogElement === 'undefined') return;
  try {
    if (sessionStorage.getItem(CLAVE)) return;
  } catch { /* sin almacenamiento, se muestra igual */ }

  const css = document.createElement('style');
  css.textContent = `
    .vac{width:min(440px,calc(100vw - 32px));max-height:calc(100dvh - 32px);margin:auto;padding:0;border:0;
      border-radius:16px;overflow:auto;background:#fff;color:#0F172A;font-family:inherit;
      box-shadow:0 24px 64px rgba(15,23,42,.35)}
    .vac::backdrop{background:rgba(15,23,42,.6)}
    .vac:focus{outline:none}
    .vac[open]{animation:vac-in .8s cubic-bezier(.2,1.2,.35,1) both}
    .vac[open]::backdrop{animation:vac-fondo .4s ease both}
    .vac.vac-sale{animation:vac-out .4s cubic-bezier(.5,0,.8,.4) both}
    .vac.vac-sale::backdrop{animation:vac-fondo .4s ease reverse both}
    @keyframes vac-in{from{opacity:0;transform:translateY(-70vh) rotate(-9deg)}}
    @keyframes vac-out{to{opacity:0;transform:translateY(-70vh) rotate(7deg)}}
    @keyframes vac-fondo{from{opacity:0}}
    .vac-hoja{animation:vac-hoja .6s cubic-bezier(.2,1.3,.4,1) .5s both}
    .vac-hoja2{animation-delay:.65s}
    @keyframes vac-hoja{from{opacity:0;transform:translateY(28px) rotate(-8deg)}}
    .vac-ola{animation:vac-ola 4s linear infinite}
    .vac-ola2{animation-duration:6s;animation-direction:reverse}
    @keyframes vac-ola{to{transform:translateX(110px)}}
    /* La barra es el reloj: cuando termina de vaciarse, el flyer se cierra */
    .vac-reloj{height:4px;background:#1D4ED8;transform-origin:left;animation:vac-reloj 10s linear .8s both}
    @keyframes vac-reloj{to{transform:scaleX(0)}}
    @media (hover:hover){.vac:hover .vac-reloj{animation-play-state:paused}}
    .vac-logo{padding:30px 28px 14px;text-align:center}
    .vac-logo img{display:block;width:min(290px,72%);height:auto;margin:0 auto}
    .vac-x{position:absolute;top:6px;right:6px;z-index:1;width:44px;height:44px;border:0;border-radius:50%;
      display:grid;place-items:center;background:transparent;color:#475569;cursor:pointer}
    .vac-x:hover{background:#F1F5F9;color:#0F172A}
    .vac-olas{display:block;width:100%;height:34px;margin-bottom:-2px}
    .vac-mar{padding:12px 20px 26px;background:#1D4ED8;color:#fff;text-align:center}
    .vac-mar h2{margin:0 0 16px;font-size:1.5rem;font-weight:800;line-height:1.2;letter-spacing:-.01em;color:#fff}
    .vac-fechas{margin:0;display:flex;align-items:center;justify-content:center;gap:16px;font-weight:600;color:#fff}
    .vac-hoja{display:block;width:112px;border-radius:10px;overflow:hidden;background:#fff;color:#0F172A;
      box-shadow:0 8px 20px rgba(15,23,42,.28)}
    .vac-hoja span{display:block;padding:6px 0;background:#FBBF24;font-size:.9rem;font-weight:700;line-height:1.2}
    .vac-hoja b{display:block;padding:10px 0 12px;font-size:3.1rem;font-weight:800;line-height:1;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
    .vac-txt{padding:22px 28px 14px;text-align:center}
    .vac-txt h3{margin:0 0 8px;font-size:1.2rem;font-weight:800;line-height:1.25;color:#0F172A}
    .vac-txt p{margin:0 0 18px;font-size:1rem;line-height:1.55;color:#475569}
    .vac-ir,.vac-no{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;border:0;
      border-radius:8px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
    .vac-ir{background:#1D4ED8;color:#fff}
    .vac-ir:hover{background:#1E40AF}
    .vac-no{margin-top:6px;min-height:44px;background:transparent;color:#475569;font-weight:600}
    .vac-no:hover{color:#0F172A}
    .vac :focus-visible{outline:3px solid #38BDF8;outline-offset:2px}
    @media (max-width:480px){
      .vac-logo{padding:24px 20px 6px}
      .vac-mar{padding:8px 16px 20px}
      .vac-mar h2{margin-bottom:12px;font-size:1.25rem}
      .vac-hoja{width:100px}
      .vac-hoja b{padding:8px 0 10px;font-size:2.7rem}
      .vac-txt{padding:16px 18px 6px}
      .vac-txt h3{margin-bottom:6px;font-size:1.05rem}
      .vac-txt p{margin-bottom:14px;font-size:.95rem;line-height:1.45}
      .vac-no{margin-top:2px}
    }
    @media (prefers-reduced-motion:reduce){
      .vac[open]{animation:vac-fondo .3s ease both}
      .vac.vac-sale{animation:vac-fondo .3s ease reverse both}
      .vac-hoja,.vac-ola{animation:none}
    }
  `;

  const flyer = document.createElement('dialog');
  flyer.className = 'vac';
  flyer.setAttribute('aria-labelledby', 'vac-titulo');
  flyer.setAttribute('autofocus', '');
  flyer.innerHTML = `
    <button type="button" class="vac-x" data-cerrar aria-label="Cerrar">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
    </button>
    <div class="vac-logo"><img src="Logo/LogoDistrijamCompleto.png" width="2292" height="500" alt="Distrijam"></div>
    <svg class="vac-olas" viewBox="0 0 440 34" preserveAspectRatio="none" aria-hidden="true">
      <path class="vac-ola" fill="#7DD3FC" d="M-110 14q27.5-14 55 0t55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0v20H-110Z"/>
      <path class="vac-ola vac-ola2" fill="#1D4ED8" d="M-110 24q27.5-12 55 0t55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0v10H-110Z"/>
    </svg>
    <div class="vac-mar">
      <h2 id="vac-titulo">Cerramos por vacaciones</h2>
      <p class="vac-fechas">
        del
        <span class="vac-hoja"><span>Diciembre</span><b>30</b></span>
        al
        <span class="vac-hoja vac-hoja2"><span>Enero</span><b>17</b></span>
      </p>
    </div>
    <div class="vac-txt">
      <h3>Tu pedido lo podés dejar listo igual</h3>
      <p>Armalo en el catálogo y enviánoslo. Al volver te lo preparamos y te pasamos la cotización.</p>
      <a class="vac-ir" href="catalogo.html">Armar mi pedido</a>
      <button type="button" class="vac-no" data-cerrar>Seguir mirando la página</button>
    </div>
    <div class="vac-reloj" aria-hidden="true"></div>`;

  const salir = () => {
    if (flyer.classList.contains('vac-sale')) return;
    flyer.classList.add('vac-sale');
    setTimeout(() => flyer.close(), 400);
  };

  flyer.addEventListener('animationend', (e) => {
    if (e.animationName === 'vac-reloj') salir();
  });
  flyer.addEventListener('cancel', (e) => { e.preventDefault(); salir(); });
  flyer.addEventListener('click', (e) => {
    // El clic en el fondo oscuro llega con el propio dialog como destino
    if (e.target === flyer || e.target.closest('[data-cerrar]')) salir();
  });
  flyer.addEventListener('close', () => {
    document.documentElement.style.overflow = '';
    flyer.remove();
  });

  document.head.appendChild(css);
  document.body.appendChild(flyer);
  flyer.showModal();
  document.documentElement.style.overflow = 'hidden';
  try { sessionStorage.setItem(CLAVE, '1'); } catch { /* idem */ }
})();
