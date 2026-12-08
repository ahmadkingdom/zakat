/* زكاتي — منطق الحساب (بلا واجهة). يعمل في المتصفح وفي Node للاختبارات. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Zakat = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // تقديرات فلكية من المستخدم لبداية رمضان
  const RAMADAN_TABLE = {
    1448: '2027-02-08', 1449: '2028-01-28', 1450: '2029-01-16', 1451: '2030-01-05',
    1452: '2030-12-26', 1453: '2031-12-16', 1454: '2032-12-04', 1455: '2033-11-23',
    1456: '2034-11-12', 1457: '2035-11-01',
  };

  const iso = d => d.toISOString().slice(0, 10);
  let hijriFmt;
  function hijriParts(date) {
    hijriFmt = hijriFmt || new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn',
      { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
    const p = {};
    for (const x of hijriFmt.formatToParts(date)) if (x.type !== 'literal') p[x.type] = parseInt(x.value, 10);
    return p; // {year, month, day}
  }

  const cache = {};
  function ramadanStart(h) {
    h = Number(h);
    if (RAMADAN_TABLE[h]) return RAMADAN_TABLE[h];
    if (cache[h]) return cache[h];
    // تقدير ثم بحث حول التقدير بتقويم أم القرى
    const approxYear = (h + 8 / 12) * 0.970224 + 621.5774;
    const y = Math.floor(approxYear);
    const est = Date.UTC(y, 0, 1) + (approxYear - y) * 365.2425 * 864e5;
    for (let off = -60; off <= 60; off++) {
      const d = new Date(Math.floor(est / 864e5 + off) * 864e5 + 12 * 36e5);
      const p = hijriParts(d);
      if (p.year === h && p.month === 9 && p.day === 1) return (cache[h] = iso(d));
    }
    throw new Error('تعذر حساب بداية رمضان ' + h);
  }

  /** أول سنة هجرية يكون 1 رمضان فيها في التاريخ المعطى أو بعده */
  function nextDueHijri(dateStr) {
    const p = hijriParts(new Date(dateStr + 'T12:00:00Z'));
    let h = p.year;
    while (ramadanStart(h) < dateStr) h++;
    return h;
  }

  const num = v => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/,/g, '')); return isFinite(n) ? n : 0; };
  const itemValue = it => num(it.amount) * (num(it.fx) || 1);
  const zakatOf = (base, rate) => base * rate;

  /** وعاء الزكاة في تاريخ الاستحقاق */
  function computeBase(items, loans, dueDate) {
    const r = { zakatable: 0, exempt: 0, deducted: 0, separate: 0, base: 0, lines: [] };
    const dueMonth = String(dueDate).slice(0, 7);
    for (const it of items || []) {
      const v = itemValue(it);
      let effect;
      if (it.status === 'zakatable') effect = 'add';
      else if (it.status === 'deduct') effect = (it.kind === 'installment' && it.endMonth && dueMonth > it.endMonth) ? 'none' : 'sub';
      else if (it.status === 'separate') effect = 'separate';
      else effect = 'exempt';
      if (effect === 'add') r.zakatable += v;
      else if (effect === 'sub') r.deducted += v;
      else if (effect === 'separate') r.separate += v;
      else if (effect === 'exempt') r.exempt += v;
      r.lines.push({ name: it.name, value: v, effect, ref: it });
    }
    for (const ln of loans || []) {
      const out = Math.max(0, num(ln.amount) - num(ln.repaid));
      let effect;
      if (ln.status === 'hopeless') { effect = 'exempt'; r.exempt += out; }
      else if (ln.date && ln.date < dueDate && out > 0) { effect = 'add'; r.zakatable += out; }
      else effect = 'none';
      r.lines.push({ name: ln.borrower, value: out, effect, loan: true, ref: ln });
    }
    r.base = Math.max(0, r.zakatable - r.deducted);
    return r;
  }

  function allDues(state) {
    const d = [];
    for (const y of state.years || []) if (y.status === 'closed') d.push({ key: 'y' + y.hijri, date: y.dueDate, label: 'زكاة ' + y.hijri + 'هـ', amount: num(y.due), hijri: y.hijri });
    for (const m of state.manualDues || []) d.push({ key: 'm' + m.id, date: m.date, label: m.label, amount: num(m.amount) });
    return d.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }

  /** توزيع الدفعات على المستحقات: الأقدم أولاً */
  function allocate(dues, payments) {
    const rows = dues.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''))
      .map(d => ({ key: d.key, label: d.label, date: d.date, amount: num(d.amount), paid: 0, remaining: num(d.amount), parts: [] }));
    const pays = payments.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    let totalPaid = 0, i = 0;
    for (const p of pays) {
      let left = num(p.amount); totalPaid += left;
      while (left > 1e-9 && i < rows.length) {
        const r = rows[i];
        const take = Math.min(left, r.remaining);
        if (take > 0) { r.paid += take; r.remaining -= take; r.parts.push({ paymentId: p.id, amount: take }); left -= take; }
        if (r.remaining <= 1e-9) { r.remaining = 0; i++; }
      }
    }
    const totalDue = rows.reduce((s, r) => s + r.amount, 0);
    const balance = totalDue - totalPaid;
    return { rows, totalDue, totalPaid, balance, advance: balance < 0 ? -balance : 0, outstanding: balance > 0 ? balance : 0 };
  }

  let idn = 0;
  const uid = () => Date.now().toString(36) + (idn++).toString(36) + Math.random().toString(36).slice(2, 6);

  /** تحويل ملف تصدير ثروتي إلى بنود. يتجاهل priceKey وكل ما لا يخص الزكاة. */
  function fromTharwati(json, prevItems) {
    if (!json || typeof json !== 'object' || !Array.isArray(json.accounts)) throw new Error('هذا ليس ملف تصدير من ثروتي');
    const prev = new Map((prevItems || []).map(i => [i.name, i]));
    const out = [];
    const add = (name, kind, amount, status, extra) => {
      const p = prev.get(name);
      out.push(Object.assign({ id: uid(), name, kind, amount: Math.round(amount * 100) / 100, status: p ? p.status : status, note: p ? (p.note || '') : '', source: 'tharwati' },
        p && p.fx ? { fx: p.fx } : {}, extra || {}));
    };
    const kindMap = { cash: 'cash', deposit: 'deposit', sukuk: 'sukuk' };
    for (const a of json.accounts) add(String(a.name), kindMap[a.type] || 'cash', num(a.balance), 'zakatable');
    for (const s of json.stocks || []) add(String(s.name), 'stock', num(s.qty) * num(s.price), 'exempt', { note: prev.get(String(s.name))?.note || 'أسهم سعودية تُزكّي نفسها' });
    for (const a of json.assets || []) add(String(a.name), 'asset', num(a.value), 'exempt', { note: prev.get(String(a.name))?.note || 'عقار أو سيارة للاقتناء' });
    for (const e of json.monthlyExpenses || []) {
      if (e.end && /قسط|قرض/.test(e.name)) add(String(e.name), 'installment', num(e.amount), 'deduct', { endMonth: String(e.end) });
    }
    return out;
  }

  const KINDS = { cash: 'نقد', deposit: 'وديعة', fund: 'صندوق', sukuk: 'صكوك', stock: 'أسهم', asset: 'أصل', foreign: 'عملة أجنبية', debt: 'دين علي', installment: 'قسط', other: 'أخرى' };
  const STATUSES = { zakatable: 'يُزكّى', exempt: 'معفى', separate: 'حول مستقل', deduct: 'يُخصم' };

  return { RAMADAN_TABLE, ramadanStart, nextDueHijri, hijriParts, itemValue, zakatOf, computeBase, allDues, allocate, fromTharwati, uid, num, KINDS, STATUSES };
});
