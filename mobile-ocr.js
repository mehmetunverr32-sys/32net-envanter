const BARCODE_MESSAGE = "Barkod/seri no algılanamadı. Lütfen tekrar deneyin veya manuel yazın.";
const SERIAL_BLACKLIST = ["123456", "234567", "345678", "456789", "987654", "876543", "765432", "654321"];
const SUPPORTED_FORMATS = ["QR_CODE", "CODE_128", "CODE_39", "EAN_13", "EAN_8", "DATA_MATRIX", "PDF_417"];
const SERIAL_FIELDS = ["seriNo", "monitorSeri", "klavyeSeri", "mouseSeri", "kulaklikSeri"];
const WARNING_STATUSES = ["Kayıp", "Arızalı", "Kayip", "Arizali"];
const ZXING_SCRIPT_SRC = "/js/vendor/zxing-browser.min.js?v=20260514-3";
let zxingLoadPromise = null;
let activeWebScanner = null;

function isCapacitorNative() {
  const capacitor = window.Capacitor;
  if (!capacitor) return false;
  if (typeof capacitor.isNativePlatform === "function") return capacitor.isNativePlatform();
  return typeof capacitor.getPlatform === "function" && capacitor.getPlatform() !== "web";
}

function isIOSWebCameraTarget() {
  const ua = navigator.userAgent || "";
  const isiOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return isiOS && !isCapacitorNative();
}

function isScannerEnabled() {
  return isCapacitorNative() || isIOSWebCameraTarget();
}

function showScanMessage(text, type = "error") {
  const box = document.getElementById("formMsg") || document.getElementById("personMsg");
  if (!box) {
    window.alert(text);
    return;
  }
  box.textContent = text;
  box.className = `message ${type}`;
}

function scannerPlugin() {
  return window.Capacitor?.Plugins?.BarcodeScanner;
}

function loadZxingBrowser() {
  if (window.ZXingBrowser?.BrowserMultiFormatReader) return Promise.resolve(window.ZXingBrowser);
  if (zxingLoadPromise) return zxingLoadPromise;
  zxingLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = ZXING_SCRIPT_SRC;
    script.async = true;
    script.onload = () => {
      if (window.ZXingBrowser?.BrowserMultiFormatReader) resolve(window.ZXingBrowser);
      else reject(new Error("Web barkod okuyucu yüklenemedi."));
    };
    script.onerror = () => reject(new Error("Web barkod okuyucu yüklenemedi."));
    document.head.appendChild(script);
  });
  return zxingLoadPromise;
}

function cleanSerial(value) {
  const serial = String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9*\-]/g, "")
    .trim();

  if (!serial || serial.length < 6) return "";
  if (SERIAL_BLACKLIST.includes(serial)) return "";
  return serial;
}

async function warnIfCriticalSerial(serial) {
  const snap = await getDocs(collection(db, "envanterKayitlari"));
  for (const item of snap.docs) {
    const record = item.data();
    const hasSerial = SERIAL_FIELDS.some((field) => String(record[field] || "").toUpperCase() === serial);
    if (!hasSerial) continue;
    const status = record.cihazDurumu || record.assetStatus || record.durum || "";
    if (WARNING_STATUSES.includes(status)) {
      showScanMessage(`Dikkat: Bu seri no ${status} durumunda görünüyor. Lütfen IT veya Master Admin ile kontrol edin.`, "error");
      return;
    }
  }
}

async function ensurePermission(scanner) {
  const status = await scanner.requestPermissions();
  const camera = status?.camera;
  if (camera !== "granted" && camera !== "limited") {
    throw new Error("Kamera izni verilmedi.");
  }
}

async function scanSerial(input, button) {
  if (!isCapacitorNative()) {
    await scanSerialWithWebCamera(input, button);
    return;
  }

  const scanner = scannerPlugin();
  if (!scanner?.scan) {
    showScanMessage("Barkod okuyucu sadece mobil uygulama içinde kullanılabilir.");
    return;
  }

  button.disabled = true;

  try {
    const supported = await scanner.isSupported?.();
    if (supported && supported.supported === false) {
      throw new Error("Bu cihaz barkod okuyucuyu desteklemiyor.");
    }

    await ensurePermission(scanner);
    const result = await scanner.scan({
      formats: SUPPORTED_FORMATS,
      autoZoom: true
    });

    const rawValue = result?.barcodes?.[0]?.rawValue || result?.barcodes?.[0]?.displayValue || "";
    const serial = cleanSerial(rawValue);
    if (!serial) throw new Error(BARCODE_MESSAGE);

    input.value = serial;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    showScanMessage("Seri no barkoddan okundu.", "success");
    await warnIfCriticalSerial(serial);
  } catch (error) {
    showScanMessage(error?.message || BARCODE_MESSAGE, "error");
  } finally {
    button.disabled = false;
  }
}

function closeWebScanner(messageText = "") {
  if (activeWebScanner?.timeoutId) clearTimeout(activeWebScanner.timeoutId);
  try {
    activeWebScanner?.controls?.stop?.();
  } catch {}
  activeWebScanner?.overlay?.remove();
  activeWebScanner = null;
  if (messageText) showScanMessage(messageText, "error");
}

function createWebScannerOverlay() {
  closeWebScanner();
  const overlay = document.createElement("div");
  overlay.className = "web-scanner-overlay";
  overlay.innerHTML = `
    <div class="web-scanner-panel">
      <div class="web-scanner-header">
        <strong>Barkod / QR Oku</strong>
        <button class="web-scanner-close" type="button" aria-label="Kapat">×</button>
      </div>
      <video class="web-scanner-video" autoplay muted playsinline></video>
      <div class="web-scanner-frame"></div>
      <p>Barkodu kameraya yaklaştırın. Okununca otomatik kapanır.</p>
    </div>
  `;
  document.body.appendChild(overlay);
  overlay.querySelector(".web-scanner-close").addEventListener("click", () => closeWebScanner("Barkod okuma iptal edildi."));
  return {
    overlay,
    video: overlay.querySelector("video")
  };
}

async function scanSerialWithWebCamera(input, button) {
  if (!navigator.mediaDevices?.getUserMedia) {
    showScanMessage("Bu cihazda web kamera erişimi desteklenmiyor. iPhone'da Safari üzerinden deneyin.", "error");
    return;
  }

  button.disabled = true;
  const { overlay, video } = createWebScannerOverlay();

  try {
    const ZXingBrowser = await loadZxingBrowser();
    const reader = new ZXingBrowser.BrowserMultiFormatReader(undefined, {
      delayBetweenScanAttempts: 250,
      delayBetweenScanSuccess: 250
    });
    const timeoutId = setTimeout(() => closeWebScanner(BARCODE_MESSAGE), 30000);
    activeWebScanner = { overlay, timeoutId, controls: null };
    const controls = await reader.decodeFromVideoDevice(undefined, video, async (result) => {
      if (!result) return;
      const rawValue = typeof result.getText === "function" ? result.getText() : result.text || "";
      const serial = cleanSerial(rawValue);
      if (!serial) return;
      input.value = serial;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      showScanMessage("Seri no barkoddan okundu.", "success");
      const current = activeWebScanner;
      closeWebScanner();
      if (current) await warnIfCriticalSerial(serial);
    });
    if (activeWebScanner) activeWebScanner.controls = controls;
  } catch (error) {
    closeWebScanner(error?.message || BARCODE_MESSAGE);
  } finally {
    button.disabled = false;
  }
}

function addCameraButton(input) {
  if (input.dataset.barcodeReady === "true") return;
  input.dataset.barcodeReady = "true";

  const row = document.createElement("div");
  row.className = "serial-camera-row";
  input.parentNode.insertBefore(row, input);
  row.appendChild(input);

  const button = document.createElement("button");
  button.className = "camera-ocr-button";
  button.type = "button";
  button.textContent = "📷";
  button.title = "Barkod/QR ile seri no oku";
  button.setAttribute("aria-label", "Barkod veya QR ile seri no oku");
  button.addEventListener("click", () => scanSerial(input, button));
  row.appendChild(button);
}

function setupMobileBarcodeScanner() {
  if (!isScannerEnabled()) return;
  document.body.classList.toggle("capacitor-native", isCapacitorNative());
  document.body.classList.toggle("web-barcode-enabled", isIOSWebCameraTarget());
  document.querySelectorAll(".serial-input").forEach(addCameraButton);
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", setupMobileBarcodeScanner);
} else {
  setupMobileBarcodeScanner();
}
import {
  db,
  collection,
  getDocs
} from "./firebase.js?v=20260514-5";
