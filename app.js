import config from "./firebase-config.js";

/* ---------- settings ---------- */
const CAMPAIGN_END = new Date(2026, 11, 17, 23, 59, 59);   // Dec 17, 2026 (local time)
const RETENTION_DAYS = 30;                                  // records auto-delete this long after the campaign
const OFFLINE = "Donated offline";
const DEMO_PASSCODE = "2025";
const $ = id => document.getElementById(id);
const money = n => "$" + Number(n).toFixed(2);
const fmt = v => typeof v === "number" ? money(v) : String(v);

/* ---------- backends ---------- */
async function sha256(s){
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function demoBackend(){
  const K = "bd_donations", A = "bd_admin";
  const read = () => { try { return JSON.parse(sessionStorage.getItem(K) || "[]"); } catch { return []; } };
  return {
    demo: true,
    async add(d){ const l = read(); l.push({ ...d, createdAt: Date.now() }); sessionStorage.setItem(K, JSON.stringify(l)); },
    async list(){ return read().sort((a, b) => b.createdAt - a.createdAt); },
    async signIn(pass){
      if (await sha256(String(pass)) !== await sha256(DEMO_PASSCODE)) throw new Error("bad");
      sessionStorage.setItem(A, "1");
    },
    async signOut(){ sessionStorage.removeItem(A); },
    async isAuthed(){ return sessionStorage.getItem(A) === "1"; }
  };
}
async function liveBackend(cfg){
  const base = "https://www.gstatic.com/firebasejs/10.12.2/";
  const [{ initializeApp }, fs, au] = await Promise.all([
    import(base + "firebase-app.js"), import(base + "firebase-firestore.js"), import(base + "firebase-auth.js")]);
  const app = initializeApp(cfg), db = fs.getFirestore(app), auth = au.getAuth(app);
  await auth.authStateReady();
  const canRead = async () => {
    try { await fs.getDocs(fs.query(fs.collection(db, "donations"), fs.limit(1))); return true; } catch { return false; }
  };
  return {
    demo: false,
    async add(d){
      await fs.addDoc(fs.collection(db, "donations"), {
        name: d.name, email: d.email, amount: d.amount,
        createdAt: fs.serverTimestamp(),
        deleteAt: fs.Timestamp.fromMillis(CAMPAIGN_END.getTime() + RETENTION_DAYS * 864e5)
      });
    },
    async list(){
      const snap = await fs.getDocs(fs.query(fs.collection(db, "donations"), fs.orderBy("createdAt", "desc")));
      return snap.docs.map(x => x.data());
    },
    async signIn(pass){
      // Passcode-only unlock. The visitor gets an anonymous Firebase session, then tries to create
      // unlock/<their uid> containing the passcode. The Firestore RULES accept that write only if the
      // passcode is right, so the code is checked by the server (it is not in this file).
      if (auth.currentUser && await canRead()) return;
      if (!auth.currentUser){
        try { await au.signInAnonymously(auth); }
        catch (e){ throw new Error("anon"); }
      }
      try { await fs.setDoc(fs.doc(db, "unlock", auth.currentUser.uid), { code: String(pass) }); }
      catch (e){ throw new Error(e && e.code === "permission-denied" ? "bad" : "setup"); }
      if (!(await canRead())) throw new Error("bad");
    },
    async signOut(){ await au.signOut(auth); },
    async isAuthed(){ return !!auth.currentUser && await canRead(); }
  };
}
let backend;
try { backend = config ? await liveBackend(config) : demoBackend(); }
catch (e){ backend = null; }


/* ---------- tabs ---------- */
const panels = { donate: $("donate-panel"), admin: $("admin-panel") };
document.querySelectorAll(".tab-btn").forEach(b => b.addEventListener("click", async () => {
  document.querySelectorAll(".tab-btn").forEach(x => { x.classList.toggle("active", x === b); x.setAttribute("aria-selected", x === b); });
  Object.entries(panels).forEach(([k, p]) => p.classList.toggle("active", k === b.dataset.tab));
  if (b.dataset.tab === "admin") await showAdminIfAuthed();
}));

/* ---------- donate form ---------- */
const nameEl = $("d-name"), emailEl = $("d-email"), amtEl = $("d-amount"), consent = $("consent"),
  submit = $("submit-btn"), errEl = $("form-error");
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function parseAmount(v){
  const s = v.trim().replace(/^\$/, "");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) return NaN;
  const n = Math.round(parseFloat(s) * 100) / 100;
  return n >= 1 && n <= 10000 ? n : NaN;
}
const payBlock = $("pay-block"), confirmBtn = $("etransfer-confirm-btn"), copyBtn = $("copy-email-btn");
let confirmed = false;
const mode = () => (document.querySelector('input[name="mode"]:checked') || {}).value || "";
function update(){
  const a = parseAmount(amtEl.value), m = mode(), pay = m === "now";
  $("total-amount").textContent = money(isNaN(a) ? 0 : a);
  $("etransfer-amount").textContent = money(isNaN(a) ? 0 : a);
  amtEl.disabled = m === "done"; if (m === "done") amtEl.value = "";
  $("total-amount").parentElement.hidden = m === "done";
  payBlock.classList.toggle("is-off", !pay); payBlock.setAttribute("aria-disabled", String(!pay));
  copyBtn.disabled = !pay; confirmBtn.disabled = !pay;
  document.querySelectorAll(".chip").forEach(c => c.disabled = !pay);
  if (!pay && confirmed){ confirmed = false; confirmBtn.classList.remove("selected"); confirmBtn.setAttribute("aria-pressed", "false"); }
  $("helper-text").textContent = !m ? "Choose an option above to get started."
    : pay ? "Complete the e-transfer, then confirm above, to activate your submission."
    : "Enter your name and email, and tick the box to continue.";
  document.querySelectorAll(".chip").forEach(c => c.classList.toggle("sel", parseFloat(c.dataset.amt) === a));
  const ok = m && nameEl.value.trim() && EMAIL_RE.test(emailEl.value.trim()) && (m === "done" || !isNaN(a)) && consent.checked && (!pay || confirmed) && backend;
  submit.disabled = !ok; submit.classList.toggle("enabled", !!ok);
}
[nameEl, emailEl, amtEl].forEach(e => e.addEventListener("input", update));
consent.addEventListener("change", update);
document.querySelectorAll('input[name="mode"]').forEach(r => r.addEventListener("change", update));
confirmBtn.addEventListener("click", () => { confirmed = !confirmed; confirmBtn.classList.toggle("selected", confirmed); confirmBtn.setAttribute("aria-pressed", String(confirmed)); update(); });
copyBtn.addEventListener("click", async () => {
  const t = "crsocclb@cnl.ca";
  try { await navigator.clipboard.writeText(t); }
  catch { const x = document.createElement("textarea"); x.value = t; document.body.appendChild(x); x.select(); try { document.execCommand("copy"); } catch {} x.remove(); }
  copyBtn.textContent = "Copied"; copyBtn.classList.add("copied");
  setTimeout(() => { copyBtn.textContent = "Copy"; copyBtn.classList.remove("copied"); }, 1800);
});
document.querySelectorAll(".chip").forEach(c => c.addEventListener("click", () => { amtEl.value = c.dataset.amt; update(); }));

$("donate-form").addEventListener("submit", async ev => {
  ev.preventDefault();
  if (new Date() > CAMPAIGN_END){ showClosed(); return; }
  const a = parseAmount(amtEl.value);
  if (!mode() || !nameEl.value.trim() || !EMAIL_RE.test(emailEl.value.trim()) || (mode() === "now" && isNaN(a)) || !consent.checked || (mode() === "now" && !confirmed)) return;
  submit.disabled = true; submit.textContent = "Saving…"; errEl.textContent = "";
  try {
    await backend.add({ name: nameEl.value.trim().slice(0, 100), email: emailEl.value.trim().toLowerCase().slice(0, 254), amount: mode() === "done" ? OFFLINE : a });
    $("form-view").hidden = true; $("confirm-view").hidden = false;
  } catch (e){
    errEl.textContent = "Sorry, something went wrong. Please try again.";
  }
  submit.textContent = "Complete registration"; update();
});
$("donate-again").addEventListener("click", () => {
  $("donate-form").reset(); confirmed = false; confirmBtn.classList.remove("selected"); update(); errEl.textContent = "";
  $("confirm-view").hidden = true; $("form-view").hidden = false;
});
function showClosed(){ $("form-view").hidden = true; $("confirm-view").hidden = true; $("closed-view").hidden = false; }
if (new Date() > CAMPAIGN_END) showClosed();
if (!backend) errEl.textContent = "Donations are temporarily unavailable. Please try again later.";
update();

/* ---------- admin ---------- */
let rows = [];
async function showAdminIfAuthed(){
  if (!backend) return;
  if (await backend.isAuthed()){ $("admin-gate").hidden = true; $("admin-content").hidden = false; await refresh(); }
}
async function refresh(){
  try { rows = await backend.list(); } catch { rows = []; $("gate-error").textContent = "Could not load donations."; }
  const body = $("roster-body"); body.textContent = "";
  if (!rows.length){
    const tr = document.createElement("tr"); tr.className = "empty-row";
    const td = document.createElement("td"); td.colSpan = 3; td.textContent = "No donations yet."; tr.appendChild(td); body.appendChild(tr);
  }
  for (const r of rows){
    const tr = document.createElement("tr");
    [r.name, r.email, fmt(r.amount)].forEach((t, i) => { const td = document.createElement("td"); if (i === 2) td.className = "amt"; td.textContent = t; tr.appendChild(td); });
    body.appendChild(tr);
  }
  const total = rows.reduce((s, r) => s + (typeof r.amount === "number" ? r.amount : 0), 0);
  $("stat-count").textContent = rows.length; $("stat-total").textContent = money(total);
  const foot = $("roster-foot"); foot.textContent = "";
  if (rows.length){
    const tr = document.createElement("tr");
    ["Total", "", money(total)].forEach((t, i) => { const td = document.createElement("td"); if (i === 2) td.className = "amt"; td.textContent = t; tr.appendChild(td); });
    foot.appendChild(tr);
  }
}
$("gate-form").addEventListener("submit", async ev => {
  ev.preventDefault(); $("gate-error").textContent = "";
  if (!backend){ $("gate-error").textContent = "Unavailable right now."; return; }
  try {
    await backend.signIn($("gate-pass").value);
    $("gate-pass").value = ""; await showAdminIfAuthed();
  } catch (e){
    $("gate-error").textContent = e.message === "anon" ? "Admin sign-in is not set up yet: enable Anonymous sign-in in Firebase Authentication."
      : e.message === "setup" ? "Could not reach the database. Check that Firestore is created and the rules are published."
      : "Incorrect passcode, or the latest rules have not been published in Firebase.";
  }
});
$("refresh-btn").addEventListener("click", refresh);
$("signout-btn").addEventListener("click", async () => {
  await backend.signOut(); rows = []; $("admin-content").hidden = true; $("admin-gate").hidden = false;
});
$("export-btn").addEventListener("click", () => {
  const esc = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
  const csv = ["Name,Email,Amount", ...rows.map(r => [esc(r.name), esc(r.email), typeof r.amount === "number" ? r.amount.toFixed(2) : esc(r.amount)].join(","))].join("\r\n");
  const a = document.createElement("a");
  a.href = "data:text/csv;charset=utf-8," + encodeURIComponent("﻿" + csv);
  a.download = "boot-drive-donations.csv"; document.body.appendChild(a); a.click(); a.remove();
});
