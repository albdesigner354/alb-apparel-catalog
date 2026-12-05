# ALB APPAREL — Dynamic Catalog + Admin Dashboard

Katalog publik (`/`) dan Admin Dashboard (`/admin`) sekarang memakai satu database. Tidak ada data desain di kode;
semua berasal dari Supabase (Postgres + Storage + Auth). Tetap situs statis (HTML/CSS/JS) — tidak perlu build.

```
index.html  style.css  script.js     katalog publik
alb-core.js                          data layer bersama (Supabase client, helper, upload dengan progress)
config.js                            URL + anon key Supabase  ← ISI INI
admin/                               dashboard (index.html, admin.css, admin.js)
supabase/schema.sql                  tabel, RLS, storage bucket  ← JALANKAN SEKALI
wrangler.jsonc, vercel.json          deployment config (pilih sesuai hosting)
tests/                               tes end-to-end Playwright (opsional)
```

## Setup (±10 menit)

1. **Buat project Supabase** (gratis) di supabase.com.
2. **SQL Editor** → tempel isi `supabase/schema.sql` → Run. (Membuat tabel `categories`, `designs`, `admins`, kebijakan RLS, dan bucket `designs`.)
3. **Authentication → Providers → Email**: matikan **"Allow new users to sign up"** (supaya tidak ada yang bisa mendaftar sendiri).
4. **Authentication → Users → Add user**: buat akun admin (email + password pilihan Anda; tidak ada password di source code).
5. **SQL Editor**, jadikan akun itu admin (ganti emailnya):
   ```sql
   insert into public.admins (user_id)
   select id from auth.users where email = 'email-admin@contoh.com'
   on conflict do nothing;
   ```
6. **Project Settings → API**: salin *Project URL* dan *anon public key* ke `config.js`.
   (anon key memang publik; **jangan** pernah memasukkan `service_role` key.)
7. Upload semua file ke hosting. Buka `/admin`, login, buat kategori, upload desain.

## Rewrite URL (penting untuk link share)

Link share `/design/ALB-1` hanya jalan jika hosting menyediakan SPA fallback ke `index.html`.
- Cloudflare Workers → `wrangler.jsonc` mengaktifkan `single-page-application` untuk static assets; URL tetap `/design/KODE`.
- Vercel → `vercel.json` (sudah disertakan)
- Netlify / Cloudflare Pages → atur SPA fallback sesuai konfigurasi hosting tersebut.
- Apache/cPanel → tambahkan di `.htaccess`: `RewriteEngine On` + `RewriteRule ^design/ /index.html [L]`

Hapus file yang tidak dipakai hosting Anda. `/admin` memakai `admin/index.html` sehingga bekerja tanpa rewrite.

## Cara kerja keamanan

- Siapa pun boleh **membaca** desain yang *published* dengan kategori *active*.
- **Menulis** (upload/edit/hapus desain, kategori, file gambar) hanya untuk user yang ada di tabel `admins` — dipaksa oleh Row Level Security di database & storage, bukan sekadar menyembunyikan tombol.
- Halaman katalog publik memakai klien anonim tanpa sesi, jadi admin yang sedang login pun tidak melihat draft di katalog publik.

## Aturan data

- **YEAR** = tahun `uploaded_at` (zona waktu Asia/Jakarta), hanya tahun yang punya desain, terbaru di atas.
- **Category** = kategori dari dashboard yang *active* dan punya minimal 1 desain published.
- **Sort** = Latest / Oldest (tanggal upload), A–Z / Z–A (nama).
- **Design Code** unik (tidak membedakan huruf besar/kecil), hanya `A-Z a-z 0-9 . _ -`, otomatis huruf besar.
- Gambar: PNG / JPG / JPEG / WEBP, maks 5 MB, divalidasi isi file (bukan hanya ekstensi). Disimpan utuh (tidak di-crop), ditampilkan `object-fit: contain` pada bingkai 4:5.
- Hapus desain → baris + file gambar di storage ikut dihapus. Ganti gambar → file lama dihapus.
- Kategori yang masih dipakai tidak bisa dihapus begitu saja: dashboard menawarkan **Hide** (sembunyikan) atau **pindahkan desain ke kategori lain lalu hapus**. Database juga menolak (`on delete restrict`) sebagai pengaman terakhir.

## Menjalankan tes

```bash
npm i playwright   # sekali saja
node tests/e2e.js
```
Tes memakai *fake Supabase* (`tests/fake-supabase.js`) yang meniru aturan RLS & constraint, jadi tidak butuh project Supabase.
