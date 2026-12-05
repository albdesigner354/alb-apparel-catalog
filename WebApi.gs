/**
 * WebApi.gs — API tambahan untuk Index.html (ORDERDESAIN).
 * Fungsi lama di Setup.gs (doGet, getWebAppDashboardData, createWebOrder, createWebPayment) TIDAK diubah.
 * Hapus data = arsip (Status Data "Diarsipkan"), sesuai aturan Setup.gs.
 */
function webRowById_(sh, id, max) {
  const i = sh.getRange(2, 1, max - 1, 1).getDisplayValues().flat().indexOf(String(id).trim());
  return i < 0 ? -1 : i + 2;
}
function webToday_() { return Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd'); }

/** Satu request untuk semua data UI (hemat panggilan server). */
function getWebAppData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone() || 'Asia/Jakarta';
  const iso = v => v instanceof Date ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : '';
  const rows = (n, w) => {
    const s = ss.getSheetByName(n);
    if (!s) throw new Error('Sheet ' + n + ' belum ada. Jalankan setup().');
    return s.getRange(2, 1, s.getMaxRows() - 1, w).getValues().filter(r => String(r[0]).trim());
  };
  const orders = rows('Orderan', 26).filter(x => x[16] !== 'Diarsipkan').map(x => ({
    id: String(x[0]), date: iso(x[1]), cid: String(x[2]), customer: String(x[3]), project: String(x[4]), type: String(x[5]),
    brief: String(x[6]), price: Number(x[7]) || 0, deadline: iso(x[8]), work: String(x[9]), prio: String(x[10]), note: String(x[11]),
    dueDate: iso(x[13]), billed: Number(x[17]) || 0, paid: Number(x[18]) || 0, debt: Number(x[19]) || 0,
    pay: String(x[20]), due: x[21] === 'Ya', late: x[22] === 'Ya'
  })).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
  const customers = rows('Pelanggan', 10).map(x => ({ id: String(x[0]), name: String(x[1]), wa: String(x[2]), orders: Number(x[5]) || 0, billed: Number(x[6]) || 0, paid: Number(x[7]) || 0, debt: Number(x[8]) || 0 }));
  const payments = rows('Pembayaran', 11).map(x => ({ id: String(x[0]), orderId: String(x[1]), date: iso(x[2]), amount: Number(x[3]) || 0, method: String(x[4]), note: String(x[5]), kind: String(x[7]), status: String(x[8]), customer: String(x[10]) }))
    .sort((a, b) => b.date.localeCompare(a.date));
  const invoices = rows('Invoice', 3).map(x => ({ id: String(x[0]), orderId: String(x[1]), date: iso(x[2]) }));
  const st = ss.getSheetByName('Pengaturan').getRange('U2:U11').getDisplayValues().flat();
  return { orders, customers, payments, invoices,
    settings: { name: st[0], address: st[1], wa: st[2], bank: st[6], dana: st[7], owner: st[8], closing: st[9] } };
}

/** Order baru + WhatsApp pelanggan + catatan + DP (sebagai transaksi Pembayaran). */
function createWebOrderWithDp(p) {
  p = p || {};
  const price = Number(p.price) || 0, dp = Number(p.dp) || 0;
  if (dp < 0 || dp > price) throw new Error('DP tidak boleh lebih besar dari harga desain.');
  const r = createWebOrder(p), ss = SpreadsheetApp.getActiveSpreadsheet();
  const pl = ss.getSheetByName('Pelanggan'), wa = String(p.whatsapp || '').trim();
  const pr = webRowById_(pl, r.customerId, 1000);
  if (wa && pr > 0 && !String(pl.getRange(pr, 3).getDisplayValue()).trim()) pl.getRange(pr, 3).setNumberFormat('@').setValue(wa);
  const os = ss.getSheetByName('Orderan'), or = webRowById_(os, r.id, 2000);
  if (or > 0 && p.note) os.getRange(or, 12).setValue(String(p.note));
  if (dp > 0) createWebPayment({ orderId: r.id, amount: dp, paymentDate: p.orderDate || webToday_(), method: p.method || 'Transfer Bank', note: 'DP' });
  r.message = 'Order ' + r.id + ' berhasil disimpan' + (dp > 0 ? ' beserta DP.' : '.');
  return r;
}

function updateWebOrder(p) {
  p = p || {};
  const lock = LockService.getUserLock(); lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Orderan');
    const row = webRowById_(sh, p.id, 2000);
    if (row < 0) throw new Error('Order ' + p.id + ' tidak ditemukan.');
    const project = String(p.project || '').trim(), price = Number(p.price);
    if (!project) throw new Error('Nama proyek wajib diisi.');
    if (!Number.isFinite(price) || price < 0) throw new Error('Harga harus angka ≥ 0.');
    const cust = webGetOrCreateCustomer_(ss, p.customer);
    const work = String(p.workStatus || 'Belum Dikerjakan');
    sh.getRange(row, 2).setValue(webParseDate_(p.orderDate, 'Tanggal order', true));
    sh.getRange(row, 3).setValue(cust.id);
    sh.getRange(row, 5, 1, 8).setValues([[project, String(p.designType || 'Lainnya'), String(p.brief || ''), price,
      webParseDate_(p.deadline, 'Deadline', false), work, String(p.priority || 'Normal'), String(p.note || '')]]);
    const t = new Date(); t.setHours(0, 0, 0, 0);
    if (work === 'Selesai' && sh.getRange(row, 13).getValue() === '') sh.getRange(row, 13).setValue(t);
    if (work === 'Dibatalkan' && sh.getRange(row, 16).getValue() === '') sh.getRange(row, 16).setValue(t);
    sh.getRange(row, 26).setValue(new Date());
    SpreadsheetApp.flush();
    log_('Ubah', 'Orderan', p.id, '', work, 'Diubah dari Web App');
    return { ok: true, message: 'Order ' + p.id + ' diperbarui.' };
  } finally { lock.releaseLock(); }
}

function archiveWebOrder(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Orderan'), row = webRowById_(sh, id, 2000);
  if (row < 0) throw new Error('Order tidak ditemukan.');
  sh.getRange(row, 17).setValue('Diarsipkan'); sh.getRange(row, 26).setValue(new Date());
  log_('Arsip', 'Orderan', id, 'Aktif', 'Diarsipkan', 'Diarsipkan dari Web App');
  return { ok: true, message: 'Order ' + id + ' diarsipkan.' };
}

function voidWebPayment(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Pembayaran'), row = webRowById_(sh, id, 3000);
  if (row < 0) throw new Error('Pembayaran tidak ditemukan.');
  sh.getRange(row, 9).setValue('Void');
  log_('Void Pembayaran', 'Pembayaran', id, 'Valid', 'Void', 'Di-void dari Web App');
  return { ok: true, message: 'Pembayaran ' + id + ' di-void.' };
}

/** Pastikan order punya ID invoice di sheet Invoice (dipakai saat cetak). */
function ensureWebInvoice(orderId) {
  const lock = LockService.getUserLock(); lock.waitLock(30000);
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Invoice');
    const ids = sh.getRange(2, 1, 999, 2).getDisplayValues();
    const f = ids.find(r => r[1] === orderId && r[0]);
    if (f) return { id: f[0] };
    const row = webFirstEmptyRow_(sh, 1000), t = new Date(), id = nextId_('INV-' + t.getFullYear(), 'INV-' + t.getFullYear() + '-', 4);
    sh.getRange(row, 1, 1, 3).setValues([[id, orderId, t]]);
    return { id };
  } finally { lock.releaseLock(); }
}
