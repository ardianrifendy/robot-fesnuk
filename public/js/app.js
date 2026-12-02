/* ==========================================================================
   FB Poster Studio V4 — Frontend Controller (Material Pastel + Kanban)
   ========================================================================== */

const socket = window.io();

const CONDITION_LABELS = {
  new: 'Baru',
  used_like_new: 'Bekas - Seperti Baru',
  used_good: 'Bekas - Baik',
  used_fair: 'Bekas - Layak',
};

const state = {
  activeView: 'wizard',
  wizardStep: 1,
  settings: {},
  accounts: [],
  products: [],
  groupStore: { groups: [], presets: [] },
  history: [],
  queue: null,

  // Wizard selections
  selectedAccountId: 'akun-utama',
  selectedProductId: null,
  selectedScope: 'both',
  selectedExecMode: 'autofill',
  selectedConcurrency: 1,
  wizardGroupIds: new Set(),
  wizardGroupSearch: '',

  // Group Manager selections
  activePresetId: null,
  checkedGroupIds: new Set(),
  groupSearch: '',
  groupStatusFilter: 'all',

  // Product modal temp state
  editingPhotosKept: [],
  colRenderKeys: { queued: '', processing: '', finished: '' },

  // Stacked Deck, Focus, Filter & ETA states
  queueStacked: true,
  processingStacked: true,
  finishedStacked: true,
  historyStacked: true,
  groupsStacked: true,
  col3Filter: 'all', // 'all' | 'done' | 'skipped' | 'failed'
  focusedProcessingId: null,
  etaSessionId: null,
  etaStartedAt: null,
  etaStartDone: 0,
  expandedCardIds: new Set(),
  expandedCatalogIds: new Set(),
  expandedHistoryIds: new Set(),
  boardTitleExpanded: false,
};

function cleanSpintaxPreview(raw) {
  const str = String(raw || '').trim();
  const hasSpintax = /\{[^{}]*\|[^{}]*\}/.test(str);
  let out = str;
  for (let i = 0; i < 6; i++) {
    const next = out.replace(/\{([^{}]+)\}/g, (match, inner) => {
      if (!inner.includes('|')) return match;
      return inner.split('|')[0].trim();
    });
    if (next === out) break;
    out = next;
  }
  return { text: out, hasSpintax };
}

function saveWizardPrefs() {
  try {
    const payload = {
      scope: state.selectedScope,
      executionMode: state.selectedExecMode,
      enableCrosspost: document.getElementById('chk-enable-crosspost')?.checked ?? true,
      respectCooldown: document.getElementById('chk-respect-cooldown')?.checked ?? true,
      groupIds: Array.from(state.wizardGroupIds),
    };
    window.localStorage.setItem('fb_studio_last_flow_v1', JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function restoreWizardPrefs() {
  try {
    const raw = window.localStorage.getItem('fb_studio_last_flow_v1');
    if (!raw) return false;
    const saved = JSON.parse(raw);
    if (!saved || typeof saved !== 'object') return false;

    if (['both', 'marketplace', 'groups'].includes(saved.scope)) {
      state.selectedScope = saved.scope;
      document.querySelectorAll('#scope-selector .seg-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.scope === saved.scope);
      });
    }
    if (['autofill', 'autopost'].includes(saved.executionMode)) {
      state.selectedExecMode = saved.executionMode;
      document.querySelectorAll('input[name="execMode"]').forEach((r) => {
        r.checked = r.value === saved.executionMode;
      });
      document.getElementById('card-mode-autofill')?.classList.toggle('selected', saved.executionMode === 'autofill');
      document.getElementById('card-mode-autopost')?.classList.toggle('selected', saved.executionMode === 'autopost');
    }
    if (typeof saved.enableCrosspost === 'boolean') {
      const elCp = document.getElementById('chk-enable-crosspost');
      if (elCp) elCp.checked = saved.enableCrosspost;
    }
    if (typeof saved.respectCooldown === 'boolean') {
      const elCd = document.getElementById('chk-respect-cooldown');
      if (elCd) elCd.checked = saved.respectCooldown;
    }
    if (Array.isArray(saved.groupIds) && saved.groupIds.length > 0) {
      const validIds = new Set(
        state.groupStore.groups.filter((g) => !g.isBlacklisted).map((g) => g.id)
      );
      const restored = saved.groupIds.filter((id) => validIds.has(id));
      if (restored.length > 0) {
        state.wizardGroupIds = new Set(restored);
        document.getElementById('step3-restored-badge')?.classList.remove('hidden');
        return true;
      }
    }
  } catch {
    // ignore corrupt prefs
  }
  return false;
}

function updateStepperLabels() {
  const acc = state.accounts.find((a) => a.id === state.selectedAccountId);
  const prod = state.products.find((p) => p.id === state.selectedProductId);
  const lbl1 = document.getElementById('step-label-1');
  const lbl2 = document.getElementById('step-label-2');
  const lbl3 = document.getElementById('step-label-3');
  if (lbl1) lbl1.textContent = acc ? acc.fbName || acc.name : 'Akun';
  if (lbl2) lbl2.textContent = prod ? cleanSpintaxPreview(prod.title).text : 'Produk';
  if (lbl3) {
    const cnt = state.wizardGroupIds.size;
    lbl3.textContent =
      state.selectedScope === 'marketplace'
        ? 'Marketplace'
        : cnt > 0
          ? `${cnt} Grup`
          : 'Target';
  }
}

// ── Safe DOM Element Builder (Zero raw innerHTML XSS) ───────────────────
function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'style' && typeof v === 'string') node.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function icon(name) {
  return el('span', { className: 'material-symbols-rounded', 'aria-hidden': 'true', text: name });
}

function formatRupiah(digits) {
  const clean = String(digits ?? '').replace(/\D/g, '');
  if (!clean) return 'Rp 0';
  return 'Rp ' + Number(clean).toLocaleString('id-ID');
}

function formatThousandDots(raw) {
  const clean = String(raw ?? '').replace(/\D/g, '');
  return clean ? Number(clean).toLocaleString('id-ID') : '';
}

function showToast(message, isError = false) {
  const stack = document.getElementById('toast-stack');
  const item = el('div', {
    className: isError ? 'toast toast-error' : 'toast',
    text: message,
  });
  stack.append(item);
  setTimeout(async () => {
    item.classList.add('toast-leaving');
    const anims = item.getAnimations ? item.getAnimations() : [];
    if (anims.length > 0) {
      await Promise.race([
        Promise.allSettled(anims.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    item.remove();
  }, 3200);
}

async function api(url, options = {}) {
  const headers = options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' };
  const res = await fetch(url, {
    ...options,
    headers: { ...headers, ...(options.headers || {}) },
    body:
      options.body && !(options.body instanceof FormData) && typeof options.body !== 'string'
        ? JSON.stringify(options.body)
        : options.body,
  });
  const payload = await res.json().catch(() => ({ ok: false, error: 'Respons server tidak valid.' }));
  if (!res.ok || !payload.ok) {
    throw new Error(payload.error || 'Permintaan gagal diproses.');
  }
  return payload;
}

// ── Native <dialog> Light-Dismiss Fallback + M3 Confirm/Prompt Modals ───
const MARKETPLACE_CATEGORIES = [
  'Telepon seluler',
  'Elektronik & komputer',
  'Video Game',
  'Komponen otomotif',
  'Peralatan rumah tangga',
  'Peralatan',
  'Mebel',
  'Pakaian & Sepatu Pria',
  'Pakaian & Sepatu Wanita',
  'Tas & Koper',
  'Perhiasan & Aksesori',
  'Kesehatan & Kecantikan',
  'Bayi & Anak-Anak',
  'Mainan & Game',
  'Olahraga & Outdoor',
  'Sepeda',
  'Alat Musik',
  'Barang Antik & Koleksi',
  'Buku, Film, & Musik',
  'Kebutuhan Hewan Peliharaan',
  'Perkakas',
  'Kebun',
  'Seni & Kerajinan',
  'Cuci Gudang',
  'Lain-lain',
];

function setupDialogs() {
  const dialogs = document.querySelectorAll('dialog[closedby="any"]');
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    for (const dialog of dialogs) {
      let pressedOutside = false;
      const isOutside = (e) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = e.target === dialog && isOutside(e);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && e.target === dialog && isOutside(e)) dialog.close();
        pressedOutside = false;
      });
    }
  }
}

function confirmModal({ title = 'Konfirmasi Tindakan', message = '', okText = 'Ya, Lanjutkan', tone = 'rose' }) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('dialog-confirm');
    const titleEl = document.getElementById('dialog-confirm-title');
    const msgEl = document.getElementById('dialog-confirm-msg');
    const okBtn = document.getElementById('btn-confirm-ok');
    const cancelBtn = document.getElementById('btn-confirm-cancel');

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = okText;
    okBtn.className = tone === 'primary' ? 'btn btn-primary' : 'btn btn-rose';

    const finish = (val) => {
      cleanup();
      if (dialog.open) dialog.close();
      resolve(val);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onClose = () => finish(false);

    function cleanup() {
      okBtn.removeEventListener('click', onOk);
      cancelBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('close', onClose);
    }

    okBtn.addEventListener('click', onOk);
    cancelBtn.addEventListener('click', onCancel);
    dialog.addEventListener('close', onClose);
    dialog.showModal();
  });
}

function promptModal({
  title = 'Simpan Preset Grup',
  label = 'Nama Preset Kategori',
  placeholder = 'Contoh: Grup Jual Beli Gresik',
  okText = 'Simpan Preset',
  initialValue = '',
}) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('dialog-prompt');
    const form = document.getElementById('form-prompt');
    const input = document.getElementById('dialog-prompt-input');
    const cancelBtn = document.getElementById('btn-prompt-cancel');
    const closeBtn = document.getElementById('btn-prompt-close');

    document.getElementById('dialog-prompt-title').textContent = title;
    document.getElementById('dialog-prompt-label').textContent = label;
    document.getElementById('btn-prompt-ok').textContent = okText;
    input.placeholder = placeholder;
    input.value = initialValue;

    const finish = (val) => {
      cleanup();
      if (dialog.open) dialog.close();
      resolve(val);
    };
    const onSubmit = (e) => {
      e.preventDefault();
      const val = input.value.trim();
      if (val) finish(val);
    };
    const onCancel = () => finish(null);
    const onClose = () => finish(null);

    function cleanup() {
      form.removeEventListener('submit', onSubmit);
      cancelBtn.removeEventListener('click', onCancel);
      closeBtn.removeEventListener('click', onCancel);
      dialog.removeEventListener('close', onClose);
    }

    form.addEventListener('submit', onSubmit);
    cancelBtn.addEventListener('click', onCancel);
    closeBtn.addEventListener('click', onCancel);
    dialog.addEventListener('close', onClose);
    dialog.showModal();
    setTimeout(() => input.focus(), 40);
  });
}

function setupCategoryCombobox() {
  const input = document.getElementById('prod-category');
  const toggleBtn = document.getElementById('btn-toggle-category-menu');
  const menu = document.getElementById('prod-category-menu');
  if (!input || !menu || !toggleBtn) return;

  function renderOptions(filterText = '') {
    const q = filterText.toLowerCase().trim();
    const matches = q
      ? MARKETPLACE_CATEGORIES.filter((c) => c.toLowerCase().includes(q))
      : MARKETPLACE_CATEGORIES;

    menu.replaceChildren();
    if (matches.length === 0) {
      menu.classList.add('hidden');
      return;
    }

    for (const cat of matches) {
      menu.append(
        el(
          'li',
          {
            role: 'option',
            className: `combo-option ${input.value === cat ? 'active' : ''}`,
            onPointerdown: (e) => {
              e.preventDefault();
              input.value = cat;
              input.dispatchEvent(new Event('input'));
              menu.classList.add('hidden');
            },
          },
          [icon('sell'), cat]
        )
      );
    }
    menu.classList.remove('hidden');
  }

  input.addEventListener('focus', () => renderOptions(input.value));
  input.addEventListener('input', () => renderOptions(input.value));
  toggleBtn.addEventListener('click', () => {
    if (menu.classList.contains('hidden')) {
      input.focus();
      renderOptions('');
    } else {
      menu.classList.add('hidden');
    }
  });
  input.addEventListener('blur', () => {
    setTimeout(() => menu.classList.add('hidden'), 150);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
      e.stopPropagation();
      menu.classList.add('hidden');
    }
  });
}

// ── Accessible Tabs in Group Manager (Modern Web Guidance) ──────────────
function setupGroupTabs() {
  const tabs = Array.from(document.querySelectorAll('.apple-tablist [role="tab"]'));
  const panels = tabs.map((t) => document.getElementById(t.getAttribute('aria-controls') || t.id.replace('tab-', 'panel-')));

  function activateTab(selectedTab) {
    tabs.forEach((tab, idx) => {
      const active = tab === selectedTab;
      tab.setAttribute('aria-selected', String(active));
      const panel = panels[idx];
      if (panel) {
        if (active) panel.removeAttribute('hidden');
        else panel.setAttribute('hidden', 'until-found');
      }
    });
  }

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => activateTab(tab));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const next = tabs[(idx + dir + tabs.length) % tabs.length];
        next.focus();
        activateTab(next);
      }
    });
    const panel = panels[idx];
    if (panel) {
      panel.addEventListener('beforematch', () => activateTab(tab));
    }
  });
}

function stripAnsi(str) {
  if (!str) return '';
  return String(str).replace(/\u001b\[[0-9;]*m/g, '').trim();
}

/**
 * Translate raw Playwright / network / DOM errors into clear, direct Bahasa Indonesia explanations.
 */
function formatStatusOrError(rawStr) {
  const clean = stripAnsi(rawStr);
  if (!clean) return '';

  if (/Terbitkan\$\|\^Publikasikan|publishMarketplaceBtn/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Form Jual-Beli belum lengkap / terkunci.';
  }
  if (/\^Posting\$\|\^Post\$\|\^Kirim\$|postGroupBtn/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Tombol Posting grup terkunci.';
  }
  if (/getByRole\('dialog'\)/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Pop-up postingan gagal terbuka.';
  }
  if (/textbox|data-lexical-editor/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Kolom teks grup tidak muncul.';
  }
  if (/input\[type=["']?file["']?\]/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Kolom upload foto tidak ditemukan.';
  }
  if (/combobox|menuitemradio|getByRole\('option'/i.test(clean) && /Timeout/i.test(clean)) {
    return 'Pilihan kategori/kondisi gagal dimuat.';
  }
  if (/page\.goto.*Timeout|ERR_TIMED_OUT|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_CONNECTION/i.test(clean)) {
    return 'Koneksi lambat / halaman gagal dimuat.';
  }
  if (/Target page, context or browser has been closed|Browser has been closed/i.test(clean)) {
    return 'Tab / jendela Chrome tertutup.';
  }
  if (/Timeout\s+\d+ms\s+exceeded/i.test(clean)) {
    return 'Waktu tunggu habis (Timeout).';
  }
  if (/mungkin diskusi ditutup admin/i.test(clean)) {
    return 'Diskusi dikunci admin grup.';
  }
  if (/belum bergabung/i.test(clean)) {
    return 'Belum bergabung ke grup ini.';
  }

  return clean;
}

/**
 * Reusable Stacked Card Deck renderer used across Queue, Finished, History, and Group lists.
 */
function renderStackedDeck({
  container,
  toggleBtn,
  items,
  isStacked,
  onToggleStack,
  onPeekClick = null,
  buildFullItem,
  getPeekMeta,
}) {
  if (toggleBtn) {
    if (items.length > 1) {
      toggleBtn.classList.remove('hidden');
      toggleBtn.setAttribute('aria-pressed', String(isStacked));
      toggleBtn.replaceChildren(
        icon(isStacked ? 'unfold_more' : 'layers'),
        isStacked ? 'Urai' : 'Tumpuk'
      );
    } else {
      toggleBtn.classList.add('hidden');
    }
  }

  const activeStack = isStacked && items.length > 1;
  container.classList.toggle('is-stacked', activeStack);

  if (!activeStack) {
    items.forEach((item) => container.append(buildFullItem(item)));
    return;
  }

  const topEl = buildFullItem(items[0]);
  topEl.classList.add('deck-top-card');
  container.append(topEl);

  const peekSlice = items.slice(1, 4);
  const peekWrap = el('div', { className: 'deck-peek-stack' });
  peekSlice.forEach((item, idx) => {
    const meta = getPeekMeta(item);
    peekWrap.append(
      el(
        'div',
        {
          className: `deck-peek-card depth-${idx + 1} ${meta.toneClass || ''}`,
          onClick: () => (onPeekClick ? onPeekClick(item) : onToggleStack(false)),
        },
        [
          el('span', { className: 'deck-peek-title', text: meta.title }),
          meta.badgeEl || null,
        ]
      )
    );
  });
  container.append(peekWrap);

  const remaining = items.length - 1;
  container.append(
    el(
      'button',
      {
        type: 'button',
        className: 'deck-more-pill',
        onClick: () => onToggleStack(false),
      },
      [icon('layers'), `+${remaining} lainnya`]
    )
  );
}

// ── Floating Apple Glass Navigation Drawer (Top-Layer Spring Slide) ─────
let supportsDisplayTransitionCache;
function canTransitionDisplay() {
  if (supportsDisplayTransitionCache !== undefined) return supportsDisplayTransitionCache;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete') || !document.body) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  supportsDisplayTransitionCache = getComputedStyle(probe).display === 'block';
  probe.remove();
  return supportsDisplayTransitionCache;
}

function supportsTopLayerExit() {
  return window.CSS?.supports?.('overlay', 'auto') && canTransitionDisplay();
}

async function closeTopLayerDialog(dialog) {
  if (!dialog || !dialog.open) return;
  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 600)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }
  dialog.close();
}

let drawerApi = { open: () => {}, close: () => {} };

function setupAppleDrawer() {
  const drawer = document.getElementById('app-sidebar');
  const sheet = document.getElementById('drawer-sheet');
  const closeBtn = document.getElementById('btn-hide-sidebar');
  const openBtns = Array.from(document.querySelectorAll('[data-open-drawer]'));
  if (!drawer || !sheet) return;

  const setExpanded = (val) => {
    openBtns.forEach((b) => b.setAttribute('aria-expanded', String(val)));
  };

  function openDrawer() {
    drawer.removeAttribute('data-closing');
    if (drawer.open) return;
    drawer.showModal();
    setExpanded(true);
  }

  function closeDrawer() {
    if (!drawer.open) return;
    setExpanded(false);
    void closeTopLayerDialog(drawer);
  }

  openBtns.forEach((btn) => btn.addEventListener('click', () => openDrawer()));
  closeBtn?.addEventListener('click', () => closeDrawer());
  drawer.addEventListener('click', (event) => {
    if (!sheet.contains(event.target)) closeDrawer();
  });
  drawer.addEventListener('cancel', (event) => {
    if (event.cancelable) {
      event.preventDefault();
      closeDrawer();
    }
  });
  drawer.addEventListener('close', () => setExpanded(false));

  drawerApi = { open: openDrawer, close: closeDrawer };
}
function switchView(viewName) {
  state.activeView = viewName;
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === viewName);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${viewName}`);
  });
  drawerApi.close();
}

function setWizardStep(step) {
  state.wizardStep = step;
  document.querySelectorAll('.step-pill').forEach((pill) => {
    const s = Number(pill.dataset.step);
    pill.classList.toggle('active', s === step);
    pill.classList.toggle('completed', s < step);
  });
  document.querySelectorAll('.wizard-stage').forEach((stage, i) => {
    stage.classList.toggle('active', i + 1 === step);
  });
  updateStepperLabels();
}

// ── Renderers ───────────────────────────────────────────────────────────

function renderSidebarMeta() {
  document.getElementById('nav-product-count').textContent = String(state.products.length);
  document.getElementById('nav-group-count').textContent = String(state.groupStore.groups.length);
  const modeText = state.settings.executionMode === 'autopost' ? 'Auto-Post' : 'Auto-Fill';
  const minS = state.settings.delayGroupMinSec ?? 55;
  const maxS = state.settings.delayGroupMaxSec ?? 110;
  const brk = state.settings.coolingBreakEvery ?? 5;
  const tabs = Math.min(5, Math.max(1, Number(state.settings.maxConcurrentTabs) || 1));
  document.getElementById('sidebar-mode-label').textContent = modeText;
  document.getElementById('sidebar-delay-label').textContent = `${tabs} Tab • ${minS}–${maxS}s`;

  const boardDelayLbl = document.getElementById('btn-board-delay-label');
  if (boardDelayLbl) {
    const baseLabel = `${tabs} Tab • ${minS}–${maxS}s`;
    boardDelayLbl.textContent = brk > 0 ? `${baseLabel} • Break ${brk}` : baseLabel;
  }
}

function setConcurrencyPills(val) {
  const clamped = Math.min(5, Math.max(1, Number(val) || 1));
  state.selectedConcurrency = clamped;
  document.querySelectorAll('[data-concurrency-picker] .conc-pill').forEach((btn) => {
    const active = Number(btn.dataset.conc) === clamped;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
  });
}

function syncQuickDelayInputs() {
  const s = state.settings;
  const pairs = [
    ['wiz-delay-min', s.delayGroupMinSec ?? 55],
    ['wiz-delay-max', s.delayGroupMaxSec ?? 110],
    ['wiz-break-every', s.coolingBreakEvery ?? 5],
    ['wiz-break-sec', s.coolingBreakSec ?? 240],
    ['board-delay-min', s.delayGroupMinSec ?? 55],
    ['board-delay-max', s.delayGroupMaxSec ?? 110],
    ['board-break-every', s.coolingBreakEvery ?? 5],
    ['board-break-sec', s.coolingBreakSec ?? 240],
  ];
  for (const [id, val] of pairs) {
    const elNode = document.getElementById(id);
    if (elNode) elNode.value = val;
  }
  setConcurrencyPills(s.maxConcurrentTabs ?? 1);
}

function renderAccountsEverywhere() {
  // 1. Wizard Step 1 Grid
  const wizGrid = document.getElementById('wizard-account-grid');
  wizGrid.replaceChildren();

  if (!state.accounts.some((a) => a.id === state.selectedAccountId) && state.accounts[0]) {
    state.selectedAccountId = state.accounts[0].id;
  }

  for (const acc of state.accounts) {
    const selected = acc.id === state.selectedAccountId;
    const statusChip = acc.loggedIn
      ? el('span', { className: 'chip chip-mint' }, [icon('check_circle'), acc.fbName || 'Login Aktif'])
      : el('span', { className: 'chip chip-peach' }, [icon('warning'), 'Perlu Cek / Login']);

    const checkBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-tonal btn-sm',
        onClick: async (e) => {
          e.stopPropagation();
          await handleCheckLogin(acc.id, checkBtn);
        },
      },
      [icon('login'), acc.loggedIn ? 'Cek Ulang Sesi' : 'Buka Chrome & Login']
    );

    const card = el(
      'div',
      {
        className: `selectable-card ${selected ? 'selected' : ''}`,
        onClick: () => {
          state.selectedAccountId = acc.id;
          renderAccountsEverywhere();
        },
      },
      [
        el('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:8px;' }, [
          el('strong', { text: acc.name }),
          statusChip,
        ]),
        el('div', { style: 'font-size:0.8rem;color:var(--text-muted);', text: acc.notes || `Folder sesi: data/sessions/${acc.id}` }),
        el('div', { style: 'margin-top:auto;padding-top:6px;' }, [checkBtn]),
      ]
    );
    wizGrid.append(card);
  }

  // 2. Accounts Page Grid
  const pageGrid = document.getElementById('accounts-grid');
  pageGrid.replaceChildren();
  for (const acc of state.accounts) {
    const verifyBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        onClick: () => handleCheckLogin(acc.id, verifyBtn),
      },
      [icon('verified'), acc.loggedIn ? 'Verifikasi Ulang' : 'Login di Chrome']
    );

    const openFbBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-outlined btn-sm',
        onClick: async () => {
          try {
            await api(`/api/accounts/${acc.id}/open-url`, {
              method: 'POST',
              body: { url: 'https://www.facebook.com/' },
            });
            showToast('Jendela Chrome dibuka.');
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      [icon('open_in_new'), 'Buka FB']
    );

    const delBtn =
      state.accounts.length > 1
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-rose btn-sm',
              onClick: async () => {
                const ok = await confirmModal({
                  title: 'Hapus Profil Akun',
                  message: `Hapus profil "${acc.name}" beserta folder sesi Chrome-nya?`,
                  okText: 'Hapus Profil',
                });
                if (!ok) return;
                try {
                  const res = await api(`/api/accounts/${acc.id}`, { method: 'DELETE' });
                  state.accounts = res.data;
                  renderAccountsEverywhere();
                  showToast('Profil akun dihapus.');
                } catch (err) {
                  showToast(err.message, true);
                }
              },
            },
            [icon('delete')]
          )
        : null;

    pageGrid.append(
      el('div', { className: 'm3-card', style: 'display:flex;flex-direction:column;gap:12px;' }, [
        el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
          el('div', {}, [
            el('h3', { style: 'margin:0;font-size:1.05rem;', text: acc.name }),
            el('div', {
              style: 'font-size:0.82rem;color:var(--text-muted);',
              text: acc.fbName ? `Terhubung: ${acc.fbName}` : 'Belum terverifikasi',
            }),
          ]),
          acc.loggedIn
            ? el('span', { className: 'chip chip-mint', text: 'Aktif' })
            : el('span', { className: 'chip chip-peach', text: 'Belum Login' }),
        ]),
        el('p', {
          style: 'margin:0;font-size:0.83rem;color:var(--text-muted);',
          text: acc.notes || 'Sesi tersimpan lokal dan terisolasi dari akun lain.',
        }),
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;' }, [
          verifyBtn,
          openFbBtn,
          delBtn,
        ]),
      ])
    );
  }

  // 3. Scraper Account Selects
  for (const selId of ['scrape-joined-account', 'scrape-discover-account']) {
    const sel = document.getElementById(selId);
    sel.replaceChildren();
    for (const acc of state.accounts) {
      sel.append(
        el('option', {
          value: acc.id,
          selected: acc.id === state.selectedAccountId,
          text: `${acc.name}${acc.fbName ? ` (${acc.fbName})` : ''}`,
        })
      );
    }
  }
}

async function handleCheckLogin(accountId, buttonEl) {
  const prevText = buttonEl.textContent;
  buttonEl.disabled = true;
  buttonEl.textContent = 'Memeriksa Chrome...';
  try {
    const res = await api(`/api/accounts/${accountId}/check-login`, { method: 'POST' });
    state.accounts = res.accounts;
    renderAccountsEverywhere();
    if (res.data.loggedIn) {
      showToast(`Sesi aktif: ${res.data.account.fbName || res.data.account.name}`);
    } else {
      showToast('Jendela Chrome terbuka! Silakan login ke Facebook lalu klik Cek Ulang.', true);
    }
  } catch (err) {
    showToast(err.message, true);
  } finally {
    buttonEl.disabled = false;
    buttonEl.textContent = prevText;
  }
}

function renderCatalogAndWizardProducts() {
  const activeProducts = state.products.filter((p) => p.status !== 'archived');
  if (!activeProducts.some((p) => p.id === state.selectedProductId)) {
    state.selectedProductId = activeProducts[0]?.id || null;
  }

  // 1. Wizard Step 2 Product Grid
  const wizGrid = document.getElementById('wizard-product-grid');
  wizGrid.replaceChildren();

  if (activeProducts.length === 0) {
    wizGrid.append(
      el('div', { className: 'empty-col-placeholder', style: 'grid-column: 1 / -1;' }, [
        el('span', { text: 'Katalog kosong.' }),
      ])
    );
  } else {
    const hasQuickGroups =
      state.selectedScope === 'marketplace' ||
      state.wizardGroupIds.size > 0 ||
      state.groupStore.groups.some((g) => !g.isBlacklisted && g.joined);

    for (const prod of activeProducts) {
      const selected = prod.id === state.selectedProductId;
      const cleanTitle = cleanSpintaxPreview(prod.title).text;
      wizGrid.append(
        el(
          'div',
          {
            className: `selectable-card ${selected ? 'selected' : ''}`,
            onClick: () => {
              state.selectedProductId = prod.id;
              renderCatalogAndWizardProducts();
              void refreshWizardSpintaxPreview();
            },
          },
          [
            el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;' }, [
              el('strong', { text: cleanTitle }),
              el('span', { className: 'chip chip-blue', text: `${prod.photos?.length || 0} foto` }),
            ]),
            el('div', { style: 'font-weight:700;color:var(--apple-blue-text);', text: formatRupiah(prod.price) }),
            el('div', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;' }, [
              el('span', {
                style: 'font-size:0.76rem;color:var(--text-muted);',
                text: `${CONDITION_LABELS[prod.condition] || 'Baru'}${prod.location ? ` • ${prod.location}` : ''}`,
              }),
              hasQuickGroups
                ? el(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-primary btn-sm',
                      title: 'Susun & langsung jalankan memakai target terakhir',
                      onClick: (e) => {
                        e.stopPropagation();
                        void quickLaunchProduct(prod.id, true);
                      },
                    },
                    [icon('bolt'), 'Jalankan']
                  )
                : null,
            ]),
          ]
        )
      );
    }
  }
  updateStepperLabels();
  void refreshWizardSpintaxPreview();

  // 2. Full Catalog View
  const catGrid = document.getElementById('catalog-grid');
  catGrid.replaceChildren();

  if (state.products.length === 0) {
    catGrid.append(
      el('div', { className: 'm3-card', style: 'grid-column: 1 / -1; text-align:center; padding: 42px;' }, [
        icon('inventory_2'),
        el('h3', { text: 'Belum Ada Produk di Katalog' }),
        el('p', {
          style: 'color:var(--text-muted);',
          text: 'Simpan foto, harga, kategori, kondisi, dan teks Spintax produk Anda satu kali untuk dipakai berulang kali.',
        }),
      ])
    );
    return;
  }

  for (const prod of state.products) {
    const firstPhoto = prod.photos?.[0]
      ? `/media/products/${encodeURIComponent(prod.id)}/${encodeURIComponent(prod.photos[0])}`
      : null;

    const thumb = el('div', { className: 'product-thumb' }, [
      firstPhoto
        ? el('img', { src: firstPhoto, alt: prod.title, loading: 'lazy' })
        : icon('image'),
    ]);

    const isCatExpanded = state.expandedCatalogIds.has(prod.id);
    const fullDesc = prod.description || '';
    const isLongDesc = fullDesc.length > 90 || fullDesc.includes('\n');

    const body = el('div', { className: 'product-body' }, [
      el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, [
        el('span', { className: 'chip chip-mint', text: CONDITION_LABELS[prod.condition] || 'Baru' }),
        prod.category ? el('span', { className: 'chip', text: prod.category }) : null,
        el('span', { className: 'chip chip-lavender', text: `${prod.photos?.length || 0} foto` }),
      ]),
      el('strong', {
        style: isCatExpanded
          ? 'font-size:0.95rem;word-break:break-word;'
          : 'font-size:0.95rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;',
        text: cleanSpintaxPreview(prod.title).text,
      }),
      el('div', { className: 'product-price', text: formatRupiah(prod.price) }),
      fullDesc
        ? el('div', { className: 'qcard-snippet-wrap' }, [
            el('p', {
              className: `qcard-snippet-text ${isCatExpanded ? 'expanded' : 'clamped'}`,
              text: fullDesc,
            }),
            isLongDesc || prod.title.length > 70
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'reveal-inline-btn',
                    'aria-expanded': String(isCatExpanded),
                    onClick: () => {
                      if (state.expandedCatalogIds.has(prod.id)) {
                        state.expandedCatalogIds.delete(prod.id);
                      } else {
                        state.expandedCatalogIds.add(prod.id);
                      }
                      renderCatalogAndWizardProducts();
                    },
                  },
                  [
                    el('span', { text: isCatExpanded ? 'Sembunyikan' : 'Lihat lengkap' }),
                    icon('expand_more'),
                  ]
                )
              : null,
          ])
        : null,
      el('div', {
        style: 'font-size:0.8rem;color:var(--text-muted);',
        text: prod.location ? `Lokasi: ${prod.location}` : 'Lokasi mengikuti default akun',
      }),
    ]);

    const foot = el('div', { className: 'product-card-foot' }, [
      el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, [
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            title: '1-Klik jalankan memakai target terakhir',
            onClick: () => void quickLaunchProduct(prod.id, true),
          },
          [icon('bolt'), 'Jalankan']
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-tonal btn-sm',
            onClick: () => {
              state.selectedProductId = prod.id;
              renderCatalogAndWizardProducts();
              switchView('wizard');
              setWizardStep(3);
            },
          },
          ['Target']
        ),
      ]),
      el('div', { style: 'display:flex;gap:5px;flex-shrink:0;' }, [
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outlined btn-sm btn-icon-sq',
            title: 'Duplikat',
            onClick: () => openProductModal({ ...prod, id: '', photos: [], title: `${prod.title}` }),
          },
          [icon('content_copy')]
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outlined btn-sm btn-icon-sq',
            title: 'Edit',
            onClick: () => openProductModal(prod),
          },
          [icon('edit')]
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-red btn-sm btn-icon-sq',
            title: 'Hapus',
            onClick: async () => {
              const ok = await confirmModal({
                title: 'Hapus Produk',
                message: `Hapus "${cleanSpintaxPreview(prod.title).text}"?`,
                okText: 'Hapus',
              });
              if (!ok) return;
              const res = await api(`/api/products/${prod.id}`, { method: 'DELETE' });
              state.products = res.data;
              renderSidebarMeta();
              renderCatalogAndWizardProducts();
              showToast('Produk dihapus.');
            },
          },
          [icon('delete')]
        ),
      ]),
    ]);

    catGrid.append(el('article', { className: 'glass-card product-card' }, [thumb, body, foot]));
  }
}

async function refreshWizardSpintaxPreview() {
  const box = document.getElementById('wizard-spintax-box');
  const prod = state.products.find((p) => p.id === state.selectedProductId);
  if (!prod) {
    box.classList.add('hidden');
    return;
  }
  try {
    const res = await api('/api/spintax/preview', { method: 'POST', body: prod });
    box.classList.remove('hidden');
    document.getElementById('wizard-combo-badge').textContent =
      `${res.data.combinations.toLocaleString('id-ID')} kombinasi unik`;
    document.getElementById('wizard-preview-title').textContent = res.data.variant.title;
    document.getElementById('wizard-preview-desc').textContent = res.data.variant.groupCaption;
  } catch {
    box.classList.add('hidden');
  }
}

// ── Groups & Presets Rendering ──────────────────────────────────────────

function renderGroupsAndPresets() {
  const { groups, presets } = state.groupStore;

  // 1. Preset Selects (Wizard + Manual Tab)
  const wizPresetSel = document.getElementById('wizard-preset-select');
  const manPresetSel = document.getElementById('manual-preset-select');
  wizPresetSel.replaceChildren(el('option', { value: '', text: '-- Pilih dari Preset Kategori --' }));
  manPresetSel.replaceChildren(el('option', { value: '', text: '-- Atau pilih Preset yang ada --' }));

  for (const p of presets) {
    wizPresetSel.append(el('option', { value: p.id, text: `${p.name} (${p.groupIds.length} grup)` }));
    manPresetSel.append(el('option', { value: p.id, text: p.name }));
  }

  // 2. Preset Chips on Groups Page
  const chipRow = document.getElementById('preset-chips-row');
  chipRow.replaceChildren();
  chipRow.append(
    el('button', {
      type: 'button',
      className: `filter-chip ${state.activePresetId === null ? 'active' : ''}`,
      text: `Semua Grup (${groups.length})`,
      onClick: () => {
        state.activePresetId = null;
        renderGroupsAndPresets();
      },
    })
  );

  for (const p of presets) {
    chipRow.append(
      el('button', {
        type: 'button',
        className: `filter-chip ${state.activePresetId === p.id ? 'active' : ''}`,
        text: `${p.name} (${p.groupIds.length})`,
        onClick: () => {
          state.activePresetId = p.id;
          renderGroupsAndPresets();
        },
      })
    );
  }

  document
    .getElementById('btn-delete-active-preset')
    .classList.toggle('hidden', state.activePresetId === null);

  // 3. Wizard Step 3 Group Checklist
  renderWizardGroupPicker();

  // 4. Master Groups List
  renderMasterGroupsTable();
}

function renderWizardGroupPicker() {
  const pickerWrap = document.getElementById('wizard-group-picker');
  const crossWrap = document.getElementById('wrap-crosspost-toggle');
  pickerWrap.classList.toggle('hidden', state.selectedScope === 'marketplace');
  crossWrap.classList.toggle('hidden', state.selectedScope === 'groups');

  const listEl = document.getElementById('wizard-group-list');
  listEl.replaceChildren();

  const activeGroups = state.groupStore.groups.filter((g) => !g.isBlacklisted);
  const kw = state.wizardGroupSearch.toLowerCase().trim();
  const visible = kw
    ? activeGroups.filter((g) => g.name.toLowerCase().includes(kw))
    : activeGroups;

  document.getElementById('wizard-selected-group-count').textContent = String(state.wizardGroupIds.size);
  updateStepperLabels();

  if (visible.length === 0) {
    listEl.append(
      el('div', {
        style: 'grid-column:1/-1;padding:16px;text-align:center;color:var(--text-muted);font-size:0.84rem;',
        text: 'Belum ada grup. Tarik di menu Grup.',
      })
    );
    return;
  }

  for (const g of visible) {
    const cb = el('input', {
      type: 'checkbox',
      checked: state.wizardGroupIds.has(g.id),
      onChange: (e) => {
        if (e.target.checked) state.wizardGroupIds.add(g.id);
        else state.wizardGroupIds.delete(g.id);
        document.getElementById('wizard-selected-group-count').textContent = String(
          state.wizardGroupIds.size
        );
        updateStepperLabels();
      },
    });

    const badge = !g.joined
      ? el('span', { className: 'chip chip-peach', style: 'font-size:0.68rem;padding:2px 7px;', text: 'Belum Join' })
      : null;

    listEl.append(
      el('label', { className: 'group-pick-item', title: `${g.name}\n${g.url}` }, [
        cb,
        el('span', { className: 'group-pick-name', text: g.name }),
        badge,
      ])
    );
  }
}

function getFilteredMasterGroups() {
  const { groups, presets } = state.groupStore;
  const activePreset = presets.find((p) => p.id === state.activePresetId);
  const presetSet = activePreset ? new Set(activePreset.groupIds) : null;
  const q = state.groupSearch.toLowerCase().trim();

  return groups.filter((g) => {
    if (presetSet && !presetSet.has(g.id)) return false;
    if (state.groupStatusFilter === 'joined' && (g.isBlacklisted || !g.joined)) return false;
    if (state.groupStatusFilter === 'unjoined' && g.joined) return false;
    if (state.groupStatusFilter === 'blacklisted' && !g.isBlacklisted) return false;
    if (q && !g.name.toLowerCase().includes(q) && !g.url.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderMasterGroupsTable() {
  const container = document.getElementById('master-groups-list');
  container.replaceChildren();
  const visible = getFilteredMasterGroups();

  const chkAll = document.getElementById('chk-groups-all');
  const visibleCheckedCount = visible.filter((g) => state.checkedGroupIds.has(g.id)).length;
  chkAll.checked = visible.length > 0 && visibleCheckedCount === visible.length;
  chkAll.indeterminate = visibleCheckedCount > 0 && visibleCheckedCount < visible.length;

  const syncCheckedButtons = () => {
    const cnt = state.checkedGroupIds.size;
    document.getElementById('groups-checked-count').textContent = String(cnt);
    document.getElementById('btn-bulk-delete-groups').classList.toggle('hidden', cnt === 0);
    const postBtn = document.getElementById('btn-post-checked-groups');
    if (postBtn) {
      postBtn.classList.toggle('hidden', cnt === 0);
      const lbl = document.getElementById('btn-post-checked-label');
      if (lbl) lbl.textContent = `Posting (${cnt})`;
    }
  };
  syncCheckedButtons();

  const groupsStackBtn = document.getElementById('btn-toggle-groups-stack');
  if (visible.length === 0) {
    if (groupsStackBtn) groupsStackBtn.classList.add('hidden');
    container.classList.remove('is-stacked');
    container.append(
      el('div', { className: 'empty-col-placeholder' }, [
        el('span', { text: 'Belum ada grup.' }),
      ])
    );
    return;
  }

  const buildGroupRow = (g) => {
    const cb = el('input', {
      type: 'checkbox',
      checked: state.checkedGroupIds.has(g.id),
      onChange: (e) => {
        if (e.target.checked) state.checkedGroupIds.add(g.id);
        else state.checkedGroupIds.delete(g.id);
        syncCheckedButtons();
      },
    });

    const privacyBadge =
      g.privacy === 'public'
        ? el('span', { className: 'chip chip-mint', text: 'Publik' })
        : g.privacy === 'private'
          ? el('span', { className: 'chip chip-lavender', text: 'Privat' })
          : null;

    const joinBadge = g.joined
      ? el('span', { className: 'chip chip-periwinkle', text: 'Sudah Join' })
      : el('span', { className: 'chip chip-peach', text: 'Belum Join' });

    const blacklistBtn = el(
      'button',
      {
        type: 'button',
        className: g.isBlacklisted ? 'btn btn-mint btn-sm' : 'btn btn-outlined btn-sm',
        onClick: async () => {
          const res = await api(`/api/groups/${g.id}`, {
            method: 'PATCH',
            body: { isBlacklisted: !g.isBlacklisted },
          });
          state.groupStore = res.groupStore;
          renderGroupsAndPresets();
        },
      },
      [icon(g.isBlacklisted ? 'check_circle' : 'block'), g.isBlacklisted ? 'Aktifkan' : 'Blacklist']
    );

    const openChromeBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-tonal btn-sm',
        title: 'Buka grup ini di Chrome akun terpilih (misal untuk klik Gabung manual)',
        onClick: async () => {
          try {
            await api(`/api/accounts/${state.selectedAccountId}/open-url`, {
              method: 'POST',
              body: { url: g.url },
            });
            showToast(`Membuka "${g.name}" di Chrome...`);
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      [icon('open_in_browser'), g.joined ? 'Buka' : 'Buka & Gabung']
    );

    const toggleJoinedBtn = !g.joined
      ? el(
          'button',
          {
            type: 'button',
            className: 'btn btn-text btn-sm',
            onClick: async () => {
              const res = await api(`/api/groups/${g.id}`, {
                method: 'PATCH',
                body: { joined: true },
              });
              state.groupStore = res.groupStore;
              renderGroupsAndPresets();
              showToast('Status grup diubah menjadi Sudah Join.');
            },
          },
          ['Tandai Sudah Join']
        )
      : null;

    return el('div', { className: `group-row ${g.isBlacklisted ? 'blacklisted' : ''}`, style: 'background:#fff;' }, [
      cb,
      el('div', { className: 'group-row-main' }, [
        el('div', { className: 'group-row-title' }, [
          el('span', { text: g.name }),
          privacyBadge,
          joinBadge,
          g.isBlacklisted ? el('span', { className: 'chip chip-rose', text: 'Blacklist' }) : null,
        ]),
        el('div', {
          className: 'group-row-sub',
          text: `${g.url}${g.memberInfo ? ` • ${g.memberInfo}` : ''}`,
        }),
      ]),
      el('div', { style: 'display:flex;gap:6px;flex-wrap:wrap;' }, [
        toggleJoinedBtn,
        openChromeBtn,
        blacklistBtn,
      ]),
    ]);
  };

  renderStackedDeck({
    container,
    toggleBtn: groupsStackBtn,
    items: visible,
    isStacked: state.groupsStacked,
    onToggleStack: (val) => {
      state.groupsStacked = typeof val === 'boolean' ? val : !state.groupsStacked;
      renderMasterGroupsTable();
    },
    buildFullItem: buildGroupRow,
    getPeekMeta: (g) => ({
      title: g.name,
      toneClass: g.isBlacklisted ? 'peek-failed' : '',
      badgeEl: el('span', {
        className: g.joined ? 'chip chip-periwinkle' : 'chip chip-peach',
        style: 'font-size:0.68rem;padding:2px 8px;',
        text: g.joined ? 'Sudah Join' : 'Belum Join',
      }),
    }),
    moreNoun: 'grup',
  });
}

// ── 3-COLUMN KANBAN STAGE BOARD RENDERER (CARD-BY-CARD) ─────────────────

function setTextIfChanged(node, text) {
  if (!node) return;
  const str = String(text ?? '');
  if (node.textContent !== str) node.textContent = str;
}

function formatEtaShort(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `~${Math.max(1, Math.round(seconds))} dtk`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return `~${mins} mnt`;
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `~${hrs}j ${rem}m` : `~${hrs} jam`;
}

function setCol3Filter(nextFilter) {
  state.col3Filter = nextFilter;
  if (state.queue) renderQueueBoard(state.queue);
}

function renderQueueBoard(qState) {
  state.queue = qState;
  if (!qState) return;

  const isRunning = qState.status === 'running';
  const isPaused = qState.status === 'paused';
  document.getElementById('nav-running-badge').classList.toggle('hidden', !isRunning && !isPaused);

  // Product Thumbnail + Clean Title (strip raw {A|B} Spintax syntax from header)
  const rawProdTitle = qState.productTitle || 'Belum Ada Antrean';
  const parsedTitle = cleanSpintaxPreview(rawProdTitle);
  const titleHeading = document.getElementById('board-product-title');
  const titleToggleBtn = document.getElementById('btn-toggle-board-title');
  const spintaxBadge = document.getElementById('board-spintax-badge');
  setTextIfChanged(titleHeading, parsedTitle.text);
  titleHeading.classList.toggle('expanded', state.boardTitleExpanded);

  if (spintaxBadge) {
    spintaxBadge.classList.toggle('hidden', !parsedTitle.hasSpintax);
    if (parsedTitle.hasSpintax) spintaxBadge.title = `Template: ${rawProdTitle}`;
  }

  const thumbBox = document.getElementById('board-product-thumb');
  if (thumbBox) {
    const prod = state.products.find((p) => p.id === qState.productId);
    const photoUrl = prod?.photos?.[0]
      ? `/media/products/${encodeURIComponent(prod.id)}/${encodeURIComponent(prod.photos[0])}`
      : '';
    if (thumbBox.dataset.photoUrl !== photoUrl) {
      thumbBox.dataset.photoUrl = photoUrl;
      thumbBox.replaceChildren(
        photoUrl ? el('img', { src: photoUrl, alt: '' }) : icon('inventory_2')
      );
    }
  }

  if (parsedTitle.text.length > 52) {
    titleToggleBtn.classList.remove('hidden');
    titleToggleBtn.setAttribute('aria-expanded', String(state.boardTitleExpanded));
    setTextIfChanged(titleToggleBtn.firstElementChild, state.boardTitleExpanded ? 'Tutup' : 'Penuh');
  } else {
    titleToggleBtn.classList.add('hidden');
  }

  // Live Progress + ETA Calculation
  const totalCount = qState.counts.total || 0;
  const doneCount = qState.counts.done || 0;
  const skipCount = qState.counts.skipped || 0;
  const failCount = qState.counts.failed || 0;
  const procCount = qState.counts.processing || 0;
  const finishedTotal = doneCount + skipCount + failCount;
  const pctDone = totalCount > 0 ? Math.round((finishedTotal / totalCount) * 100) : 0;

  if (qState.sessionId !== state.etaSessionId) {
    state.etaSessionId = qState.sessionId;
    state.etaStartedAt = isRunning ? Date.now() : null;
    state.etaStartDone = finishedTotal;
  } else if (isRunning && !state.etaStartedAt) {
    state.etaStartedAt = Date.now();
    state.etaStartDone = finishedTotal;
  } else if (!isRunning) {
    state.etaStartedAt = null;
  }

  let etaStr = '';
  const remainingCount = Math.max(0, totalCount - finishedTotal);
  if (isRunning && remainingCount > 0 && state.etaStartedAt) {
    const completedThisRun = finishedTotal - state.etaStartDone;
    const elapsedSec = (Date.now() - state.etaStartedAt) / 1000;
    if (completedThisRun >= 2 && elapsedSec >= 4) {
      etaStr = formatEtaShort((elapsedSec / completedThisRun) * remainingCount);
    }
  }

  const subText =
    totalCount > 0
      ? `${finishedTotal}/${totalCount} (${pctDone}%)${etaStr ? ` • ${etaStr}` : ''}`
      : 'Pilih produk untuk mulai.';
  setTextIfChanged(document.getElementById('board-account-sub'), subText);

  // Update Global Multi-Segment Progress Bar
  const setSeg = (id, count) => {
    const seg = document.getElementById(id);
    if (!seg) return;
    const w = totalCount > 0 ? `${((count / totalCount) * 100).toFixed(2)}%` : '0%';
    if (seg.style.width !== w) seg.style.width = w;
  };
  setSeg('prog-seg-done', doneCount);
  setSeg('prog-seg-skipped', skipCount);
  setSeg('prog-seg-failed', failCount);
  setSeg('prog-seg-processing', procCount);

  setTextIfChanged(document.getElementById('stat-queued'), qState.counts.queued);
  setTextIfChanged(document.getElementById('stat-processing'), procCount);
  setTextIfChanged(document.getElementById('stat-done'), doneCount);
  setTextIfChanged(document.getElementById('stat-skipped'), skipCount);
  setTextIfChanged(document.getElementById('stat-failed'), failCount);

  // Toolbar Buttons
  document
    .getElementById('btn-queue-start')
    .classList.toggle('hidden', isRunning || isPaused || qState.counts.queued === 0);
  document.getElementById('btn-queue-pause').classList.toggle('hidden', !isRunning);
  document.getElementById('btn-queue-resume').classList.toggle('hidden', !isPaused);
  document.getElementById('btn-queue-stop').classList.toggle('hidden', !isRunning && !isPaused);
  document.getElementById('btn-queue-reconfigure').disabled = isRunning || isPaused;

  const newBatchBtn = document.getElementById('btn-new-batch');
  if (newBatchBtn) {
    newBatchBtn.classList.toggle('hidden', isRunning || isPaused || totalCount === 0);
  }

  const retryFailedBtn = document.getElementById('btn-queue-retry-failed');
  if (retryFailedBtn) {
    retryFailedBtn.classList.toggle('hidden', failCount === 0);
    setTextIfChanged(document.getElementById('btn-retry-failed-label'), `Ulangi Gagal (${failCount})`);
  }

  // Floating Center-Bottom Wait Pill
  const banner = document.getElementById('board-wait-banner');
  if (qState.waitBanner) {
    banner.classList.remove('is-hidden');
    setTextIfChanged(document.getElementById('wait-banner-title'), qState.waitBanner.label);
    const mins = Math.floor(qState.waitBanner.remainingSec / 60);
    const secs = qState.waitBanner.remainingSec % 60;
    setTextIfChanged(
      document.getElementById('wait-banner-timer'),
      `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    );
  } else {
    banner.classList.add('is-hidden');
  }

  const queuedCards = qState.cards.filter((c) => c.column === 'queued');
  const rawProcessingCards = qState.cards.filter((c) => c.column === 'processing');
  if (
    state.focusedProcessingId &&
    !rawProcessingCards.some((c) => c.id === state.focusedProcessingId)
  ) {
    state.focusedProcessingId = null;
  }
  const processingCards = rawProcessingCards.slice().sort((a, b) => {
    const manDiff = Number(Boolean(b.awaitingManualPublish)) - Number(Boolean(a.awaitingManualPublish));
    if (manDiff !== 0) return manDiff;
    const focDiff =
      Number(b.id === state.focusedProcessingId) - Number(a.id === state.focusedProcessingId);
    return focDiff;
  });

  const finishedCards = qState.cards
    .filter((c) => c.column === 'finished')
    .slice()
    .reverse();

  // Sync Column 3 Status Filter Bar & Clickable Stat Pills
  const filterBar = document.getElementById('col3-filter-bar');
  if (filterBar) {
    filterBar.classList.toggle('hidden', finishedCards.length === 0);
    const filterCounts = {
      all: finishedCards.length,
      done: doneCount,
      skipped: skipCount,
      failed: failCount,
    };
    const filterNames = { all: 'Semua', done: 'Berhasil', skipped: 'Skip', failed: 'Gagal' };
    filterBar.querySelectorAll('.col3-chip').forEach((chip) => {
      const key = chip.dataset.col3Filter;
      chip.classList.toggle('active', state.col3Filter === key);
      setTextIfChanged(chip, `${filterNames[key]} ${filterCounts[key]}`);
    });
  }
  document.querySelectorAll('.stat-clickable[data-col3-filter]').forEach((pill) => {
    pill.classList.toggle('filter-active', state.col3Filter === pill.dataset.col3Filter);
  });

  const visibleFinishedCards =
    state.col3Filter === 'all'
      ? finishedCards
      : finishedCards.filter((c) => c.outcome === state.col3Filter);

  const maxTabs = Math.min(
    5,
    Math.max(1, Number(qState.maxConcurrentTabs || state.settings.maxConcurrentTabs) || 1)
  );
  const isMultiProc = processingCards.length > 1;

  setTextIfChanged(document.getElementById('col-count-queued'), queuedCards.length);
  setTextIfChanged(
    document.getElementById('col-count-processing'),
    maxTabs > 1 ? `${processingCards.length}/${maxTabs}` : String(processingCards.length)
  );
  setTextIfChanged(
    document.getElementById('col-count-finished'),
    state.col3Filter === 'all'
      ? String(finishedCards.length)
      : `${visibleFinishedCards.length}/${finishedCards.length}`
  );

  // Per-Column Structural Diff Keys
  const queuedKey = `${state.queueStacked ? 1 : 0}|${queuedCards
    .map((c) => `${c.id}:${c.previewText}`)
    .join('~')}`;
  const processingKey = `${qState.status}|${state.processingStacked ? 1 : 0}|${isMultiProc ? 'multi' : 'single'}|${state.focusedProcessingId || ''}|${queuedCards[0]?.id || 'none'}|${finishedCards.length > 0 ? 1 : 0}|${processingCards
    .map((c) => `${c.id}:${c.awaitingManualPublish ? 1 : 0}`)
    .join('~')}`;
  const finishedKey = `${state.col3Filter}|${state.finishedStacked ? 1 : 0}|${visibleFinishedCards
    .map((c) => `${c.id}:${c.outcome}:${c.postUrl || ''}`)
    .join('~')}`;

  if (queuedKey !== state.colRenderKeys.queued) {
    state.colRenderKeys.queued = queuedKey;
    const colQueued = document.getElementById('col-body-queued');
    const queueStackBtn = document.getElementById('btn-toggle-queue-stack');
    colQueued.replaceChildren();
    if (queuedCards.length === 0) {
      if (queueStackBtn) queueStackBtn.classList.add('hidden');
      colQueued.classList.remove('is-stacked');
      colQueued.append(
        el('div', { className: 'empty-col-placeholder' }, [
          icon('inbox'),
          el('span', { text: 'Kosong' }),
        ])
      );
    } else {
      renderStackedDeck({
        container: colQueued,
        toggleBtn: queueStackBtn,
        items: queuedCards,
        isStacked: state.queueStacked,
        onToggleStack: (val) => toggleQueueStackMode(val),
        buildFullItem: buildKanbanCard,
        getPeekMeta: (c) => ({
          title: `#${String(c.order).padStart(2, '0')} • ${c.targetName}`,
          toneClass: '',
          badgeEl: el('span', {
            className: c.type === 'marketplace' ? 'chip chip-blue' : 'chip chip-purple',
            style: 'font-size:0.68rem;padding:2px 8px;',
            text: c.type === 'marketplace' ? 'Marketplace' : 'Grup',
          }),
        }),
      });
    }
  }

  if (processingKey !== state.colRenderKeys.processing) {
    state.colRenderKeys.processing = processingKey;
    const colProcessing = document.getElementById('col-body-processing');
    const procStackBtn = document.getElementById('btn-toggle-processing-stack');
    colProcessing.classList.toggle('multi-processing', isMultiProc);
    colProcessing.replaceChildren();

    if (processingCards.length > 0) {
      renderStackedDeck({
        container: colProcessing,
        toggleBtn: procStackBtn,
        items: processingCards,
        isStacked: state.processingStacked,
        onToggleStack: (val) => toggleProcessingStackMode(val),
        onPeekClick: (c) => {
          state.focusedProcessingId = c.id;
          renderQueueBoard(state.queue);
        },
        buildFullItem: (c) => buildKanbanCard(c, { isMultiProcessing: isMultiProc }),
        getPeekMeta: (c) => ({
          title: `#${String(c.order).padStart(2, '0')} • ${c.targetName}`,
          toneClass: '',
          badgeEl: el('span', {
            className: 'chip chip-blue peek-percent-pill',
            'data-peek-percent': c.id,
            style: 'font-size:0.68rem;padding:2px 8px;',
            text: `${c.percent || 10}%`,
          }),
        }),
      });
    } else if (queuedCards.length > 0) {
      if (procStackBtn) procStackBtn.classList.add('hidden');
      colProcessing.classList.remove('is-stacked');
      const nextCard = queuedCards[0];
      colProcessing.append(
        el('article', { className: 'process-standby-card' }, [
          el('div', { className: 'qcard-top' }, [
            el('div', {}, [
              el('div', { className: 'process-standby-eyebrow' }, [
                icon(isPaused ? 'pause_circle' : isRunning ? 'hourglass_top' : 'play_circle'),
                el('span', {
                  text: isPaused
                    ? 'Dijeda'
                    : isRunning
                      ? `Berikutnya • #${String(nextCard.order).padStart(2, '0')}`
                      : `Siap • #${String(nextCard.order).padStart(2, '0')}`,
                }),
              ]),
              el('div', {
                className: 'qcard-name',
                style: 'margin-top:4px;',
                text: nextCard.targetName,
              }),
            ]),
            el('span', {
              className: nextCard.type === 'marketplace' ? 'chip chip-blue' : 'chip chip-purple',
              text: nextCard.type === 'marketplace' ? 'Marketplace' : 'Grup',
            }),
          ]),
          el('div', { className: 'qcard-snippet-wrap' }, [
            el('p', {
              className: 'qcard-snippet-text expanded',
              text: nextCard.previewText || '',
            }),
          ]),
          el('div', { className: 'qcard-status-line' }, [
            icon('schedule'),
            el('span', {
              id: 'proc-standby-status',
              className: 'qcard-status-text',
              text: isRunning ? 'Menyiapkan...' : 'Siap mulai',
            }),
          ]),
        ])
      );
    } else {
      if (procStackBtn) procStackBtn.classList.add('hidden');
      colProcessing.classList.remove('is-stacked');
      colProcessing.append(
        el('div', { className: 'empty-col-placeholder' }, [
          icon(finishedCards.length > 0 ? 'verified' : 'hourglass_empty'),
          el('span', {
            text: finishedCards.length > 0 ? `Selesai (${finishedCards.length})` : 'Siap',
          }),
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-tonal btn-sm',
              onClick: () => setWizardStep(2),
            },
            [icon('add'), 'Kloter Baru']
          ),
        ])
      );
    }
  }

  if (finishedKey !== state.colRenderKeys.finished) {
    state.colRenderKeys.finished = finishedKey;
    const colFinished = document.getElementById('col-body-finished');
    const finStackBtn = document.getElementById('btn-toggle-finished-stack');
    colFinished.replaceChildren();
    if (visibleFinishedCards.length === 0) {
      if (finStackBtn) finStackBtn.classList.add('hidden');
      colFinished.classList.remove('is-stacked');
      colFinished.append(
        el('div', { className: 'empty-col-placeholder' }, [
          icon('task_alt'),
          el('span', { text: state.col3Filter === 'all' ? 'Belum ada hasil' : 'Kosong di filter ini' }),
        ])
      );
    } else {
      const effectiveFinStacked = state.col3Filter === 'all' ? state.finishedStacked : false;
      renderStackedDeck({
        container: colFinished,
        toggleBtn: state.col3Filter === 'all' ? finStackBtn : null,
        items: visibleFinishedCards,
        isStacked: effectiveFinStacked,
        onToggleStack: (val) => toggleFinishedStackMode(val),
        buildFullItem: buildKanbanCard,
        getPeekMeta: (c) => ({
          title: `#${String(c.order).padStart(2, '0')} • ${c.targetName}`,
          toneClass:
            c.outcome === 'done'
              ? 'peek-done'
              : c.outcome === 'skipped'
                ? 'peek-skipped'
                : 'peek-failed',
          badgeEl: el('span', {
            className:
              c.outcome === 'done'
                ? 'chip chip-green'
                : c.outcome === 'skipped'
                  ? 'chip chip-amber'
                  : 'chip chip-red',
            style: 'font-size:0.68rem;padding:2px 8px;',
            text: c.outcome === 'done' ? 'Berhasil' : c.outcome === 'skipped' ? 'Skip' : 'Gagal',
          }),
        }),
      });
      if (state.col3Filter !== 'all' && finStackBtn) {
        finStackBtn.classList.add('hidden');
      }
    }
  }

  // In-Place Patching of dynamic step labels, progress bars & stacked peek percentages
  for (const card of qState.cards) {
    const peekPctNode = document.querySelector(`[data-peek-percent="${card.id}"]`);
    if (peekPctNode) setTextIfChanged(peekPctNode, `${card.percent || 10}%`);
    const cardNode = document.querySelector(`.queue-card[data-card-id="${card.id}"]`);
    if (!cardNode) continue;
    const statusTextNode = cardNode.querySelector('.qcard-status-text');
    if (statusTextNode) setTextIfChanged(statusTextNode, formatStatusOrError(card.stepLabel));
    const fillNode = cardNode.querySelector('.progress-fill');
    if (fillNode) {
      const targetWidth = `${card.percent || 15}%`;
      if (fillNode.style.width !== targetWidth) fillNode.style.width = targetWidth;
    }
  }

  // Patch Column 2 Standby status line in-place
  const standbyStatusEl = document.getElementById('proc-standby-status');
  if (standbyStatusEl) {
    const standbyMsg = qState.waitBanner
      ? qState.waitBanner.type === 'cooling_break'
        ? `Break • ${qState.waitBanner.remainingSec} dtk`
        : `Jeda • ${qState.waitBanner.remainingSec} dtk`
      : isPaused
        ? 'Dijeda'
        : isRunning
          ? 'Menyiapkan...'
          : 'Siap mulai';
    setTextIfChanged(standbyStatusEl, standbyMsg);
  }
}

function toggleQueueStackMode(forceValue) {
  state.queueStacked = typeof forceValue === 'boolean' ? forceValue : !state.queueStacked;
  if (state.queue) renderQueueBoard(state.queue);
}

function toggleProcessingStackMode(forceValue) {
  state.processingStacked =
    typeof forceValue === 'boolean' ? forceValue : !state.processingStacked;
  if (state.queue) renderQueueBoard(state.queue);
}

function toggleFinishedStackMode(forceValue) {
  state.finishedStacked = typeof forceValue === 'boolean' ? forceValue : !state.finishedStacked;
  if (state.queue) renderQueueBoard(state.queue);
}

function buildKanbanCard(card, opts) {
  const isMultiProcessing = Boolean(opts && typeof opts === 'object' && opts.isMultiProcessing);
  let stateClass = '';
  if (card.column === 'processing') stateClass = 'state-processing';
  else if (card.outcome === 'done') stateClass = 'state-done';
  else if (card.outcome === 'skipped') stateClass = 'state-skipped';
  else if (card.outcome === 'failed') stateClass = 'state-failed';

  const typeBadge =
    card.type === 'marketplace'
      ? el('span', { className: 'chip chip-periwinkle', text: 'Marketplace' })
      : el('span', { className: 'chip chip-lavender', text: 'Grup FB' });

  const outcomeBadge =
    card.outcome === 'done'
      ? el('span', { className: 'chip chip-mint', text: 'Berhasil' })
      : card.outcome === 'skipped'
        ? el('span', { className: 'chip chip-peach', text: 'Di-Skip' })
        : card.outcome === 'failed'
          ? el('span', { className: 'chip chip-rose', text: 'Gagal' })
          : null;

  const progressSection =
    card.column === 'processing'
      ? el('div', { className: 'progress-track' }, [
          el('div', { className: 'progress-fill', style: `width: ${card.percent || 15}%` }),
        ])
      : null;

  // Inline Reveal & Hide for long Spintax text (Single Column 2 card reveals full text; 2-5 parallel cards stay compact)
  const fullText = card.previewText || '';
  const isSingleProcessingCard = card.column === 'processing' && !isMultiProcessing;
  const isTextLong = !isSingleProcessingCard && (fullText.length > 80 || fullText.includes('\n'));
  const isExpanded = isSingleProcessingCard || state.expandedCardIds.has(card.id);
  const textP = el('p', {
    className: `qcard-snippet-text ${isExpanded ? 'expanded' : 'clamped'}`,
    text: fullText,
  });

  const snippetBlock = el('div', { className: 'qcard-snippet-wrap' }, [
    textP,
    isTextLong
      ? el(
          'button',
          {
            type: 'button',
            className: 'reveal-inline-btn',
            'aria-expanded': String(isExpanded),
            onClick: (e) => {
              const btn = e.currentTarget;
              const nowExpanded = !state.expandedCardIds.has(card.id);
              if (nowExpanded) state.expandedCardIds.add(card.id);
              else state.expandedCardIds.delete(card.id);
              textP.className = `qcard-snippet-text ${nowExpanded ? 'expanded' : 'clamped'}`;
              btn.setAttribute('aria-expanded', String(nowExpanded));
              btn.firstElementChild.textContent = nowExpanded ? 'Sembunyikan' : 'Lihat teks';
            },
          },
          [
            el('span', { text: isExpanded ? 'Sembunyikan' : 'Lihat teks' }),
            icon('expand_more'),
          ]
        )
      : null,
  ]);

  const actions = [];

  if (card.column === 'queued') {
    actions.push(
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-outlined btn-sm',
          title: 'Acak ulang variasi Spintax kartu ini',
          onClick: () => api(`/api/queue/cards/${card.id}/reroll`, { method: 'POST' }),
        },
        [icon('casino'), 'Acak']
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-rose btn-sm',
          onClick: () => api(`/api/queue/cards/${card.id}/skip`, { method: 'POST' }),
        },
        [icon('skip_next'), 'Lewati']
      )
    );
  }

  if (card.column === 'processing' && card.awaitingManualPublish) {
    actions.push(
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-mint btn-sm',
          onClick: () => api(`/api/queue/cards/${card.id}/confirm`, { method: 'POST' }),
        },
        [icon('check_circle'), 'Sudah Saya Klik Terbitkan ✓']
      )
    );
  }

  if (card.column === 'finished') {
    const urlToOpen = card.postUrl || card.targetUrl;
    if (urlToOpen) {
      actions.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-outlined btn-sm',
            title: 'Buka halaman grup ini langsung di jendela Chrome akun bot',
            onClick: async () => {
              const accId = state.queue?.accountId || state.selectedAccountId || 'akun-utama';
              try {
                await api(`/api/accounts/${encodeURIComponent(accId)}/open-url`, {
                  method: 'POST',
                  body: { url: urlToOpen },
                });
                showToast(`Membuka "${card.targetName}" di Chrome...`);
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          [icon('open_in_browser'), 'Buka Chrome']
        )
      );
    }
    if (card.outcome === 'failed' || card.outcome === 'skipped') {
      actions.push(
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-tonal btn-sm',
            onClick: async () => {
              try {
                await api(`/api/queue/cards/${card.id}/retry`, { method: 'POST' });
                showToast(`Mengulang kartu "${card.targetName}"...`);
              } catch (err) {
                showToast(err.message, true);
              }
            },
          },
          [icon('refresh'), 'Ulangi Card Ini']
        )
      );
    }
  }

  return el(
    'article',
    {
      className: `queue-card ${stateClass}`,
      'data-card-id': card.id,
    },
    [
      el('div', { className: 'qcard-top' }, [
        el('div', {}, [
          el('div', { className: 'qcard-order', text: `#${String(card.order).padStart(2, '0')}` }),
          el('div', { className: 'qcard-name', text: card.targetName }),
        ]),
        el('div', { style: 'display:flex;gap:5px;flex-wrap:wrap;' }, [typeBadge, outcomeBadge]),
      ]),
      snippetBlock,
      progressSection,
      el(
        'div',
        {
          className: `qcard-status-line ${card.outcome === 'failed' ? 'status-error-box' : ''}`,
          title:
            card.outcome === 'failed' && stripAnsi(card.stepLabel) !== formatStatusOrError(card.stepLabel)
              ? `Detail teknis:\n${stripAnsi(card.stepLabel)}`
              : '',
        },
        [
          icon(
            card.column === 'processing'
              ? 'autorenew'
              : card.outcome === 'done'
                ? 'task_alt'
                : card.outcome === 'failed'
                  ? 'error'
                  : 'schedule'
          ),
          el('span', { className: 'qcard-status-text', text: formatStatusOrError(card.stepLabel) }),
        ]
      ),
      actions.length > 0 ? el('div', { className: 'qcard-actions' }, actions) : null,
    ]
  );
}

// ── Settings Presets & Stacked History Renderer ─────────────────────────

const BUILTIN_SETTING_PRESETS = [
  {
    id: 'turbo_5tab',
    name: 'Super Cepat 5 Tab (5–10s)',
    values: {
      delayActionMinMs: 500,
      delayActionMaxMs: 1100,
      delayGroupMinSec: 5,
      delayGroupMaxSec: 10,
      coolingBreakEvery: 0,
      coolingBreakSec: 120,
      cooldownHours: 24,
      executionMode: 'autopost',
      maxConcurrentTabs: 5,
    },
  },
  {
    id: 'turbo',
    name: 'Turbo 1 Tab (5–10s)',
    values: {
      delayActionMinMs: 500,
      delayActionMaxMs: 1100,
      delayGroupMinSec: 5,
      delayGroupMaxSec: 10,
      coolingBreakEvery: 0,
      coolingBreakSec: 120,
      cooldownHours: 24,
      executionMode: 'autopost',
      maxConcurrentTabs: 1,
    },
  },
  {
    id: 'fast_stable',
    name: 'Cepat Stabil (15–30s)',
    values: {
      delayActionMinMs: 900,
      delayActionMaxMs: 1800,
      delayGroupMinSec: 15,
      delayGroupMaxSec: 30,
      coolingBreakEvery: 12,
      coolingBreakSec: 150,
      cooldownHours: 24,
      executionMode: 'autopost',
      maxConcurrentTabs: 1,
    },
  },
  {
    id: 'safe_standard',
    name: 'Standar Aman (55–110s)',
    values: {
      delayActionMinMs: 1400,
      delayActionMaxMs: 3200,
      delayGroupMinSec: 55,
      delayGroupMaxSec: 110,
      coolingBreakEvery: 5,
      coolingBreakSec: 240,
      cooldownHours: 24,
      executionMode: 'autopost',
      maxConcurrentTabs: 1,
    },
  },
  {
    id: 'semi_auto',
    name: 'Semi-Auto Cek Manual',
    values: {
      delayActionMinMs: 1400,
      delayActionMaxMs: 3000,
      delayGroupMinSec: 30,
      delayGroupMaxSec: 60,
      coolingBreakEvery: 0,
      coolingBreakSec: 180,
      cooldownHours: 24,
      executionMode: 'autofill',
      maxConcurrentTabs: 1,
    },
  },
];

function loadCustomSettingPresets() {
  try {
    const raw = window.localStorage.getItem('fb_studio_setting_presets');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomSettingPresets(list) {
  window.localStorage.setItem('fb_studio_setting_presets', JSON.stringify(list));
}

function matchesSettingPreset(presetValues, currentSettings) {
  if (!presetValues || !currentSettings) return false;
  return (
    Number(currentSettings.delayActionMinMs) === Number(presetValues.delayActionMinMs) &&
    Number(currentSettings.delayActionMaxMs) === Number(presetValues.delayActionMaxMs) &&
    Number(currentSettings.delayGroupMinSec) === Number(presetValues.delayGroupMinSec) &&
    Number(currentSettings.delayGroupMaxSec) === Number(presetValues.delayGroupMaxSec) &&
    Number(currentSettings.coolingBreakEvery) === Number(presetValues.coolingBreakEvery) &&
    Number(currentSettings.maxConcurrentTabs || 1) === Number(presetValues.maxConcurrentTabs || 1) &&
    currentSettings.executionMode === presetValues.executionMode
  );
}

function renderSettingsPresetsBar() {
  const row = document.getElementById('settings-presets-row');
  if (!row) return;
  row.replaceChildren();

  const customs = loadCustomSettingPresets();
  const allPresets = [
    ...BUILTIN_SETTING_PRESETS.map((p) => ({ ...p, builtin: true })),
    ...customs.map((p) => ({ ...p, builtin: false })),
  ];

  for (const preset of allPresets) {
    const isActive = matchesSettingPreset(preset.values, state.settings);
    const applyBtn = el(
      'button',
      {
        type: 'button',
        className: 'preset-pill-btn',
        onClick: async () => {
          try {
            const res = await api('/api/settings', {
              method: 'PUT',
              body: preset.values,
            });
            state.settings = res.data;
            renderSidebarMeta();
            renderSettingsAndHistory();
            showToast(`Preset setelan "${preset.name}" diterapkan!`);
          } catch (err) {
            showToast(err.message, true);
          }
        },
      },
      [icon(preset.builtin ? 'tune' : 'bookmark'), preset.name]
    );

    const delBtn = !preset.builtin
      ? el(
          'button',
          {
            type: 'button',
            className: 'preset-pill-del',
            title: 'Hapus preset kustom ini',
            onClick: () => {
              const next = loadCustomSettingPresets().filter((c) => c.id !== preset.id);
              saveCustomSettingPresets(next);
              renderSettingsPresetsBar();
              showToast('Preset setelan kustom dihapus.');
            },
          },
          ['✕']
        )
      : null;

    row.append(
      el('div', { className: `preset-pill-wrap ${isActive ? 'active' : ''}` }, [applyBtn, delBtn])
    );
  }
}

function renderSettingsAndHistory() {
  const s = state.settings;
  document.getElementById('set-action-min').value = s.delayActionMinMs ?? 1400;
  document.getElementById('set-action-max').value = s.delayActionMaxMs ?? 3200;
  document.getElementById('set-group-min').value = s.delayGroupMinSec ?? 55;
  document.getElementById('set-group-max').value = s.delayGroupMaxSec ?? 110;
  document.getElementById('set-break-every').value = s.coolingBreakEvery ?? 5;
  document.getElementById('set-break-sec').value = s.coolingBreakSec ?? 240;
  document.getElementById('set-cooldown-hours').value = s.cooldownHours ?? 24;
  document.getElementById('set-default-mode').value = s.executionMode || 'autofill';
  syncQuickDelayInputs();
  renderSettingsPresetsBar();

  const list = document.getElementById('history-list');
  const histStackBtn = document.getElementById('btn-toggle-history-stack');
  const histCountBadge = document.getElementById('history-count-badge');
  const items = state.history.slice(0, 100);

  if (histCountBadge) histCountBadge.textContent = String(state.history.length);
  list.replaceChildren();

  if (!items.length) {
    if (histStackBtn) histStackBtn.classList.add('hidden');
    list.classList.remove('is-stacked');
    list.append(el('div', { className: 'empty-col-placeholder', text: 'Belum ada catatan riwayat eksekusi.' }));
    return;
  }

  const buildHistoryCard = (h) => {
    const badgeClass =
      h.status === 'done' ? 'chip-mint' : h.status === 'skipped' ? 'chip-peach' : 'chip-rose';
    const stateClass =
      h.status === 'done' ? 'state-done' : h.status === 'skipped' ? 'state-skipped' : 'state-failed';
    const timeStr = new Date(h.at).toLocaleString('id-ID', {
      dateStyle: 'short',
      timeStyle: 'short',
    });

    const rawCleanMsg = stripAnsi(h.message || '');
    const friendlyMsg = formatStatusOrError(h.message || '');
    const hasTechDetail = rawCleanMsg && rawCleanMsg !== friendlyMsg;
    const fullHeadline = `${h.targetName} — ${cleanSpintaxPreview(h.productTitle || '').text}`;
    const isLong = fullHeadline.length > 75 || friendlyMsg.length > 95 || hasTechDetail;
    const isExp = state.expandedHistoryIds.has(h.id);
    const displayedHistoryText =
      isExp && hasTechDetail
        ? `${timeStr} • ${friendlyMsg}\n\nLog teknis: ${rawCleanMsg}`
        : `${timeStr} • ${friendlyMsg}`;

    return el('article', { className: `history-item ${stateClass}` }, [
      el('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:10px;' }, [
        el('strong', {
          style: isExp
            ? 'word-break:break-word;'
            : 'display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical;overflow:hidden;',
          text: fullHeadline,
        }),
        el('span', { className: `chip ${badgeClass}`, text: h.status.toUpperCase() }),
      ]),
      el('div', { className: 'qcard-snippet-wrap' }, [
        el('p', {
          className: `qcard-snippet-text ${isExp ? 'expanded' : 'clamped'}`,
          text: displayedHistoryText,
        }),
        isLong
          ? el(
              'button',
              {
                type: 'button',
                className: 'reveal-inline-btn',
                'aria-expanded': String(isExp),
                onClick: () => {
                  if (state.expandedHistoryIds.has(h.id)) state.expandedHistoryIds.delete(h.id);
                  else state.expandedHistoryIds.add(h.id);
                  renderSettingsAndHistory();
                },
              },
              [el('span', { text: isExp ? 'Sembunyikan' : 'Lihat detail' }), icon('expand_more')]
            )
          : null,
      ]),
    ]);
  };

  renderStackedDeck({
    container: list,
    toggleBtn: histStackBtn,
    items,
    isStacked: state.historyStacked,
    onToggleStack: (val) => {
      state.historyStacked = typeof val === 'boolean' ? val : !state.historyStacked;
      renderSettingsAndHistory();
    },
    buildFullItem: buildHistoryCard,
    getPeekMeta: (h) => ({
      title: `${h.targetName}`,
      toneClass:
        h.status === 'done'
          ? 'peek-done'
          : h.status === 'skipped'
            ? 'peek-skipped'
            : 'peek-failed',
      badgeEl: el('span', {
        className:
          h.status === 'done' ? 'chip chip-mint' : h.status === 'skipped' ? 'chip chip-peach' : 'chip chip-rose',
        style: 'font-size:0.68rem;padding:2px 8px;',
        text: h.status.toUpperCase(),
      }),
    }),
    moreNoun: 'catatan riwayat',
  });
}

// ── Product Create/Edit Modal + Templates + Smart Spintax Logic ─────────

const BUILTIN_PRODUCT_TEMPLATES = [
  {
    id: 'tpl_gadget_bnib',
    name: 'HP / Gadget Baru (BNIB)',
    values: {
      condition: 'new',
      category: 'Telepon seluler',
      meetupPublic: true,
      description: `{Ready|Bismillah dijual|Ready stok} {judul}
Kondisi: {Baru Segel Resmi (BNIB)|100% Baru Brand New In Box|Baru Segel Original}
Harga: {harga} ({Nego tipis sopan|Nego bensin halus|Siap nego tipis})

• {Barang dijamin original & segel utuh|Segel resmi belum dibuka, siap garansi}
• {Bisa cek unit langsung saat ketemuan sampai cocok|Siap cek sepuasnya pas COD}
• {COD area|Lokasi ketemuan sekitar} {lokasi}

{Minat serius langsung inbox / WA|Fast respon chat FB atau WA}:`,
    },
  },
  {
    id: 'tpl_gadget_second',
    name: 'Gadget Bekas / Like New',
    values: {
      condition: 'used_like_new',
      category: 'Telepon seluler',
      meetupPublic: true,
      description: `{Dijual|Ready unit pilihan|Permisi numpang lapak,} {judul}
Harga: {harga} ({Nego tipis sopan|Nego halus setelah cek|Bisa nego tipis})

• Kondisi {mulus terawat siap pakai|fisik cakep, semua fungsi normal 100%}
• {Bebas kendala, siap cek sepuasnya saat COD|Semua fitur aman lancar tanpa minus berarti}
• {Utamakan COD area|Siap ketemuan sekitar} {lokasi}

{Minat serius langsung inbox / WA|Tanya detail atau janji COD silakan hubungi}:`,
    },
  },
  {
    id: 'tpl_elektronik_umum',
    name: 'Barang Umum / Elektronik',
    values: {
      condition: 'used_good',
      category: 'Elektronik & Komputer',
      meetupPublic: true,
      description: `{Halo kak, dijual|Permisi admin, mau jual|Ready} {judul}
Kondisi: {kondisi} • Harga: {harga}

• {Barang terawat & sesuai foto asli|Kondisi aman normal siap pakai}
• {Bisa cek langsung di tempat / COD sekitar|Lokasi COD area} {lokasi}
• {Nego tipis buat yang serius|Siapa cepat dia dapat}

{Silakan inbox atau hubungi WA|Minat serius langsung chat / WA}:`,
    },
  },
  {
    id: 'tpl_jual_cepat',
    name: 'Jual Cepat / BU',
    values: {
      condition: '',
      category: '',
      meetupPublic: true,
      description: `{Jual cepat|Lepas cepat|Dijual pemakaian pribadi} {judul}
Harga cuma {harga} ({nego tipis di tempat|siapa cepat dia dapat})!

• {Kondisi aman normal tinggal pakai|Silakan cek langsung sepuasnya saat ketemuan}
• {Utamakan COD sekitar|Lokasi ketemuan area} {lokasi}

{Langsung inbox atau WA buat janji ketemuan|Serius langsung hubungi}:`,
    },
  },
];

function loadCustomProductTemplates() {
  try {
    const raw = window.localStorage.getItem('fb_studio_product_templates');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomProductTemplates(list) {
  window.localStorage.setItem('fb_studio_product_templates', JSON.stringify(list));
}

function extractPhoneFromText(text) {
  if (!text) return '';
  const match = String(text).match(/(?:\+62|62|0)8\d[\d\s-]{7,14}/);
  return match ? match[0].trim() : '';
}

function expandSpintaxClient(text) {
  if (!text) return '';
  let result = String(text);
  const pattern = /\{([^{}|]*\|[^{}]*)\}/g;
  let safety = 0;
  while (pattern.test(result) && safety < 40) {
    safety += 1;
    result = result.replace(pattern, (_m, group) => {
      const opts = group.split('|');
      return opts[Math.floor(Math.random() * opts.length)];
    });
  }
  return result;
}

function estimateCombosClient(text) {
  if (!text) return 1;
  let work = String(text);
  const pattern = /\{([^{}|]*\|[^{}]*)\}/g;
  let safety = 0;
  while (pattern.test(work) && safety < 40) {
    safety += 1;
    work = work.replace(pattern, (_m, group) => {
      const opts = group.split('|');
      let sum = 0;
      for (const opt of opts) {
        const sub = [...opt.matchAll(/<<(\d+)>>/g)].map((x) => Number(x[1]));
        sum += sub.reduce((a, b) => a * b, 1);
      }
      return `<<${Math.min(sum, 999999)}>>`;
    });
  }
  const top = [...work.matchAll(/<<(\d+)>>/g)].map((x) => Number(x[1]));
  return Math.min(999999, top.reduce((a, b) => a * b, 1));
}

function updateModalSpintaxLivePreview() {
  const rawTitle = document.getElementById('prod-title')?.value || '';
  const rawDesc = document.getElementById('prod-description')?.value || '';
  const rawPrice = document.getElementById('prod-price')?.value || '0';
  const rawLoc = document.getElementById('prod-location')?.value || 'Kota Anda';
  const condKey = document.getElementById('prod-condition')?.value || 'new';
  const catVal = document.getElementById('prod-category')?.value || '';

  const totalCombos = Math.min(
    999999,
    estimateCombosClient(rawTitle) * estimateCombosClient(rawDesc)
  );
  const comboChip = document.getElementById('prod-modal-combo-chip');
  if (comboChip) {
    comboChip.textContent = `${totalCombos.toLocaleString('id-ID')} variasi unik`;
  }

  const box = document.getElementById('prod-modal-spintax-box');
  if (!box || box.classList.contains('hidden')) return;

  const priceFmt = formatRupiah(rawPrice);
  const condLbl = CONDITION_LABELS[condKey] || 'Baru';
  const replaceVars = (str, resolvedTitle = '') =>
    String(str).replace(/\{([a-zA-Z_]+)\}/g, (full, k) => {
      const key = k.toLowerCase();
      if (key === 'judul' || key === 'nama') return resolvedTitle;
      if (key === 'harga') return priceFmt;
      if (key === 'lokasi') return rawLoc;
      if (key === 'kondisi') return condLbl;
      if (key === 'kategori') return catVal;
      return full;
    });

  const sampleTitle = expandSpintaxClient(replaceVars(rawTitle, '')).trim() || '(Judul belum diisi)';
  const sampleDesc = expandSpintaxClient(replaceVars(rawDesc, sampleTitle)).trim() || '(Deskripsi belum diisi)';

  document.getElementById('prod-modal-preview-title').textContent = sampleTitle;
  document.getElementById('prod-modal-preview-body').textContent = sampleDesc;
}

function applyProductTemplateToModal(tpl) {
  const v = tpl.values || {};
  const descEl = document.getElementById('prod-description');
  const existingPhone =
    extractPhoneFromText(descEl.value) || window.localStorage.getItem('fb_studio_last_wa') || '';

  if (v.condition) document.getElementById('prod-condition').value = v.condition;
  if (v.category) document.getElementById('prod-category').value = v.category;
  if (v.location) document.getElementById('prod-location').value = v.location;
  if (v.crosspostKeywords) document.getElementById('prod-keywords').value = v.crosspostKeywords;

  if (typeof v.meetupPublic === 'boolean') {
    document.getElementById('prod-meetup-public').checked = v.meetupPublic;
  }
  if (typeof v.meetupDoorPickup === 'boolean') {
    document.getElementById('prod-meetup-pickup').checked = v.meetupDoorPickup;
  }
  if (typeof v.meetupDoorDropoff === 'boolean') {
    document.getElementById('prod-meetup-dropoff').checked = v.meetupDoorDropoff;
  }
  if (typeof v.hideFromFriends === 'boolean') {
    document.getElementById('prod-hide-friends').checked = v.hideFromFriends;
  }

  if (v.description) {
    let nextDesc = v.description;
    if (existingPhone && !extractPhoneFromText(nextDesc)) {
      nextDesc = nextDesc.trimEnd().endsWith(':')
        ? `${nextDesc.trimEnd()} ${existingPhone}`
        : `${nextDesc}\nWA: ${existingPhone}`;
    }
    descEl.value = nextDesc;
  }

  updateModalSpintaxLivePreview();
  showToast(`Template "${tpl.name}" diterapkan!`);
}

function renderProductTemplatesBar() {
  const row = document.getElementById('product-templates-row');
  if (!row) return;
  row.replaceChildren();

  const customs = loadCustomProductTemplates();
  const all = [
    ...BUILTIN_PRODUCT_TEMPLATES.map((t) => ({ ...t, builtin: true })),
    ...customs.map((t) => ({ ...t, builtin: false })),
  ];

  for (const tpl of all) {
    const applyBtn = el(
      'button',
      {
        type: 'button',
        className: 'preset-pill-btn',
        onClick: () => applyProductTemplateToModal(tpl),
      },
      [icon(tpl.builtin ? 'description' : 'bookmark'), tpl.name]
    );

    const delBtn = !tpl.builtin
      ? el(
          'button',
          {
            type: 'button',
            className: 'preset-pill-del',
            title: 'Hapus template kustom ini',
            onClick: () => {
              const next = loadCustomProductTemplates().filter((c) => c.id !== tpl.id);
              saveCustomProductTemplates(next);
              renderProductTemplatesBar();
              showToast('Template produk kustom dihapus.');
            },
          },
          ['✕']
        )
      : null;

    row.append(el('div', { className: 'preset-pill-wrap' }, [applyBtn, delBtn]));
  }
}

function autoSpintaxTitle() {
  const titleEl = document.getElementById('prod-title');
  let raw = titleEl.value.trim();
  if (!raw) {
    showToast('Ketik nama produk terlebih dahulu di kolom Judul.', true);
    titleEl.focus();
    return;
  }
  if (/\{[^{}|]+\|[^{}]+\}/.test(raw)) {
    showToast('Judul sudah memiliki variasi Spintax!');
    return;
  }

  let out = raw
    .replace(/\bNew\s+BNIB\s+Brand\s+New\s+In\s+Box\b/gi, '{New BNIB|Baru Segel Resmi|Brand New In Box}')
    .replace(/\bBNIB\s+Brand\s+New\s+In\s+Box\b/gi, '{BNIB Segel|Brand New In Box|Baru Segel}')
    .replace(/\bNew\s+BNIB\b/gi, '{New BNIB|Baru Segel|Brand New In Box}')
    .replace(/\bBNIB\b/gi, '{BNIB|Baru Segel|Brand New}')
    .replace(/\bLike\s+New\b/gi, '{Like New|Mulus Istimewa|Seperti Baru}')
    .replace(/\bFullset\b/gi, '{Fullset Ori|Fullset Lengkap}')
    .replace(/\bGaransi\s+(On|Aktif|Resmi)\b/gi, '{Garansi On|Garansi Aktif}');

  const loc = document.getElementById('prod-location').value.trim();
  if (!/^\{/.test(out)) {
    out = `{Ready|Dijual|} ${out}`.replace(/\s{2,}/g, ' ').trim();
  }
  if (loc && !out.toLowerCase().includes(loc.toLowerCase())) {
    out = `${out} {COD ${loc}|Area ${loc}}`;
  } else if (estimateCombosClient(out) < 4) {
    out = `${out} {Original|Siap COD}`;
  }

  titleEl.value = out;
  updateModalSpintaxLivePreview();
  showToast(`Judul diubah menjadi ${estimateCombosClient(out)} variasi Spintax!`);
}

function autoSpintaxDescription() {
  const descEl = document.getElementById('prod-description');
  const raw = descEl.value.trim();

  if (!raw) {
    const cond = document.getElementById('prod-condition').value;
    const fallback =
      cond === 'new' ? BUILTIN_PRODUCT_TEMPLATES[0] : BUILTIN_PRODUCT_TEMPLATES[1];
    applyProductTemplateToModal(fallback);
    return;
  }

  if (estimateCombosClient(raw) >= 8) {
    showToast('Deskripsi sudah kaya variasi Spintax!');
    return;
  }

  const phone = extractPhoneFromText(raw) || window.localStorage.getItem('fb_studio_last_wa') || '';
  if (phone) window.localStorage.setItem('fb_studio_last_wa', phone);

  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && (!phone || l !== phone));

  const upgradedLines = lines.map((line) =>
    line
      .replace(/\bnego\s+tipis\s+aja\b/gi, '{Nego tipis aja|Nego tipis sopan|Bisa nego halus}')
      .replace(/\bnego\s+tipis\b/gi, '{Nego tipis|Nego halus sopan}')
      .replace(/\bnew\s+segel\b/gi, '{New segel|Baru segel utuh|BNIB segel resmi}')
      .replace(/\bmulus\b/gi, '{mulus terawat|mulus cakep}')
  );

  const bodyBullet = upgradedLines.length
    ? upgradedLines.map((l) => `• ${l}`).join('\n')
    : '• {Kondisi aman & sesuai foto|Siap cek langsung sepuasnya}';

  const loc = document.getElementById('prod-location').value.trim();
  const locLine = loc
    ? `• {COD area|Siap ketemuan sekitar} {lokasi}`
    : `• {Siap COD / cek langsung di tempat|Bisa ketemuan cek unit}`;

  const contactLine = phone
    ? `{Minat serius langsung inbox / WA|Fast respon chat / WA}: ${phone}`
    : `{Minat serius langsung inbox / chat FB|Silakan japri untuk detail & COD}`;

  descEl.value = `{Ready|Bismillah dijual|Permisi numpang lapak,} {judul}
Harga: {harga} • Kondisi: {kondisi}

${bodyBullet}
${locLine}

${contactLine}`;

  updateModalSpintaxLivePreview();
  showToast('Deskripsi berhasil dibungkus menjadi Spintax!');
}

function openProductModal(product = null) {
  const dialog = document.getElementById('dialog-product');
  const isEditingExisting = Boolean(product?.id);
  document.getElementById('dialog-product-title').textContent = isEditingExisting
    ? 'Edit Produk Katalog'
    : product
      ? 'Duplikat Produk ke Katalog'
      : 'Tambah Produk ke Katalog';

  document.getElementById('prod-id').value = product?.id || '';
  document.getElementById('prod-title').value = product?.title || '';
  document.getElementById('prod-price').value = product ? formatThousandDots(product.price) : '';
  document.getElementById('prod-condition').value = product?.condition || 'new';
  document.getElementById('prod-category').value = product?.category || '';
  document.getElementById('prod-location').value = product?.location || '';
  document.getElementById('prod-keywords').value = (product?.crosspostKeywords || []).join(', ');
  document.getElementById('prod-description').value = product?.description || '';
  document.getElementById('prod-meetup-public').checked = product?.meetupPublic ?? true;
  document.getElementById('prod-meetup-pickup').checked = product?.meetupDoorPickup ?? false;
  document.getElementById('prod-meetup-dropoff').checked = product?.meetupDoorDropoff ?? false;
  document.getElementById('prod-hide-friends').checked = product?.hideFromFriends ?? false;

  const foundPhone = extractPhoneFromText(product?.description || '');
  if (foundPhone) window.localStorage.setItem('fb_studio_last_wa', foundPhone);

  document.getElementById('prod-new-photos').value = '';
  document.getElementById('prod-new-photos-label').textContent = 'Klik untuk memilih foto produk baru...';

  state.editingPhotosKept = product?.photos ? [...product.photos] : [];
  renderEditingPhotoThumbs(product?.id);
  renderProductTemplatesBar();
  updateModalSpintaxLivePreview();

  dialog.showModal();
}

function renderEditingPhotoThumbs(productId) {
  const wrap = document.getElementById('prod-existing-photos');
  wrap.replaceChildren();
  if (!productId || state.editingPhotosKept.length === 0) return;

  state.editingPhotosKept.forEach((filename, idx) => {
    const src = `/media/products/${encodeURIComponent(productId)}/${encodeURIComponent(filename)}`;
    wrap.append(
      el('div', { className: 'photo-thumb-item' }, [
        el('img', { src, alt: filename }),
        el(
          'button',
          {
            type: 'button',
            className: 'photo-thumb-remove',
            'aria-label': 'Hapus foto ini',
            onClick: () => {
              state.editingPhotosKept.splice(idx, 1);
              renderEditingPhotoThumbs(productId);
            },
          },
          ['✕']
        ),
      ])
    );
  });
}

async function prepareAndOptionallyStart({ autoStart = false } = {}) {
  if (!state.selectedProductId) {
    showToast('Pilih produk dulu.', true);
    return;
  }
  if (state.selectedScope !== 'marketplace' && state.wizardGroupIds.size === 0) {
    showToast('Pilih minimal 1 grup target.', true);
    return;
  }

  try {
    saveWizardPrefs();
    const stepSettingsRes = await api('/api/settings', {
      method: 'PUT',
      body: {
        delayGroupMinSec: Number(document.getElementById('wiz-delay-min').value),
        delayGroupMaxSec: Number(document.getElementById('wiz-delay-max').value),
        coolingBreakEvery: Number(document.getElementById('wiz-break-every').value),
        coolingBreakSec: Number(document.getElementById('wiz-break-sec').value),
        maxConcurrentTabs: state.selectedConcurrency,
      },
    });
    state.settings = stepSettingsRes.data;
    renderSidebarMeta();
    renderSettingsAndHistory();

    state.col3Filter = 'all';
    state.focusedProcessingId = null;

    const res = await api('/api/queue/prepare', {
      method: 'POST',
      body: {
        accountId: state.selectedAccountId,
        productId: state.selectedProductId,
        scope: state.selectedScope,
        groupIds: Array.from(state.wizardGroupIds),
        executionMode: state.selectedExecMode,
        enableMarketplaceCrosspost: document.getElementById('chk-enable-crosspost').checked,
        respectCooldown: document.getElementById('chk-respect-cooldown').checked,
      },
    });
    renderQueueBoard(res.data);
    switchView('wizard');
    setWizardStep(4);

    if (autoStart) {
      await api('/api/queue/start', { method: 'POST' });
      showToast(`Berjalan • ${res.data.counts.total} target (${state.selectedConcurrency} Tab)`);
    } else {
      showToast(`${res.data.counts.total} kartu disusun.`);
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

async function quickLaunchProduct(productId, autoStart = true) {
  state.selectedProductId = productId;
  if (state.selectedScope !== 'marketplace' && state.wizardGroupIds.size === 0) {
    const joined = state.groupStore.groups.filter((g) => !g.isBlacklisted && g.joined);
    joined.forEach((g) => state.wizardGroupIds.add(g.id));
  }
  renderCatalogAndWizardProducts();
  renderWizardGroupPicker();
  if (state.selectedScope !== 'marketplace' && state.wizardGroupIds.size === 0) {
    switchView('wizard');
    setWizardStep(3);
    showToast('Pilih grup target dulu.', true);
    return;
  }
  await prepareAndOptionallyStart({ autoStart });
}

// ── Event Wiring & Bootstrap ────────────────────────────────────────────

function wireEvents() {
  // Stack toggles across Processing, Finished, History, and Master Groups
  document
    .getElementById('btn-toggle-processing-stack')
    .addEventListener('click', () => toggleProcessingStackMode());
  document
    .getElementById('btn-toggle-finished-stack')
    .addEventListener('click', () => toggleFinishedStackMode());
  document.getElementById('btn-toggle-history-stack').addEventListener('click', () => {
    state.historyStacked = !state.historyStacked;
    renderSettingsAndHistory();
  });
  document.getElementById('btn-toggle-groups-stack').addEventListener('click', () => {
    state.groupsStacked = !state.groupsStacked;
    renderMasterGroupsTable();
  });

  // Column 3 1-Click Status Filters (Toolbar Stat Pills + Column 3 Mini Chips)
  document.querySelectorAll('[data-col3-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.col3Filter;
      if (btn.classList.contains('stat-clickable') && state.col3Filter === target) {
        setCol3Filter('all');
      } else {
        setCol3Filter(target);
      }
    });
  });

  // Save Custom Settings Preset
  document.getElementById('btn-save-custom-setting-preset').addEventListener('click', async () => {
    const name = await promptModal({
      title: 'Simpan Preset',
      label: 'Nama Preset',
      placeholder: 'Blast Pagi',
      okText: 'Simpan',
    });
    if (!name) return;

    const values = {
      delayActionMinMs: Number(document.getElementById('set-action-min').value),
      delayActionMaxMs: Number(document.getElementById('set-action-max').value),
      delayGroupMinSec: Number(document.getElementById('set-group-min').value),
      delayGroupMaxSec: Number(document.getElementById('set-group-max').value),
      coolingBreakEvery: Number(document.getElementById('set-break-every').value),
      coolingBreakSec: Number(document.getElementById('set-break-sec').value),
      cooldownHours: Number(document.getElementById('set-cooldown-hours').value),
      executionMode: document.getElementById('set-default-mode').value,
      maxConcurrentTabs: state.selectedConcurrency,
    };

    const existing = loadCustomSettingPresets();
    existing.push({ id: `custom-${Date.now()}`, name, values });
    saveCustomSettingPresets(existing);

    try {
      const res = await api('/api/settings', { method: 'PUT', body: values });
      state.settings = res.data;
      renderSidebarMeta();
      renderSettingsAndHistory();
      showToast(`Preset setelan "${name}" disimpan & diaktifkan!`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Sidebar navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Wizard Stepper Pills & Back buttons
  document.querySelectorAll('.step-pill').forEach((pill) => {
    pill.addEventListener('click', () => setWizardStep(Number(pill.dataset.step)));
  });
  document.querySelectorAll('[data-goto-step]').forEach((btn) => {
    btn.addEventListener('click', () => setWizardStep(Number(btn.dataset.gotoStep)));
  });

  document.getElementById('btn-goto-accounts').addEventListener('click', () => switchView('accounts'));
  document.getElementById('btn-quick-new-product').addEventListener('click', () => openProductModal(null));
  document.getElementById('btn-open-product-modal').addEventListener('click', () => openProductModal(null));

  document.getElementById('btn-step1-next').addEventListener('click', () => setWizardStep(2));
  document.getElementById('btn-step2-next').addEventListener('click', () => {
    if (!state.selectedProductId) {
      showToast('Pilih atau tambahkan minimal 1 produk terlebih dahulu.', true);
      return;
    }
    setWizardStep(3);
  });

  document
    .getElementById('btn-reroll-wizard-preview')
    .addEventListener('click', () => void refreshWizardSpintaxPreview());

  // Scope segmented buttons
  document.querySelectorAll('#scope-selector .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedScope = btn.dataset.scope;
      document.querySelectorAll('#scope-selector .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
      renderWizardGroupPicker();
    });
  });

  // Execution mode radio cards
  document.querySelectorAll('input[name="execMode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.selectedExecMode = radio.value;
      document.getElementById('card-mode-autofill').classList.toggle('selected', radio.value === 'autofill');
      document.getElementById('card-mode-autopost').classList.toggle('selected', radio.value === 'autopost');
    });
  });

  // Wizard Group Picker helpers
  document.getElementById('wizard-preset-select').addEventListener('change', (e) => {
    const preset = state.groupStore.presets.find((p) => p.id === e.target.value);
    if (preset) {
      preset.groupIds.forEach((id) => state.wizardGroupIds.add(id));
      renderWizardGroupPicker();
    }
  });
  document.getElementById('wizard-group-search').addEventListener('input', (e) => {
    state.wizardGroupSearch = e.target.value;
    renderWizardGroupPicker();
  });
  document.getElementById('btn-wizard-select-joined').addEventListener('click', () => {
    state.groupStore.groups
      .filter((g) => !g.isBlacklisted && g.joined)
      .forEach((g) => state.wizardGroupIds.add(g.id));
    renderWizardGroupPicker();
  });
  document.getElementById('btn-wizard-clear-groups').addEventListener('click', () => {
    state.wizardGroupIds.clear();
    renderWizardGroupPicker();
  });

  // Prepare Queue Board -> Step 4 (Susun Saja vs Susun & Jalankan)
  document
    .getElementById('btn-prepare-board')
    .addEventListener('click', () => void prepareAndOptionallyStart({ autoStart: false }));
  document
    .getElementById('btn-prepare-and-start')
    .addEventListener('click', () => void prepareAndOptionallyStart({ autoStart: true }));
  document.getElementById('btn-new-batch').addEventListener('click', () => setWizardStep(2));

  // Delay Presets, Parallel Tab Picker (1–5) & Floating Board Delay Popover
  const DELAY_PRESETS = {
    turbo5: { min: 5, max: 10, every: 0, sec: 120, conc: 5 },
    fast: { min: 5, max: 10, every: 0, sec: 120, conc: 1 },
    balanced: { min: 20, max: 45, every: 10, sec: 180, conc: 1 },
    safe: { min: 55, max: 110, every: 5, sec: 240, conc: 1 },
  };

  function toggleBoardDelayPanel(forceOpen) {
    const panel = document.getElementById('board-delay-panel');
    const toggleBtn = document.getElementById('btn-toggle-board-delay');
    const shouldShow =
      typeof forceOpen === 'boolean' ? forceOpen : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !shouldShow);
    toggleBtn.setAttribute('aria-expanded', String(shouldShow));
    if (shouldShow) syncQuickDelayInputs();
  }

  document.querySelectorAll('[data-concurrency-picker] .conc-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.conc) || 1;
      setConcurrencyPills(val);
      const picker = btn.closest('[data-concurrency-picker]')?.dataset.concurrencyPicker;
      if (picker === 'board') {
        void applyBoardDelayLive(true);
      } else {
        showToast(`${val} Tab dipilih`);
      }
    });
  });

  document.querySelectorAll('[data-delay-preset]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const p = DELAY_PRESETS[chip.dataset.delayPreset];
      if (!p) return;
      for (const prefix of ['wiz', 'board']) {
        document.getElementById(`${prefix}-delay-min`).value = p.min;
        document.getElementById(`${prefix}-delay-max`).value = p.max;
        document.getElementById(`${prefix}-break-every`).value = p.every;
        document.getElementById(`${prefix}-break-sec`).value = p.sec;
      }
      if (p.conc) setConcurrencyPills(p.conc);
      if (!document.getElementById('board-delay-panel').classList.contains('hidden')) {
        void applyBoardDelayLive(true);
      } else {
        showToast(`${p.conc} Tab • ${p.min}–${p.max}s`);
      }
    });
  });

  async function applyBoardDelayLive(autoClose = true) {
    try {
      const prevTabs = Number(state.settings.maxConcurrentTabs) || 1;
      const minVal = Number(document.getElementById('board-delay-min').value);
      const maxVal = Number(document.getElementById('board-delay-max').value);
      const everyVal = Number(document.getElementById('board-break-every').value);
      const secVal = Number(document.getElementById('board-break-sec').value);

      const res = await api('/api/settings', {
        method: 'PUT',
        body: {
          delayGroupMinSec: minVal,
          delayGroupMaxSec: maxVal,
          coolingBreakEvery: everyVal,
          coolingBreakSec: secVal,
          maxConcurrentTabs: state.selectedConcurrency,
        },
      });
      state.settings = res.data;
      renderSidebarMeta();
      renderSettingsAndHistory();

      if (
        state.queue?.waitBanner &&
        (res.data.maxConcurrentTabs > prevTabs ||
          (state.queue.waitBanner.type === 'cooling_break' && res.data.coolingBreakEvery === 0) ||
          state.queue.waitBanner.remainingSec > res.data.delayGroupMaxSec)
      ) {
        await api('/api/queue/skip-wait', { method: 'POST' });
      }

      if (autoClose) toggleBoardDelayPanel(false);
      showToast(`${res.data.maxConcurrentTabs} Tab • ${res.data.delayGroupMinSec}–${res.data.delayGroupMaxSec}s`);
    } catch (err) {
      showToast(err.message, true);
    }
  }

  document
    .getElementById('btn-close-board-delay')
    .addEventListener('click', () => toggleBoardDelayPanel(false));

  // Close floating popovers cleanly on outside click or Escape
  document.addEventListener('click', (e) => {
    const delayAnchor = document.getElementById('board-delay-anchor');
    const delayPanel = document.getElementById('board-delay-panel');
    if (delayPanel && !delayPanel.classList.contains('hidden') && !delayAnchor?.contains(e.target)) {
      toggleBoardDelayPanel(false);
    }
    const clearAnchor = document.getElementById('clear-groups-anchor');
    const clearMenu = document.getElementById('clear-groups-popover');
    if (clearMenu && !clearMenu.classList.contains('hidden') && !clearAnchor?.contains(e.target)) {
      clearMenu.classList.add('hidden');
      document.getElementById('btn-clear-groups-menu')?.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      toggleBoardDelayPanel(false);
      document.getElementById('clear-groups-popover')?.classList.add('hidden');
      document.getElementById('btn-clear-groups-menu')?.setAttribute('aria-expanded', 'false');
    }
  });

  document
    .getElementById('btn-toggle-board-delay')
    .addEventListener('click', () => toggleBoardDelayPanel());
  document
    .getElementById('btn-wait-edit-delay')
    .addEventListener('click', () => toggleBoardDelayPanel(true));
  document
    .getElementById('btn-apply-board-delay')
    .addEventListener('click', () => void applyBoardDelayLive());

  // Board Execution Controls
  document.getElementById('btn-queue-start').addEventListener('click', async () => {
    try {
      await api('/api/queue/start', { method: 'POST' });
      showToast('Pemrosesan antrean dimulai!');
    } catch (err) {
      showToast(err.message, true);
    }
  });
  document.getElementById('btn-queue-pause').addEventListener('click', () => api('/api/queue/pause', { method: 'POST' }));
  document.getElementById('btn-queue-resume').addEventListener('click', () => api('/api/queue/resume', { method: 'POST' }));
  document.getElementById('btn-queue-stop').addEventListener('click', () => api('/api/queue/stop', { method: 'POST' }));
  document.getElementById('btn-skip-wait').addEventListener('click', () => api('/api/queue/skip-wait', { method: 'POST' }));
  document.getElementById('btn-queue-retry-failed').addEventListener('click', async () => {
    try {
      const res = await api('/api/queue/retry-failed', { method: 'POST' });
      showToast(`Mengulang ${res.data.counts.queued} kartu yang sebelumnya gagal...`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document
    .getElementById('btn-toggle-queue-stack')
    .addEventListener('click', () => toggleQueueStackMode());

  document.getElementById('btn-toggle-board-title').addEventListener('click', () => {
    state.boardTitleExpanded = !state.boardTitleExpanded;
    if (state.queue) renderQueueBoard(state.queue);
  });

  // Product Form & Modal + Template Events
  const prodDialog = document.getElementById('dialog-product');
  document.getElementById('btn-close-product-dialog').addEventListener('click', () => prodDialog.close());
  document.getElementById('btn-cancel-product').addEventListener('click', () => prodDialog.close());

  document.getElementById('prod-price').addEventListener('input', (e) => {
    e.target.value = formatThousandDots(e.target.value);
    updateModalSpintaxLivePreview();
  });

  for (const fieldId of ['prod-title', 'prod-description', 'prod-location', 'prod-condition', 'prod-category']) {
    const node = document.getElementById(fieldId);
    if (node) node.addEventListener('input', () => updateModalSpintaxLivePreview());
    if (node) node.addEventListener('change', () => updateModalSpintaxLivePreview());
  }

  document
    .getElementById('btn-auto-spintax-title')
    .addEventListener('click', () => autoSpintaxTitle());
  document
    .getElementById('btn-auto-spintax-desc')
    .addEventListener('click', () => autoSpintaxDescription());

  document.getElementById('btn-toggle-modal-spintax-preview').addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const box = document.getElementById('prod-modal-spintax-box');
    const rerollBtn = document.getElementById('btn-reroll-modal-spintax');
    const willOpen = box.classList.contains('hidden');
    box.classList.toggle('hidden', !willOpen);
    rerollBtn.classList.toggle('hidden', !willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
    btn.firstElementChild.textContent = willOpen ? 'Sembunyikan contoh' : 'Cek contoh hasil acak';
    if (willOpen) updateModalSpintaxLivePreview();
  });

  document
    .getElementById('btn-reroll-modal-spintax')
    .addEventListener('click', () => updateModalSpintaxLivePreview());

  document.getElementById('btn-save-product-template').addEventListener('click', async () => {
    const name = await promptModal({
      title: 'Simpan Template Produk Baru',
      label: 'Nama Template (menyimpan kategori, kondisi, lokasi, kata kunci & format deskripsi)',
      placeholder: 'Contoh: Template iPhone Gresik / Template Laptop',
      okText: 'Simpan Template',
    });
    if (!name) return;

    const descVal = document.getElementById('prod-description').value;
    const phone = extractPhoneFromText(descVal);
    if (phone) window.localStorage.setItem('fb_studio_last_wa', phone);

    const values = {
      condition: document.getElementById('prod-condition').value,
      category: document.getElementById('prod-category').value.trim(),
      location: document.getElementById('prod-location').value.trim(),
      crosspostKeywords: document.getElementById('prod-keywords').value.trim(),
      description: descVal,
      meetupPublic: document.getElementById('prod-meetup-public').checked,
      meetupDoorPickup: document.getElementById('prod-meetup-pickup').checked,
      meetupDoorDropoff: document.getElementById('prod-meetup-dropoff').checked,
      hideFromFriends: document.getElementById('prod-hide-friends').checked,
    };

    const existing = loadCustomProductTemplates();
    existing.push({ id: `ptpl-${Date.now()}`, name, values });
    saveCustomProductTemplates(existing);
    renderProductTemplatesBar();
    showToast(`Template "${name}" berhasil disimpan!`);
  });

  document.querySelectorAll('[data-insert-token]').forEach((chip) => {
    chip.addEventListener('click', () => {
      const ta = document.getElementById('prod-description');
      const start = ta.selectionStart ?? ta.value.length;
      const end = ta.selectionEnd ?? ta.value.length;
      const token = chip.dataset.insertToken;
      ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
      ta.focus();
      updateModalSpintaxLivePreview();
    });
  });

  document.getElementById('prod-new-photos').addEventListener('change', (e) => {
    const count = e.target.files?.length || 0;
    document.getElementById('prod-new-photos-label').textContent = count
      ? `${count} file foto baru siap disimpan`
      : 'Klik untuk memilih foto produk baru...';
  });

  document.getElementById('form-product').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('prod-id').value;
    const fd = new FormData();
    fd.append('title', document.getElementById('prod-title').value);
    fd.append('price', document.getElementById('prod-price').value.replace(/\D/g, '') || '0');
    fd.append('condition', document.getElementById('prod-condition').value);
    fd.append('category', document.getElementById('prod-category').value);
    fd.append('location', document.getElementById('prod-location').value);
    fd.append('crosspostKeywords', document.getElementById('prod-keywords').value);
    const descToSave = document.getElementById('prod-description').value;
    const savedPhone = extractPhoneFromText(descToSave);
    if (savedPhone) window.localStorage.setItem('fb_studio_last_wa', savedPhone);
    fd.append('description', descToSave);
    fd.append('meetupPublic', String(document.getElementById('prod-meetup-public').checked));
    fd.append('meetupDoorPickup', String(document.getElementById('prod-meetup-pickup').checked));
    fd.append('meetupDoorDropoff', String(document.getElementById('prod-meetup-dropoff').checked));
    fd.append('hideFromFriends', String(document.getElementById('prod-hide-friends').checked));
    fd.append('existingPhotos', JSON.stringify(state.editingPhotosKept));

    const files = document.getElementById('prod-new-photos').files;
    if (files) {
      Array.from(files).forEach((f) => fd.append('newPhotos', f));
    }

    const saveBtn = document.getElementById('btn-save-product');
    saveBtn.disabled = true;
    try {
      const res = await api(id ? `/api/products/${id}` : '/api/products', {
        method: id ? 'PUT' : 'POST',
        body: fd,
      });
      if (id) {
        state.products = state.products.map((p) => (p.id === id ? res.data : p));
      } else {
        state.products.unshift(res.data);
        state.selectedProductId = res.data.id;
      }
      renderSidebarMeta();
      renderCatalogAndWizardProducts();
      prodDialog.close();
      showToast('Produk berhasil disimpan ke katalog!');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Group Scrapers & Manual Input
  const statusStrip = document.getElementById('scraper-status-strip');
  const statusText = document.getElementById('scraper-status-text');

  document.getElementById('btn-run-scrape-joined').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    statusStrip.classList.remove('hidden');
    statusText.textContent = 'Membuka Chrome & menarik daftar grup yang Anda ikuti...';
    try {
      const res = await api('/api/groups/scrape-joined', {
        method: 'POST',
        body: {
          accountId: document.getElementById('scrape-joined-account').value,
          keyword: document.getElementById('scrape-joined-keyword').value,
          presetName: document.getElementById('scrape-joined-preset').value,
        },
      });
      state.groupStore = res.data.groupStore;
      renderSidebarMeta();
      renderGroupsAndPresets();
      showToast(`Selesai! Ditemukan ${res.data.scrapedCount} grup (+${res.data.added} baru).`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      statusStrip.classList.add('hidden');
    }
  });

  document.getElementById('btn-run-discover').addEventListener('click', async (e) => {
    const query = document.getElementById('scrape-discover-query').value.trim();
    if (!query) {
      showToast('Masukkan kata kunci pencarian grup terlebih dahulu.', true);
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    statusStrip.classList.remove('hidden');
    statusText.textContent = `Mencari grup "${query}" di Facebook...`;
    try {
      const res = await api('/api/groups/discover', {
        method: 'POST',
        body: {
          accountId: document.getElementById('scrape-discover-account').value,
          query,
          publicOnly: document.getElementById('scrape-discover-public').checked,
          presetName: document.getElementById('scrape-discover-preset').value,
        },
      });
      state.groupStore = res.data.groupStore;
      renderSidebarMeta();
      renderGroupsAndPresets();
      showToast(`Pencarian selesai! ${res.data.scrapedCount} grup ditemukan (+${res.data.added} baru).`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = false;
      statusStrip.classList.add('hidden');
    }
  });

  async function submitManualGroups({ requirePreset = false } = {}) {
    const rawLinks = document.getElementById('manual-group-links').value;
    if (!rawLinks.trim()) {
      showToast('Tempel minimal 1 link grup Facebook terlebih dahulu.', true);
      return;
    }

    let presetName = document.getElementById('manual-new-preset-name').value.trim();
    const presetId = document.getElementById('manual-preset-select').value;

    if (requirePreset && !presetName && !presetId) {
      const asked = await promptModal({
        title: 'Simpan Link Manual jadi Preset',
        label: 'Nama Preset Baru',
        placeholder: 'Contoh: Grup Jual Beli Gresik & Surabaya',
        okText: 'Simpan & Buat Preset',
      });
      if (!asked) return;
      presetName = asked;
    }

    try {
      const res = await api('/api/groups/manual', {
        method: 'POST',
        body: {
          rawLinks,
          defaultJoined: document.getElementById('manual-joined-flag').checked,
          presetName,
          presetId,
        },
      });
      state.groupStore = res.data.groupStore;
      if (res.data.preset?.id) {
        state.activePresetId = res.data.preset.id;
      }
      document.getElementById('manual-group-links').value = '';
      document.getElementById('manual-new-preset-name').value = '';
      renderSidebarMeta();
      renderGroupsAndPresets();
      showToast(
        res.data.preset
          ? `Tersimpan ke Preset "${res.data.preset.name}" (+${res.data.added} baru, ${res.data.updated} diperbarui)!`
          : `Berhasil menyimpan link ke Master Grup (+${res.data.added} baru, ${res.data.updated} diperbarui).`
      );
    } catch (err) {
      showToast(err.message, true);
    }
  }

  document
    .getElementById('btn-save-manual-preset')
    .addEventListener('click', () => void submitManualGroups({ requirePreset: true }));

  document
    .getElementById('btn-save-manual-groups')
    .addEventListener('click', () => void submitManualGroups({ requirePreset: false }));

  document.getElementById('btn-clear-manual-input').addEventListener('click', () => {
    document.getElementById('manual-group-links').value = '';
    document.getElementById('manual-new-preset-name').value = '';
    document.getElementById('manual-preset-select').value = '';
  });

  // Group Filters, Bulk Select, Presets & Export
  document.getElementById('groups-filter-status').addEventListener('change', (e) => {
    state.groupStatusFilter = e.target.value;
    renderMasterGroupsTable();
  });
  document.getElementById('groups-search-input').addEventListener('input', (e) => {
    state.groupSearch = e.target.value;
    if (state.groupSearch.trim()) state.groupsStacked = false;
    renderMasterGroupsTable();
  });
  document.getElementById('chk-groups-all').addEventListener('change', (e) => {
    const visible = getFilteredMasterGroups();
    visible.forEach((g) => {
      if (e.target.checked) state.checkedGroupIds.add(g.id);
      else state.checkedGroupIds.delete(g.id);
    });
    renderMasterGroupsTable();
  });

  document.getElementById('btn-bulk-delete-groups').addEventListener('click', async () => {
    if (!state.checkedGroupIds.size) return;
    const ok = await confirmModal({
      title: 'Hapus Grup Terpilih',
      message: `Hapus ${state.checkedGroupIds.size} grup yang dicentang dari daftar?`,
      okText: 'Hapus Terpilih',
    });
    if (!ok) return;
    const res = await api('/api/groups/bulk-delete', {
      method: 'POST',
      body: { ids: Array.from(state.checkedGroupIds) },
    });
    state.checkedGroupIds.clear();
    document.getElementById('chk-groups-all').checked = false;
    state.groupStore = res.data;
    renderSidebarMeta();
    renderGroupsAndPresets();
    showToast('Grup terpilih berhasil dihapus.');
  });

  document.getElementById('btn-clean-group-names').addEventListener('click', async () => {
    try {
      const res = await api('/api/groups/clean', { method: 'POST' });
      state.groupStore = res.data.store;
      renderGroupsAndPresets();
      showToast(`Berhasil merapikan ${res.data.fixed} nama grup!`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  async function handleClearGroups(sourceFilter) {
    const scrapedCount = state.groupStore.groups.filter(
      (g) => g.source === 'joined_scrape' || g.source === 'discover_scrape'
    ).length;
    const total = state.groupStore.groups.length;

    if (sourceFilter === 'scraped' && scrapedCount === 0) {
      showToast('Tidak ada grup hasil scraping untuk dibersihkan.');
      return;
    }
    if (total === 0) {
      showToast('Daftar grup sudah kosong.');
      return;
    }

    const ok = await confirmModal({
      title: sourceFilter === 'scraped' ? 'Clear Hasil Scraping' : 'Clear Semua Grup',
      message:
        sourceFilter === 'scraped'
          ? `Hapus ${scrapedCount} grup hasil scraping dari daftar? (Link grup manual Anda tetap aman)`
          : `Kosongkan seluruh daftar grup (${total} grup) beserta preset?`,
      okText: sourceFilter === 'scraped' ? 'Clear Hasil Scrape' : 'Clear Semua',
    });
    if (!ok) return;

    try {
      const res = await api(`/api/groups?source=${encodeURIComponent(sourceFilter)}`, {
        method: 'DELETE',
      });
      state.checkedGroupIds.clear();
      state.wizardGroupIds.clear();
      if (sourceFilter === 'all') state.activePresetId = null;
      document.getElementById('chk-groups-all').checked = false;
      state.groupStore = res.data;
      renderSidebarMeta();
      renderGroupsAndPresets();
      showToast(
        sourceFilter === 'scraped'
          ? 'Hasil scraping berhasil dibersihkan!'
          : 'Seluruh daftar grup berhasil dikosongkan!'
      );
    } catch (err) {
      showToast(err.message, true);
    }
  }

  // Consolidated Clear Groups Popover Menu + Post Checked Groups CTA
  document.getElementById('btn-clear-groups-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = document.getElementById('clear-groups-popover');
    const open = menu.classList.contains('hidden');
    menu.classList.toggle('hidden', !open);
    e.currentTarget.setAttribute('aria-expanded', String(open));
  });

  document.querySelectorAll('[data-action="clear-scraped"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('clear-groups-popover')?.classList.add('hidden');
      void handleClearGroups('scraped');
    });
  });
  document.querySelectorAll('[data-action="clear-all-groups"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById('clear-groups-popover')?.classList.add('hidden');
      void handleClearGroups('all');
    });
  });

  document.getElementById('btn-post-checked-groups')?.addEventListener('click', () => {
    if (!state.checkedGroupIds.size) return;
    state.wizardGroupIds = new Set(state.checkedGroupIds);
    saveWizardPrefs();
    renderWizardGroupPicker();
    switchView('wizard');
    setWizardStep(state.selectedProductId ? 3 : 2);
    showToast(`${state.wizardGroupIds.size} grup siap diposting.`);
  });

  document.getElementById('btn-save-checked-as-preset').addEventListener('click', async () => {
    if (state.checkedGroupIds.size === 0) {
      showToast('Centang minimal 1 grup di tabel bawah terlebih dahulu.', true);
      return;
    }
    const name = await promptModal({
      title: 'Buat Preset Kategori Grup',
      label: `Nama Preset (${state.checkedGroupIds.size} grup terpilih)`,
      placeholder: 'Contoh: Grup Apple & iPad Jatim',
      okText: 'Simpan Preset',
    });
    if (!name) return;
    const res = await api('/api/presets', {
      method: 'POST',
      body: { name, groupIds: Array.from(state.checkedGroupIds) },
    });
    state.groupStore = res.groupStore;
    state.activePresetId = res.data.id;
    renderGroupsAndPresets();
    showToast(`Preset "${res.data.name}" disimpan!`);
  });

  document.getElementById('btn-delete-active-preset').addEventListener('click', async () => {
    if (!state.activePresetId) return;
    const ok = await confirmModal({
      title: 'Hapus Preset Kategori',
      message: 'Hapus preset kategori ini? (Daftar grup di dalamnya tetap tersimpan di Master Grup)',
      okText: 'Hapus Preset',
    });
    if (!ok) return;
    const res = await api(`/api/presets/${state.activePresetId}`, { method: 'DELETE' });
    state.activePresetId = null;
    state.groupStore = res.groupStore;
    renderGroupsAndPresets();
    showToast('Preset dihapus.');
  });

  document.getElementById('btn-export-groups').addEventListener('click', () => {
    const visible = getFilteredMasterGroups();
    if (!visible.length) {
      showToast('Tidak ada grup untuk diekspor.', true);
      return;
    }
    const content = visible.map((g) => `${g.name} | ${g.url}`).join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `daftar-grup-fb-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(a.href);
  });

  // Account Modal
  const accDialog = document.getElementById('dialog-account');
  document.getElementById('btn-open-account-modal').addEventListener('click', () => accDialog.showModal());
  document.getElementById('btn-close-account-dialog').addEventListener('click', () => accDialog.close());
  document.getElementById('btn-cancel-account').addEventListener('click', () => accDialog.close());
  document.getElementById('form-account').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/accounts', {
        method: 'POST',
        body: {
          name: document.getElementById('acc-name').value,
          notes: document.getElementById('acc-notes').value,
        },
      });
      state.accounts.push(res.data);
      document.getElementById('acc-name').value = '';
      document.getElementById('acc-notes').value = '';
      renderAccountsEverywhere();
      accDialog.close();
      showToast('Profil akun Chrome baru ditambahkan!');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  // Card Preview Dialog
  document
    .getElementById('btn-close-card-preview')
    .addEventListener('click', () => document.getElementById('dialog-card-preview').close());

  // Settings & Clear History
  document.getElementById('form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/settings', {
        method: 'PUT',
        body: {
          delayActionMinMs: Number(document.getElementById('set-action-min').value),
          delayActionMaxMs: Number(document.getElementById('set-action-max').value),
          delayGroupMinSec: Number(document.getElementById('set-group-min').value),
          delayGroupMaxSec: Number(document.getElementById('set-group-max').value),
          coolingBreakEvery: Number(document.getElementById('set-break-every').value),
          coolingBreakSec: Number(document.getElementById('set-break-sec').value),
          cooldownHours: Number(document.getElementById('set-cooldown-hours').value),
          executionMode: document.getElementById('set-default-mode').value,
          maxConcurrentTabs: state.selectedConcurrency,
        },
      });
      state.settings = res.data;
      renderSidebarMeta();
      syncQuickDelayInputs();
      renderSettingsPresetsBar();
      showToast('Setelan disimpan.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('btn-clear-history').addEventListener('click', async () => {
    const ok = await confirmModal({
      title: 'Bersihkan Riwayat',
      message: 'Bersihkan seluruh catatan riwayat eksekusi?',
      okText: 'Bersihkan',
    });
    if (!ok) return;
    await api('/api/history', { method: 'DELETE' });
    state.history = [];
    renderSettingsAndHistory();
    showToast('Riwayat dibersihkan.');
  });

  // Socket.io Real-time Events
  socket.on('queue:state', (qState) => {
    renderQueueBoard(qState);
    if (qState.status === 'completed') {
      void api('/api/history').then((r) => {
        state.history = r.data;
        renderSettingsAndHistory();
      });
    }
  });

  socket.on('scraper:progress', ({ message }) => {
    statusStrip.classList.remove('hidden');
    statusText.textContent = message;
  });
}

async function init() {
  setupAppleDrawer();
  setupDialogs();
  setupCategoryCombobox();
  setupGroupTabs();
  wireEvents();

  try {
    const res = await api('/api/bootstrap');
    state.settings = res.data.settings;
    state.accounts = res.data.accounts;
    state.products = res.data.products;
    state.groupStore = res.data.groupStore;
    state.history = res.data.history;

    state.selectedExecMode = state.settings.executionMode || 'autofill';
    state.selectedConcurrency = Number(state.settings.maxConcurrentTabs) || 1;
    document.querySelectorAll('input[name="execMode"]').forEach((r) => {
      r.checked = r.value === state.selectedExecMode;
    });
    document.getElementById('card-mode-autofill').classList.toggle('selected', state.selectedExecMode === 'autofill');
    document.getElementById('card-mode-autopost').classList.toggle('selected', state.selectedExecMode === 'autopost');

    restoreWizardPrefs();

    renderSidebarMeta();
    renderAccountsEverywhere();
    renderCatalogAndWizardProducts();
    renderGroupsAndPresets();
    renderSettingsAndHistory();
    renderQueueBoard(res.data.queue);

    // Jump right to active Step 4 board, OR auto-skip Step 1 when only 1 account exists!
    if (res.data.queue?.cards?.length > 0) {
      setWizardStep(4);
    } else if (state.accounts.length === 1) {
      setWizardStep(2);
    } else {
      setWizardStep(1);
    }
  } catch (err) {
    showToast(`Gagal memuat data: ${err.message}`, true);
  }
}

void init();
