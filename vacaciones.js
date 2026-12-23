/* ======================================================
   DISTRIJAM — vacaciones.js
   Flyer de vacaciones de la pantalla principal.
   Sale una vez por visita, se cierra solo a los 5 segundos y deja de salir solo después de HASTA.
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
    .vac-tuerca{transform-box:fill-box;transform-origin:center;animation:vac-sube 1.1s cubic-bezier(.2,.8,.2,1) .45s both}
    @keyframes vac-sube{from{transform:translateY(95px) rotate(-180deg)}}
    .vac-ola{animation:vac-ola 4s linear infinite}
    .vac-ola2{animation-duration:6s;animation-direction:reverse}
    @keyframes vac-ola{to{transform:translateX(110px)}}
    /* La barra es el reloj: cuando termina de vaciarse, el flyer se cierra */
    .vac-reloj{height:4px;background:#1D4ED8;transform-origin:left;animation:vac-reloj 5s linear .8s both}
    @keyframes vac-reloj{to{transform:scaleX(0)}}
    @media (hover:hover){.vac:hover .vac-reloj{animation-play-state:paused}}
    .vac-top{position:relative;padding:28px 28px 108px;background:#1E3A8A;color:#fff;overflow:hidden}
    .vac-top h2{margin:0 0 14px;font-size:1.05rem;font-weight:600;line-height:1.3;color:#fff}
    .vac-fechas{margin:0;display:flex;align-items:center;gap:16px;color:#fff}
    .vac-fechas b{display:block;font-size:3.5rem;font-weight:800;line-height:1;letter-spacing:-.03em;font-variant-numeric:tabular-nums}
    .vac-fechas span span{display:block;margin-top:4px;font-size:.95rem;font-weight:500}
    .vac-fechas i{font-style:normal;font-size:1.1rem}
    .vac-sol{position:absolute;left:0;bottom:0;width:100%;height:120px;pointer-events:none}
    .vac-x{position:absolute;top:10px;right:10px;z-index:1;width:44px;height:44px;border:0;border-radius:50%;
      display:grid;place-items:center;background:transparent;color:#fff;cursor:pointer}
    .vac-x:hover{background:rgba(255,255,255,.15)}
    .vac-txt{padding:24px 28px 20px}
    .vac-txt h3{margin:0 0 8px;font-size:1.35rem;font-weight:800;line-height:1.25;color:#0F172A}
    .vac-txt p{margin:0 0 20px;font-size:1rem;line-height:1.55;color:#475569}
    .vac-ir,.vac-no{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;border:0;
      border-radius:8px;font:inherit;font-weight:700;cursor:pointer;text-decoration:none}
    .vac-ir{background:#1D4ED8;color:#fff}
    .vac-ir:hover{background:#1E40AF}
    .vac-no{margin-top:6px;min-height:44px;background:transparent;color:#475569;font-weight:600}
    .vac-no:hover{color:#0F172A}
    .vac :focus-visible{outline:3px solid #38BDF8;outline-offset:2px}
    @media (prefers-reduced-motion:reduce){
      .vac[open]{animation:vac-fondo .3s ease both}
      .vac.vac-sale{animation:vac-fondo .3s ease reverse both}
      .vac-tuerca,.vac-ola{animation:none}
    }
  `;

  const flyer = document.createElement('dialog');
  flyer.className = 'vac';
  flyer.setAttribute('aria-labelledby', 'vac-titulo');
  flyer.setAttribute('autofocus', '');
  // El sol es una tuerca hexagonal que asoma sobre el agua
  flyer.innerHTML = `
    <div class="vac-top">
      <button type="button" class="vac-x" data-cerrar aria-label="Cerrar">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
      <h2 id="vac-titulo">Cerramos por vacaciones del</h2>
      <p class="vac-fechas">
        <span><b>30</b><span>de diciembre</span></span>
        <i>al</i>
        <span><b>17</b><span>de enero</span></span>
      </p>
      <svg class="vac-sol" viewBox="0 0 440 120" preserveAspectRatio="xMaxYMax slice" aria-hidden="true">
        <path class="vac-tuerca" fill="#FBBF24" fill-rule="evenodd" d="M350 28 393 53v50l-43 25-43-25V53ZM350 56a22 22 0 1 0 0 44 22 22 0 0 0 0-44Z"/>
        <path class="vac-ola" fill="#38BDF8" d="M-110 84q27.5-14 55 0t55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0v36H-110Z"/>
        <path class="vac-ola vac-ola2" fill="#fff" d="M-110 106q27.5-12 55 0t55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0 55 0v15H-110Z"/>
      </svg>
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
