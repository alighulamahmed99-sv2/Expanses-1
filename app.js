/* A.S.O. Expenses Portal - Eastern Products (Pvt) Limited */
const SUPABASE_URL = "https://jrpxsamryfhtodfbkmlo.supabase.co";
const SUPABASE_KEY = "sb_publishable_CwXtHcdyhdFQeZFpvy_6Qw_71rDTCT3";
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const MN = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const DN = ["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"];
const COLS = 7; // Hotel, DA, Travelling, Mobile, DD+Postage, Stationary, House Rent
const $ = id => document.getElementById(id);
const numCell = v => `<td><input type="number" step="any" min="0" placeholder="0.00" value="${v ? esc(v) : ""}"></td>`;

const HEADS = ["Date", "Day", "Market<br>Visit", "Hotel<br>Stay", "Daily<br>Allowance", "Travelling<br>Expenses", "Mobile<br>Expenses", "DD+<br>Postage", "Stationary /<br>Monthly Fare", "House<br>Rent"];
const WIDTHS = [5, 9, 12, 8, 8, 9, 9, 8, 9, 8];
const f2 = n => (+n || 0).toFixed(2);
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));

let me = null;          // { id, full_name, role }
let sig = "";           // signature data URL
let reports = [];       // reports visible to this user (RLS decides)
let unseen = 0;
let staff = [];         // all profiles (admin only)
let bills = [];         // bills visible to this user (RLS decides)
let pending = [];       // files chosen but not uploaded yet
let openId = null;      // saved report currently open
let retryId = null;     // saved report whose bill upload failed
let unseenBills = 0;
let xcols = [];         // names of extra columns added by admin (after House Rent)
let tplCols = [];       // extra columns from admin template of the month on screen
let tpl = null;         // admin-set Date/Day for the month on screen
let viewing = false;    // a saved report is open (not a fresh one)

// Save Edit button (admin only): created here if index.html is an older copy without it
if (!$("editBtn")) {
  const b = document.createElement("button");
  b.id = "editBtn"; b.className = "btn gold hide"; b.textContent = "Save Edit";
  $("saveBtn").after(b);
}

function toast(t) {
  const x = $("toast"); x.textContent = t; x.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => x.classList.remove("on"), 3500);
}

/* ---------- Login ---------- */
const toEmail = u => u.toLowerCase().replace(/\s+/g, "") + "@aso.local";

$("loginForm").addEventListener("submit", async e => {
  e.preventDefault();
  $("err").textContent = ""; $("loginBtn").disabled = true;
  const { error } = await db.auth.signInWithPassword({ email: toEmail($("un").value.trim()), password: $("pw").value });
  $("loginBtn").disabled = false;
  if (error) { $("err").textContent = "User name ya password ghalat hai"; return; }
  await start();
});

$("logoutBtn").addEventListener("click", async () => {
  await db.removeAllChannels(); await db.auth.signOut();
  me = null; staff = []; $("su").value = $("bu").value = ""; reports = []; bills = []; pending = []; openId = retryId = null;
  unseen = unseenBills = 0; $("badge").classList.add("hide"); $("bbadge").classList.add("hide"); $("app").classList.add("hide"); $("login").classList.remove("hide"); $("pw").value = "";
});

async function start() {
  const { data: { user } } = await db.auth.getUser();
  if (!user) return;
  const { data: p } = await db.from("profiles").select("full_name,role,active").eq("id", user.id).single();
  if (p && !p.active) { await db.auth.signOut(); $("err").textContent = "Ye account band hai. Admin se rabta karein."; return; }
  me = { id: user.id, full_name: p?.full_name || "User", role: p?.role || "user" };
  $("login").classList.add("hide"); $("app").classList.remove("hide");
  $("wn").textContent = "Welcome, " + me.full_name;
  $("wr").textContent = me.role === "admin" ? "Administrator" : "Employee";
  document.querySelectorAll(".adm").forEach(x => x.classList.toggle("hide", me.role !== "admin"));
  blank();
  await load();
  if (me.role === "admin") await loadStaff();
  go("dash");
  if (me.role === "admin") listen(); else listenMine();
}

/* ---------- Data ---------- */
async function load() {
  const { data, error } = await db.from("reports").select("*").order("created_at", { ascending: false }).limit(500);
  if (error) { toast("Reports load nahi hui: " + error.message); return; }
  reports = data || [];
  await loadBills();
}

async function loadBills() {
  const { data, error } = await db.from("bills").select("*, reports(employee_name,month,year)").order("created_at", { ascending: false }).limit(1000);
  if (error) toast("Bills load nahi hue: " + error.message);
  else bills = data || [];
  dash(); saved(); billsView(); billList();
}

// Admin gets every new report instantly, no refresh needed
function listen() {
  db.channel("new-reports").on("postgres_changes", { event: "INSERT", schema: "public", table: "reports" }, p => {
    reports.unshift(p.new); unseen++;
    $("badge").textContent = unseen; $("badge").classList.remove("hide");
    toast("Nayi report aayi: " + p.new.employee_name + " (" + MN[p.new.month] + " " + p.new.year + ")");
    dash(); saved();
  }).on("postgres_changes", { event: "INSERT", schema: "public", table: "bills" }, async () => {
    unseenBills++;
    $("bbadge").textContent = unseenBills; $("bbadge").classList.remove("hide");
    await loadBills();
    toast("Naya bill aaya hai");
  }).subscribe();
}

// Employee sees admin's changes to their own sheets instantly, no refresh needed
function listenMine() {
  db.channel("my-reports").on("postgres_changes", { event: "UPDATE", schema: "public", table: "reports", filter: "user_id=eq." + me.id }, p => {
    const r = p.new;
    reports = reports.some(x => x.id === r.id) ? reports.map(x => x.id === r.id ? r : x) : [r, ...reports];
    toast("Admin ne aapki report update ki: " + MN[r.month] + " " + r.year);
    dash(); saved();
    if (openId === r.id && !$("v-new").classList.contains("hide")) open_(r); // refresh the sheet they are looking at
  }).on("postgres_changes", { event: "*", schema: "public", table: "sheet_templates" }, p => {
    const t = p.new;
    if (viewing || !t || !t.days || t.year !== +$("yr").value || t.month !== +$("mo").value) return;
    tpl = t.days; tplCols = t.cols || []; applyTpl(); toast("Admin ne sheet update ki");
  }).subscribe();
}

/* ---------- Navigation ---------- */
function go(v) {
  document.querySelectorAll(".view").forEach(x => x.classList.add("hide"));
  $("v-" + v).classList.remove("hide");
  document.querySelectorAll("nav a").forEach(a => a.classList.toggle("on", a.dataset.v === v));
  if (me.role !== "admin" && (v === "dash" || v === "saved")) load();
  if (v === "dash") dash();
  if (v === "emp") staffView();
  if (v === "bills") { billsView(); unseenBills = 0; $("bbadge").classList.add("hide"); }
  if (v === "saved") { saved(); unseen = 0; $("badge").classList.add("hide"); }
}
document.querySelectorAll("nav a").forEach(a => a.onclick = () => go(a.dataset.v));

/* ---------- Dashboard ---------- */
const act = r => `<button class="btn sm" data-a="view" data-id="${r.id}">View</button><button class="btn sm gold" data-a="print" data-id="${r.id}">Print</button>` + billBtn(r) +
  (me.role === "admin" ? `<button class="btn sm gray" data-a="del" data-id="${r.id}">Delete</button>` : "");
const row = r => `<tr><td>${esc(r.employee_name)}</td><td>${MN[r.month]} ${r.year}</td><td>${r.report_date || ""}</td><td><b>${f2(r.total)}</b></td><td>${act(r)}</td></tr>`;

function dash() {
  if (!me) return;
  const y = +$("fy").value, m = +$("fm").value;
  const L = reports.filter(r => r.year === y && (m < 0 || r.month === m));
  const sum = k => L.reduce((s, r) => s + (+r[k] || 0), 0);
  const c = [["Stationary / Monthly Fare Total", sum("fare_total")], ["House Rent Total", sum("rent_total")], ["Travelling Expenses", sum("travel_total")], ["Overall Total Expenditure", sum("total")]];
  const nb = bills.filter(b => L.some(r => r.id === b.report_id)).length;
  $("cards").innerHTML = c.map((x, i) => `<div class="card" style="animation-delay:${i * .08}s"><span>${x[0]}</span><b>PKR ${x[1].toLocaleString("en", { minimumFractionDigits: 2 })}</b></div>`).join("") + `<div class="card"><span>Uploaded Bills</span><b>${nb}</b></div>`;
  $("recent").innerHTML = L.slice(0, 8).map(row).join("") || '<tr><td colspan="5" class="empty">Abhi koi report nahi</td></tr>';
}

function saved() {
  const q = $("q").value.toLowerCase();
  const u = $("su").value;
  const L = reports.filter(r => (!u || r.user_id === u) && (r.employee_name + " " + MN[r.month] + " " + r.year).toLowerCase().includes(q));
  $("sv").innerHTML = L.map(row).join("") || '<tr><td colspan="5" class="empty">Koi saved report nahi</td></tr>';
}
$("q").oninput = saved; $("fy").onchange = dash; $("fm").onchange = dash;

document.addEventListener("click", async e => {
  const b = e.target.closest("[data-a]"); if (!b) return;
  const r = reports.find(x => x.id === b.dataset.id); if (!r) return;
  if (b.dataset.a === "bills") { $("bq").value = ""; go("bills"); billsView(r.id); return; }
  if (b.dataset.a === "view") open_(r);
  if (b.dataset.a === "print") { open_(r); setTimeout(() => window.print(), 300); }
  if (b.dataset.a === "del") {
    if (!confirm("Is report ko delete karna hai?")) return;
    const paths = bills.filter(x => x.report_id === r.id).map(x => x.file_path);
    if (paths.length) {
      const { error: fe } = await db.storage.from("bills").remove(paths);
      if (fe) return toast("Bills delete nahi hue, report delete nahi ki");
    }
    const { error } = await db.from("reports").delete().eq("id", r.id);
    if (error) return toast("Delete nahi hui");
    reports = reports.filter(x => x.id !== r.id); bills = bills.filter(x => x.report_id !== r.id); billsView(); dash(); saved(); toast("Report delete ho gayi");
  }
});

/* ---------- Bills ---------- */
const billBtn = r => {
  const n = bills.filter(b => b.report_id === r.id).length;
  return n ? `<button class="btn sm" data-a="bills" data-id="${r.id}">Bills (${n})</button>` : "";
};
const openBtn = b => `<button type="button" class="btn sm" data-bill="${b.id}">Open</button>` +
  (me.role === "admin" ? `<button type="button" class="btn sm gray" data-delbill="${b.id}">Delete</button>` : "");

function billsView(reportId) {
  const q = $("bq").value.toLowerCase();
  const u = $("bu").value;
  const L = bills.filter(b => (!u || b.user_id === u) && (!reportId || b.report_id === reportId) &&
    `${b.reports?.employee_name} ${MN[b.reports?.month]} ${b.reports?.year} ${b.file_name}`.toLowerCase().includes(q));
  $("bl").innerHTML = L.map(b => `<tr><td>${esc(b.reports?.employee_name)}</td><td>${MN[b.reports?.month] || ""} ${b.reports?.year || ""}</td><td>${esc(b.file_name)}</td><td>${new Date(b.created_at).toLocaleDateString("en-GB")}</td><td>${openBtn(b)}</td></tr>`).join("")
    || '<tr><td colspan="5" class="empty">Koi bill upload nahi hua</td></tr>';
}
$("bq").oninput = () => billsView();

// Bills box on the report form: already saved bills + newly chosen files
function billList() {
  const admin = me?.role === "admin", open = reports.find(r => r.id === openId);
  const other = !!open && open.user_id !== me?.id; // bills can only be added by the sheet's owner
  document.querySelector('label[for="bf"]').classList.toggle("hide", other);
  $("saveBtn").textContent = admin && openId ? "Update Expense Sheet" : "Save Expense Report";
  $("blist").innerHTML = bills.filter(b => b.report_id === openId).map(b => `<li><span>${esc(b.file_name)} (saved)</span>${openBtn(b)}</li>`).join("") +
    pending.map((f, i) => `<li><span>${esc(f.name)}</span><button type="button" class="btn sm gray" data-rm="${i}">Remove</button></li>`).join("");
}

$("bf").addEventListener("change", e => {
  for (const f of e.target.files) {
    if (!/^(image\/(jpeg|png|webp)|application\/pdf)$/.test(f.type)) toast(f.name + ": sirf JPG, PNG, WEBP ya PDF");
    else if (f.size > 5 * 1024 * 1024) toast(f.name + ": file 5 MB se bari hai");
    else pending.push(f);
  }
  e.target.value = ""; billList();
});

document.addEventListener("click", async e => {
  const rm = e.target.closest("[data-rm]");
  if (rm) { pending.splice(+rm.dataset.rm, 1); billList(); return; }
  const x = e.target.closest("[data-delbill]");
  if (x) {
    const d = bills.find(b => b.id === x.dataset.delbill);
    if (!d || !confirm("Ye bill delete karna hai?")) return;
    const f = await db.storage.from("bills").remove([d.file_path]);
    const err = f.error || (await db.from("bills").delete().eq("id", d.id)).error;
    if (err) return toast("Bill delete nahi hua");
    await loadBills(); staffView(); return toast("Bill delete ho gaya");
  }
  const o = e.target.closest("[data-bill]"); if (!o) return;
  const b = bills.find(x => x.id === o.dataset.bill); if (!b) return;
  const w = window.open("", "_blank"); // open before await so the browser does not block it
  const { data, error } = await db.storage.from("bills").createSignedUrl(b.file_path, 300);
  if (error || !w) { w?.close(); return toast("Bill open nahi hua"); }
  w.opener = null; w.location = data.signedUrl;
});

// Uploads pending files for a report; failed ones stay in the list
async function uploadBills(reportId) {
  const failed = [];
  for (const f of pending) {
    const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" }[f.type];
    const path = `${me.id}/${reportId}/${crypto.randomUUID()}.${ext}`;
    const up = await db.storage.from("bills").upload(path, f, { contentType: f.type });
    if (up.error) { failed.push(f); continue; }
    const { error } = await db.from("bills").insert({ report_id: reportId, file_path: path, file_name: f.name, file_size: f.size });
    if (error) failed.push(f);
  }
  pending = failed;
  await loadBills();
  return failed.length;
}

/* ---------- Employees (admin) ---------- */
async function loadStaff() {
  const { data, error } = await db.from("profiles").select("id,username,full_name,role,active").order("full_name");
  if (error) return toast("Employees load nahi hue: " + error.message);
  staff = data;
  document.querySelectorAll(".who-f").forEach(s => {
    const v = s.value;
    s.innerHTML = '<option value="">All Employees</option>' + staff.map(p => `<option value="${p.id}">${esc(p.full_name)}</option>`).join("");
    s.value = v;
  });
  staffView();
}

function staffView() {
  const btn = (a, id, t, k = "") => `<button class="btn sm ${k}" data-e="${a}" data-id="${id}">${t}</button>`;
  $("el").innerHTML = staff.filter(p => p.role === "user").map(p => {
    const R = reports.filter(r => r.user_id === p.id);
    return `<tr><td>${esc(p.full_name)}</td><td>${esc(p.username)}</td><td>${R.length}</td><td>${bills.filter(b => b.user_id === p.id).length}</td><td><b>${f2(R.reduce((s, r) => s + +r.total, 0))}</b></td><td>${p.active ? "Active" : "Band"}</td><td>` +
      btn("sheets", p.id, "Sheets") + btn("bills", p.id, "Bills") + btn("rename", p.id, "Edit Name") + btn("password", p.id, "Password") +
      btn("active", p.id, p.active ? "Deactivate" : "Activate", "gray") + `</td></tr>`;
  }).join("") || '<tr><td colspan="7" class="empty">Koi employee nahi</td></tr>';
}

async function adminCall(body, done) {
  const { error } = await db.functions.invoke("admin-users", { body });
  if (error) {
    const info = await error.context?.json?.().catch(() => null);
    toast(info?.error || info?.message || error.message); return false;
  }
  await loadStaff(); toast(done); return true;
}

$("empForm").addEventListener("submit", async e => {
  e.preventDefault(); $("addBtn").disabled = true;
  const ok = await adminCall({ action: "create", full_name: $("en").value, username: $("eu").value, password: $("ep").value }, "Employee add ho gaya ✓");
  $("addBtn").disabled = false; if (ok) e.target.reset();
});
$("su").onchange = saved; $("bu").onchange = () => billsView();

$("el").addEventListener("click", async e => {
  const b = e.target.closest("[data-e]"); if (!b) return;
  const p = staff.find(x => x.id === b.dataset.id), a = b.dataset.e;
  if (a === "sheets") { $("su").value = p.id; $("q").value = ""; go("saved"); }
  if (a === "bills") { $("bu").value = p.id; $("bq").value = ""; go("bills"); }
  if (a === "rename") {
    const n = prompt("Naya naam:", p.full_name);
    if (n?.trim()) await adminCall({ action: "rename", id: p.id, full_name: n }, "Naam badal gaya");
  }
  if (a === "password") {
    const n = prompt(p.full_name + " ka naya password (8+ characters):");
    if (n) await adminCall({ action: "password", id: p.id, password: n }, "Password badal gaya");
  }
  if (a === "active" && confirm(p.full_name + (p.active ? " ko deactivate karna hai?" : " ko activate karna hai?")))
    await adminCall({ action: "active", id: p.id, active: !p.active }, "Status badal gaya");
});

/* ---------- Report form ---------- */
(function init() {
  const y = new Date().getFullYear(), m = new Date().getMonth();
  $("mo").innerHTML = MN.map((n, i) => `<option value="${i}" ${i === m ? "selected" : ""}>${n}</option>`).join("");
  const ys = [y - 1, y, y + 1].map(v => `<option ${v === y ? "selected" : ""}>${v}</option>`).join("");
  $("yr").innerHTML = ys; $("fy").innerHTML = ys;
  $("fm").innerHTML = '<option value="-1">All Months</option>' + MN.map((n, i) => `<option value="${i}">${n}</option>`).join("");
  $("mo").onchange = $("yr").onchange = () => { tpl = null; tplCols = []; rows(); if (!viewing) loadTpl(); };
  rows();
})();

// header, column widths and total row follow the extra columns
function buildCols() {
  const X = xcols.length, t = $("tb").closest("table");
  t.querySelector("colgroup").innerHTML = [...WIDTHS, ...xcols.map(() => 8), 9].map(w => `<col style="width:${w}%">`).join("");
  t.querySelector("thead").innerHTML = "<tr>" + HEADS.map(h => `<th>${h}</th>`).join("") + xcols.map(n => `<th>${esc(n)}</th>`).join("") + "<th>Total</th></tr>";
  t.querySelector("tfoot").innerHTML = '<tr><td colspan="3" class="tl">Total</td>' + Array.from({ length: COLS + X }, (_, j) => `<td id="t${j}">0.00</td>`).join("") + '<td id="tt">0.00</td></tr>';
  t.style.setProperty("--mw", (760 + X * 80) + "px");
}

// add / remove number cells at the end of every row so it matches newX extra columns
function setColCount(newX) {
  let cur = xcols.length;
  $("tb").querySelectorAll("tr").forEach(tr => {
    const rt = tr.querySelector(".rt");
    for (let k = cur; k < newX; k++) rt.insertAdjacentHTML("beforebegin", numCell(""));
    for (let k = cur; k > newX; k--) rt.previousElementSibling.remove();
  });
}

function rowHtml(i, r, t, adm) {
  const y = +$("yr").value, m = +$("mo").value, d0 = new Date(y, m + 1, 0).getDate();
  const dd = r && r.d !== undefined ? r.d : t && t.d !== undefined ? t.d : i <= d0 ? i : "";
  const dy = r && r.dy !== undefined ? r.dy : t && t.dy !== undefined ? t.dy : i <= d0 ? DN[new Date(y, m, i).getDay()] : "";
  const dc = adm
    ? `<td><input class="dd" inputmode="numeric" maxlength="2" value="${esc(dd)}"></td><td><input class="dy" list="dnl" value="${esc(dy)}"></td>`
    : `<td class="dd">${esc(dd)}</td><td class="dy">${esc(dy)}</td>`;
  return `<tr>${dc}<td><input class="v" placeholder="Enter visit..." value="${esc(r ? r.v : "")}"></td>` +
    Array.from({ length: COLS + xcols.length }, (_, j) => numCell(r && r.n && r.n[j])).join("") +
    `<td class="rt">0.00</td></tr>`;
}

function rows(data) {
  const y = +$("yr").value, m = +$("mo").value, d = new Date(y, m + 1, 0).getDate();
  const adm = me && me.role === "admin"; // only admin can edit Date and Day
  if (!data) xcols = tplCols.slice();
  buildCols();
  const n = Math.max(d, data ? data.length : tpl ? tpl.length : 0); // admin can add extra rows
  let h = "";
  for (let i = 1; i <= n; i++) h += rowHtml(i, data && data[i - 1], !data && tpl && tpl[i - 1], adm);
  $("tb").innerHTML = h; calc();
}
document.body.insertAdjacentHTML("beforeend", '<datalist id="dnl">' + DN.map(n => `<option value="${n}">`).join("") + "</datalist>");
$("tb").addEventListener("input", e => {
  if (!e.target.classList.contains("dd")) return;
  const y = +$("yr").value, m = +$("mo").value, n = +e.target.value;
  if (n >= 1 && n <= new Date(y, m + 1, 0).getDate()) e.target.closest("tr").querySelector(".dy").value = DN[new Date(y, m, n).getDay()];
});
$("tb").addEventListener("input", calc);

function calc() {
  const ts = Array(COLS + xcols.length).fill(0); let g = 0;
  $("tb").querySelectorAll("tr").forEach(tr => {
    let s = 0;
    tr.querySelectorAll("input[type=number]").forEach((x, j) => { const v = +x.value || 0; ts[j] += v; s += v; });
    tr.querySelector(".rt").textContent = f2(s); g += s;
  });
  ts.forEach((v, j) => $("t" + j).textContent = f2(v));
  $("tt").textContent = f2(g);
}

// "Save Edit" shows only for admin while a saved report is open
function setSaveBtn() {
  $("editBtn").classList.toggle("hide", !(viewing && me && me.role === "admin"));
}

/* ---------- Admin Date/Day -> users (automatic) ---------- */
const setV = (el, v) => { if (v) { if ("value" in el) el.value = v; else el.textContent = v; } };

function applyTpl() {
  if (!tpl) return;
  if (JSON.stringify(xcols) !== JSON.stringify(tplCols)) { setColCount(tplCols.length); xcols = tplCols.slice(); buildCols(); }
  const adm = me && me.role === "admin", tb = $("tb");
  const d0 = new Date(+$("yr").value, +$("mo").value + 1, 0).getDate(), want = Math.max(d0, tpl.length);
  let trs = tb.querySelectorAll("tr");
  for (let i = trs.length + 1; i <= want; i++) tb.insertAdjacentHTML("beforeend", rowHtml(i, null, tpl[i - 1], adm));
  // admin removed extra rows: drop trailing rows that are still empty
  while ((trs = tb.querySelectorAll("tr")).length > want) {
    const last = trs[trs.length - 1];
    if ([...last.querySelectorAll("input[type=number],.v")].some(x => x.value)) break;
    last.remove();
  }
  [...tb.querySelectorAll("tr")].forEach((tr, i) => {
    const t = tpl[i]; if (!t) return;
    setV(tr.querySelector(".dd"), t.d); setV(tr.querySelector(".dy"), t.dy);
  });
  calc();
}

async function loadTpl() {
  const y = +$("yr").value, m = +$("mo").value;
  const { data } = await db.from("sheet_templates").select("days,cols").eq("year", y).eq("month", m).maybeSingle();
  if (y !== +$("yr").value || m !== +$("mo").value) return; // month changed meanwhile
  tpl = data ? data.days : null; tplCols = data && data.cols ? data.cols : [];
  if (!viewing) applyTpl();
}

(function rowTools() {
  const d = document.createElement("div");
  d.className = "rowtools noprint adm hide";
  d.innerHTML = '<button type="button" class="btn gold sm" id="addRow">+ Add Row</button><button type="button" class="btn gray sm" id="delRow">Delete Last Row</button><button type="button" class="btn gold sm" id="addCol">+ Add Column</button><button type="button" class="btn gray sm" id="delCol">Delete Last Column</button>';
  $("tb").closest("table").after(d);
  $("addRow").onclick = () => {
    const n = $("tb").querySelectorAll("tr").length;
    $("tb").insertAdjacentHTML("beforeend", rowHtml(n + 1, { d: "", dy: "", v: "", n: [] }, null, true));
    calc(); publishTpl();
    $("tb").lastElementChild.querySelector(".dd").focus();
  };
  $("addCol").onclick = () => {
    const n = prompt("Naye column ka naam:");
    if (!n || !n.trim()) return;
    setColCount(xcols.length + 1); xcols.push(n.trim()); buildCols(); calc(); publishTpl();
  };
  $("delCol").onclick = () => {
    if (!xcols.length) { toast("Sirf extra columns delete ho sakte hain"); return; }
    const has = [...$("tb").querySelectorAll("tr")].some(tr => { const c = tr.querySelector(".rt").previousElementSibling.querySelector("input"); return c && c.value; });
    if (has && !confirm("Is column mein likha hua data chala jayega. Delete karna hai?")) return;
    setColCount(xcols.length - 1); xcols.pop(); buildCols(); calc(); publishTpl();
  };
  $("delRow").onclick = () => {
    const trs = $("tb").querySelectorAll("tr"), d0 = new Date(+$("yr").value, +$("mo").value + 1, 0).getDate();
    if (trs.length <= d0) { toast("Sirf extra rows delete ho sakti hain"); return; }
    trs[trs.length - 1].remove(); calc(); publishTpl();
  };
})();

let pubT;
function publishTpl() {
  clearTimeout(pubT);
  const y = +$("yr").value, m = +$("mo").value;
  pubT = setTimeout(async () => {
    if (!me || me.role !== "admin" || viewing) return;
    const days = [...$("tb").querySelectorAll("tr")].map(tr => ({ d: tr.querySelector(".dd").value.trim(), dy: tr.querySelector(".dy").value.trim() }));
    const { error } = await db.from("sheet_templates").upsert({ year: y, month: m, days, cols: xcols.slice(), updated_at: new Date().toISOString() });
    if (error) toast("Users ko update nahi hua: " + error.message);
    else { tpl = days; tplCols = xcols.slice(); toast("Sheet users ko bhej di gayi ✓"); }
  }, 900);
}
$("tb").addEventListener("input", e => {
  if (e.target.classList.contains("dd") || e.target.classList.contains("dy")) publishTpl();
});

function blank() {
  viewing = false; tpl = null; tplCols = [];
  $("emp").value = me.full_name; $("zone").value = ""; $("rd").valueAsDate = new Date();
  sig = ""; $("simg").innerHTML = ""; rows();
  pending = []; openId = retryId = null; billList(); setSaveBtn();
  loadTpl();
}
$("clearBtn").onclick = blank;

function open_(r) {
  go("new"); viewing = true; setSaveBtn();
  $("emp").value = r.employee_name; $("zone").value = r.zone || ""; $("rd").value = r.report_date || "";
  $("mo").value = r.month; $("yr").value = r.year; xcols = Array.isArray(r.cols) ? r.cols.slice() : []; rows(r.rows);
  pending = []; retryId = null; openId = r.id; billList();
  sig = r.signature || ""; $("simg").innerHTML = sig ? `<img src="${esc(sig)}" alt="signature">` : "";
}

/* Signature upload (resized so it stays small) */
$("sf").addEventListener("change", e => {
  const f = e.target.files[0]; if (!f) return;
  const fr = new FileReader();
  fr.onload = () => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, 360 / img.width), c = document.createElement("canvas");
      c.width = img.width * k; c.height = img.height * k;
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      sig = c.toDataURL("image/png"); $("simg").innerHTML = `<img src="${sig}" alt="signature">`;
    };
    img.src = fr.result;
  };
  fr.readAsDataURL(f);
});

/* ---------- Save / Print / CSV ---------- */
function collect() {
  const val = el => "value" in el ? el.value : el.textContent;
  const rs = [...$("tb").querySelectorAll("tr")].map(tr => ({ d: val(tr.querySelector(".dd")).trim(), dy: val(tr.querySelector(".dy")).trim(), v: tr.querySelector(".v").value, n: [...tr.querySelectorAll("input[type=number]")].map(x => x.value) }));
  const sum = j => rs.reduce((s, x) => s + (+x.n[j] || 0), 0);
  return {
    employee_name: $("emp").value.trim(), zone: $("zone").value.trim(), month: +$("mo").value, year: +$("yr").value,
    report_date: $("rd").value || null, rows: rs, cols: xcols.slice(), signature: sig || null,
    total: rs.reduce((s, x) => s + x.n.reduce((a, b) => a + (+b || 0), 0), 0),
    fare_total: sum(5), rent_total: sum(6), travel_total: sum(2)
  };
}

async function saveReport(edit) {
  const adm = me.role === "admin";
  if (edit && !(adm && openId)) return;
  if (!edit && viewing && !adm) { toast("Ye report pehle se save hai"); return; }
  const r = collect();
  if (!r.employee_name) { toast("Pehle Employee Name likhein"); $("emp").focus(); return; }
  const btns = [$("saveBtn"), $("editBtn")]; btns.forEach(x => x.disabled = true);
  const done = () => btns.forEach(x => x.disabled = false);
  let id = retryId; // report already saved, only the failed bills are left
  if (adm && openId && (edit || !viewing)) {
    const { data, error } = await db.from("reports").update(r).eq("id", openId).select().single();
    if (error) { done(); toast("Update nahi hui: " + error.message); return; }
    reports = reports.map(x => x.id === data.id ? data : x); id = data.id;
  } else if (!id) {
    const { data, error } = await db.from("reports").insert(r).select().single();
    if (error) { done(); toast("Save nahi hui: " + error.message); return; }
    if (!reports.find(x => x.id === data.id)) reports.unshift(data);
    id = data.id;
  }
  openId = id;
  const count = pending.length;
  const failed = await uploadBills(id);
  retryId = failed ? id : null;
  done();
  toast(failed ? `Report save ho gayi, lekin ${failed} bill upload nahi hue. Save dobara dabayein.`
    : edit ? "Edit save ho gaya, employee ko ab yehi sheet nazar aayegi ✓"
    : count ? "Report aur bills Admin ke paas pohanch gaye ✓" : "Report save ho gayi aur Admin ke paas pohanch gayi ✓");
}
$("saveBtn").onclick = () => saveReport(false);
$("editBtn").onclick = () => saveReport(true);

$("printBtn").onclick = () => window.print();

$("csvBtn").onclick = () => {
  const r = collect();
  let s = ["Date", "Day", "Market Visit", "Hotel", "DA", "Travelling", "Mobile", "DD+Postage", "Stationary / Monthly Fare", "House Rent", ...xcols.map(n => '"' + n.replace(/"/g, '""') + '"'), "Total"].join(",") + "\n";
  r.rows.forEach((x, i) => s += [x.d || i + 1, x.dy, '"' + x.v.replace(/"/g, '""') + '"', ...x.n.map(v => +v || 0), x.n.reduce((a, b) => a + (+b || 0), 0)].join(",") + "\n");
  const a = document.createElement("a");
  a.href = "data:text/csv;charset=utf-8," + encodeURIComponent(s);
  a.download = `${r.employee_name || "report"}-${MN[r.month]}-${r.year}.csv`; a.click();
};

/* Login is shared by every tab of a browser: if another user signs in elsewhere, reload this tab as that user */
db.auth.onAuthStateChange((ev, session) => {
  if (me && session && session.user.id !== me.id) location.reload();
});

/* Keep the user signed in after a page refresh */
db.auth.getSession().then(({ data }) => { if (data.session) start(); });
