
/* =========================================================
   EXAM PILOT — SHARED STUDENT PROGRESS TRACKER
   VERSION 4.0 — FIRESTORE CLOUD EDITION

   FEATURES:
   - Firebase Authentication
   - Cloud Firestore synchronization
   - JAMB, WAEC and NECO CBT results
   - General study session tracking
   - Individual study-note tracking
   - Note reading duration
   - Note completion tracking
   - Note opening history
   - Cross-device synchronization
   - Local progress cache
   - Automatic cloud synchronization
   - Student-specific data security
   - Multiple browser tabs
   - Study progress statistics
   ========================================================= */


/* =========================================================
   1. FIREBASE IMPORTS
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

import {
  getFirestore,
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  writeBatch
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";


/* =========================================================
   2. FIREBASE CONFIGURATION

   KEEP THE SAME FIREBASE PROJECT.
   ========================================================= */

export const firebaseConfig = {
  apiKey: "AIzaSyD05LRLDK3x4EohzvGFNTCwP0eaF50HoaE",
  authDomain: "exam-pilot-51fbe.firebaseapp.com",
  projectId: "exam-pilot-51fbe",
  storageBucket: "exam-pilot-51fbe.firebasestorage.app",
  messagingSenderId: "861356898551",
  appId: "1:861356898551:web:002760b4e0838fb39b7bf2"
};


/* =========================================================
   3. INITIALISE FIREBASE
   ========================================================= */

const app = getApps().length
  ? getApps()[0]
  : initializeApp(firebaseConfig);

export const auth = getAuth(app);

export const db = getFirestore(app);


/* =========================================================
   4. TRACKER CONFIGURATION
   ========================================================= */

const PRACTICE_PREFIX = "ep_practice_";
const STUDY_PREFIX = "ep_study_";
const STUDY_NOTE_PREFIX = "ep_study_notes_";

const MAX_RECORDS = 1000;

const PRACTICE_COLLECTION = "practice";
const STUDY_COLLECTION = "study";
const STUDY_NOTE_COLLECTION = "studyNotes";

let currentUser = null;
let authReady = false;
let authPromise = null;
let persistencePromise = null;

const isBrowser = typeof window !== "undefined";

const syncPromises = new Map();


/* =========================================================
   5. GENERAL UTILITIES
   ========================================================= */

function makeId(prefix) {

  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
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

  const value = cleanText(
    exam,
    fallback,
    30
  ).toUpperCase();

  return ["JAMB", "WAEC", "NECO", "ALL"].includes(value)
    ? value
    : fallback;

}


function normalizeStatus(status) {

  const value = String(status || "")
    .trim()
    .toLowerCase();

  if (value === "completed") return "completed";

  if (
    value === "in-progress" ||
    value === "in progress"
  ) {
    return "in-progress";
  }

  return "not-started";

}


function storageKey(type, uid) {

  const prefixes = {
    practice: PRACTICE_PREFIX,
    study: STUDY_PREFIX,
    studyNotes: STUDY_NOTE_PREFIX
  };

  return prefixes[type] + uid;

}


function cloudCollection(uid, type) {

  return collection(
    db,
    "users",
    uid,
    type
  );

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
   6. FIREBASE AUTHENTICATION
   ========================================================= */

function initializePersistence() {

  if (!persistencePromise) {

    persistencePromise = setPersistence(
      auth,
      browserLocalPersistence
    ).catch(error => {

      console.warn(
        "Exam Pilot: Persistence warning:",
        error
      );

      return false;

    });

  }

  return persistencePromise;

}


export function getActiveUid() {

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

      if (
        typeof auth.authStateReady === "function"
      ) {

        await auth.authStateReady();

        currentUser = auth.currentUser || null;

        authReady = true;

        return currentUser;

      }

      return new Promise(resolve => {

        let unsubscribe = () => {};

        unsubscribe = onAuthStateChanged(
          auth,
          user => {

            currentUser = user || null;

            authReady = true;

            unsubscribe();

            resolve(currentUser);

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


/* =========================================================
   7. LOCAL STORAGE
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
      "Exam Pilot: Local read error:",
      error
    );

    return [];

  }

}


function writeList(key, records) {

  try {

    localStorage.setItem(
      key,
      JSON.stringify(records.slice(-MAX_RECORDS))
    );

    return true;

  } catch (error) {

    console.error(
      "Exam Pilot: Local save error:",
      error
    );

    return false;

  }

}


/* =========================================================
   8. STUDY NOTE DOCUMENT IDENTIFICATION
   ========================================================= */

// Each catalogue note gets one stable Firestore document ID.
// This prevents repeated opens from creating duplicate notes.

function getStudyNoteDocumentId(noteId) {

  const safeId = String(noteId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .slice(0, 120);

  if (!safeId) {
    throw new Error("A valid study note ID is required.");
  }

  return "note_" + safeId;

}


function getStudyNoteReference(uid, noteId) {

  return doc(
    db,
    "users",
    uid,
    STUDY_NOTE_COLLECTION,
    getStudyNoteDocumentId(noteId)
  );

}


/* =========================================================
   9. CLOUD RECORD HELPERS
   ========================================================= */

async function uploadRecords(uid, type, records) {

  if (!uid || !Array.isArray(records)) {
    return false;
  }

  for (
    let i = 0;
    i < records.length;
    i += 400
  ) {

    const batch = writeBatch(db);

    const group = records.slice(i, i + 400);

    group.forEach(record => {

      if (!record.id) return;

      const reference = doc(
        db,
        "users",
        uid,
        type,
        record.id
      );

      batch.set(reference, record);

    });

    await batch.commit();

  }

  return true;

}


async function downloadRecords(uid, type) {

  const snapshot = await getDocs(
    cloudCollection(uid, type)
  );

  return snapshot.docs.map(item => ({

    ...item.data(),

    id: item.id

  }));

}


function mergeRecords(localRecords, cloudRecords) {

  const records = new Map();

  cloudRecords.forEach(record => {

    records.set(record.id, record);

  });

  localRecords.forEach(record => {

    if (!records.has(record.id)) {

      records.set(record.id, record);

    }

  });

  return Array.from(records.values())

    .sort((a, b) =>
      (Number(a.timestamp) || 0) -
      (Number(b.timestamp) || 0)
    )

    .slice(-MAX_RECORDS);

}


/* =========================================================
   10. MERGE INDIVIDUAL STUDY NOTE PROGRESS
   ========================================================= */

// Study note records have a stable ID.
// Completion is preserved during synchronization.

function mergeStudyNoteRecords(localRecords, cloudRecords) {

  const records = new Map();

  cloudRecords.forEach(record => {

    records.set(record.id, record);

  });

  localRecords.forEach(local => {

    const existing = records.get(local.id);

    if (!existing) {

      records.set(local.id, local);

      return;

    }

    const localTime = Number(
      local.updatedAt || local.timestamp || 0
    );

    const cloudTime = Number(
      existing.updatedAt || existing.timestamp || 0
    );

    const latest = localTime > cloudTime
      ? local
      : existing;

    records.set(local.id, {

      ...existing,
      ...latest,

      // Never lose a completion record.
      completed:
        Boolean(existing.completed) ||
        Boolean(local.completed),

      status:
        existing.completed || local.completed
          ? "completed"
          : normalizeStatus(latest.status),

      completedAt:
        existing.completedAt ||
        local.completedAt ||
        null,

      startedAt:
        existing.startedAt ||
        local.startedAt ||
        null,

      openCount: Math.max(
        Number(existing.openCount) || 0,
        Number(local.openCount) || 0
      ),

      totalReadingMinutes: Math.max(
        Number(existing.totalReadingMinutes) || 0,
        Number(local.totalReadingMinutes) || 0
      )

    });

  });

  return Array.from(records.values())
    .sort((a, b) =>
      (Number(a.updatedAt || a.timestamp) || 0) -
      (Number(b.updatedAt || b.timestamp) || 0)
    )
    .slice(-MAX_RECORDS);

}


/* =========================================================
   11. SYNCHRONIZE STUDENT DATA
   ========================================================= */

export async function syncUserProgress(uid = getActiveUid()) {

  if (!uid) return false;

  if (syncPromises.has(uid)) {
    return syncPromises.get(uid);
  }

  const operation = (async () => {

    try {

      if (getActiveUid() !== uid) {
        return false;
      }

      const localPractice = readList(
        storageKey("practice", uid)
      );

      const localStudy = readList(
        storageKey("study", uid)
      );

      const localStudyNotes = readList(
        storageKey("studyNotes", uid)
      );

      const [
        cloudPractice,
        cloudStudy,
        cloudStudyNotes
      ] = await Promise.all([

        downloadRecords(uid, PRACTICE_COLLECTION),

        downloadRecords(uid, STUDY_COLLECTION),

        downloadRecords(uid, STUDY_NOTE_COLLECTION)

      ]);

      if (getActiveUid() !== uid) {
        return false;
      }

      const practice = mergeRecords(
        localPractice,
        cloudPractice
      );

      const study = mergeRecords(
        localStudy,
        cloudStudy
      );

      const studyNotes = mergeStudyNoteRecords(
        localStudyNotes,
        cloudStudyNotes
      );

      writeList(
        storageKey("practice", uid),
        practice
      );

      writeList(
        storageKey("study", uid),
        study
      );

      writeList(
        storageKey("studyNotes", uid),
        studyNotes
      );

      if (getActiveUid() !== uid) {
        return false;
      }

      await Promise.all([

        uploadRecords(
          uid,
          PRACTICE_COLLECTION,
          practice
        ),

        uploadRecords(
          uid,
          STUDY_COLLECTION,
          study
        ),

        uploadRecords(
          uid,
          STUDY_NOTE_COLLECTION,
          studyNotes
        )

      ]);

      notifyProgress({

        uid,

        synchronized: true

      });

      console.info(
        "Exam Pilot: All student progress synchronized."
      );

      return true;

    } catch (error) {

      console.error(
        "Exam Pilot: Cloud synchronization failed:",
        error
      );

      notifyProgress({

        uid,

        synchronized: false,

        error: error.code || error.message

      });

      return false;

    }

  })();

  syncPromises.set(uid, operation);

  try {

    return await operation;

  } finally {

    if (syncPromises.get(uid) === operation) {

      syncPromises.delete(uid);

    }

  }

}


/* =========================================================
   12. AUTOMATIC AUTHENTICATION LISTENER
   ========================================================= */

onAuthStateChanged(auth, async user => {

  currentUser = user || null;

  authReady = true;

  notifyProgress({

    uid: user?.uid || null,

    authenticationChanged: true

  });

  if (user) {

    await syncUserProgress(user.uid);

  }

});


/* =========================================================
   13. RECORD CBT / PRACTICE PROGRESS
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
    ? Math.round(
        (cleanScore / cleanTotal) * 100
      )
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

    year: year === null
      ? null
      : cleanText(year, "", 20),

    difficulty: cleanText(
      difficulty,
      "All"
    ),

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

    record,

    localSaved: true

  });

  try {

    await setDoc(

      doc(
        db,
        "users",
        uid,
        PRACTICE_COLLECTION,
        record.id
      ),

      record

    );

    notifyProgress({

      uid,

      type: "practice",

      record,

      cloudSaved: true

    });

  } catch (error) {

    console.error(
      "Exam Pilot: Cloud practice save failed:",
      error
    );

    notifyProgress({

      uid,

      type: "practice",

      record,

      cloudSaved: false

    });

  }

  return record;

}


/* =========================================================
   14. RECORD GENERAL STUDY SESSION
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
    0,
    Math.round(cleanNumber(minutes))
  );

  const timestamp = Date.now();

  const record = {

    id: makeId("study"),

    type: "study",

    portal: cleanText(
      portal,
      "Study Portal"
    ),

    exam: normalizeExam(exam, "ALL"),

    subject: cleanText(subject, "General"),

    topic: cleanText(topic, "Study Topic"),

    minutes: cleanMinutes,

    completed: Boolean(completed),

    completedAt: completed
      ? new Date(timestamp).toISOString()
      : null,

    timestamp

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

    record,

    localSaved: true

  });

  try {

    await setDoc(

      doc(
        db,
        "users",
        uid,
        STUDY_COLLECTION,
        record.id
      ),

      record

    );

    notifyProgress({

      uid,

      type: "study",

      record,

      cloudSaved: true

    });

  } catch (error) {

    console.error(
      "Exam Pilot: Cloud study save failed:",
      error
    );

    notifyProgress({

      uid,

      type: "study",

      record,

      cloudSaved: false

    });

  }

  return record;

}


/* =========================================================
   15. INDIVIDUAL STUDY NOTE TRACKING
   ========================================================= */

/*
   This function handles:

   action: "open"
   action: "read"
   action: "complete"

   OPEN:
   Records the first opening and increments openCount.

   READ:
   Adds reading minutes supplied by reader.html.

   COMPLETE:
   Marks the note as completed.

   A single note keeps the same document ID.
*/


export async function recordStudyNoteProgress({

  noteId,

  title = "Untitled Study Note",

  subject = "General",

  category = "study-notes",

  exam = "JAMB",

  action = "open",

  minutes = 0,

  completed = false,

  portal = "Study Notes",

  file = null

} = {}) {

  await waitForUser();

  const uid = getActiveUid();

  if (!uid) {

    console.warn(
      "Exam Pilot: Study note not saved. Student is not authenticated."
    );

    return null;

  }

  if (!noteId) {

    console.error(
      "Exam Pilot: A study note ID is required."
    );

    return null;

  }

  const validActions = [
    "open",
    "read",
    "complete"
  ];

  if (!validActions.includes(action)) {

    throw new Error(
      "Invalid study note action."
    );

  }

  const timestamp = Date.now();

  const noteDocumentId =
    getStudyNoteDocumentId(noteId);

  const key = storageKey("studyNotes", uid);

  const records = readList(key);

  const existingIndex = records.findIndex(item =>
    item.id === noteDocumentId
  );

  const existing = existingIndex >= 0
    ? records[existingIndex]
    : null;

  const isCompleted =
    Boolean(existing?.completed) ||
    Boolean(completed) ||
    action === "complete";

  const addedMinutes = Math.max(
    0,
    Math.min(
      1440,
      Math.round(cleanNumber(minutes))
    )
  );

  const previousMinutes = Number(
    existing?.totalReadingMinutes
  ) || 0;

  const firstStartedAt =
    existing?.startedAt ||
    new Date(timestamp).toISOString();

  const record = {

    id: noteDocumentId,

    noteId: cleanText(noteId, "", 180),

    type: "studyNote",

    title: cleanText(
      title,
      "Untitled Study Note"
    ),

    subject: cleanText(
      subject,
      "General"
    ),

    category: cleanText(
      category,
      "study-notes"
    ),

    exam: normalizeExam(exam, "JAMB"),

    portal: cleanText(
      portal,
      "Study Notes"
    ),

    file: file
      ? cleanText(file, "", 300)
      : existing?.file || null,

    status: isCompleted
      ? "completed"
      : "in-progress",

    completed: isCompleted,

    startedAt: firstStartedAt,

    lastReadAt: action === "read" || action === "open"
      ? new Date(timestamp).toISOString()
      : existing?.lastReadAt || null,

    completedAt: isCompleted
      ? (
          existing?.completedAt ||
          new Date(timestamp).toISOString()
        )
      : null,

    openCount:
      (Number(existing?.openCount) || 0) +
      (action === "open" ? 1 : 0),

    totalReadingMinutes:
      previousMinutes + addedMinutes,

    lastAction: action,

    updatedAt: timestamp,

    timestamp

  };

  // Save locally before attempting cloud synchronization.

  if (existingIndex >= 0) {

    records[existingIndex] = record;

  } else {

    records.push(record);

  }

  if (!writeList(key, records)) {

    console.error(
      "Exam Pilot: Could not save study note locally."
    );

    return null;

  }

  notifyProgress({

    uid,

    type: "studyNote",

    record,

    localSaved: true

  });

  // Save to the student's dedicated Firestore document.

  try {

    await setDoc(

      getStudyNoteReference(uid, noteId),

      record

    );

    notifyProgress({

      uid,

      type: "studyNote",

      record,

      cloudSaved: true

    });

  } catch (error) {

    console.error(
      "Exam Pilot: Study note cloud save failed:",
      error
    );

    notifyProgress({

      uid,

      type: "studyNote",

      record,

      cloudSaved: false,

      error: error.code || error.message

    });

  }

  return record;

}


/* =========================================================
   16. MARK STUDY NOTE AS COMPLETED
   ========================================================= */

export async function completeStudyNote({

  noteId,

  title = "Untitled Study Note",

  subject = "General",

  category = "study-notes",

  exam = "JAMB",

  portal = "Study Notes",

  file = null

} = {}) {

  return recordStudyNoteProgress({

    noteId,

    title,

    subject,

    category,

    exam,

    portal,

    file,

    action: "complete",

    completed: true

  });

}


/* =========================================================
   17. GET INDIVIDUAL STUDY NOTE PROGRESS
   ========================================================= */

export function getStudyNoteProgress(

  noteId,

  uid = getActiveUid()

) {

  if (!uid || !noteId) {
    return null;
  }

  const records = readList(
    storageKey("studyNotes", uid)
  );

  const documentId =
    getStudyNoteDocumentId(noteId);

  return records.find(record =>
    record.id === documentId ||
    record.noteId === String(noteId)
  ) || null;

}


/* =========================================================
   18. GET ALL STUDY NOTE PROGRESS
   ========================================================= */

export function getAllStudyNoteProgress(

  uid = getActiveUid()

) {

  if (!uid) return [];

  return readList(
    storageKey("studyNotes", uid)
  ).sort((a, b) =>
    (Number(b.updatedAt) || 0) -
    (Number(a.updatedAt) || 0)
  );

}


/* =========================================================
   19. STUDY NOTE STATISTICS
   ========================================================= */

export function getStudyNoteStats(

  uid = getActiveUid()

) {

  const records = getAllStudyNoteProgress(uid);

  const totalNotesStarted = records.length;

  const completedNotes = records.filter(
    item => item.completed === true ||
      item.status === "completed"
  ).length;

  const inProgressNotes = records.filter(
    item => item.status === "in-progress" &&
      !item.completed
  ).length;

  const totalReadingMinutes = records.reduce(
    (sum, item) =>
      sum + (
        Number(item.totalReadingMinutes) || 0
      ),
    0
  );

  const totalOpens = records.reduce(
    (sum, item) =>
      sum + (Number(item.openCount) || 0),
    0
  );

  const subjects = [
    ...new Set(
      records.map(item => item.subject).filter(Boolean)
    )
  ];

  return {

    totalNotesStarted,

    completedNotes,

    inProgressNotes,

    totalReadingMinutes,

    totalReadingHours:
      Math.round(totalReadingMinutes / 60 * 100) / 100,

    totalOpens,

    subjectsStudied: subjects.length,

    completionRate:
      totalNotesStarted > 0
        ? Math.round(
            completedNotes / totalNotesStarted * 100
          )
        : 0,

    records

  };

}


/* =========================================================
   20. GET COMPLETE STUDENT PROGRESS
   ========================================================= */

export function getUserProgress(uid = getActiveUid()) {

  if (!uid) {

    return {

      practice: [],

      study: [],

      studyNotes: []

    };

  }

  return {

    practice: readList(
      storageKey("practice", uid)
    ),

    study: readList(
      storageKey("study", uid)
    ),

    studyNotes: readList(
      storageKey("studyNotes", uid)
    )

  };

}


/* =========================================================
   21. REFRESH CLOUD PROGRESS
   ========================================================= */

export async function refreshUserProgress(

  uid = getActiveUid()

) {

  if (!uid) {

    return {

      practice: [],

      study: [],

      studyNotes: []

    };

  }

  if (getActiveUid() !== uid) {

    return {

      practice: [],

      study: [],

      studyNotes: []

    };

  }

  await syncUserProgress(uid);

  return getUserProgress(uid);

}


/* =========================================================
   22. CALCULATE STUDENT STATISTICS
   ========================================================= */

export function getProgressStats(uid = getActiveUid()) {

  const data = getUserProgress(uid);

  const practice = data.practice;

  const study = data.study;

  const studyNotes = data.studyNotes;

  const totalQuestions = practice.reduce(
    (sum, item) =>
      sum + (Number(item.total) || 0),
    0
  );

  const correctAnswers = practice.reduce(
    (sum, item) =>
      sum + (Number(item.score) || 0),
    0
  );

  const incorrectAnswers = Math.max(
    0,
    totalQuestions - correctAnswers
  );

  const totalPracticeSessions = practice.length;

  const totalStudySessions = study.length;

  const totalStudyMinutes = study.reduce(
    (sum, item) =>
      sum + (
        item.completed
          ? Number(item.minutes) || 0
          : 0
      ),
    0
  );

  const averageScore = totalQuestions > 0
    ? Math.round(
        correctAnswers / totalQuestions * 100
      )
    : 0;

  const noteStats = getStudyNoteStats(uid);

  return {

    totalQuestions,

    correctAnswers,

    incorrectAnswers,

    totalPracticeSessions,

    totalStudySessions,

    totalStudyMinutes,

    totalStudyNoteMinutes:
      noteStats.totalReadingMinutes,

    totalNotesStarted:
      noteStats.totalNotesStarted,

    completedNotes:
      noteStats.completedNotes,

    inProgressNotes:
      noteStats.inProgressNotes,

    studyNoteCompletionRate:
      noteStats.completionRate,

    totalNoteOpens:
      noteStats.totalOpens,

    averageScore,

    totalSessions:
      totalPracticeSessions + totalStudySessions,

    practice,

    study,

    studyNotes

  };

}


/* =========================================================
   23. FILTER PRACTICE HISTORY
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
      String(record.subject).toLowerCase() ===
        String(subject).toLowerCase();

    return examMatches && subjectMatches;

  }).sort((a, b) =>
    (Number(b.timestamp) || 0) -
    (Number(a.timestamp) || 0)
  );

}


/* =========================================================
   24. FILTER STUDY NOTE HISTORY
   ========================================================= */

export function getStudyNoteHistory({

  uid = getActiveUid(),

  subject = "ALL",

  status = "ALL"

} = {}) {

  return getAllStudyNoteProgress(uid).filter(record => {

    const subjectMatches =
      subject === "ALL" ||
      String(record.subject).toLowerCase() ===
        String(subject).toLowerCase();

    const statusMatches =
      status === "ALL" ||
      record.status === normalizeStatus(status);

    return subjectMatches && statusMatches;

  });

}


/* =========================================================
   25. CLEAR STUDENT PROGRESS
   ========================================================= */

export async function clearUserProgress(

  uid = getActiveUid()

) {

  if (!uid) return false;

  if (getActiveUid() !== uid) {

    console.warn(
      "Exam Pilot: Cannot clear another student's progress."
    );

    return false;

  }

  try {

    // Clear local caches.

    localStorage.removeItem(
      storageKey("practice", uid)
    );

    localStorage.removeItem(
      storageKey("study", uid)
    );

    localStorage.removeItem(
      storageKey("studyNotes", uid)
    );

    // Download all three cloud collections.

    const [

      practiceSnapshot,

      studySnapshot,

      studyNotesSnapshot

    ] = await Promise.all([

      getDocs(cloudCollection(uid, PRACTICE_COLLECTION)),

      getDocs(cloudCollection(uid, STUDY_COLLECTION)),

      getDocs(cloudCollection(uid, STUDY_NOTE_COLLECTION))

    ]);

    if (getActiveUid() !== uid) {
      return false;
    }

    const allDocuments = [

      ...practiceSnapshot.docs,

      ...studySnapshot.docs,

      ...studyNotesSnapshot.docs

    ];

    // Firestore batch maximum is 500 operations.

    for (
      let i = 0;
      i < allDocuments.length;
      i += 400
    ) {

      const batch = writeBatch(db);

      allDocuments
        .slice(i, i + 400)
        .forEach(item => {

          batch.delete(item.ref);

        });

      await batch.commit();

    }

    notifyProgress({

      uid,

      cleared: true

    });

    return true;

  } catch (error) {

    console.error(
      "Exam Pilot: Could not clear cloud progress:",
      error
    );

    notifyProgress({

      uid,

      cleared: false,

      error: error.message

    });

    return false;

  }

}


/* =========================================================
   26. CROSS-TAB PROGRESS NOTIFICATIONS
   ========================================================= */

if (isBrowser) {

  window.addEventListener("storage", event => {

    if (

      event.key &&

      (

        event.key.startsWith(PRACTICE_PREFIX) ||

        event.key.startsWith(STUDY_PREFIX) ||

        event.key.startsWith(STUDY_NOTE_PREFIX)

      )

    ) {

      notifyProgress({

        crossTab: true,

        key: event.key

      });

    }

  });


  // Retry synchronization when internet returns.

  window.addEventListener("online", () => {

    const uid = getActiveUid();

    if (uid) {

      syncUserProgress(uid);

    }

  });


  // Refresh other open pages when progress changes.

  window.addEventListener(
    "ep:progress-updated",
    event => {

      if (event.detail?.uid !== getActiveUid()) {
        return;
      }

    }
  );


  /* =======================================================
     27. PUBLIC EXAM PILOT TRACKER API
     ======================================================= */

  window.ExamPilotTracker = {

    auth,

    db,

    waitForUser,

    getActiveUid,

    getCurrentUser,

    // CBT tracking
    recordPracticeSession,

    getPracticeHistory,

    // General study tracking
    recordStudySession,

    // Individual study-note tracking
    recordStudyNoteProgress,

    completeStudyNote,

    getStudyNoteProgress,

    getAllStudyNoteProgress,

    getStudyNoteStats,

    getStudyNoteHistory,

    // Synchronization
    syncUserProgress,

    refreshUserProgress,

    // General progress
    getUserProgress,

    getProgressStats,

    clearUserProgress

  };

}


/* =========================================================
   28. INITIALISE TRACKER
   ========================================================= */

initializePersistence();

console.info(
  "Exam Pilot Progress Tracker v4.0 loaded successfully."
);
