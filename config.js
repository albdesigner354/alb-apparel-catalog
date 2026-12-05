/* ALB APPAREL — konfigurasi koneksi.
 * Isi dari Supabase Dashboard → Project Settings → API.
 * SUPABASE_ANON_KEY memang publik (aman di frontend) karena akses dijaga RLS di supabase/schema.sql.
 * JANGAN PERNAH menaruh service_role key atau password admin di file ini. */
window.ALB_CONFIG = {
  SUPABASE_URL: 'https://kmslkjbjlmovgntyvbbf.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_jGcCzGWdicmTYx61i28YDQ_urIVAFud',
  BUCKET: 'designs',
  TIMEZONE: 'Asia/Jakarta',
  PUBLIC_ORIGIN: 'https://design.myfont-byalbdesigner.my.id',
};
