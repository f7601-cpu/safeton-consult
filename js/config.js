// config.js — 앱 버전 · 데이터 스키마 버전 · 공통 설정
// 프로그램 버전과 데이터 스키마 버전은 서로 독립적으로 관리한다(기획안 6장 참고).

export const APP_VERSION = '0.1.4';
export const SCHEMA_VERSION = 1; // checklist_schema.py(01+02 통합) 기준 구조 버전

export const DB_NAME = 'safeton_consult_db';
export const DB_VERSION = 1;
export const STORE_NAME = 'consultations';

export const BRAND = {
  navy: '#1B2A4A',
  orange: '#E8641A',
};

// 저장 상태 (기술적 — IndexedDB 쓰기 1회의 상태)
export const SaveState = Object.freeze({
  IDLE: 'idle',       // 저장 대기
  SAVING: 'saving',   // 저장 중
  SUCCESS: 'success', // 저장 성공
  FAILURE: 'failure', // 저장 실패
});

// 상담 상태 (업무적 — 레코드 자체의 상태, 저장 상태와 독립적으로 관리: D08 반영)
export const ConsultStatus = Object.freeze({
  DRAFT: '작성중',
  DONE: '작성완료',
});

export const AUTOSAVE_DEBOUNCE_MS = 700; // 0.5~1초 범위 내 디바운스
