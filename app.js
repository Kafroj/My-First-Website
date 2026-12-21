'use strict';

/* =========================================================
   Money Helper: all data is stored in this browser only
   (localStorage). Amounts are stored as whole cents to
   avoid rounding errors.
   ========================================================= */

const STORE_KEY = 'moneyHelper.v1';
const OUT_CATS = ['Housing', 'Food', 'Transport', 'Utilities', 'Phone & internet',
  'Childcare', 'Health', 'Debt payments', 'Savings', 'Other'];
const IN_CATS = ['Paycheck', 'Benefits', 'Side work', 'Gift', 'Other income'];
const VIEWS = ['home', 'add', 'budget', 'bills', 'goals', 'help'];

/* ---------- Saving and loading ---------- */

function defaultState() {
  return {
    transactions: [], // {id, type:'in'|'out', amount, category, date:'YYYY-MM-DD', note}
    budgets: {},      // {category: cents}
    bills: [],        // {id, name, amount, dueDay, category, paid:{'YYYY-MM': txId}}
    goals: [],        // {id, name, target, saved}
    settings: { currency: 'USD', nextPayday: '' },
  };
}

function normalize(s) {
  const d = defaultState();
  if (!s || typeof s !== 'object') return d;
  return {
    transactions: Array.isArray(s.transactions) ? s.transactions : [],
    budgets: s.budgets && typeof s.budgets === 'object' ? s.budgets : {},
    bills: Array.isArray(s.bills) ? s.bills.map(b => ({ ...b, paid: b.paid || {} })) : [],
    goals: Array.isArray(s.goals) ? s.goals : [],
    settings: { ...d.settings, ...(s.settings || {}) },
  };
}

function load() {
  try { return normalize(JSON.parse(localStorage.getItem(STORE_KEY))); }
  catch (e) { return defaultState(); }
}

function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
  catch (e) { toast('Could not save. Your browser may be blocking storage.'); }
}

let state = load();

/* ---------- Helpers ---------- */

const $ = sel => document.querySelector(sel);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let moneyFmt = makeMoneyFmt();
function makeMoneyFmt() {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: state.settings.currency }); }
  catch (e) { return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }); }
}
const fmt = cents => moneyFmt.format(cents / 100);

// "12.50", "$1,200" -> cents. Returns NaN if not a valid positive-looking number.
function toCents(input) {
  const s = String(input).trim().replace(/[$,\s]/g, '');
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return NaN;
  return Math.round(Number(s) * 100);
}

const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
const daysBetween = (a, b) => Math.round((b - a) / 86400000);
const fmtDate = d => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function today() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }

// A bill due on the 31st is due on the last day in shorter months.
function billDueDate(bill, year, month) {
  return new Date(year, month, Math.min(bill.dueDay, daysInMonth(year, month)));
}

/* ---------- Calculations ---------- */

function monthTx() {
  const mk = monthKey(today());
  return state.transactions.filter(t => t.date.startsWith(mk));
}

function totals() {
  let inc = 0, out = 0;
  for (const t of monthTx()) t.type === 'in' ? (inc += t.amount) : (out += t.amount);
  return { inc, out, left: inc - out };
}

function sortedTx(list = state.transactions) {
  return [...list].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
}

// Money left this month, minus unpaid bills due before payday, spread over the days until payday.
function safeToSpend() {
  const t = today();
  const { left } = totals();
  let end = new Date(t.getFullYear(), t.getMonth() + 1, 0);
  let until = 'until the end of the month';
  let paydayPassed = false;

  if (state.settings.nextPayday) {
    const p = parseISO(state.settings.nextPayday);
    if (p > t) {
      end = new Date(p.getFullYear(), p.getMonth(), p.getDate() - 1);
      until = `until payday (${fmtDate(p)})`;
    } else {
      paydayPassed = true;
    }
  }

  // Unpaid bills from this month (including overdue) up to the end date.
  let billsDue = 0;
  for (let y = t.getFullYear(), m = t.getMonth(); new Date(y, m, 1) <= end; m === 11 ? (y++, m = 0) : m++) {
    const mk = `${y}-${pad(m + 1)}`;
    for (const b of state.bills) {
      if (!b.paid[mk] && billDueDate(b, y, m) <= end) billsDue += b.amount;
    }
  }

  const days = Math.max(1, daysBetween(t, end) + 1);
  const available = left - billsDue;
  return { perDay: Math.max(0, Math.floor(available / days)), available, billsDue, days, until, paydayPassed };
}

/* ---------- Rendering ---------- */

function render() {
  // Keep keyboard focus where it was after re-drawing.
  const focusedId = document.activeElement && document.activeElement.id;
  renderHome();
  renderTxList();
  renderBudget();
  renderBills();
  renderGoals();
  if (focusedId) { const el = document.getElementById(focusedId); if (el) el.focus(); }
}

function txRow(t) {
  const isIn = t.type === 'in';
  return `<li class="item">
    <div class="grow">
      <div>${esc(t.note || t.category)}</div>
      <div class="muted small">${esc(t.category)} · ${fmtDate(parseISO(t.date))}</div>
    </div>
    <span class="amount ${isIn ? 'good' : ''}">${isIn ? '+' : '−'}${fmt(t.amount)}</span>
    <button class="icon" data-action="del-tx" data-id="${esc(t.id)}" aria-label="Delete ${esc(t.note || t.category)}">✕</button>
  </li>`;
}

function billStatus(b, t) {
  const mk = monthKey(t);
  if (b.paid[mk]) return { text: 'Paid ✓', cls: 'good' };
  const days = daysBetween(t, billDueDate(b, t.getFullYear(), t.getMonth()));
  if (days < 0) return { text: `Late by ${-days} day${days === -1 ? '' : 's'}`, cls: 'bad' };
  if (days === 0) return { text: 'Due today', cls: 'bad' };
  if (days <= 3) return { text: `Due in ${days} day${days === 1 ? '' : 's'}`, cls: 'warn' };
  return { text: `Due ${fmtDate(billDueDate(b, t.getFullYear(), t.getMonth()))}`, cls: 'muted' };
}

function billRow(b, t, full) {
  const st = billStatus(b, t);
  const paid = !!b.paid[monthKey(t)];
  const action = paid
    ? `<button class="btn small" data-action="unpay-bill" data-id="${esc(b.id)}">Undo</button>`
    : `<button class="btn small primary" data-action="pay-bill" data-id="${esc(b.id)}">Paid</button>`;
  const del = full
    ? `<button class="icon" data-action="del-bill" data-id="${esc(b.id)}" aria-label="Delete bill ${esc(b.name)}">✕</button>`
    : '';
  return `<li class="item">
    <div class="grow">
      <div><strong>${esc(b.name)}</strong> · ${fmt(b.amount)}</div>
      <div class="small ${st.cls}">${st.text}</div>
    </div>
    ${action}${del}
  </li>`;
}

function renderHome() {
  const t = today();
  const { inc, out, left } = totals();
  $('#month-name').textContent = 'Totals for ' + t.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  $('#stat-in').textContent = fmt(inc);
  $('#stat-out').textContent = fmt(out);
  $('#stat-left').textContent = fmt(left);
  $('#stat-left').className = left < 0 ? 'bad' : '';
  $('#welcome').hidden = state.transactions.length > 0 || state.bills.length > 0;

  const s = safeToSpend();
  $('#safe-amount').textContent = fmt(s.perDay);
  $('#safe-amount').classList.toggle('bad', s.available < 0);
  let detail;
  if (s.available < 0) {
    detail = `You're short ${fmt(-s.available)} ${s.until}, counting unpaid bills. Check Budget for places to cut, or see Help for free resources.`;
  } else {
    detail = `${fmt(s.available)} left after ${fmt(s.billsDue)} in unpaid bills, over ${s.days} day${s.days === 1 ? '' : 's'} ${s.until}.`;
  }
  if (s.paydayPassed) detail += ' Your payday date has passed, so please set your next one.';
  $('#safe-detail').textContent = detail;
  $('#payday').value = state.settings.nextPayday || '';

  const mk = monthKey(t);
  const unpaid = state.bills.filter(b => !b.paid[mk]).sort((a, b) => a.dueDay - b.dueDay);
  $('#home-bills').innerHTML = unpaid.length
    ? unpaid.slice(0, 5).map(b => billRow(b, t, false)).join('')
    : `<li class="empty">${state.bills.length ? 'All bills paid this month. Nice work!' : 'No bills added yet.'}</li>`;

  const recent = sortedTx().slice(0, 5);
  $('#home-recent').innerHTML = recent.length ? recent.map(txRow).join('') : '<li class="empty">Nothing added yet.</li>';
}

function renderTxList() {
  const list = sortedTx(monthTx());
  $('#tx-list').innerHTML = list.length ? list.map(txRow).join('') : '<li class="empty">Nothing added this month yet.</li>';
}

function renderBudget() {
  const spent = {};
  for (const t of monthTx()) if (t.type === 'out') spent[t.category] = (spent[t.category] || 0) + t.amount;

  let totalLimit = 0;
  $('#budget-list').innerHTML = OUT_CATS.map((cat, i) => {
    const lim = state.budgets[cat] || 0;
    const sp = spent[cat] || 0;
    totalLimit += lim;
    let note = `${fmt(sp)} spent`;
    let bar = '';
    if (lim) {
      note += sp > lim ? ` · over by ${fmt(sp - lim)}` : ` · ${fmt(lim - sp)} left`;
      const cls = sp > lim ? 'bad' : sp >= lim * 0.8 ? 'warn' : '';
      bar = `<div class="bar ${cls}"><span style="width:${Math.min(100, Math.round(sp / lim * 100))}%"></span></div>`;
    }
    return `<li>
      <div class="item">
        <div class="grow"><strong>${esc(cat)}</strong><div class="small ${sp > lim && lim ? 'bad' : 'muted'}">${note}</div></div>
        <label class="sr-only" for="limit-${i}">Monthly limit for ${esc(cat)}</label>
        <input class="limit" id="limit-${i}" data-cat="${esc(cat)}" inputmode="decimal" placeholder="No limit"
          value="${lim ? (lim / 100).toFixed(2) : ''}">
      </div>${bar}
    </li>`;
  }).join('');

  const { inc } = totals();
  const diff = inc - totalLimit;
  $('#budget-summary').innerHTML = `
    <p>Money in this month: <strong>${fmt(inc)}</strong></p>
    <p>Total of your limits: <strong>${fmt(totalLimit)}</strong></p>
    <p class="${diff < 0 ? 'bad' : 'good'}">${diff < 0
      ? `Your limits are ${fmt(-diff)} more than your income.`
      : `${fmt(diff)} not planned yet. Think about putting some toward savings.`}</p>`;
}

function renderBills() {
  const t = today();
  const bills = [...state.bills].sort((a, b) => a.dueDay - b.dueDay);
  $('#bill-list').innerHTML = bills.length
    ? bills.map(b => billRow(b, t, true)).join('')
    : '<li class="empty">No bills yet. Add rent, utilities, phone, and other monthly bills below.</li>';
}

function renderGoals() {
  $('#goal-list').innerHTML = state.goals.map(g => {
    const pct = g.target ? Math.min(100, Math.round(g.saved / g.target * 100)) : 0;
    const done = g.saved >= g.target;
    return `<li class="goal">
      <div class="item">
        <div class="grow"><strong>${esc(g.name)}</strong>
          <div class="small ${done ? 'good' : 'muted'}">${fmt(g.saved)} of ${fmt(g.target)}${done ? ' · goal reached! 🎉' : ` · ${pct}%`}</div>
        </div>
        <button class="icon" data-action="del-goal" data-id="${esc(g.id)}" aria-label="Delete goal ${esc(g.name)}">✕</button>
      </div>
      <div class="bar"><span style="width:${pct}%"></span></div>
      <form class="goal-add" data-id="${esc(g.id)}" novalidate>
        <input name="amount" inputmode="decimal" autocomplete="off" placeholder="Amount" aria-label="Amount to add to ${esc(g.name)}">
        <button class="btn" type="submit">Add</button>
      </form>
    </li>`;
  }).join('');
}

function fillCategories() {
  const type = document.querySelector('input[name="type"]:checked').value;
  $('#tx-category').innerHTML = (type === 'in' ? IN_CATS : OUT_CATS).map(c => `<option>${esc(c)}</option>`).join('');
}

/* ---------- Actions ---------- */

function addTx(tx) {
  const full = { id: newId(), note: '', ...tx };
  state.transactions.push(full);
  return full;
}

function deleteTx(id) {
  state.transactions = state.transactions.filter(t => t.id !== id);
  // If it was a bill payment, mark the bill unpaid again.
  for (const b of state.bills) for (const mk in b.paid) if (b.paid[mk] === id) delete b.paid[mk];
}

function payBill(id) {
  const b = state.bills.find(x => x.id === id);
  if (!b) return;
  const tx = addTx({ type: 'out', amount: b.amount, category: b.category, date: isoDate(today()), note: b.name });
  b.paid[monthKey(today())] = tx.id;
  toast(`${b.name} marked paid`);
}

function unpayBill(id) {
  const b = state.bills.find(x => x.id === id);
  if (!b) return;
  const mk = monthKey(today());
  const txId = b.paid[mk];
  delete b.paid[mk];
  state.transactions = state.transactions.filter(t => t.id !== txId);
}

function commit() { save(); render(); }

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove('show'), 2500);
}

function exportData() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `money-helper-backup-${isoDate(today())}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('Backup saved to your downloads');
}

/* ---------- Events ---------- */

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  switch (btn.dataset.action) {
    case 'del-tx':
      if (confirm('Delete this entry?')) { deleteTx(id); commit(); }
      break;
    case 'pay-bill': payBill(id); commit(); break;
    case 'unpay-bill': unpayBill(id); commit(); break;
    case 'del-bill':
      if (confirm('Delete this bill? Past payments stay in your history.')) {
        state.bills = state.bills.filter(b => b.id !== id); commit();
      }
      break;
    case 'del-goal':
      if (confirm('Delete this goal? Money you added stays in your history.')) {
        state.goals = state.goals.filter(g => g.id !== id); commit();
      }
      break;
    case 'export': exportData(); break;
    case 'clear':
      if (confirm('Delete ALL your data on this device? This cannot be undone. You may want to save a backup first.')) {
        state = defaultState(); moneyFmt = makeMoneyFmt(); commit();
        $('#currency').value = state.settings.currency;
        toast('All data deleted');
      }
      break;
  }
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target;
  const data = new FormData(f);

  if (f.id === 'tx-form') {
    const amount = toCents(data.get('amount'));
    if (!(amount > 0)) { toast('Please enter an amount, like 12.50'); $('#tx-amount').focus(); return; }
    const type = data.get('type');
    addTx({
      type, amount,
      category: data.get('category'),
      date: data.get('date') || isoDate(today()),
      note: String(data.get('note') || '').trim(),
    });
    f.elements.amount.value = '';
    f.elements.note.value = '';
    commit();
    toast(type === 'in' ? 'Money in saved' : 'Money out saved');
    $('#tx-amount').focus();
  }

  else if (f.id === 'bill-form') {
    const name = String(data.get('name') || '').trim();
    const amount = toCents(data.get('amount'));
    const dueDay = Number(data.get('dueDay'));
    if (!name) { toast('Please give the bill a name'); f.elements.name.focus(); return; }
    if (!(amount > 0)) { toast('Please enter the bill amount'); f.elements.amount.focus(); return; }
    if (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31) { toast('Due day should be a number from 1 to 31'); f.elements.dueDay.focus(); return; }
    state.bills.push({ id: newId(), name, amount, dueDay, category: data.get('category'), paid: {} });
    f.reset();
    commit();
    toast('Bill added');
  }

  else if (f.id === 'goal-form') {
    const name = String(data.get('name') || '').trim();
    const target = toCents(data.get('target'));
    if (!name) { toast('Please name your goal'); f.elements.name.focus(); return; }
    if (!(target > 0)) { toast('Please enter a goal amount'); f.elements.target.focus(); return; }
    state.goals.push({ id: newId(), name, target, saved: 0 });
    f.reset();
    commit();
    toast('Goal added');
  }

  else if (f.classList.contains('goal-add')) {
    const g = state.goals.find(x => x.id === f.dataset.id);
    const amount = toCents(data.get('amount'));
    if (!g) return;
    if (!(amount > 0)) { toast('Please enter an amount'); f.elements.amount.focus(); return; }
    g.saved += amount;
    // Moving money to savings counts as money out of your spending money.
    addTx({ type: 'out', amount, category: 'Savings', date: isoDate(today()), note: `Saved for ${g.name}` });
    commit();
    toast(`Added ${fmt(amount)} to ${g.name}`);
  }
});

document.addEventListener('change', e => {
  const el = e.target;
  if (el.name === 'type') fillCategories();
  else if (el.id === 'payday') { state.settings.nextPayday = el.value; commit(); }
  else if (el.classList.contains('limit')) {
    const v = el.value.trim();
    const cents = v === '' ? 0 : toCents(v);
    if (Number.isNaN(cents)) { toast('Please enter a number, like 300'); return; }
    if (cents > 0) state.budgets[el.dataset.cat] = cents; else delete state.budgets[el.dataset.cat];
    commit();
  }
  else if (el.id === 'currency') {
    state.settings.currency = el.value; moneyFmt = makeMoneyFmt(); commit();
  }
});

$('#import-file').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!data || !Array.isArray(data.transactions) || !Array.isArray(data.bills) || !Array.isArray(data.goals)) throw new Error('bad file');
    if (!confirm('Replace everything on this device with this backup?')) return;
    state = normalize(data);
    moneyFmt = makeMoneyFmt();
    $('#currency').value = state.settings.currency;
    commit();
    toast('Backup loaded');
  } catch (err) {
    toast("That file doesn't look like a Money Helper backup.");
  } finally {
    e.target.value = '';
  }
});

/* ---------- Page switching (uses the #hash in the URL) ---------- */

function showView() {
  const hash = location.hash.slice(1);
  const view = VIEWS.includes(hash) ? hash : 'home';
  document.querySelectorAll('.view').forEach(s => { s.hidden = s.id !== view; });
  document.querySelectorAll('.tabs a').forEach(a => {
    a.setAttribute('aria-current', a.getAttribute('href') === '#' + view ? 'page' : 'false');
  });
  if (view === 'add') $('#tx-date').value = $('#tx-date').value || isoDate(today());
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', showView);

/* ---------- Start ---------- */

$('#bill-category').innerHTML = OUT_CATS.filter(c => c !== 'Savings').map(c => `<option>${esc(c)}</option>`).join('');
$('#currency').value = state.settings.currency;
$('#tx-date').value = isoDate(today());
fillCategories();
render();
showView();
