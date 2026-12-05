/* TEST DOUBLE for @supabase/supabase-js (subset used by ALB APPAREL).
 * Emulates the RLS rules from supabase/schema.sql and the unique / FK constraints, backed by localStorage,
 * so the whole UI can be exercised without a live Supabase project. NOT shipped to production. */
(function () {
  const KEY = 'fake.db', SKEY = 'fake.session';
  const load = () => JSON.parse(localStorage.getItem(KEY));
  const save = (d) => localStorage.setItem(KEY, JSON.stringify(d));
  const uid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16);
  });
  const rls = () => ({ code: '42501', message: 'new row violates row-level security policy' });

  function createClient(url, key, opts) {
    const persist = !opts || !opts.auth || opts.auth.persistSession !== false;
    const listeners = [];
    const session = () => {
      if (!persist) return null;
      const s = localStorage.getItem(SKEY);
      return s ? JSON.parse(s) : null;
    };
    const isAdmin = () => { const s = session(); return !!(s && load().admins.includes(s.user.id)); };

    class Q {
      constructor(table) { this.t = table; this.op = 'select'; this.filters = []; this.ord = null; this.payload = null; this.one = null; }
      select() { return this; }
      insert(p) { this.op = 'insert'; this.payload = p; return this; }
      update(p) { this.op = 'update'; this.payload = p; return this; }
      delete() { this.op = 'delete'; return this; }
      eq(c, v) { this.filters.push([c, v]); return this; }
      order(c, o) { this.ord = [c, !(o && o.ascending === false)]; return this; }
      single() { this.one = 'single'; return this; }
      maybeSingle() { this.one = 'maybe'; return this; }
      then(res, rej) { return this.run().then(res, rej); }

      async run() {
        await new Promise((r) => setTimeout(r, 15));
        const d = load(), admin = isAdmin(), s = session();
        const tbl = this.t;
        const catActive = (id) => (d.categories.find((c) => c.id === id) || {}).active;
        const visible = (row) => {
          if (tbl === 'admins') return !!s && row.user_id === s.user.id;
          if (admin) return true;
          if (tbl === 'categories') return row.active;
          if (tbl === 'designs') return row.published && catActive(row.category_id);
          return false;
        };
        const match = (row) => this.filters.every(([c, v]) => row[c] === v);
        const now = new Date().toISOString();
        let out = [];
        try {
          if (tbl === 'admins') {
            out = d.admins.map((u) => ({ user_id: u })).filter(visible).filter(match);
          } else if (this.op === 'select') {
            out = d[tbl].filter(visible).filter(match);
          } else {
            if (!admin) return { data: null, error: rls() };
            const rows = d[tbl];
            if (this.op === 'insert') {
              const r = Object.assign(tbl === 'designs'
                ? { id: uid(), published: false, uploaded_at: now, created_at: now, updated_at: now }
                : { id: uid(), active: true, created_at: now, updated_at: now }, this.payload);
              this.check(d, r, null);
              rows.push(r); out = [r];
            } else if (this.op === 'update') {
              out = rows.filter(match);
              out.forEach((r) => { const n = Object.assign({}, r, this.payload, { updated_at: now }); this.check(d, n, r.id); Object.assign(r, n); });
            } else {
              out = rows.filter(match);
              if (tbl === 'categories') out.forEach((c) => {
                if (d.designs.some((x) => x.category_id === c.id)) { const e = new Error('violates foreign key constraint'); e.code = '23503'; throw e; }
              });
              d[tbl] = rows.filter((r) => !out.includes(r));
            }
            save(d);
          }
        } catch (e) { return { data: null, error: { code: e.code, message: e.message } }; }
        if (this.ord) { const [c, asc] = this.ord; out = out.slice().sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
        out = JSON.parse(JSON.stringify(out));
        if (this.one === 'single') return out.length === 1 ? { data: out[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } };
        if (this.one === 'maybe') return { data: out[0] || null, error: null };
        return { data: out, error: null };
      }
      check(d, r, selfId) {
        const dup = (msg) => { const e = new Error(msg); e.code = '23505'; throw e; };
        if (this.t === 'designs') {
          if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(r.code)) { const e = new Error('violates check constraint'); e.code = '23514'; throw e; }
          if (d.designs.some((x) => x.id !== selfId && x.code.toLowerCase() === r.code.toLowerCase())) dup('duplicate key value violates unique constraint "designs_code_key"');
          if (!d.categories.some((c) => c.id === r.category_id)) { const e = new Error('violates foreign key constraint'); e.code = '23503'; throw e; }
        } else {
          if (d.categories.some((x) => x.id !== selfId && x.name.toLowerCase() === r.name.toLowerCase())) dup('duplicate key value violates unique constraint "categories_name_key"');
          if (d.categories.some((x) => x.id !== selfId && x.slug === r.slug)) dup('duplicate key value violates unique constraint "categories_slug_key"');
        }
      }
    }

    return {
      from: (t) => new Q(t),
      auth: {
        async getSession() { return { data: { session: session() }, error: null }; },
        async signInWithPassword({ email, password }) {
          const u = load().users.find((x) => x.email === email && x.password === password);
          if (!u) return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
          const s = { access_token: 'fake-token-' + u.id, user: { id: u.id, email: u.email } };
          if (persist) localStorage.setItem(SKEY, JSON.stringify(s));
          return { data: { user: s.user, session: s }, error: null };
        },
        async signOut() { localStorage.removeItem(SKEY); listeners.forEach((f) => f('SIGNED_OUT', null)); return { error: null }; },
        onAuthStateChange(cb) { listeners.push(cb); return { data: { subscription: { unsubscribe() {} } } }; },
      },
      storage: {
        from: (bucket) => ({
          getPublicUrl(path) {
            return { data: { publicUrl: `${url}/storage/v1/object/public/${bucket}/${path}` } };
          },
          async remove(paths) {
            if (!isAdmin()) return { data: null, error: rls() };
            const r = await fetch(`${url}/storage/v1/object/${bucket}`, {
              method: 'DELETE', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session().access_token },
              body: JSON.stringify({ prefixes: paths }),
            });
            return r.ok ? { data: [], error: null } : { data: null, error: { message: 'remove failed' } };
          },
        }),
      },
    };
  }
  window.supabase = { createClient };
})();
