/* ALB APPAREL — Admin dashboard.
 * Security note: every write below is enforced server-side by Row Level Security (supabase/schema.sql)
 * and the `admins` table. Hiding buttons here is only UX — it is not what protects the data. */
'use strict';

const A = window.ALB;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = A.esc;
const db = A.client(true);
const BUCKET = A.config.BUCKET || 'designs';

const S = {
  user: null, designs: [], cats: [],
  f: { q: '', cat: 'all', year: 'all', status: 'all' },
};

/* ================= helpers ================= */
const catName = (id) => (S.cats.find((c) => c.id === id) || {}).name || '—';
const countIn = (id) => S.designs.filter((d) => d.category_id === id).length;
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

function explain(err) {
  const msg = (err && err.message) || String(err || 'Something went wrong.');
  const code = err && err.code;
  if (code === '23505' || /duplicate key/i.test(msg)) {
    if (/designs_code/i.test(msg)) return 'That design code is already in use.';
    if (/categories_name/i.test(msg)) return 'A category with that name already exists.';
    if (/categories_slug/i.test(msg)) return 'That slug is already in use.';
    return 'That value is already in use.';
  }
  if (code === '23503') return 'This item is still referenced by other data, so it cannot be removed.';
  if (code === '42501' || /row-level security|permission denied|not authorized/i.test(msg))
    return 'Permission denied. Your account is not allowed to do this.';
  if (/failed to fetch|network/i.test(msg)) return 'Network error. Check your connection and try again.';
  return msg;
}

const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16);
  }));

let toastTimer;
function toast(msg, bad = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
}

function show(name) {
  ['sBoot', 'sSetup', 'sLogin', 'sDenied', 'sApp'].forEach((id) => { $('#' + id).hidden = id !== name; });
}

document.addEventListener('error', (e) => {
  const img = e.target;
  if (img && img.tagName === 'IMG' && img.closest('.th, .dthumb')) {
    img.replaceWith(Object.assign(document.createElement('div'), { className: 'dz-empty', textContent: 'No image' }));
  }
}, true);

/* ================= auth ================= */
async function boot() {
  if (!A.configured || !db) {
    if (A.configured && !A.sdkLoaded) {
      $('#sSetup h1').textContent = 'Could not load the library';
      $('#sSetup p').textContent = 'The Supabase library failed to load. Check your internet connection and reload.';
    }
    return show('sSetup');
  }
  db.auth.onAuthStateChange((ev) => {
    if (ev === 'SIGNED_OUT') { S.user = null; closeAllDialogs(); show('sLogin'); }
  });
  const { data } = await db.auth.getSession();
  if (!data || !data.session) return show('sLogin');
  await enter(data.session.user);
}

async function enter(user) {
  const { data, error } = await db.from('admins').select('user_id').eq('user_id', user.id).maybeSingle();
  if (error) {
    $('#loginErr').textContent = 'Could not verify admin access. Please try again.';
    return show('sLogin');
  }
  if (!data) {
    $('#deniedEmail').textContent = user.email || 'This account';
    return show('sDenied');
  }
  S.user = user;
  $('#whoEmail').textContent = user.email || '';
  show('sApp');
  try { await reload(); } catch (err) { toast(explain(err), true); }
  route();
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#loginEmail').value.trim(), password = $('#loginPass').value;
  const err = $('#loginErr'), btn = $('#loginBtn');
  err.textContent = '';
  if (!email || !password) { err.textContent = 'Enter your email and password.'; return; }
  btn.disabled = true; btn.textContent = 'Signing in…';
  try {
    const { data, error } = await db.auth.signInWithPassword({ email, password });
    if (error) {
      err.textContent = /invalid login/i.test(error.message) ? 'Incorrect email or password.' : explain(error);
    } else {
      $('#loginPass').value = '';
      await enter(data.user);
    }
  } finally { btn.disabled = false; btn.textContent = 'Sign in'; }
});
const signOut = async () => { await db.auth.signOut(); show('sLogin'); };
$('#signOut').addEventListener('click', signOut);
$('#deniedOut').addEventListener('click', signOut);

/* ================= data ================= */
async function reload() {
  const [c, d] = await Promise.all([
    db.from('categories').select('*').order('name', { ascending: true }),
    db.from('designs').select('*').order('uploaded_at', { ascending: false }),
  ]);
  if (c.error) throw c.error;
  if (d.error) throw d.error;
  S.cats = c.data || [];
  S.designs = d.data || [];
}

async function removeFile(path) {
  if (!path) return;
  const { error } = await db.storage.from(BUCKET).remove([path]);
  if (error) throw error;
}

/* ================= router ================= */
const VIEWS = { overview: renderOverview, designs: renderDesigns, categories: renderCategories };
function route() {
  if (!S.user) return;
  const r = (location.hash.replace(/^#\/?/, '') || 'overview').split('?')[0];
  const name = VIEWS[r] ? r : 'overview';
  $$('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === name));
  VIEWS[name]();
}
window.addEventListener('hashchange', route);
const go = (h) => { if (location.hash === h) route(); else location.hash = h; };

/* ================= overview ================= */
function renderOverview() {
  const total = S.designs.length;
  const pub = S.designs.filter((d) => d.published).length;
  const week = Date.now() - 7 * 864e5;
  const recent = S.designs.filter((d) => Date.parse(d.uploaded_at) >= week).length;
  const latest = S.designs.slice(0, 5);

  const rows = S.cats.map((c) => ({ c, n: countIn(c.id) })).sort((a, b) => b.n - a.n || byName(a.c, b.c));
  const max = Math.max(1, ...rows.map((r) => r.n));

  $('#view').innerHTML = `
    <div class="ph"><div><h1>Overview</h1><p>Everything in the catalog, at a glance.</p></div>
      <button class="btn btn-red" data-act="new-design" type="button">+ Upload design</button></div>

    <div class="stats">
      <div class="stat"><b>${total}</b><span>Total designs</span></div>
      <div class="stat"><b>${S.cats.length}</b><span>Total categories</span></div>
      <div class="stat"><b>${recent}</b><span>Recently uploaded<br>(last 7 days)</span></div>
      <div class="stat"><b>${pub}</b><span>Published designs</span></div>
    </div>

    <div class="cols sec">
      <div>
        <h2 style="font:800 15px/1 var(--head);margin-bottom:14px">Recent uploads</h2>
        <div class="card list">
          ${latest.length ? latest.map((d) => `
            <div class="li">
              <div class="th"><img src="${esc(d.image_url)}" alt="" loading="lazy"></div>
              <div><b>${esc(d.name)}</b><small>${esc(d.code)} · ${esc(catName(d.category_id))} · ${A.fmtDate(d.uploaded_at)}</small></div>
              <span class="pill ${d.published ? 'pub' : ''}">${d.published ? 'Published' : 'Draft'}</span>
            </div>`).join('') : '<p class="empty-note">No designs uploaded yet.</p>'}
        </div>
      </div>
      <div>
        <h2 style="font:800 15px/1 var(--head);margin-bottom:14px">Quick actions</h2>
        <div class="card quick">
          <button class="btn btn-red" data-act="new-design" type="button">+ Upload design</button>
          <button class="btn" data-act="new-cat" type="button">+ New category</button>
          <button class="btn" data-go="#/designs" type="button">Manage designs</button>
          <a class="btn btn-black" href="/" target="_blank" rel="noopener">Open public catalog ↗</a>
        </div>
      </div>
    </div>

    <div class="sec"><h2>Catalog management</h2>
      <div class="card">
        <div class="bar" aria-label="Published versus draft"><i style="width:${total ? pub / total * 100 : 0}%"></i><i class="k" style="width:${total ? (total - pub) / total * 100 : 0}%"></i></div>
        <div class="legend"><span><i class="dot" style="background:var(--red)"></i>${pub} published</span><span><i class="dot" style="background:var(--black)"></i>${total - pub} draft</span></div>
        <div class="catrows">
          ${rows.length ? rows.map(({ c, n }) => `
            <button class="catrow" type="button" data-cat-filter="${esc(c.id)}">
              <b>${esc(c.name)}${c.active ? '' : ' <span class="pill">Hidden</span>'}</b>
              <div class="bar"><i style="width:${n / max * 100}%"></i></div><span>${n}</span>
            </button>`).join('') : '<p class="empty-note">No categories yet. Create one to start uploading designs.</p>'}
        </div>
      </div>
    </div>`;
}

/* ================= designs ================= */
function renderDesigns() {
  const years = [...new Set(S.designs.map((d) => A.yearOf(d.uploaded_at)))].sort((a, b) => b - a);
  if (S.f.cat !== 'all' && !S.cats.some((c) => c.id === S.f.cat)) S.f.cat = 'all';
  if (S.f.year !== 'all' && !years.includes(+S.f.year)) S.f.year = 'all';
  const opt = (v, l, cur) => `<option value="${esc(v)}"${String(cur) === String(v) ? ' selected' : ''}>${esc(l)}</option>`;
  $('#view').innerHTML = `
    <div class="ph"><div><h1>Designs</h1><p id="dCount"></p></div>
      <button class="btn btn-red" data-act="new-design" type="button">+ Upload design</button></div>
    <div class="tb">
      <label class="search"><span class="sr" style="position:absolute;left:-9999px">Search designs</span><input id="fq" type="search" placeholder="Search name or code…" value="${esc(S.f.q)}" autocomplete="off"></label>
      <select id="fcat" aria-label="Filter by category">${opt('all', 'All categories', S.f.cat)}${S.cats.map((c) => opt(c.id, c.name, S.f.cat)).join('')}</select>
      <select id="fyear" aria-label="Filter by upload year">${opt('all', 'All years', S.f.year)}${years.map((y) => opt(y, y, S.f.year)).join('')}</select>
      <select id="fstatus" aria-label="Filter by status">${opt('all', 'All status', S.f.status)}${opt('published', 'Published', S.f.status)}${opt('draft', 'Draft', S.f.status)}</select>
    </div>
    <div id="dGrid"></div>`;
  paintDesigns();
}

function paintDesigns() {
  const q = S.f.q.trim().toLowerCase();
  const list = S.designs.filter((d) =>
    (S.f.cat === 'all' || d.category_id === S.f.cat) &&
    (S.f.year === 'all' || A.yearOf(d.uploaded_at) === +S.f.year) &&
    (S.f.status === 'all' || (S.f.status === 'published') === d.published) &&
    (!q || d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q)));
  $('#dCount').textContent = `${list.length} of ${S.designs.length} designs`;
  const box = $('#dGrid');
  if (!S.designs.length) {
    box.innerHTML = `<div class="empty-note">No designs yet.<br><br><button class="btn btn-red" data-act="new-design" type="button">+ Upload your first design</button></div>`;
    return;
  }
  if (!list.length) { box.innerHTML = '<div class="empty-note">No designs match these filters.</div>'; return; }
  box.innerHTML = `<div class="dgrid2">${list.map((d) => `
    <article class="dcard" data-id="${esc(d.id)}">
      <div class="dthumb"><img src="${esc(d.image_url)}" alt="${esc(d.name)}" loading="lazy"><span class="pill ${d.published ? 'pub' : ''}">${d.published ? 'Published' : 'Draft'}</span></div>
      <div class="dbody"><h3>${esc(d.name)}</h3>
        <div class="drow"><code>${esc(d.code)}</code><span class="tag">${esc(catName(d.category_id))}</span></div>
        <div class="dmeta">Uploaded ${A.fmtDate(d.uploaded_at)}</div></div>
      <div class="dact">
        <button class="btn sm" data-act="edit-design" type="button">Edit</button>
        <button class="btn sm" data-act="toggle-pub" type="button">${d.published ? 'Unpublish' : 'Publish'}</button>
        <button class="btn sm danger" data-act="del-design" type="button">Delete</button>
      </div>
    </article>`).join('')}</div>`;
}

/* ---- design form ---- */
const D = { editing: null, file: null, mime: '', previewUrl: null, busy: false, compressionBusy: false };
const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MAX_BYTES = A.MAX_IMAGE_BYTES;
const MAX_SOURCE_BYTES = window.ALBImageCompression.MAX_SOURCE_BYTES;
const COMPRESSION_TARGET_BYTES = window.ALBImageCompression.TARGET_BYTES;
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const INFO_DEFAULT = 'PNG, JPG, JPEG or WEBP · max 5 MB (files under 10 MB can be compressed) · catalog ratio 4:5 (never cropped)';

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes.toLocaleString()} bytes)`;
}

async function sniffMime(f) {
  const b = new Uint8Array(await f.slice(0, 12).arrayBuffer());
  const asc = (i, n) => String.fromCharCode(...b.slice(i, i + n));
  if (b[0] === 0x89 && asc(1, 3) === 'PNG') return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (asc(0, 4) === 'RIFF' && asc(8, 4) === 'WEBP') return 'image/webp';
  return '';
}

function loadDims(url) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
    im.onerror = () => rej(new Error('decode'));
    im.src = url;
  });
}

function setInfo(text, bad = false) {
  const el = $('#dFileInfo');
  el.textContent = text;
  el.style.color = bad ? 'var(--red)' : '';
  el.style.fontWeight = bad ? '700' : '';
}

function setPreview(src) {
  const img = $('#dPrev');
  if (src) { img.src = src; img.hidden = false; $('#dzEmpty').hidden = true; }
  else { img.removeAttribute('src'); img.hidden = true; $('#dzEmpty').hidden = false; }
}

function showLargeFileWarning(fileName, fileSize) {
  D.file = null; D.mime = '';
  if (D.previewUrl) { URL.revokeObjectURL(D.previewUrl); D.previewUrl = null; }
  setPreview(D.editing ? D.editing.image_url : null);
  setInfo(INFO_DEFAULT);
  $('#largeFileName').textContent = fileName || 'Selected image';
  $('#largeFileSize').textContent = formatBytes(fileSize);
  $('#largeFileDialog').showModal();
}

function showCompressionProgress(file) {
  $('#compressName').textContent = file.name;
  $('#compressOriginalSize').textContent = formatBytes(file.size);
  $('#compressOriginalSize').dataset.bytes = String(file.size);
  $('#compressResultSize').textContent = 'Menghitung…';
  $('#compressResultSize').dataset.bytes = '';
  $('#compressStatus').textContent = 'Menyiapkan kompresi…';
  $('#compressOk').disabled = true;
  $('#compressDialog').showModal();
}

function showCompressionComplete(result) {
  $('#compressResultSize').textContent = formatBytes(result.size);
  $('#compressResultSize').dataset.bytes = String(result.size);
  $('#compressStatus').textContent = 'Kompresi selesai. Gambar siap disimpan.';
  $('#compressOk').disabled = false;
  $('#compressOk').focus();
}

function showCompressionError(error, file) {
  if ($('#compressDialog').open) $('#compressDialog').close();
  $('#compressErrorMessage').textContent = error.message || 'Browser tidak dapat mengompres gambar.';
  $('#compressErrorDetails').textContent = [
    `File: ${file.name}`,
    `Ukuran awal: ${formatBytes(file.size)}`,
    `Kode: ${error.code || 'IMAGE_COMPRESSION_FAILED'}`,
    'Tidak ada file yang dikirim ke Supabase Storage.',
  ].join('\n');
  $('#compressErrorDialog').showModal();
}

function showStorageUploadError(error, file) {
  const status = error.status ? `HTTP ${error.status}` : 'HTTP status tidak tersedia';
  const size = file && Number.isFinite(file.size) ? file.size : error.fileSize;
  const name = file && file.name || error.fileName || '(nama file tidak tersedia)';
  $('#uploadErrorMessage').textContent = error.responseMessage
    ? `Supabase Storage menolak upload (${status}): ${error.responseMessage}`
    : `Upload ke Supabase Storage gagal (${status}). Detail response ditampilkan di bawah.`;
  $('#uploadErrorDetails').textContent = [
    `HTTP status: ${error.status || '(tidak tersedia)'}`,
    `statusCode: ${error.statusCode || '(tidak tersedia)'}`,
    `error: ${error.responseError || '(tidak tersedia)'}`,
    `message: ${error.responseMessage || error.message || '(tidak tersedia)'}`,
    `File: ${name}${Number.isFinite(size) ? ` (${size} bytes)` : ''}`,
    'Response body:',
    error.responseBody || '(Supabase Storage tidak mengirimkan response body.)',
  ].join('\n');
  $('#uploadErrorDialog').showModal();
}

async function pickFile(f) {
  if (!f || D.busy || D.compressionBusy) return;
  D.file = null; D.mime = '';
  if (D.previewUrl) { URL.revokeObjectURL(D.previewUrl); D.previewUrl = null; }
  setPreview(D.editing ? D.editing.image_url : null);
  setInfo(INFO_DEFAULT);
  if (f.size >= MAX_SOURCE_BYTES) return showLargeFileWarning(f.name, f.size);
  if (!/\.(png|jpe?g|webp)$/i.test(f.name)) return setInfo('Unsupported file. Use PNG, JPG, JPEG or WEBP.', true);
  if (f.size === 0) return setInfo('That file is empty.', true);
  const sourceMime = await sniffMime(f);
  if (!sourceMime) return setInfo('That file is not a valid PNG, JPG or WEBP image.', true);

  let prepared = f, compression = null;
  if (f.size > MAX_BYTES) {
    D.compressionBusy = true;
    showCompressionProgress(f);
    try {
      compression = await window.ALBImageCompression.prepare(f, (status) => {
        $('#compressStatus').textContent = status;
      });
      prepared = compression.file;
      if (prepared.size > COMPRESSION_TARGET_BYTES || prepared.size > MAX_BYTES) {
        throw new Error('Compressed image is still larger than the 4.8 MiB target.');
      }
    } catch (error) {
      D.compressionBusy = false;
      showCompressionError(error, f);
      return;
    }
  }

  const mime = await sniffMime(prepared);
  if (!mime || !MIME_EXT[mime]) {
    D.compressionBusy = false;
    if (compression) showCompressionError(new Error('Compressed image contents have an unsupported MIME type.'), f);
    else setInfo('That file is not a valid PNG, JPG or WEBP image.', true);
    return;
  }
  if (prepared.type !== mime || !new RegExp(`\\.${MIME_EXT[mime]}$`, 'i').test(prepared.name)) {
    if (compression) {
      D.compressionBusy = false;
      showCompressionError(new Error('Compressed image MIME type does not match its file extension.'), f);
      return;
    }
    const baseName = prepared.name.replace(/\.[^.]+$/, '');
    prepared = new File([prepared], `${baseName}.${MIME_EXT[mime]}`, {
      type: mime,
      lastModified: prepared.lastModified,
    });
  }
  const url = URL.createObjectURL(prepared);
  let dims;
  try { dims = await loadDims(url); }
  catch (_) {
    URL.revokeObjectURL(url);
    D.compressionBusy = false;
    if (compression) showCompressionError(new Error('The compressed image could not be decoded.'), f);
    else setInfo('That image could not be read. It may be corrupted.', true);
    return;
  }
  D.previewUrl = url; D.file = prepared; D.mime = mime;
  setPreview(url);
  const ratio = dims.w / dims.h;
  const off = Math.abs(ratio - 0.8) > 0.02;
  setInfo(`${prepared.name} · ${dims.w}×${dims.h}px · ${formatBytes(prepared.size)}` +
    (off ? ' — not 4:5, so it will be shown in full with empty space around it (not cropped).' : ' — 4:5 ✓'));
  $('#dErr').textContent = '';
  if (compression) showCompressionComplete(prepared);
  D.compressionBusy = false;
}

function catOptions(selected) {
  const sorted = [...S.cats].sort(byName);
  return `<option value="">Select category…</option>` + sorted.map((c) =>
    `<option value="${esc(c.id)}"${c.id === selected ? ' selected' : ''}>${esc(c.name)}${c.active ? '' : ' (hidden)'}</option>`).join('');
}

function openDesign(id) {
  D.editing = id ? S.designs.find((x) => x.id === id) : null;
  D.file = null; D.mime = '';
  if (D.previewUrl) { URL.revokeObjectURL(D.previewUrl); D.previewUrl = null; }
  const e = D.editing;
  $('#dTitle').textContent = e ? 'Edit design' : 'Upload design';
  $('#dSave').textContent = e ? 'Save changes' : 'Save design';
  $('#dName').value = e ? e.name : '';
  $('#dCode').value = e ? e.code : '';
  $('#dCat').innerHTML = catOptions(e ? e.category_id : '');
  $('#dPub').checked = e ? e.published : true;
  $('#dErr').textContent = ''; $('#dCodeHint').textContent = ''; $('#dCodeHint').className = '';
  $('#dFile').value = '';
  $('#dProg').hidden = true;
  setInfo(INFO_DEFAULT);
  setPreview(e ? e.image_url : null);
  const none = !S.cats.length;
  $('#dCatHint').innerHTML = none
    ? '<span class="bad" style="color:var(--red);font-weight:700">No categories yet.</span> <a href="#/categories" data-close-go style="text-decoration:underline;font-weight:700">Create a category first</a>'
    : '';
  $('#dSave').disabled = none;
  $('#dDialog').showModal();
  $('#dName').focus();
}

function checkCode() {
  const hint = $('#dCodeHint'), input = $('#dCode');
  const code = input.value.trim();
  hint.className = ''; hint.textContent = '';
  input.removeAttribute('aria-invalid');
  if (!code) return true;
  let bad = '';
  if (!CODE_RE.test(code)) bad = 'Use letters, numbers, dot, dash or underscore (max 40, must start with a letter or number).';
  else if (S.designs.some((d) => d.code.toLowerCase() === code.toLowerCase() && (!D.editing || d.id !== D.editing.id)))
    bad = 'This design code is already in use.';
  if (bad) { hint.className = 'bad'; hint.textContent = bad; input.setAttribute('aria-invalid', 'true'); return false; }
  return true;
}

function setBusy(b) {
  D.busy = b;
  $('#dSave').disabled = b || !S.cats.length;
  $('#dSave').textContent = b ? 'Saving…' : (D.editing ? 'Save changes' : 'Save design');
  $$('#dForm input, #dForm select').forEach((el) => { el.disabled = b; });
}

async function saveDesign(ev) {
  ev.preventDefault();
  if (D.busy) return;
  const err = $('#dErr'); err.textContent = '';
  const name = $('#dName').value.trim().replace(/\s+/g, ' ');
  const code = $('#dCode').value.trim().toUpperCase();
  $('#dCode').value = code;
  const category_id = $('#dCat').value, published = $('#dPub').checked;

  if (!name) return fail('Enter a design name.', '#dName');
  if (!code) return fail('Enter a design code.', '#dCode');
  if (!checkCode()) return fail('Fix the design code.', '#dCode');
  if (!category_id) return fail('Choose a category.', '#dCat');
  if (!D.editing && !D.file) return fail('Choose a design image.');
  function fail(m, sel) { err.textContent = m; if (sel) $(sel).focus(); }

  setBusy(true);
  let newPath = null;
  try {
    const payload = { name, code, category_id, published };
    if (D.file) {
      const path = `${uuid()}.${MIME_EXT[D.mime]}`;
      $('#dProg').hidden = false; $('#dBar').style.width = '0'; $('#dPct').textContent = '0%';
      await A.uploadImage(D.file, path, (p) => {
        $('#dBar').style.width = `${Math.round(p * 100)}%`;
        $('#dPct').textContent = p >= 1 ? 'Saving…' : `${Math.round(p * 100)}%`;
      });
      newPath = path;
      payload.image_path = newPath;
      payload.image_url = A.publicUrl(newPath);
    }
    const q = D.editing
      ? db.from('designs').update(payload).eq('id', D.editing.id).select().single()
      : db.from('designs').insert(payload).select().single();
    const { error } = await q;
    if (error) throw error;
    if (D.editing && newPath) { try { await removeFile(D.editing.image_path); } catch (e) { console.warn('Old image not removed', e); } }
    const wasEdit = !!D.editing;
    newPath = null;
    $('#dDialog').close();
    await reload(); route();
    toast(wasEdit ? 'Design updated.' : 'Design uploaded.');
  } catch (e) {
    if (newPath) { try { await removeFile(newPath); } catch (_) { /* orphan cleanup is best effort */ } }
    if (e.code === 'IMAGE_TOO_LARGE') showLargeFileWarning(e.fileName || (D.file && D.file.name), e.fileSize);
    else if (e.source === 'supabase-storage') showStorageUploadError(e, D.file);
    else err.textContent = explain(e);
  } finally {
    setBusy(false);
    $('#dProg').hidden = true;
  }
}

$('#dForm').addEventListener('submit', saveDesign);
$('#dCode').addEventListener('input', checkCode);
$('#dFile').addEventListener('change', (e) => { pickFile(e.target.files[0]); e.target.value = ''; });
$('#largeFileOk').addEventListener('click', () => $('#largeFileDialog').close());
$('#compressOk').addEventListener('click', () => { if (!D.compressionBusy) $('#compressDialog').close(); });
$('#compressDialog').addEventListener('cancel', (e) => { if (D.compressionBusy) e.preventDefault(); });
$('#compressErrorOk').addEventListener('click', () => $('#compressErrorDialog').close());
$('#uploadErrorOk').addEventListener('click', () => $('#uploadErrorDialog').close());
const dz = $('#dz');
dz.addEventListener('click', () => !D.busy && $('#dFile').click());
dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#dFile').click(); } });
['dragenter', 'dragover'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
['dragleave', 'drop'].forEach((t) => dz.addEventListener(t, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
dz.addEventListener('drop', (e) => { if (!D.busy) pickFile(e.dataTransfer.files[0]); });

async function togglePublish(id) {
  const d = S.designs.find((x) => x.id === id);
  if (!d) return;
  const { error } = await db.from('designs').update({ published: !d.published }).eq('id', id);
  if (error) return toast(explain(error), true);
  d.published = !d.published;
  paintDesignsOrRoute();
  toast(d.published ? 'Design published.' : 'Design unpublished.');
}
const paintDesignsOrRoute = () => route();

async function deleteDesign(id) {
  const d = S.designs.find((x) => x.id === id);
  if (!d) return;
  const ok = await ask('Delete design?',
    `“${d.name}” (${d.code}) will be permanently removed from the dashboard and the public catalog. Its image file will be deleted from storage. This cannot be undone.`,
    'Delete design', async () => {
      const { error } = await db.from('designs').delete().eq('id', id);
      if (error) throw error;
      try { await removeFile(d.image_path); } catch (e) { console.warn('Image not removed', e); }
    });
  if (ok) { await reload(); route(); toast('Design deleted.'); }
}

/* ================= categories ================= */
function renderCategories() {
  const rows = [...S.cats].sort(byName);
  $('#view').innerHTML = `
    <div class="ph"><div><h1>Categories</h1><p>Categories you create here appear in the upload form and the public filter.</p></div>
      <button class="btn btn-red" data-act="new-cat" type="button">+ New category</button></div>
    ${rows.length ? `<div class="tscroll"><table class="tbl"><thead><tr><th>Name</th><th>Slug</th><th>Status</th><th>Designs</th><th></th></tr></thead><tbody>
      ${rows.map((c) => `<tr data-id="${esc(c.id)}">
        <td><b>${esc(c.name)}</b></td><td><code>${esc(c.slug)}</code></td>
        <td><span class="pill ${c.active ? 'act' : ''}">${c.active ? 'Active' : 'Hidden'}</span></td>
        <td class="num">${countIn(c.id)}</td>
        <td><div class="acts"><button class="btn sm" data-act="edit-cat" type="button">Edit</button><button class="btn sm danger" data-act="del-cat" type="button">Delete</button></div></td></tr>`).join('')}
    </tbody></table></div>` : '<div class="empty-note">No categories yet.<br><br><button class="btn btn-red" data-act="new-cat" type="button">+ Create your first category</button></div>'}`;
}

const C = { editing: null, slugTouched: false, busy: false };

function openCat(id) {
  C.editing = id ? S.cats.find((x) => x.id === id) : null;
  const e = C.editing;
  C.slugTouched = !!e;
  $('#cTitle').textContent = e ? 'Edit category' : 'New category';
  $('#cName').value = e ? e.name : '';
  $('#cSlug').value = e ? e.slug : '';
  $('#cActive').checked = e ? e.active : true;
  $('#cErr').textContent = '';
  $('#cDialog').showModal();
  $('#cName').focus();
}
$('#cName').addEventListener('input', () => { if (!C.slugTouched) $('#cSlug').value = A.slugify($('#cName').value); });
$('#cSlug').addEventListener('input', () => { C.slugTouched = true; });

$('#cForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (C.busy) return;
  const err = $('#cErr'); err.textContent = '';
  const name = $('#cName').value.trim().replace(/\s+/g, ' ');
  const slug = ($('#cSlug').value.trim() || A.slugify(name)).toLowerCase();
  const active = $('#cActive').checked;
  if (!name) { err.textContent = 'Enter a category name.'; return $('#cName').focus(); }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) { err.textContent = 'Slug may only contain lowercase letters, numbers and single dashes.'; return $('#cSlug').focus(); }
  const other = S.cats.filter((c) => !C.editing || c.id !== C.editing.id);
  if (other.some((c) => c.name.toLowerCase() === name.toLowerCase())) { err.textContent = 'A category with that name already exists.'; return; }
  if (other.some((c) => c.slug === slug)) { err.textContent = 'That slug is already in use.'; return; }
  C.busy = true; $('#cSave').disabled = true;
  try {
    const q = C.editing
      ? db.from('categories').update({ name, slug, active }).eq('id', C.editing.id)
      : db.from('categories').insert({ name, slug, active });
    const { error } = await q;
    if (error) throw error;
    const was = !!C.editing;
    $('#cDialog').close();
    await reload(); route();
    toast(was ? 'Category updated.' : 'Category created.');
  } catch (e) { err.textContent = explain(e); }
  finally { C.busy = false; $('#cSave').disabled = false; }
});

async function deleteCategory(id) {
  const c = S.cats.find((x) => x.id === id);
  if (!c) return;
  const n = countIn(id);
  if (n === 0) {
    const ok = await ask('Delete category?', `“${c.name}” will be permanently deleted and removed from the public filter.`, 'Delete category', async () => {
      const { error } = await db.from('categories').delete().eq('id', id);
      if (error) throw error;
    });
    if (ok) { await reload(); route(); toast('Category deleted.'); }
    return;
  }
  // in use → never delete silently
  const others = S.cats.filter((x) => x.id !== id).sort(byName);
  $('#cdMsg').textContent = `“${c.name}” is used by ${n} design${n === 1 ? '' : 's'}. Choose what should happen to them.`;
  $('#cdTarget').innerHTML = others.map((o) => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
  const moveRadio = $('#cdForm [value=move]');
  moveRadio.disabled = !others.length;
  $('#cdForm [value=hide]').checked = true;
  $('#cdForm').dataset.id = id;
  $('#cdErr').textContent = '';
  $('#cdDialog').showModal();
}

$('#cdForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const id = $('#cdForm').dataset.id, c = S.cats.find((x) => x.id === id);
  const mode = $('#cdForm [name=cdMode]:checked').value;
  const err = $('#cdErr'); err.textContent = '';
  $('#cdApply').disabled = true;
  try {
    if (mode === 'hide') {
      const { error } = await db.from('categories').update({ active: false }).eq('id', id);
      if (error) throw error;
    } else {
      const target = $('#cdTarget').value;
      if (!target) throw new Error('Choose a category to move the designs to.');
      const m = await db.from('designs').update({ category_id: target }).eq('category_id', id);
      if (m.error) throw m.error;
      const del = await db.from('categories').delete().eq('id', id);
      if (del.error) throw del.error;
    }
    $('#cdDialog').close();
    await reload(); route();
    toast(mode === 'hide' ? `“${c.name}” is now hidden.` : `Designs moved. “${c.name}” deleted.`);
  } catch (e) { err.textContent = explain(e); }
  finally { $('#cdApply').disabled = false; }
});

/* ================= confirm dialog ================= */
function ask(title, body, yesLabel, action) {
  const dlg = $('#confirmDialog'), yes = $('#confYes'), no = $('#confNo');
  $('#confTitle').textContent = title;
  $('#confBody').textContent = body;
  $('#confErr').textContent = '';
  yes.textContent = yesLabel; yes.disabled = false;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; yes.onclick = no.onclick = null; dlg.onclose = null; resolve(v); };
    yes.onclick = async () => {
      yes.disabled = true; yes.textContent = 'Working…';
      try { await action(); dlg.close(); finish(true); }
      catch (e) { $('#confErr').textContent = explain(e); yes.disabled = false; yes.textContent = yesLabel; }
    };
    no.onclick = () => { dlg.close(); finish(false); };
    dlg.onclose = () => finish(false);
    dlg.showModal();
  });
}

/* ================= global events ================= */
function closeAllDialogs() { $$('dialog[open]').forEach((d) => d.close()); }

$$('dialog').forEach((d) => d.addEventListener('cancel', (e) => {
  if ((d.id === 'dDialog' && D.busy) || (d.id === 'cDialog' && C.busy)) e.preventDefault();
}));

document.addEventListener('click', (e) => {
  const close = e.target.closest('[data-close]');
  if (close) {
    const dlg = close.closest('dialog');
    if (dlg && !(dlg.id === 'dDialog' && D.busy)) dlg.close();
    return;
  }
  const cg = e.target.closest('[data-close-go]');
  if (cg) { const dlg = cg.closest('dialog'); if (dlg) dlg.close(); return; }
  const g = e.target.closest('[data-go]');
  if (g) return go(g.dataset.go);
  const cf = e.target.closest('[data-cat-filter]');
  if (cf) { S.f.cat = cf.dataset.catFilter; return go('#/designs'); }
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = (b.closest('[data-id]') || {}).dataset && b.closest('[data-id]').dataset.id;
  switch (b.dataset.act) {
    case 'new-design': return openDesign();
    case 'edit-design': return openDesign(id);
    case 'toggle-pub': return togglePublish(id);
    case 'del-design': return deleteDesign(id);
    case 'new-cat': return openCat();
    case 'edit-cat': return openCat(id);
    case 'del-cat': return deleteCategory(id);
  }
});

$('#view').addEventListener('input', (e) => {
  if (e.target.id === 'fq') { S.f.q = e.target.value; paintDesigns(); }
});
$('#view').addEventListener('change', (e) => {
  const m = { fcat: 'cat', fyear: 'year', fstatus: 'status' }[e.target.id];
  if (m) { S.f[m] = e.target.value; paintDesigns(); }
});

boot();
