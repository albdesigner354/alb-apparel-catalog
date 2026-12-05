/* ALB APPAREL — data layer. One API, two back ends:
   • Supabase (production): Postgres tables designs/categories, Storage bucket, Auth + RLS.
   • Local demo (when config.js has no Supabase keys): IndexedDB in this browser. Preview only. */
window.ALBData = (() => {
  'use strict';
  const C = window.ALB_CONFIG || {};
  const live = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY);
  const ALLOWED = { 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/webp': ['webp'] };
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  const MAX_SOURCE_BYTES = 10 * 1024 * 1024;
  const SB_SRC = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.js';
  const listeners = new Set();
  const notify = () => listeners.forEach((f) => f());
  let sb = null;

  const slugify = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + Math.random().toString(16).slice(2));
  const nowIso = () => new Date().toISOString();

  function validateImage(file) {
    if (!file) return new Error('Choose an image first.');
    if (file.size >= MAX_SOURCE_BYTES) {
      const error = new Error('Image files must be smaller than 10 MiB.');
      error.code = 'IMAGE_TOO_LARGE';
      error.fileName = file.name;
      error.fileSize = file.size;
      return error;
    }
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const ok = ALLOWED[file.type] && ALLOWED[file.type].includes(ext);
    if (!ok) return new Error('Only PNG, JPG, JPEG or WEBP images are allowed.');
    return null;
  }

  function friendly(err) {
    const m = (err && (err.message || '')) + ' ' + ((err && err.details) || '');
    if (err && err.code === '23505') {
      if (/designs_code/.test(m)) return new Error('This design code is already used. Design codes must be unique.');
      if (/categories_slug/.test(m)) return new Error('A category with this slug already exists.');
      if (/categories_name/.test(m)) return new Error('A category with this name already exists.');
      return new Error('This value already exists.');
    }
    return err instanceof Error ? err : new Error(m.trim() || 'Something went wrong.');
  }

  /* ================= Supabase adapter ================= */
  const remote = {
    async init() {
      if (!window.supabase) {
        await new Promise((res, rej) => {
          const s = document.createElement('script');
          s.src = SB_SRC; s.onload = res; s.onerror = () => rej(new Error('Could not load Supabase library.'));
          document.head.appendChild(s);
        });
      }
      sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);
      const refresh = () => { if (document.visibilityState === 'visible') notify(); };
      document.addEventListener('visibilitychange', refresh);
      window.addEventListener('focus', refresh);
    },
    async q(p) { const { data, error } = await p; if (error) throw friendly(error); return data; },
    categories() { return this.q(sb.from('categories').select('*').order('name')); },
    async designs() {
      const rows = await this.q(sb.from('designs').select('*, category:categories(id,name,slug,active)').order('uploaded_at', { ascending: false }));
      return rows.map((r) => ({ ...r, category_name: r.category ? r.category.name : null }));
    },
    async saveCategory(c) {
      const row = { name: c.name.trim(), slug: c.slug.trim(), active: !!c.active };
      return c.id ? this.q(sb.from('categories').update(row).eq('id', c.id).select().single())
                  : this.q(sb.from('categories').insert(row).select().single());
    },
    deleteCategory(id) { return this.q(sb.from('categories').delete().eq('id', id)); },
    async upload(file, onProgress) {
      if (file && file.size > MAX_IMAGE_BYTES) {
        const error = new Error('Image must be compressed to 5 MiB or less before upload.');
        error.code = 'IMAGE_TOO_LARGE';
        error.fileName = file.name || '';
        error.fileSize = file.size;
        throw error;
      }
      const { data, error: sessionError } = await sb.auth.getSession();
      if (sessionError) throw friendly(sessionError);
      const session = data && data.session;
      if (!session) throw new Error('Session expired. Please sign in again.');
      const ext = file.name.split('.').pop().toLowerCase();
      const path = `${new Date().getFullYear()}/${uuid()}.${ext}`;
      return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', `${C.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/${C.BUCKET}/${path}`);
        xhr.setRequestHeader('Authorization', 'Bearer ' + session.access_token);
        xhr.setRequestHeader('apikey', C.SUPABASE_ANON_KEY);
        xhr.setRequestHeader('x-upsert', 'false');
        xhr.setRequestHeader('Content-Type', file.type);
        xhr.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            return resolve({ path, url: sb.storage.from(C.BUCKET).getPublicUrl(path).data.publicUrl });
          }
          const responseBody = xhr.responseText || '';
          let responseMessage = '';
          let responseError = '';
          let responseStatusCode = String(xhr.status);
          try {
            const body = JSON.parse(responseBody);
            if (body && body.statusCode != null) responseStatusCode = String(body.statusCode);
            if (body && body.error != null) responseError = typeof body.error === 'string' ? body.error : JSON.stringify(body.error);
            responseMessage = body && (body.message || body.error_description) || responseError;
          } catch (_) { /* Keep the raw response body for the dashboard. */ }
          const uploadError = new Error(responseMessage || `Supabase Storage returned HTTP ${xhr.status}.`);
          uploadError.name = 'StorageUploadError';
          uploadError.source = 'supabase-storage';
          uploadError.status = xhr.status;
          uploadError.statusCode = responseStatusCode;
          uploadError.responseError = responseError;
          uploadError.responseMessage = responseMessage;
          uploadError.responseBody = responseBody;
          uploadError.fileName = file.name || '';
          uploadError.fileSize = file.size;
          reject(uploadError);
        };
        xhr.onerror = () => reject(new Error('Network error while uploading the image.'));
        xhr.send(file);
      });
    },
    removeImage(path) { return path ? sb.storage.from(C.BUCKET).remove([path]).catch(() => {}) : null; },
    async saveDesign(d, file, onProgress) {
      let img = null;
      if (file) img = await this.upload(file, onProgress);
      const row = { name: d.name.trim(), code: d.code.trim(), category_id: d.category_id || null, published: !!d.published };
      if (img) { row.image_url = img.url; row.image_path = img.path; }
      try {
        let out;
        if (d.id) {
          const old = await this.q(sb.from('designs').select('image_path').eq('id', d.id).single());
          out = await this.q(sb.from('designs').update(row).eq('id', d.id).select().single());
          if (img) await this.removeImage(old.image_path);
        } else out = await this.q(sb.from('designs').insert(row).select().single());
        return out;
      } catch (e) { if (img) await this.removeImage(img.path); throw e; }
    },
    async setPublished(id, v) { return this.q(sb.from('designs').update({ published: v }).eq('id', id)); },
    async deleteDesign(id) {
      const row = await this.q(sb.from('designs').select('image_path').eq('id', id).single());
      await this.q(sb.from('designs').delete().eq('id', id));
      await this.removeImage(row.image_path);
    },
    async session() { const { data } = await sb.auth.getSession(); return data.session; },
    async isAdmin() {
      const s = await this.session(); if (!s) return false;
      const { data } = await sb.from('admins').select('user_id').eq('user_id', s.user.id).maybeSingle();
      return !!data;
    },
    async signIn(email, password) { const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw friendly(error); },
    signOut() { return sb.auth.signOut(); },
  };

  /* ================= Local demo adapter (IndexedDB) ================= */
  let dbp = null;
  const idb = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('alb-catalog-demo', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const kv = {
    async get(k) { const db = await idb(); return new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); }); },
    async set(k, v) { const db = await idb(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); },
  };
  let channel = null;
  const readFile = (file, onProgress) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    r.onload = () => res(r.result); r.onerror = () => rej(new Error('Could not read the image.'));
    r.readAsDataURL(file);
  });
  const local = {
    async init() {
      if ('BroadcastChannel' in window) { channel = new BroadcastChannel('alb-catalog-demo'); channel.onmessage = notify; }
    },
    changed() { channel && channel.postMessage('changed'); },
    categories() { return kv.get('categories').then((l) => l.sort((a, b) => a.name.localeCompare(b.name))); },
    async designs() {
      const [ds, cs] = await Promise.all([kv.get('designs'), kv.get('categories')]);
      return ds.map((d) => { const c = cs.find((x) => x.id === d.category_id); return { ...d, category: c || null, category_name: c ? c.name : null }; })
        .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at));
    },
    async saveCategory(c) {
      const list = await kv.get('categories'), name = c.name.trim(), slug = c.slug.trim();
      if (list.some((x) => x.id !== c.id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('A category with this name already exists.');
      if (list.some((x) => x.id !== c.id && x.slug === slug)) throw new Error('A category with this slug already exists.');
      let row = list.find((x) => x.id === c.id);
      if (row) Object.assign(row, { name, slug, active: !!c.active, updated_at: nowIso() });
      else list.push(row = { id: uuid(), name, slug, active: !!c.active, created_at: nowIso(), updated_at: nowIso() });
      await kv.set('categories', list); this.changed(); return row;
    },
    async deleteCategory(id) {
      await kv.set('categories', (await kv.get('categories')).filter((x) => x.id !== id));
      const ds = await kv.get('designs'); ds.forEach((d) => { if (d.category_id === id) d.category_id = null; });
      await kv.set('designs', ds); this.changed();
    },
    async saveDesign(d, file, onProgress) {
      const list = await kv.get('designs'), code = d.code.trim();
      if (list.some((x) => x.id !== d.id && x.code.toLowerCase() === code.toLowerCase())) throw new Error('This design code is already used. Design codes must be unique.');
      const url = file ? await readFile(file, onProgress) : null;
      let row = list.find((x) => x.id === d.id);
      const patch = { name: d.name.trim(), code, category_id: d.category_id || null, published: !!d.published, updated_at: nowIso() };
      if (row) { Object.assign(row, patch); if (url) row.image_url = url; }
      else list.push(row = { id: uuid(), ...patch, image_url: url, image_path: null, uploaded_at: nowIso(), created_at: nowIso() });
      await kv.set('designs', list); this.changed(); return row;
    },
    async setPublished(id, v) {
      const list = await kv.get('designs'); const r = list.find((x) => x.id === id);
      if (r) { r.published = v; r.updated_at = nowIso(); } await kv.set('designs', list); this.changed();
    },
    async deleteDesign(id) { await kv.set('designs', (await kv.get('designs')).filter((x) => x.id !== id)); this.changed(); },
    async session() { return sessionStorage.getItem('alb-demo-admin') ? { demo: true } : null; },
    async isAdmin() { return !!sessionStorage.getItem('alb-demo-admin'); },
    async signIn() { sessionStorage.setItem('alb-demo-admin', '1'); },
    async signOut() { sessionStorage.removeItem('alb-demo-admin'); },
  };

  const impl = live ? remote : local;
  const api = { live, slugify, validateImage, MAX_IMAGE_BYTES, onChange: (f) => listeners.add(f), allowedAccept: '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp' };
  ['init', 'categories', 'designs', 'saveCategory', 'deleteCategory', 'saveDesign', 'setPublished', 'deleteDesign', 'session', 'isAdmin', 'signIn', 'signOut']
    .forEach((k) => { api[k] = (...a) => impl[k](...a); });
  return api;
})();
