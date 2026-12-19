
/* =========================================================
   EXAM PILOT — SHARED STUDENT PROGRESS TRACKER
   Version: 2.0
   Handles:
   - JAMB, WAEC and NECO practice
   - CBT results
   - Study sessions
   - Student progress and history
   - Multiple browser tabs
   - Firebase authentication
   ========================================================= */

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

/* =========================================================
   1. FIREBASE CONFIGURATION
   ========================================================= */

export const firebaseConfig = {
  apiKey: "AIzaSyD05LRLDK3x4EohzvGFNTCwP0eaF50HoaE",
  authDomain: "exam-pilot-51fbe.firebaseapp.com",
  projectId: "exam-pilot-51fbe",
  storageBucket: "exam-pilot-51fbe.firebasestorage.app",
  messagingSenderId: "861356898551",
  appId: "1:861356898551:web:002760b4e0838fb39b7bf2"
};

const app = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

export const auth = getAuth(app);

/* =========================================================
   2. STORAGE CONFIGURATION
   ========================================================= */

const PRACTICE_PREFIX = "ep_practice_";
const STUDY_PREFIX = "ep_study_";

const MAX_RECORDS = 1000;

let currentUser = null;
let authReady = false;
let authPromise = null;
let persistencePromise = null;

const isBrowser = typeof window !== "undefined";

/* =========================================================
   3. GENERAL UTILITIES
   ========================================================= */

function makeId(prefix) {
  if (typeof crypto !== "undefined" &&
      typeof crypto.randomUUID === "function") {
    return prefix + "_" + crypto.randomUUID();
  }

  return prefix + "_" +
    Date.now() + "_" +
    Math.random().toString(36).slice(2, 12);
}

function cleanText(value, fallback, maxLength = 150) {
  const result = String(value ?? fallback)
    .trim()
    .slice(0, maxLength);

  return result || fallback;
}

function cleanNumber(value, fallback = 0) {
  const number = Number(value);

  return Number.isFinite(number)
    ? number
    : fallback;
}

function normalizeExam(exam, fallback = "JAMB") {
  const value = cleanText(exam, fallback, 30).toUpperCase();

  return ["JAMB", "WAEC", "NECO", "ALL"].includes(value)
    ? value
    : fallback;
}

function storageAvailable() {
  try {
    const key = "__ep_storage_test__";

    localStorage.setItem(key, "1");
    localStorage.removeItem(key);

    return true;
  } catch {
    return false;
  }
}

function storageKey(type, uid) {
  return (type === "practice" ? PRACTICE_PREFIX : STUDY_PREFIX) + uid;
}

/* =========================================================
   4. FIREBASE AUTHENTICATION
   ========================================================= */

function initializePersistence() {
  if (!persistencePromise) {
    persistencePromise = setPersistence(
      auth,
      browserLocalPersistence
    ).catch(error => {
      console.warn(
        "Exam Pilot: Firebase persistence warning:",
        error
      );
      return false;
    });
  }

  return persistencePromise;
}

export function getActiveUid() {
  // Never use an old saved UID as proof of authentication.
  return auth.currentUser?.uid || null;
}

export function getCurrentUser() {
  return auth.currentUser || currentUser || null;
}

export async function waitForUser() {
  if (authReady) {
    return auth.currentUser || null;
  }

  if (!authPromise) {
    authPromise = (async () => {
      await initializePersistence();

      if (typeof auth.authStateReady === "function") {
        await auth.authStateReady();
      }

      return new Promise(resolve => {
        const unsubscribe = onAuthStateChanged(
          auth,
          user => {
            currentUser = user || null;
            authReady = true;

            unsubscribe();
            resolve(user || null);
          },
          error => {
            console.error(
              "Exam Pilot: Authentication error:",
              error
            );

            currentUser = null;
            authReady = true;

            unsubscribe();
            resolve(null);
          }
        );
      });
    })();
  }

  return authPromise;
}

// Keep the user state updated when login/logout happens.
onAuthStateChanged(auth, user => {
  currentUser = user || null;
  authReady = true;

  notifyProgress({
    uid: user?.uid || null,
    authenticationChanged: true
  });
});

/* =========================================================
   5. READ AND WRITE PROGRESS
   ========================================================= */

function readList(key) {
  try {
    const raw = localStorage.getItem(key);

    if (!raw) return [];

    const parsed = JSON.parse(raw);

    if (!Array.isArray(parsed)) return [];

    return parsed.filter(item =>
      item &&
      typeof item === "object" &&
      typeof item.id === "string"
    );
  } catch (error) {
    console.error(
      "Exam Pilot: Could not read progress:",
      error
    );

    return [];
  }
}

function writeList(key, records) {
  try {
    const trimmed = records.slice(-MAX_RECORDS);

    localStorage.setItem(
      key,
      JSON.stringify(trimmed)
    );

    return true;
  } catch (error) {
    console.error(
      "Exam Pilot: Could not save progress:",
      error
    );

    return false;
  }
}

function notifyProgress(detail = {}) {
  if (!isBrowser) return;

  window.dispatchEvent(
    new CustomEvent("ep:progress-updated", {
      detail: {
        ...detail,
        updatedAt: new Date().toISOString()
      }
    })
  );
}

/* =========================================================
   6. RECORD CBT / PRACTICE PROGRESS
   ========================================================= */

export async function recordPracticeSession({
  exam = "JAMB",
  subject = "General",
  score = 0,
  total = 0,
  durationSec = 0,
  mode = "Practice",
  year = null,
  difficulty = "All",
  completed = true
} = {}) {

  await waitForUser();

  const uid = getActiveUid();

  if (!uid) {
    console.warn(
      "Exam Pilot: Practice not saved. Student is not authenticated."
    );
    return null;
  }

  const cleanTotal = Math.max(
    0,
    Math.floor(cleanNumber(total))
  );

  const cleanScore = Math.max(
    0,
    Math.min(
      cleanTotal,
      Math.floor(cleanNumber(score))
    )
  );

  const percentage = cleanTotal > 0
    ? Math.round((cleanScore / cleanTotal) * 100)
    : 0;

  const record = {
    id: makeId("prac"),
    type: "practice",

    exam: normalizeExam(exam),

    subject: cleanText(subject, "General"),

    score: cleanScore,
    total: cleanTotal,
    percentage,

    durationSec: Math.max(
      0,
      Math.round(cleanNumber(durationSec))
    ),

    mode: cleanText(mode, "Practice"),
    year: year === null ? null : cleanText(year, "", 20),
    difficulty: cleanText(difficulty, "All"),

    completed: Boolean(completed),

    completedAt: new Date().toISOString(),
    timestamp: Date.now()
  };

  const key = storageKey("practice", uid);
  const records = readList(key);

  records.push(record);

  if (!writeList(key, records)) {
    return null;
  }

  notifyProgress({
    uid,
    type: "practice",
    record
  });

  return record;
}

/* =========================================================
   7. RECORD STUDY PROGRESS
   ========================================================= */

export async function recordStudySession({
  portal = "Study Portal",
  exam = "ALL",
  subject = "General",
  topic = "Study Topic",
  minutes = 5,
  completed = true
} = {}) {

  await waitForUser();

  const uid = getActiveUid();

  if (!uid) {
    console.warn(
      "Exam Pilot: Study not saved. Student is not authenticated."
    );
    return null;
  }

  const cleanMinutes = Math.max(
    1,
    Math.round(cleanNumber(minutes, 1))
  );

  const record = {
    id: makeId("study"),
    type: "study",

    portal: cleanText(portal, "Study Portal"),
    exam: normalizeExam(exam, "ALL"),

    subject: cleanText(subject, "General"),
    topic: cleanText(topic, "Study Topic"),

    minutes: cleanMinutes,
    completed: Boolean(completed),

    completedAt: new Date().toISOString(),
    timestamp: Date.now()
  };

  const key = storageKey("study", uid);
  const records = readList(key);

  records.push(record);

  if (!writeList(key, records)) {
    return null;
  }

  notifyProgress({
    uid,
    type: "study",
    record
  });

  return record;
}

/* =========================================================
   8. GET STUDENT PROGRESS
   ========================================================= */

export function getUserProgress(uid = getActiveUid()) {
  if (!uid) {
    return {
      practice: [],
      study: []
    };
  }

  return {
    practice: readList(
      storageKey("practice", uid)
    ),

    study: readList(
      storageKey("study", uid)
    )
  };
}

/* =========================================================
   9. CALCULATE STUDENT STATISTICS
   ========================================================= */

export function getProgressStats(uid = getActiveUid()) {
  const data = getUserProgress(uid);

  const practice = data.practice;
  const study = data.study;

  const totalQuestions = practice.reduce(
    (sum, item) => sum + (Number(item.total) || 0),
    0
  );

  const correctAnswers = practice.reduce(
    (sum, item) => sum + (Number(item.score) || 0),
    0
  );

  const incorrectAnswers = Math.max(
    0,
    totalQuestions - correctAnswers
  );

  const totalPracticeSessions = practice.length;

  const totalStudySessions = study.length;

  const totalStudyMinutes = study.reduce(
    (sum, item) => sum + (
      item.completed ? Number(item.minutes) || 0 : 0
    ),
    0
  );

  const averageScore = totalQuestions > 0
    ? Math.round(
        (correctAnswers / totalQuestions) * 100
      )
    : 0;

  return {
    totalQuestions,
    correctAnswers,
    incorrectAnswers,

    totalPracticeSessions,
    totalStudySessions,

    totalStudyMinutes,

    averageScore,

    totalSessions:
      totalPracticeSessions + totalStudySessions,

    practice,
    study
  };
}

/* =========================================================
   10. FILTER PRACTICE HISTORY
   ========================================================= */

export function getPracticeHistory({
  uid = getActiveUid(),
  exam = "ALL",
  subject = "ALL"
} = {}) {

  const records = getUserProgress(uid).practice;

  return records.filter(record => {
    const examMatches =
      exam === "ALL" ||
      record.exam === normalizeExam(exam);

    const subjectMatches =
      subject === "ALL" ||
      record.subject.toLowerCase() ===
        String(subject).toLowerCase();

    return examMatches && subjectMatches;
  }).sort((a, b) => b.timestamp - a.timestamp);
}

/* =========================================================
   11. CLEAR STUDENT PROGRESS
   ========================================================= */

export function clearUserProgress(uid = getActiveUid()) {
  if (!uid) return false;

  try {
    localStorage.removeItem(
      storageKey("practice", uid)
    );

    localStorage.removeItem(
      storageKey("study", uid)
    );

    notifyProgress({
      uid,
      cleared: true
    });

    return true;

  } catch (error) {
    console.error(
      "Exam Pilot: Could not clear progress:",
      error
    );

    return false;
  }
}

/* =========================================================
   12. CROSS-TAB PROGRESS NOTIFICATIONS
   ========================================================= */

if (isBrowser) {
  window.addEventListener("storage", event => {
    if (
      event.key &&
      (
        event.key.startsWith(PRACTICE_PREFIX) ||
        event.key.startsWith(STUDY_PREFIX)
      )
    ) {
      notifyProgress({
        crossTab: true,
        key: event.key
      });
    }
  });

  /* =======================================================
     13. PUBLIC EXAM PILOT TRACKER API
     ======================================================= */

  window.ExamPilotTracker = {
    auth,

    waitForUser,
    getActiveUid,
    getCurrentUser,

    recordPracticeSession,
    recordStudySession,

    getUserProgress,
    getProgressStats,
    getPracticeHistory,

    clearUserProgress
  };
}

/* =========================================================
   14. INITIALISE TRACKER
   ========================================================= */

initializePersistence();

console.info(
  "Exam Pilot Progress Tracker v2.0 loaded successfully."
);
