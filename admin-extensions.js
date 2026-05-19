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
  serverTimestamp,
  onSnapshot,
  normalizeSicil
  ,sha256
} from "./firebase.js?v=20260516-13";

let addonAdmin = null;
let approvalRows = [];
let inventoryManageRows = [];
let inventoryPollTimer = null;
let accessCodeRows = [];
let generatedCodeRows = [];
let dashboardRows = { personnel: [], records: [], approvals: [], logs: [], config: null };
let whatsappQueueRows = [];
let emailQueueRows = [];
let archivedPersonnelRows = [];
let personnelRealtimeUnsub = null;
let personnelArchiveUnsub = null;
let inventoryRealtimeUnsub = null;
let inventoryRecordsRealtimeUnsub = null;
let nativeInventoryRealtimeUnsub = null;
let realtimeReloadTimer = null;

const $ = (id) => document.getElementById(id);
const canMaster = () => addonAdmin?.role === "master";
const canLocal = () => ["master", "local"].includes(addonAdmin?.role || "");
const canIT = () => ["master", "it"].includes(addonAdmin?.role || "");
const normalizeHostname = (value) => String(value || "").trim().toLocaleUpperCase("tr-TR").replace(/\s+/g, "");
const ADMIN_EXT_VERSION = "20260517-3";
const PERSONEL_JS_VERSION = "20260516-16";
const SERVICE_WORKER_VERSION = "32net-envanter-v20260517-4";
const DEFAULT_WORKER_ENDPOINT = "https://script.google.com/macros/s/AKfycbxTlk_wP_selAcB0uyG46SEz_WVU8EnZRqqOHmo89iN312Nh0FZOkWiL0SMC_00AnT8Ug/exec";

function rowLocation(row) {
  return row?.lokasyon || row?.il || "";
}

function inAddonScope(row) {
  if (canMaster()) return true;
  const locations = addonAdmin?.allowedLocations || [];
  const projects = addonAdmin?.allowedProjects || [];
  return (!locations.length || locations.includes(rowLocation(row)))
    && (!projects.length || projects.includes(row?.proje || ""));
}

function normalizeText(value) {
  return String(value || "")
    .trim()
    .toLocaleUpperCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function hostnameRule(hostname) {
  const value = normalizeHostname(hostname);
  const rules = [
    { prefix: "V32-TTM", label: "Isparta Mobil", project: "MOBIL", location: "ISPARTA" },
    { prefix: "V32-TTE", label: "Isparta TTNET", project: "TTNET", location: "ISPARTA" },
    { prefix: "V15-TTE", label: "Burdur TTNET", project: "TTNET", location: "BURDUR" },
    { prefix: "V09-TTM", label: "Aydın Mobil", project: "MOBIL", location: "AYDIN" },
    { prefix: "V09-NSN", label: "Aydın Nesine", project: "NESINE", location: "AYDIN" },
    { prefix: "FORD", label: "Ford", project: "FORD", location: "" },
    { prefix: "SPORTIVE", label: "Sportive", project: "SPORTIVE", location: "" }
  ];
  return rules.find((rule) => value.startsWith(rule.prefix)) || null;
}

function hostnameIssue(row, counts = new Map()) {
  const hostname = normalizeHostname(row.pcHostname);
  if (!hostname) return "Boş hostname";
  const rule = hostnameRule(hostname);
  if (!rule) return "Hatalı prefix";
  const project = normalizeText(row.proje || "");
  const location = normalizeText(row.lokasyon || row.il || "");
  const projectOk = rule.project === "MOBIL" ? project.includes("MOBIL") : project.includes(normalizeText(rule.project));
  const locationOk = !rule.location || location.includes(normalizeText(rule.location));
  if (!projectOk || !locationOk) return `Proje eşleşmiyor (${rule.label})`;
  if ((counts.get(hostname) || 0) > 1) return "Tekrarlayan hostname";
  return "";
}

function renderSimpleTable(tableId, headers, rows, rowFn) {
  const table = $(tableId);
  if (!table) return;
  table.innerHTML = `<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>`
    + rows.map((row) => `<tr>${rowFn(row).map((cell) => `<td>${cell ?? ""}</td>`).join("")}</tr>`).join("");
}

function downloadCsv(filename, headers, rows, rowFn) {
  const csv = [headers.join(";")]
    .concat(rows.map((row) => rowFn(row).map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`).join(";")))
    .join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function injectStyles() {
  if ($("adminExtensionStyles")) return;
  const style = document.createElement("style");
  style.id = "adminExtensionStyles";
  style.textContent = `
    .approval-form{display:grid;grid-template-columns:180px 1fr auto;gap:10px;align-items:end;margin:14px 0}
    .approval-actions{display:flex;gap:8px;flex-wrap:wrap}
    .tinyAction{border:0;border-radius:8px;padding:8px 10px;font-weight:900;cursor:pointer;background:#155eef;color:#fff}
    .tinyAction.danger{background:#f04438}.tinyAction.gray{background:#475467}
    .approval-note{width:260px;max-width:100%}
    .inventory-editor{display:grid;grid-template-columns:repeat(4,minmax(160px,1fr));gap:10px;margin:12px 0}
    .inventory-editor textarea{width:100%;min-height:42px;border:1px solid #cbd5e1;border-radius:11px;padding:10px 13px;font:inherit}
    .inventory-editor-actions{display:flex;gap:10px;align-items:end;flex-wrap:wrap}
    .inventory-manage-box{margin:0 0 18px 0;padding:16px}
    .inventory-manage-box h3{margin:0 0 8px;color:#061832}
    .code-output{margin-top:12px;background:#061832;color:#e8f4ff;border-radius:12px;padding:12px;max-height:220px;overflow:auto}
    .code-output code{display:block;padding:3px 0;color:#fff}
    .addon-dashboard{display:grid;grid-template-columns:repeat(4,minmax(150px,1fr));gap:12px;margin:0 0 18px}
    .addon-card{border-radius:14px;padding:14px;background:linear-gradient(180deg,rgba(255,255,255,.96),rgba(232,244,255,.9));box-shadow:0 16px 36px rgba(2,12,27,.16);border:1px solid rgba(255,255,255,.74)}
    .addon-card b{display:block;color:#061832;font-size:13px}.addon-card span{display:block;margin-top:8px;font-size:26px;font-weight:900;color:#155eef}
    .home-insight-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(280px,.65fr);gap:18px;margin:0 0 18px}
    .home-panel{padding:18px;border-radius:18px;background:rgba(239,247,255,.92);color:#061832;border:1px solid rgba(255,255,255,.72);box-shadow:0 18px 42px rgba(2,12,27,.18);backdrop-filter:blur(14px)}
    .home-panel h3{margin:0 0 12px;color:#061832}
    .today-list{display:grid;gap:10px}
    .today-item{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center;padding:10px 12px;border-radius:12px;background:rgba(255,255,255,.72);border:1px solid rgba(203,213,225,.75)}
    .today-item b{display:block;color:#061832}.today-item span{display:block;color:#475467;font-size:12px;margin-top:3px}.today-item small{color:#155eef;font-weight:900;white-space:nowrap}
    .quick-actions{display:grid;grid-template-columns:1fr 1fr;gap:10px}
    .quick-actions button{border:0;border-radius:12px;padding:12px 10px;background:linear-gradient(135deg,#072b66,#1769ff);color:#fff;font-weight:900;cursor:pointer;box-shadow:0 12px 26px rgba(23,105,255,.20)}
    .quick-actions button.gray{background:linear-gradient(135deg,#334155,#64748b)}
    .quick-actions button.green{background:linear-gradient(135deg,#067647,#12b76a)}
    .addon-actions{display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
    .telegram-settings-panel{display:block;margin:18px 0 0;padding:16px;border-top:1px solid rgba(7,29,58,.14);background:rgba(255,255,255,.62);border-radius:12px}
    .sidebar{overflow-y:auto}
    .sideBox{position:static;margin-top:18px}
    @media(max-width:900px){.home-insight-grid{grid-template-columns:1fr}.quick-actions{grid-template-columns:1fr}}
    @media(max-width:760px){.approval-form{grid-template-columns:1fr}.approval-actions{display:grid}}
  `;
  document.head.appendChild(style);
}

function ensureApprovalPage() {
  if ($("approvals")) return;
  injectStyles();

  const nav = document.querySelector(".nav");
  const usersButton = [...document.querySelectorAll(".nav button")].find((button) => button.textContent.includes("Kullanıcılar"));
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "✅ Onay Kuyruğu";
  button.addEventListener("click", () => window.showPage("approvals", button));
  nav?.insertBefore(button, usersButton || null);

  const section = document.createElement("div");
  section.id = "approvals";
  section.className = "page glass tableCard";
  section.innerHTML = `
    <h2>Onay Kuyruğu</h2>
    <p style="color:#334155;margin-top:0">İkinci giriş, istifa ve PDF yeniden oluşturma talepleri burada yönetilir.</p>
    <div class="approval-form">
      <div><label>Sicil No</label><input id="resignationSicil" placeholder="P799589"></div>
      <div><label>İşlem Açıklaması</label><input id="resignationNote" placeholder="İstifa talebi açıklaması zorunludur"></div>
      <button id="createResignationBtn" class="primary" type="button">İstifa Talebi Aç</button>
    </div>
    <div id="approvalMsg" class="msg"></div>
    <div class="tableWrap"><table id="approvalTable"></table></div>
  `;
  document.querySelector(".content")?.appendChild(section);
  $("createResignationBtn")?.addEventListener("click", createResignationRequest);
  ensureAccessCodeManager();
  ensureLoginMethodSettings();
}

function ensureLoginMethodSettings() {
  if ($("loginMethodSettings")) return;
  const target = $("settings") || document.querySelector(".content");
  const box = document.createElement("div");
  box.id = "loginMethodSettings";
  box.className = "glass tableCard";
  box.innerHTML = `
    <h2>Giriş Yöntemi Ayarları</h2>
    <p style="color:#334155;margin-top:0">OTP kodları sistemde hazır kalır; burada açılıp kapatılır. Değişiklik web/APK/iOS tarafından Firestore üzerinden okunur.</p>
    <div class="formGrid">
      <div><label>Giriş Yöntemi</label>
        <select id="loginMethodSelect">
          <option value="sicil_only">Sadece Sicil</option>
          <option value="email_otp">Mail OTP</option>
          <option value="phone_otp">Telefon OTP</option>
          <option value="email_or_phone_otp">Mail veya Telefon OTP</option>
        </select>
      </div>
      <div><label><input id="emailOtpEnabled" type="checkbox"> Mail OTP aktif</label></div>
      <div><label><input id="phoneOtpEnabled" type="checkbox"> Telefon OTP aktif</label></div>
      <div><label><input id="otpFeatureVisible" type="checkbox"> OTP alanları görünür</label></div>
      <div><label><input id="otpRequired" type="checkbox"> OTP zorunlu</label></div>
      <div style="display:flex;align-items:end"><button id="saveLoginMethodBtn" class="primary" type="button">Ayarları Kaydet</button></div>
    </div>
    <div id="loginMethodMsg" class="msg"></div>
  `;
  target.appendChild(box);
  $("saveLoginMethodBtn")?.addEventListener("click", saveLoginMethodSettings);
}

function ensureNotificationReportSettings() {
  if ($("notificationReportSettings")) {
    bindNotificationReportActions();
    return;
  }
  injectStyles();
  const target = $("settings") || document.querySelector(".content");
  const box = document.createElement("div");
  box.id = "notificationReportSettings";
  box.className = "glass tableCard";
  box.innerHTML = `
    <h2>Bildirim ve Rapor Ayarları</h2>
    <p style="color:#334155;margin-top:0">Mail raporları ve Telegram bildirimleri aktiftir. WhatsApp entegrasyonu şimdilik askıda tutulur.</p>
    <div class="formGrid">
      <div><label><input id="dailyReportEnabled" type="checkbox"> Günlük rapor</label></div>
      <div><label><input id="weeklyReportEnabled" type="checkbox"> Haftalık rapor</label></div>
      <div><label><input id="monthlyReportEnabled" type="checkbox"> Aylık rapor</label></div>
      <div><label>Rapor Mail Alıcısı</label><input id="reportRecipientEmail" placeholder="master@ornek.com"></div>
      <div><label>Rapor Saati</label><input id="reportSendTime" type="time" value="09:00"></div>
      <div><label><input id="whatsappNotificationsEnabled" type="checkbox" disabled> WhatsApp bildirimi askıda</label></div>
      <div><label>WhatsApp Provider</label><select id="whatsappProvider" disabled><option value="none">Askıda</option><option value="whatsapp_cloud">WhatsApp Cloud API</option><option value="twilio">Twilio WhatsApp</option></select></div>
      <div><label>WhatsApp Numarası</label><input id="whatsappRecipientNumber" placeholder="Askıda" disabled></div>
      <div style="display:flex;align-items:end;gap:8px;flex-wrap:wrap">
        <button id="saveNotificationReportBtn" class="primary" type="button">Ayarları Kaydet</button>
        <button id="testMailBtn" class="tinyAction gray" type="button">Test Mail Gönder</button>
        <button id="testWhatsappBtn" class="tinyAction gray" type="button" disabled title="WhatsApp entegrasyonu şimdilik askıda">WhatsApp Askıda</button>
      </div>
    </div>
    <div id="notificationReportMsg" class="msg"></div>
    <h3>Mail Gönderim Durumu</h3>
    <p class="muted small" style="margin-top:-6px">pending: mail kuyruga yazildi, Apps Script veya Firebase Email Extension gonderim servisi bekleniyor. sent: gonderildi. failed: hata aldi.</p>
    <div class="addon-actions"><button id="refreshEmailQueueBtn" class="tinyAction gray" type="button" onclick="window.refreshEmailQueue?.()">Mail Durumunu Yenile</button></div>
    <div class="tableWrap"><table id="emailQueueTable"></table></div>
    <h3>WhatsApp Bekleyen Bildirimler</h3>
    <div class="tableWrap"><table id="whatsappQueueTable"></table></div>
  `;
  target.appendChild(box);
  bindNotificationReportActions();
}

function bindNotificationReportActions() {
  const saveButton = $("saveNotificationReportBtn");
  const testMailButton = $("testMailBtn");
  const testWhatsappButton = $("testWhatsappBtn");
  const refreshMailButton = $("refreshEmailQueueBtn");

  if (saveButton && saveButton.dataset.bound !== "1") {
    saveButton.dataset.bound = "1";
    saveButton.addEventListener("click", saveNotificationReportSettings);
  }
  if (testMailButton && testMailButton.dataset.bound !== "1") {
    testMailButton.dataset.bound = "1";
    testMailButton.addEventListener("click", createTestMail);
  }
  if (testWhatsappButton && testWhatsappButton.dataset.bound !== "1") {
    testWhatsappButton.dataset.bound = "1";
    testWhatsappButton.addEventListener("click", createTestWhatsapp);
  }
  if (refreshMailButton && refreshMailButton.dataset.bound !== "1") {
    refreshMailButton.dataset.bound = "1";
    refreshMailButton.onclick = (event) => {
      event.preventDefault();
      window.refreshEmailQueue?.();
    };
  }
}

function notificationReportMsg(text, ok = true) {
  const node = $("notificationReportMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

function adminApkUpdateMsg(text, ok = true) {
  const node = $("adminApkUpdateMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

function ensureAdminApkUpdateSettings() {
  if ($("adminApkUpdateSettings")) return;
  const target = $("settings") || document.querySelector(".content");
  const box = document.createElement("div");
  box.id = "adminApkUpdateSettings";
  box.className = "glass tableCard";
  box.innerHTML = `
    <h2>Admin APK Guncelleme</h2>
    <p style="color:#334155;margin-top:0">Admin APK acilista bu ayarlari okuyup yeni surum varsa guncelleme ekrani gosterir.</p>
    <div class="formGrid">
      <div><label>Son Surum</label><input id="adminLatestVersion" placeholder="1.0.5"></div>
      <div><label>Minimum Zorunlu Surum</label><input id="adminMinRequiredVersion" placeholder="1.0.3"></div>
      <div style="grid-column:span 2"><label>APK URL</label><input id="adminApkUrl" placeholder="https://envanter-72bf0.web.app/download/admin-envanter.apk"></div>
      <div style="grid-column:span 3"><label>Guncelleme Notlari</label><input id="adminUpdateNotes" placeholder="Admin envanter silme butonu eklendi."></div>
      <div><label><input id="adminForceUpdate" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Zorunlu Guncelleme</label></div>
      <div style="display:flex;align-items:end"><button id="saveAdminApkUpdateBtn" class="primary" type="button">Admin APK Ayarlarini Kaydet</button></div>
    </div>
    <div id="adminApkUpdateMsg" class="msg"></div>
  `;
  target.appendChild(box);
  $("saveAdminApkUpdateBtn")?.addEventListener("click", saveAdminApkUpdateSettings);
}

async function loadAdminApkUpdateSettings() {
  ensureAdminApkUpdateSettings();
  const snap = await getDoc(doc(db, "settings", "adminApp")).catch(() => null);
  const data = snap?.exists?.() ? snap.data() : {};
  $("adminLatestVersion").value = data.latestVersion || "1.0.5";
  $("adminMinRequiredVersion").value = data.minRequiredVersion || "1.0.5";
  $("adminApkUrl").value = data.apkUrl || "https://envanter-72bf0.web.app/download/admin-envanter.apk";
  $("adminUpdateNotes").value = data.updateNotes || "Admin envanter silme butonu ve otomatik guncelleme kontrolu eklendi.";
  $("adminForceUpdate").checked = data.forceUpdate === true;
}

async function saveAdminApkUpdateSettings() {
  if (!canMaster()) {
    adminApkUpdateMsg("Admin APK guncelleme ayarlarini sadece Master Admin degistirebilir.", false);
    return;
  }
  const payload = {
    latestVersion: String($("adminLatestVersion").value || "").trim() || "1.0.5",
    minRequiredVersion: String($("adminMinRequiredVersion").value || "").trim() || "1.0.5",
    apkUrl: String($("adminApkUrl").value || "").trim() || "https://envanter-72bf0.web.app/download/admin-envanter.apk",
    updateNotes: String($("adminUpdateNotes").value || "").trim(),
    forceUpdate: $("adminForceUpdate").checked,
    updatedBy: addonAdmin?.sicil || "",
    updatedAt: serverTimestamp()
  };
  await setDoc(doc(db, "settings", "adminApp"), payload, { merge: true });
  await logAudit("admin_apk_update_settings_update", "settings/adminApp", "success", JSON.stringify(payload));
  adminApkUpdateMsg("Admin APK guncelleme ayarlari kaydedildi.");
}

function loginMethodMsg(text, ok = true) {
  const node = $("loginMethodMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

function ensureTelegramSettingsPage() {
  injectStyles();
  [...document.querySelectorAll(".nav button")]
    .filter((item) => normalizeText(item.textContent).includes("TELEGRAM AYAR"))
    .forEach((item) => item.remove());

  const settings = $("settings");
  let telegramSection = $("telegramSettings");
  if (!telegramSection) {
    telegramSection = document.createElement("div");
    telegramSection.id = "telegramSettings";
  }
  telegramSection.className = "telegram-settings-panel";
  telegramSection.style.display = "";
  telegramSection.innerHTML = `
    <h2>Telegram Ayarlar&#305;</h2>
    <p style="color:#334155;margin-top:0">Telegram bildirimi backend kuyru&#287;u &#252;zerinden g&#246;nderilir. Bot Token ve Chat ID panelde a&#231;&#305;k tutulmaz.</p>
    <div class="formGrid">
      <div><label><input id="telegramNotificationsEnabled" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Telegram Bildirimleri Aktif</label></div>
      <div class="darkPanel"><h3 style="color:#fff">Backend Secret</h3><p>Bot Token ve Chat ID Apps Script Script Properties veya Firebase Functions secret alan&#305;nda saklan&#305;r.</p></div>
      <div><label><input id="telegramNotifyOnInventorySubmitSuccess" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Ba&#351;ar&#305;l&#305; Envanter Submit'te Bildir</label></div>
      <div><label><input id="telegramNotifyOnInventorySubmitError" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Hatal&#305; Envanter Submit'te Bildir</label></div>
    </div>
    <div class="btnRow">
      <button id="saveTelegramSettingsBtn" class="primary" type="button">Ayarlar&#305; Kaydet</button>
      <button id="testTelegramNotificationBtn" class="secondary" type="button">Test Bildirimi G&#246;nder</button>
    </div>
    <div id="telegramMsg" class="msg"></div>
  `;
  const notificationBox = $("notificationReportSettings");
  if (settings) {
    settings.insertBefore(telegramSection, notificationBox || null);
  } else {
    document.querySelector(".content")?.appendChild(telegramSection);
  }
  const telegramSaveButton = $("saveTelegramSettingsBtn");
  const telegramTestButton = $("testTelegramNotificationBtn");
  if (telegramSaveButton) telegramSaveButton.onclick = () => window.saveTelegramSettings?.();
  if (telegramTestButton) telegramTestButton.onclick = () => window.testTelegramNotification?.();
  return;

  [...document.querySelectorAll(".nav button")]
    .filter((item) => normalizeText(item.textContent).includes("TELEGRAM AYAR"))
    .forEach((item) => item.remove());
  const nav = document.querySelector(".nav");
  let button = [...document.querySelectorAll(".nav button")].find((item) => item.textContent.includes("Telegram Ayarları"));
  if (!button) {
    button = document.createElement("button");
    button.type = "button";
    button.textContent = "Telegram Ayarları";
    const settingsButton = [...document.querySelectorAll(".nav button")].find((item) => item.textContent.includes("Ayarlar"));
    nav?.insertBefore(button, settingsButton?.nextSibling || null);
  }
  button.onclick = () => window.showPage("settings", button);
  button.remove();

  let section = $("telegramSettings");
  if (!section) {
    section = document.createElement("div");
    section.id = "telegramSettings";
    section.className = "page glass tableCard";
    document.querySelector(".content")?.appendChild(section);
  }
  section.className = "telegram-settings-panel";
  section.style.display = "";
  $("settings")?.appendChild(section);
  if (!$("telegramNotifyOnInventorySubmitSuccess") || !$("telegramNotifyOnInventorySubmitError") || $("telegramBotToken")) {
    section.innerHTML = `
      <h2>Telegram Ayarları</h2>
      <div class="formGrid">
        <div><label><input id="telegramNotificationsEnabled" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Telegram Bildirimleri Aktif</label></div>
        <div class="darkPanel"><h3 style="color:#fff">Backend Secret</h3><p>Bot Token ve Chat ID Firebase Functions secret olarak saklanır; panelde gösterilmez.</p></div>
        <div><label><input id="telegramNotifyOnInventorySubmitSuccess" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Başarılı Envanter Submit'te Bildir</label></div>
        <div><label><input id="telegramNotifyOnInventorySubmitError" type="checkbox" style="width:auto;min-height:auto;margin-right:8px">Hatalı Envanter Submit'te Bildir</label></div>
      </div>
      <div class="btnRow">
        <button id="saveTelegramSettingsBtn" class="primary" type="button">Ayarları Kaydet</button>
        <button id="testTelegramNotificationBtn" class="secondary" type="button">Test Bildirimi Gönder</button>
      </div>
      <div id="telegramMsg" class="msg"></div>
    `;
  }
  const saveButton = $("saveTelegramSettingsBtn") || document.querySelector("#telegramSettings button.primary");
  const testButton = $("testTelegramNotificationBtn") || document.querySelector("#telegramSettings button.secondary");
  if (saveButton) saveButton.onclick = () => window.saveTelegramSettings?.();
  if (testButton) testButton.onclick = () => window.testTelegramNotification?.();
}

function telegramMsg(text, ok = true) {
  const node = $("telegramMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

window.loadTelegramSettings = async () => {
  ensureTelegramSettingsPage();
  const publicSnap = await getDoc(doc(db, "settings", "appConfig")).catch(() => null);
  const cfg = publicSnap?.exists?.() ? publicSnap.data() : {};
  $("telegramNotificationsEnabled").checked = cfg.telegramNotificationsEnabled === true;
  $("telegramNotifyOnInventorySubmitSuccess").checked = cfg.telegramNotifyOnInventorySubmitSuccess === true || cfg.telegramNotifyOnInventorySubmit === true;
  $("telegramNotifyOnInventorySubmitError").checked = cfg.telegramNotifyOnInventorySubmitError === true;
  if (cfg.telegramBotToken || cfg.telegramChatId) {
    await setDoc(doc(db, "settings", "appConfig"), {
      telegramBotToken: "",
      telegramChatId: "",
      telegramTokenMovedToBackend: true,
      telegramUpdatedAt: serverTimestamp()
    }, { merge: true }).catch(() => {});
  }
};

window.saveTelegramSettings = async () => {
  if (!canMaster()) {
    telegramMsg("Telegram ayarlarını sadece Master Admin değiştirebilir.", false);
    return;
  }
  const publicPayload = {
    telegramNotificationsEnabled: $("telegramNotificationsEnabled").checked,
    telegramNotifyOnInventorySubmitSuccess: $("telegramNotifyOnInventorySubmitSuccess").checked,
    telegramNotifyOnInventorySubmitError: $("telegramNotifyOnInventorySubmitError").checked,
    telegramNotifyOnInventorySubmit: $("telegramNotifyOnInventorySubmitSuccess").checked,
    telegramBackendMode: true,
    telegramBotToken: "",
    telegramChatId: "",
    telegramUpdatedAt: serverTimestamp(),
    telegramUpdatedBy: addonAdmin?.sicil || ""
  };
  await setDoc(doc(db, "settings", "appConfig"), publicPayload, { merge: true });
  await logAudit("telegram_settings_update", "settings/appConfig", "success", JSON.stringify({
    telegramNotificationsEnabled: publicPayload.telegramNotificationsEnabled,
    telegramNotifyOnInventorySubmitSuccess: publicPayload.telegramNotifyOnInventorySubmitSuccess,
    telegramNotifyOnInventorySubmitError: publicPayload.telegramNotifyOnInventorySubmitError,
    telegramBackendMode: true
  }));
  telegramMsg("Telegram ayarları kaydedildi.");
};

window.testTelegramNotification = async () => {
  await window.saveTelegramSettings?.();
  const eventId = `telegram_test_${Date.now()}`;
  if (false) await setDoc(doc(db, "telegram_queue", eventId), {
    eventId,
    type: "telegram_test",
    action: "telegram_test",
    platform: "Admin",
    text: "32NET Envanter test bildirimi başarıyla gönderildi.",
    status: "pending",
    source: "admin_panel",
    createdBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp()
  }, { merge: true });
  await setDoc(doc(db, "notification_logs", eventId), {
    eventId,
    channel: "telegram",
    type: "telegram_test",
    status: "queued",
    platform: "Admin",
    message: "32NET Envanter test bildirimi başarıyla gönderildi.",
    source: "admin_panel",
    createdAt: serverTimestamp()
  }, { merge: true }).catch(() => {});
  telegramMsg("Test bildirimi kuyruğa eklendi, backend gönderim servisi bekleniyor.");
};

async function loadNotificationReportSettings() {
  ensureNotificationReportSettings();
  const snap = await getDoc(doc(db, "settings", "appConfig")).catch(() => null);
  const cfg = snap?.exists?.() ? snap.data() : {};
  $("dailyReportEnabled").checked = cfg.dailyReportEnabled !== false;
  $("weeklyReportEnabled").checked = cfg.weeklyReportEnabled !== false;
  $("monthlyReportEnabled").checked = cfg.monthlyReportEnabled !== false;
  $("reportRecipientEmail").value = cfg.reportRecipientEmail || "";
  $("reportSendTime").value = cfg.reportSendTime || "09:00";
  $("whatsappNotificationsEnabled").checked = false;
  $("whatsappProvider").value = "none";
  $("whatsappRecipientNumber").value = "";
  await loadEmailQueue();
  await loadWhatsappQueue();
}

async function loadLoginMethodSettings() {
  ensureLoginMethodSettings();
  const snap = await getDoc(doc(db, "settings", "appConfig")).catch(() => null);
  const cfg = snap?.exists?.() ? snap.data() : {
    loginMethod: "sicil_only",
    emailOtpEnabled: false,
    phoneOtpEnabled: false,
    otpFeatureVisible: false,
    otpRequired: false,
    whatsappNotificationsEnabled: false,
    whatsappProvider: "none",
    whatsappRecipientNumber: "",
    dailyReportEnabled: true,
    weeklyReportEnabled: true,
    monthlyReportEnabled: true,
    reportRecipientEmail: "",
    reportSendTime: "09:00"
  };
  $("loginMethodSelect").value = cfg.loginMethod || "sicil_only";
  $("emailOtpEnabled").checked = cfg.emailOtpEnabled === true;
  $("phoneOtpEnabled").checked = cfg.phoneOtpEnabled === true;
  $("otpFeatureVisible").checked = cfg.otpFeatureVisible === true;
  $("otpRequired").checked = cfg.otpRequired === true;
}

async function saveLoginMethodSettings() {
  if (!canMaster()) {
    loginMethodMsg("Giriş yöntemi ayarlarını sadece Master Admin değiştirebilir.", false);
    return;
  }
  const payload = {
    loginMethod: $("loginMethodSelect").value,
    emailOtpEnabled: $("emailOtpEnabled").checked,
    phoneOtpEnabled: $("phoneOtpEnabled").checked,
    otpFeatureVisible: $("otpFeatureVisible").checked,
    otpRequired: $("otpRequired").checked,
    updatedBy: addonAdmin?.sicil || "",
    updatedAt: serverTimestamp()
  };
  await setDoc(doc(db, "settings", "appConfig"), payload, { merge: true });
  await logAudit("login_method_update", "settings/appConfig", "success", JSON.stringify({
    loginMethod: payload.loginMethod,
    emailOtpEnabled: payload.emailOtpEnabled,
    phoneOtpEnabled: payload.phoneOtpEnabled,
    otpFeatureVisible: payload.otpFeatureVisible,
    otpRequired: payload.otpRequired
  }));
  loginMethodMsg("Giriş yöntemi ayarları kaydedildi.");
}

async function saveNotificationReportSettings() {
  if (!canMaster()) {
    notificationReportMsg("Bildirim ve rapor ayarlarını sadece Master Admin değiştirebilir.", false);
    return;
  }
  const payload = {
    dailyReportEnabled: $("dailyReportEnabled").checked,
    weeklyReportEnabled: $("weeklyReportEnabled").checked,
    monthlyReportEnabled: $("monthlyReportEnabled").checked,
    reportRecipientEmail: String($("reportRecipientEmail").value || "").trim(),
    reportSendTime: $("reportSendTime").value || "09:00",
    whatsappNotificationsEnabled: false,
    whatsappProvider: "none",
    whatsappRecipientNumber: "",
    updatedBy: addonAdmin?.sicil || "",
    updatedAt: serverTimestamp()
  };
  await setDoc(doc(db, "settings", "appConfig"), payload, { merge: true });
  await Promise.all([
    setDoc(doc(db, "report_jobs", "daily"), { type: "daily", enabled: payload.dailyReportEnabled, schedule: "daily", sendTime: payload.reportSendTime, recipientEmail: payload.reportRecipientEmail, updatedAt: serverTimestamp() }, { merge: true }),
    setDoc(doc(db, "report_jobs", "weekly"), { type: "weekly", enabled: payload.weeklyReportEnabled, schedule: "weekly_monday", sendTime: payload.reportSendTime, recipientEmail: payload.reportRecipientEmail, updatedAt: serverTimestamp() }, { merge: true }),
    setDoc(doc(db, "report_jobs", "monthly"), { type: "monthly", enabled: payload.monthlyReportEnabled, schedule: "monthly_first_day", sendTime: payload.reportSendTime, recipientEmail: payload.reportRecipientEmail, updatedAt: serverTimestamp() }, { merge: true })
  ]);
  await logAudit("notification_report_settings_update", "settings/appConfig", "success", JSON.stringify(payload));
  notificationReportMsg("Bildirim ve rapor ayarları kaydedildi.");
}

async function loadWhatsappQueue() {
  ensureNotificationReportSettings();
  const snap = await getDocs(query(collection(db, "whatsapp_queue"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] }));
  whatsappQueueRows = snap.docs.map((item) => ({ id: item.id, ...item.data() })).slice(0, 50);
  renderWhatsappQueue();
}

async function loadEmailQueue(options = {}) {
  ensureNotificationReportSettings();
  try {
    const snap = await getDocs(query(collection(db, "email_queue"), orderBy("createdAt", "desc")));
    emailQueueRows = snap.docs.map((item) => ({ id: item.id, ...item.data() })).slice(0, 50);
    renderEmailQueue();
    if (options.showMessage) {
      notificationReportMsg(`Mail durumu yenilendi. ${emailQueueRows.length} kayıt listelendi.`);
    }
  } catch (error) {
    emailQueueRows = [];
    renderEmailQueue();
    if (options.showMessage) {
      notificationReportMsg(`Mail durumu okunamadı: ${error.message}`, false);
    } else {
      console.warn("Mail kuyruğu okunamadı:", error);
    }
  }
}

async function refreshEmailQueueFromButton() {
  const button = $("refreshEmailQueueBtn");
  if (button) {
    button.disabled = true;
    button.textContent = "Yenileniyor...";
  }
  notificationReportMsg("Mail durumu yenileniyor...");
  try {
    await loadEmailQueue({ showMessage: true });
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Mail Durumunu Yenile";
    }
  }
}

window.refreshEmailQueue = refreshEmailQueueFromButton;

function formatEmailRecipients(value) {
  if (Array.isArray(value)) return value.join(", ");
  return String(value || "");
}

function emailStatus(row) {
  return row.status || row.delivery?.state || row.delivery?.status || "pending";
}

function emailSubject(row) {
  return row.message?.subject || row.subject || "";
}

function renderEmailQueue() {
  renderSimpleTable("emailQueueTable", ["Tarih", "Alıcı", "Konu", "Durum", "Hata"], emailQueueRows, (row) => [
    fmt(row.createdAt || row.sentAt || row.failedAt),
    formatEmailRecipients(row.to),
    emailSubject(row),
    emailStatus(row),
    row.error || row.delivery?.error || ""
  ]);
}

function renderWhatsappQueue() {
  renderSimpleTable("whatsappQueueTable", ["Tarih", "Sicil", "İsim", "Provider", "Durum", "Mesaj"], whatsappQueueRows, (row) => [
    fmt(row.createdAt),
    row.sicil || "",
    row.isim || "",
    row.provider || "none",
    row.status || "",
    String(row.message || "").replaceAll("\n", "<br>")
  ]);
}

async function createTestMail() {
  const to = String($("reportRecipientEmail")?.value || "").trim();
  if (!to) {
    notificationReportMsg("Test mail için rapor alıcısı girin.", false);
    return;
  }
  const id = `test_mail_${Date.now()}`;
  await setDoc(doc(db, "email_queue", id), {
    type: "test_mail",
    to: [to],
    message: {
      subject: "Test Rapor Maili",
      text: "Bu bir test rapor mailidir.",
      html: "<p>Bu bir test rapor mailidir.</p>"
    },
    status: "pending",
    createdBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp()
  });
  await logAudit("test_mail_queued", id, "success", to);
  notificationReportMsg("Mail kuyruğa eklendi, gönderim servisi bekleniyor.");
  await loadEmailQueue();
}

async function createTestWhatsapp() {
  const number = String($("whatsappRecipientNumber")?.value || "").trim();
  const provider = $("whatsappProvider")?.value || "none";
  const id = `test_whatsapp_${Date.now()}`;
  await setDoc(doc(db, "whatsapp_queue", id), {
    type: "test_whatsapp",
    provider,
    recipientNumber: number,
    message: "32NET Envanter test WhatsApp bildirimi.",
    status: provider !== "none" && number ? "pending" : "pending_config",
    createdBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp()
  });
  await logAudit("test_whatsapp_queued", id, "success", `${provider} ${number}`);
  notificationReportMsg("Test WhatsApp bildirimi whatsapp_queue içine eklendi.");
  await loadWhatsappQueue();
}

function ensureAccessCodeManager() {
  if ($("accessCodeManager")) return;
  const target = $("users") || $("approvals") || document.querySelector(".content");
  const box = document.createElement("div");
  box.id = "accessCodeManager";
  box.className = "glass tableCard";
  box.innerHTML = `
    <h2>Envanter Giriş Kodları</h2>
    <p style="color:#334155;margin-top:0">Kodlar sadece üretildiği anda görünür. Firestore'da düz metin tutulmaz.</p>
    <div class="approval-form">
      <div><label>Sicil</label><input id="codeSicil" placeholder="P797038"></div>
      <div><label>Süre</label><select id="codeDays"><option value="1">1 gün</option><option value="3">3 gün</option><option value="7" selected>7 gün</option><option value="30">30 gün</option></select></div>
      <div class="approval-actions">
        <button id="generateCodeBtn" class="primary" type="button">Kod Üret</button>
        <button id="bulkGenerateCodeBtn" class="tinyAction" type="button">Doldurmayanlara Toplu Kod</button>
        <button id="downloadCodesBtn" class="tinyAction gray" type="button">CSV İndir</button>
      </div>
    </div>
    <div id="codeMsg" class="msg"></div>
    <div id="generatedCodes" class="code-output" hidden></div>
    <div class="tableWrap"><table id="accessCodesTable"></table></div>
  `;
  target.appendChild(box);
  if ($("codeDays")) {
    $("codeDays").innerHTML = `<option value="15" selected>15 dakika</option>`;
    $("codeDays").disabled = true;
  }
  $("downloadCodesBtn")?.insertAdjacentHTML("beforebegin", `
    <button id="unblockCodeBtn" class="tinyAction" type="button">Kod Engelini Kaldır</button>
    <button id="copyCodesBtn" class="tinyAction gray" type="button">Manuel Kod Kopyala</button>
  `);
  $("generateCodeBtn")?.addEventListener("click", generateSingleCode);
  $("bulkGenerateCodeBtn")?.addEventListener("click", generateBulkCodes);
  $("unblockCodeBtn")?.addEventListener("click", () => unblockLoginCodeLimit($("codeSicil")?.value || ""));
  $("copyCodesBtn")?.addEventListener("click", copyGeneratedCodes);
  $("downloadCodesBtn")?.addEventListener("click", downloadGeneratedCodes);
}

function ensureInventoryManager() {
  const page = $("envanter");
  if (!page || $("inventoryManageBox")) return;
  injectStyles();
  const box = document.createElement("div");
  box.id = "inventoryManageBox";
  box.className = "glass inventory-manage-box";
  box.innerHTML = `
    <h3>Envanter Düzenle / Arşivle</h3>
    <p style="color:#334155;margin:0 0 10px">Kayıt seçip düzeltme yapabilir veya aktif kaydı arşive taşıyabilirsiniz.</p>
    <div class="inventory-editor">
      <div><label>Sicil</label><input id="invEditSicil" readonly></div>
      <div><label>İsim</label><input id="invEditIsim"></div>
      <div><label>Telefon No</label><input id="invEditTelefonNo" inputmode="tel"></div>
      <div><label>PC Türü</label><input id="invEditPcTuru"></div>
      <div><label>PC Adı / Hostname</label><input id="invEditPcHostname"></div>
      <div><label>Model</label><input id="invEditModel"></div>
      <div><label>Cihaz Seri No</label><input id="invEditSeriNo"></div>
      <div><label>Monitör</label><input id="invEditMonitorMarka"></div>
      <div><label>Monitör Seri</label><input id="invEditMonitorSeri"></div>
      <div><label>Klavye</label><input id="invEditKlavyeMarka"></div>
      <div><label>Klavye Seri</label><input id="invEditKlavyeSeri"></div>
      <div><label>Mouse</label><input id="invEditMouseMarka"></div>
      <div><label>Mouse Seri</label><input id="invEditMouseSeri"></div>
      <div><label>Kulaklık</label><input id="invEditKulaklikMarka"></div>
      <div><label>Kulaklık Seri</label><input id="invEditKulaklikSeri"></div>
      <div><label>Cihaz Durumu</label>
        <select id="invEditCihazDurumu">
          <option value="">Normal</option>
          <option>Depoda</option>
          <option>Zimmetli</option>
          <option>Teslim Bekliyor</option>
          <option>Arızalı</option>
          <option>Serviste</option>
          <option>Kayıp</option>
          <option>Hurda</option>
        </select>
      </div>
      <div style="grid-column:span 2"><label>Açıklama</label><input id="invEditNote" placeholder="Düzeltme/arşiv açıklaması"></div>
      <div class="inventory-editor-actions">
        <button id="invSaveBtn" class="primary" type="button">Kaydı Güncelle</button>
        <button id="invArchiveBtn" class="tinyAction danger" type="button">Aktif Kaydı Arşivle</button>
        <button id="invClearBtn" class="tinyAction gray" type="button">Temizle</button>
      </div>
    </div>
    <div id="inventoryManageMsg" class="msg"></div>
    <div class="tableWrap"><table id="inventoryManageTable"></table></div>
  `;
  page.insertBefore(box, page.firstChild);
  $("invSaveBtn")?.addEventListener("click", saveInventoryEdit);
  $("invArchiveBtn")?.addEventListener("click", archiveSelectedInventory);
  $("invClearBtn")?.addEventListener("click", clearInventoryEditor);
  $("invEditPcHostname")?.addEventListener("input", (event) => {
    event.target.value = normalizeHostname(event.target.value);
  });
}

function ensureAddonDashboard() {
  if ($("addonDashboard")) return;
  injectStyles();
  const home = $("home");
  const box = document.createElement("div");
  box.id = "addonDashboard";
  box.className = "addon-dashboard";
  box.innerHTML = [
    ["dashTotalPersonnel", "Toplam personel"],
    ["dashDone", "Envanter dolduran"],
    ["dashWaiting", "Envanter bekleyen"],
    ["dashSecondLogin", "İkinci giriş onayı"],
    ["dashResignation", "İstifa onayı"],
    ["dashMissingHostname", "Eksik hostname"],
    ["dashMismatchHostname", "Hostname/proje hatası"]
  ].map(([id, label]) => `<div class="addon-card"><b>${label}</b><span id="${id}">0</span></div>`).join("");
  home?.insertBefore(box, home.firstChild);
}

function ensureHomeControlPanel() {
  if ($("homeControlPanel")) return;
  injectStyles();
  const dashboard = $("addonDashboard");
  const home = $("home");
  const panel = document.createElement("div");
  panel.id = "homeControlPanel";
  panel.className = "home-insight-grid";
  panel.innerHTML = `
    <div class="home-panel">
      <h3>Bugünkü Hareketler</h3>
      <div id="todayActivityList" class="today-list"></div>
    </div>
    <div class="home-panel">
      <h3>Hızlı İşlemler</h3>
      <div class="quick-actions">
        <button type="button" data-home-nav="personel">Personel İşlemleri</button>
        <button type="button" data-home-nav="envanter">Envanter İşlemleri</button>
        <button type="button" data-home-nav="rapor">Raporlar</button>
        <button type="button" class="green" data-home-action="template">Excel Şablonu</button>
        <button type="button" class="gray" data-home-nav-text="Hostname Kontrol">Hostname Kontrol</button>
        <button type="button" class="gray" data-home-nav-text="Sistem Kontrol">Sistem Kontrol</button>
      </div>
    </div>
  `;
  dashboard?.after(panel) || home?.insertBefore(panel, home.firstChild);
}

function ensureHostnameReportPage() {
  if ($("hostnameReport")) return;
  injectStyles();
  const nav = document.querySelector(".nav");
  const reportButton = [...document.querySelectorAll(".nav button")].find((button) => button.textContent.includes("Raporlar"));
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Hostname Kontrol";
  button.addEventListener("click", () => window.showPage("hostnameReport", button));
  nav?.insertBefore(button, reportButton?.nextSibling || null);

  const section = document.createElement("div");
  section.id = "hostnameReport";
  section.className = "page glass tableCard";
  section.innerHTML = `
    <div class="cardHeader">
      <h2>Hostname Kontrol Raporu</h2>
      <div class="toolbar">
        <button id="refreshHostnameReportBtn" class="primary" type="button">Yenile</button>
        <button id="exportHostnameReportBtn" class="secondary" type="button">CSV Export</button>
      </div>
    </div>
    <p style="color:#334155;margin-top:0">Boş hostname, hatalı prefix, proje eşleşmeyen ve tekrar eden hostname kayıtları.</p>
    <div class="tableWrap"><table id="hostnameReportTable"></table></div>
  `;
  document.querySelector(".content")?.appendChild(section);
  $("refreshHostnameReportBtn")?.addEventListener("click", loadAddonDashboard);
  $("exportHostnameReportBtn")?.addEventListener("click", exportHostnameIssues);
}

function ensureSystemControlPage() {
  if ($("systemControl")) return;
  injectStyles();
  const nav = document.querySelector(".nav");
  const settingsButton = [...document.querySelectorAll(".nav button")].find((button) => button.textContent.includes("Ayarlar"));
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Sistem Kontrol";
  button.addEventListener("click", () => window.showPage("systemControl", button));
  nav?.insertBefore(button, settingsButton?.nextSibling || null);

  const section = document.createElement("div");
  section.id = "systemControl";
  section.className = "page glass tableCard";
  section.innerHTML = `
    <div class="cardHeader">
      <h2>Sistem Kontrol</h2>
      <button id="refreshSystemControlBtn" class="primary" type="button">Yenile</button>
    </div>
    <div class="tableWrap"><table id="systemControlTable"></table></div>
  `;
  document.querySelector(".content")?.appendChild(section);
  $("refreshSystemControlBtn")?.addEventListener("click", loadAddonDashboard);
}

function msg(text, ok = true) {
  const node = $("approvalMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

async function refreshAddonAdmin() {
  const sicil = normalizeSicil($("loginSicil")?.value || window.__adminSessionReady?.sicil || "");
  if (!sicil) return;
  const snap = await getDoc(doc(db, "admins", sicil));
  addonAdmin = snap.exists() ? { id: snap.id, ...snap.data() } : null;
}

async function logAudit(action, target, result, detail = "", oldValue = "", newValue = "") {
  const payload = {
    action,
    sicil: target,
    userRole: addonAdmin?.role || "",
    performedBy: addonAdmin?.sicil || "",
    timestamp: serverTimestamp(),
    oldValue,
    newValue: newValue || detail,
    target,
    result,
    detail,
    admin_id: addonAdmin?.sicil || "",
    islem_detayi: detail || `${action}: ${target}`,
    islem_tarihi: new Date().toISOString(),
    createdAt: serverTimestamp()
  };
  await Promise.allSettled([
    addDoc(collection(db, "logs"), payload),
    addDoc(collection(db, "activityLogs"), payload)
  ]);
}

function inventoryMsg(text, ok = true) {
  const node = $("inventoryManageMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

function codeMsg(text, ok = true) {
  const node = $("codeMsg");
  if (!node) return;
  node.textContent = text;
  node.className = `msg ${ok ? "ok" : "err"}`;
}

async function loadApprovals() {
  ensureApprovalPage();
  try {
    const snap = await getDocs(query(collection(db, "approvalRequests"), orderBy("createdAt", "desc")));
    approvalRows = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
    renderApprovals();
  } catch (error) {
    msg(`Onay kuyruğu okunamadı: ${error.message}`, false);
  }
}

async function loadInventoryManager() {
  ensureInventoryManager();
  if (!$("inventoryManageTable")) return;
  try {
    const snap = await getDocs(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc")));
    inventoryManageRows = snap.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .filter((row) => !row.archived);
    renderInventoryManager();
    enhanceMainInventoryTable();
  } catch (error) {
    inventoryMsg(`Envanter yönetimi okunamadı: ${error.message}`, false);
  }
}

async function loadAccessCodes() {
  ensureAccessCodeManager();
  try {
    const snap = await getDocs(query(collection(db, "accessCodes"), orderBy("createdAt", "desc")));
    accessCodeRows = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
    renderAccessCodes();
  } catch (error) {
    codeMsg(`Kod listesi okunamadı: ${error.message}`, false);
  }
}

async function loadAddonDashboard() {
  ensureAddonDashboard();
  ensureHomeControlPanel();
  ensureHostnameReportPage();
  ensureSystemControlPage();
  try {
    const [peopleSnap, recordSnap, approvalSnap, configSnap, logSnap] = await Promise.all([
      getDocs(collection(db, "personeller")),
      getDocs(collection(db, "envanterKayitlari")),
      getDocs(query(collection(db, "approvalRequests"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] })),
      getDoc(doc(db, "settings", "appConfig")).catch(() => null),
      getDocs(query(collection(db, "logs"), orderBy("createdAt", "desc"))).catch(() => ({ docs: [] }))
    ]);
    dashboardRows = {
      personnel: peopleSnap.docs.map((item) => ({ id: item.id, ...item.data() })),
      records: recordSnap.docs.map((item) => ({ id: item.id, ...item.data() })),
      approvals: approvalSnap.docs.map((item) => ({ id: item.id, ...item.data() })),
      logs: logSnap.docs.map((item) => ({ id: item.id, ...item.data() })),
      config: configSnap?.exists?.() ? configSnap.data() : null
    };
    renderAddonDashboard();
    renderHostnameReport();
    renderSystemControl();
    ensureReportExports();
  } catch (error) {
    console.warn("Dashboard eklentisi okunamadı", error);
  }
}

function mergedDashboardRows() {
  const recordsBySicil = new Map(dashboardRows.records.map((record) => [normalizeSicil(record.sicil || record.id), record]));
  return dashboardRows.personnel.map((person) => {
    const record = recordsBySicil.get(normalizeSicil(person.sicil || person.id)) || null;
    return { ...person, record, status: record ? "Doldurdu" : "Doldurmadı" };
  });
}

function hostnameRows() {
  const rows = dashboardRows.records.map((record) => ({ ...record }));
  const counts = rows.reduce((map, row) => {
    const hostname = normalizeHostname(row.pcHostname);
    if (hostname) map.set(hostname, (map.get(hostname) || 0) + 1);
    return map;
  }, new Map());
  return rows.map((row) => ({ ...row, hostnameIssue: hostnameIssue(row, counts) })).filter((row) => row.hostnameIssue);
}

function renderAddonDashboard() {
  const merged = mergedDashboardRows();
  const issues = hostnameRows();
  const pendingSecond = dashboardRows.approvals.filter((row) => row.type === "second_login" && row.status === "pending").length;
  const pendingResignation = dashboardRows.approvals.filter((row) => row.type === "resignation" && row.status === "pending").length;
  $("dashTotalPersonnel").textContent = dashboardRows.personnel.length;
  $("dashDone").textContent = merged.filter((row) => row.record).length;
  $("dashWaiting").textContent = merged.filter((row) => !row.record).length;
  $("dashSecondLogin").textContent = pendingSecond;
  $("dashResignation").textContent = pendingResignation;
  renderHomeControlPanel();
  $("dashMissingHostname").textContent = issues.filter((row) => row.hostnameIssue === "Boş hostname").length;
  $("dashMismatchHostname").textContent = issues.filter((row) => row.hostnameIssue !== "Boş hostname").length;
}

function dateFromValue(value) {
  if (!value) return null;
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isTodayValue(value) {
  const date = dateFromValue(value);
  if (!date) return false;
  const now = new Date();
  return date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
}

function activityTime(value) {
  const date = dateFromValue(value);
  return date ? date.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }) : "";
}

function renderHomeControlPanel() {
  ensureHomeControlPanel();
  const list = $("todayActivityList");
  if (!list) return;
  const items = [];
  dashboardRows.records
    .filter((row) => isTodayValue(row.createdAt || row.updatedAt))
    .slice(0, 5)
    .forEach((row) => items.push({
      title: `Envanter tamamlandı: ${row.sicil || ""}`,
      detail: [row.isim || row.isimSoyisim || "", row.proje || "", row.pcHostname || ""].filter(Boolean).join(" - "),
      time: activityTime(row.createdAt || row.updatedAt)
    }));
  dashboardRows.personnel
    .filter((row) => isTodayValue(row.createdAt))
    .slice(0, 3)
    .forEach((row) => items.push({
      title: `Personel eklendi: ${row.sicil || row.id || ""}`,
      detail: [row.isim || row.isimSoyisim || row.adSoyad || "", row.proje || "", row.lokasyon || ""].filter(Boolean).join(" - "),
      time: activityTime(row.createdAt)
    }));
  dashboardRows.logs
    .filter((row) => isTodayValue(row.timestamp || row.createdAt))
    .slice(0, 4)
    .forEach((row) => items.push({
      title: row.action || row.islem_tipi || "Sistem hareketi",
      detail: [row.sicil || "", row.result || row.islem_detayi || ""].filter(Boolean).join(" - "),
      time: activityTime(row.timestamp || row.createdAt)
    }));
  const visible = items.slice(0, 7);
  list.innerHTML = visible.length ? visible.map((item) => `
    <div class="today-item">
      <div><b>${item.title}</b><span>${item.detail || "Detay yok"}</span></div>
      <small>${item.time || "Bugün"}</small>
    </div>
  `).join("") : `<div class="today-item"><div><b>Bugün hareket yok</b><span>Yeni envanter, personel veya log oluştuğunda burada görünecek.</span></div><small>Hazır</small></div>`;
}

function renderHostnameReport() {
  const rows = hostnameRows();
  renderSimpleTable("hostnameReportTable", ["Sorun", "Sicil", "İsim", "Hostname", "Proje", "Lokasyon"], rows, (row) => [
    row.hostnameIssue,
    row.sicil || row.id || "",
    row.isim || row.isimSoyisim || "",
    row.pcHostname || "",
    row.proje || "",
    row.lokasyon || ""
  ]);
}

function renderSystemControl() {
  const cfg = dashboardRows.config || {};
  const rows = [
    ["Firebase bağlantısı", "OK"],
    ["appConfig okunuyor mu", dashboardRows.config ? "OK" : "Varsayılan kullanılacak"],
    ["loginMethod", cfg.loginMethod || "sicil_only"],
    ["personel.js versiyonu", PERSONEL_JS_VERSION],
    ["admin-extensions.js versiyonu", ADMIN_EXT_VERSION],
    ["service worker versiyonu", SERVICE_WORKER_VERSION],
    ["son deploy zamanı", new Date().toLocaleString("tr-TR")]
  ];
  renderSimpleTable("systemControlTable", ["Kontrol", "Değer"], rows, (row) => row);
}

function ensureReportExports() {
  const report = $("rapor");
  if (!report || $("addonExportBox")) return;
  const box = document.createElement("div");
  box.id = "addonExportBox";
  box.className = "glass tableCard";
  box.innerHTML = `
    <h2>Detaylı Export</h2>
    <div class="addon-actions">
      <button class="tinyAction" data-export-report="active_personnel">Aktif personel</button>
      <button class="tinyAction" data-export-report="done">Envanter dolduranlar</button>
      <button class="tinyAction" data-export-report="waiting">Envanter bekleyenler</button>
      <button class="tinyAction" data-export-report="missing_hostname">Eksik hostname</button>
      <button class="tinyAction" data-export-report="hostname_mismatch">Hostname/proje uyuşmazlığı</button>
      <button class="tinyAction" data-export-report="second_login">İkinci giriş onayı bekleyenler</button>
      <button class="tinyAction" data-export-report="audit_logs">Audit log raporu</button>
    </div>
  `;
  report.prepend(box);
}

function exportHostnameIssues() {
  const rows = hostnameRows();
  downloadCsv("hostname-kontrol-raporu.csv", ["sorun", "sicil", "isim", "hostname", "proje", "lokasyon"], rows, (row) => [
    row.hostnameIssue,
    row.sicil || row.id || "",
    row.isim || row.isimSoyisim || "",
    row.pcHostname || "",
    row.proje || "",
    row.lokasyon || ""
  ]);
}

function exportReport(type) {
  const merged = mergedDashboardRows();
  const commonHeaders = ["sicil", "isim", "proje", "lokasyon", "tl", "telefon", "hostname", "durum"];
  const commonRow = (row) => [
    row.sicil || row.id || "",
    personNameOf(row),
    row.proje || "",
    row.lokasyon || row.il || "",
    row.tl || "",
    row.record?.telefonNo || row.record?.telefon || row.telefonNo || row.telefon || "",
    row.record?.pcHostname || "",
    row.status || ""
  ];
  if (type === "active_personnel") {
    const rows = merged.filter((row) => row.active !== false && row.aktif !== false && !["resigned", "archived", "istifa"].includes(String(row.status || row.durum || "").toLowerCase()));
    downloadCsv("aktif-personel.csv", commonHeaders, rows, commonRow);
  }
  if (type === "done") downloadCsv("envanter-dolduranlar.csv", commonHeaders, merged.filter((row) => row.record), commonRow);
  if (type === "waiting") downloadCsv("envanter-bekleyenler.csv", commonHeaders, merged.filter((row) => !row.record), commonRow);
  if (type === "missing_hostname") downloadCsv("eksik-hostname.csv", ["sicil", "isim", "proje", "lokasyon"], hostnameRows().filter((row) => row.hostnameIssue === "Boş hostname"), (row) => [row.sicil || row.id || "", row.isim || "", row.proje || "", row.lokasyon || ""]);
  if (type === "hostname_mismatch") exportHostnameIssues();
  if (type === "second_login") {
    const rows = dashboardRows.approvals.filter((row) => row.type === "second_login" && row.status === "pending");
    downloadCsv("ikinci-giris-onayi-bekleyenler.csv", ["sicil", "isim", "tarih", "aciklama"], rows, (row) => [row.sicil || "", row.isim || "", fmt(row.createdAt), row.reason || ""]);
  }
  if (type === "audit_logs") {
    downloadCsv("audit-log-raporu.csv", ["action", "sicil", "userRole", "performedBy", "timestamp", "oldValue", "newValue", "result"], dashboardRows.logs, (row) => [
      row.action || "",
      row.sicil || row.target || "",
      row.userRole || "",
      row.performedBy || row.admin_id || "",
      fmt(row.timestamp || row.createdAt || row.islem_tarihi),
      row.oldValue || "",
      row.newValue || row.detail || row.islem_detayi || "",
      row.result || ""
    ]);
  }
}

function table(headers, rows, rowFn) {
  const body = rows.map((row) => `<tr>${rowFn(row).map((cell) => `<td>${cell ?? ""}</td>`).join("")}</tr>`).join("");
  $("approvalTable").innerHTML = `<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>${body}`;
}

function fmt(value) {
  if (!value) return "";
  const date = value.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("tr-TR");
}

function approvalLabel(type) {
  return {
    second_login: "İkinci Giriş",
    resignation: "İstifa",
    pdf_regeneration: "PDF Yeniden Oluşturma"
  }[type] || type || "";
}

function renderApprovals() {
  table(["Tarih", "Tip", "Sicil", "Durum", "Açıklama", "İşlem Açıklaması", "İşlem"], approvalRows, (row) => [
    fmt(row.createdAt),
    approvalLabel(row.type),
    row.sicil || "",
    row.status || "pending",
    row.reason || "",
    canMaster() && row.status === "pending" ? `<input class="approval-note" data-note-for="${row.id}" placeholder="Açıklama zorunlu">` : row.decisionNote || "",
    canMaster() && row.status === "pending"
      ? `<div class="approval-actions"><button class="tinyAction" data-approve-id="${row.id}">Onayla</button><button class="tinyAction danger" data-reject-id="${row.id}">Reddet</button></div>`
      : ""
  ]);
}

function renderInventoryManager() {
  const headers = ["Sicil", "İsim", "Telefon", "Hostname", "Model", "Seri No", "Kulaklık", "Durum", "İşlem"];
  const rows = inventoryManageRows.slice(0, 100);
  const body = rows.map((row) => `
    <tr>
      <td>${row.sicil || row.id || ""}</td>
      <td>${row.isim || ""}</td>
      <td>${row.telefonNo || row.telefon || ""}</td>
      <td>${row.pcHostname || ""}</td>
      <td>${row.model || ""}</td>
      <td>${row.seriNo || ""}</td>
      <td>${row.kulaklikMarka || ""}</td>
      <td>${row.cihazDurumu || row.status || "Aktif"}</td>
      <td>
        <button class="tinyAction" data-edit-inventory="${row.id}">Düzenle</button>
        <button class="tinyAction gray" data-archive-inventory="${row.id}">Arşivle</button>
        <button class="tinyAction danger" data-delete-inventory="${row.id}">Sil</button>
      </td>
    </tr>
  `).join("");
  $("inventoryManageTable").innerHTML = `<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>${body}`;
}

function renderAccessCodes() {
  const rows = accessCodeRows.slice(0, 100);
  const body = rows.map((row) => `
    <tr>
      <td>${row.sicil || row.id || ""}</td>
      <td>${row.codePreview || ""}</td>
      <td>${row.active === false ? "Pasif" : row.used ? "Kullanıldı" : "Aktif"}</td>
      <td>${fmt(row.expiresAt)}</td>
      <td>${row.createdBy || ""}</td>
      <td>
        <button class="tinyAction" data-regenerate-code="${row.sicil || row.id}">Yeniden Üret</button>
        <button class="tinyAction danger" data-disable-code="${row.sicil || row.id}">Pasif Yap</button>
      </td>
    </tr>
  `).join("");
  $("accessCodesTable").innerHTML = `<tr><th>Sicil</th><th>Kod</th><th>Durum</th><th>Son Geçerlilik</th><th>Oluşturan</th><th>İşlem</th></tr>${body}`;
}

function generatePlainCode() {
  const number = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return `32NET-${String(number).padStart(6, "0")}`;
}

function maskCode(code) {
  return `${code.slice(0, 6)}****${code.slice(-2)}`;
}

function expiresAtDate() {
  return new Date(Date.now() + 15 * 60 * 1000);
}

function personNameOf(person) {
  return person?.isim || person?.adSoyad || "";
}

function isFilledPerson(person) {
  return person.inventorySubmitted === true || Boolean(inventoryManageRows.find((row) => normalizeSicil(row.sicil || row.id) === normalizeSicil(person.sicil || person.id)));
}

async function writeAccessCode(person, code, expiresAt) {
  const sicil = normalizeSicil(person.sicil || person.sicilNo || person.id);
  await setDoc(doc(db, "accessCodes", sicil), {
    sicil,
    codeHash: await sha256(code),
    codePreview: maskCode(code),
    createdBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp(),
    expiresAt,
    used: false,
    usedAt: null,
    usedBy: "",
    purpose: "inventory_login",
    active: true
  });
  await logAudit("access_code_generate", sicil, "success", `Envanter giriş kodu üretildi: ${maskCode(code)}`);
  return { sicil, isim: personNameOf(person), code, expiresAt: expiresAt.toLocaleString("tr-TR") };
}

async function generateForPerson(person) {
  const code = generatePlainCode();
  return writeAccessCode(person, code, expiresAtDate());
}

async function generateSingleCode() {
  const sicil = normalizeSicil($("codeSicil")?.value || "");
  if (!sicil) {
    codeMsg("Sicil girin.", false);
    return;
  }
  const snap = await getDoc(doc(db, "personeller", sicil));
  if (!snap.exists()) {
    codeMsg("Personel bulunamadı.", false);
    return;
  }
  const person = { id: snap.id, ...snap.data() };
  if (!inAddonScope(person)) {
    codeMsg("Bu personel için kod üretme yetkiniz yok.", false);
    return;
  }
  const row = await generateForPerson(person);
  generatedCodeRows = [row];
  showGeneratedCodes();
  codeMsg("Kod üretildi. Kod sadece bu ekranda bir kez görünür.");
  await loadAccessCodes();
}

async function generateBulkCodes() {
  const snap = await getDocs(collection(db, "personeller"));
  const people = snap.docs
    .map((item) => ({ id: item.id, ...item.data() }))
    .filter(inAddonScope)
    .filter((person) => person.active !== false && person.aktif !== false)
    .filter((person) => !["resigned", "archived", "istifa"].includes(String(person.status || person.durum || "").toLowerCase()))
    .filter((person) => !isFilledPerson(person));
  generatedCodeRows = [];
  for (const person of people) {
    generatedCodeRows.push(await generateForPerson(person));
  }
  showGeneratedCodes();
  codeMsg(`${generatedCodeRows.length} personel için kod üretildi.`);
  await loadAccessCodes();
}

function showGeneratedCodes() {
  const box = $("generatedCodes");
  if (!box) return;
  box.hidden = !generatedCodeRows.length;
  box.innerHTML = generatedCodeRows.map((row) => `<code>${row.sicil}; ${row.isim}; ${row.code}; ${row.expiresAt}</code>`).join("");
}

function downloadGeneratedCodes() {
  if (!generatedCodeRows.length) {
    codeMsg("İndirilecek yeni üretilmiş kod yok.", false);
    return;
  }
  const header = "sicil;isim;kod;expiresAt";
  const csv = [header].concat(generatedCodeRows.map((row) => [row.sicil, row.isim, row.code, row.expiresAt].map((value) => `"${String(value || "").replaceAll('"', '""')}"`).join(";"))).join("\n");
  const blob = new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "envanter-giris-kodlari.csv";
  link.click();
  URL.revokeObjectURL(url);
}

async function copyGeneratedCodes() {
  if (!generatedCodeRows.length) {
    codeMsg("Kopyalanacak yeni üretilmiş kod yok.", false);
    return;
  }
  const text = generatedCodeRows.map((row) => `${row.sicil}; ${row.isim}; ${row.code}; ${row.expiresAt}`).join("\n");
  await navigator.clipboard?.writeText(text);
  codeMsg("Yeni üretilmiş kodlar panoya kopyalandı.");
}

async function unblockLoginCodeLimit(rawSicil) {
  const sicil = normalizeSicil(rawSicil);
  if (!sicil) {
    codeMsg("Engel kaldırmak için sicil girin.", false);
    return;
  }
  await updateDoc(doc(db, "personeller", sicil), {
    loginCodeSendCount: 0,
    loginCodeBlocked: false,
    loginCodeAdminApprovalRequired: false,
    nextLoginCodeAvailableAt: null,
    updatedAt: serverTimestamp()
  });
  await logAudit("login_code_unblock", sicil, "success", "Kod gönderme engeli admin tarafından kaldırıldı.");
  codeMsg("Kod gönderme engeli kaldırıldı.");
}

async function disableAccessCode(sicil) {
  const id = normalizeSicil(sicil);
  await updateDoc(doc(db, "accessCodes", id), {
    active: false,
    disabledBy: addonAdmin?.sicil || "",
    disabledAt: serverTimestamp()
  });
  await logAudit("access_code_disable", id, "success", "Envanter giriş kodu pasif yapıldı.");
  codeMsg("Kod pasif yapıldı.");
  await loadAccessCodes();
}

function enhanceMainInventoryTable() {
  const table = $("envanterTable");
  if (!table || !inventoryManageRows.length) return;

  const header = table.querySelector("tr");
  if (header && !header.dataset.extendedActions) {
    const th = document.createElement("th");
    th.textContent = "İşlem";
    header.appendChild(th);
    header.dataset.extendedActions = "true";
  }

  [...table.querySelectorAll("tr")].slice(1).forEach((tr) => {
    if (tr.dataset.extendedActions) return;
    const sicil = tr.children[0]?.textContent?.trim();
    const record = inventoryManageRows.find((item) => item.id === sicil || item.sicil === sicil);
    const td = document.createElement("td");
    td.innerHTML = record
      ? `<button class="tinyAction" data-edit-inventory="${record.id}">Düzenle</button> <button class="tinyAction gray" data-archive-inventory="${record.id}">Arşivle</button> <button class="tinyAction danger" data-delete-inventory="${record.id}">Sil</button>`
      : "";
    tr.appendChild(td);
    tr.dataset.extendedActions = "true";
  });
}

function fillInventoryEditor(id) {
  const row = inventoryManageRows.find((item) => item.id === id);
  if (!row) return;
  $("invEditSicil").value = row.id || row.sicil || "";
  $("invEditIsim").value = row.isim || "";
  $("invEditTelefonNo").value = row.telefonNo || row.telefon || "";
  $("invEditPcTuru").value = row.pcTuru || "";
  $("invEditPcHostname").value = row.pcHostname || "";
  $("invEditModel").value = row.model || "";
  $("invEditSeriNo").value = row.seriNo || "";
  $("invEditMonitorMarka").value = row.monitorMarka || "";
  $("invEditMonitorSeri").value = row.monitorSeri || "";
  $("invEditKlavyeMarka").value = row.klavyeMarka || "";
  $("invEditKlavyeSeri").value = row.klavyeSeri || "";
  $("invEditMouseMarka").value = row.mouseMarka || "";
  $("invEditMouseSeri").value = row.mouseSeri || "";
  $("invEditKulaklikMarka").value = row.kulaklikMarka || "";
  $("invEditKulaklikSeri").value = row.kulaklikSeri || "";
  $("invEditCihazDurumu").value = row.cihazDurumu || "";
  $("invEditNote").value = "";
  inventoryMsg("Kayıt düzenleme alanına alındı.");
}

function clearInventoryEditor() {
  [
    "invEditSicil", "invEditIsim", "invEditTelefonNo", "invEditPcTuru", "invEditPcHostname", "invEditModel", "invEditSeriNo",
    "invEditMonitorMarka", "invEditMonitorSeri", "invEditKlavyeMarka", "invEditKlavyeSeri",
    "invEditMouseMarka", "invEditMouseSeri", "invEditKulaklikMarka", "invEditKulaklikSeri",
    "invEditCihazDurumu", "invEditNote"
  ].forEach((id) => { if ($(id)) $(id).value = ""; });
  inventoryMsg("");
}

async function saveInventoryEdit() {
  const id = $("invEditSicil")?.value || "";
  const note = String($("invEditNote")?.value || "").trim();
  const existingRow = inventoryManageRows.find((row) => row.id === id || row.sicil === id);
  if (!id) {
    inventoryMsg("Önce düzenlenecek envanter kaydını seçin.", false);
    return;
  }
  if (!canIT()) {
    inventoryMsg("Envanter düzeltme Master Admin veya IT Personeli tarafından yapılabilir.", false);
    return;
  }
  if (!note) {
    inventoryMsg("Düzeltme açıklaması zorunludur.", false);
    return;
  }

  const payload = {
    isim: $("invEditIsim").value.trim(),
    telefonNo: $("invEditTelefonNo").value.trim(),
    telefon: $("invEditTelefonNo").value.trim(),
    pcTuru: $("invEditPcTuru").value.trim(),
    pcHostname: normalizeHostname($("invEditPcHostname").value),
    model: $("invEditModel").value.trim(),
    seriNo: $("invEditSeriNo").value.trim(),
    monitorMarka: $("invEditMonitorMarka").value.trim(),
    monitorSeri: $("invEditMonitorSeri").value.trim(),
    klavyeMarka: $("invEditKlavyeMarka").value.trim(),
    klavyeSeri: $("invEditKlavyeSeri").value.trim(),
    mouseMarka: $("invEditMouseMarka").value.trim(),
    mouseSeri: $("invEditMouseSeri").value.trim(),
    kulaklikMarka: $("invEditKulaklikMarka").value.trim(),
    kulaklikSeri: $("invEditKulaklikSeri").value.trim(),
    cihazDurumu: $("invEditCihazDurumu").value,
    updatedBy: addonAdmin?.sicil || "",
    updateNote: note,
    updatedAt: serverTimestamp()
  };
  const duplicateHostname = inventoryManageRows.find((row) =>
    normalizeHostname(row.pcHostname) === payload.pcHostname
    && normalizeSicil(row.sicil || row.id) !== normalizeSicil(id)
  );
  if (payload.pcHostname && duplicateHostname) {
    inventoryMsg(`Bu PC adı başka bir personele atanmış: ${payload.pcHostname}`, false);
    return;
  }

  await updateDoc(doc(db, "envanterKayitlari", id), payload);
  if (payload.pcHostname && normalizeHostname(existingRow?.pcHostname) !== payload.pcHostname) {
    await logAudit("pc_hostname_change", id, "success", `${normalizeHostname(existingRow?.pcHostname) || "BOŞ"} -> ${payload.pcHostname}. ${note}`);
  }
  await logAudit("inventory_update", id, "success", note);
  inventoryMsg("Envanter kaydı güncellendi.");
  await loadInventoryManager();
  await window.loadData?.();
}

async function archiveInventory(id) {
  if (!canMaster()) {
    inventoryMsg("Envanter arşivleme sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const note = String($("invEditNote")?.value || "").trim() || "Admin tarafından aktif envanter kaydı arşivlendi.";
  const snap = await getDoc(doc(db, "envanterKayitlari", id));
  if (!snap.exists()) {
    inventoryMsg("Envanter kaydı bulunamadı.", false);
    return;
  }
  const data = snap.data();
  const archiveId = `${id}_${Date.now()}`;
  await setDoc(doc(db, "envanterArsiv", archiveId), {
    ...data,
    originalId: id,
    archived: true,
    archiveReason: note,
    archivedBy: addonAdmin?.sicil || "",
    archivedAt: serverTimestamp()
  });
  await deleteDoc(doc(db, "envanterKayitlari", id));
  await deleteMirroredInventoryRecords(data.sicil || id);

  const personId = data.sicil || id;
  await updateDoc(doc(db, "personeller", personId), {
    inventorySubmitted: false,
    appAccess: true,
    secondLoginRequiresApproval: false,
    masterApprovalStatus: "none",
    updatedAt: serverTimestamp()
  }).catch(() => {});

  await logAudit("inventory_archive_delete", id, "success", note);
  inventoryMsg("Aktif envanter kaydı arşivlendi ve listeden kaldırıldı.");
  clearInventoryEditor();
  await loadInventoryManager();
  await window.loadData?.();
}

async function archiveSelectedInventory() {
  const id = $("invEditSicil")?.value || "";
  if (!id) {
    inventoryMsg("Önce arşivlenecek envanter kaydını seçin.", false);
    return;
  }
  await archiveInventory(id);
}

async function deleteMirroredInventoryRecords(sicil) {
  const normalized = normalizeSicil(sicil);
  if (!normalized) return [];
  const snapshots = await Promise.allSettled([
    getDocs(query(collection(db, "inventory_records"), where("legacyRecordId", "==", normalized))),
    getDocs(query(collection(db, "inventory_records"), where("sicil", "==", normalized)))
  ]);
  const refs = new Map();
  snapshots.forEach((result) => {
    if (result.status !== "fulfilled") return;
    result.value.docs.forEach((item) => refs.set(item.ref.path, item.ref));
  });
  await Promise.all([...refs.values()].map((ref) => deleteDoc(ref)));
  return [...refs.keys()];
}

async function deleteInventoryRecordAdmin(id) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    inventoryMsg("Envanter silme sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const normalized = normalizeSicil(id);
  if (!normalized) {
    inventoryMsg("Silinecek envanter kaydı seçilemedi.", false);
    return;
  }
  if (!confirm("Bu envanter kaydını kalıcı olarak silmek istiyor musunuz?")) return;

  const ref = doc(db, "envanterKayitlari", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    inventoryMsg("Envanter kaydı bulunamadı.", false);
    await loadInventoryManager();
    await window.loadData?.();
    return;
  }

  const oldData = snap.data();
  await deleteDoc(ref);
  const deletedMirrors = await deleteMirroredInventoryRecords(oldData?.sicil || normalized);
  await Promise.allSettled([
    logAudit("inventory_delete", normalized, "success", `Admin Web kalıcı silme. Mirror: ${deletedMirrors.length}`, JSON.stringify(oldData), ""),
    addDoc(collection(db, "logs"), {
      action: "DELETE_INVENTORY",
      inventoryId: normalized,
      sicil: oldData?.sicil || normalized,
      deletedBy: addonAdmin?.sicil || "",
      deletedAt: new Date().toISOString(),
      sourceCollection: "envanterKayitlari",
      deletedMirrors,
      timestamp: serverTimestamp()
    }),
    addDoc(collection(db, "activityLogs"), {
      action: "DELETE_INVENTORY",
      inventoryId: normalized,
      sicil: oldData?.sicil || normalized,
      deletedBy: addonAdmin?.sicil || "",
      deletedAt: new Date().toISOString(),
      sourceCollection: "envanterKayitlari",
      deletedMirrors,
      timestamp: serverTimestamp()
    })
  ]);
  inventoryMsg("Envanter kaydı kalıcı olarak silindi.");
  clearInventoryEditor();
  await loadInventoryManager();
  await window.loadData?.();
}

async function createResignationRequest() {
  const sicil = normalizeSicil($("resignationSicil")?.value || "");
  const reason = String($("resignationNote")?.value || "").trim();
  if (!addonAdmin) await refreshAddonAdmin();
  if (!canLocal()) {
    msg("İstifa talebi sadece Master veya Lokal Admin tarafından açılabilir.", false);
    return;
  }
  if (!sicil || !reason) {
    msg("Sicil ve işlem açıklaması zorunludur.", false);
    return;
  }

  const personRef = doc(db, "personeller", sicil);
  const personSnap = await getDoc(personRef);
  if (!personSnap.exists()) {
    msg("Personel bulunamadı.", false);
    return;
  }

  await updateDoc(personRef, {
    status: "resignation_pending",
    resignationRequested: true,
    resignationRequestedBy: addonAdmin?.sicil || "",
    resignationRequestedAt: serverTimestamp(),
    resignationApprovalStatus: "pending",
    updatedAt: serverTimestamp()
  });

  await addDoc(collection(db, "approvalRequests"), {
    type: "resignation",
    sicil,
    reason,
    status: "pending",
    requestedBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp()
  });

  await logAudit("resignation_requested", sicil, "pending", reason);
  msg("İstifa talebi onay kuyruğuna alındı.");
  $("resignationSicil").value = "";
  $("resignationNote").value = "";
  await loadApprovals();
  await window.loadData?.();
}

async function approveRequest(id, approved) {
  if (!canMaster()) {
    msg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const note = String(document.querySelector(`[data-note-for="${id}"]`)?.value || "").trim();
  if (!note) {
    msg("Onay/red açıklaması zorunludur.", false);
    return;
  }

  const item = approvalRows.find((row) => row.id === id);
  if (!item) return;
  const status = approved ? "approved" : "rejected";

  await updateDoc(doc(db, "approvalRequests", id), {
    status,
    decisionNote: note,
    decidedBy: addonAdmin.sicil,
    decidedAt: serverTimestamp()
  });

  if (item.type === "second_login") {
    const personSnap = await getDoc(doc(db, "personeller", item.sicil)).catch(() => null);
    const previousAccess = personSnap?.exists?.() ? personSnap.data().appAccess : "";
    await updateDoc(doc(db, "personeller", item.sicil), {
      appAccess: approved,
      secondLoginRequiresApproval: !approved,
      masterApprovalStatus: status,
      updatedAt: serverTimestamp()
    });
    await logAudit("app_access_update", item.sicil, status, note, String(previousAccess), String(approved));
  }

  if (item.type === "resignation") {
    await updateDoc(doc(db, "personeller", item.sicil), approved ? {
      active: false,
      aktif: false,
      appAccess: false,
      status: "resigned",
      archived: true,
      resignationApprovalStatus: "approved",
      resignationApprovedBy: addonAdmin.sicil,
      resignationApprovedAt: serverTimestamp(),
      offboardingProcessed: false,
      updatedAt: serverTimestamp()
    } : {
      active: true,
      aktif: true,
      appAccess: true,
      status: "active",
      resignationApprovalStatus: "rejected",
      resignationApprovedBy: addonAdmin.sicil,
      resignationApprovedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  if (item.type === "pdf_regeneration") {
    await updateDoc(doc(db, "personeller", item.sicil), {
      pdfRegenerationApprovalStatus: status,
      pdfRegenerationApprovedBy: addonAdmin.sicil,
      pdfRegenerationApprovedAt: serverTimestamp(),
      offboardingProcessed: approved ? false : true,
      updatedAt: serverTimestamp()
    });
  }

  if (item.type === "login_code_unblock") {
    await updateDoc(doc(db, "personeller", item.sicil), approved ? {
      loginCodeSendCount: 0,
      loginCodeBlocked: false,
      loginCodeAdminApprovalRequired: false,
      nextLoginCodeAvailableAt: null,
      masterApprovalStatus: "approved",
      updatedAt: serverTimestamp()
    } : {
      loginCodeBlocked: true,
      loginCodeAdminApprovalRequired: true,
      masterApprovalStatus: "rejected",
      updatedAt: serverTimestamp()
    });
  }

  await logAudit(`approval_${item.type}_${status}`, item.sicil, status, note);
  msg(`Talep ${approved ? "onaylandı" : "reddedildi"}.`);
  await loadApprovals();
  await window.loadData?.();
}

function personnelAdminMsg(text, ok = true) {
  const node = $("personelMsg");
  if (!node) return;
  node.textContent = text || "";
  node.className = text ? `msg ${ok ? "ok" : "err"}` : "msg";
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#096;");
}

function nameOfPersonnel(row) {
  return row?.isimSoyisim || row?.isim || row?.adSoyad || row?.adSoyadi || "";
}

function activeValue(row) {
  if (!row) return false;
  if (row.aktif === false || row.active === false || row.archived === true) return false;
  const status = normalizeText(row.status || row.durum || "");
  return !["PASIF", "PASSIVE", "ARCHIVED", "RESIGNED", "ISTIFA"].includes(status);
}

function passiveReasonPrompt(defaultReason = "Diğer") {
  const reason = prompt("Pasife alma nedeni yazın: İstifa, İşten çıkarılma, Proje değişikliği veya Diğer", defaultReason);
  return reason ? String(reason).trim() : "";
}

async function callAdminWorker(payload) {
  const endpoint = dashboardRows?.config?.workerEndpoint || dashboardRows?.config?.personnelWorkerEndpoint || DEFAULT_WORKER_ENDPOINT;
  if (!endpoint) return;
  await fetch(endpoint, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
}

function triggerAdminWorker(payload, onErrorAction = "admin_worker_failed") {
  callAdminWorker(payload).catch((error) => {
    logAudit(onErrorAction, payload?.personnelId || payload?.sicil || "", "failed", error.message);
  });
}

async function queuePassivePdfIfNeeded(sicil, person, reason) {
  if (normalizeText(reason) !== "ISTIFA") return;
  const eventId = `offboarding_${sicil}_${Date.now()}`;
  triggerAdminWorker({
    action: "setPersonnelPassive",
    personnelId: sicil,
    reason,
    admin_id: addonAdmin?.sicil || "",
    eventId
  }, "offboarding_endpoint_failed");
  await setDoc(doc(db, "offboarding_queue", eventId), {
    eventId,
    type: "personnel_passive_resignation",
    sicil,
    adSoyad: nameOfPersonnel(person),
    reason,
    status: "backend_triggered",
    requestedBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp()
  }, { merge: true });
  if (false) await setDoc(doc(db, "telegram_queue", eventId), {
    eventId,
    type: "offboarding_pdf_requested",
    action: "offboarding_pdf_requested",
    status: "pending",
    platform: "Admin Web",
    source: "admin_web",
    createdBy: addonAdmin?.sicil || "",
    createdAt: serverTimestamp(),
    text: `Personel istifa PDF süreci başlatıldı.\nSicil: ${sicil}\nAd Soyad: ${nameOfPersonnel(person)}\nİşlemi Yapan: ${addonAdmin?.sicil || ""}`
  }, { merge: true });
}

async function setPersonnelActiveStateAdmin(sicil, active) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    personnelAdminMsg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const normalized = normalizeSicil(sicil);
  const ref = doc(db, "personeller", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    personnelAdminMsg("Personel bulunamadı.", false);
    return;
  }
  const oldData = snap.data();
  let payload;
  let reason = "";
  if (active) {
    payload = {
      aktif: true,
      active: true,
      archived: false,
      status: "active",
      durum: "Aktif",
      appAccess: true,
      updatedAt: serverTimestamp(),
      updatedBy: addonAdmin?.sicil || ""
    };
  } else {
    reason = passiveReasonPrompt("Diğer");
    if (!reason) return;
    const resignation = normalizeText(reason) === "ISTIFA";
    payload = {
      aktif: false,
      active: false,
      appAccess: false,
      archived: true,
      status: resignation ? "resigned" : "archived",
      durum: resignation ? "İstifa" : "Pasif",
      passiveReason: reason,
      passiveAt: serverTimestamp(),
      passiveBy: addonAdmin?.sicil || "",
      updatedAt: serverTimestamp(),
      updatedBy: addonAdmin?.sicil || ""
    };
    if (resignation) {
      payload.offboardingProcessed = false;
      payload.offboardingRequestedBy = addonAdmin?.sicil || "";
      payload.offboardingRequestedAt = serverTimestamp();
    }
  }
  await setDoc(ref, payload, { merge: true });
  if (!active) await queuePassivePdfIfNeeded(normalized, { ...oldData, ...payload, sicil: normalized }, reason);
  await logAudit(active ? "personnel_set_active" : "personnel_set_passive", normalized, "success", reason, JSON.stringify(oldData), JSON.stringify(payload));
  personnelAdminMsg(active ? "Personel aktif yapıldı." : "Personel pasif yapıldı.");
  await window.loadData?.();
}

async function archivePersonnelAdmin(sicil) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    personnelAdminMsg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const normalized = normalizeSicil(sicil);
  const ref = doc(db, "personeller", normalized);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    personnelAdminMsg("Personel bulunamadı.", false);
    return;
  }
  const reason = passiveReasonPrompt("Diğer");
  if (!reason) return;
  const data = snap.data();
  const resignation = normalizeText(reason) === "ISTIFA";
  await setDoc(doc(db, "personelArsiv", normalized), {
    ...data,
    sicil: normalized,
    originalId: snap.id,
    archiveReason: reason,
    archivedBy: addonAdmin?.sicil || "",
    archivedAt: serverTimestamp(),
    status: resignation ? "resigned" : "archived",
    active: false,
    aktif: false
  }, { merge: true });
  const payload = {
    active: false,
    aktif: false,
    archived: true,
    appAccess: false,
    status: resignation ? "resigned" : "archived",
    durum: resignation ? "İstifa" : "Pasif",
    passiveReason: reason,
    archivedBy: addonAdmin?.sicil || "",
    archivedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    updatedBy: addonAdmin?.sicil || ""
  };
  if (resignation) {
    payload.offboardingProcessed = false;
    payload.offboardingRequestedBy = addonAdmin?.sicil || "";
    payload.offboardingRequestedAt = serverTimestamp();
  }
  await setDoc(ref, payload, { merge: true });
  await queuePassivePdfIfNeeded(normalized, { ...data, sicil: normalized }, reason);
  await logAudit("personnel_archive", normalized, "success", reason, JSON.stringify(data), JSON.stringify(payload));
  personnelAdminMsg("Personel arşive alındı.");
  await loadPersonnelArchive();
  await window.loadData?.();
}

async function hasInventoryForPersonnelAdmin(sicil) {
  const normalized = normalizeSicil(sicil);
  const legacySnap = await getDoc(doc(db, "envanterKayitlari", normalized)).catch(() => null);
  if (legacySnap?.exists?.()) return true;
  const sharedSnap = await getDocs(query(collection(db, "inventory_records"), where("sicil", "==", normalized))).catch(() => null);
  if (sharedSnap && !sharedSnap.empty) return true;
  const legacyQuerySnap = await getDocs(query(collection(db, "envanterKayitlari"), where("sicil", "==", normalized))).catch(() => null);
  return Boolean(legacyQuerySnap && !legacyQuerySnap.empty);
}

async function deletePersonnelAdmin(sicil) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    personnelAdminMsg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const normalized = normalizeSicil(sicil);
  if (!confirm("Bu personeli kalıcı olarak silmek istiyor musunuz?")) return;
  if (await hasInventoryForPersonnelAdmin(normalized)) {
    if (!confirm("Bu personele ait envanter kayıtları olabilir. Yine de silinsin mi?")) return;
  }
  const ref = doc(db, "personeller", normalized);
  const snap = await getDoc(ref);
  await deleteDoc(ref);
  await logAudit("personnel_delete", normalized, "success", "", snap.exists() ? JSON.stringify(snap.data()) : "", "");
  personnelAdminMsg("Personel kalıcı olarak silindi.");
  await window.loadData?.();
}

async function restoreArchivedPersonnelAdmin(id) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    personnelAdminMsg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  const snap = await getDoc(doc(db, "personelArsiv", id));
  if (!snap.exists()) {
    personnelAdminMsg("Arşiv kaydı bulunamadı.", false);
    return;
  }
  const data = snap.data();
  const sicil = normalizeSicil(data.sicil || data.originalId || id);
  await setDoc(doc(db, "personeller", sicil), {
    ...data,
    sicil,
    active: true,
    aktif: true,
    archived: false,
    status: "active",
    durum: "Aktif",
    appAccess: true,
    restoredBy: addonAdmin?.sicil || "",
    restoredAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  }, { merge: true });
  await deleteDoc(doc(db, "personelArsiv", id));
  await logAudit("personnel_archive_restore", sicil, "success", "");
  personnelAdminMsg("Arşiv kaydı geri alındı.");
  await loadPersonnelArchive();
  await window.loadData?.();
}

async function deleteArchivedPersonnelAdmin(id) {
  await refreshAddonAdmin();
  if (!canMaster()) {
    personnelAdminMsg("Bu işlem sadece Master Admin tarafından yapılabilir.", false);
    return;
  }
  if (!confirm("Bu arşiv kaydını kalıcı olarak silmek istiyor musunuz?")) return;
  const snap = await getDoc(doc(db, "personelArsiv", id));
  await deleteDoc(doc(db, "personelArsiv", id));
  await logAudit("personnel_archive_delete", id, "success", "", snap.exists() ? JSON.stringify(snap.data()) : "", "");
  personnelAdminMsg("Arşiv kaydı silindi.");
  await loadPersonnelArchive();
}

function ensurePersonnelArchivePanel() {
  if ($("personnelArchivePanel")) return;
  const page = $("personel");
  const section = document.createElement("div");
  section.id = "personnelArchivePanel";
  section.className = "glass tableCard";
  section.innerHTML = `
    <div class="cardHeader">
      <h2>Personel Arşivi</h2>
      <button id="refreshPersonnelArchiveBtn" class="primary" type="button">Yenile</button>
    </div>
    <div class="tableWrap"><table id="personnelArchiveTable"></table></div>
  `;
  page?.appendChild(section);
  $("refreshPersonnelArchiveBtn")?.addEventListener("click", loadPersonnelArchive);
}

function renderPersonnelArchivePanel() {
  ensurePersonnelArchivePanel();
  const table = $("personnelArchiveTable");
  if (!table) return;
  const q = normalizeText($("searchPersonel")?.value || "");
  const rows = archivedPersonnelRows
    .filter((row) => !q || normalizeText([row.sicil, nameOfPersonnel(row), row.proje, row.lokasyon, row.tl, row.archiveReason, row.passiveReason].join(" ")).includes(q))
    .slice(0, 200);
  table.innerHTML = `
    <tr><th>Sicil</th><th>İsim Soyisim</th><th>Proje</th><th>Lokasyon</th><th>Neden</th><th>Arşiv Tarihi</th><th>İşlemler</th></tr>
    ${rows.map((row) => {
      const archiveId = escapeAttr(row.id || row.sicil || "");
      return `<tr>
        <td>${escapeHtml(row.sicil || row.id || "")}</td>
        <td>${escapeHtml(nameOfPersonnel(row))}</td>
        <td>${escapeHtml(row.proje || "")}</td>
        <td>${escapeHtml(row.lokasyon || "")}</td>
        <td>${escapeHtml(row.archiveReason || row.passiveReason || "")}</td>
        <td>${escapeHtml(fmt(row.archivedAt || row.passiveAt || row.updatedAt))}</td>
        <td><button class="iconBtn edit" data-admin-archive-restore="${archiveId}">↩</button><button class="iconBtn trash" data-admin-archive-delete="${archiveId}">🗑</button></td>
      </tr>`;
    }).join("")}
  `;
}

async function loadPersonnelArchive() {
  ensurePersonnelArchivePanel();
  const snap = await getDocs(query(collection(db, "personelArsiv"), orderBy("archivedAt", "desc"))).catch(async () => getDocs(collection(db, "personelArsiv")));
  archivedPersonnelRows = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
  renderPersonnelArchivePanel();
}

function enhancePersonnelTable() {
  const table = $("personelTable");
  if (!table) return;
  [...table.querySelectorAll("tr")].slice(1).forEach((row) => {
    const cells = row.querySelectorAll("td");
    if (cells.length < 8) return;
    const sicil = normalizeSicil(cells[0].textContent || "");
    if (!sicil) return;
    const isActive = !normalizeText(cells[6].textContent || "").includes("PASIF");
    const actions = cells[cells.length - 1];
    actions.innerHTML = `
      <button class="iconBtn edit" data-admin-person-edit="${escapeAttr(sicil)}" title="Düzenle">✎</button>
      ${isActive
        ? `<button class="iconBtn" style="background:#f79009" data-admin-person-passive="${escapeAttr(sicil)}" title="Pasif Yap">⏸</button>`
        : `<button class="iconBtn" style="background:#12b76a" data-admin-person-active="${escapeAttr(sicil)}" title="Aktif Yap">▶</button>`}
      <button class="iconBtn" style="background:#7a5af8" data-admin-person-archive="${escapeAttr(sicil)}" title="Arşivle">▣</button>
      <button class="iconBtn trash" data-admin-person-delete="${escapeAttr(sicil)}" title="Sil">🗑</button>
    `;
  });
}

function wrapAdminRenderAll() {
  const original = window.renderAll;
  if (!original || original.__personnelFinalWrap) return;
  window.renderAll = (...args) => {
    const result = original(...args);
    queueMicrotask(() => {
      enhancePersonnelTable();
      renderPersonnelArchivePanel();
    });
    return result;
  };
  window.renderAll.__personnelFinalWrap = true;
}

function scheduleRealtimeReload() {
  if ($("app")?.style.display === "none") return;
  clearTimeout(realtimeReloadTimer);
  realtimeReloadTimer = setTimeout(async () => {
    await window.loadData?.();
    enhancePersonnelTable();
    renderPersonnelArchivePanel();
  }, 450);
}

function startAdminRealtimeSync() {
  if (!personnelRealtimeUnsub) {
    personnelRealtimeUnsub = onSnapshot(collection(db, "personeller"), scheduleRealtimeReload, (error) => console.warn("Personel realtime dinleme hatası", error));
  }
  if (!personnelArchiveUnsub) {
    personnelArchiveUnsub = onSnapshot(query(collection(db, "personelArsiv"), orderBy("archivedAt", "desc")), (snap) => {
      archivedPersonnelRows = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
      renderPersonnelArchivePanel();
    }, (error) => console.warn("Personel arşiv realtime dinleme hatası", error));
  }
  if (!inventoryRealtimeUnsub) {
    inventoryRealtimeUnsub = onSnapshot(query(collection(db, "envanterKayitlari"), orderBy("createdAt", "desc")), scheduleRealtimeReload, (error) => console.warn("Envanter realtime dinleme hatası", error));
  }
  if (!inventoryRecordsRealtimeUnsub) {
    inventoryRecordsRealtimeUnsub = onSnapshot(query(collection(db, "inventory_records"), orderBy("createdAt", "desc")), scheduleRealtimeReload, (error) => console.warn("Inventory records realtime dinleme hatası", error));
  }
  if (!nativeInventoryRealtimeUnsub) {
    nativeInventoryRealtimeUnsub = onSnapshot(collection(db, "inventory"), scheduleRealtimeReload, (error) => console.warn("Native inventory realtime dinleme hatası", error));
  }
}

function normalizeAdminSearchInputs() {
  ["searchPersonel", "searchHome", "searchEnvanter"].forEach((id) => {
    const input = $(id);
    if (!input || input.dataset.adminFinalBound) return;
    input.dataset.adminFinalBound = "1";
    input.setAttribute("autocomplete", "off");
    input.setAttribute("autocapitalize", "characters");
    input.setAttribute("autocorrect", "off");
    input.setAttribute("spellcheck", "false");
    input.addEventListener("input", (event) => {
      event.target.value = String(event.target.value || "").trimStart().toLocaleUpperCase("tr-TR");
    });
  });
}

function exposePersonnelActions() {
  window.removePersonnel = archivePersonnelAdmin;
  window.setPersonnelActiveStateAdmin = setPersonnelActiveStateAdmin;
  window.restoreArchivedPersonnelAdmin = restoreArchivedPersonnelAdmin;
}

async function initializeAddonPanel() {
  if ($("app")?.style.display === "none") return;
  await refreshAddonAdmin();
  wrapAdminRenderAll();
  normalizeAdminSearchInputs();
  exposePersonnelActions();
  ensureApprovalPage();
  ensureInventoryManager();
  ensureLoginMethodSettings();
  ensureNotificationReportSettings();
  ensureAdminApkUpdateSettings();
  ensureTelegramSettingsPage();
  ensureAddonDashboard();
  ensureHomeControlPanel();
  ensureHostnameReportPage();
  ensureSystemControlPage();
  ensurePersonnelArchivePanel();
  startAdminRealtimeSync();
  await loadApprovals();
  await loadPersonnelArchive();
  await loadInventoryManager();
  await loadAccessCodes();
  await loadLoginMethodSettings();
  await loadNotificationReportSettings();
  await loadAdminApkUpdateSettings();
  await window.loadTelegramSettings?.();
  await loadAddonDashboard();
  if (!inventoryPollTimer) {
    inventoryPollTimer = setInterval(enhanceMainInventoryTable, 1500);
  }
}

function wrapExistingLogin() {
  const originalLogin = window.login;
  if (!originalLogin || originalLogin.__extended) return;
  window.login = async (...args) => {
    await originalLogin(...args);
    await initializeAddonPanel();
  };
  window.login.__extended = true;
}

document.addEventListener("click", async (event) => {
  const target = event.target?.closest?.("[data-approve-id],[data-reject-id],[data-edit-inventory],[data-archive-inventory],[data-delete-inventory],[data-disable-code],[data-regenerate-code],[data-export-report],[data-home-nav],[data-home-nav-text],[data-home-action],[data-admin-person-edit],[data-admin-person-active],[data-admin-person-passive],[data-admin-person-archive],[data-admin-person-delete],[data-admin-archive-restore],[data-admin-archive-delete]") || event.target;
  const approveId = target?.dataset?.approveId;
  const rejectId = target?.dataset?.rejectId;
  const editInventory = target?.dataset?.editInventory;
  const archiveInventoryId = target?.dataset?.archiveInventory;
  const deleteInventoryId = target?.dataset?.deleteInventory;
  const disableCode = target?.dataset?.disableCode;
  const regenerateCode = target?.dataset?.regenerateCode;
  const exportReportType = target?.dataset?.exportReport;
  const homeNav = target?.dataset?.homeNav;
  const homeNavText = target?.dataset?.homeNavText;
  const homeAction = target?.dataset?.homeAction;
  const editPersonId = target?.dataset?.adminPersonEdit;
  const activePersonId = target?.dataset?.adminPersonActive;
  const passivePersonId = target?.dataset?.adminPersonPassive;
  const archivePersonId = target?.dataset?.adminPersonArchive;
  const deletePersonId = target?.dataset?.adminPersonDelete;
  const restoreArchiveId = target?.dataset?.adminArchiveRestore;
  const deleteArchiveId = target?.dataset?.adminArchiveDelete;
  if (approveId) await approveRequest(approveId, true);
  if (rejectId) await approveRequest(rejectId, false);
  if (editInventory) fillInventoryEditor(editInventory);
  if (archiveInventoryId) await archiveInventory(archiveInventoryId);
  if (deleteInventoryId) await deleteInventoryRecordAdmin(deleteInventoryId);
  if (editPersonId) window.editPersonnel?.(editPersonId);
  if (activePersonId) await setPersonnelActiveStateAdmin(activePersonId, true);
  if (passivePersonId) await setPersonnelActiveStateAdmin(passivePersonId, false);
  if (archivePersonId) await archivePersonnelAdmin(archivePersonId);
  if (deletePersonId) await deletePersonnelAdmin(deletePersonId);
  if (restoreArchiveId) await restoreArchivedPersonnelAdmin(restoreArchiveId);
  if (deleteArchiveId) await deleteArchivedPersonnelAdmin(deleteArchiveId);
  if (disableCode) await disableAccessCode(disableCode);
  if (regenerateCode) {
    $("codeSicil").value = regenerateCode;
    await generateSingleCode();
  }
  if (exportReportType) exportReport(exportReportType);
  if (homeNav) {
    const button = [...document.querySelectorAll(".nav button")].find((item) => item.getAttribute("onclick")?.includes(`'${homeNav}'`));
    if (button) window.showPage(homeNav, button);
  }
  if (homeNavText) {
    const button = [...document.querySelectorAll(".nav button")].find((item) => item.textContent.includes(homeNavText));
    button?.click();
  }
  if (homeAction === "template") {
    const button = [...document.querySelectorAll(".nav button")].find((item) => item.getAttribute("onclick")?.includes("'personel'"));
    if (button) window.showPage("personel", button);
    window.downloadPersonnelTemplate?.();
  }
});

window.addEventListener("admin-session-ready", () => {
  initializeAddonPanel().catch((error) => console.warn("Admin eklenti oturumu yenilenemedi", error));
});

ensureTelegramSettingsPage();
wrapExistingLogin();
if ($("app")?.style.display !== "none") {
  initializeAddonPanel().catch((error) => console.warn("Admin eklenti oturumu yenilenemedi", error));
}
