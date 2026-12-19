// tracker.js — Shared Exam Pilot Practice & Study Portal Progress Tracker
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import { getAuth, onAuthStateChanged, setPersistence, browserLocalPersistence } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";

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

function getActiveUid() {
  if (auth.currentUser?.uid) return auth.currentUser.uid;
  try {
    return sessionStorage.getItem("ep_verified_uid") || null;
  } catch {
    return null;
  }
}

export async function waitForUser() {
  await setPersistence(auth, browserLocalPersistence);
  if (typeof auth.authStateReady === "function") {
    await auth.authStateReady();
  }
  return new Promise(resolve => {
    const unsub = onAuthStateChanged(auth, user => {
      unsub();
      resolve(user || null);
    });
  });
}

// 1. Call this when a student submits a CBT / Practice Quiz in practice.html
export function recordPracticeSession({ exam = "JAMB", subject = "General", score = 0, total = 0, durationSec = 0 }) {
  const uid = getActiveUid();
  if (!uid) return null;

  const key = PRACTICE_PREFIX + uid;
  const list = JSON.parse(localStorage.getItem(key) || "[]");
  const cleanTotal = Math.max(0, Number(total) || 0);
  const cleanScore = Math.max(0, Math.min(cleanTotal, Number(score) || 0));

  const record = {
    id: "prac_" + Date.now(),
    type: "practice",
    exam: String(exam).toUpperCase(),
    subject: String(subject).trim() || "General",
    score: cleanScore,
    total: cleanTotal,
    percentage: cleanTotal > 0 ? Math.round((cleanScore / cleanTotal) * 100) : 0,
    durationSec: Math.max(0, Number(durationSec) || 0),
    completedAt: new Date().toISOString()
  };

  list.push(record);
  localStorage.setItem(key, JSON.stringify(list.slice(-300)));
  return record;
}

// 2. Call this when a student reads a note, finishes a syllabus topic, or opens a PDF in study-library.html / study-notes.html
export function recordStudySession({
  portal = "Study Library",
  exam = "ALL",
  subject = "General",
  topic = "Study Topic",
  minutes = 5,
  completed = true
}) {
  const uid = getActiveUid();
  if (!uid) return null;

  const key = STUDY_PREFIX + uid;
  const list = JSON.parse(localStorage.getItem(key) || "[]");

  const record = {
    id: "study_" + Date.now(),
    type: "study",
    portal: String(portal).trim() || "Study Portal",
    exam: String(exam).toUpperCase(),
    subject: String(subject).trim() || "General",
    topic: String(topic).trim() || "Study Topic",
    minutes: Math.max(1, Math.round(Number(minutes) || 1)),
    completed: Boolean(completed),
    completedAt: new Date().toISOString()
  };

  list.push(record);
  localStorage.setItem(key, JSON.stringify(list.slice(-300)));
  return record;
}

export function getUserProgress(uid = getActiveUid()) {
  if (!uid) return { practice: [], study: [] };
  let practice = [];
  let study = [];
  try {
    practice = JSON.parse(localStorage.getItem(PRACTICE_PREFIX + uid) || "[]");
    study = JSON.parse(localStorage.getItem(STUDY_PREFIX + uid) || "[]");
  } catch {}
  return {
    practice: Array.isArray(practice) ? practice : [],
    study: Array.isArray(study) ? study : []
  };
}

export function clearUserProgress(uid = getActiveUid()) {
  if (!uid) return;
  localStorage.removeItem(PRACTICE_PREFIX + uid);
  localStorage.removeItem(STUDY_PREFIX + uid);
}
