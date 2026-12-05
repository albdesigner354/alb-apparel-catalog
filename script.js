/* ALB APPAREL — public catalog. All data comes from the database (Supabase); nothing is hardcoded. */
'use strict';

const A = window.ALB;
const $ = (s) => document.querySelector(s);
const esc = A.esc;
const PAGE = 8;
const state = { q: '', year: 'all', cat: 'all', sort: 'latest', shown: PAGE };

let DESIGNS = [];
let loadedAt = 0;
let openCode = null;

/* ---------- Data ---------- */
async function fetchCatalog() {
  const db = A.client(false);
  if (!A.configured) throw new Error('The catalog is not connected to a database yet.');
  if (!db) throw new Error('Could not load the catalog library. Check your internet connection and try again.');
  const [c, d] = await Promise.all([
    db.from('categories').select('id,name,slug').eq('active', true),
    db.from('designs').select('id,name,code,category_id,image_url,uploaded_at').eq('published', true),
  ]);
  if (c.error) throw c.error;
  if (d.error) throw d.error;
  const cats = new Map((c.data || []).map((x) => [x.id, x]));
  return (d.data || [])
    .filter((r) => cats.has(r.category_id))
    .map((r) => ({
      id: r.id, name: r.name, code: r.code, image: r.image_url,
      catId: r.category_id, cat: cats.get(r.category_id).name,
      time: Date.parse(r.uploaded_at), year: A.yearOf(r.uploaded_at),
    }));
}

/* ---------- Views ---------- */
function setView(v) {
  $('#loading').hidden = v !== 'loading';
  $('#listWrap').hidden = v !== 'list';
  $('#none').hidden = v !== 'none';
  $('#error').hidden = v !== 'error';
  $('#notFound').hidden = v !== 'notFound';
  $('#toolbar').hidden = v !== 'list';
}

function skeleton() {
  $('#loading').innerHTML = Array.from({ length: 8 }, () =>
    '<div class="card sk"><div class="card-img"></div><div class="card-info"><i></i><i></i></div></div>').join('');
}

/* ---------- Filters (built from real data) ---------- */
function fillSelect(sel, items, current) {
  sel.innerHTML = `<option value="all">All</option>` +
    items.map(([v, label]) => `<option value="${esc(v)}">${esc(label)}</option>`).join('');
  sel.value = current;
}

function buildFilters() {
  const years = [...new Set(DESIGNS.map((d) => d.year))].sort((a, b) => b - a);   // newest first
  const cats = [...new Map(DESIGNS.map((d) => [d.catId, d.cat]))]                 // only categories with live designs
    .sort((a, b) => a[1].localeCompare(b[1], undefined, { sensitivity: 'base' }));
  if (state.year !== 'all' && !years.includes(+state.year)) state.year = 'all';
  if (state.cat !== 'all' && !cats.some(([id]) => id === state.cat)) state.cat = 'all';
  fillSelect($('#fYear'), years.map((y) => [String(y), String(y)]), state.year);
  fillSelect($('#fCat'), cats, state.cat);
  $('#fSort').value = state.sort;
  $('#statCount').textContent = DESIGNS.length;
  $('#statCats').textContent = cats.length;
  $('#statCatsLbl').textContent = cats.length === 1 ? 'category' : 'categories';
  $('#heroMeta').hidden = DESIGNS.length === 0;
}

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
const SORTERS = {
  latest: (a, b) => b.time - a.time || byName(a, b),
  oldest: (a, b) => a.time - b.time || byName(a, b),
  az: byName,
  za: (a, b) => byName(b, a),
};

function visible() {
  const q = state.q.trim().toLowerCase();
  return DESIGNS
    .filter((d) =>
      (state.year === 'all' || d.year === +state.year) &&
      (state.cat === 'all' || d.catId === state.cat) &&
      (!q || d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q)))
    .sort(SORTERS[state.sort]);
}

function render(resetPage = true) {
  if (resetPage) state.shown = PAGE;
  if (!DESIGNS.length) return setView('none');
  setView('list');
  const list = visible(), shown = list.slice(0, state.shown);
  $('#grid').innerHTML = shown.map((d, i) => `
    <button class="card" type="button" data-id="${esc(d.id)}" style="animation-delay:${(i % PAGE) * 40}ms">
      <div class="card-img"><img src="${esc(d.image)}" alt="${esc(d.name)} design" loading="lazy" decoding="async"><span class="year-badge">${d.year}</span></div>
      <div class="card-info">
        <h3>${esc(d.name)}</h3>
        <div class="row"><span class="code">${esc(d.code)}</span><span class="tag">${esc(d.cat)}</span></div>
      </div>
    </button>`).join('');
  $('#count').textContent = `Showing ${shown.length} of ${list.length} designs`;
  $('#empty').hidden = list.length > 0;
  $('#count').hidden = list.length === 0;
  $('#more').parentElement.hidden = shown.length >= list.length;
}

/* broken image → neutral placeholder instead of a broken icon */
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.closest('.card-img, .pv')) {
    const ph = document.createElement('div');
    ph.className = 'img-missing';
    ph.textContent = 'Image unavailable';
    img.replaceWith(ph);
  }
}, true);

[['#fYear', 'year'], ['#fCat', 'cat'], ['#fSort', 'sort']].forEach(([id, key]) =>
  $(id).addEventListener('change', (e) => { state[key] = e.target.value; render(); }));
$('#search').addEventListener('input', (e) => { state.q = e.target.value; render(); });
$('#more').addEventListener('click', () => { state.shown += PAGE; render(false); });
$('#reset').addEventListener('click', () => {
  Object.assign(state, { q: '', year: 'all', cat: 'all', sort: 'latest' });
  $('#search').value = '';
  buildFilters();
  render();
});
$('#grid').addEventListener('click', (e) => {
  const card = e.target.closest('.card');
  const d = card && DESIGNS.find((x) => x.id === card.dataset.id);
  if (d) openModal(d, true);
});

/* ---------- Modal + share (unchanged behaviour) ---------- */
const modal = $('#modal');
const shareModal = $('#shareModal');
const DESIGN_ROUTE = '/design/';
const PUBLIC_ORIGIN = 'https://design.myfont-byalbdesigner.my.id';

const routeCode = () => {
  const m = window.location.pathname.match(/\/design\/([^/]+)\/?$/i);
  return m ? decodeURIComponent(m[1]) : null;
};
const findByCode = (code) => DESIGNS.find((d) => d.code.toLowerCase() === String(code).toLowerCase()) || null;

function designUrl(d) {
  return new URL(`${DESIGN_ROUTE}${encodeURIComponent(d.code)}`, PUBLIC_ORIGIN).href;
}

function setMetadata({ title, description, url, image }) {
  document.title = title;
  const canonical = document.querySelector('link[rel="canonical"]');
  if (canonical) canonical.href = url;
  const tags = {
    'og:title': title,
    'og:description': description,
    'og:url': url,
  };
  if (image) tags['og:image'] = image;
  Object.entries(tags).forEach(([key, value]) => {
    const meta = document.querySelector(`meta[property="${key}"]`);
    if (meta) meta.content = value;
  });
}

function showNotFound(code) {
  const url = `${PUBLIC_ORIGIN}${DESIGN_ROUTE}${encodeURIComponent(code)}`;
  $('#notFoundCode').textContent = code;
  setMetadata({
    title: `Design Not Found — ${code} | ALB APPAREL`,
    description: `Design ${code} tidak tersedia atau belum dipublikasikan.`,
    url,
  });
  setView('notFound');
}

function openModal(d, updateRoute = false) {
  if (updateRoute && window.location.protocol !== 'file:') {
    const path = `${DESIGN_ROUTE}${encodeURIComponent(d.code)}`;
    if (window.location.pathname !== path) window.history.pushState({ designCode: d.code }, '', path);
  }
  openCode = d.code;
  setMetadata({
    title: `${d.name} (${d.code}) — ALB APPAREL`,
    description: `Lihat desain jersey ${d.code} dari ALB APPAREL.`,
    url: designUrl(d),
    image: d.image,
  });
  $('#mMain').innerHTML = `<div class="pv"><img src="${esc(d.image)}" alt="${esc(d.name)} design" decoding="async"></div>`;
  $('#mCat').textContent = d.cat;
  $('#mName').textContent = d.name;
  $('#mCode').textContent = d.code;
  $('#requestBtn').onclick = () => openShareModal(d);
  if (!modal.open) modal.showModal();
  document.body.style.overflow = 'hidden';
}

function openShareModal(d) {
  const url = designUrl(d);
  const message = `Hi, saya tertarik dengan desain jersey ${d.code} dari ALB APPAREL.\n\nLihat desainnya di sini:\n${url}`;
  $('#shareName').textContent = d.name;
  $('#shareCode').textContent = d.code;
  $('#copyLink').dataset.url = url;
  $('#whatsappLink').href = `https://wa.me/?text=${encodeURIComponent(message)}`;
  $('#shareStatus').textContent = '';
  shareModal.showModal();
}

async function copyShareLink() {
  const url = $('#copyLink').dataset.url;
  let copied = false;
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(url); copied = true; }
    catch (error) { console.warn('Clipboard API copy failed; trying fallback.', error); }
  }
  if (!copied) {
    const input = document.createElement('textarea');
    input.value = url;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    try { copied = document.execCommand('copy'); }
    catch (error) { console.error('Clipboard fallback failed.', error); }
    finally { input.remove(); }
  }
  $('#shareStatus').textContent = copied
    ? 'Link copied successfully'
    : `Unable to copy link. Copy this URL manually: ${url}`;
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4000);
}

modal.addEventListener('close', () => {
  document.body.style.overflow = '';
  const code = routeCode();
  const wasCurrentDesign = openCode && code && openCode.toLowerCase() === code.toLowerCase();
  openCode = null;
  if (wasCurrentDesign) window.history.replaceState(null, '', '/');
  if (wasCurrentDesign || !routeCode()) {
    setMetadata({
      title: 'ALB APPAREL — Jersey Design Catalog',
      description: 'Curated archive of jersey concepts, sportswear graphics, and creative apparel designs by ALB APPAREL.',
      url: `${PUBLIC_ORIGIN}/`,
    });
  }
});
$('#closeModal').addEventListener('click', () => modal.close());
modal.addEventListener('click', (e) => { if (e.target === modal) modal.close(); });
$('#closeShareIcon').addEventListener('click', () => shareModal.close());
$('#closeShare').addEventListener('click', () => shareModal.close());
$('#copyLink').addEventListener('click', copyShareLink);
shareModal.addEventListener('click', (e) => { if (e.target === shareModal) shareModal.close(); });
window.addEventListener('popstate', () => {
  const code = routeCode();
  const d = code && findByCode(code);
  if (d) openModal(d);
  else {
    if (modal.open) modal.close();
    if (code) showNotFound(code);
    else render();
  }
});

/* ---------- Header menu ---------- */
const burger = $('#burger'), nav = $('#nav');
burger.addEventListener('click', () => {
  const open = nav.classList.toggle('open');
  burger.setAttribute('aria-expanded', open);
});
nav.addEventListener('click', () => { nav.classList.remove('open'); burger.setAttribute('aria-expanded', false); });

/* ---------- Load ---------- */
async function load({ silent = false, first = false } = {}) {
  if (!silent) { setView('loading'); }
  try {
    DESIGNS = await fetchCatalog();
    loadedAt = Date.now();
  } catch (err) {
    console.error('Catalog load failed', err);
    if (silent) return;                       // keep what is on screen
    $('#errorMsg').textContent = A.configured
      ? "We couldn't load the catalog right now. Please try again."
      : 'The catalog is not connected to a database yet.';
    return setView('error');
  }
  buildFilters();
  render(!silent);
  if (silent && openCode && !findByCode(openCode)) {            // design was unpublished/deleted meanwhile
    modal.close();
    toast('This design is no longer available.');
  }
  if (first) {
    const code = routeCode();
    if (code) {
      const d = findByCode(code);
      if (d) openModal(d);
      else showNotFound(code);
    }
  }
}

$('#retry').addEventListener('click', () => load({ first: true }));
/* pick up admin changes without a manual reload */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - loadedAt > 30000) load({ silent: true });
});

skeleton();
$('#year').textContent = new Date().getFullYear();
load({ first: true });
