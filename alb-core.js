/* ALB APPAREL — shared data layer (public catalog + admin). Depends on supabase-js + config.js. */
(function () {
  'use strict';
  const C = window.ALB_CONFIG || {};
  const configured = !!(C.SUPABASE_URL && C.SUPABASE_ANON_KEY) &&
    !/YOUR-/i.test(C.SUPABASE_URL + C.SUPABASE_ANON_KEY);
  const sdk = window.supabase;
  const clients = {};
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

  /* persist=false → anonymous visitor client (never carries an admin session, even if an admin
     is logged in on the same browser). persist=true → admin client with a stored session. */
  function client(persist) {
    if (!configured || !sdk) return null;
    const k = persist ? 'p' : 'a';
    if (!clients[k]) {
      clients[k] = sdk.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, {
        auth: { persistSession: !!persist, autoRefreshToken: !!persist, detectSessionInUrl: false },
      });
    }
    return clients[k];
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const tz = C.TIMEZONE || 'Asia/Jakarta';
  const yearFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric' });
  const dateFmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: '2-digit', month: 'short', year: 'numeric' });
  const yearOf = (iso) => Number(yearFmt.format(new Date(iso)));
  const fmtDate = (iso) => dateFmt.format(new Date(iso));

  const slugify = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

  const publicUrl = (path) =>
    `${C.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/public/${C.BUCKET}/${path}`;

  /* Upload with real progress (supabase-js storage has no progress event), authorised as the admin. */
  async function uploadImage(file, path, onProgress) {
    if (file && file.size > MAX_IMAGE_BYTES) {
      const error = new Error('Image exceeds the maximum size of 5 MiB.');
      error.code = 'IMAGE_TOO_LARGE';
      error.fileName = file.name || '';
      error.fileSize = file.size;
      throw error;
    }
    const cl = client(true);
    const { data } = await cl.auth.getSession();
    const token = data && data.session && data.session.access_token;
    if (!token) throw new Error('Your session has expired. Please sign in again.');
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${C.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/${C.BUCKET}/${path}`);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.setRequestHeader('apikey', C.SUPABASE_ANON_KEY);
      xhr.setRequestHeader('Content-Type', file.type);
      xhr.setRequestHeader('Cache-Control', 'max-age=31536000');
      xhr.setRequestHeader('x-upsert', 'false');
      xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve(path);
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
        const error = new Error(responseMessage || `Supabase Storage returned HTTP ${xhr.status}.`);
        error.name = 'StorageUploadError';
        error.source = 'supabase-storage';
        error.status = xhr.status;
        error.statusCode = responseStatusCode;
        error.responseError = responseError;
        error.responseMessage = responseMessage;
        error.responseBody = responseBody;
        error.fileName = file.name || '';
        error.fileSize = file.size;
        reject(error);
      };
      xhr.onerror = () => reject(new Error('Network error while uploading the image.'));
      xhr.send(file);
    });
  }

  window.ALB = { config: C, configured, sdkLoaded: !!sdk, client, esc, yearOf, fmtDate, slugify, publicUrl, uploadImage, MAX_IMAGE_BYTES };
})();
