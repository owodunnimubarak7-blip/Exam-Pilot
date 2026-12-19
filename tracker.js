// tracker.js — Exam Pilot Shared Progress Tracker (CBT Practice + Study Portal)
import {
  initializeApp,
  getApps
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";

import {
  getAuth,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";

export const firebaseConfig = {
  apiKey: "AIzaSyD05LRLDK3x4EohzvGFNTCwP0eaF50HoaE",
  authDomain: "exam-pilot-51fbe.firebaseapp.com",
  projectId: "exam-pilot-51fbe",
  storageBucket: "exam-pilot-51fbe.firebasestorage.app",
  messagingSenderId: "861356898551",
  appId: "1:861356898551:web:002760b4e0838fb39b7bf2"
};

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
export const auth = getAuth(app);

const PRACTICE_PREFIX = "ep_practice_";
const STUDY_PREFIX = "ep_study_";
const LAST_UID_KEY = "ep_last_uid";
const SESSION_UID_KEY = "ep_verified_uid";
const MAX_RECORDS = 300;

let cachedUid = null;
let authWaitPromise = null;

function isStorageAvailable(storage) {
  try {
    const testKey = "__ep_test__";
    storage.setItem(testKey, "1");
    storage.removeItem(testKey);
    return true;
  } catch {
    return false;
  }
}

function saveUid(uid) {
  if (!uid || typeof uid !== "string") return;
  cachedUid = uid;
  try {
    if (isStorageAvailable(sessionStorage)) {
      sessionStorage.setItem(SESSION_UID_KEY, uid);
    }
  } catch {}
  try {
    if (isStorageAvailable(localStorage)) {
      localStorage.setItem(LAST_UID_KEY, uid);
    }
  } catch {}
}

export function getActiveUid() {
  if (auth.currentUser?.uid) {
    saveUid(auth.currentUser.uid);
    return auth.currentUser.uid;
  }
  if (cachedUid) return cachedUid;

  try {
    const sessionUid = sessionStorage.getItem(SESSION_UID_KEY);
    if (sessionUid) {
      cachedUid = sessionUid;
      return sessionUid;
    }
  } catch {}

  try {
    const localUid = localStorage.getItem(LAST_UID_KEY);
    if (localUid) {
      cachedUid = localUid;
      return localUid;
    }
  } catch {}

  return null;
}

export async function waitForUser() {
  if (!authWaitPromise) {
    authWaitPromise = (async () => {
      try {
        await setPersistence(auth, browserLocalPersistence);
      } catch (err) {
        console.warn("Exam Pilot tracker: persistence warning:", err);
      }

      if (typeof auth.authStateReady === "function") {
        try {
          await auth.authStateReady();
        } catch (err) {
          console.warn("Exam Pilot tracker: authStateReady warning:", err);
        }
      }

      return new Promise(resolve => {
        let settled = false;
        const finish = user => {
          if (settled) return;
          settled = true;
          if (user?.uid) saveUid(user.uid);
          resolve(user || null);
        };

        const unsub = onAuthStateChanged(
          auth,
          user => {
            unsub();
            finish(user);
          },
          err => {
            console.error("Exam Pilot tracker: auth listener error:", err);
            unsub();
            finish(auth.currentUser || null);
          }
        );

        // Safety timeout so callers never hang indefinitely
        setTimeout(() => {
          unsub();
          finish(auth.currentUser || null);
        }, 6000);
      });
    })();
  }

  const user = await authWaitPromise;
  if (user?.uid) return user;
  if (auth.currentUser?.uid) {
    saveUid(auth.currentUser.uid);
    return auth.currentUser;
  }
  return null;
}

onAuthStateChanged(auth, user => {
  if (user?.uid) {
    saveUid(user.uid);
  }
});

function readList(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn("Exam Pilot tracker: read error for", key, err);
    return [];
  }
}

function writeList(key, list) {
  try {
    const trimmed = list.slice(-MAX_RECORDS);
    localStorage.setItem(key, JSON.stringify(trimmed));
    return true;
  } catch (err) {
    console.error("Exam Pilot tracker: write error for", key, err);
    return false;
  }
}

function normalizeExam(exam, fallback = "JAMB") {
  const cleaned = String(exam || fallback).trim().toUpperCase();
  if (["JAMB", "WAEC", "NECO", "ALL"].includes(cleaned)) return cleaned;
  return fallback;
}

export async function recordPracticeSession({
  exam = "JAMB",
  subject = "General",
  score = 0,
  total = 0,
  durationSec = 0
} = {}) {
  const user = await waitForUser();
  const uid = user?.uid || getActiveUid();
  if (!uid) {
    console.warn("Exam Pilot tracker: skipped practice record (no uid).");
    return null;
  }

  const cleanTotal = Math.max(0, Number(total) || 0);
  const cleanScore = Math.max(0, Math.min(cleanTotal || Infinity, Number(score) || 0));
  const percentage = cleanTotal > 0 ? Math.round((cleanScore / cleanTotal) * 100) : 0;

  const record = {
    id: "prac_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    type: "practice",
    exam: normalizeExam(exam, "JAMB"),
    subject: String(subject || "General").trim() || "General",
    score: cleanScore,
    total: cleanTotal,
    percentage,
    durationSec: Math.max(0, Math.round(Number(durationSec) || 0)),
    completedAt: new Date().toISOString()
  };

  const key = PRACTICE_PREFIX + uid;
  const list = readList(key);
  list.push(record);

  if (!writeList(key, list)) return null;
  window.dispatchEvent(new CustomEvent("ep:progress-updated", { detail: { uid, record } }));
  return record;
}

export async function recordStudySession({
  portal = "Study Portal",
  exam = "ALL",
  subject = "General",
  topic = "Study Topic",
  minutes = 5,
  completed = true
} = {}) {
  const user = await waitForUser();
  const uid = user?.uid || getActiveUid();
  if (!uid) {
    console.warn("Exam Pilot tracker: skipped study record (no uid).");
    return null;
  }

  const record = {
    id: "study_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    type: "study",
    portal: String(portal || "Study Portal").trim() || "Study Portal",
    exam: normalizeExam(exam, "ALL"),
    subject: String(subject || "General").trim() || "General",
    topic: String(topic || "Study Topic").trim() || "Study Topic",
    minutes: Math.max(1, Math.round(Number(minutes) || 1)),
    completed: Boolean(completed),
    completedAt: new Date().toISOString()
  };

  const key = STUDY_PREFIX + uid;
  const list = readList(key);
  list.push(record);

  if (!writeList(key, list)) return null;
  window.dispatchEvent(new CustomEvent("ep:progress-updated", { detail: { uid, record } }));
  return record;
}

export function getUserProgress(uid = getActiveUid()) {
  if (!uid) return { practice: [], study: [] };
  return {
    practice: readList(PRACTICE_PREFIX + uid),
    study: readList(STUDY_PREFIX + uid)
  };
}

export function clearUserProgress(uid = getActiveUid()) {
  if (!uid) return false;
  try {
    localStorage.removeItem(PRACTICE_PREFIX + uid);
    localStorage.removeItem(STUDY_PREFIX + uid);
    window.dispatchEvent(new CustomEvent("ep:progress-updated", { detail: { uid, cleared: true } }));
    return true;
  } catch (err) {
    console.error("Exam Pilot tracker: clear error:", err);
    return false;
  }
}

if (typeof window !== "undefined") {
  window.ExamPilotTracker = {
    auth,
    waitForUser,
    getActiveUid,
    recordPracticeSession,
    recordStudySession,
    getUserProgress,
    clearUserProgress
  };
}
