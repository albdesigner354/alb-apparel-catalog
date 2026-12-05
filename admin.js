/* ALB APPAREL — Admin dashboard. All operations go through ALBData (Supabase or local demo). */
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TITLES = { overview: 'Overview', designs: 'Designs', categories: 'Categories' };
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
let designs = [], cats = [], view = 'overview';
const dFilter = { q: '', cat: 'all', year: 'all', status: 'all' };

/* ---------- helpers ---------- */
function toast(msg, err = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : ''); t.textContent = msg;
  $('#toasts').appendChild(t); setTimeout(() => t.remove(), 4200);
}
const yearOf = (d) => new Date(d.uploaded_at).getFullYear();
const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const catName = (id) => (cats.find((c) => c.id === id) || {}).name || '';
const usage = (id) => designs.filter((d) => d.category_id === id).length;

function confirmDlg({ title, message, ok = 'Delete' }) {
  return new Promise((resolve) => {
    const dlg = $('#confirmDlg');
    $('#cdTitle').textContent = title; $('#cdMsg').textContent = message; $('#cdOk').textContent = ok;
    const done = (v) => { dlg.close(); $('#cdOk').onclick = $('#cdCancel').onclick = null; resolve(v); };
    $('#cdOk').onclick = () => done(true); $('#cdCancel').onclick = () => done(false);
    dlg.onclose = () => resolve(false);
    dlg.showModal();
  });
}

/* ---------- data ---------- */
async function reload() {
  try { [designs, cats] = await Promise.all([ALBData.designs(), ALBData.categories()]); }
  catch (e) { toast(e.message, true); }
  render();
}

/* ---------- views ---------- */
function go(v) {
  view = TITLES[v] ? v : 'overview';
  if (location.hash !== '#/' + view) history.replaceState(null, '', '#/' + view);
  render();
}

function render() {
  $$('section[data-view]').forEach((s) => (s.hidden = s.id !== 'v-' + view));
  $$('.nav-btn').forEach((b) => (b.getAttribute('data-view') === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  $('#viewTitle').textContent = TITLES[view];
  if (view === 'overview') renderOverview();
  if (view === 'designs') renderDesigns();
  if (view === 'categories') renderCategories();
}

function renderOverview() {
  const since = Date.now() - 30 * 864e5;
  $('#stDesigns').textContent = designs.length;
  $('#stCats').textContent = cats.length;
  $('#stRecent').textContent = designs.filter((d) => new Date(d.uploaded_at) >= since).length;
  $('#stPub').textContent = designs.filter((d) => d.published).length;
  const recent = designs.slice(0, 5);
  $('#recentList').innerHTML = recent.length ? recent.map((d) => `
    <li><img src="${esc(d.image_url)}" alt=""><span class="t"><b>${esc(d.name)}</b><small>${esc(d.code)} · ${fmtDate(d.uploaded_at)}</small></span>
    <span class="pill ${d.published ? '' : 'off'}">${d.published ? 'Published' : 'Draft'}</span></li>`).join('')
    : '<li class="hint">No uploads yet.</li>';
  const draft = designs.filter((d) => !d.published).length;
  const none = designs.filter((d) => !d.category_id).length;
  const off = cats.filter((c) => !c.active).length;
  $('#mgmt').innerHTML = `
    <div><b>${draft}</b><span>Unpublished designs</span><button class="btn btn-w btn-sm" data-go="designs" data-status="draft" type="button">Review</button></div>
    <div><b>${none}</b><span>Uncategorized designs</span><button class="btn btn-w btn-sm" data-go="designs" data-cat="none" type="button">Review</button></div>
    <div><b>${off}</b><span>Inactive categories</span><button class="btn btn-w btn-sm" data-go="categories" type="button">Manage</button></div>`;
}

function fillSel(sel, items, cur) {
  sel.innerHTML = items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  sel.value = items.some(([v]) => String(v) === String(cur)) ? cur : items[0][0];
  return sel.value;
}

function renderDesigns() {
  dFilter.cat = fillSel($('#dCat'), [['all', 'All'], ['none', 'Uncategorized'], ...cats.map((c) => [c.id, c.name])], dFilter.cat);
  const years = [...new Set(designs.map(yearOf))].sort((a, b) => b - a);
  dFilter.year = fillSel($('#dYear'), [['all', 'All'], ...years.map((y) => [y, y])], dFilter.year);
  $('#dStatus').value = dFilter.status;
  const q = dFilter.q.trim().toLowerCase();
  const list = designs.filter((d) =>
    (dFilter.cat === 'all' || (dFilter.cat === 'none' ? !d.category_id : d.category_id === dFilter.cat)) &&
    (dFilter.year === 'all' || yearOf(d) === +dFilter.year) &&
    (dFilter.status === 'all' || (dFilter.status === 'pub') === d.published) &&
    (!q || d.name.toLowerCase().includes(q) || d.code.toLowerCase().includes(q)));
  $('#dCount').textContent = `${list.length} of ${designs.length} designs`;
  $('#dGrid').innerHTML = list.map((d) => `
    <article class="dcard" data-id="${esc(d.id)}">
      <div class="dimg"><img src="${esc(d.image_url)}" alt="${esc(d.name)}" loading="lazy"><span class="chip ${d.published ? '' : 'draft'}">${d.published ? 'Published' : 'Draft'}</span></div>
      <div class="dinfo"><b>${esc(d.name)}</b><small>${esc(d.code)}</small><small>${esc(catName(d.category_id) || 'Uncategorized')} · ${yearOf(d)}</small></div>
      <div class="dact">
        <button class="btn btn-w btn-sm" data-act="toggle" type="button">${d.published ? 'Unpublish' : 'Publish'}</button>
        <button class="btn btn-w btn-sm" data-act="edit" type="button">Edit</button>
        <button class="btn btn-danger btn-sm" data-act="delete" type="button">Delete</button>
      </div>
    </article>`).join('');
  const e = $('#dEmpty');
  e.hidden = list.length > 0;
  e.textContent = designs.length ? 'No designs match these filters.' : 'No designs yet. Upload the first design — it appears in the public catalog once published.';
}

function renderCategories() {
  $('#cBody').innerHTML = cats.map((c) => `
    <tr data-id="${esc(c.id)}"><td><b>${esc(c.name)}</b></td><td><code>${esc(c.slug)}</code></td>
    <td><span class="pill ${c.active ? '' : 'off'}">${c.active ? 'Active' : 'Inactive'}</span></td><td>${usage(c.id)}</td>
    <td class="r"><button class="btn btn-w btn-sm" data-act="cactive" type="button">${c.active ? 'Deactivate' : 'Activate'}</button>
    <button class="btn btn-w btn-sm" data-act="cedit" type="button">Edit</button>
    <button class="btn btn-danger btn-sm" data-act="cdelete" type="button">Delete</button></td></tr>`).join('');
  $('#cEmpty').hidden = cats.length > 0;
}

/* ---------- design form ---------- */
let editing = null, pickedFile = null, previewUrl = null;
let compressionBusy = false;
const IMAGE_NOTE_DEFAULT = 'Shown at 4:5 (1080 × 1350 recommended). Other ratios are never cropped.';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_BYTES = window.ALBImageCompression.MAX_SOURCE_BYTES;
const COMPRESSION_TARGET_BYTES = window.ALBImageCompression.TARGET_BYTES;

function formatBytes(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${bytes.toLocaleString()} bytes)`;
}

function setPreview(src) {
  const img = $('#dfPreview');
  img.hidden = !src; $('#dfPlaceholder').hidden = !!src;
  if (src) img.src = src; else img.removeAttribute('src');
}

function showLargeFileWarning(fileName, fileSize) {
  pickedFile = null;
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  setPreview(editing ? editing.image_url : '');
  $('#dfNote').textContent = IMAGE_NOTE_DEFAULT;
  $('#dfLargeFileName').textContent = fileName || 'Selected image';
  $('#dfLargeFileSize').textContent = formatBytes(fileSize);
  $('#dfLargeFileDialog').showModal();
}

function showCompressionProgress(file) {
  $('#dfCompressName').textContent = file.name;
  $('#dfCompressOriginalSize').textContent = formatBytes(file.size);
  $('#dfCompressOriginalSize').dataset.bytes = String(file.size);
  $('#dfCompressResultSize').textContent = 'Menghitung…';
  $('#dfCompressResultSize').dataset.bytes = '';
  $('#dfCompressStatus').textContent = 'Menyiapkan kompresi…';
  $('#dfCompressOk').disabled = true;
  $('#dfCompressDialog').showModal();
}

function showCompressionComplete(file) {
  $('#dfCompressResultSize').textContent = formatBytes(file.size);
  $('#dfCompressResultSize').dataset.bytes = String(file.size);
  $('#dfCompressStatus').textContent = 'Kompresi selesai. Gambar siap disimpan.';
  $('#dfCompressOk').disabled = false;
  $('#dfCompressOk').focus();
}

function showCompressionError(error, file) {
  if ($('#dfCompressDialog').open) $('#dfCompressDialog').close();
  $('#dfCompressErrorMessage').textContent = error.message || 'Browser tidak dapat mengompres gambar.';
  $('#dfCompressErrorDetails').textContent = [
    `File: ${file.name}`,
    `Ukuran awal: ${formatBytes(file.size)}`,
    `Kode: ${error.code || 'IMAGE_COMPRESSION_FAILED'}`,
    'Tidak ada file yang dikirim ke Supabase Storage.',
  ].join('\n');
  $('#dfCompressErrorDialog').showModal();
}

function showStorageUploadError(error, file) {
  const status = error.status ? `HTTP ${error.status}` : 'HTTP status tidak tersedia';
  const size = file && Number.isFinite(file.size) ? file.size : error.fileSize;
  const name = file && file.name || error.fileName || '(nama file tidak tersedia)';
  $('#dfStorageErrorMessage').textContent = error.responseMessage
    ? `Supabase Storage menolak upload (${status}): ${error.responseMessage}`
    : `Upload ke Supabase Storage gagal (${status}). Detail response ditampilkan di bawah.`;
  $('#dfStorageErrorDetails').textContent = [
    `HTTP status: ${error.status || '(tidak tersedia)'}`,
    `statusCode: ${error.statusCode || '(tidak tersedia)'}`,
    `error: ${error.responseError || '(tidak tersedia)'}`,
    `message: ${error.responseMessage || error.message || '(tidak tersedia)'}`,
    `File: ${name}${Number.isFinite(size) ? ` (${size} bytes)` : ''}`,
    'Response body:',
    error.responseBody || '(Supabase Storage tidak mengirimkan response body.)',
  ].join('\n');
  $('#dfStorageErrorDialog').showModal();
}

function openDesignForm(d = null) {
  editing = d; pickedFile = null;
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  $('#dfTitle').textContent = d ? 'Edit design' : 'Upload design';
  $('#dfName').value = d ? d.name : '';
  $('#dfCode').value = d ? d.code : '';
  $('#dfPublished').checked = d ? d.published : true;
  $('#dfFile').value = '';
  $('#dfNote').textContent = IMAGE_NOTE_DEFAULT;
  setPreview(d ? d.image_url : '');
  const opts = cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.active ? '' : ' (inactive)'}</option>`).join('');
  $('#dfCat').innerHTML = `<option value="">Select category…</option>` + opts;
  $('#dfCat').value = d && d.category_id ? d.category_id : '';
  $('#dfCatHint').textContent = cats.length ? '' : 'No categories yet — create one in the Categories page first.';
  $('#dfError').textContent = ''; $('#dfProgress').hidden = true; $('#dfBar').style.width = '0';
  $('#dfSave').disabled = false; $('#dfSave').textContent = 'Save design';
  $('#designDlg').showModal();
}

async function pickFile(file) {
  if (!file || compressionBusy) return;
  pickedFile = null;
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
  setPreview(editing ? editing.image_url : '');
  $('#dfNote').textContent = IMAGE_NOTE_DEFAULT;
  if (file.size >= MAX_SOURCE_BYTES) {
    showLargeFileWarning(file.name, file.size);
    return;
  }
  const err = ALBData.validateImage(file);
  if (err) {
    if (err.code === 'IMAGE_TOO_LARGE') showLargeFileWarning(err.fileName, err.fileSize);
    else $('#dfError').textContent = err.message;
    return;
  }
  $('#dfError').textContent = '';
  let prepared = file, compression = null;
  if (file.size > MAX_IMAGE_BYTES) {
    compressionBusy = true;
    showCompressionProgress(file);
    try {
      compression = await window.ALBImageCompression.prepare(file, (status) => {
        $('#dfCompressStatus').textContent = status;
      });
      prepared = compression.file;
      if (prepared.size > COMPRESSION_TARGET_BYTES || prepared.size > MAX_IMAGE_BYTES) {
        throw new Error('Compressed image is still larger than the 4.8 MiB target.');
      }
    } catch (error) {
      compressionBusy = false;
      showCompressionError(error, file);
      return;
    }
  }
  const preparedError = ALBData.validateImage(prepared);
  if (preparedError || !compression && prepared.size > MAX_IMAGE_BYTES) {
    compressionBusy = false;
    if (compression) showCompressionError(preparedError || new Error('Compressed image exceeded the upload limit.'), file);
    else $('#dfError').textContent = preparedError ? preparedError.message : 'Image exceeds the 5 MiB upload limit.';
    return;
  }
  pickedFile = prepared;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(prepared);
  setPreview(previewUrl);
  const probe = new Image();
  probe.onload = () => {
    const ratio = probe.naturalWidth / probe.naturalHeight;
    const size = `${formatBytes(prepared.size)} · `;
    $('#dfNote').textContent = Math.abs(ratio - 0.8) < 0.02
      ? `${prepared.name} · ${size}${probe.naturalWidth} × ${probe.naturalHeight} — 4:5 ✓`
      : `${prepared.name} · ${size}${probe.naturalWidth} × ${probe.naturalHeight} is not 4:5. It will be shown in full, without cropping, with side margins.`;
    if (compression) showCompressionComplete(prepared);
    compressionBusy = false;
  };
  probe.onerror = () => {
    compressionBusy = false;
    pickedFile = null;
    if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = null; }
    setPreview(editing ? editing.image_url : '');
    if (compression) showCompressionError(new Error('The compressed image could not be decoded.'), file);
    else $('#dfError').textContent = 'That image could not be read. It may be corrupted.';
  };
  probe.src = previewUrl;
}

$('#dfFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (file) pickFile(file);
  e.target.value = '';
});
['dragover', 'dragenter'].forEach((ev) => $('#dfDrop').addEventListener(ev, (e) => { e.preventDefault(); $('#dfDrop').classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => $('#dfDrop').addEventListener(ev, () => $('#dfDrop').classList.remove('over')));
$('#dfDrop').addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer.files[0]) pickFile(e.dataTransfer.files[0]); });
$('#dfCancel').addEventListener('click', () => $('#designDlg').close());
$('#dfLargeFileOk').addEventListener('click', () => $('#dfLargeFileDialog').close());
$('#dfCompressOk').addEventListener('click', () => { if (!compressionBusy) $('#dfCompressDialog').close(); });
$('#dfCompressDialog').addEventListener('cancel', (e) => { if (compressionBusy) e.preventDefault(); });
$('#dfCompressErrorOk').addEventListener('click', () => $('#dfCompressErrorDialog').close());
$('#dfStorageErrorOk').addEventListener('click', () => $('#dfStorageErrorDialog').close());

$('#designForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#dfName').value.trim(), code = $('#dfCode').value.trim(), category_id = $('#dfCat').value;
  const fail = (m) => { $('#dfError').textContent = m; };
  if (!name) return fail('Design name is required.');
  if (!CODE_RE.test(code)) return fail('Design code: letters, numbers, dot, dash or underscore only (max 40).');
  if (designs.some((d) => (!editing || d.id !== editing.id) && d.code.toLowerCase() === code.toLowerCase())) return fail('This design code is already used. Design codes must be unique.');
  if (!category_id) return fail('Select a category.');
  if (!editing && !pickedFile) return fail('Upload a design image.');
  $('#dfError').textContent = '';
  const btn = $('#dfSave'); btn.disabled = true; btn.textContent = 'Saving…';
  if (pickedFile) $('#dfProgress').hidden = false;
  try {
    await ALBData.saveDesign({ id: editing && editing.id, name, code, category_id, published: $('#dfPublished').checked }, pickedFile,
      (p) => { $('#dfBar').style.width = Math.round(p * 100) + '%'; });
    $('#designDlg').close();
    toast(editing ? 'Design updated.' : 'Design uploaded.');
    await reload();
  } catch (err) {
    if (err.code === 'IMAGE_TOO_LARGE') showLargeFileWarning(err.fileName || (pickedFile && pickedFile.name), err.fileSize);
    else if (err.source === 'supabase-storage') showStorageUploadError(err, pickedFile);
    else fail(err.message);
    btn.disabled = false; btn.textContent = 'Save design';
  }
});

/* ---------- category form ---------- */
let editingCat = null, slugTouched = false;

function openCatForm(c = null) {
  editingCat = c; slugTouched = !!c;
  $('#cfTitle').textContent = c ? 'Edit category' : 'New category';
  $('#cfName').value = c ? c.name : ''; $('#cfSlug').value = c ? c.slug : '';
  $('#cfActive').checked = c ? c.active : true; $('#cfError').textContent = '';
  $('#catDlg').showModal();
}
$('#cfName').addEventListener('input', () => { if (!slugTouched) $('#cfSlug').value = ALBData.slugify($('#cfName').value); });
$('#cfSlug').addEventListener('input', () => { slugTouched = true; });
$('#cfCancel').addEventListener('click', () => $('#catDlg').close());
$('#catForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#cfName').value.trim(), slug = $('#cfSlug').value.trim();
  const fail = (m) => { $('#cfError').textContent = m; };
  if (!name) return fail('Category name is required.');
  if (!SLUG_RE.test(slug)) return fail('Slug: lowercase letters, numbers and single dashes only.');
  $('#cfSave').disabled = true;
  try {
    await ALBData.saveCategory({ id: editingCat && editingCat.id, name, slug, active: $('#cfActive').checked });
    $('#catDlg').close(); toast(editingCat ? 'Category updated.' : 'Category created.'); await reload();
  } catch (err) { fail(err.message); } finally { $('#cfSave').disabled = false; }
});

/* ---------- actions ---------- */
$('#dGrid').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const d = designs.find((x) => x.id === btn.closest('.dcard').dataset.id); if (!d) return;
  try {
    if (btn.dataset.act === 'edit') return openDesignForm(d);
    if (btn.dataset.act === 'toggle') { await ALBData.setPublished(d.id, !d.published); toast(d.published ? 'Design unpublished.' : 'Design published.'); return reload(); }
    if (btn.dataset.act === 'delete') {
      const ok = await confirmDlg({ title: `Delete “${d.name}”?`, message: `${d.code} will be removed from the public catalog and the dashboard, and its image file will be deleted. This cannot be undone.` });
      if (ok) { await ALBData.deleteDesign(d.id); toast('Design deleted.'); reload(); }
    }
  } catch (err) { toast(err.message, true); }
});

$('#cBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-act]'); if (!btn) return;
  const c = cats.find((x) => x.id === btn.closest('tr').dataset.id); if (!c) return;
  try {
    if (btn.dataset.act === 'cedit') return openCatForm(c);
    if (btn.dataset.act === 'cactive') { await ALBData.saveCategory({ ...c, active: !c.active }); toast(c.active ? 'Category deactivated.' : 'Category activated.'); return reload(); }
    if (btn.dataset.act === 'cdelete') {
      const n = usage(c.id);
      const ok = await confirmDlg({
        title: `Delete category “${c.name}”?`,
        message: n ? `Warning: ${n} design${n > 1 ? 's use' : ' uses'} this category. ${n > 1 ? 'They' : 'It'} will become Uncategorized, and the category will disappear from the public filter. Designs stay visible under “All”.`
                   : 'This category has no designs. It will be removed from forms and the public filter.',
      });
      if (ok) { await ALBData.deleteCategory(c.id); toast('Category deleted.'); reload(); }
    }
  } catch (err) { toast(err.message, true); }
});

$('#dSearch').addEventListener('input', (e) => { dFilter.q = e.target.value; renderDesigns(); });
[['#dCat', 'cat'], ['#dYear', 'year'], ['#dStatus', 'status']].forEach(([id, k]) => $(id).addEventListener('change', (e) => { dFilter[k] = e.target.value; renderDesigns(); }));
$('#dUpload').addEventListener('click', () => openDesignForm());
$('#cNew').addEventListener('click', () => openCatForm());
$('#qaUpload').addEventListener('click', () => { go('designs'); openDesignForm(); });
$('#qaCategory').addEventListener('click', () => { go('categories'); openCatForm(); });
$$('.nav-btn').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
$('#mgmt').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]'); if (!b) return;
  dFilter.status = b.dataset.status || 'all'; dFilter.cat = b.dataset.cat || 'all'; go(b.dataset.go);
});
window.addEventListener('hashchange', () => { const v = location.hash.replace('#/', ''); if (v !== view && TITLES[v]) go(v); });

/* ---------- auth ---------- */
function showLogin(msg = '') {
  $('#app').hidden = true; $('#login').hidden = false;
  $('#demoNote').hidden = ALBData.live; $('#credFields').hidden = !ALBData.live;
  $('#loginSubmit').textContent = ALBData.live ? 'Sign in' : 'Enter demo admin';
  $('#loginError').textContent = msg;
}
async function showApp() {
  $('#login').hidden = true; $('#app').hidden = false;
  const b = $('#modeBadge'); b.textContent = ALBData.live ? 'Supabase' : 'Demo mode — local only'; b.classList.toggle('demo', !ALBData.live);
  await reload();
  go(location.hash.replace('#/', '') || 'overview');
}

$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#loginSubmit'); btn.disabled = true; $('#loginError').textContent = '';
  try {
    if (ALBData.live && (!$('#email').value || !$('#password').value)) throw new Error('Enter your email and password.');
    await ALBData.signIn($('#email').value.trim(), $('#password').value);
    if (!(await ALBData.isAdmin())) { await ALBData.signOut(); throw new Error('This account is not authorized as an admin.'); }
    $('#password').value = ''; await showApp();
  } catch (err) { $('#loginError').textContent = err.message; } finally { btn.disabled = false; }
});
$('#signOut').addEventListener('click', async () => { await ALBData.signOut(); designs = []; cats = []; showLogin(); });

(async function boot() {
  try { await ALBData.init(); } catch (err) { $('#login').hidden = false; $('#loginError').textContent = err.message; return; }
  if (await ALBData.isAdmin()) showApp(); else showLogin();
})();
