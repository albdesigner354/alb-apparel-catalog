/* End-to-end test (Playwright + Chromium). Run:  node tests/e2e.js
 * Uses tests/fake-supabase.js instead of a live Supabase project (see that file). */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(__dirname, 'fixtures');
const OUT = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const SB = 'https://test.supabase.co';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const wrangler = JSON.parse(fs.readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8'));

/* ---- static server with the same SPA fallback as Workers Static Assets ---- */
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/admin' || p === '/admin/') p = '/admin/index.html';
  if (p === '/') p = '/index.html';
  let f = path.join(ROOT, p);
  if ((!fs.existsSync(f) || fs.statSync(f).isDirectory()) && (req.headers.accept || '').includes('text/html')) {
    p = '/index.html';
    f = path.join(ROOT, p);
  }
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let pass = 0, failed = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  ✓', m); } else { failed++; console.log('  ✗ FAIL:', m); } };
const section = (t) => console.log('\n' + t);

(async () => {
  await new Promise((r) => server.listen(0, r));
  const BASE = `http://localhost:${server.address().port}`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE }).catch(() => {});

  /* ---- fake backend plumbing ---- */
  const storage = new Map();            // path -> {type, body}
  let storageUploads = 0;
  let storageDeletes = 0;
  let nextStorageError = null;
  let lastStorageUpload = null;
  const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const adminId = 'aaaaaaaa-0000-4000-8000-000000000001', userId = 'bbbbbbbb-0000-4000-8000-000000000002';
  const seed = { categories: [], designs: [], admins: [adminId], users: [
    { id: adminId, email: 'admin@alb.test', password: 'correct-horse' },
    { id: userId, email: 'visitor@alb.test', password: 'letmein' }] };

  await ctx.route('**/supabase-js@2.45.4/**', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8') }));
  await ctx.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `window.ALB_CONFIG={SUPABASE_URL:'${SB}',SUPABASE_ANON_KEY:'test-anon-key',BUCKET:'designs',TIMEZONE:'Asia/Jakarta',PUBLIC_ORIGIN:'https://design.myfont-byalbdesigner.my.id'};` }));
  await ctx.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await ctx.route(`${SB}/**`, async (r) => {
    const req = r.request(), u = new URL(req.url()), m = req.method();
    if (m === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
    const objPath = u.pathname.replace(/^\/storage\/v1\/object\/(public\/)?designs\/?/, '');
    if (u.pathname.startsWith('/storage/v1/object/public/')) {
      const o = storage.get(objPath);
      return o ? r.fulfill({ status: 200, headers: CORS, contentType: o.type, body: o.body }) : r.fulfill({ status: 404, headers: CORS, body: 'nf' });
    }
    const auth = req.headers()['authorization'] || '';
    if (auth !== 'Bearer fake-token-' + adminId) return r.fulfill({ status: 401, headers: CORS, contentType: 'application/json', body: JSON.stringify({ message: 'new row violates row-level security policy' }) });
    if (m === 'POST') {
      storageUploads++;
      const type = req.headers()['content-type'];
      lastStorageUpload = {
        pathname: u.pathname,
        contentType: type,
        authorization: auth,
        apikey: req.headers()['apikey'],
        upsert: req.headers()['x-upsert'],
        bodySize: req.postDataBuffer().length,
      };
      if (nextStorageError) {
        const failure = nextStorageError;
        nextStorageError = null;
        return r.fulfill({ status: failure.status, headers: CORS, contentType: 'application/json', body: failure.body });
      }
      if (!['image/png', 'image/jpeg', 'image/webp'].includes(type)) return r.fulfill({ status: 415, headers: CORS, contentType: 'application/json', body: JSON.stringify({ message: 'mime type not supported' }) });
      storage.set(objPath, { type, body: Buffer.from(req.postDataBuffer()) });
      return r.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ Key: 'designs/' + objPath }) });
    }
    if (m === 'DELETE') {
      storageDeletes++;
      JSON.parse(req.postData()).prefixes.forEach((p) => storage.delete(p));
      return r.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' });
    }
    return r.fulfill({ status: 400, headers: CORS, body: '{}' });
  });
  await ctx.addInitScript(() => {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      if (body instanceof Blob) { body.arrayBuffer().then((b) => send.call(this, b)); return; }
      return send.call(this, body);
    };
  });
  await ctx.addInitScript((s) => { if (!localStorage.getItem('fake.db')) localStorage.setItem('fake.db', JSON.stringify(s)); }, seed);

  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED|fonts/.test(m.text())) errors.push('console: ' + m.text()); });
  const dbGet = () => page.evaluate(() => JSON.parse(localStorage.getItem('fake.db')));
  const dbSet = (fn) => page.evaluate((src) => { const d = JSON.parse(localStorage.getItem('fake.db')); (new Function('d', src))(d); localStorage.setItem('fake.db', JSON.stringify(d)); }, fn.toString().replace(/^[^{]*\{/, '').replace(/\}$/, ''));
  const names = () => page.$$eval('#grid .card h3', (e) => e.map((x) => x.textContent));
  const opts = (sel) => page.$$eval(sel + ' option', (e) => e.map((x) => x.textContent));
  const fx = (n) => path.join(FIX, n);
  const fixture = fs.readFileSync(fx('portrait-4x5.png'));
  const paddedPng = (size) => Buffer.concat([fixture, Buffer.alloc(size - fixture.length)]);
  const SIX_MIB = 6 * 1024 * 1024;
  const TEN_MIB = 10 * 1024 * 1024;
  const TARGET_BYTES = Math.floor(4.8 * 1024 * 1024);

  /* =============================================================== 1. PUBLIC EMPTY STATE */
  section('1. Public catalog — empty state (no static data)');
  ok(wrangler.name === 'alb-apparel-design' &&
    wrangler.assets.directory === '.' &&
    wrangler.assets.not_found_handling === 'single-page-application' &&
    !fs.existsSync(path.join(ROOT, '_redirects')), 'Workers config uses SPA asset fallback without redirect rules');
  await page.goto(BASE + '/');
  await page.waitForSelector('#none:not([hidden])');
  ok(await page.textContent('#none h2') === 'NO DESIGNS AVAILABLE', 'shows "NO DESIGNS AVAILABLE"');
  ok((await page.textContent('#none p')).includes('New designs will appear here once uploaded.'), 'shows helper sentence');
  ok(await page.$$eval('#grid .card', (e) => e.length) === 0, 'zero cards rendered');
  ok(await page.isHidden('#toolbar'), 'filter toolbar hidden when there is nothing to filter');
  ok(await page.isHidden('#heroMeta'), 'hero stats hidden when empty');
  const srcs = ['index.html', 'script.js'].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('');
  ok(!/Midnight Sash|ALB-FB-001|Football Jersey|ALB-9\.jpg|assets\//.test(srcs), 'no demo names/codes/images remain in source');
  ok(!fs.existsSync(path.join(ROOT, 'assets')), 'assets/ demo images deleted');
  ok(!/fType|id="fSeason"|Popular/.test(fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8') + fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8')), 'Type / Season / Popular filter code removed');
  await page.waitForTimeout(500); await page.locator('#catalog').screenshot({ path: `${OUT}/01-public-empty-desktop.png` });

  /* =============================================================== 2. ADMIN AUTH */
  section('2. Admin authentication');
  await page.goto(BASE + '/admin/');
  await page.waitForSelector('#sLogin:not([hidden])');
  ok(await page.isHidden('#sApp'), 'unauthenticated visitor sees login, not the dashboard');
  await page.fill('#loginEmail', 'admin@alb.test'); await page.fill('#loginPass', 'wrong');
  await page.click('#loginBtn');
  await page.waitForFunction(() => document.querySelector('#loginErr').textContent.length > 0);
  ok((await page.textContent('#loginErr')).includes('Incorrect'), 'wrong password rejected');
  await page.fill('#loginEmail', 'visitor@alb.test'); await page.fill('#loginPass', 'letmein');
  await page.click('#loginBtn');
  await page.waitForSelector('#sDenied:not([hidden])');
  ok(await page.isHidden('#sApp'), 'valid account that is NOT an admin is denied');
  await page.click('#deniedOut');
  await page.waitForSelector('#sLogin:not([hidden])');
  await page.fill('#loginEmail', 'admin@alb.test'); await page.fill('#loginPass', 'correct-horse');
  await page.click('#loginBtn');
  await page.waitForSelector('#sApp:not([hidden])');
  ok(true, 'admin signs in');
  const uploadsBeforeCoreLimit = storageUploads;
  const coreLimitError = await page.evaluate(async () => {
    try {
      await window.ALB.uploadImage(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'image/png' }), 'oversized.png');
      return null;
    } catch (error) { return error.code; }
  });
  ok(coreLimitError === 'IMAGE_TOO_LARGE' && storageUploads === uploadsBeforeCoreLimit,
    'shared upload function rejects >5 MiB before a Storage request');
  await page.reload();
  await page.waitForSelector('#sApp:not([hidden])');
  ok(true, 'session persists across reload');
  // server-side protection (does not rely on hidden buttons)
  const anonWrite = await page.evaluate(async () => {
    const c = window.ALB.client(false);
    const a = await c.from('designs').insert({ name: 'x', code: 'HACK', category_id: 'x', image_url: 'x', image_path: 'x' });
    const b = await c.from('categories').insert({ name: 'x', slug: 'x' });
    return [a.error && a.error.code, b.error && b.error.code];
  });
  ok(anonWrite[0] === '42501' && anonWrite[1] === '42501', 'anonymous client cannot write (RLS emulation)');

  /* =============================================================== 3. OVERVIEW EMPTY */
  section('3. Overview — empty');
  const stats0 = await page.$$eval('.stat b', (e) => e.map((x) => x.textContent));
  ok(stats0.join(',') === '0,0,0,0', 'stats are 0/0/0/0 on an empty catalog');
  await page.screenshot({ path: `${OUT}/02-admin-overview-empty.png` });

  /* =============================================================== 4. CATEGORIES */
  section('4. Category management');
  await page.click('.snav [data-nav=categories]');
  const addCat = async (name, active = true) => {
    await page.click('[data-act=new-cat]');
    await page.fill('#cName', name);
    if (!active) await page.evaluate(() => { document.querySelector('#cActive').checked = false; });
    await page.click('#cSave');
    await page.waitForFunction(() => !document.querySelector('#cDialog').open);
  };
  await page.click('[data-act=new-cat]');
  await page.fill('#cName', 'Class Jersey');
  ok(await page.inputValue('#cSlug') === 'class-jersey', 'slug auto-generated from name');
  await page.click('#cSave');
  await page.waitForFunction(() => !document.querySelector('#cDialog').open);
  await addCat('Football');
  await addCat('Esports');
  await addCat('Archive', false);
  await page.click('[data-act=new-cat]'); await page.fill('#cName', 'football'); await page.click('#cSave');
  ok((await page.textContent('#cErr')).includes('already exists'), 'duplicate category name (case-insensitive) rejected');
  await page.click('#cDialog [data-close]');
  let rows = await page.$$eval('.tbl tbody tr', (e) => e.map((r) => r.innerText.replace(/\s+/g, ' ')));
  ok(rows.length === 4, '4 categories listed');
  ok(rows.some((r) => /Archive/.test(r) && /hidden/i.test(r)), 'category status Hidden shown');
  // edit
  await page.click('tr:has-text("Esports") [data-act=edit-cat]');
  await page.fill('#cName', 'E-Sports'); await page.fill('#cSlug', 'e-sports'); await page.click('#cSave');
  await page.waitForFunction(() => !document.querySelector('#cDialog').open);
  await page.waitForSelector('.tbl:has-text("E-Sports")'); ok(true, 'category edited');
  await page.screenshot({ path: `${OUT}/03-admin-categories.png` });

  /* =============================================================== 5. UPLOAD */
  section('5. Upload design');
  await page.click('.snav [data-nav=designs]');
  await page.waitForSelector('#dGrid');
  ok((await page.textContent('#dGrid')).includes('No designs yet'), 'designs page shows empty state');
  await page.click('.ph [data-act=new-design]');
  ok((await page.$$eval('#dCat option', (e) => e.map((x) => x.textContent))).join('|') === 'Select category…|Archive (hidden)|Class Jersey|E-Sports|Football', 'upload form category list comes from dashboard categories');
  // validation
  await page.click('#dSave');
  ok((await page.textContent('#dErr')).includes('design name'), 'requires a name');
  await page.setInputFiles('#dFile', { name: 'fake.png', mimeType: 'image/png', buffer: Buffer.from('this is not an image') });
  await page.waitForFunction(() => /not a valid/.test(document.querySelector('#dFileInfo').textContent));
  ok(true, 'fake image (wrong magic bytes) rejected');
  await page.setInputFiles('#dFile', { name: 'anim.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a') });
  await page.waitForFunction(() => /Unsupported/.test(document.querySelector('#dFileInfo').textContent));
  ok(true, 'GIF rejected');
  await page.setInputFiles('#dFile', { name: 'big.png', mimeType: 'image/png', buffer: paddedPng(TEN_MIB) });
  await page.waitForSelector('#largeFileDialog[open]');
  ok((await page.textContent('#largeFileTitle')) === 'File Terlalu Besar' &&
    (await page.textContent('#largeFileName')) === 'big.png' &&
    (await page.textContent('#largeFileSize')).includes('10.00 MiB') &&
    (await page.textContent('#largeFileDialog')).includes('10 MiB atau lebih') &&
    (await page.textContent('#largeFileOk')) === 'OK, Mengerti', 'file >= 10 MiB opens the warning modal with filename and size');
  ok(storageUploads === 0, 'oversized file is rejected before any Storage upload');
  await page.click('#largeFileOk');
  const exactlyFiveMiB = paddedPng(5 * 1024 * 1024);
  await page.setInputFiles('#dFile', { name: 'exact-limit.png', mimeType: 'image/png', buffer: exactlyFiveMiB });
  await page.waitForFunction(() => !document.querySelector('#dPrev').hidden);
  await page.fill('#dName', 'Exact Limit Probe');
  await page.fill('#dCode', 'ALB-EXACT-LIMIT');
  await page.selectOption('#dCat', { label: 'Football' });
  const beforeExactLimitUpload = storageUploads;
  await page.click('#dSave');
  await page.waitForFunction(() => !document.querySelector('#dDialog').open);
  ok(storageUploads === beforeExactLimitUpload + 1 &&
    lastStorageUpload.bodySize === 5 * 1024 * 1024 &&
    lastStorageUpload.contentType === 'image/png' &&
    lastStorageUpload.pathname.endsWith('.png'),
    'image exactly 5 MiB uploads directly with its original bytes and MIME');
  await page.click('.dcard:has-text("Exact Limit Probe") [data-act=del-design]');
  await page.click('#confYes');
  await page.waitForFunction(() => !document.body.innerText.includes('Exact Limit Probe'));
  await page.click('.ph [data-act=new-design], #dGrid [data-act=new-design]');

  const modernUploadsBeforeCompressionFailure = storageUploads;
  await page.evaluate(() => {
    window.__nativeToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) { callback(null); };
  });
  await page.setInputFiles('#dFile', { name: 'compression-fails.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await page.waitForSelector('#compressErrorDialog[open]');
  ok((await page.textContent('#compressErrorMessage')).includes('compression failed') &&
    (await page.textContent('#compressErrorDetails')).includes('6.00 MiB') &&
    storageUploads === modernUploadsBeforeCompressionFailure,
    'modern compression failure is informative and sends no Storage request');
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__nativeToBlob; delete window.__nativeToBlob; });
  await page.click('#compressErrorOk');

  await page.evaluate(() => {
    window.__nativeToBlob = HTMLCanvasElement.prototype.toBlob;
    const oversizedBlob = new Blob([new Uint8Array(Math.floor(4.8 * 1024 * 1024) + 1)], { type: 'image/webp' });
    HTMLCanvasElement.prototype.toBlob = function (callback) { callback(oversizedBlob); };
  });
  await page.setInputFiles('#dFile', { name: 'still-too-large.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await page.waitForSelector('#compressErrorDialog[open]');
  ok((await page.textContent('#compressErrorDetails')).includes('IMAGE_COMPRESSION_TOO_LARGE') &&
    storageUploads === modernUploadsBeforeCompressionFailure,
    'modern compression result over target shows an error and sends no Storage request');
  await page.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__nativeToBlob; delete window.__nativeToBlob; });
  await page.click('#compressErrorOk');

  await page.setInputFiles('#dFile', { name: 'compressed-create.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await page.waitForFunction(() => document.querySelector('#compressStatus').textContent.includes('Kompresi selesai'));
  const modernCompressedBytes = Number(await page.getAttribute('#compressResultSize', 'data-bytes'));
  ok(await page.textContent('#compressName') === 'compressed-create.png' &&
    Number(await page.getAttribute('#compressOriginalSize', 'data-bytes')) === SIX_MIB &&
    modernCompressedBytes > 0 && modernCompressedBytes <= TARGET_BYTES,
    'modern compression modal reports source and result sizes within the 4.8 MiB target');
  await page.click('#compressOk');
  await page.fill('#dName', 'Compression Probe');
  await page.fill('#dCode', 'ALB-COMPRESS');
  await page.selectOption('#dCat', { label: 'Football' });
  const beforeCompressedCreate = storageUploads;
  await page.click('#dSave');
  await page.waitForFunction(() => !document.querySelector('#dDialog').open);
  ok(storageUploads === beforeCompressedCreate + 1 &&
    lastStorageUpload.bodySize === modernCompressedBytes &&
    lastStorageUpload.contentType === 'image/webp' &&
    lastStorageUpload.pathname.endsWith('.webp'),
    'modern create sends the compressed File bytes with matching WebP MIME and extension');
  await page.click('.dcard:has-text("Compression Probe") [data-act=del-design]');
  await page.click('#confYes');
  await page.waitForFunction(() => !document.body.innerText.includes('Compression Probe'));
  await page.click('.ph [data-act=new-design], #dGrid [data-act=new-design]');

  const transparentPng = Buffer.from(await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 4;
    const context = canvas.getContext('2d');
    context.clearRect(0, 0, 4, 4);
    context.fillStyle = '#e22';
    context.fillRect(0, 0, 2, 4);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  }));
  await page.setInputFiles('#dFile', {
    name: 'transparent.png', mimeType: 'image/png',
    buffer: Buffer.concat([transparentPng, Buffer.alloc(SIX_MIB - transparentPng.length)]),
  });
  await page.waitForFunction(() => document.querySelector('#compressStatus').textContent.includes('Kompresi selesai'));
  await page.waitForFunction(() => document.querySelector('#dPrev').naturalWidth > 0);
  const transparency = await page.$eval('#dPrev', async (image) => {
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const blob = await fetch(image.src).then((response) => response.blob());
    return { width: canvas.width, height: canvas.height, opaque: pixels[3], transparent: pixels[(3 * canvas.width + 3) * 4 + 3], type: blob.type };
  });
  ok(transparency.width === 4 && transparency.height === 4 &&
    transparency.opaque > 200 && transparency.transparent === 0 && transparency.type === 'image/webp',
    'compression preserves image dimensions and transparent pixels when converting PNG to WebP');
  await page.click('#compressOk');

  // valid landscape → contain, no crop
  await page.setInputFiles('#dFile', fx('landscape.png'));
  await page.waitForFunction(() => !document.querySelector('#dPrev').hidden);
  ok((await page.textContent('#dFileInfo')).includes('not 4:5'), 'non-4:5 image: warns it will not be cropped');
  const fit = await page.$eval('#dPrev', (e) => getComputedStyle(e).objectFit);
  ok(fit === 'contain', 'preview uses object-fit: contain');
  const frame = await page.$eval('.frame', (e) => { const b = e.getBoundingClientRect(); return b.width / b.height; });
  ok(Math.abs(frame - 0.8) < 0.02, 'preview frame is 4:5');
  await page.screenshot({ path: `${OUT}/04-admin-upload-dialog.png` });

  await page.fill('#dName', 'Rejected Upload');
  await page.fill('#dCode', 'ALB-REJECTED');
  await page.selectOption('#dCat', { label: 'Football' });
  await page.setInputFiles('#dFile', fx('portrait-4x5.png'));
  await page.waitForFunction(() => !document.querySelector('#dPrev').hidden);
  const errorBody = JSON.stringify({ statusCode: '400', error: 'InvalidMimeType', message: 'mime type not supported' });
  nextStorageError = { status: 400, body: errorBody };
  const uploadsBefore400 = storageUploads, deletesBefore400 = storageDeletes;
  await page.click('#dSave');
  await page.waitForSelector('#uploadErrorDialog[open]');
  const storageErrorDetails = await page.textContent('#uploadErrorDetails');
  ok((await page.textContent('#uploadErrorMessage')).includes('HTTP 400') &&
    (await page.textContent('#uploadErrorMessage')).includes('mime type not supported') &&
    storageErrorDetails.includes('HTTP status: 400') &&
    storageErrorDetails.includes('statusCode: 400') &&
    storageErrorDetails.includes('error: InvalidMimeType') &&
    storageErrorDetails.includes('message: mime type not supported') &&
    storageErrorDetails.includes(`(${lastStorageUpload.bodySize} bytes)`) &&
    storageErrorDetails.includes(errorBody), 'Storage 400 modal shows each error field, actual file bytes and the full response body');
  ok(storageUploads === uploadsBefore400 + 1 && storageDeletes === deletesBefore400 &&
    (await dbGet()).designs.length === 0, 'failed create upload sends one POST, no cleanup DELETE, and inserts no design');
  ok(lastStorageUpload.pathname === '/storage/v1/object/designs/' + lastStorageUpload.pathname.split('/').pop() &&
    /^[0-9a-f-]+\.png$/.test(lastStorageUpload.pathname.split('/').pop()) &&
    lastStorageUpload.contentType === 'image/png' &&
    lastStorageUpload.authorization === 'Bearer fake-token-' + adminId &&
    lastStorageUpload.apikey === 'test-anon-key' && lastStorageUpload.upsert === 'false',
    'upload request uses the configured bucket, UUID path, MIME type and auth/upsert headers');
  await page.click('#uploadErrorOk');

  const upload = async ({ name, code, cat, file, pub = true }) => {
    await page.click('.ph [data-act=new-design], #dGrid [data-act=new-design]');
    await page.fill('#dName', name); await page.fill('#dCode', code);
    await page.selectOption('#dCat', { label: cat });
    await page.setInputFiles('#dFile', fx(file));
    await page.waitForFunction(() => !document.querySelector('#dPrev').hidden);
    await page.evaluate((p) => { document.querySelector('#dPub').checked = p; }, pub);
    await page.click('#dSave');
    await page.waitForFunction(() => !document.querySelector('#dDialog').open, null, { timeout: 8000 });
  };
  await page.click('#dDialog [data-close]');
  await upload({ name: 'Zeta Home', code: 'alb-1', cat: 'Football', file: 'portrait-4x5.png' });
  await page.waitForSelector('#dGrid:has-text("ALB-1")'); ok(true, 'design uploaded; code normalised to uppercase');
  await upload({ name: 'Alpha Away', code: 'ALB-2', cat: 'Class Jersey', file: 'blue.jpg' });
  await upload({ name: 'Midfield Draft', code: 'ALB-3', cat: 'Football', file: 'landscape.png', pub: false });
  await upload({ name: 'Webp Test', code: 'ALB-4', cat: 'Football', file: 'green.webp' });
  await page.waitForSelector('.dcard:has-text("Webp Test")');
  ok(storage.size === 4, 'images actually stored in storage (4 objects), not browser memory');
  const dbn = await dbGet();
  ok(dbn.designs.length === 4 && dbn.designs.every((d) => d.image_url.startsWith(SB + '/storage/v1/object/public/designs/') && d.image_path), 'rows hold image_url + image_path');
  // duplicate code
  await page.click('.ph [data-act=new-design]');
  await page.fill('#dName', 'Dupe'); await page.fill('#dCode', 'alb-2');
  ok((await page.textContent('#dCodeHint')).includes('already in use'), 'duplicate design code flagged live');
  await page.selectOption('#dCat', { label: 'Football' });
  await page.setInputFiles('#dFile', fx('portrait-4x5.png'));
  await page.waitForFunction(() => !document.querySelector('#dPrev').hidden);
  await page.click('#dSave');
  ok((await page.textContent('#dErr')).length > 0 && (await dbGet()).designs.length === 4, 'duplicate code blocked, nothing saved');
  await page.fill('#dCode', 'bad code!');
  ok((await page.textContent('#dCodeHint')).includes('Use letters'), 'invalid code characters flagged');
  await page.click('#dDialog [data-close]');
  ok(storage.size === 4, 'no orphan image left behind by cancelled/blocked upload');
  await page.screenshot({ path: `${OUT}/05-admin-designs.png`, fullPage: true });

  /* ---- legacy admin upload path ---- */
  section('5b. Legacy admin upload safeguards');
  const legacy = await ctx.newPage();
  await legacy.goto(BASE + '/admin.html');
  await legacy.waitForSelector('#app:not([hidden])');
  await legacy.click('.nav-btn[data-view=designs]');
  await legacy.click('#dUpload');
  const legacyUploadsBeforeSize = storageUploads;
  await legacy.setInputFiles('#dfFile', { name: 'legacy-big.png', mimeType: 'image/png', buffer: paddedPng(TEN_MIB) });
  await legacy.waitForSelector('#dfLargeFileDialog[open]');
  ok((await legacy.textContent('#dfLargeFileTitle')) === 'File Terlalu Besar' &&
    (await legacy.textContent('#dfLargeFileName')) === 'legacy-big.png' &&
    (await legacy.textContent('#dfLargeFileSize')).includes('10.00 MiB'),
    'legacy dashboard also rejects >=10 MiB with filename and size modal');
  ok(storageUploads === legacyUploadsBeforeSize, 'legacy add form sends no Storage request for oversized files');
  await legacy.click('#dfLargeFileOk');

  await legacy.fill('#dfName', 'Legacy Rejected Upload');
  await legacy.fill('#dfCode', 'ALB-LEGACY-REJECTED');
  await legacy.selectOption('#dfCat', { label: 'Football' });
  const legacyUploadsBeforeCompressionFailure = storageUploads;
  await legacy.evaluate(() => {
    window.__nativeToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback) { callback(null); };
  });
  await legacy.setInputFiles('#dfFile', { name: 'legacy-compression-fails.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await legacy.waitForSelector('#dfCompressErrorDialog[open]');
  ok((await legacy.textContent('#dfCompressErrorDetails')).includes('6.00 MiB') &&
    storageUploads === legacyUploadsBeforeCompressionFailure,
    'legacy compression failure is informative and sends no Storage request');
  await legacy.evaluate(() => { HTMLCanvasElement.prototype.toBlob = window.__nativeToBlob; delete window.__nativeToBlob; });
  await legacy.click('#dfCompressErrorOk');

  await legacy.setInputFiles('#dfFile', { name: 'legacy-compressed-create.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await legacy.waitForFunction(() => document.querySelector('#dfCompressStatus').textContent.includes('Kompresi selesai'));
  const legacyCompressedBytes = Number(await legacy.getAttribute('#dfCompressResultSize', 'data-bytes'));
  ok(Number(await legacy.getAttribute('#dfCompressOriginalSize', 'data-bytes')) === SIX_MIB &&
    legacyCompressedBytes > 0 && legacyCompressedBytes <= TARGET_BYTES,
    'legacy compression modal reports source and result sizes within the 4.8 MiB target');
  await legacy.click('#dfCompressOk');
  const legacyErrorBody = JSON.stringify({ statusCode: '400', error: 'InvalidMimeType', message: 'mime type not supported' });
  nextStorageError = { status: 400, body: legacyErrorBody };
  const legacyUploadsBefore400 = storageUploads, legacyDeletesBefore400 = storageDeletes;
  await legacy.click('#dfSave');
  await legacy.waitForSelector('#dfStorageErrorDialog[open]');
  const legacyStorageErrorDetails = await legacy.textContent('#dfStorageErrorDetails');
  ok(legacyStorageErrorDetails.includes('statusCode: 400') &&
    legacyStorageErrorDetails.includes('error: InvalidMimeType') &&
    legacyStorageErrorDetails.includes('message: mime type not supported') &&
    legacyStorageErrorDetails.includes(`(${lastStorageUpload.bodySize} bytes)`) &&
    legacyStorageErrorDetails.includes(legacyErrorBody) &&
    (await legacy.textContent('#dfStorageErrorMessage')).includes('mime type not supported'),
    'legacy create form displays each Storage error field, actual file bytes and the full response body');
  ok(storageUploads === legacyUploadsBefore400 + 1 && storageDeletes === legacyDeletesBefore400,
    'legacy failed upload issues one POST and no spurious cleanup DELETE');
  ok(/^\/storage\/v1\/object\/designs\/\d{4}\/[0-9a-f-]+\.webp$/.test(lastStorageUpload.pathname) &&
    lastStorageUpload.contentType === 'image/webp' &&
    lastStorageUpload.bodySize === legacyCompressedBytes && lastStorageUpload.upsert === 'false',
    'legacy add upload sends compressed bytes with matching WebP MIME and extension');
  await legacy.click('#dfStorageErrorOk');
  await legacy.click('#dfCancel');

  const legacyImagePath = (await dbGet()).designs.find((d) => d.code === 'ALB-1').image_path;
  await legacy.click('.dcard:has-text("Zeta Home") [data-act=edit]');
  await legacy.setInputFiles('#dfFile', { name: 'legacy-edit-big.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await legacy.waitForFunction(() => document.querySelector('#dfCompressStatus').textContent.includes('Kompresi selesai'));
  const legacyEditCompressedBytes = Number(await legacy.getAttribute('#dfCompressResultSize', 'data-bytes'));
  await legacy.click('#dfCompressOk');
  const legacyUploadsBeforeEdit = storageUploads;
  await legacy.click('#dfSave');
  await legacy.waitForFunction(() => !document.querySelector('#designDlg').open);
  const legacyEdited = (await dbGet()).designs.find((d) => d.code === 'ALB-1');
  ok(storageUploads === legacyUploadsBeforeEdit + 1 &&
    lastStorageUpload.bodySize === legacyEditCompressedBytes &&
    lastStorageUpload.contentType === 'image/webp' &&
    lastStorageUpload.pathname.endsWith('.webp') &&
    legacyEdited.image_path !== legacyImagePath && !storage.has(legacyImagePath),
    'legacy edit uploads the compressed File and replaces the previous image');
  await legacy.close();

  // second-year / third-year data: simulate uploads in other years
  await dbSet(() => {
    const first = d.designs[0];
    const mk = (n, code, iso, catId) => d.designs.push(Object.assign({}, first, { id: 'seed-' + code, name: n, code, uploaded_at: iso, created_at: iso, category_id: catId, published: true }));
    const cj = d.categories.find((c) => c.name === 'Class Jersey').id;
    mk('Old Classic', 'ALB-OLD', '2025-03-10T08:00:00Z', cj);
    mk('Future Drop', 'ALB-NEW', '2027-01-15T08:00:00Z', first.category_id);
  });

  /* =============================================================== 6. PUBLIC INTEGRATION */
  section('6. Public catalog reads live data');
  await page.goto(BASE + '/');
  await page.waitForSelector('#grid .card');
  let n = await names();
  ok(n.length === 5 && !n.includes('Midfield Draft'), `shows 5 published designs, draft hidden → ${n.join(', ')}`);
  ok(JSON.stringify(await opts('#fYear')) === '["All","2027","2026","2025"]', 'YEAR filter: only years with designs, newest first → ' + (await opts('#fYear')).join(','));
  ok(JSON.stringify(await opts('#fCat')) === '["All","Class Jersey","Football"]', 'Category filter: only categories with live designs (not Esports/Archive) → ' + (await opts('#fCat')).join(','));
  ok(await page.$('#fType') === null, 'no Type filter in the UI');
  ok(JSON.stringify(await opts('#fSort')) === '["Latest","Oldest","A–Z","Z–A"]', 'Sort options are Latest/Oldest/A–Z/Z–A');
  ok((await page.textContent('#statCount')) === '5' && (await page.textContent('#statCats')) === '2', 'hero stats are real (5 designs / 2 categories)');
  ok(n[0] === 'Future Drop' && n[n.length - 1] === 'Old Classic', 'Latest: 2027 first, 2025 last');
  await page.selectOption('#fSort', 'oldest'); n = await names();
  ok(n[0] === 'Old Classic' && n[n.length - 1] === 'Future Drop', 'Oldest works');
  await page.selectOption('#fSort', 'az'); n = await names();
  ok(JSON.stringify(n) === JSON.stringify([...n].sort((a, b) => a.localeCompare(b))) && n[0] === 'Alpha Away', 'A–Z works → ' + n.join(', '));
  await page.selectOption('#fSort', 'za'); n = await names();
  ok(n[0] === 'Zeta Home' && n[n.length - 1] === 'Alpha Away', 'Z–A works → ' + n.join(', '));
  await page.selectOption('#fSort', 'latest');
  await page.selectOption('#fYear', '2025'); n = await names();
  ok(JSON.stringify(n) === '["Old Classic"]', 'YEAR=2025 filters correctly');
  await page.selectOption('#fYear', 'all'); await page.selectOption('#fCat', { label: 'Class Jersey' }); n = await names();
  ok(n.length === 2, 'Category=Class Jersey filters correctly → ' + n.join(', '));
  await page.fill('#search', 'alb-old'); n = await names();
  ok(JSON.stringify(n) === '["Old Classic"]', 'search by code works');
  await page.fill('#search', 'zzz');
  ok(await page.isVisible('#empty'), '"no match" state works');
  await page.click('#reset');
  ok((await names()).length === 5, 'Reset filters restores everything');
  const imgFit = await page.$eval('#grid .card-img img', (e) => getComputedStyle(e).objectFit);
  ok(imgFit === 'contain', 'catalog cards use object-fit: contain (no cropping)');
  ok(await page.$$eval('#grid img', (els) => els.every((i) => i.complete && i.naturalWidth > 0)), 'all catalog images actually load from storage');
  await page.waitForTimeout(900); await page.locator('#catalog').screenshot({ path: `${OUT}/06-public-catalog-desktop.png` });

  /* ---- share URL + WhatsApp ---- */
  section('7. Detail modal / share / shareable URL');
  await page.click('#grid .card:has-text("Zeta Home")');
  ok(await page.isVisible('#modal') && (await page.textContent('#mName')) === 'Zeta Home', 'detail modal opens');
  ok(new URL(page.url()).pathname === '/design/ALB-1', 'URL becomes /design/ALB-1');
  await page.click('#requestBtn');
  const wa = await page.getAttribute('#whatsappLink', 'href');
  ok(wa.startsWith('https://wa.me/?text=') &&
    decodeURIComponent(wa).includes('https://design.myfont-byalbdesigner.my.id/design/ALB-1') &&
    decodeURIComponent(wa).includes('ALB-1 dari ALB APPAREL') &&
    !/localhost|workers\.dev/i.test(decodeURIComponent(wa)), 'WhatsApp share link uses the canonical production domain');
  await page.click('#copyLink');
  await page.waitForFunction(() => document.querySelector('#shareStatus').textContent.length > 0);
  ok((await page.textContent('#shareStatus')).includes('copied') || (await page.textContent('#shareStatus')).includes('Unable'), 'Copy link gives feedback: ' + (await page.textContent('#shareStatus')));
  await page.click('#closeShare'); await page.keyboard.press('Escape');
  await page.waitForFunction(() => location.pathname === '/').catch(() => {}); ok(new URL(page.url()).pathname === '/', 'closing modal resets URL');
  await page.goto(BASE + '/design/alb-2');
  await page.waitForSelector('#modal[open]');
  ok((await page.textContent('#mName')) === 'Alpha Away', 'deep link /design/alb-2 opens the right design (case-insensitive)');
  await page.reload();
  await page.waitForSelector('#modal[open]');
  ok((await page.textContent('#mName')) === 'Alpha Away' && new URL(page.url()).pathname === '/design/alb-2', 'refreshing a direct design URL loads the matching design');
  ok((await page.getAttribute('link[rel=canonical]', 'href')) === 'https://design.myfont-byalbdesigner.my.id/design/ALB-2', 'detail canonical URL uses the production domain and design code');
  await page.goto(BASE + '/design/ALB-3');   // draft
  await page.waitForSelector('#notFound:not([hidden])');
  ok(!(await page.$('#modal[open]')) && (await page.textContent('#notFoundCode')) === 'ALB-3' &&
    new URL(page.url()).pathname === '/design/ALB-3', 'unpublished design URL remains on a clear not-found page');
  await page.goto(BASE + '/design/ALB-MISSING');
  await page.waitForSelector('#notFound:not([hidden])');
  ok((await page.textContent('#notFoundCode')) === 'ALB-MISSING' &&
    new URL(page.url()).pathname === '/design/ALB-MISSING', 'unknown design URL also shows not found');

  /* =============================================================== 8. ADMIN EDIT / PUBLISH / DELETE */
  section('8. Edit / publish / delete propagate to the public catalog');
  await page.goto(BASE + '/admin/');
  await page.waitForSelector('#sApp:not([hidden])');
  await page.click('.snav [data-nav=designs]');
  // filters in admin
  await page.selectOption('#fyear', '2025');
  ok((await page.$$('.dcard')).length === 1, 'admin year filter');
  await page.selectOption('#fyear', 'all'); await page.selectOption('#fstatus', 'draft');
  ok((await page.$$('.dcard')).length === 1, 'admin status filter (draft)');
  await page.selectOption('#fstatus', 'all'); await page.fill('#fq', 'webp');
  ok((await page.$$('.dcard')).length === 1, 'admin search');
  await page.fill('#fq', '');
  // edit name + category + image
  const oldPath = (await dbGet()).designs.find((d) => d.code === 'ALB-1').image_path;
  await page.click('.dcard:has-text("Zeta Home") [data-act=edit-design]');
  ok(await page.inputValue('#dName') === 'Zeta Home' && (await page.getAttribute('#dPrev', 'src')).includes(oldPath), 'edit form pre-filled incl. current image');
  const beforeOversizedEdit = storageUploads;
  await page.setInputFiles('#dFile', { name: 'too-large-edit.png', mimeType: 'image/png', buffer: paddedPng(TEN_MIB) });
  await page.waitForSelector('#largeFileDialog[open]');
  await page.click('#largeFileOk');
  await page.click('#dSave');
  await page.waitForFunction(() => !document.querySelector('#dDialog').open);
  ok(storageUploads === beforeOversizedEdit && (await dbGet()).designs.find((d) => d.code === 'ALB-1').image_path === oldPath,
    'oversized image in edit mode is not uploaded and preserves the current image');
  await page.click('.dcard:has-text("Zeta Home") [data-act=edit-design]');
  await page.fill('#dName', 'Zeta Renamed');
  await page.selectOption('#dCat', { label: 'Class Jersey' });
  await page.setInputFiles('#dFile', { name: 'compressed-edit.png', mimeType: 'image/png', buffer: paddedPng(SIX_MIB) });
  await page.waitForFunction(() => document.querySelector('#compressStatus').textContent.includes('Kompresi selesai'));
  const modernEditCompressedBytes = Number(await page.getAttribute('#compressResultSize', 'data-bytes'));
  ok(modernEditCompressedBytes > 0 && modernEditCompressedBytes <= TARGET_BYTES,
    'modern edit compression stays within target before upload');
  await page.click('#compressOk');
  const editErrorBody = JSON.stringify({ statusCode: '400', error: 'PayloadTooLarge', message: 'The object exceeded the maximum allowed size' });
  nextStorageError = { status: 400, body: editErrorBody };
  const uploadsBeforeEdit400 = storageUploads, deletesBeforeEdit400 = storageDeletes;
  await page.click('#dSave');
  await page.waitForSelector('#uploadErrorDialog[open]');
  const editStorageErrorDetails = await page.textContent('#uploadErrorDetails');
  ok(editStorageErrorDetails.includes('statusCode: 400') &&
    editStorageErrorDetails.includes('error: PayloadTooLarge') &&
    editStorageErrorDetails.includes('message: The object exceeded the maximum allowed size') &&
    editStorageErrorDetails.includes(`(${lastStorageUpload.bodySize} bytes)`) &&
    editStorageErrorDetails.includes(editErrorBody) &&
    (await page.textContent('#uploadErrorMessage')).includes('The object exceeded the maximum allowed size'),
    'edit upload exposes each Storage error field, actual file bytes and the full response body');
  ok(storageUploads === uploadsBeforeEdit400 + 1 && storageDeletes === deletesBeforeEdit400 &&
    (await dbGet()).designs.find((d) => d.code === 'ALB-1').image_path === oldPath,
    'failed edit upload keeps the existing database row and image');
  await page.click('#uploadErrorOk');
  await page.waitForFunction(() => !document.querySelector('#dSave').disabled);
  const beforeCompressedEditSave = storageUploads;
  await page.click('#dSave');
  await page.waitForFunction(() => !document.querySelector('#dDialog').open);
  const e1 = (await dbGet()).designs.find((d) => d.code === 'ALB-1');
  ok(e1.name === 'Zeta Renamed' && e1.image_path !== oldPath &&
    storageUploads === beforeCompressedEditSave + 1 &&
    lastStorageUpload.bodySize === modernEditCompressedBytes &&
    lastStorageUpload.contentType === 'image/webp' && lastStorageUpload.pathname.endsWith('.webp'),
    'edit saves compressed bytes with matching MIME and extension');
  ok(!storage.has(oldPath) && storage.has(e1.image_path), 'replaced image: old file removed from storage, new one stored');
  // edit keeps own code without false "duplicate"
  await page.click('.dcard:has-text("Zeta Renamed") [data-act=edit-design]');
  ok((await page.textContent('#dCodeHint')) === '', 'editing a design does not flag its own code as duplicate');
  await page.click('#dDialog [data-close]');
  // publish toggle
  await page.click('.dcard:has-text("Webp Test") [data-act=toggle-pub]');
  await page.waitForSelector('.dcard:has-text("Webp Test") .pill:has-text("Draft")');
  ok(true, 'unpublish via toggle');
  await page.click('.dcard:has-text("Midfield Draft") [data-act=toggle-pub]');
  await page.waitForSelector('.dcard:has-text("Midfield Draft") .pill:has-text("Published")');
  ok(true, 'publish via toggle');
  // public reflects
  const pub = await ctx.newPage();
  await pub.goto(BASE + '/');
  await pub.waitForSelector('#grid .card');
  let pn = await pub.$$eval('#grid .card h3', (e) => e.map((x) => x.textContent));
  ok(pn.includes('Zeta Renamed') && !pn.includes('Zeta Home'), 'public: renamed design shows new name');
  ok(!pn.includes('Webp Test') && pn.includes('Midfield Draft'), 'public: unpublished hidden, newly published visible');
  const catOpts = await pub.$$eval('#fCat option', (e) => e.map((x) => x.textContent));
  ok(JSON.stringify(catOpts) === '["All","Class Jersey","Football"]', 'public: category filter follows changes → ' + catOpts.join(','));
  await pub.selectOption('#fCat', { label: 'Class Jersey' });
  pn = await pub.$$eval('#grid .card h3', (e) => e.map((x) => x.textContent));
  ok(pn.includes('Zeta Renamed'), 'public: design moved to new category appears under it');
  // delete design with confirmation
  await page.click('.dcard:has-text("Midfield Draft") [data-act=del-design]');
  ok(await page.isVisible('#confirmDialog'), 'confirmation modal shown before delete');
  await page.click('#confNo');
  ok((await dbGet()).designs.some((d) => d.code === 'ALB-3'), 'cancel keeps the design');
  const delPath = (await dbGet()).designs.find((d) => d.code === 'ALB-3').image_path;
  await page.click('.dcard:has-text("Midfield Draft") [data-act=del-design]');
  await page.click('#confYes');
  await page.waitForFunction(() => !document.querySelector('#confirmDialog').open);
  await page.waitForFunction(() => !document.body.innerText.includes('Midfield Draft'));
  ok(!(await dbGet()).designs.some((d) => d.code === 'ALB-3'), 'design deleted from database');
  ok(!storage.has(delPath), 'its image was removed from storage');
  await pub.reload(); await pub.waitForSelector('#grid .card');
  ok(!(await pub.$$eval('#grid .card h3', (e) => e.map((x) => x.textContent))).includes('Midfield Draft'), 'public: deleted design gone');
  await pub.close();

  /* =============================================================== 9. CATEGORY DELETE RULES */
  section('9. Category delete rules');
  await page.click('.snav [data-nav=categories]');
  await page.click('tr:has-text("Football") [data-act=del-cat]');
  ok(await page.isVisible('#cdDialog') && (await page.textContent('#cdMsg')).includes('used by'), 'category in use → warning dialog (no silent delete)');
  await page.click('#cdForm label:has([value=hide])'); await page.click('#cdApply');
  await page.waitForFunction(() => !document.querySelector('#cdDialog').open);
  ok((await dbGet()).categories.find((c) => c.name === 'Football').active === false, '"Hide instead" sets status Hidden');
  const p2 = await ctx.newPage(); await p2.goto(BASE + '/'); await p2.waitForSelector('#grid .card');
  ok(!(await p2.$$eval('#fCat option', (e) => e.map((x) => x.textContent))).includes('Football'), 'public: hidden category disappears from filter');
  ok(!(await p2.$$eval('#grid .card .tag', (e) => e.map((x) => x.textContent))).includes('Football'), 'public: designs in hidden category are not shown');
  await p2.close();
  await page.click('tr:has-text("Football") [data-act=del-cat]');
  await page.click('#cdForm label:has([value=move]) b');
  await page.selectOption('#cdTarget', { label: 'Class Jersey' });
  await page.click('#cdApply');
  await page.waitForFunction(() => !document.querySelector('#cdDialog').open);
  const d9 = await dbGet();
  ok(!d9.categories.some((c) => c.name === 'Football') && d9.designs.every((d) => d.category_id !== undefined && d9.categories.some((c) => c.id === d.category_id)), '"Move then delete": category gone, no orphan designs');
  await page.click('tr:has-text("Archive") [data-act=del-cat]');
  ok(await page.isVisible('#confirmDialog'), 'unused category → simple confirm');
  await page.click('#confYes');
  await page.waitForFunction(() => !document.querySelector('#confirmDialog').open);
  ok(!(await dbGet()).categories.some((c) => c.name === 'Archive'), 'unused category deleted');

  /* =============================================================== 10. OVERVIEW WITH DATA */
  section('10. Overview with data');
  await page.click('.snav [data-nav=overview]');
  await page.waitForSelector('.stat b');
  const d10 = await dbGet();
  const st = await page.$$eval('.stat b', (e) => e.map((x) => +x.textContent));
  const pubCount = d10.designs.filter((d) => d.published).length;
  ok(st[0] === d10.designs.length && st[1] === d10.categories.length && st[3] === pubCount, `stats match DB (${st.join('/')})`);
  ok((await page.$$('.li')).length === Math.min(5, d10.designs.length), 'Recent uploads list present');
  ok(await page.isVisible('text=Quick actions') && await page.isVisible('text=Catalog management'), 'Quick Actions + Catalog Management sections');
  await page.screenshot({ path: `${OUT}/07-admin-overview.png`, fullPage: true });

  /* =============================================================== 11. SIGN OUT */
  section('11. Sign out');
  await page.click('#signOut');
  await page.waitForSelector('#sLogin:not([hidden])');
  await page.goto(BASE + '/admin/#/designs');
  await page.waitForSelector('#sLogin:not([hidden])');
  ok(await page.isHidden('#sApp'), 'after sign-out /admin#/designs requires login again');

  /* =============================================================== 12. RESPONSIVE */
  section('12. Responsive');
  const mob = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  await mob.route('**/supabase-js@2.45.4/**', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8') }));
  await mob.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: `window.ALB_CONFIG={SUPABASE_URL:'${SB}',SUPABASE_ANON_KEY:'k',BUCKET:'designs',TIMEZONE:'Asia/Jakarta'};` }));
  await mob.route(/fonts\./, (r) => r.abort());
  await mob.route(`${SB}/**`, (r) => { const o = storage.get(new URL(r.request().url()).pathname.replace(/^\/storage\/v1\/object\/public\/designs\//, '')); o ? r.fulfill({ contentType: o.type, body: o.body, headers: CORS }) : r.fulfill({ status: 404, headers: CORS, body: '' }); });
  const dump = await page.evaluate(() => localStorage.getItem('fake.db'));
  await mob.addInitScript((s) => localStorage.setItem('fake.db', s), dump);
  const mp = await mob.newPage();
  await mp.goto(BASE + '/'); await mp.waitForSelector('#grid .card');
  const ov = await mp.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(ov <= 0, 'public mobile: no horizontal overflow');
  await mp.waitForTimeout(900); await mp.evaluate(() => document.querySelector('#catalog').scrollIntoView()); await mp.screenshot({ path: `${OUT}/08-public-mobile.png` });
  await mp.click('#burger'); ok(await mp.isVisible('#nav'), 'mobile menu opens');
  const ap = await mob.newPage();
  await ap.addInitScript(() => localStorage.setItem('fake.session', JSON.stringify({ access_token: 'fake-token-aaaaaaaa-0000-4000-8000-000000000001', user: { id: 'aaaaaaaa-0000-4000-8000-000000000001', email: 'admin@alb.test' } })));
  await ap.goto(BASE + '/admin/#/designs'); await ap.waitForSelector('.dcard');
  const ov2 = await ap.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  ok(ov2 <= 0, 'admin mobile: no horizontal overflow');
  await ap.screenshot({ path: `${OUT}/09-admin-mobile.png` });
  await ap.click('[data-act=new-design]');
  await ap.screenshot({ path: `${OUT}/10-admin-mobile-dialog.png` });

  /* =============================================================== 13. UNCONFIGURED */
  section('13. Unconfigured deployment degrades gracefully');
  const raw = await browser.newContext();
  await raw.route(/fonts\./, (r) => r.abort());
  await raw.route('**/supabase-js@2.45.4/**', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(__dirname, 'fake-supabase.js'), 'utf8') }));
  await raw.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: 'window.ALB_CONFIG={};' }));
  const rp = await raw.newPage();
  await rp.goto(BASE + '/'); await rp.waitForSelector('#error:not([hidden])');
  ok((await rp.textContent('#errorMsg')).includes('not connected'), 'public site shows a clear message instead of crashing');
  await rp.goto(BASE + '/admin/'); await rp.waitForSelector('#sSetup:not([hidden])');
  ok(true, 'admin shows setup-required screen');

  console.log(`\n${errors.length ? 'Runtime errors:\n' + errors.join('\n') : 'No unexpected console/page errors.'}`);
  ok(errors.length === 0, 'no unexpected runtime errors');
  console.log(`\n${pass} passed, ${failed} failed`);
  await browser.close(); server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
