// ==========================================================================
// Firebase Configuration & Auth Guard (3 Admin Manager UIDs + 1 Viewer UID)
// ==========================================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// 1. Paste your Firebase Web App credentials here
const firebaseConfig = {
  apiKey: "AIzaSyDtymu8HJgcxS6lUe6mRvgbY9jVM0cM0CA",
  authDomain: "chatter-analytics.firebaseapp.com",
  projectId: "chatter-analytics",
  storageBucket: "chatter-analytics.firebasestorage.app",
  messagingSenderId: "829817380487",
  appId: "1:829817380487:web:ba763d110926f55b836222"
};

// 2. Full-Access Manager UIDs (can view, add, edit, delete, group, import, reset)
export const ADMIN_MANAGER_UIDS = [
  "VzjkQE84Exa3i7KuH33mnNJz4kf",
        "dkiWgHohSqhQysCPbQaNBbenJgn",
        "rdyC06x6UsMuUXIYxNnTpla9TVh"
];

// 3. Read-Only Viewer UID (can view Manager Dashboard, Groups & Past Weeks analytics only)
export const VIEWER_UIDS = [
  "wCmaQVH5m1SSIDJdrSamdVaRzlP2"
];

const LOCAL_STORAGE_KEY = "chatter_analytics_dashboard_v2";

let app = null;
let auth = null;
let db = null;
let cloudReady = false;

try {
  if (firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("YOUR_")) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    cloudReady = true;
  }
} catch (err) {
  console.warn("Firebase initialization skipped (running in LocalStorage mode):", err.message);
}

export function isCloudEnabled() {
  return cloudReady && Boolean(auth) && Boolean(db);
}

export function getUidRole(uid) {
  if (!uid) return "none";
  const adminList = Array.isArray(ADMIN_MANAGER_UIDS) ? ADMIN_MANAGER_UIDS : [];
  const viewerList = Array.isArray(VIEWER_UIDS) ? VIEWER_UIDS : [];
  if (adminList.includes(uid)) return "admin";
  if (viewerList.includes(uid)) return "viewer";
  return "none";
}

export function observeManagerAuth(callback) {
  if (!isCloudEnabled()) {
    callback({
      mode: "unconfigured",
      user: null,
      role: "admin",
      isAuthorized: true,
      canEdit: true
    });
    return () => {};
  }

  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      callback({
        mode: "firebase",
        user: null,
        role: "none",
        isAuthorized: false,
        canEdit: false
      });
      return;
    }

    const role = getUidRole(user.uid);
    if (role === "none") {
      await signOut(auth);
      callback({
        mode: "firebase",
        user: null,
        role: "none",
        isAuthorized: false,
        canEdit: false,
        rejectedUid: user.uid
      });
      return;
    }

    callback({
      mode: "firebase",
      user,
      role,
      isAuthorized: true,
      canEdit: role === "admin"
    });
  });
}

export async function loginManagerWithEmail(email, password) {
  if (!isCloudEnabled()) {
    throw new Error("Firebase is not configured yet in js/firebase-config.js.");
  }
  const cred = await signInWithEmailAndPassword(auth, email, password);
  const role = getUidRole(cred.user.uid);
  if (role === "none") {
    await signOut(auth);
    throw new Error(`Access Denied: UID (${cred.user.uid}) is not in ADMIN_MANAGER_UIDS or VIEWER_UIDS.`);
  }
  return { user: cred.user, role };
}

export async function logoutManager() {
  if (isCloudEnabled()) {
    await signOut(auth);
  }
}

export function loadLocalState() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveLocalState(state) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.error("Failed to save local state:", err);
  }
}

export function subscribeLocalUpdates(onExternalUpdate) {
  window.addEventListener("storage", (event) => {
    if (event.key === LOCAL_STORAGE_KEY && event.newValue) {
      try {
        onExternalUpdate(JSON.parse(event.newValue));
      } catch (e) {
        console.error("Invalid storage sync payload", e);
      }
    }
  });
}

export async function cloudSaveChatter(chatter) {
  if (!isCloudEnabled()) return;
  await setDoc(doc(db, "chatters", chatter.id), chatter, { merge: true });
}

export async function cloudDeleteChatter(chatterId) {
  if (!isCloudEnabled()) return;
  await deleteDoc(doc(db, "chatters", chatterId));
}

export async function cloudSaveConfig(configPayload) {
  if (!isCloudEnabled()) return;
  await setDoc(doc(db, "settings", "global"), configPayload, { merge: true });
}

export async function cloudSaveArchive(archiveSnapshot) {
  if (!isCloudEnabled()) return;
  await setDoc(doc(db, "archives", archiveSnapshot.id), archiveSnapshot);
}

export function subscribeCloudChatters(callback) {
  if (!isCloudEnabled()) return () => {};
  return onSnapshot(collection(db, "chatters"), (snap) => {
    const list = [];
    snap.forEach((docSnap) => list.push(docSnap.data()));
    callback(list);
  });
}

export function subscribeCloudConfig(callback) {
  if (!isCloudEnabled()) return () => {};
  return onSnapshot(doc(db, "settings", "global"), (docSnap) => {
    if (docSnap.exists()) callback(docSnap.data());
  });
}

export function subscribeCloudArchives(callback) {
  if (!isCloudEnabled()) return () => {};
  const q = query(collection(db, "archives"), orderBy("archivedAt", "desc"));
  return onSnapshot(q, (snap) => {
    const list = [];
    snap.forEach((docSnap) => list.push(docSnap.data()));
    callback(list);
  });
}