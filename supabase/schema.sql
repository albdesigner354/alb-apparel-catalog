-- ALB APPAREL — database, security (RLS) and storage.
-- Jalankan SEKALI di Supabase Dashboard → SQL Editor. Aman dijalankan ulang (idempotent).

-- ---------------------------------------------------------------- TABLES
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  slug        text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  active      boolean not null default true,          -- category status (Active / Hidden)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists categories_name_key on public.categories (lower(btrim(name)));
create unique index if not exists categories_slug_key on public.categories (slug);

create table if not exists public.designs (
  id           uuid primary key default gen_random_uuid(),
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  code         text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  category_id  uuid not null references public.categories(id) on delete restrict,
  image_url    text not null,
  image_path   text not null,                          -- path object di Storage (untuk hapus/ganti gambar)
  uploaded_at  timestamptz not null default now(),     -- sumber filter YEAR
  published    boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists designs_code_key on public.designs (lower(code));  -- Design Code unik
create index if not exists designs_published_idx on public.designs (published, uploaded_at desc);
create index if not exists designs_category_idx on public.designs (category_id);

-- Daftar admin. Hanya user yang ada di tabel ini yang boleh menulis apa pun.
create table if not exists public.admins (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- updated_at
create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists categories_touch on public.categories;
create trigger categories_touch before update on public.categories
  for each row execute function public.touch_updated_at();

drop trigger if exists designs_touch on public.designs;
create trigger designs_touch before update on public.designs
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------- ADMIN CHECK
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

-- ---------------------------------------------------------------- RLS
alter table public.categories enable row level security;
alter table public.designs    enable row level security;
alter table public.admins     enable row level security;

drop policy if exists categories_public_read on public.categories;
create policy categories_public_read on public.categories
  for select to anon, authenticated using (active);

drop policy if exists categories_admin_all on public.categories;
create policy categories_admin_all on public.categories
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists designs_public_read on public.designs;
create policy designs_public_read on public.designs
  for select to anon, authenticated
  using (published and exists (select 1 from public.categories c where c.id = category_id and c.active));

drop policy if exists designs_admin_all on public.designs;
create policy designs_admin_all on public.designs
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists admins_self_read on public.admins;
create policy admins_self_read on public.admins
  for select to authenticated using (user_id = auth.uid());

grant select on public.categories, public.designs to anon;
grant select, insert, update, delete on public.categories, public.designs to authenticated;
grant select on public.admins to authenticated;

-- ---------------------------------------------------------------- STORAGE
-- Bucket publik (gambar katalog boleh dilihat siapa pun), tapi hanya admin yang boleh upload/ubah/hapus.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('designs', 'designs', true, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists designs_bucket_admin_select on storage.objects;
create policy designs_bucket_admin_select on storage.objects
  for select to authenticated using (bucket_id = 'designs' and public.is_admin());

drop policy if exists designs_bucket_admin_insert on storage.objects;
create policy designs_bucket_admin_insert on storage.objects
  for insert to authenticated with check (bucket_id = 'designs' and public.is_admin());

drop policy if exists designs_bucket_admin_update on storage.objects;
create policy designs_bucket_admin_update on storage.objects
  for update to authenticated
  using (bucket_id = 'designs' and public.is_admin())
  with check (bucket_id = 'designs' and public.is_admin());

drop policy if exists designs_bucket_admin_delete on storage.objects;
create policy designs_bucket_admin_delete on storage.objects
  for delete to authenticated using (bucket_id = 'designs' and public.is_admin());

-- ---------------------------------------------------------------- JADIKAN USER SEBAGAI ADMIN
-- 1) Buat user di Authentication → Users → Add user (email + password pilihan Anda).
-- 2) Jalankan (ganti emailnya):
--
--   insert into public.admins (user_id)
--   select id from auth.users where email = 'email-admin@contoh.com'
--   on conflict do nothing;
