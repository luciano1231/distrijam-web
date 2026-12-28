// ── Shared Cart State & Functions ─────────────────────────
let cart = [];
// Destino de los pedidos de cotización: el WhatsApp de Distrijam,
// +54 9 3794 00-7195 (confirmado por el dueño el 19/11/2026).
const WA_NUMBER = '5493794007195';

function loadCart() {
  try {
    const data = sessionStorage.getItem('distrijam_cart');
    cart = data ? JSON.parse(data) : [];
    if (!Array.isArray(cart)) cart = [];
  } catch (e) {
    cart = [];
  }
}

function saveCart() {
  sessionStorage.setItem('distrijam_cart', JSON.stringify(cart));
}

function cartTotal() { 
  return cart.reduce((s, i) => s + i.qty, 0); 
}

function addToCart(product, variantId) {
  try {
    if (!product) return;
    const variant = product.variants.find(v => v.id === variantId);
    if (!variant) {
      showToast('Variante no encontrada', 'error');
      return;
    }

    const existing = cart.find(c => c.variantId === variantId);
    if (existing) {
      existing.qty += 1;
      showToast('Cantidad actualizada', 'info');
    } else {
      cart.push({
        productId: product.id,
        variantId: variant.id,
        name: product.name,
        medida: variant.medida,
        presentacion: variant.presentacion,
        descripcion: variant.descripcion || `${product.name} ${variant.medida}`,
        image: product.image,
        category: product.category,
        qty: 1
      });
      showToast('Agregado al pedido', 'success');
    }
    saveCart();
    renderCart();
    updateFAB();

    // Open the sidebar on mobile if it exists
    const sidebar = document.querySelector('.cart-sidebar');
    if (sidebar && window.innerWidth <= 1024) {
      sidebar.classList.add('open');
    }
  } catch(e) {
    console.error(e);
    alert("Hubo un error al agregar el producto: " + e.message);
  }
}

function changeQty(variantId, delta) {
  const item = cart.find(c => c.variantId === variantId);
  if (!item) return;
  item.qty = Math.max(1, item.qty + delta);
  saveCart();
  renderCart();
}

function removeFromCart(variantId) {
  cart = cart.filter(c => c.variantId !== variantId);
  saveCart();
  renderCart();
  updateFAB();
  
  // Si estamos en catalogo.js y renderProducts existe, llamarlo para act. la UI
  if (typeof renderProducts === 'function') renderProducts();
}

function clearCart() {
  cart = [];
  saveCart();
  renderCart();
  updateFAB();
  if (typeof renderProducts === 'function') renderProducts();
}

// ── Render Cart ───────────────────────────────────────
function renderCart() {
  const itemsEl = document.getElementById('cart-items');
  const emptyEl = document.getElementById('cart-empty');
  const footerEl = document.getElementById('cart-footer');
  const badge = document.getElementById('cart-badge');
  if (!itemsEl) return; // Si no hay sidebar en esta página

  const total = cartTotal();

  if(badge) {
    badge.textContent = total;
    badge.style.display = total === 0 ? 'none' : '';
  }

  if (cart.length === 0) {
    itemsEl.innerHTML = '';
    if(emptyEl) emptyEl.style.display = 'flex';
    if(footerEl) footerEl.style.display = 'none';
    return;
  }
  
  if(emptyEl) emptyEl.style.display = 'none';
  if(footerEl) footerEl.style.display = 'block';

  itemsEl.innerHTML = cart.map(item => `
    <div class="cart-item" data-id="${distrijamEsc(item.variantId)}">
      <img class="cart-item-img" src="${distrijamEsc(item.image)}" alt="${distrijamEsc(item.name)}"
           onerror="this.src='data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2248%22 height=%2248%22><rect width=%2248%22 height=%2248%22 fill=%22%23222%22/><g fill=%22none%22 stroke=%22%23555%22 stroke-width=%221.2%22 stroke-linecap=%22round%22 stroke-linejoin=%22round%22 transform=%22translate(17.28 17.28) scale(0.56)%22><rect width=%2218%22 height=%2218%22 x=%223%22 y=%223%22 rx=%222%22/><circle cx=%229%22 cy=%229%22 r=%222%22/><path d=%22m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21%22/></g></svg>'">
      <div class="cart-item-info">
        <div class="cart-item-name" title="${distrijamEsc(item.name)}">${distrijamEsc(item.name)}</div>
        <div class="cart-item-variant">${distrijamEsc(item.medida)}${item.presentacion ? ` · ${distrijamEsc(item.presentacion)}` : ''}</div>
        <div class="cart-item-qty">
          <button class="qty-btn" data-action="dec" aria-label="Quitar uno" data-id="${distrijamEsc(item.variantId)}">−</button>
          <span class="qty-value">${item.qty}</span>
          <button class="qty-btn" data-action="inc" aria-label="Agregar uno" data-id="${distrijamEsc(item.variantId)}">+</button>
        </div>
      </div>
      <button class="cart-item-remove" data-id="${distrijamEsc(item.variantId)}" title="Quitar" aria-label="Quitar"><svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>
    </div>
  `).join('');

  // Events
  itemsEl.querySelectorAll('.qty-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const vid = btn.dataset.id;
      changeQty(vid, btn.dataset.action === 'inc' ? 1 : -1);
    });
  });
  itemsEl.querySelectorAll('.cart-item-remove').forEach(btn => {
    btn.addEventListener('click', () => removeFromCart(btn.dataset.id));
  });

  const elTotalItems = document.getElementById('cart-total-items');
  const elTotalLines = document.getElementById('cart-total-lines');
  if(elTotalItems) elTotalItems.textContent = total;
  if(elTotalLines) elTotalLines.textContent = cart.length;
}

function updateFAB() {
  const fabBadge = document.getElementById('cart-fab-badge');
  if (!fabBadge) return;
  const total = cartTotal();
  fabBadge.textContent = total;
  fabBadge.style.display = total === 0 ? 'none' : '';
}

// Quote Modal Logic
function openQuoteModal() {
  if (cart.length === 0) { showToast('Tu pedido está vacío', 'error'); return; }
  const listEl = document.getElementById('quote-product-list');
  if(!listEl) return;
  
  listEl.innerHTML = cart.map(item => `
    <div class="quote-product-row">
      <span class="name">${distrijamEsc(item.name)} (${distrijamEsc(item.medida)}${item.presentacion ? ` · ${distrijamEsc(item.presentacion)}` : ''})</span>
      <span class="qty">× ${item.qty}</span>
    </div>
  `).join('');
  document.getElementById('quote-modal').classList.add('open');
  document.getElementById('quote-name').focus({ preventScroll: true });
}

function formatCUIL(value) {
  const digits = value.replace(/\D/g, '').slice(0, 11);
  if (digits.length <= 2) return digits;
  if (digits.length <= 10) return digits.slice(0, 2) + '-' + digits.slice(2);
  return digits.slice(0, 2) + '-' + digits.slice(2, 10) + '-' + digits.slice(10);
}

function isValidCUIL(value) {
  const digits = value.replace(/\D/g, '');
  return digits.length === 11;
}

// ── Código de pedido ──────────────────────────────────
// El sitio no tiene servidor, así que el pedido viaja dentro del propio
// mensaje de WhatsApp: se codifica en un texto que el administrador pega en
// el panel para reconstruir el remito completo. Sólo lleva el id de cada
// variante y la cantidad; el resto (nombre, medida, precio) lo resuelve el
// panel. Nunca incluye precios.
function encodeOrderCode(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  bytes.forEach(b => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newOrderRef(timestamp) {
  return 'R' + timestamp.toString(36).toUpperCase().slice(-7);
}

function buildOrderPayload() {
  const ts = Date.now();
  return {
    v: 1,
    r: newOrderRef(ts),
    f: ts,
    c: [
      document.getElementById('quote-name').value.trim(),
      document.getElementById('quote-cuil').value.trim(),
      document.getElementById('quote-phone').value.trim(),
      document.getElementById('quote-message').value.trim()
    ],
    i: cart.map(item => [item.variantId, item.qty])
  };
}

// Deja el pedido en una bandeja del navegador para que el panel lo levante
// solo. Sirve cuando el pedido se arma en la misma máquina que administra
// el sitio (pruebas locales, o el propio mostrador). Si el cliente pide
// desde su celular, el pedido igual viaja en el código del mensaje.
const CART_SCOPE = (() => {
  const p = (window.location.pathname || '').split('/').filter(Boolean);
  return (p.length >= 2 && p[0] !== 'modelos') ? ('_' + p[0]) : '';
})();

function depositarPedido(payload) {
  try {
    const k = 'distrijam_pedidos_inbox' + CART_SCOPE;
    const bandeja = JSON.parse(localStorage.getItem(k) || '[]');
    if (!bandeja.some(p => p.r === payload.r)) {
      bandeja.push(payload);
      // No se acumulan pedidos viejos indefinidamente
      localStorage.setItem(k, JSON.stringify(bandeja.slice(-50)));
    }
  } catch (e) {
    console.warn('No se pudo guardar el pedido en la bandeja local:', e);
  }
}

// Deja el pedido en el servidor para que aparezca solo en el panel, sin que
// nadie tenga que pegar el código. Si el servidor no responde no pasa nada:
// el pedido igual viaja en el mensaje de WhatsApp.
function enviarPedidoAlServidor(payload) {
  try {
    fetch('pedidos.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      keepalive: true
    }).catch(() => {});
  } catch (e) {
    /* Sin servidor (trabajo local): queda el código del mensaje. */
  }
}

function buildWhatsAppMessage(payload) {
  const [name, cuil, phone, message] = payload.c;

  let text = `🔩 *PEDIDO DE COTIZACIÓN — DISTRIJAM*\n`;
  text += `━━━━━━━━━━━━━━━━━━━\n`;
  text += `🧾 *Remito:* ${payload.r}\n`;
  text += `👤 *Cliente:* ${name || 'Sin nombre'}\n`;
  text += `🆔 *CUIL:* ${cuil}\n`;
  if (phone) text += `📱 *Teléfono:* ${phone}\n`;
  text += `\n📋 *Productos solicitados:*\n`;
  cart.forEach(item => {
    text += `  • ${item.descripcion || `${item.name} ${item.medida}`} × ${item.qty} (${item.presentacion})\n`;
  });
  text += `\n📦 *Total:* ${cart.length} ítem(s), ${cartTotal()} unidades`;
  if (message) text += `\n\n💬 *Nota:* ${message}`;
  text += `\n━━━━━━━━━━━━━━━━━━━`;
  text += `\n_Código del pedido (no borrar):_\n`;
  text += `DJ1.${encodeOrderCode(payload)}`;
  return encodeURIComponent(text);
}

function sendWhatsApp() {
  const name = document.getElementById('quote-name').value.trim();
  const cuilInput = document.getElementById('quote-cuil');
  const cuil = cuilInput.value.trim();

  if (!name) {
    showToast('Por favor ingresá tu nombre', 'error');
    document.getElementById('quote-name').focus();
    return;
  }
  if (!cuil || !isValidCUIL(cuil)) {
    showToast('Por favor ingresá un CUIL válido (11 dígitos)', 'error');
    cuilInput.focus();
    cuilInput.classList.add('input-error');
    setTimeout(() => cuilInput.classList.remove('input-error'), 3000);
    return;
  }

  const payload = buildOrderPayload();
  depositarPedido(payload);
  enviarPedidoAlServidor(payload);
  const url = `https://wa.me/${WA_NUMBER}?text=${buildWhatsAppMessage(payload)}`;
  window.open(url, '_blank');
  document.getElementById('quote-modal').classList.remove('open');
  showToast(`¡Pedido ${payload.r} enviado por WhatsApp!`, 'success', 5000);
}

// ── Init Shared Cart UI ────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  loadCart();
  renderCart();
  updateFAB();

  const clearBtn = document.getElementById('cart-clear-btn');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      if (cart.length === 0) return;
      if (confirm('¿Vaciar el pedido?')) clearCart();
    });
  }

  const quoteBtn = document.getElementById('btn-quote');
  if (quoteBtn) quoteBtn.addEventListener('click', openQuoteModal);
  
  const quoteFooterBtn = document.getElementById('btn-quote-footer');
  if (quoteFooterBtn) quoteFooterBtn.addEventListener('click', openQuoteModal);

  const sendWaBtn = document.getElementById('btn-send-whatsapp');
  if (sendWaBtn) sendWaBtn.addEventListener('click', sendWhatsApp);

  const cuilInput = document.getElementById('quote-cuil');
  if (cuilInput) {
    cuilInput.addEventListener('input', () => {
      const pos = cuilInput.selectionStart;
      const oldLen = cuilInput.value.length;
      cuilInput.value = formatCUIL(cuilInput.value);
      const newLen = cuilInput.value.length;
      cuilInput.setSelectionRange(pos + (newLen - oldLen), pos + (newLen - oldLen));
    });
  }

  // Modals close logic
  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => {
      const modal = document.getElementById(btn.dataset.closeModal);
      if(modal) modal.classList.remove('open');
    });
  });
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.classList.remove('open');
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.modal-overlay.open').forEach(o => o.classList.remove('open'));
  });

  // Mobile FAB
  const fab = document.getElementById('cart-fab');
  const sidebar = document.querySelector('.cart-sidebar');
  if (fab && sidebar) {
    fab.addEventListener('click', () => sidebar.classList.toggle('open'));
    // En captura: mira dónde fue el toque antes de que actúe el botón tocado.
    // Si no, "Agregar al pedido" abría el panel y este mismo toque lo cerraba,
    // y también se cerraba al cambiar una cantidad (el botón ya no existía).
    document.addEventListener('click', (e) => {
      if (window.innerWidth <= 1024 && sidebar.classList.contains('open')) {
        if (!sidebar.contains(e.target) && !fab.contains(e.target)) {
          sidebar.classList.remove('open');
        }
      }
    }, true);
  }
});
