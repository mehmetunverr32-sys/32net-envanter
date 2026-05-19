import {
  db,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  normalizeSicil,
  sha256,
  bootstrapMasterAdmin
} from "./firebase.js?v=20260516-13";

const VERSION = "20260518-1";
const ADMIN_APK_VERSION = "1.0.6";
const ADMIN_APK_VERSION_CODE = 7;
const ADMIN_APK_DEFAULT_URL = "https://envanter-72bf0.web.app/download/admin/admin-envanter.apk";
const BIOMETRIC_KEY = "32net_admin_mobile_biometric";
const LEGACY_ADMIN_SESSION_KEYS = [
  "32net_admin_session",
  "adminLoggedIn",
  "isAdmin",
  "savedAdminSession",
  "rememberAdmin",
  "autoLogin",
  "lastAdminLogin",
  "adminSession",
  "admin",
  "adminUser"
];
const DEFAULT_WORKER_ENDPOINT = "https://script.google.com/macros/s/AKfycbxTlk_wP_selAcB0uyG46SEz_WVU8EnZRqqOHmo89iN312Nh0FZOkWiL0SMC_00AnT8Ug/exec";
const $ = (id) => document.getElementById(id);

function playAdminAccessPortal({
  title = "Admin Girişi Onaylandı",
  text = "Panel açılıyor..."
} = {}) {
  const portal = $("adminAccessPortal");
  if (!portal) return Promise.resolve();
  $("adminAccessPortalTitle").textContent = title;
  $("adminAccessPortalText").textContent = text;
  portal.classList.remove("hidden", "is-opening");
  void portal.offsetWidth;
  portal.classList.add("is-opening");
  return new Promise((resolve) => {
    setTimeout(() => {
      portal.classList.add("hidden");
      portal.classList.remove("is-opening");
      resolve();
    }, 1680);
  });
}

let adminUpdateState = {
  checked: false,
  blocked: false,
  dismissed: false,
  checking: null
};

let admin = null;
let isAuthenticated = false;
let personnel = [];
let records = [];
let legacyInventoryRows = [];
let nativeInventoryRows = [];
let approvals = [];
let emails = [];
let config = {};
let merged = [];
let inventoryRecords = [];
let archivedPersonnel = [];
let unsubscribers = [];

const views = {
  dashboard: ["viewDashboard", "Dashboard", "Canlı envanter yönetimi"],
  personnel: ["viewPersonnel", "Personel", "Personel ekle, pasifleştir ve izle"],
  inventory: ["viewInventory", "Envanter", "Kayıtları düzenle veya arşivle"],
  approvals: ["viewApprovals", "Onay Kuyruğu", "Master onayı bekleyen işlemler"],
  reports: ["viewReports", "Raporlar", "Doluluk ve eksik kayıt raporları"],
  settings: ["viewSettings", "Ayarlar", "Telegram, mail ve sistem ayarları"]
};

function msg(id, text, ok = true) {
  const node = $(id);
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

function clean(value) {
  return String(value || "").trim();
}

function norm(value) {
  return normalizeSicil(value);
}

function clearLegacyAdminSessions() {
  LEGACY_ADMIN_SESSION_KEYS.forEach((key) => {
    try {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    } catch {
      // Some WebViews can deny storage access; manual login must still remain enforced.
    }
  });
}

function normalizeReasonText(value) {
  return String(value || "")
    .trim()
    .toLocaleUpperCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function isResignationReason(value) {
  return normalizeReasonText(value) === "ISTIFA";
}

function nameOf(row) {
  return row?.isimSoyisim || row?.isim || row?.adSoyad || row?.adSoyadi || "";
}

function fmt(ts) {
  try {
    if (!ts) return "";
    const date = ts.toDate ? ts.toDate() : new Date(ts);
    return date.toLocaleString("tr-TR");
  } catch {
    return "";
  }
}

function badge(text, type = "gray") {
  return `<span class="badge ${type}">${text}</span>`;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function compareVersions(a, b) {
  const pa = String(a || "0").split(".").map((part) => Number(part) || 0);
  const pb = String(b || "0").split(".").map((part) => Number(part) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function isNativeAdminApp() {
  const cap = window.Capacitor;
  if (!cap) return false;
  if (typeof cap.isNativePlatform === "function" && cap.isNativePlatform()) return true;
  if (typeof cap.getPlatform === "function" && ["android", "ios"].includes(cap.getPlatform())) return true;
  return Boolean(cap.Plugins);
}

async function getCurrentAdminAppVersion() {
  const appPlugin = window.Capacitor?.Plugins?.App;
  if (appPlugin?.getInfo) {
    try {
      const info = await appPlugin.getInfo();
      return info.version || ADMIN_APK_VERSION;
    } catch (error) {
      console.warn("Admin APK version okunamadi", error);
    }
  }
  return isNativeAdminApp() ? "0.0.0" : ADMIN_APK_VERSION;
}

async function loadAdminAppConfig() {
  const fallback = {
    latestVersion: ADMIN_APK_VERSION,
    minRequiredVersion: ADMIN_APK_VERSION,
    apkUrl: ADMIN_APK_DEFAULT_URL,
    updateNotes: "Admin giriş animasyonu ve kurumsal açılış teması eklendi.",
    forceUpdate: false
  };
  try {
    const [legacySnap, updatesSnap] = await Promise.all([
      getDoc(doc(db, "settings", "adminApp")).catch(() => null),
      getDoc(doc(db, "settings", "appUpdates")).catch(() => null)
    ]);
    const legacy = legacySnap?.exists?.() ? legacySnap.data() : {};
    const updateSettings = updatesSnap?.exists?.() ? (updatesSnap.data()?.adminApp || {}) : {};
    return { ...fallback, ...legacy, ...updateSettings };
  } catch (error) {
    console.warn("Admin APK guncelleme ayarlari okunamadi", error);
    return fallback;
  }
}

async function openAdminApkUrl(url) {
  const target = url || ADMIN_APK_DEFAULT_URL;
  const browser = window.Capacitor?.Plugins?.Browser;
  if (browser?.open) {
    await browser.open({ url: target });
    return;
  }
  window.open(target, "_blank", "noopener");
}

function showAdminUpdateModal({ currentVersion, latestVersion, updateNotes, apkUrl, forceUpdate }) {
  let overlay = $("adminUpdateOverlay");
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = "adminUpdateOverlay";
    overlay.style.cssText = "position:fixed;inset:0;z-index:9999;display:grid;place-items:center;padding:20px;background:rgba(2,8,18,.82);backdrop-filter:blur(14px)";
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = `
    <div style="width:min(430px,100%);background:#f8fbff;color:#071832;border-radius:26px;padding:22px;box-shadow:0 24px 70px rgba(0,0,0,.42);border:1px solid rgba(255,255,255,.8)">
      <h2 style="margin:0 0 8px;font-size:24px">Yeni Guncelleme Var</h2>
      <p style="margin:0 0 14px;color:#475467;line-height:1.45">Yeni admin APK surumu mevcut.<br>Mevcut surum: <b>${escapeHtml(currentVersion)}</b><br>Yeni surum: <b>${escapeHtml(latestVersion)}</b></p>
      <div style="padding:12px;border-radius:16px;background:#eef5ff;color:#0b2a55;margin-bottom:16px">
        <b>Yenilikler:</b><br>${escapeHtml(updateNotes || "Guncelleme notu yok.")}
      </div>
      <div style="display:grid;grid-template-columns:${forceUpdate ? "1fr" : "1fr 1fr"};gap:10px">
        ${forceUpdate ? "" : `<button id="adminUpdateLaterBtn" class="secondary" type="button">Daha Sonra</button>`}
        <button id="adminUpdateNowBtn" class="primary" type="button">Guncelle</button>
      </div>
      ${forceUpdate ? `<p style="margin:12px 0 0;color:#b42318;font-weight:900;font-size:13px">Bu guncelleme zorunludur. Admin panel acilmayacak.</p>` : ""}
    </div>
  `;
  $("adminUpdateNowBtn").onclick = () => openAdminApkUrl(apkUrl);
  const later = $("adminUpdateLaterBtn");
  if (later) {
    later.onclick = () => {
      adminUpdateState.dismissed = true;
      overlay.remove();
    };
  }
}

async function checkAdminApkUpdate({ silent = false } = {}) {
  if (!isNativeAdminApp()) return false;
  if (adminUpdateState.blocked) return true;
  if (adminUpdateState.checked && adminUpdateState.dismissed) return false;
  if (adminUpdateState.checking) return adminUpdateState.checking;
  adminUpdateState.checking = (async () => {
    const [currentVersion, remote] = await Promise.all([
      getCurrentAdminAppVersion(),
      loadAdminAppConfig()
    ]);
    adminUpdateState.checked = true;
    const latestVersion = remote.latestVersion || ADMIN_APK_VERSION;
    const minRequiredVersion = remote.minRequiredVersion || latestVersion;
    const hasUpdate = compareVersions(latestVersion, currentVersion) > 0;
    const forceUpdate = remote.forceUpdate === true || compareVersions(minRequiredVersion, currentVersion) > 0;
    adminUpdateState.blocked = Boolean(hasUpdate && forceUpdate);
    if (hasUpdate && (!adminUpdateState.dismissed || forceUpdate)) {
      showAdminUpdateModal({
        currentVersion,
        latestVersion,
        updateNotes: remote.updateNotes,
        apkUrl: remote.apkUrl || ADMIN_APK_DEFAULT_URL,
        forceUpdate
      });
    } else if (!silent) {
      $("adminUpdateOverlay")?.remove();
    }
    adminUpdateState.checking = null;
    return adminUpdateState.blocked;
  })().catch((error) => {
    console.warn("Admin APK guncelleme kontrolu basarisiz", error);
    adminUpdateState.checking = null;
    return false;
  });
  return adminUpdateState.checking;
}

function statusBadge(row) {
  if (row.status === "Doldurdu") return badge("Doldurdu", "green");
  if (row.status === "Eksik/Yarım") return badge("Eksik/Yarım", "red");
  return badge("Bekliyor", "orange");
}

function isIncomplete(record) {
  if (!record) return false;
  const required = ["sicil", "isim", "proje", "tl", "pcHostname", "pcTuru", "model", "seriNo", "mouseMarka", "kulaklikMarka"];
  return required.some((key) => !record[key]) || (record.model !== "Şahsi" && String(record.seriNo || "").length < 6);
}

function roleAllowed(role) {
  return ["master", "local", "it", "admin"].includes(String(role || "").toLowerCase());
}

function canMaster() {
  return admin?.role === "master";
}

function canIT() {
  return ["master", "it", "admin"].includes(admin?.role || "");
}

async function audit(action, sicil, result = "success", detail = "") {
  const payload = {
    action,
    sicil: sicil || "",
    userRole: admin?.role || "",
    performedBy: admin?.sicil || "",
    timestamp: serverTimestamp(),
    result,
    detail
  };
  await Promise.allSettled([
    addDoc(collection(db, "logs"), payload),
    addDoc(collection(db, "activityLogs"), payload)
  ]);
}

async function login() {
  try {
    clearLegacyAdminSessions();
    if (await checkAdminApkUpdate({ silent: true })) return;
    await bootstrapMasterAdmin();
    const sicil = norm($("loginSicil").value);
    const pass = $("loginPass").value;
    const snap = await getDoc(doc(db, "admins", sicil));
    if (!snap.exists()) throw new Error("Bu uygulamaya erişim yetkiniz yok.");
    const data = snap.data();
    if (!data.active || !roleAllowed(data.role)) throw new Error("Bu uygulamaya erişim yetkiniz yok.");
    if (data.passwordHash !== await sha256(pass)) throw new Error("Şifre hatalı.");
    admin = { id: snap.id, ...data, sicil: data.sicil || snap.id };
    isAuthenticated = true;
    await rememberBiometricAdmin(admin.sicil).catch(() => {});
    await playAdminAccessPortal({
      title: "Admin Girişi Onaylandı",
      text: `${admin.sicil} için yönetim paneli açılıyor.`
    });
    await openApp();
  } catch (error) {
    msg("loginMsg", error.message, false);
  }
}

function bufferToBase64(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)));
}

function base64ToBuffer(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function biometricAvailable() {
  return window.isSecureContext && "PublicKeyCredential" in window && navigator.credentials;
}

async function rememberBiometricAdmin(sicil) {
  if (!biometricAvailable()) return;
  if (localStorage.getItem(BIOMETRIC_KEY)) return;
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const userId = crypto.getRandomValues(new Uint8Array(16));
  const credential = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: "32NET Admin" },
      user: { id: userId, name: sicil, displayName: sicil },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: "platform", userVerification: "required" },
      timeout: 60000,
      attestation: "none"
    }
  });
  if (credential?.rawId) {
    localStorage.setItem(BIOMETRIC_KEY, JSON.stringify({
      sicil,
      credentialId: bufferToBase64(credential.rawId),
      savedAt: Date.now()
    }));
  }
}

async function loginWithBiometric() {
  try {
    if (await checkAdminApkUpdate({ silent: true })) return;
    if (!biometricAvailable()) throw new Error("Bu cihazda parmak izi veya yüz tanıma aktif değil.");
    const saved = JSON.parse(localStorage.getItem(BIOMETRIC_KEY) || "{}");
    if (!saved.sicil || !saved.credentialId) {
      throw new Error("Biyometrik giriş için önce bir kez şifre ile giriş yapın.");
    }
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const result = await navigator.credentials.get({
      publicKey: {
        challenge,
        allowCredentials: [{ type: "public-key", id: base64ToBuffer(saved.credentialId) }],
        userVerification: "required",
        timeout: 60000
      }
    });
    if (!result) throw new Error("Biyometrik doğrulama başarısız.");
    const sicil = norm(saved.sicil);
    const snap = await getDoc(doc(db, "admins", sicil));
    if (!snap.exists()) throw new Error("Bu uygulamaya erişim yetkiniz yok.");
    const data = snap.data();
    if (!data.active || !roleAllowed(data.role)) throw new Error("Bu uygulamaya erişim yetkiniz yok.");
    admin = { id: snap.id, ...data, sicil: data.sicil || snap.id };
    isAuthenticated = true;
    await playAdminAccessPortal({
      title: "Biyometrik Onaylandı",
      text: `${admin.sicil} için yönetim paneli açılıyor.`
    });
    await openApp();
  } catch (error) {
    msg("loginMsg", error.message || "Biyometrik doğrulama başarısız.", false);
  }
}

async function openApp() {
  if (await checkAdminApkUpdate({ silent: true })) {
    isAuthenticated = false;
    admin = null;
    $("appShell").classList.add("hidden");
    $("loginScreen").classList.remove("hidden");
    return;
  }
  if (!isAuthenticated || !admin) {
    isAuthenticated = false;
    admin = null;
    $("appShell").classList.add("hidden");
    $("loginScreen").classList.remove("hidden");
    return;
  }
  $("loginScreen").classList.add("hidden");
  $("appShell").classList.remove("hidden");
  $("adminSicilText").textContent = admin.sicil;
  $("adminRoleText").textContent = `${admin.role || "admin"} yetkisi`;
  await loadAll();
  startRealtime();
}

function logout() {
  clearLegacyAdminSessions();
  admin = null;
  isAuthenticated = false;
  stopRealtime();
  $("appShell").classList.add("hidden");
  $("loginScreen").classList.remove("hidden");
  $("loginPass").value = "";
  $("loginSicil").value = "";
}

async function loadAll() {
  const [personnelSnap, recordSnap, inventoryRecordSnap, nativeInventorySnap, archiveSnap, approvalSnap, emailSnap, configSnap] = await Promise.all([
    getDocs(collection(db, "personeller")),
    getDocs(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc"))),
    getDocs(query(collection(db, "inventory_records"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] })),
    getDocs(collection(db, "inventory")).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "personelArsiv"), orderBy("archivedAt", "desc"))).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "approvalRequests"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "email_queue"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] })),
    getDoc(doc(db, "settings", "appConfig")).catch(() => null)
  ]);
  personnel = personnelSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  archivedPersonnel = archiveSnap.docs.map((item) => ({ id: item.id, ...item.data() }));
  inventoryRecords = inventoryRecordSnap.docs.map((item) => ({
    ...item.data(),
    id: item.id,
    sourceCollection: "inventory_records",
    sourceDocId: item.id
  }));
  legacyInventoryRows = recordSnap.docs.map((item) => ({
    ...item.data(),
    id: item.id,
    sourceCollection: "envanterKayitlari",
    sourceDocId: item.id
  }));
  nativeInventoryRows = nativeInventorySnap.docs.map((item) => ({
    ...item.data(),
    id: item.id,
    sourceCollection: "inventory",
    sourceDocId: item.id
  }));
  records = mergeInventorySources([...legacyInventoryRows, ...nativeInventoryRows], inventoryRecords);
  approvals = approvalSnap.docs.map((item) => ({ id: item.id, ...item.data() })).filter((item) => item.status === "pending").slice(0, 80);
  emails = emailSnap.docs.map((item) => ({ id: item.id, ...item.data() })).slice(0, 20);
  config = configSnap?.exists?.() ? configSnap.data() : {};
  mergeData();
  render();
}

function mergeInventorySources(legacyRows = [], inventoryRows = []) {
  const map = new Map();
  [...inventoryRows, ...legacyRows].forEach((row) => {
    const key = norm(row.sicil || row.legacyRecordId || row.id);
    if (!key || map.has(key)) return;
    map.set(key, row);
  });
  return [...map.values()].sort((a, b) => {
    const ad = a.createdAt?.toDate ? a.createdAt.toDate().getTime() : new Date(a.createdAt || 0).getTime();
    const bd = b.createdAt?.toDate ? b.createdAt.toDate().getTime() : new Date(b.createdAt || 0).getTime();
    return bd - ad;
  });
}

function stopRealtime() {
  unsubscribers.forEach((unsubscribe) => {
    try { unsubscribe(); } catch {}
  });
  unsubscribers = [];
}

function startRealtime() {
  stopRealtime();
  const rerender = () => {
    mergeData();
    render();
  };
  unsubscribers = [
    onSnapshot(collection(db, "personeller"), (snap) => {
      personnel = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      rerender();
    }),
    onSnapshot(query(collection(db, "personelArsiv"), orderBy("archivedAt", "desc")), (snap) => {
      archivedPersonnel = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      rerender();
    }, () => {}),
    onSnapshot(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc")), (snap) => {
      legacyInventoryRows = snap.docs.map((item) => ({
        ...item.data(),
        id: item.id,
        sourceCollection: "envanterKayitlari",
        sourceDocId: item.id
      }));
      records = mergeInventorySources([...legacyInventoryRows, ...nativeInventoryRows], inventoryRecords);
      rerender();
    }),
    onSnapshot(query(collection(db, "inventory_records"), orderBy("createdAt", "desc")), (snap) => {
      inventoryRecords = snap.docs.map((item) => ({
        ...item.data(),
        id: item.id,
        sourceCollection: "inventory_records",
        sourceDocId: item.id
      }));
      records = mergeInventorySources([...legacyInventoryRows, ...nativeInventoryRows], inventoryRecords);
      rerender();
    }, () => {}),
    onSnapshot(collection(db, "inventory"), (snap) => {
      nativeInventoryRows = snap.docs.map((item) => ({
        ...item.data(),
        id: item.id,
        sourceCollection: "inventory",
        sourceDocId: item.id
      }));
      records = mergeInventorySources([...legacyInventoryRows, ...nativeInventoryRows], inventoryRecords);
      rerender();
    }, () => {}),
    onSnapshot(query(collection(db, "approvalRequests"), orderBy("createdAt", "desc")), (snap) => {
      approvals = snap.docs.map((item) => ({ id: item.id, ...item.data() })).filter((item) => item.status === "pending").slice(0, 80);
      rerender();
    }, () => {}),
    onSnapshot(query(collection(db, "email_queue"), orderBy("createdAt", "desc")), (snap) => {
      emails = snap.docs.map((item) => ({ id: item.id, ...item.data() })).slice(0, 20);
      rerender();
    }, () => {}),
    onSnapshot(doc(db, "settings", "appConfig"), (snap) => {
      config = snap.exists() ? snap.data() : {};
      rerender();
    }, () => {})
  ];
}

function mergeData() {
  const latest = new Map();
  records.forEach((record) => {
    const sicil = norm(record.sicil || record.id);
    if (!latest.has(sicil)) latest.set(sicil, record);
  });
  merged = personnel.map((person) => {
    const record = latest.get(norm(person.sicil || person.id));
    return {
      ...person,
      record,
      status: !record ? "Doldurmadı" : isIncomplete(record) ? "Eksik/Yarım" : "Doldurdu"
    };
  });
}

function showView(name) {
  const view = views[name] || views.dashboard;
  document.querySelectorAll(".view").forEach((node) => node.classList.remove("active"));
  $(view[0])?.classList.add("active");
  $("viewTitle").textContent = view[1];
  $("viewSubtitle").textContent = view[2];
  document.querySelectorAll("[data-nav]").forEach((button) => button.classList.toggle("active", button.dataset.nav === name));
}

function render() {
  $("stTotal").textContent = merged.length;
  $("stDone").textContent = merged.filter((row) => row.status === "Doldurdu").length;
  $("stPending").textContent = merged.filter((row) => row.status !== "Doldurdu").length;
  $("stApprovals").textContent = approvals.length;
  renderRecent();
  renderPersonnel();
  renderInventory();
  renderApprovals();
  renderReports();
  renderSettings();
}

function renderRecent() {
  const rows = records.slice(0, 5);
  $("recentRecords").innerHTML = rows.length ? rows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || ""} - ${row.isim || ""}</b><small>${row.proje || ""} • ${row.pcHostname || "Hostname yok"}</small></div>${badge("Tamamlandı", "green")}</div>
      <div class="item-meta">${badge(row.model || "Cihaz", "blue")}${badge(fmt(row.createdAt), "gray")}</div>
    </article>
  `).join("") : `<div class="empty">Henüz envanter kaydı yok.</div>`;
}

function personnelRows() {
  const q = clean($("personnelSearch").value).toLocaleUpperCase("tr-TR");
  return merged.filter((row) => !q || [row.sicil, nameOf(row), row.proje, row.lokasyon, row.tl].join(" ").toLocaleUpperCase("tr-TR").includes(q)).slice(0, 80);
}

function renderPersonnel() {
  const rows = personnelRows();
  $("personnelList").innerHTML = rows.length ? rows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || row.id} - ${nameOf(row)}</b><small>${row.proje || ""} • ${row.lokasyon || ""}</small></div>${statusBadge(row)}</div>
      <div class="item-meta">${badge(row.tl || "TL yok", "blue")}${(row.aktif === false || row.active === false) ? badge("Pasif", "red") : badge("Aktif", "green")}</div>
      <div class="actions">
        <button class="secondary" data-edit-person="${row.sicil || row.id}">Düzenle</button>
        <button class="danger" data-archive-person="${row.sicil || row.id}">Pasifleştir</button>
      </div>
    </article>
  `).join("") : `<div class="empty">Personel bulunamadı.</div>`;
}

function inventoryRows() {
  const q = clean($("inventorySearch").value).toLocaleUpperCase("tr-TR");
  return records.filter((row) => !q || [row.sicil, row.isim, row.proje, row.pcHostname, row.model, row.seriNo, row.kulaklikSeri].join(" ").toLocaleUpperCase("tr-TR").includes(q)).slice(0, 100);
}

function renderInventory() {
  const rows = inventoryRows();
  $("inventoryList").innerHTML = rows.length ? rows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || ""} - ${row.isim || ""}</b><small>${row.pcHostname || "Hostname yok"} • ${row.model || ""}</small></div>${isIncomplete(row) ? badge("Eksik", "red") : badge("Tam", "green")}</div>
      <div class="item-meta">${badge(row.seriNo || "Seri yok", "gray")}${badge(row.kulaklikMarka || "Kulaklık", "blue")}${badge(fmt(row.createdAt), "gray")}</div>
      <div class="actions">
        <button class="secondary" data-edit-inventory="${row.id}">Düzenle</button>
        <button class="danger" data-archive-inventory="${row.id}">Arşivle</button>
      </div>
    </article>
  `).join("") : `<div class="empty">Envanter kaydı bulunamadı.</div>`;
}

renderInventory = function renderInventoryFinal() {
  const rows = inventoryRows();
  $("inventoryList").innerHTML = rows.length ? rows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || ""} - ${row.isim || ""}</b><small>${row.pcHostname || "Hostname yok"} - ${row.model || ""}</small></div>${isIncomplete(row) ? badge("Eksik", "red") : badge("Tam", "green")}</div>
      <div class="item-meta">${badge(row.seriNo || "Seri yok", "gray")}${badge(row.kulaklikMarka || "Kulaklik", "blue")}${badge(fmt(row.createdAt), "gray")}</div>
      <div class="actions">
        <button class="secondary" data-edit-inventory="${row.id}">Duzenle</button>
        <button class="secondary" data-archive-inventory="${row.id}">Arsivle</button>
        <button class="danger" data-delete-inventory="${row.id}">Sil</button>
      </div>
    </article>
  `).join("") : `<div class="empty">Envanter kaydi bulunamadi.</div>`;
};

function renderApprovals() {
  $("approvalList").innerHTML = approvals.length ? approvals.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || ""}</b><small>${row.type || "approval"} • ${fmt(row.createdAt)}</small></div>${badge("Bekliyor", "orange")}</div>
      <p class="muted">${row.reason || row.note || "Açıklama yok"}</p>
      <div class="field"><label>Açıklama</label><input data-note-for="${row.id}" placeholder="Onay/red açıklaması"></div>
      <div class="actions"><button class="primary" data-approve="${row.id}">Onayla</button><button class="danger" data-reject="${row.id}">Reddet</button></div>
    </article>
  `).join("") : `<div class="empty">Bekleyen onay yok.</div>`;
}

function groupRows(rows, key) {
  const map = new Map();
  rows.forEach((row) => {
    const name = row[key] || "Boş";
    if (!map.has(name)) map.set(name, { name, total: 0, done: 0 });
    const item = map.get(name);
    item.total += 1;
    if (row.status === "Doldurdu") item.done += 1;
  });
  return [...map.values()].sort((a, b) => b.total - a.total);
}

function reportList(rows) {
  return rows.map((row) => {
    const rate = row.total ? Math.round((row.done / row.total) * 100) : 0;
    return `<article class="item"><div class="item-head"><div><b>${row.name}</b><small>${row.done}/${row.total} tamamlandı</small></div>${badge(`%${rate}`, rate >= 80 ? "green" : "orange")}</div></article>`;
  }).join("") || `<div class="empty">Rapor verisi yok.</div>`;
}

function renderReports() {
  $("projectReport").innerHTML = reportList(groupRows(merged, "proje"));
  $("locationReport").innerHTML = reportList(groupRows(merged, "lokasyon"));
}

function renderSettings() {
  $("telegramEnabled").checked = !!config.telegramNotificationsEnabled;
  $("telegramSuccess").checked = !!(config.telegramNotifyOnInventorySubmitSuccess || config.telegramNotifyOnInventorySubmit);
  $("telegramError").checked = !!config.telegramNotifyOnInventorySubmitError;
  $("emailQueueList").innerHTML = emails.length ? emails.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${Array.isArray(row.to) ? row.to.join(", ") : row.to || ""}</b><small>${row.message?.subject || ""}</small></div>${badge(row.status || "pending", row.status === "sent" ? "green" : row.status === "failed" ? "red" : "orange")}</div>
      ${row.error ? `<small style="color:#b42318">${row.error}</small>` : ""}
    </article>
  `).join("") : `<div class="empty">Mail kuyruğu boş.</div>`;
}

function openModal(title, html) {
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = html;
  $("modal").classList.remove("hidden");
}

function closeModal() {
  $("modal").classList.add("hidden");
  $("modalBody").innerHTML = "";
}

function openPersonnelForm(sicil = "") {
  const row = merged.find((item) => norm(item.sicil || item.id) === norm(sicil)) || {};
  openModal(sicil ? "Personel Düzenle" : "Personel Ekle", `
    <div class="grid two">
      <div class="field"><label>Sicil</label><input id="pSicil" value="${row.sicil || row.id || ""}"></div>
      <div class="field"><label>İsim Soyisim</label><input id="pName" value="${nameOf(row)}"></div>
      <div class="field"><label>Proje</label><input id="pProject" value="${row.proje || ""}"></div>
      <div class="field"><label>Lokasyon</label><input id="pLocation" value="${row.lokasyon || ""}"></div>
      <div class="field"><label>TL</label><input id="pTl" value="${row.tl || ""}"></div>
      <div class="field"><label>Ekip</label><input id="pTeam" value="${row.ekip || ""}"></div>
    </div>
    <button id="savePersonBtn" class="primary" style="width:100%">Kaydet</button>
  `);
  $("savePersonBtn").onclick = savePerson;
}

async function savePerson() {
  const sicil = norm($("pSicil").value);
  if (!sicil || !clean($("pName").value)) return alert("Sicil ve isim zorunlu.");
  const ref = doc(db, "personeller", sicil);
  const oldSnap = await getDoc(ref);
  const payload = {
    sicil,
    isim: clean($("pName").value),
    isimSoyisim: clean($("pName").value),
    adSoyad: clean($("pName").value),
    proje: clean($("pProject").value),
    lokasyon: clean($("pLocation").value),
    tl: clean($("pTl").value),
    ekip: clean($("pTeam").value),
    aktif: true,
    active: true,
    status: "active",
    appAccess: true,
    inventorySubmitted: oldSnap.exists() ? oldSnap.data().inventorySubmitted || false : false,
    updatedBy: admin.sicil,
    updatedAt: serverTimestamp()
  };
  if (!oldSnap.exists()) payload.createdAt = serverTimestamp();
  await setDoc(ref, payload, { merge: true });
  await audit(oldSnap.exists() ? "mobile_personnel_update" : "mobile_personnel_create", sicil);
  closeModal();
  await loadAll();
}

async function archivePersonLegacy(sicil) {
  if (!confirm(`${sicil} pasif yapılsın mı? Veri silinmez.`)) return;
  await updateDoc(doc(db, "personeller", norm(sicil)), {
    aktif: false,
    active: false,
    status: "archived",
    appAccess: false,
    archivedBy: admin.sicil,
    archivedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  });
  await audit("mobile_personnel_archive", sicil);
  await loadAll();
}

function inventoryRecordById(id) {
  const key = String(id || "");
  return records.find((item) => String(item.id || item.sourceDocId || "") === key)
    || inventoryRecords.find((item) => String(item.id || item.sourceDocId || "") === key)
    || null;
}

function inventoryCollectionFor(row) {
  if (row?.sourceCollection) return row.sourceCollection;
  if (inventoryRecords.some((item) => String(item.id) === String(row?.id))) return "inventory_records";
  return "envanterKayitlari";
}

function inventoryDocRef(id) {
  const row = inventoryRecordById(id);
  const collectionName = inventoryCollectionFor(row);
  return doc(db, collectionName, row?.sourceDocId || row?.id || id);
}

async function deleteMirroredInventoryRecords(sicil, currentId = "") {
  const normalized = norm(sicil);
  if (!normalized) return [];
  const snapshots = await Promise.allSettled([
    getDocs(query(collection(db, "inventory_records"), where("legacyRecordId", "==", normalized))),
    getDocs(query(collection(db, "inventory_records"), where("sicil", "==", normalized)))
  ]);
  const refs = new Map();
  snapshots.forEach((result) => {
    if (result.status !== "fulfilled") return;
    result.value.docs.forEach((item) => {
      if (item.id === currentId) return;
      refs.set(item.ref.path, item.ref);
    });
  });
  await Promise.all([...refs.values()].map((ref) => deleteDoc(ref)));
  return [...refs.keys()];
}

function openInventoryForm(id) {
  const row = records.find((item) => item.id === id) || {};
  openModal("Envanter Düzenle", `
    <div class="grid two">
      <div class="field"><label>Sicil</label><input id="iSicil" value="${row.sicil || row.id || ""}" disabled></div>
      <div class="field"><label>İsim</label><input id="iName" value="${row.isim || ""}"></div>
      <div class="field"><label>Telefon</label><input id="iPhone" value="${row.telefonNo || row.telefon || ""}"></div>
      <div class="field"><label>Hostname</label><input id="iHost" value="${row.pcHostname || ""}"></div>
      <div class="field"><label>Model</label><input id="iModel" value="${row.model || ""}"></div>
      <div class="field"><label>Seri No</label><input id="iSerial" value="${row.seriNo || ""}"></div>
      <div class="field"><label>Kulaklık</label><input id="iHeadset" value="${row.kulaklikMarka || ""}"></div>
      <div class="field"><label>Kulaklık Seri</label><input id="iHeadsetSerial" value="${row.kulaklikSeri || ""}"></div>
    </div>
    <div class="field"><label>Düzeltme Açıklaması</label><textarea id="iNote" placeholder="Zorunlu açıklama"></textarea></div>
    <button id="saveInventoryBtn" class="primary" style="width:100%">Kaydet</button>
  `);
  $("saveInventoryBtn").onclick = () => saveInventory(id);
}

async function saveInventory(id) {
  if (!canIT()) return alert("Bu işlem için IT veya Master yetkisi gerekir.");
  const note = clean($("iNote").value);
  if (!note) return alert("Düzeltme açıklaması zorunlu.");
  const payload = {
    isim: clean($("iName").value),
    telefonNo: clean($("iPhone").value),
    telefon: clean($("iPhone").value),
    pcHostname: clean($("iHost").value).toLocaleUpperCase("tr-TR").replace(/\s+/g, ""),
    model: clean($("iModel").value),
    seriNo: clean($("iSerial").value),
    kulaklikMarka: clean($("iHeadset").value),
    kulaklikSeri: clean($("iHeadsetSerial").value),
    updateNote: note,
    updatedBy: admin.sicil,
    updatedAt: serverTimestamp()
  };
  await updateDoc(inventoryDocRef(id), payload);
  await audit("mobile_inventory_update", id, "success", note);
  closeModal();
  await loadAll();
}

async function archiveInventory(id) {
  if (!canMaster()) return alert("Arşivleme sadece Master Admin tarafından yapılabilir.");
  if (!confirm("Envanter kaydı arşivlensin mi?")) return;
  const ref = inventoryDocRef(id);
  const snap = await getDoc(ref);
  if (!snap.exists()) return;
  const data = snap.data();
  await setDoc(doc(db, "envanterArsiv", `${id}_${Date.now()}`), {
    ...data,
    originalId: id,
    sourceCollection: inventoryCollectionFor(inventoryRecordById(id)),
    archivedBy: admin.sicil,
    archivedAt: serverTimestamp()
  });
  await deleteDoc(ref);
  if (inventoryCollectionFor(inventoryRecordById(id)) === "envanterKayitlari") {
    await deleteMirroredInventoryRecords(data.sicil || id, id);
  }
  await setDoc(doc(db, "personeller", data.sicil || id), {
    inventorySubmitted: false,
    appAccess: true,
    secondLoginRequiresApproval: false,
    masterApprovalStatus: "none",
    updatedAt: serverTimestamp()
  }, { merge: true }).catch(() => {});
  await audit("mobile_inventory_archive", id);
  await loadAll();
}

async function deleteInventory(id) {
  if (!canMaster()) return alert("Silme islemi sadece Master Admin tarafindan yapilabilir.");
  if (!confirm("Kalici Sil\n\nBu envanter kaydini kalici olarak silmek istiyor musunuz?")) return;
  const row = inventoryRecordById(id);
  const ref = inventoryDocRef(id);
  try {
    await deleteDoc(ref);
    const deletedMirrors = inventoryCollectionFor(row) === "envanterKayitlari"
      ? await deleteMirroredInventoryRecords(row?.sicil || id, row?.sourceDocId || row?.id || id)
      : [];
    await Promise.allSettled([
      addDoc(collection(db, "logs"), {
        action: "DELETE_INVENTORY",
        inventoryId: id,
        deletedBy: admin?.sicil || "",
        deletedAt: new Date().toISOString(),
        sourceCollection: inventoryCollectionFor(row),
        deletedMirrors,
        sicil: row?.sicil || "",
        timestamp: serverTimestamp()
      }),
      addDoc(collection(db, "activityLogs"), {
        action: "DELETE_INVENTORY",
        inventoryId: id,
        deletedBy: admin?.sicil || "",
        deletedAt: new Date().toISOString(),
        sourceCollection: inventoryCollectionFor(row),
        deletedMirrors,
        sicil: row?.sicil || "",
        timestamp: serverTimestamp()
      })
    ]);
    alert("Envanter kaydi silindi.");
    await loadAll();
  } catch (error) {
    console.error("Envanter silinemedi:", error);
    alert("Envanter silinirken hata olustu.");
  }
}

async function decideApproval(id, approved) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  const item = approvals.find((row) => row.id === id);
  const note = clean(document.querySelector(`[data-note-for="${id}"]`)?.value);
  if (!note) return alert("Açıklama zorunlu.");
  await updateDoc(doc(db, "approvalRequests", id), {
    status: approved ? "approved" : "rejected",
    decisionNote: note,
    decidedBy: admin.sicil,
    decidedAt: serverTimestamp()
  });
  if (item?.type === "second_login") {
    await setDoc(doc(db, "personeller", item.sicil), {
      appAccess: approved,
      secondLoginRequiresApproval: !approved,
      masterApprovalStatus: approved ? "approved" : "rejected",
      updatedAt: serverTimestamp()
    }, { merge: true });
  }
  if (item?.type === "resignation") {
    await setDoc(doc(db, "personeller", item.sicil), approved ? {
      active: false,
      aktif: false,
      appAccess: false,
      status: "resigned",
      resignationApprovalStatus: "approved",
      resignationApprovedBy: admin.sicil,
      resignationApprovedAt: serverTimestamp()
    } : {
      active: true,
      aktif: true,
      appAccess: true,
      status: "active",
      resignationApprovalStatus: "rejected",
      resignationApprovedBy: admin.sicil,
      resignationApprovedAt: serverTimestamp()
    }, { merge: true });
  }
  await audit(`mobile_approval_${approved ? "approved" : "rejected"}`, item?.sicil || id, approved ? "approved" : "rejected", note);
  await loadAll();
}

async function saveTelegram() {
  const payload = {
    telegramNotificationsEnabled: $("telegramEnabled").checked,
    telegramNotifyOnInventorySubmitSuccess: $("telegramSuccess").checked,
    telegramNotifyOnInventorySubmit: $("telegramSuccess").checked,
    telegramNotifyOnInventorySubmitError: $("telegramError").checked,
    telegramBackendMode: true,
    whatsappNotificationsEnabled: false,
    whatsappProvider: "none",
    whatsappRecipientNumber: "",
    telegramUpdatedBy: admin.sicil,
    telegramUpdatedAt: serverTimestamp()
  };
  await setDoc(doc(db, "settings", "appConfig"), payload, { merge: true });
  await audit("mobile_telegram_settings_update", "settings/appConfig");
  msg("settingsMsg", "Telegram ayarları kaydedildi.");
  await loadAll();
}

async function testTelegram() {
  await saveTelegram();
  const id = `telegram_test_mobile_${Date.now()}`;
  await setDoc(doc(db, "telegram_queue", id), {
    eventId: id,
    type: "telegram_test",
    action: "telegram_test",
    platform: "Android Admin APK",
    text: "32NET Admin APK test bildirimi başarıyla kuyruğa alındı.",
    status: "pending",
    source: "admin_mobile",
    createdBy: admin.sicil,
    createdAt: serverTimestamp()
  });
  msg("settingsMsg", "Test Telegram bildirimi kuyruğa eklendi.");
}

async function testMail() {
  const recipient = config.reportRecipientEmail || "mehmetunver32@gmail.com";
  await setDoc(doc(db, "email_queue", `test_mail_mobile_${Date.now()}`), {
    to: [recipient],
    message: {
      subject: "32NET Admin APK Test Maili",
      text: "Bu mail 32NET Admin APK üzerinden kuyruğa eklenmiştir.",
      html: "<p>Bu mail 32NET Admin APK üzerinden kuyruğa eklenmiştir.</p>"
    },
    status: "pending",
    createdBy: admin.sicil,
    createdAt: serverTimestamp()
  });
  msg("settingsMsg", "Test mail kuyruğa eklendi, gönderim servisi bekleniyor.");
  await loadAll();
}

function exportCsv(type) {
  const rows = type === "done" ? merged.filter((row) => row.status === "Doldurdu") : merged.filter((row) => row.status !== "Doldurdu");
  const csv = ["sicil;isim;proje;lokasyon;tl;durum"].concat(rows.map((row) => [row.sicil, nameOf(row), row.proje, row.lokasyon, row.tl, row.status].map((value) => `"${String(value || "").replaceAll('"', '""')}"`).join(";"))).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `32net_${type === "done" ? "dolduranlar" : "bekleyenler"}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function activeValue(row) {
  return !(row?.aktif === false || row?.active === false || ["archived", "resigned", "istifa"].includes(String(row?.status || "").toLowerCase()));
}

function passiveReasonPrompt(defaultReason = "Diğer") {
  const reason = prompt("Pasif sebebi seçin/yazın: İstifa, İşten çıkarılma, Proje değişikliği, Diğer", defaultReason);
  return clean(reason || "");
}

async function callAdminWorker(payload) {
  const endpoint = config?.workerEndpoint || config?.personnelWorkerEndpoint || DEFAULT_WORKER_ENDPOINT;
  if (!endpoint) return;
  await fetch(endpoint, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
}

function triggerAdminWorker(payload, onErrorAction = "mobile_admin_worker_failed") {
  callAdminWorker(payload).catch((error) => {
    audit(onErrorAction, payload?.personnelId || payload?.sicil || "", "failed", error.message);
  });
}

async function queuePassivePdfIfNeeded(sicil, person, reason) {
  if (!isResignationReason(reason)) return;
  const eventId = `offboarding_pdf_${sicil}_${Date.now()}`;
  triggerAdminWorker({
    action: "setPersonnelPassive",
    personnelId: sicil,
    reason,
    admin_id: admin?.sicil || "",
    eventId
  }, "mobile_offboarding_endpoint_failed");
  await setDoc(doc(db, "offboarding_queue", eventId), {
    eventId,
    type: "personnel_passive_resignation",
    sicil,
    reason,
    status: "backend_triggered",
    requestedBy: admin?.sicil || "",
    createdAt: serverTimestamp()
  }, { merge: true });
  if (false) await setDoc(doc(db, "telegram_queue", eventId), {
    eventId,
    type: "offboarding_pdf_requested",
    action: "offboarding_pdf_requested",
    sicil,
    text: `Personel istifa PDF talebi oluşturuldu.\nSicil: ${sicil}\nAd Soyad: ${nameOf(person)}\nİşlem: PDF oluşturma + mail/Telegram gönderimi`,
    status: "pending",
    createdBy: admin?.sicil || "",
    createdAt: serverTimestamp()
  }, { merge: true });
}

async function setPersonActiveState(sicil, active) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  const normalized = norm(sicil);
  const ref = doc(db, "personeller", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) return alert("Personel bulunamadı.");
  const person = { id: snap.id, ...snap.data() };
  const reason = active ? "" : passiveReasonPrompt("Diğer");
  if (!active && !reason) return;
  const payload = active ? {
    aktif: true,
    active: true,
    status: "active",
    appAccess: true,
    passiveReason: "",
    updatedBy: admin.sicil,
    updatedAt: serverTimestamp()
  } : {
    aktif: false,
    active: false,
    status: isResignationReason(reason) ? "resigned" : "passive",
    appAccess: false,
    passiveReason: reason,
    passiveAt: serverTimestamp(),
    offboardingProcessed: isResignationReason(reason) ? false : person.offboardingProcessed || false,
    updatedBy: admin.sicil,
    updatedAt: serverTimestamp()
  };
  await setDoc(ref, payload, { merge: true });
  await queuePassivePdfIfNeeded(normalized, person, reason);
  await audit(active ? "mobile_personnel_active" : "mobile_personnel_passive", normalized, "success", reason);
  await loadAll();
}

async function archivePerson(sicil) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  const normalized = norm(sicil);
  const ref = doc(db, "personeller", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) return alert("Personel bulunamadı.");
  const data = snap.data();
  const reason = passiveReasonPrompt("Diğer");
  if (!reason) return;
  await setDoc(doc(db, "personelArsiv", normalized), {
    ...data,
    sicil: normalized,
    originalId: normalized,
    archiveReason: reason,
    archivedBy: admin.sicil,
    archivedAt: serverTimestamp()
  }, { merge: true });
  await setDoc(ref, {
    aktif: false,
    active: false,
    status: isResignationReason(reason) ? "resigned" : "archived",
    appAccess: false,
    passiveReason: reason,
    passiveAt: serverTimestamp(),
    offboardingProcessed: isResignationReason(reason) ? false : data.offboardingProcessed || false,
    archivedBy: admin.sicil,
    archivedAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true });
  await queuePassivePdfIfNeeded(normalized, { id: normalized, ...data }, reason);
  await audit("mobile_personnel_archive", normalized, "success", reason);
  await loadAll();
}

async function hasInventoryForPerson(sicil) {
  const normalized = norm(sicil);
  const legacySnap = await getDoc(doc(db, "envanterKayitlari", normalized)).catch(() => null);
  if (legacySnap?.exists?.()) return true;
  const sharedSnap = await getDocs(query(collection(db, "inventory_records"), where("sicil", "==", normalized))).catch(() => null);
  if (sharedSnap && !sharedSnap.empty) return true;
  const legacyQuerySnap = await getDocs(query(collection(db, "envanterKayitlari"), where("sicil", "==", normalized))).catch(() => null);
  return Boolean(legacyQuerySnap && !legacyQuerySnap.empty);
}

async function deletePerson(sicil) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  const normalized = norm(sicil);
  if (!confirm("Bu personeli kalıcı olarak silmek istiyor musunuz?")) return;
  if (await hasInventoryForPerson(normalized)) {
    if (!confirm("Bu personele ait envanter kayıtları olabilir. Yine de silinsin mi?")) return;
  }
  await deleteDoc(doc(db, "personeller", normalized));
  await audit("mobile_personnel_delete", normalized);
  await loadAll();
}

async function restoreArchivedPerson(id) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  const snap = await getDoc(doc(db, "personelArsiv", id));
  if (!snap.exists()) return alert("Arşiv kaydı bulunamadı.");
  const data = snap.data();
  const sicil = norm(data.sicil || data.originalId || id);
  await setDoc(doc(db, "personeller", sicil), {
    ...data,
    sicil,
    aktif: true,
    active: true,
    status: "active",
    appAccess: true,
    restoredBy: admin.sicil,
    restoredAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true });
  await deleteDoc(doc(db, "personelArsiv", id));
  await audit("mobile_personnel_archive_restore", sicil);
  await loadAll();
}

async function deleteArchivedPerson(id) {
  if (!canMaster()) return alert("Bu işlem sadece Master Admin tarafından yapılabilir.");
  if (!confirm("Bu arşiv kaydını kalıcı olarak silmek istiyor musunuz?")) return;
  await deleteDoc(doc(db, "personelArsiv", id));
  await audit("mobile_personnel_archive_delete", id);
  await loadAll();
}

renderPersonnel = function renderPersonnelFinal() {
  const rows = personnelRows();
  $("personnelList").innerHTML = rows.length ? rows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || row.id} - ${nameOf(row)}</b><small>${row.proje || ""} • ${row.lokasyon || ""}</small></div>${statusBadge(row)}</div>
      <div class="item-meta">${badge(row.tl || "TL yok", "blue")}${activeValue(row) ? badge("Aktif", "green") : badge("Pasif", "red")}</div>
      <div class="actions">
        <button class="secondary" data-edit-person="${row.sicil || row.id}">Düzenle</button>
        ${activeValue(row) ? `<button class="secondary" data-passive-person="${row.sicil || row.id}">Pasif Yap</button>` : `<button class="secondary" data-active-person="${row.sicil || row.id}">Aktif Yap</button>`}
        <button class="secondary" data-archive-person="${row.sicil || row.id}">Arşivle</button>
        <button class="danger" data-delete-person="${row.sicil || row.id}">Sil</button>
      </div>
    </article>
  `).join("") : `<div class="empty">Personel bulunamadı.</div>`;
  ensurePersonnelArchiveBox();
  const q = clean($("personnelSearch").value).toLocaleUpperCase("tr-TR");
  const archiveRows = archivedPersonnel.filter((row) => !q || [row.sicil, nameOf(row), row.proje, row.lokasyon, row.tl, row.archiveReason].join(" ").toLocaleUpperCase("tr-TR").includes(q)).slice(0, 80);
  $("personnelArchiveList").innerHTML = archiveRows.length ? archiveRows.map((row) => `
    <article class="item">
      <div class="item-head"><div><b>${row.sicil || row.id} - ${nameOf(row)}</b><small>${row.archiveReason || row.passiveReason || "Arşiv"} • ${fmt(row.archivedAt)}</small></div>${badge("Arşiv", "gray")}</div>
      <div class="actions">
        <button class="secondary" data-restore-archive-person="${row.id}">Geri Al</button>
        <button class="danger" data-delete-archive-person="${row.id}">Sil</button>
      </div>
    </article>
  `).join("") : `<div class="empty">Arşiv kaydı yok.</div>`;
};

function ensurePersonnelArchiveBox() {
  if ($("personnelArchiveList")) return;
  const box = document.createElement("div");
  box.className = "card";
  box.innerHTML = `<h2>Personel Arşivi</h2><div id="personnelArchiveList" class="list"></div>`;
  $("personnelList")?.insertAdjacentElement("afterend", box);
}

document.addEventListener("click", (event) => {
  const target = event.target;
  const nav = target.closest("[data-nav]")?.dataset.nav;
  if (nav) showView(nav);
  const editPerson = target.dataset?.editPerson;
  const archivePersonId = target.dataset?.archivePerson;
  const editInventory = target.dataset?.editInventory;
  const archiveInventoryId = target.dataset?.archiveInventory;
  const deleteInventoryId = target.dataset?.deleteInventory;
  const activePerson = target.dataset?.activePerson;
  const passivePerson = target.dataset?.passivePerson;
  const deletePersonId = target.dataset?.deletePerson;
  const restoreArchivePersonId = target.dataset?.restoreArchivePerson;
  const deleteArchivePersonId = target.dataset?.deleteArchivePerson;
  const approve = target.dataset?.approve;
  const reject = target.dataset?.reject;
  if (editPerson) openPersonnelForm(editPerson);
  if (archivePersonId) archivePerson(archivePersonId);
  if (activePerson) setPersonActiveState(activePerson, true);
  if (passivePerson) setPersonActiveState(passivePerson, false);
  if (deletePersonId) deletePerson(deletePersonId);
  if (restoreArchivePersonId) restoreArchivedPerson(restoreArchivePersonId);
  if (deleteArchivePersonId) deleteArchivedPerson(deleteArchivePersonId);
  if (editInventory) openInventoryForm(editInventory);
  if (archiveInventoryId) archiveInventory(archiveInventoryId);
  if (deleteInventoryId) deleteInventory(deleteInventoryId);
  if (approve) decideApproval(approve, true);
  if (reject) decideApproval(reject, false);
});

$("loginBtn").addEventListener("click", login);
$("biometricLoginBtn")?.addEventListener("click", loginWithBiometric);
$("loginSicil").addEventListener("input", (event) => {
  event.target.value = norm(event.target.value);
});
$("loginPass").addEventListener("keydown", (event) => { if (event.key === "Enter") login(); });
$("logoutBtn").addEventListener("click", logout);
$("refreshBtn").addEventListener("click", loadAll);
$("addPersonnelBtn").addEventListener("click", () => openPersonnelForm());
$("personnelSearch").addEventListener("input", (event) => {
  event.target.value = String(event.target.value || "").trimStart().toLocaleUpperCase("tr-TR");
  renderPersonnel();
});
$("inventorySearch").addEventListener("input", (event) => {
  event.target.value = String(event.target.value || "").trimStart().toLocaleUpperCase("tr-TR");
  renderInventory();
});
$("modalClose").addEventListener("click", closeModal);
$("modal").addEventListener("click", (event) => { if (event.target.id === "modal") closeModal(); });
$("saveTelegramBtn").addEventListener("click", saveTelegram);
$("testTelegramBtn").addEventListener("click", testTelegram);
$("testMailBtn").addEventListener("click", testMail);
$("refreshMailBtn").addEventListener("click", loadAll);
$("exportDoneBtn").addEventListener("click", () => exportCsv("done"));
$("exportPendingBtn").addEventListener("click", () => exportCsv("pending"));

window.__ADMIN_MOBILE_VERSION__ = VERSION;
window.__ADMIN_APK_VERSION__ = ADMIN_APK_VERSION;
clearLegacyAdminSessions();
checkAdminApkUpdate().catch((error) => console.warn("Admin APK guncelleme kontrolu baslatilamadi", error));
$("loginScreen").classList.remove("hidden");
$("appShell").classList.add("hidden");
$("loginSicil").value = "";
$("loginPass").value = "";
