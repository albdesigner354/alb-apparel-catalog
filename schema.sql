-- ALB APPAREL Design Catalog — Supabase schema (run once in SQL Editor).
-- Creates: categories, designs, admins, RLS policies, and the public Storage bucket "design-images".
-- Does NOT touch any existing tables. Safe to re-run (idempotent where possible).

create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 40),
  slug       text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists categories_slug_key on public.categories (slug);
create unique index if not exists categories_name_lower on public.categories (lower(name));

create table if not exists public.designs (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 80),
  code        text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$'),
  category_id uuid references public.categories(id) on delete set null,   -- deleting a category un-categorizes its designs
  image_url   text not null,
  image_path  text not null,                                                -- storage object path, used to delete the file
  uploaded_at timestamptz not null default now(),                           -- source of the public YEAR filter
  published   boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index if not exists designs_code_lower on public.designs (lower(code));   -- design code is unique (case-insensitive)
create index if not exists designs_category_idx on public.designs (category_id);
create index if not exists designs_uploaded_idx on public.designs (uploaded_at desc);

create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists categories_touch on public.categories;
create trigger categories_touch before update on public.categories for each row execute function public.touch_updated_at();
drop trigger if exists designs_touch on public.designs;
create trigger designs_touch before update on public.designs for each row execute function public.touch_updated_at();

-- Admin allow-list (Supabase Auth users who may manage the catalog)
create table if not exists public.admins (user_id uuid primary key references auth.users(id) on delete cascade);
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.admins where user_id = auth.uid()) $$;

-- Row Level Security
alter table public.categories enable row level security;
alter table public.designs    enable row level security;
alter table public.admins     enable row level security;

drop policy if exists "categories read" on public.categories;
create policy "categories read"  on public.categories for select using (active or public.is_admin());
drop policy if exists "categories admin write" on public.categories;
create policy "categories admin write" on public.categories for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "designs read" on public.designs;
create policy "designs read"     on public.designs for select using (published or public.is_admin());   -- public sees Published only
drop policy if exists "designs admin write" on public.designs;
create policy "designs admin write" on public.designs for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "admins self read" on public.admins;
create policy "admins self read" on public.admins for select using (user_id = auth.uid());

-- Storage: one public-read bucket, admin-only writes
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('design-images', 'design-images', true, 10485760, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "design-images admin insert" on storage.objects;
create policy "design-images admin insert" on storage.objects for insert to authenticated with check (bucket_id = 'design-images' and public.is_admin());
drop policy if exists "design-images admin update" on storage.objects;
create policy "design-images admin update" on storage.objects for update to authenticated using (bucket_id = 'design-images' and public.is_admin());
drop policy if exists "design-images admin delete" on storage.objects;
create policy "design-images admin delete" on storage.objects for delete to authenticated using (bucket_id = 'design-images' and public.is_admin());

-- ---------------------------------------------------------------------------
-- AFTER running this file:
-- 1) Authentication → Users → "Add user" (email + password) for each admin. Disable public sign-ups
--    (Authentication → Providers → Email → turn off "Allow new users to sign up").
-- 2) Allow-list that user as admin:
--      insert into public.admins (user_id) select id from auth.users where email = 'YOUR-ADMIN-EMAIL';
-- 3) Put Project URL + anon key into config.js. Never put the service_role key in frontend files.
