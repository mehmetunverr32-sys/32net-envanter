import {
  db,
  bootstrapMasterAdmin,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  addDoc,
  query,
  orderBy,
  serverTimestamp,
  sha256,
  normalizeSicil,
  securityRulesSuggestion
} from "./firebase.js?v=20260514-5";

const el = (id) => document.getElementById(id);
let currentAdmin = null;
let personnel = [];
let records = [];
let requests = [];
let admins = [];
let merged = [];
let liveUnsubs = [];

function message(id, text, type = "info") {
  const box = el(id);
  if (!box) return;
  box.textContent = text;
  box.className = `message ${type}`;
}

function canMaster() {
  return currentAdmin?.role === "master";
}

function rowLocation(row) {
  return row.lokasyon || row.il || "";
}

function inScope(row) {
  if (canMaster()) return true;
  const locations = currentAdmin?.allowedLocations || [];
  const projects = currentAdmin?.allowedProjects || [];
  return (!locations.length || locations.includes(rowLocation(row)))
    && (!projects.length || projects.includes(row.proje || ""));
}

function isMissingSerial(value) {
  return !value || value === "SERİ NO YOK";
}

function isIncomplete(record) {
  if (!record) return false;
  const required = ["sicil", "isim", "proje", "tl", "pcTuru", "model", "seriNo", "mouseMarka", "mouseSeri", "kulaklikMarka", "kulaklikSeri"];
  return required.some((key) => !record[key])
    || isMissingSerial(record.seriNo)
    || isMissingSerial(record.mouseSeri)
    || isMissingSerial(record.kulaklikSeri);
}

function statusFor(record) {
  if (!record) return "Doldurmadı";
  return isIncomplete(record) ? "Eksik/Yarım" : "Doldurdu";
}

function badge(text, type = "") {
  return `<span class="badge ${type}">${text}</span>`;
}

function table(target, headers, rows, rowFn) {
  const node = el(target);
  if (!node) return;
  const body = rows.map((row) => `<tr>${rowFn(row).map((cell) => `<td>${cell ?? ""}</td>`).join("")}</tr>`).join("");
  node.innerHTML = `<thead><tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr></thead><tbody>${body}</tbody>`;
}

function miniTable(target, headers, rows) {
  const node = el(target);
  if (!node) return;
  node.innerHTML = `<table class="mini-table"><thead><tr>${headers.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c ?? ""}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

function countBy(rows, getter) {
  const map = new Map();
  rows.forEach((row) => {
    const key = getter(row) || "Boş";
    map.set(key, (map.get(key) || 0) + 1);
  });
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
}

function csvEscape(value) {
  return `"${String(value ?? "").replaceAll('"', '""')}"`;
}

function toDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (value.seconds) return new Date(value.seconds * 1000);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const date = toDate(value);
  return date ? date.toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" }) : "";
}

async function login() {
  try {
    await bootstrapMasterAdmin();
    const sicil = normalizeSicil(el("adminSicil").value);
    const pass = el("adminPassword").value;
    const snap = await getDoc(doc(db, "admins", sicil));

    if (!snap.exists()) throw new Error("Hatalı sicil veya şifre.");
    const admin = snap.data();
    if (!admin.active) throw new Error("Bu admin hesabı pasif durumda.");
    if (admin.passwordHash !== await sha256(pass)) throw new Error("Hatalı sicil veya şifre.");

    currentAdmin = { id: snap.id, ...admin };
    el("loginCard").classList.add("hidden");
    el("adminPanel").classList.remove("hidden");
    el("adminIdentity").innerHTML = `<strong>${currentAdmin.sicil}</strong><span>${currentAdmin.role}</span>`;
    el("userManagement").classList.toggle("disabled-panel", !canMaster());
    el("exportBtn").disabled = !canMaster();
    startLiveData();
  } catch (error) {
    message("loginMsg", error.message, "error");
  }
}

function resetData() {
  personnel = [];
  records = [];
  requests = [];
  admins = [];
  merged = [];
}

async function loadData() {
  const [personnelSnap, recordsSnap, requestsSnap, adminsSnap] = await Promise.all([
    getDocs(collection(db, "personeller")),
    getDocs(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc"))),
    getDocs(query(collection(db, "editRequests"), orderBy("createdAt", "desc"))),
    canMaster() ? getDocs(collection(db, "admins")) : Promise.resolve({ docs: [] })
  ]);

  personnel = personnelSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  records = recordsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  requests = requestsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  admins = adminsSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  rebuildMerged();
}

function rebuildMerged() {
  const scopedRecords = records.filter(inScope);
  const recordMap = new Map(scopedRecords.map((record) => [normalizeSicil(record.sicil || record.id), record]));
  merged = personnel.map((person) => {
    const sicil = normalizeSicil(person.sicil || person.id);
    const record = recordMap.get(sicil);
    return {
      ...person,
      sicil,
      isim: person.isim || person.adSoyad || "",
      lokasyon: rowLocation(person),
      record,
      status: statusFor(record)
    };
  }).filter(inScope);

  fillFilters();
  renderAll();
}

function startLiveData() {
  stopLiveData();
  resetData();

  liveUnsubs = [
    onSnapshot(collection(db, "personeller"), (snap) => {
      personnel = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      rebuildMerged();
    }, showLiveError),
    onSnapshot(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc")), (snap) => {
      records = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      rebuildMerged();
    }, showLiveError),
    onSnapshot(query(collection(db, "editRequests"), orderBy("createdAt", "desc")), (snap) => {
      requests = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      rebuildMerged();
    }, showLiveError)
  ];

  if (canMaster()) {
    liveUnsubs.push(onSnapshot(collection(db, "admins"), (snap) => {
      admins = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      renderAdmins();
    }, showLiveError));
  }
}

function stopLiveData() {
  liveUnsubs.forEach((unsubscribe) => unsubscribe());
  liveUnsubs = [];
}

function showLiveError(error) {
  alert(`Canlı veri dinleme hatası: ${error.message}`);
}

function fillSelect(id, values, firstLabel) {
  const select = el(id);
  if (!select) return;
  const old = select.value;
  select.innerHTML = `<option value="">${firstLabel}</option>`;
  [...new Set(values.filter(Boolean))].sort().forEach((value) => select.add(new Option(value, value)));
  select.value = old;
}

function fillFilters() {
  fillSelect("personnelTl", merged.map((item) => item.tl), "Tüm TL");
  fillSelect("inventoryTl", merged.map((item) => item.tl), "Tüm TL");
  fillSelect("personnelProject", merged.map((item) => item.proje), "Tüm Proje");
  fillSelect("inventoryProject", merged.map((item) => item.proje), "Tüm Proje");
  fillSelect("personnelLocation", merged.map((item) => item.lokasyon), "Tüm Lokasyon");
  fillSelect("inventoryLocation", merged.map((item) => item.lokasyon), "Tüm Lokasyon");
}

function matchesSearch(row, search) {
  const text = `${row.sicil} ${row.isim} ${row.proje} ${row.tl} ${row.lokasyon}`.toLowerCase();
  return !search || text.includes(search);
}

function personnelRows() {
  const search = el("personnelSearch")?.value.toLowerCase() || "";
  return merged.filter((row) => matchesSearch(row, search)
    && (!el("personnelTl").value || row.tl === el("personnelTl").value)
    && (!el("personnelProject").value || row.proje === el("personnelProject").value)
    && (!el("personnelLocation").value || row.lokasyon === el("personnelLocation").value)
    && (!el("personnelStatus").value || row.status === el("personnelStatus").value));
}

function homeRows() {
  const search = el("homeSearch")?.value.toLowerCase() || "";
  return merged.filter((row) => matchesSearch(row, search));
}

function scopedRecords() {
  return records.filter(inScope);
}

function inventoryRows() {
  const search = el("inventorySearch")?.value.toLowerCase() || "";
  return scopedRecords().filter((row) => {
    const status = isIncomplete(row) ? "Eksik/Yarım" : "Tamam";
    const location = rowLocation(row);
    const text = `${row.sicil} ${row.isim} ${row.tl} ${row.proje} ${location} ${row.model} ${row.seriNo} ${row.kulaklikMarka}`.toLowerCase();
    return (!search || text.includes(search))
      && (!el("inventoryTl").value || row.tl === el("inventoryTl").value)
      && (!el("inventoryProject").value || row.proje === el("inventoryProject").value)
      && (!el("inventoryLocation").value || location === el("inventoryLocation").value)
      && (!el("inventoryStatus").value || status === el("inventoryStatus").value);
  });
}

function renderAll() {
  const rows = personnelRows();
  const allRows = merged;
  const filteredHomeRows = homeRows();

  setText("totalPersonnel", allRows.length);
  setText("filledCount", allRows.filter((row) => row.status === "Doldurdu").length);
  setText("notFilledCount", allRows.filter((row) => row.status === "Doldurmadı").length);
  setText("incompleteCount", allRows.filter((row) => row.status === "Eksik/Yarım").length);

  setText("bottomTotalPersonnel", allRows.length);
  setText("bottomFilledCount", allRows.filter((row) => row.status === "Doldurdu").length);
  setText("bottomNotFilledCount", allRows.filter((row) => row.status === "Doldurmadı").length);
  setText("bottomIncompleteCount", allRows.filter((row) => row.status === "Eksik/Yarım").length);
  setText("locationCount", new Set(allRows.map((row) => row.lokasyon).filter(Boolean)).size);
  setText("tlCount", new Set(allRows.map((row) => row.tl).filter(Boolean)).size);

  miniTable("projectReport", ["Proje", "Toplam", "Dolduran"], countBy(allRows, (row) => row.proje).map(([name, total]) => [name, total, allRows.filter((row) => row.proje === name && row.status === "Doldurdu").length]));
  miniTable("locationReport", ["Lokasyon", "Toplam", "Dolduran"], countBy(allRows, (row) => row.lokasyon).map(([name, total]) => [name, total, allRows.filter((row) => row.lokasyon === name && row.status === "Doldurdu").length]));

  table("homePersonnelTable", ["Sicil", "İsim Soyisim", "Durum", "Proje", "Lokasyon", "TL", "Kayıt Tarihi", "İşlemler"], filteredHomeRows.slice(0, 25), (row) => [
    row.sicil,
    row.isim,
    badge(row.status, row.status === "Doldurdu" ? "green" : row.status === "Eksik/Yarım" ? "red" : ""),
    row.proje,
    row.lokasyon,
    row.tl,
    formatDate(row.record?.createdAt),
    `<button class="tiny-button" data-open-inventory="${row.sicil}">Görüntüle</button>`
  ]);

  table("personnelTable", ["Sicil", "İsim", "TL", "Proje", "Lokasyon", "Aktif", "Durum"], rows, (row) => [
    row.sicil,
    row.isim,
    row.tl,
    row.proje,
    row.lokasyon,
    row.aktif === false ? badge("Pasif", "red") : badge("Aktif", "green"),
    badge(row.status, row.status === "Doldurdu" ? "green" : row.status === "Eksik/Yarım" ? "red" : "")
  ]);

  table("inventoryTable", ["Sicil", "İsim", "TL", "Proje", "Lokasyon", "Cihaz Modeli", "Seri No", "Kulaklık", "Durum"], inventoryRows(), (row) => [
    row.sicil,
    row.isim,
    row.tl,
    row.proje,
    rowLocation(row),
    row.model,
    row.seriNo,
    row.kulaklikMarka,
    isIncomplete(row) ? badge("Eksik/Yarım", "red") : badge("Tamam", "green")
  ]);

  table("requestTable", ["Sicil", "İsim", "Talep", "Durum", "İşlem"], requests.filter(inScope), (row) => [
    row.sicil,
    row.isim || "",
    row.reason || "Düzeltme talebi",
    badge(row.status || "pending"),
    requestActions(row)
  ]);

  renderReports(allRows);
  renderDashboardWidgets(allRows);
  renderAdmins();
}

function setText(id, value) {
  const node = el(id);
  if (node) node.textContent = value;
}

function renderDashboardWidgets(rows) {
  const inv = scopedRecords();
  const counts = {
    computer: inv.filter((row) => row.model).length,
    headset: inv.filter((row) => row.kulaklikMarka).length,
    monitor: inv.filter((row) => row.monitorMarka && row.monitorMarka !== "Yok").length,
    keyboard: inv.filter((row) => row.klavyeMarka && row.klavyeMarka !== "Yok").length,
    mouse: inv.filter((row) => row.mouseMarka && row.mouseMarka !== "Yok").length
  };

  setText("computerUsed", counts.computer);
  setText("headsetUsed", counts.headset);
  setText("monitorUsed", counts.monitor);
  setText("keyboardUsed", counts.keyboard);
  setText("mouseUsed", counts.mouse);
  renderDistribution(counts);

  const recent = inv.slice(0, 5).map((record) => `
    <div class="recent-row">
      <strong>${record.sicil || ""}<span>${record.isim || ""}</span></strong>
      <small>${formatDate(record.createdAt)}</small>
    </div>
  `).join("");
  const recentNode = el("recentPersonnelList");
  if (recentNode) recentNode.innerHTML = recent || "<span>Kayıt yok</span>";
}

function renderDistribution(counts) {
  const items = [
    ["Bilgisayar", counts.computer, "#155eef"],
    ["Kulaklık", counts.headset, "#22c55e"],
    ["Monitör", counts.monitor, "#8b5cf6"],
    ["Klavye", counts.keyboard, "#f59e0b"],
    ["Mouse", counts.mouse, "#22d3ee"]
  ];
  const total = items.reduce((sum, item) => sum + item[1], 0);
  const donut = el("inventoryDonut");
  const legend = el("inventoryLegend");
  if (!donut || !legend) return;

  if (!total) {
    donut.style.background = "#10264d";
    donut.innerHTML = "<span>0</span>";
    legend.innerHTML = "";
    return;
  }

  let start = 0;
  const parts = items.map(([, value, color]) => {
    const end = start + (value / total) * 100;
    const part = `${color} ${start}% ${end}%`;
    start = end;
    return part;
  });
  donut.style.background = `conic-gradient(${parts.join(", ")})`;
  donut.innerHTML = `<span>${total}</span>`;
  legend.innerHTML = items.map(([name, value, color]) => `
    <div class="legend-row"><i style="background:${color}"></i><span>${name}</span><strong>${value}</strong></div>
  `).join("");
}

function requestActions(row) {
  if (!canMaster() || row.status !== "pending") return "";
  return `<button class="tiny-button" data-approve="${row.id}">Onayla</button> <button class="tiny-button danger" data-reject="${row.id}">Reddet</button>`;
}

function renderReports(rows) {
  miniTable("tlReport", ["TL", "Toplam", "Dolduran"], countBy(rows, (row) => row.tl).map(([name, total]) => [name, total, rows.filter((row) => row.tl === name && row.status === "Doldurdu").length]));
  miniTable("filledReport", ["Sicil", "İsim"], rows.filter((row) => row.status === "Doldurdu").map((row) => [row.sicil, row.isim]));
  miniTable("missingReport", ["Sicil", "İsim", "TL"], rows.filter((row) => row.status === "Doldurmadı").map((row) => [row.sicil, row.isim, row.tl]));
  miniTable("missingSerialReport", ["Sicil", "İsim", "Eksik"], scopedRecords().filter(isIncomplete).map((row) => [row.sicil, row.isim, missingSerialText(row)]));
  miniTable("deviceReport", ["Model", "Adet"], countBy(scopedRecords(), (row) => row.model));
  miniTable("headsetReport", ["Kulaklık", "Adet"], countBy(scopedRecords(), (row) => row.kulaklikMarka));
}

function missingSerialText(row) {
  return ["seriNo", "monitorSeri", "klavyeSeri", "mouseSeri", "kulaklikSeri"]
    .filter((key) => isMissingSerial(row[key]))
    .join(", ") || "Kontrol gerekli";
}

function renderAdmins() {
  if (!canMaster()) {
    el("adminsTable").innerHTML = "<tbody><tr><td>Lokal admin kullanıcı yönetemez.</td></tr></tbody>";
    return;
  }

  table("adminsTable", ["Sicil", "Rol", "Aktif", "Lokasyon", "Proje", "İşlem"], admins, (admin) => [
    admin.sicil,
    admin.role,
    admin.active ? badge("Aktif", "green") : badge("Pasif", "red"),
    (admin.allowedLocations || []).join(", "),
    (admin.allowedProjects || []).join(", "),
    `<button class="tiny-button" data-fill-admin="${admin.sicil}">Düzenle</button> <button class="tiny-button danger" data-passive-admin="${admin.sicil}">Pasif Yap</button>`
  ]);
}

async function upsertAdmin() {
  if (!canMaster()) {
    message("usersMsg", "Lokal admin kullanıcı yönetemez.", "error");
    return;
  }

  const sicil = normalizeSicil(el("newAdminSicil").value);
  const password = el("newAdminPassword").value;
  if (!sicil || !password) {
    message("usersMsg", "Sicil ve şifre zorunludur.", "error");
    return;
  }

  await setDoc(doc(db, "admins", sicil), {
    sicil,
    role: el("newAdminRole").value,
    passwordHash: await sha256(password),
    active: true,
    allowedLocations: splitList(el("newAdminLocations").value),
    allowedProjects: splitList(el("newAdminProjects").value),
    updatedAt: serverTimestamp()
  }, { merge: true });
  await logActivity("admin_upsert", sicil);
  message("usersMsg", "Admin kaydı oluşturuldu/güncellendi.", "success");
}

function splitList(value) {
  return String(value || "").split(",").map((item) => item.trim()).filter(Boolean);
}

async function changeOwnPassword() {
  const oldPassword = el("ownPassword").value;
  const newPassword = el("ownNewPassword").value;
  if (!newPassword) {
    message("settingsMsg", "Yeni şifre boş olamaz.", "error");
    return;
  }
  if (currentAdmin.passwordHash !== await sha256(oldPassword)) {
    message("settingsMsg", "Mevcut şifre hatalı.", "error");
    return;
  }
  const passwordHash = await sha256(newPassword);
  await updateDoc(doc(db, "admins", currentAdmin.sicil), { passwordHash, updatedAt: serverTimestamp() });
  currentAdmin.passwordHash = passwordHash;
  message("settingsMsg", "Şifreniz değiştirildi.", "success");
}

async function approveRequest(id, status) {
  if (!canMaster()) return;
  await updateDoc(doc(db, "editRequests", id), {
    status,
    decidedBy: currentAdmin.sicil,
    decidedAt: serverTimestamp(),
    used: false
  });
  await logActivity(`edit_request_${status}`, id);
}

async function passiveAdmin(sicil) {
  if (!canMaster()) return;
  await updateDoc(doc(db, "admins", sicil), { active: false, updatedAt: serverTimestamp() });
  await logActivity("admin_passive", sicil);
}

async function logActivity(action, target) {
  await addDoc(collection(db, "activityLogs"), {
    action,
    target,
    actor: currentAdmin?.sicil || "",
    createdAt: serverTimestamp()
  });
}

function exportCSV() {
  if (!canMaster()) {
    alert("CSV export sadece master admin tarafından yapılabilir.");
    return;
  }
  const cols = ["sicil", "isim", "tl", "proje", "lokasyon", "pcTuru", "model", "seriNo", "kulaklikMarka", "kulaklikSeri"];
  const csv = [cols.join(";")]
    .concat(scopedRecords().map((row) => cols.map((col) => csvEscape(row[col] || rowLocation(row))).join(";")))
    .join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "envanter-rapor.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function showTab(tabId) {
  document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item.dataset.tab === tabId));
  document.querySelectorAll(".tab-panel").forEach((panel) => panel.classList.toggle("hidden", panel.id !== tabId));
}

function updateClock() {
  const now = new Date();
  setText("todayText", now.toLocaleDateString("tr-TR", { day: "2-digit", month: "long", year: "numeric" }));
  setText("clockText", now.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
}

function wireEvents() {
  el("rulesText").textContent = securityRulesSuggestion;
  updateClock();
  setInterval(updateClock, 1000);
  el("loginBtn").addEventListener("click", login);
  el("adminPassword").addEventListener("keydown", (event) => { if (event.key === "Enter") login(); });
  el("refreshBtn").addEventListener("click", loadData);
  el("logoutBtn").addEventListener("click", () => location.reload());
  el("createAdminBtn").addEventListener("click", upsertAdmin);
  el("changeOwnPasswordBtn").addEventListener("click", changeOwnPassword);
  el("exportBtn").addEventListener("click", exportCSV);
  document.querySelectorAll(".nav-item").forEach((item) => item.addEventListener("click", () => showTab(item.dataset.tab)));
  document.querySelectorAll("[data-tab-shortcut]").forEach((item) => item.addEventListener("click", () => showTab(item.dataset.tabShortcut)));

  ["homeSearch", "personnelSearch", "personnelTl", "personnelProject", "personnelLocation", "personnelStatus", "inventorySearch", "inventoryTl", "inventoryProject", "inventoryLocation", "inventoryStatus"]
    .forEach((id) => el(id)?.addEventListener("input", renderAll));

  document.addEventListener("click", async (event) => {
    const approve = event.target.dataset.approve;
    const reject = event.target.dataset.reject;
    const fillAdmin = event.target.dataset.fillAdmin;
    const passive = event.target.dataset.passiveAdmin;
    const openInventory = event.target.dataset.openInventory;

    if (approve) await approveRequest(approve, "approved");
    if (reject) await approveRequest(reject, "rejected");
    if (passive) await passiveAdmin(passive);
    if (openInventory) {
      showTab("inventory");
      el("inventorySearch").value = openInventory;
      renderAll();
    }
    if (fillAdmin) {
      const admin = admins.find((item) => item.sicil === fillAdmin);
      if (!admin) return;
      el("newAdminSicil").value = admin.sicil;
      el("newAdminRole").value = admin.role;
      el("newAdminLocations").value = (admin.allowedLocations || []).join(", ");
      el("newAdminProjects").value = (admin.allowedProjects || []).join(", ");
      el("newAdminPassword").focus();
    }
  });
}

wireEvents();
