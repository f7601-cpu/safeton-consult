// db.js — IndexedDB 저장·조회
// 상담자료는 UUID(consult_id) 기준으로 개별 저장된다(D02/D07 반영).
// 작성완료(status=작성완료) 레코드는 체크리스트 내용을 임의로 덮어쓰지 않는다(D11 반영) —
// 단, PDF 재출력 시각(last_print_requested_at)만은 완료본에도 기록할 수 있다(읽기전용 열람에는 영향 없음).
//
// v0.1.1: 독립 검수(R01/R07/R10/R11/R12) 반영.
// - R01/R10: 조회(get) 후 저장(put)을 별도의 두 트랜잭션으로 나누면 그 사이에 다른 저장이 끼어들어
//   방금 조회한 값이 낡은 값이 되는 경쟁 상태(race condition)가 생긴다. 이제는 get과 put을
//   하나의 readwrite 트랜잭션 안에서 처리해 원자적으로 만든다.
// - R01: 완료(작성완료) 레코드는 "들어오는 레코드도 완료 상태일 때만" 덮어쓰기를 막던 기존 가드가
//   허술했다(들어오는 레코드가 작성중이면 완료본을 그대로 덮어쓸 수 있었다). 이제 기존 레코드가
//   완료 상태이면 들어오는 레코드 상태와 무관하게 본문 덮어쓰기를 막는다.
// - R07: emptyConsultation()이 checklist_data/legal_checks를 진짜 기본값으로 채워서 생성한다.
// - R11: indexedDB.open 실패를 영구히 캐시하지 않고, 실패하면 다음 호출에서 재시도할 수 있게 한다.
// - R12: "오늘 날짜" 기본값에 UTC 기준 toISOString()을 쓰면 한국 자정~오전9시 사이에 하루 전
//   날짜로 저장되는 버그가 있었다 — 로컬 날짜 헬퍼(localDateStr)로 교체했다.
//
// v0.1.2: 독립 재검수(R15) 반영 — "완료본 보호"를 v0.1.1에서는 본문을 조용히 기존 값으로
// 바꿔치기하고도 저장 성공으로 응답했다(허위 성공). 이제는 완료본에 대한 일반 저장 요청
// 자체를 명시적으로 거부(reject)한다. 또한 작성중 레코드에도 레코드 변경번호(_rev)를 두어,
// 다른 탭에서 먼저 저장된 변경이 있으면 그 사실을 알 수 있게(낙관적 동시성 제어) 했다 —
// 지금 당장 다중 탭 UI를 만들지는 않지만, 저장 엔진 차원에서 충돌을 "감지"는 할 수 있어야
// 향후 16개 세부과업에서 같은 문제를 반복해서 겪지 않는다.

import { DB_NAME, DB_VERSION, STORE_NAME, ConsultStatus } from './config.js';
import { defaultChecklistData, defaultLegalChecks } from './schema.js';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'consult_id' });
        store.createIndex('updated_at', 'updated_at', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('다른 탭에서 데이터베이스를 사용 중이라 열 수 없습니다.'));
  });
  // R11 — 연결 실패를 dbPromise에 영구히 캐시하지 않는다. 실패 시 null로 되돌려
  // 다음 openDB() 호출이 새로 재시도하도록 한다(원본 dbPromise는 그대로 반환되므로
  // 이미 그 결과를 기다리던 호출부는 정상적으로 reject를 전달받는다).
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

function uuid() {
  if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
  // 폴백(구형 WebView 대비) — RFC4122 v4 근사치
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function newConsultId() {
  return uuid();
}

/** R12 — 로컬(기기) 날짜를 YYYY-MM-DD로 반환한다. toISOString()은 UTC 기준이라
 *  한국시간 00:00~08:59 사이에는 하루 전 날짜를 돌려주므로 쓰지 않는다. */
export function localDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function emptyConsultation() {
  const now = new Date();
  const nowIso = now.toISOString();
  const today = localDateStr(now); // R12
  const checklistData = defaultChecklistData(); // R07
  if (checklistData.visit) checklistData.visit.visit_date = today;
  return {
    consult_id: newConsultId(),
    company_name_temp: '',
    visit_date: today,
    created_at: nowIso,
    updated_at: nowIso,
    status: ConsultStatus.DRAFT,
    last_print_requested_at: null, // D09 반영 — pdf_saved(불리언) 대신 인쇄 요청 일시만 기록
    checklist_data: checklistData,
    legal_checks: defaultLegalChecks(), // R07
    schema_version: 1,
    _rev: 0, // R15(v0.1.2) — 저장할 때마다 1씩 증가하는 변경번호(낙관적 동시성 제어용)
  };
}

/** R15(v0.1.2) — 완료본에 대한 저장 요청이 거부됐음을 나타내는 전용 오류. */
export class DoneLockedError extends Error {
  constructor() {
    super('이미 완료된 상담자료는 더 이상 수정·저장할 수 없습니다.');
    this.code = 'DONE_LOCKED';
  }
}

/** R15(v0.1.2) — 다른 탭/세션에서 먼저 저장된 변경과 충돌했음을 나타내는 전용 오류. */
export class RevConflictError extends Error {
  constructor() {
    super('다른 화면(탭)에서 먼저 저장된 변경이 있어 지금 저장할 수 없습니다.');
    this.code = 'REV_CONFLICT';
  }
}

/**
 * 레코드를 저장한다. 완료(작성완료) 레코드의 체크리스트 본문은 수정할 수 없다(D11) —
 * 호출부(consultation.js)가 상태를 확인해 막는 것이 1차 방어선이고, 여기서도 한 번 더 막는다.
 * R01 — 기존 레코드가 이미 "작성완료" 상태라면, 들어오는 레코드가 어떤 상태이든
 * (작성중이든 작성완료든) 본문을 덮어쓰지 않는다. 조회(get)와 저장(put)은 같은
 * 트랜잭션 안에서 실행해 그 사이에 다른 저장이 끼어드는 경쟁 상태를 막는다.
 *
 * R15(v0.1.2) — v0.1.1까지는 완료본을 건드리려는 저장 요청이 와도 "조용히 기존 값으로
 * 바꿔치기"한 뒤 성공으로 응답했다. 호출부는 자신이 쓰려던 내용이 실제로는 버려졌다는
 * 사실을 알 길이 없어 "허위 저장 성공"이 됐다. 이제는 그 경우 저장을 아예 거부(reject)한다.
 * 또한 작성중 레코드에도 `expectedRev`(세션이 마지막으로 확인한 _rev)를 받아, 그 사이에
 * 다른 탭이 먼저 저장해 버렸다면(=DB의 _rev가 더 커졌다면) 역시 거부해 조용한 덮어쓰기를 막는다.
 * expectedRev를 생략하면(레코드를 아직 한 번도 저장해본 적 없는 호출부 등) 버전 검사를 건너뛴다.
 */
export async function saveConsultation(record, expectedRev) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    let toPut = null;
    const getReq = store.get(record.consult_id);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (existing && existing.status === ConsultStatus.DONE) {
        reject(new DoneLockedError());
        try { tx.abort(); } catch { /* 이미 끝났으면 무시 */ }
        return;
      }
      const currentRev = existing ? existing._rev || 0 : 0;
      if (typeof expectedRev === 'number' && currentRev !== expectedRev) {
        reject(new RevConflictError());
        try { tx.abort(); } catch { /* 이미 끝났으면 무시 */ }
        return;
      }
      toPut = { ...record, _rev: currentRev + 1 };
      store.put(toPut);
    };
    getReq.onerror = () => reject(getReq.error);
    tx.oncomplete = () => { if (toPut) resolve(toPut); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

/**
 * 완료 레코드에도 적용 가능한 유일한 필드 — PDF 재출력 시각만 갱신(D11 예외).
 * R10 — 조회(get)와 저장(put)을 같은 트랜잭션 안에서 처리해, 그 사이에 다른 저장이
 * 끼어들어 방금 읽은 값을 기준으로 다른 필드까지 덮어써 버리는 경쟁 상태를 막는다.
 */
export async function recordPrintRequested(consultId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    let result = null;
    const getReq = store.get(consultId);
    getReq.onsuccess = () => {
      const existing = getReq.result;
      if (!existing) {
        reject(new Error('존재하지 않는 상담자료입니다.'));
        return;
      }
      result = { ...existing, last_print_requested_at: new Date().toISOString(), _rev: (existing._rev || 0) + 1 };
      store.put(result);
    };
    getReq.onerror = () => reject(getReq.error);
    tx.oncomplete = () => { if (result) resolve(result); };
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('transaction aborted'));
  });
}

export async function getConsultation(consultId) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(consultId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function listConsultations() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      const rows = req.result || [];
      rows.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

/** 영구 저장소 권한 요청(D04 반영) — 브라우저가 임의로 IndexedDB를 비우지 않도록. */
export async function requestPersistentStorage() {
  if (navigator.storage && navigator.storage.persist) {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}
