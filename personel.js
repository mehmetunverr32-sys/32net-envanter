import {
  db,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  addDoc,
  updateDoc,
  query,
  where,
  serverTimestamp,
  normalizeSicil,
  sicilCandidates,
  sha256
} from "./firebase.js?v=20260514-5";

const desktopModels = ["Aidata 3220", "Aidata 4150", "Technopc", "Aidata All-in-One"];
const laptopModels = ["HP G8", "Dell Vostro", "Casper", "Şahsi"];
const headsets = ["Jabra Evolve 20", "Jabra BIZ1500", "Accutone", "Sennheiser / EPOS", "Diğer"];
const serialSequenceBlacklist = ["123456", "234567", "345678", "456789", "987654", "876543", "765432", "654321"];
const deviceImages = {
  "Aidata 3220": "/assets/assets/aidata-3220.png",
  "Aidata 4150": "/assets/assets/aidata-4150.png",
  "Technopc": "/assets/assets/technopc.png",
  "Aidata All-in-One": "/assets/assets/aidata-all-in-one.png",
  "HP G8": "/assets/assets/hp-g8.png",
  "Dell Vostro": "/assets/assets/dell-vostro.png",
  "Casper": "/assets/assets/casper.png",
  "Şahsi": "/assets/assets/sahsi-laptop.png"
};
const headsetImages = {
  "Jabra Evolve 20": "/assets/assets/jabra-evolve-20.png",
  "Jabra BIZ1500": "/assets/assets/jabra-biz1500.png",
  "Accutone": "/assets/assets/accutone.png",
  "Sennheiser / EPOS": "/assets/assets/sennheiser-epos.png",
  "Diğer": "/assets/assets/diger-kulaklik.png"
};

let currentPerson = null;
let approvedRequest = null;
let currentAccessCodeId = "";
let codeCountdownTimer = null;
let appReady = false;
let configLoaded = false;
let appConfig = {
  loginMethod: "sicil_only",
  emailOtpEnabled: false,
  phoneOtpEnabled: false,
  otpFeatureVisible: false,
  otpRequired: false,
  whatsappNotificationsEnabled: false,
  whatsappProvider: "none",
  whatsappRecipientNumber: "",
  telegramNotificationsEnabled: false,
  telegramNotifyOnInventorySubmitSuccess: false,
  telegramNotifyOnInventorySubmitError: false,
  dailyReportEnabled: true,
  weeklyReportEnabled: true,
  monthlyReportEnabled: true,
  reportRecipientEmail: "",
  reportSendTime: "09:00"
};
const APP_VERSION = "1.0.2";
const PERSONEL_JS_VERSION = "20260518-3";
const LOGIN_SESSION_KEY = "32netInventoryLoginSession";
const DEFAULT_WORKER_ENDPOINT = "https://script.google.com/macros/s/AKfycbyMQKuOnf0E6j3i9sz-Gs0y-zMk4iR13qHOSOwXCCNImWRsXF9afllfGQr8JlVAz1oORA/exec";
const PERSONEL_APK_DEFAULT_URL = "https://envanter-72bf0.web.app/download/personnel/personel-envanter.apk";
const TEMP_TEST_SICILS = new Set(["P799589", "P100001"]);
const serialFields = ["seriNo", "monitorSeri", "klavyeSeri", "mouseSeri", "kulaklikSeri"];
const codeWaitSeconds = [10, 15, 60];
let inventorySubmitInProgress = false;

const el = (id) => document.getElementById(id);

function playAccessPortal({
  title = "Sicil Onaylandı",
  text = "Hoş geldiniz",
  mode = "open"
} = {}) {
  const portal = el("accessPortal");
  if (!portal) return Promise.resolve();
  el("accessPortalTitle").textContent = title;
  el("accessPortalText").textContent = text;
  portal.classList.remove("hidden", "is-opening", "is-closing");
  portal.classList.toggle("is-close-mode", mode === "close");
  void portal.offsetWidth;
  portal.classList.add(mode === "close" ? "is-closing" : "is-opening");
  const duration = mode === "close" ? 1900 : 1680;
  return new Promise((resolve) => {
    window.setTimeout(() => {
      portal.classList.add("hidden");
      portal.classList.remove("is-opening", "is-closing", "is-close-mode");
      resolve();
    }, duration);
  });
}

function message(id, text, type = "info") {
  const box = el(id);
  box.textContent = text;
  box.className = `message ${type}`;
}

function clearMessage(id) {
  const box = el(id);
  box.textContent = "";
  box.className = "message";
}

function setText(id, value) {
  const node = el(id);
  if (!node) return;
  node.textContent = value || "-";
}

function saveLoginSession(sicil, person) {
  sessionStorage.setItem(LOGIN_SESSION_KEY, JSON.stringify({
    loginCompleted: true,
    sicil,
    personId: person?.id || sicil,
    savedAt: Date.now()
  }));
}

function readLoginSession() {
  try {
    const data = JSON.parse(sessionStorage.getItem(LOGIN_SESSION_KEY) || "{}");
    return data?.loginCompleted && data?.sicil ? data : null;
  } catch {
    return null;
  }
}

function resetLoginSession() {
  sessionStorage.removeItem(LOGIN_SESSION_KEY);
}

function resetSicilInput() {
  const input = el("sicil");
  if (!input) return;
  input.value = "";
  input.defaultValue = "";
  input.placeholder = "";
  input.removeAttribute("placeholder");
  input.setAttribute("autocomplete", "new-password");
  input.readOnly = false;
}

function uppercaseSicilInput(input = el("sicil")) {
  if (!input) return "";
  const current = String(input.value || "");
  const next = current.toUpperCase();
  if (current !== next) {
    const start = input.selectionStart;
    const end = input.selectionEnd;
    input.value = next;
    if (typeof input.setSelectionRange === "function" && start !== null && end !== null) {
      input.setSelectionRange(start, end);
    }
  }
  return input.value;
}

function normalizedSicilFromInput() {
  const input = el("sicil");
  uppercaseSicilInput(input);
  const sicil = normalizeSicil(input?.value || "");
  if (input && sicil) input.value = sicil;
  return sicil;
}

function enforceBlankSicilInput() {
  resetSicilInput();
  [50, 250, 800, 1500].forEach((delay) => {
    window.setTimeout(() => {
      if (document.activeElement !== el("sicil")) resetSicilInput();
    }, delay);
  });
}

function launchParams() {
  return new URLSearchParams(window.location.search || "");
}

function shouldResetLoginFromUrl() {
  const params = launchParams();
  const explicitReset = params.get("resetLogin") === "1";
  const explicitBlankSicil = params.has("sicil") && !String(params.get("sicil") || "").trim();
  return explicitReset || explicitBlankSicil;
}

function sicilFromUrl() {
  const params = launchParams();
  if (!params.has("sicil")) return "";
  return normalizeSicil(params.get("sicil") || "");
}

function showLoading() {
  el("appLoading")?.classList.add("hidden");
  el("lookupCard")?.classList.remove("hidden");
  el("personInfoCard")?.classList.add("hidden");
  el("inventoryForm")?.classList.add("hidden");
  el("thanksScreen")?.classList.add("hidden");
}

function hideLoading() {
  el("appLoading")?.classList.add("hidden");
}

function showLoginPanel() {
  hideLoading();
  el("lookupCard").classList.remove("hidden");
}

function hideLoginPanel() {
  el("lookupCard").classList.add("hidden");
}

function showVerifiedInventoryOnly() {
  hideLoading();
  hideLoginPanel();
  el("personInfoCard").classList.add("hidden");
  el("inventoryForm").classList.remove("hidden");
  el("thanksScreen").classList.add("hidden");
}

function personName(person = currentPerson) {
  return person?.isim || person?.adSoyad || "";
}

function honorific(person = currentPerson) {
  const raw = String(person?.cinsiyet || person?.gender || person?.hitap || "").toLowerCase();
  if (["kadın", "kadin", "female", "f", "hanım", "hanim"].includes(raw)) return " Hanım";
  if (["erkek", "male", "m", "bey"].includes(raw)) return " Bey";
  return "";
}

function displayName(person = currentPerson) {
  return `${personName(person)}${honorific(person)}`.trim();
}

function personPhone(person = currentPerson) {
  return person?.telefonNo || person?.telefon || person?.phone || person?.gsm || "";
}

function normalizePhone(value) {
  return String(value || "").replace(/[^\d+]/g, "").trim();
}

function phoneValue() {
  const value = normalizePhone(el("telefonNo")?.value || "");
  const digits = value.replace(/\D/g, "");
  if (!digits) throw new Error("Telefon No zorunludur.");
  if (digits.length < 10 || digits.length > 15) throw new Error("Telefon No 10-15 rakam arasında olmalıdır.");
  return value;
}

function statusValue(person) {
  return String(person?.status || person?.durum || "active").toLowerCase();
}

function hasAccessBlocked(person) {
  const status = statusValue(person);
  return person?.active === false
    || person?.aktif === false
    || person?.appAccess === false
    || ["istifa", "resigned", "archived", "resignation_pending"].includes(status);
}

function accessBlockedMessage(person) {
  const status = statusValue(person);
  if (["istifa", "resigned", "archived"].includes(status)) {
    return "İstifa süreciniz tamamlandığı için envanter uygulamasına erişiminiz devre dışı bırakılmıştır. Lütfen uygulamayı telefonunuzdan kaldırınız.";
  }
  if (status === "resignation_pending") {
    return "İstifa süreciniz onay aşamasındadır. Envanter uygulamasına erişiminiz geçici olarak kapatılmıştır.";
  }
  if (person?.inventorySubmitted) {
    return "Envanter formunuz tamamlanmıştır. Tekrar giriş için Master Admin onayı gereklidir.";
  }
  return "Bu sicil için uygulama erişimi kapalıdır. Lütfen yöneticinizle iletişime geçiniz.";
}

function isTempTestSicil(sicil) {
  return TEMP_TEST_SICILS.has(normalizeSicil(sicil));
}

function demoPersonForSicil(sicil, source = {}) {
  const normalized = normalizeSicil(sicil);
  return {
    id: source.id || normalized,
    ...source,
    sicil: normalized,
    sicilNo: normalized,
    isim: source.isim || source.adSoyad || (normalized === "P799589" ? "Mehmet Ünver" : "Demo Test Kullanıcı"),
    adSoyad: source.adSoyad || source.isim || (normalized === "P799589" ? "Mehmet Ünver" : "Demo Test Kullanıcı"),
    proje: source.proje || "Isparta Mobil",
    lokasyon: source.lokasyon || source.il || "Isparta",
    tl: source.tl || "Demo TL",
    telefon: source.telefon || source.telefonNo || "05539688968",
    telefonNo: source.telefonNo || source.telefon || "05539688968",
    active: true,
    aktif: true,
    appAccess: true,
    inventorySubmitted: false,
    secondLoginRequiresApproval: false,
    masterApprovalStatus: "",
    status: "active",
    isTestUser: true
  };
}

async function logEvent(action, target, detail = "") {
  const payload = {
    action,
    sicil: target,
    userRole: "personel",
    performedBy: normalizeSicil(el("sicil")?.value || target || ""),
    timestamp: serverTimestamp(),
    oldValue: "",
    newValue: detail || "",
    result: "success",
    target,
    detail,
    admin_id: "",
    islem_detayi: detail || `${action}: ${target}`,
    islem_tarihi: new Date().toISOString(),
    createdAt: serverTimestamp()
  };
  await Promise.allSettled([
    addDoc(collection(db, "logs"), payload),
    addDoc(collection(db, "activityLogs"), payload)
  ]);
}

function inventoryNotificationMessage(payload) {
  return [
    "Envanter formu tamamlandı.",
    `Sicil: ${payload.sicil || ""}`,
    `Ad Soyad: ${payload.isim || ""}`,
    `Proje: ${payload.proje || ""}`,
    `PC Hostname: ${payload.pcHostname || ""}`,
    `Tarih/Saat: ${new Date().toLocaleString("tr-TR")}`,
    "Durum: Tamamlandı"
  ].join("\n");
}

function createdByDevice() {
  const capacitor = window.Capacitor;
  const platform = typeof capacitor?.getPlatform === "function" ? capacitor.getPlatform() : "web";
  if (platform === "android" && typeof capacitor?.isNativePlatform === "function" && capacitor.isNativePlatform()) return "android_native";
  if (platform && platform !== "web") return "webview";
  const standalone = window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
  const params = new URLSearchParams(window.location.search || "");
  return standalone || params.get("platform") === "ios" ? "pwa" : "webview";
}

function inventoryRecordNotificationText(record) {
  return [
    "Envanter kaydi olusturuldu.",
    `Personel adi: ${record.isim || ""}`,
    `Sicil no: ${record.sicil || ""}`,
    `Cihaz turu: ${record.pcTuru || ""}`,
    `Marka: ${record.marka || record.model || ""}`,
    `Model: ${record.model || ""}`,
    `Seri no: ${record.seriNo || ""}`,
    `IMEI: ${record.imei || ""}`,
    `Aciklama: ${record.aciklama || record.not || ""}`,
    `Kayit kaynagi: ${record.createdByDevice || ""}`,
    `Tarih: ${new Date().toLocaleString("tr-TR")}`
  ].join("\n");
}

function buildInventoryRecordPayload(payload, recordId) {
  const deviceSource = createdByDevice();
  return {
    ...payload,
    recordId,
    legacyRecordId: payload.sicil,
    createdByDevice: deviceSource,
    source: deviceSource,
    marka: payload.marka || payload.model || "",
    imei: payload.imei || "",
    aciklama: payload.aciklama || payload.not || "",
    notificationStatus: "pending",
    notificationRequested: true,
    notificationText: inventoryRecordNotificationText({ ...payload, createdByDevice: deviceSource }),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp()
  };
}

function currentPlatformLabel() {
  const capacitorPlatform = window.Capacitor?.getPlatform?.();
  if (capacitorPlatform === "android") return "Android";
  if (capacitorPlatform === "ios") return "iOS";
  const standalone = window.matchMedia?.("(display-mode: standalone)")?.matches || window.navigator.standalone === true;
  const params = new URLSearchParams(window.location.search || "");
  if (standalone || params.get("platform") === "ios") return "PWA";
  return "Web";
}

function notificationRecipients(config = appConfig) {
  const raw = config.inventoryNotificationEmail || config.reportRecipientEmail || config.masterAdminEmail || "";
  if (Array.isArray(raw)) return raw.map(String).map((item) => item.trim()).filter(Boolean);
  return String(raw).split(/[;,]/).map((item) => item.trim()).filter(Boolean);
}

async function callWorkerEndpoint(payload) {
  const endpoint = appConfig.workerEndpoint || appConfig.inventoryNotificationEndpoint || DEFAULT_WORKER_ENDPOINT;
  if (!endpoint) return;
  await fetch(endpoint, {
    method: "POST",
    mode: "no-cors",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });
}

function telegramSubmitEnabled(type) {
  if (appConfig.telegramNotificationsEnabled !== true) return false;
  if (type === "success") {
    return appConfig.telegramNotifyOnInventorySubmitSuccess === true
      || appConfig.telegramNotifyOnInventorySubmit === true;
  }
  return appConfig.telegramNotifyOnInventorySubmitError === true;
}

function telegramSubmitMessage(type, sicil, payload = {}, error = null) {
  const now = new Date().toLocaleString("tr-TR");
  const platform = currentPlatformLabel();
  if (type === "success") {
    return [
      "✅ Envanter formu başarıyla tamamlandı",
      `Platform: ${platform}`,
      `Sicil: ${sicil || ""}`,
      `Ad Soyad: ${payload.isim || personName() || ""}`,
      `Proje: ${payload.proje || currentPerson?.proje || ""}`,
      `PC Hostname: ${payload.pcHostname || ""}`,
      `Tarih/Saat: ${now}`
    ].join("\n");
  }
  return [
    "❌ Envanter formu gönderilemedi",
    `Platform: ${platform}`,
    `Sicil: ${sicil || ""}`,
    `Ad Soyad: ${payload.isim || currentPerson?.isim || currentPerson?.adSoyad || ""}`,
    `Hata: ${error?.message || error || ""}`,
    `Tarih/Saat: ${now}`
  ].join("\n");
}

async function writeNotificationLog(eventId, payload) {
  await setDoc(doc(db, "notification_logs", eventId), {
    eventId,
    channel: "telegram",
    source: "personel_panel",
    updatedAt: serverTimestamp(),
    ...payload
  }, { merge: true }).catch(() => {});
}

async function queueTelegramSubmitNotification(type, { sicil, payload = {}, error = null, eventId, skipDuplicate = false }) {
  await loadAppConfig().catch(() => appConfig);
  if (!telegramSubmitEnabled(type)) return;

  const logId = eventId || `telegram_inventory_${type}_${sicil || "unknown"}_${Date.now()}`;
  const platform = currentPlatformLabel();
  const text = telegramSubmitMessage(type, sicil, payload, error);
  const logPayload = {
    type: `inventory_submit_${type}`,
    action: `inventory_submit_${type}`,
    status: skipDuplicate ? "skipped_duplicate" : "queued",
    sicil,
    isim: payload.isim || currentPerson?.isim || currentPerson?.adSoyad || "",
    proje: payload.proje || currentPerson?.proje || "",
    pcHostname: payload.pcHostname || "",
    platform,
    message: text,
    error: error?.message || error || "",
    createdAt: serverTimestamp()
  };

  if (skipDuplicate) {
    await writeNotificationLog(logId, logPayload);
    return;
  }

  await setDoc(doc(db, "telegram_queue", logId), {
    eventId: logId,
    type: `inventory_submit_${type}`,
    action: `inventory_submit_${type}`,
    sicil,
    isim: logPayload.isim,
    proje: logPayload.proje,
    pcHostname: logPayload.pcHostname,
    platform,
    text,
    error: logPayload.error,
    status: "pending",
    createdAt: serverTimestamp(),
    source: "personel_panel"
  }, { merge: true }).catch((queueError) => writeNotificationLog(logId, {
    ...logPayload,
    status: "failed",
    error: `Telegram kuyruğu yazılamadı: ${queueError.message}`
  }));
  await writeNotificationLog(logId, logPayload);
}

async function queueInventoryNotifications(sicil, payload, alreadySent = false) {
  if (alreadySent) return;
  await loadAppConfig().catch(() => appConfig);
  const eventId = `inventory_completed_${sicil}`;
  const text = inventoryNotificationMessage(payload);
  const base = {
    eventId,
    type: "inventory_completed",
    action: "inventory_completed",
    sicil,
    isim: payload.isim || "",
    proje: payload.proje || "",
    pcHostname: payload.pcHostname || "",
    message: text,
    status: "pending",
    createdAt: serverTimestamp(),
    source: "personel_panel"
  };
  await setDoc(doc(db, "notification_queue", eventId), base, { merge: true });

  const whatsappReady = appConfig.whatsappNotificationsEnabled === true
    && appConfig.whatsappProvider
    && appConfig.whatsappProvider !== "none"
    && appConfig.whatsappRecipientNumber;
  await setDoc(doc(db, "whatsapp_queue", eventId), {
    ...base,
    provider: appConfig.whatsappProvider || "none",
    recipientNumber: appConfig.whatsappRecipientNumber || "",
    enabled: appConfig.whatsappNotificationsEnabled === true,
    status: whatsappReady ? "pending" : "pending_config"
  }, { merge: true });

  if (!whatsappReady && appConfig.reportRecipientEmail) {
    await setDoc(doc(db, "email_queue", eventId), {
      ...base,
      to: [appConfig.reportRecipientEmail],
      message: {
        subject: "32NET Envanter formu tamamlandı",
        text: `Envanter formu tamamlandı.\nSicil: ${sicil}\nAd Soyad: ${currentPerson?.isim || currentPerson?.adSoyad || ""}\nProje: ${currentPerson?.proje || ""}\nPC Hostname: ${payload.pcHostname || ""}\nTarih/Saat: ${new Date().toLocaleString("tr-TR")}\nDurum: Tamamlandı`,
        html: `<p><b>Envanter formu tamamlandı.</b></p><p>Sicil: ${sicil}<br>Ad Soyad: ${currentPerson?.isim || currentPerson?.adSoyad || ""}<br>Proje: ${currentPerson?.proje || ""}<br>PC Hostname: ${payload.pcHostname || ""}<br>Tarih/Saat: ${new Date().toLocaleString("tr-TR")}<br>Durum: Tamamlandı</p>`
      },
      status: "pending",
      reason: "WhatsApp API pasif veya eksik yapılandırılmış."
    }, { merge: true });
  }

  await updateDoc(doc(db, "envanterKayitlari", sicil), {
    inventoryNotificationSent: true,
    inventoryNotificationSentAt: serverTimestamp()
  }).catch(() => {});
  await updateDoc(doc(db, "personeller", currentPerson?.id || sicil), {
    inventoryNotificationSent: true,
    inventoryNotificationSentAt: serverTimestamp()
  }).catch(() => {});
}

async function queueInventoryNotificationsV2(sicil, payload, options = {}) {
  await loadAppConfig().catch(() => appConfig);
  const platform = currentPlatformLabel();
  const createdAtText = new Date().toLocaleString("tr-TR");
  const eventId = options?.eventId || `inventory_submit_success_${sicil}_${payload.inventoryRecordId || Date.now()}`;
  const telegramEventId = `${eventId}_telegram`;
  const emailEventId = `${eventId}_mail`;
  const personDisplayName = payload.isim || currentPerson?.isimSoyisim || currentPerson?.isim || currentPerson?.adSoyad || "";
  const projectName = payload.proje || currentPerson?.proje || "";
  const text = [
    "📦 Yeni Envanter Kaydı",
    `Platform: ${platform}`,
    `Sicil: ${sicil || ""}`,
    `Ad Soyad: ${personDisplayName}`,
    `Proje: ${projectName}`,
    `PC Adı: ${payload.pcHostname || ""}`,
    `Tarih/Saat: ${createdAtText}`
  ].join("\n");
  const base = {
    eventId,
    type: "inventory_submit_success",
    action: "inventory_submit_success",
    sicil,
    isim: personDisplayName,
    proje: projectName,
    pcHostname: payload.pcHostname || "",
    platform,
    message: text,
    status: "pending",
    createdAt: serverTimestamp(),
    source: "personel_panel"
  };

  await setDoc(doc(db, "notification_queue", eventId), base, { merge: true });
  await setDoc(doc(db, "telegram_queue", telegramEventId), {
    ...base,
    eventId: telegramEventId,
    parentEventId: eventId,
    text,
    status: "pending"
  }, { merge: true });

  const whatsappReady = appConfig.whatsappNotificationsEnabled === true
    && appConfig.whatsappProvider
    && appConfig.whatsappProvider !== "none"
    && appConfig.whatsappRecipientNumber;
  await setDoc(doc(db, "whatsapp_queue", eventId), {
    ...base,
    provider: appConfig.whatsappProvider || "none",
    recipientNumber: appConfig.whatsappRecipientNumber || "",
    enabled: appConfig.whatsappNotificationsEnabled === true,
    status: whatsappReady ? "pending" : "pending_config"
  }, { merge: true });

  const recipients = notificationRecipients(appConfig);
  if (recipients.length) {
    const emailText = [
      "Yeni envanter kaydı oluşturuldu.",
      "",
      `Sicil: ${sicil || ""}`,
      `Ad Soyad: ${personDisplayName}`,
      `Proje: ${projectName}`,
      `PC Adı / Hostname: ${payload.pcHostname || ""}`,
      `Platform: ${platform}`,
      `Tarih/Saat: ${createdAtText}`
    ].join("\n");
    await setDoc(doc(db, "email_queue", emailEventId), {
      ...base,
      eventId: emailEventId,
      parentEventId: eventId,
      to: recipients,
      message: {
        subject: `Yeni Envanter Kaydı - ${sicil}`,
        text: emailText,
        html: `<p><b>Yeni envanter kaydı oluşturuldu.</b></p><p>Sicil: ${sicil}<br>Ad Soyad: ${personDisplayName}<br>Proje: ${projectName}<br>PC Adı / Hostname: ${payload.pcHostname || ""}<br>Platform: ${platform}<br>Tarih/Saat: ${createdAtText}</p>`
      },
      status: "pending"
    }, { merge: true });
  } else {
    await writeNotificationLog(emailEventId, {
      type: "inventory_submit_success",
      action: "inventory_submit_success",
      channel: "email",
      status: "skipped",
      sicil,
      platform,
      error: "Mail alıcısı ayarlı değil. settings/appConfig içinde inventoryNotificationEmail, reportRecipientEmail veya masterAdminEmail alanını doldurun.",
      createdAt: serverTimestamp()
    });
  }

  await callWorkerEndpoint({
    action: "processQueues",
    eventId,
    sicil,
    platform
  }).catch((error) => writeNotificationLog(`${eventId}_endpoint_error`, {
    type: "inventory_submit_success",
    action: "processQueues",
    channel: "worker_endpoint",
    status: "failed",
    sicil,
    platform,
    error: error.message,
    createdAt: serverTimestamp()
  }));

  await updateDoc(doc(db, "envanterKayitlari", sicil), {
    inventoryNotificationQueued: true,
    inventoryNotificationQueuedAt: serverTimestamp(),
    inventoryNotificationEventId: eventId
  }).catch(() => {});
  await updateDoc(doc(db, "personeller", currentPerson?.id || sicil), {
    inventoryNotificationQueued: true,
    inventoryNotificationQueuedAt: serverTimestamp(),
    inventoryNotificationEventId: eventId
  }).catch(() => {});
}

function cleanComparableSerial(value) {
  const serial = String(value || "").trim().toUpperCase();
  return !serial || serial === "SERİ NO YOK" || serial === "SERI NO YOK" ? "" : serial;
}

function normalizeText(value) {
  return String(value || "")
    .trim()
    .toLocaleUpperCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function normalizeHostname(value) {
  return String(value || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/İ/g, "I")
    .replace(/[^A-Z0-9-]/g, "");
}

function normalizeProjectText(value) {
  return normalizeText(value)
    .replace(/İ/g, "I")
    .replace(/\s+/g, " ")
    .trim();
}

function personProjectName(person = currentPerson) {
  return person?.proje || person?.project || person?.birim || person?.birimi || person?.ekip || "";
}

function personLocationName(person = currentPerson) {
  return person?.lokasyon || person?.il || person?.location || "";
}

function expectedProjectForHostnameSafe(hostname) {
  const value = normalizeHostname(hostname);
  const rules = [
    { prefix: "V32-TTM", label: "Isparta MOB\u0130L", projectAliases: ["MOBIL", "MOBILE"], location: "ISPARTA" },
    { prefix: "V32-TTE", label: "Isparta TTNET", projectAliases: ["TTNET"], location: "ISPARTA" },
    { prefix: "V15-TTE", label: "Burdur TTNET", projectAliases: ["TTNET"], location: "BURDUR" },
    { prefix: "V09-TTM", label: "Ayd\u0131n MOB\u0130L OB", projectAliases: ["MOBIL", "MOBILE"], location: "AYDIN" },
    { prefix: "V09-NSN", label: "Ayd\u0131n NES\u0130NE", projectAliases: ["NESINE"], location: "AYDIN" },
    { prefix: "FORD", label: "Ford", projectAliases: ["FORD"], location: "" },
    { prefix: "SPORTIVE", label: "Sportive", projectAliases: ["SPORTIVE"], location: "" }
  ];
  return rules.find((rule) => value.startsWith(rule.prefix)) || null;
}

function detectProjectByHostname(value) {
  return expectedProjectForHostnameSafe(value)?.label || "";
}

function getProjectByHostname(value) {
  return detectProjectByHostname(value);
}

function detectHostnameProjectOrThrow(pcHostname) {
  const detectedProject = detectProjectByHostname(pcHostname);
  if (!detectedProject) throw new Error("Ge\u00e7ersiz PC ad\u0131. \u00d6rnek: V32-TTM1001");
  return detectedProject;
}

async function ensureUniqueSerials(payload) {
  const incoming = serialFields
    .map((field) => cleanComparableSerial(payload[field]))
    .filter(Boolean);
  const incomingHostname = normalizeHostname(payload.pcHostname);
  if (!incoming.length && !incomingHostname) return;

  const ownSicil = normalizeSicil(payload.sicil);
  const snap = await getDocs(collection(db, "envanterKayitlari"));
  for (const item of snap.docs) {
    const record = item.data();
    if (normalizeSicil(record.sicil || item.id) === ownSicil) continue;
    const existingHostname = normalizeHostname(record.pcHostname);
    if (incomingHostname && existingHostname === incomingHostname) {
      throw new Error(`Bu PC adı başka bir personele atanmış: ${incomingHostname}`);
    }
    for (const field of serialFields) {
      const existing = cleanComparableSerial(record[field]);
      if (existing && incoming.includes(existing)) {
        throw new Error(`Bu seri no başka bir kayıtta kullanılıyor: ${existing}`);
      }
    }
  }
}

async function createSecondLoginApproval(sicil, person) {
  const existing = await getDocs(query(
    collection(db, "approvalRequests"),
    where("sicil", "==", sicil),
    where("type", "==", "second_login"),
    where("status", "==", "pending")
  ));
  if (!existing.empty) return;

  await addDoc(collection(db, "approvalRequests"), {
    type: "second_login",
    sicil,
    isim: personName(person),
    reason: "Personel ikinci kez envanter girişi talebi",
    status: "pending",
    requestedBy: sicil,
    createdAt: serverTimestamp()
  });
  await logEvent("second_login_requested", sicil, "Personel ikinci giriş onayı istedi.");
}

async function checkMinimumVersion() {
  const [appSnap, personelSnap, updatesSnap] = await Promise.all([
    getDoc(doc(db, "settings", "app")).catch(() => null),
    getDoc(doc(db, "settings", "personelApp")).catch(() => null),
    getDoc(doc(db, "settings", "appUpdates")).catch(() => null)
  ]);
  const appSettings = appSnap?.exists?.() ? appSnap.data() : {};
  const personelSettings = personelSnap?.exists?.() ? personelSnap.data() : {};
  const updateSettings = updatesSnap?.exists?.() ? (updatesSnap.data()?.personnelApp || {}) : {};
  const minimumVersion = updateSettings.minRequiredVersion || personelSettings.minRequiredVersion || personelSettings.minimumVersion || appSettings.minimumVersion || "";
  if (!minimumVersion || compareVersions(APP_VERSION, minimumVersion) >= 0) return true;
  showUpdateRequired({
    minimumVersion,
    apkUrl: updateSettings.apkUrl || personelSettings.apkUrl || PERSONEL_APK_DEFAULT_URL,
    updateNotes: updateSettings.updateNotes || personelSettings.updateNotes || appSettings.updateNotes || "",
    forceUpdate: updateSettings.forceUpdate ?? (personelSettings.forceUpdate !== false)
  });
  return false;
}

function compareVersions(current, minimum) {
  const a = String(current || "0").split(".").map((part) => Number(part) || 0);
  const b = String(minimum || "0").split(".").map((part) => Number(part) || 0);
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return 1;
    if ((a[i] || 0) < (b[i] || 0)) return -1;
  }
  return 0;
}

function showUpdateRequired({ minimumVersion, apkUrl = PERSONEL_APK_DEFAULT_URL, updateNotes = "", forceUpdate = true } = {}) {
  hideLoginPanel();
  el("personInfoCard").classList.add("hidden");
  el("inventoryForm").classList.add("hidden");
  el("thanksScreen").classList.remove("hidden");
  el("thanksName").textContent = "Güncelleme gerekli";
  el("thanksScreen").querySelector("p").textContent = `Bu uygulamayı kullanmak için en az ${minimumVersion} sürümü gereklidir.`;
  el("thanksScreen").querySelector("strong").textContent = updateNotes || "Lütfen güncel APK/web sürümüyle tekrar deneyiniz.";
  let updateButton = el("personelUpdateButton");
  if (!updateButton) {
    updateButton = document.createElement("button");
    updateButton.id = "personelUpdateButton";
    updateButton.className = "primary-button";
    updateButton.type = "button";
    updateButton.style.marginTop = "18px";
    el("thanksScreen").appendChild(updateButton);
  }
  updateButton.textContent = forceUpdate ? "Güncelle" : "Yeni APK'yı İndir";
  updateButton.onclick = () => window.open(apkUrl, "_blank", "noopener");
}

async function loadAppConfig() {
  const [appSnap, configSnap] = await Promise.all([
    getDoc(doc(db, "settings", "app")).catch(() => null),
    getDoc(doc(db, "settings", "appConfig")).catch(() => null)
  ]);
  const appSettings = appSnap?.exists?.() ? appSnap.data() : {};
  const configSettings = configSnap?.exists?.() ? configSnap.data() : {};
  delete configSettings.telegramBotToken;
  delete configSettings.telegramChatId;
  appConfig = { ...appConfig, ...appSettings, ...configSettings };
  configLoaded = true;
  applyLoginMethodUI();
  return appConfig;
}

function requiresAccessCode() {
  return ["email_otp", "email_or_phone_otp"].includes(appConfig.loginMethod)
    && appConfig.emailOtpEnabled !== false
    && appConfig.otpRequired !== false;
}

function applyLoginMethodUI() {
  const showOtp = appConfig.otpFeatureVisible === true && appConfig.loginMethod !== "sicil_only";
  const showEmailOtp = showOtp && ["email_otp", "email_or_phone_otp"].includes(appConfig.loginMethod) && appConfig.emailOtpEnabled !== false;
  const accessCode = el("accessCode");
  const sendButton = el("sendCodeBtn");
  const codeCountdown = el("codeCountdown");
  if (accessCode) accessCode.placeholder = "Giriş kodunuzu giriniz";
  accessCode?.closest("label")?.classList.toggle("hidden", !showEmailOtp);
  if (sendButton) sendButton.classList.toggle("hidden", !showEmailOtp);
  if (codeCountdown && !showEmailOtp) codeCountdown.textContent = "";
}

function setOtpControlsVisible(visible) {
  const shouldShow = visible && requiresAccessCode();
  el("accessCode")?.closest("label")?.classList.toggle("hidden", !shouldShow);
  el("sendCodeBtn")?.classList.toggle("hidden", !shouldShow);
}

function normalizeAccessCode(value) {
  return String(value || "").trim().toUpperCase().replace(/\s+/g, "");
}

function timestampToDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") return value.toDate();
  if (value.seconds) return new Date(value.seconds * 1000);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function personEmail(person) {
  return person?.mail || person?.email || person?.ePosta || person?.eposta || person?.emailAdres || "";
}

function generateAccessCode() {
  const number = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return `32NET-${String(number).padStart(6, "0")}`;
}

function maskCode(code) {
  return `${code.slice(0, 6)}****${code.slice(-2)}`;
}

function codeMessage(text, type = "info") {
  const box = el("codeCountdown");
  if (!box) return;
  box.textContent = text;
  box.className = `message ${type}`;
}

function startCodeCountdown(targetDate) {
  clearInterval(codeCountdownTimer);
  const tick = () => {
    const remaining = Math.ceil((targetDate.getTime() - Date.now()) / 1000);
    if (remaining <= 0) {
      clearInterval(codeCountdownTimer);
      codeCountdownTimer = null;
      codeMessage("");
      el("sendCodeBtn").disabled = false;
      return;
    }
    el("sendCodeBtn").disabled = true;
    codeMessage(`Kodu tekrar göndermek için ${remaining} saniye bekleyin.`, "info");
  };
  tick();
  codeCountdownTimer = setInterval(tick, 1000);
}

async function createLoginCodeApproval(sicil, person) {
  const existing = await getDocs(query(
    collection(db, "approvalRequests"),
    where("sicil", "==", sicil),
    where("type", "==", "login_code_unblock"),
    where("status", "==", "pending")
  ));
  if (!existing.empty) return;

  await addDoc(collection(db, "approvalRequests"), {
    type: "login_code_unblock",
    sicil,
    isim: personName(person),
    reason: "Personel 4. kod gönderim denemesinde güvenlik limitine takıldı",
    status: "pending",
    requestedBy: sicil,
    createdAt: serverTimestamp()
  });
}

async function sendLoginCodeEmail(sicil, person, code, expiresAt) {
  const email = personEmail(person);
  await addDoc(collection(db, "email_queue"), {
    to: [email],
    message: {
      subject: "32NET Envanter Giriş Kodunuz",
      text: `Merhaba ${personName(person)},\n\n32NET Envanter giriş kodunuz: ${code}\nKod 15 dakika geçerlidir ve tek kullanımlıktır.\n\nBu işlemi siz yapmadıysanız yöneticinize bilgi veriniz.`,
      html: `<p>Merhaba ${personName(person)},</p><p>32NET Envanter giriş kodunuz:</p><h2>${code}</h2><p>Kod 15 dakika geçerlidir ve tek kullanımlıktır.</p>`
    },
    status: "pending",
    sicil,
    purpose: "inventory_login",
    expiresAt,
    createdAt: serverTimestamp()
  });
}

async function requestLoginCode() {
  const sicil = normalizedSicilFromInput();
  clearMessage("personMsg");
  await loadAppConfig();
  if (!requiresAccessCode()) {
    message("personMsg", "Kod gönderimi şu anda pasif. Sicil numaranızla devam edebilirsiniz.", "info");
    return;
  }
  if (!sicil) {
    resetLoginSession();
    message("personMsg", "Lütfen önce sicil numaranızı giriniz.", "error");
    return;
  }

  try {
    const person = await getPersonBySicil(sicil);
    if (!person) {
      resetLoginSession();
      await logEvent("sicil_verification", sicil, "Sicil bulunamadı.").catch(() => {});
      message("personMsg", "Sicil bulunamadı. Lütfen sicilinizi kontrol ediniz.", "error");
      return;
    }
    await logEvent("sicil_verification", sicil, "Sicil doğrulama başarılı.").catch(() => {});
    if (hasAccessBlocked(person)) {
      message("personMsg", accessBlockedMessage(person), "error");
      return;
    }
    if (!personEmail(person)) {
      message("personMsg", "Bu sicil için kayıtlı mail adresi bulunamadı. Lütfen admin ile iletişime geçiniz.", "error");
      return;
    }

    const now = new Date();
    const nextAvailable = timestampToDate(person.nextLoginCodeAvailableAt);
    if (nextAvailable && nextAvailable.getTime() > now.getTime()) {
      startCodeCountdown(nextAvailable);
      return;
    }

    const sendCount = Number(person.loginCodeSendCount || 0);
    if (person.loginCodeBlocked || person.loginCodeAdminApprovalRequired || sendCount >= 3) {
      await updateDoc(doc(db, "personeller", person.id || sicil), {
        loginCodeBlocked: true,
        loginCodeAdminApprovalRequired: true,
        updatedAt: serverTimestamp()
      });
      await createLoginCodeApproval(sicil, person);
      await logEvent("login_code_blocked", sicil, "4. kod isteği nedeniyle admin onayı gerekli.");
      message("personMsg", "Güvenlik nedeniyle yeni kod gönderimi durduruldu. Lütfen Admin onayı bekleyiniz.", "error");
      return;
    }

    const code = generateAccessCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const newCount = sendCount + 1;
    const waitSeconds = codeWaitSeconds[newCount - 1] || 60;
    const nextDate = new Date(Date.now() + waitSeconds * 1000);

    await setDoc(doc(db, "accessCodes", sicil), {
      sicil,
      codeHash: await sha256(code),
      codePreview: maskCode(code),
      createdBy: "personel_request",
      createdAt: serverTimestamp(),
      expiresAt,
      used: false,
      usedAt: null,
      usedBy: "",
      purpose: "inventory_login",
      active: true
    });
    await sendLoginCodeEmail(sicil, person, code, expiresAt);
    await updateDoc(doc(db, "personeller", person.id || sicil), {
      loginCodeSendCount: newCount,
      lastLoginCodeSentAt: serverTimestamp(),
      nextLoginCodeAvailableAt: nextDate,
      loginCodeBlocked: false,
      loginCodeAdminApprovalRequired: false,
      updatedAt: serverTimestamp()
    });
    await logEvent("login_code_sent", sicil, `${newCount}. giriş kodu mail kuyruğuna yazıldı.`);
    message("personMsg", "Giriş kodu kayıtlı mail adresinize gönderildi.", "success");
    startCodeCountdown(nextDate);
  } catch (error) {
    applyLoginMethodUI();
    message("personMsg", `Kod gönderilemedi: ${error.message}`, "error");
  }
}

async function validateAccessCode(sicil) {
  const code = normalizeAccessCode(el("accessCode")?.value || "");
  if (!code) throw new Error("Giriş kodu zorunludur.");

  const snap = await getDoc(doc(db, "accessCodes", sicil));
  if (!snap.exists()) throw new Error("Giriş kodu hatalı veya süresi dolmuş.");

  const data = snap.data();
  if (data.used) throw new Error("Bu giriş kodu daha önce kullanılmış.");
  if (data.active === false || data.purpose !== "inventory_login") {
    throw new Error("Giriş kodu hatalı veya süresi dolmuş.");
  }

  const expiresAt = timestampToDate(data.expiresAt);
  if (expiresAt && expiresAt.getTime() < Date.now()) {
    throw new Error("Giriş kodu hatalı veya süresi dolmuş.");
  }

  if (data.codeHash !== await sha256(code)) {
    throw new Error("Giriş kodu hatalı veya süresi dolmuş.");
  }

  currentAccessCodeId = snap.id;
  return data;
}

function showOnlyLookup() {
  hideLoading();
  showLoginPanel();
  el("personInfoCard").classList.add("hidden");
  el("inventoryForm").classList.add("hidden");
  el("thanksScreen").classList.add("hidden");
}

function renderCards(targetId, items, onSelect, imageMap) {
  el(targetId).innerHTML = items.map((item) => `
    <button class="visual-card" type="button" data-value="${item}">
      <img src="${imageMap[item]}" alt="${item}">
      <strong>${item}</strong>
    </button>
  `).join("");

  el(targetId).querySelectorAll(".visual-card").forEach((button) => {
    button.addEventListener("click", () => {
      el(targetId).querySelectorAll(".visual-card").forEach((card) => card.classList.remove("selected"));
      button.classList.add("selected");
      onSelect(button.dataset.value);
    });
  });
}

function isSerialValid(value, optional = false) {
  const serial = String(value || "").trim();
  if (!serial && optional) return { ok: true, value: "" };
  if (serial === "*") return { ok: true, value: "SERİ NO YOK" };
  if (!/^[A-Za-z0-9*-]+$/.test(serial)) return { ok: false, error: "Seri no alanında sadece harf, rakam, tire ve * kullanılabilir." };
  if (serial.length < 6) return { ok: false, error: "Seri no en az 6 karakter olmalıdır." };
  if (serialSequenceBlacklist.includes(serial)) return { ok: false, error: "Ardışık rakamlardan oluşan seri no kabul edilmez." };
  return { ok: true, value: serial.toUpperCase() };
}

function serialValue(id, optional = false) {
  const result = isSerialValid(el(id).value, optional);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function getPersonBySicil(sicil) {
  const candidates = sicilCandidates(sicil);
  for (const candidate of candidates) {
    const direct = await getDoc(doc(db, "personeller", candidate));
    if (direct.exists()) return { id: direct.id, ...direct.data() };
  }

  const fields = ["sicil", "sicilNo", "sicil_no"];
  for (const field of fields) {
    for (const candidate of candidates) {
      const snap = await getDocs(query(collection(db, "personeller"), where(field, "==", candidate)));
      if (!snap.empty) {
        const first = snap.docs[0];
        return { id: first.id, ...first.data() };
      }
    }
  }
  return null;
}

async function getApprovedRequest(sicil) {
  const snap = await getDocs(query(
    collection(db, "editRequests"),
    where("sicil", "==", sicil),
    where("status", "==", "approved")
  ));
  return snap.docs.map((item) => ({ id: item.id, ...item.data() })).find((item) => !item.used) || null;
}

function fillPersonInfo(person) {
  el("isim").value = personName(person);
  el("proje").value = personProjectName(person);
  el("lokasyon").value = personLocationName(person);
  el("tl").value = person.tl || "";
  if (el("telefonNo")) el("telefonNo").value = normalizePhone(personPhone(person));
  setText("formSummarySicil", normalizeSicil(person.sicil || person.sicilNo || person.id || ""));
  setText("formSummaryName", personName(person));
  setText("formSummaryProject", personProjectName(person));
  setText("formSummaryLocation", personLocationName(person));
}

function updateDetectedProjectDisplay(hostnameValue = el("pcHostname")?.value || "") {
  const detectedProject = getProjectByHostname(hostnameValue);
  if (el("proje")) el("proje").value = detectedProject;
  return detectedProject;
}

async function lookupPerson(options = {}) {
  const lookupOptions = options?.type ? {} : options;
  const sicil = normalizedSicilFromInput();
  clearMessage("personMsg");
  clearMessage("formMsg");
  if (lookupOptions.fromSession) {
    hideLoading();
    hideLoginPanel();
    el("personInfoCard").classList.add("hidden");
    el("inventoryForm").classList.add("hidden");
    el("thanksScreen").classList.add("hidden");
  } else {
    showOnlyLookup();
  }
  currentPerson = null;
  approvedRequest = null;
  currentAccessCodeId = "";
  clearInventoryFields();

  if (!sicil) {
    message("personMsg", "Lütfen sicil numaranızı giriniz.", "error");
    return;
  }

  try {
    await loadAppConfig();
    if (!await checkMinimumVersion()) return;
    if (requiresAccessCode() && !lookupOptions.skipAccessCode) await validateAccessCode(sicil);

    let person = await getPersonBySicil(sicil);
    const isTempTestLogin = isTempTestSicil(sicil);
    if (isTempTestLogin) {
      person = demoPersonForSicil(sicil, person || {});
    }
    if (!person) {
      message("personMsg", "Sicil bulunamadı. Lütfen sicilinizi kontrol ediniz.", "error");
      return;
    }

    currentPerson = person;
    const resolvedSicil = normalizeSicil(person.sicil || person.sicilNo || person.id || sicil);
    el("sicil").value = resolvedSicil;
    fillPersonInfo(person);

    const recordDoc = await getDoc(doc(db, "envanterKayitlari", resolvedSicil));
    approvedRequest = await getApprovedRequest(resolvedSicil);

    if (!isTempTestLogin && hasAccessBlocked(person) && !approvedRequest) {
      resetLoginSession();
      el("personInfoCard").classList.remove("hidden");
      if (person.inventorySubmitted || recordDoc.exists()) {
        el("editRequestBtn").classList.remove("hidden");
        await createSecondLoginApproval(resolvedSicil, person);
      }
      message("personMsg", accessBlockedMessage(person), "error");
      return;
    }

    if (!isTempTestLogin && recordDoc.exists() && !approvedRequest) {
      resetLoginSession();
      el("editRequestBtn").classList.remove("hidden");
      el("personInfoCard").classList.remove("hidden");
      message("personMsg", "Bu sicil ile daha önce envanter girişi yapılmış. Tekrar giriş için lokal admin veya master admin onayı gereklidir.", "error");
      return;
    }

    saveLoginSession(resolvedSicil, person);
    if (!lookupOptions.silent) {
      const approvedName = displayName(person);
      await playAccessPortal({
        title: "Sicil Onaylandı",
        text: approvedName ? `Hoş geldiniz, ${approvedName}` : "Hoş geldiniz"
      });
    }
    showVerifiedInventoryOnly();
    setOtpControlsVisible(false);
  } catch (error) {
    resetLoginSession();
    applyLoginMethodUI();
    message("personMsg", `Personel bilgisi okunamadı: ${error.message}`, "error");
  }
}

function showWelcomeModal() {
  const name = displayName();
  el("welcomeModalText").textContent = name ? `Hoş geldiniz, ${name}` : "Hoş geldiniz";
  el("welcomeModal").classList.remove("hidden");
}

async function restoreLoginSession() {
  if (shouldResetLoginFromUrl()) {
    resetLoginSession();
    enforceBlankSicilInput();
    appReady = true;
    showLoginPanel();
    return;
  }

  const urlSicil = sicilFromUrl();
  if (urlSicil) {
    resetLoginSession();
    el("sicil").value = urlSicil;
    appReady = true;
    showLoginPanel();
    return;
  }

  const session = readLoginSession();
  appReady = true;
  if (!session) {
    showLoginPanel();
    return;
  }
  el("sicil").value = session.sicil;
  await lookupPerson({ skipAccessCode: true, silent: true, fromSession: true });
}

function handleType() {
  const type = el("pcTuru").value;
  el("model").value = "";
  el("seriNo").value = "";
  el("seriNo").required = true;
  el("seriNo").readOnly = false;
  el("deviceSerialWrap").classList.remove("hidden");
  el("sahiplik").value = type === "Masaüstü" ? "Şirket" : "";
  el("modelArea").classList.toggle("hidden", !type);
  setAccessoryState(false, false);
  el("monitorMarka").value = "";
  el("monitorSeri").value = "";
  el("klavyeMarka").value = "";
  el("klavyeSeri").value = "";
  el("klavyeOther").value = "";
  el("klavyeOtherWrap").classList.add("hidden");

  if (type === "Masaüstü") {
    renderCards("modelCards", desktopModels, selectModel, deviceImages);
  } else if (type === "Laptop") {
    renderCards("modelCards", laptopModels, selectModel, deviceImages);
    el("sahiplik").value = "Şirket";
  }
}

function setAccessoryState(showMonitor, showKeyboard) {
  el("monitorSection").classList.toggle("hidden", !showMonitor);
  el("keyboardSection").classList.toggle("hidden", !showKeyboard);
  ["monitorMarka", "monitorSeri"].forEach((id) => {
    el(id).required = showMonitor;
  });
  ["klavyeMarka", "klavyeSeri"].forEach((id) => {
    el(id).required = showKeyboard;
  });
}

function selectModel(model) {
  const type = el("pcTuru").value;
  const isPersonalLaptop = type === "Laptop" && model === "Şahsi";
  el("model").value = model;
  el("sahiplik").value = model === "Şahsi" ? "Şahsi" : "Şirket";
  el("seriNo").value = isPersonalLaptop ? "SERİ NO YOK" : "";
  el("seriNo").required = !isPersonalLaptop;
  el("seriNo").readOnly = isPersonalLaptop;
  el("deviceSerialWrap").classList.toggle("hidden", isPersonalLaptop);
  const isDesktop = type === "Masaüstü";
  const isAllInOne = isDesktop && model === "Aidata All-in-One";

  setAccessoryState(isDesktop && !isAllInOne, isDesktop);

  if (isAllInOne) {
    el("monitorMarka").value = "Yok";
    el("monitorSeri").value = "SERİ NO YOK";
  } else if (!isDesktop) {
    el("monitorMarka").value = "";
    el("monitorSeri").value = "";
    el("klavyeMarka").value = "";
    el("klavyeSeri").value = "";
    el("klavyeOther").value = "";
    el("klavyeOtherWrap").classList.add("hidden");
  } else {
    el("monitorMarka").value = "";
    el("monitorSeri").value = "";
  }
}

function toggleOther(prefix) {
  el(`${prefix}OtherWrap`).classList.toggle("hidden", el(`${prefix}Marka`).value !== "Diğer");
}

function clearInventoryFields() {
  [
    "pcTuru", "sahiplik", "pcHostname", "model", "seriNo",
    "telefonNo",
    "monitorMarka", "monitorSeri",
    "klavyeMarka", "klavyeSeri", "klavyeOther",
    "mouseMarka", "mouseSeri", "mouseOther",
    "kulaklikMarka", "kulaklikSeri"
  ].forEach((id) => {
    el(id).value = "";
  });
  el("seriNo").required = true;
  el("seriNo").readOnly = false;
  el("deviceSerialWrap").classList.remove("hidden");

  el("modelCards").innerHTML = "";
  el("modelArea").classList.add("hidden");
  setAccessoryState(false, false);
  el("headsetCards").classList.add("hidden");
  el("klavyeOtherWrap").classList.add("hidden");
  el("mouseOtherWrap").classList.add("hidden");
  document.querySelectorAll(".visual-card").forEach((card) => card.classList.remove("selected"));
  clearMessage("formMsg");
}

async function createEditRequest() {
  const sicil = normalizeSicil(el("sicil").value);
  if (!sicil || !currentPerson) {
    message("personMsg", "Önce geçerli bir sicil girin.", "error");
    return;
  }

  await addDoc(collection(db, "editRequests"), {
    sicil,
    isim: personName(),
    proje: normalizeProjectText(personProjectName(currentPerson)),
    lokasyon: normalizeProjectText(personLocationName(currentPerson)),
    tl: currentPerson.tl || "",
    status: "pending",
    reason: "Personel tekrar envanter girişi talebi",
    createdBy: sicil,
    createdAt: serverTimestamp()
  });
  message("personMsg", "Düzeltme talebiniz oluşturuldu. Master admin onayından sonra tekrar giriş açılır.", "success");
}

function buildPayload() {
  if (!currentPerson) throw new Error("Önce sicil ile personel bilgisi yüklenmelidir.");

  const pcTuru = el("pcTuru").value;
  const model = el("model").value;
  const telefonNo = phoneValue();
  const pcHostname = normalizeHostname(el("pcHostname").value);
  const isDesktop = pcTuru === "Masaüstü";
  const isPersonalLaptop = pcTuru === "Laptop" && model === "Şahsi";
  const isAllInOne = isDesktop && model === "Aidata All-in-One";
  const isMonitorRequired = isDesktop && !isAllInOne;
  const isKeyboardRequired = isDesktop;

  if (isMonitorRequired && !el("monitorMarka").value) throw new Error("Monitör markası seçilmelidir.");
  if (isKeyboardRequired && !el("klavyeMarka").value) throw new Error("Klavye markası seçilmelidir.");

  const detectedProject = detectHostnameProjectOrThrow(pcHostname);

  return {
    sicil: normalizeSicil(el("sicil").value),
    isim: personName(),
    proje: detectedProject,
    project: detectedProject,
    lokasyon: normalizeProjectText(personLocationName(currentPerson)),
    tl: currentPerson.tl || "",
    telefonNo,
    telefon: telefonNo,
    pcHostname,
    hostname: pcHostname,
    pcTuru,
    sahiplik: el("sahiplik").value,
    model,
    seriNo: isPersonalLaptop ? "SERİ NO YOK" : serialValue("seriNo"),
    monitorMarka: isAllInOne ? "Yok" : (isMonitorRequired ? el("monitorMarka").value : ""),
    monitorSeri: isAllInOne ? "SERİ NO YOK" : (isMonitorRequired ? serialValue("monitorSeri", el("monitorMarka").value === "Yok") : ""),
    klavyeMarka: isKeyboardRequired ? el("klavyeMarka").value : "",
    klavyeOther: isKeyboardRequired ? el("klavyeOther").value.trim() : "",
    klavyeSeri: isKeyboardRequired ? serialValue("klavyeSeri", el("klavyeMarka").value === "Yok") : "",
    mouseMarka: el("mouseMarka").value,
    mouseOther: el("mouseOther").value.trim(),
    mouseSeri: serialValue("mouseSeri", el("mouseMarka").value === "Yok"),
    kulaklikMarka: el("kulaklikMarka").value,
    kulaklikSeri: serialValue("kulaklikSeri"),
    status: "submitted",
    createdAt: serverTimestamp()
  };
}

async function saveInventory(event) {
  event.preventDefault();
  if (inventorySubmitInProgress) return;
  inventorySubmitInProgress = true;
  clearMessage("formMsg");
  const submitEventBase = `telegram_inventory_submit_${normalizeSicil(el("sicil")?.value || "unknown")}_${Date.now()}`;
  let notifySicil = normalizeSicil(el("sicil")?.value || "");
  let notifyPayload = {};

  try {
    const sicil = normalizeSicil(el("sicil").value);
    notifySicil = sicil;
    const isTempTestLogin = currentPerson?.isTestUser === true || isTempTestSicil(sicil);
    const recordDoc = await getDoc(doc(db, "envanterKayitlari", sicil));
    if (!isTempTestLogin && recordDoc.exists() && !approvedRequest) {
      throw new Error("Bu sicil ile daha önce envanter girişi yapılmış. Tekrar giriş için lokal admin veya master admin onayı gereklidir.");
    }

    const payload = buildPayload();
    const inventoryRecordId = `${sicil}_${Date.now()}`;
    payload.inventoryRecordId = inventoryRecordId;
    payload.createdByDevice = createdByDevice();
    payload.source = payload.createdByDevice;
    notifyPayload = payload;
    await ensureUniqueSerials(payload);
    const previousHostname = normalizeHostname(recordDoc.exists() ? recordDoc.data().pcHostname : "");
    await setDoc(doc(db, "envanterKayitlari", sicil), payload);
    const inventoryRecordPayload = buildInventoryRecordPayload(payload, inventoryRecordId);
    await setDoc(doc(db, "inventory_records", inventoryRecordId), inventoryRecordPayload).catch((error) => logEvent("inventory_records_write_failed", sicil, error.message));
    if (previousHostname && previousHostname !== payload.pcHostname) {
      await logEvent("pc_hostname_change", sicil, `${previousHostname} -> ${payload.pcHostname}`);
    }
    if (currentAccessCodeId) {
      await updateDoc(doc(db, "accessCodes", currentAccessCodeId), {
        used: true,
        usedAt: serverTimestamp(),
        usedBy: sicil,
        active: false
      });
    }
    if (isTempTestLogin) {
      await setDoc(doc(db, "personeller", currentPerson.id || sicil), {
        ...demoPersonForSicil(sicil, currentPerson),
        inventorySubmitted: false,
        appAccess: true,
        secondLoginRequiresApproval: false,
        masterApprovalStatus: "",
        isTestUser: true,
        updatedAt: serverTimestamp()
      }, { merge: true }).catch(() => {});
    } else {
      await updateDoc(doc(db, "personeller", currentPerson.id || sicil), {
        inventorySubmitted: true,
        appAccess: false,
        secondLoginRequiresApproval: true,
        masterApprovalStatus: "required",
        status: "active",
        updatedAt: serverTimestamp()
      });
    }
    try {
      await queueInventoryNotificationsV2(sicil, payload, {
        eventId: `inventory_submit_success_${sicil}_${inventoryRecordId}`
      });
    } catch (notificationError) {
      console.error("Bildirim gönderilemedi:", notificationError);
      await logEvent("inventory_notification_failed", sicil, notificationError.message).catch(() => {});
      await writeNotificationLog(`inventory_submit_success_${sicil}_${inventoryRecordId}_notification_error`, {
        type: "inventory_submit_success",
        action: "inventory_submit_success",
        channel: "email_telegram",
        status: "failed",
        sicil,
        platform: currentPlatformLabel(),
        error: notificationError.message,
        createdAt: serverTimestamp()
      });
    }
    await logEvent("app_access_closed", sicil, "inventorySubmitted=true, appAccess=false");
    await logEvent("inventory_submitted", sicil, "Personel envanter formunu tamamladı.");
    if (approvedRequest) {
      await updateDoc(doc(db, "editRequests", approvedRequest.id), {
        used: true,
        usedAt: serverTimestamp()
      });
    }

    await completeInventoryAndExit();
  } catch (error) {
    await queueTelegramSubmitNotification("error", {
      sicil: notifySicil,
      payload: notifyPayload,
      error,
      eventId: `${submitEventBase}_error`
    }).catch(() => {});
    message("formMsg", error.message, "error");
  } finally {
    inventorySubmitInProgress = false;
  }
}

function showThanksScreen() {
  resetLoginSession();
  el("lookupCard").classList.add("hidden");
  el("personInfoCard").classList.add("hidden");
  el("inventoryForm").classList.add("hidden");
  el("thanksScreen").classList.remove("hidden");
  el("thanksName").textContent = `Teşekkür ederiz ${displayName()}.`;
}

function exitCompletedInventoryApp() {
  const capacitorApp = window.Capacitor?.Plugins?.App;
  if (capacitorApp?.exitApp) {
    capacitorApp.exitApp();
    return;
  }
  window.close();
  window.setTimeout(() => {
    document.body.classList.remove("inventory-completing");
  }, 900);
}

async function completeInventoryAndExit() {
  showThanksScreen();
  document.body.classList.add("inventory-completing");
  await new Promise((resolve) => window.setTimeout(resolve, 700));
  await playAccessPortal({
    title: "Envanter işlemi başarıyla tamamlandı.",
    text: "Sistem güvenli şekilde kapatılıyor.",
    mode: "close"
  });
  exitCompletedInventoryApp();
}

function setup() {
  if (shouldResetLoginFromUrl()) enforceBlankSicilInput();
  else resetSicilInput();
  showLoading();
  appReady = true;
  loadAppConfig()
    .then(restoreLoginSession)
    .catch((error) => {
      appReady = true;
      configLoaded = true;
      hideLoading();
      showLoginPanel();
      message("personMsg", `Sistem ayarları okunamadı: ${error.message}`, "error");
    });
  ["seriNo", "monitorSeri", "klavyeSeri", "mouseSeri", "kulaklikSeri"].forEach((id) => {
    el(id).removeAttribute("placeholder");
    el(id).value = "";
  });

  renderCards("headsetCards", headsets, (value) => {
    el("kulaklikMarka").value = value;
    el("headsetCards").classList.add("hidden");
  }, headsetImages);

  el("lookupBtn").addEventListener("click", lookupPerson);
  el("sendCodeBtn")?.addEventListener("click", requestLoginCode);
  el("sicil").addEventListener("input", (event) => {
    uppercaseSicilInput(event.target);
  });
  el("sicil").addEventListener("keydown", (event) => {
    if (event.key === "Enter") lookupPerson();
  });
  el("accessCode")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") lookupPerson();
  });
  el("welcomeModalOk").addEventListener("click", () => el("welcomeModal").classList.add("hidden"));
  el("pcTuru").addEventListener("change", handleType);
  el("pcHostname")?.addEventListener("input", (event) => {
    event.target.value = normalizeHostname(event.target.value);
    updateDetectedProjectDisplay(event.target.value);
  });
  el("telefonNo")?.addEventListener("input", (event) => {
    event.target.value = normalizePhone(event.target.value);
  });
  el("headsetToggle").addEventListener("click", () => el("headsetCards").classList.toggle("hidden"));
  el("clearInventoryBtn").addEventListener("click", clearInventoryFields);
  el("inventoryForm").addEventListener("submit", saveInventory);
  el("editRequestBtn").addEventListener("click", createEditRequest);
  el("klavyeMarka").addEventListener("change", () => toggleOther("klavye"));
  el("mouseMarka").addEventListener("change", () => toggleOther("mouse"));
}

setup();
