// ==========================================================================
// Firebase Auth (3-UID Observer) + Firestore + Local Browser Sync
// ==========================================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.1.0/firebase-app.js";
import {
  getAuth,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-auth.js";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/11.1.0/firebase-firestore.js";

// 1. Paste your Firebase project configuration here
const firebaseConfig = {
  apiKey: "AIzaSyDtymu8HJgcxS6lUe6mRvgbY9jVM0cM0CA",
  authDomain: "chatter-analytics.firebaseapp.com",
  projectId: "chatter-analytics",
  storageBucket: "chatter-analytics.firebasestorage.app",
  messagingSenderId: "829817380487",
  appId: "1:829817380487:web:ba763d110926f55b836222"
};

// 2. Replace these 3 entries with the exact Firebase Auth UIDs of your 3 managers
export const AUTHORIZED_MANAGER_UIDS = [
  "VzjkQE84Exa3i7KuH33mnNJz4kf1",
  "dkiWgHohSqhQysCPbQaNBbenJgn1",
  "rdyCO6x6UsMuUXIYxNnTpla9TVh1"
];

const LOCAL_STORAGE_KEY = "chatterpulse_state_v1";
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("chatterpulse_sync") : null;

let app = null;
let auth = null;
let db = null;
let cloudEnabled = false;

try {
  if (firebaseConfig.apiKey && !firebaseConfig.apiKey.startsWith("YOUR_")) {
    app = initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    cloudEnabled = true;
  }
} catch (err) {
  console.warn("Firebase init fallback:", err);
  cloudEnabled = false;
}

export function isCloudEnabled() {
  return cloudEnabled;
}

export function isAuthorizedManagerUid(uid) {
  if (!uid) return false;
  return AUTHORIZED_MANAGER_UIDS.includes(uid);
}

/**
 * Attaches Firebase's onAuthStateChanged observer.
 * Enforces that only the 3 allowlisted UIDs stay signed in as managers.
 */
export function observeManagerAuth(onAuthEvaluated) {
  if (!cloudEnabled || !auth) {
    // Offline/unconfigured demo mode before Firebase keys are pasted
    onAuthEvaluated({
      mode: "unconfigured",
      user: null,
      isAuthorized: false
    });
    return () => {};
  }

  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      onAuthEvaluated({
        mode: "firebase",
        user: null,
        isAuthorized: false
      });
      return;
    }

    const allowed = isAuthorizedManagerUid(user.uid);
    if (!allowed) {
      await signOut(auth);
      onAuthEvaluated({
        mode: "firebase",
        user: null,
        isAuthorized: false,
        rejectedUid: user.uid
      });
      return;
    }

    onAuthEvaluated({
      mode: "firebase",
      user,
      isAuthorized: true
    });
  });
}

export async function loginManagerWithEmail(email, password) {
  if (!cloudEnabled || !auth) {
    throw new Error("Add your Firebase project config in js/firebase-config.js to use Firebase Authentication.");
  }

  const credential = await signInWithEmailAndPassword(auth, email, password);
  const uid = credential.user?.uid;

  if (!isAuthorizedManagerUid(uid)) {
    await signOut(auth);
    throw new Error(`Access denied: UID (${uid}) is not one of the 3 authorized manager accounts.`);
  }

  return credential.user;
}

export async function logoutManager() {
  if (cloudEnabled && auth) {
    await signOut(auth);
  }
}

// Local state & cross-tab sync helpers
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
    if (channel) {
      channel.postMessage({ type: "STATE_UPDATED", state });
    }
  } catch (err) {
    console.error("Failed saving local state:", err);
  }
}

export function subscribeLocalUpdates(callback) {
  const onStorage = (e) => {
    if (e.key === LOCAL_STORAGE_KEY && e.newValue) {
      callback(JSON.parse(e.newValue));
    }
  };
  window.addEventListener("storage", onStorage);

  const onChannel = (msg) => {
    if (msg.data?.type === "STATE_UPDATED" && msg.data.state) {
      callback(msg.data.state);
    }
  };
  if (channel) channel.addEventListener("message", onChannel);

  return () => {
    window.removeEventListener("storage", onStorage);
    if (channel) channel.removeEventListener("message", onChannel);
  };
}

// Firestore write/subscribe helpers
export async function cloudSaveChatter(chatter) {
  if (!cloudEnabled) return;
  await setDoc(doc(db, "chatters", chatter.id), chatter, { merge: true });
}

export async function cloudDeleteChatter(chatterId) {
  if (!cloudEnabled) return;
  await deleteDoc(doc(db, "chatters", chatterId));
}

export async function cloudSaveConfig(configDoc) {
  if (!cloudEnabled) return;
  await setDoc(doc(db, "agency_config", "main"), configDoc, { merge: true });
}

export async function cloudSaveArchive(snapshot) {
  if (!cloudEnabled) return;
  await setDoc(doc(db, "weekly_archives", snapshot.id), snapshot);
}

export function subscribeCloudChatters(onData) {
  if (!cloudEnabled) return () => {};
  const q = query(collection(db, "chatters"));
  return onSnapshot(q, (snap) => {
    const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    onData(list);
  });
}

export function subscribeCloudConfig(onData) {
  if (!cloudEnabled) return () => {};
  return onSnapshot(doc(db, "agency_config", "main"), (snap) => {
    if (snap.exists()) onData(snap.data());
  });
}

export function subscribeCloudArchives(onData) {
  if (!cloudEnabled) return () => {};
  const q = query(collection(db, "weekly_archives"), orderBy("archivedAt", "desc"));
  return onSnapshot(q, (snap) => {
    onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  });
}