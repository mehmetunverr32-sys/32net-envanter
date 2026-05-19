import {
  initializeApp,
  getApp,
  getApps
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-app.js";
import {
  getAuth,
  RecaptchaVerifier,
  signInWithPhoneNumber
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.4/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyAVVsaVfsjhXjigvH1bPxu5qDWXhVTLRWw",
  authDomain: "envanter-72bf0.firebaseapp.com",
  projectId: "envanter-72bf0",
  storageBucket: "envanter-72bf0.firebasestorage.app",
  messagingSenderId: "558063026553",
  appId: "1:558063026553:web:30878f53ed87bec9176fa8",
  measurementId: "G-SS33HFX669"
};
const INITIAL_MASTER_PASSWORD_HASH = "ad99b19915bce6930fd6fbe6995a124f94d7c0ba3dca4e49ddea7a4fc488ca4c";

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const db = getFirestore(app);
export const auth = getAuth(app);

export {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  RecaptchaVerifier,
  signInWithPhoneNumber
};

export function normalizeSicil(value) {
  const compact = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  const rawDigits = compact.startsWith("P") ? compact.slice(1) : compact;
  if (/^\d+$/.test(rawDigits)) {
    let digits = rawDigits;
    while (digits.length > 6 && digits.startsWith("0")) digits = digits.slice(1);
    if (digits.length >= 5) return `P${digits}`;
  }
  return compact;
}

export function sicilCandidates(value) {
  const compact = String(value || "").trim().toUpperCase().replace(/\s+/g, "");
  const normalized = normalizeSicil(compact);
  const rawDigits = compact.startsWith("P") ? compact.slice(1) : compact;
  const strippedDigits = /^\d+$/.test(rawDigits) ? rawDigits.replace(/^0+(?=\d)/, "") : "";
  return Array.from(new Set([
    normalized,
    compact,
    strippedDigits ? `P${strippedDigits}` : "",
    strippedDigits || "",
    rawDigits || ""
  ].filter(Boolean)));
}

export async function sha256(text) {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function bootstrapMasterAdmin() {
  const adminSnap = await getDocs(query(collection(db, "admins"), limit(1)));
  if (!adminSnap.empty) return false;

  const sicil = "P799589";
  await setDoc(doc(db, "admins", sicil), {
    sicil,
    role: "master",
    passwordHash: INITIAL_MASTER_PASSWORD_HASH,
    active: true,
    allowedLocations: [],
    allowedProjects: [],
    createdAt: serverTimestamp()
  });
  return true;
}

export const securityRulesSuggestion = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function signedIn() {
      return request.auth != null;
    }

    function adminDoc() {
      return get(/databases/$(database)/documents/admins/$(request.auth.token.sicil));
    }

    function isMaster() {
      return signedIn()
        && exists(/databases/$(database)/documents/admins/$(request.auth.token.sicil))
        && adminDoc().data.active == true
        && adminDoc().data.role == "master";
    }

    function isLocal() {
      return signedIn()
        && exists(/databases/$(database)/documents/admins/$(request.auth.token.sicil))
        && adminDoc().data.active == true
        && adminDoc().data.role == "local";
    }

    match /personeller/{sicil} {
      allow read: if true;
      allow write: if isMaster();
    }

    match /inventory_records/{recordId} {
      allow create: if request.resource.data.sicil is string;
      allow read: if isMaster() || isLocal();
      allow update, delete: if false;
    }

    match /envanterKayitlari/{sicil} {
      allow create: if !exists(/databases/$(database)/documents/envanterKayitlari/$(sicil));
      allow read: if isMaster() || isLocal();
      allow update, delete: if false;
    }

    match /editRequests/{requestId} {
      allow create: if true;
      allow read: if isMaster() || isLocal();
      allow update: if isMaster();
      allow delete: if false;
    }

    match /activityLogs/{logId} {
      allow create: if isMaster() || isLocal();
      allow read: if isMaster();
      allow update, delete: if false;
    }

    match /settings/{docId} {
      allow read: if docId in ["app", "appConfig"];
      allow create, update, delete: if isMaster();
    }

    match /telegram_queue/{queueId} {
      allow create, update: if true;
      allow read: if isMaster();
      allow delete: if false;
    }

    match /notification_queue/{queueId} {
      allow create: if true;
      allow read, update: if isMaster();
      allow delete: if false;
    }

    match /email_queue/{queueId} {
      allow create: if true;
      allow read, update: if isMaster();
      allow delete: if false;
    }

    match /whatsapp_queue/{queueId} {
      allow create: if true;
      allow read, update: if isMaster();
      allow delete: if false;
    }

    match /notification_logs/{logId} {
      allow create, update: if true;
      allow read: if isMaster();
      allow delete: if false;
    }

    match /admins/{sicil} {
      allow read: if isMaster();
      allow create, update, delete: if isMaster();
    }
  }
}`;
