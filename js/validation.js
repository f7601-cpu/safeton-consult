// validation.js — 입력값 검증
// "작성완료" 처리를 허용하기 전에 통과해야 하는 규칙들.
// D06: 법적 예비판단의 적용여부 ↔ 이행상태 의존 규칙 + 비대상 판단근거 필수(M18 대응).
// D01: 미입력(null)과 숫자 0은 서로 다른 값으로 유지한다 — 여기서 강제로 0으로 바꾸지 않는다.

import { CHECKLIST_SECTIONS, LEGAL_CHECK_ITEMS, STATUS_OPTIONS_BY_APPLICABILITY } from './schema.js';

/**
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateForCompletion(record) {
  const errors = [];

  // 0. 방문 개요 필수값
  const visit = record.checklist_data.visit || {};
  if (!visit.visit_date) errors.push('방문일자를 입력해야 합니다.');
  if (!visit.visit_type) errors.push('방문목적을 선택해야 합니다.');
  if (!record.company_name_temp || !record.company_name_temp.trim()) {
    errors.push('업체명을 입력해야 합니다.');
  }

  // 법적 예비판단: 적용여부별 이행상태 허용값 + 비대상 판단근거 필수
  LEGAL_CHECK_ITEMS.forEach(([key]) => {
    const row = record.legal_checks[key];
    if (!row) return; // 입력 자체를 안 한 항목은 기본값(확인필요/미확인)으로 간주, 완료를 막지 않음
    const allowed = STATUS_OPTIONS_BY_APPLICABILITY[row.applicability] || [];
    if (row.status && !allowed.includes(row.status)) {
      errors.push(`"${key}" 항목의 이행상태(${row.status})가 적용여부(${row.applicability})와 맞지 않습니다.`);
    }
    if (row.applicability === '비대상' && (!row.note || !row.note.trim())) {
      errors.push(`"${key}" 항목이 비대상으로 표시됐지만 판단근거(비고)가 비어 있습니다.`); // M18
    }
  });

  return { ok: errors.length === 0, errors };
}

/**
 * R08 — int 타입 필드 값을 검증한다. 스키마 의도는 "0 이상 정수"이므로, 음수나 소수는
 * 조용히 자르거나 반올림하지 않고 아예 거부한다(기존 코드는 Math.trunc()로 소수를
 * 자르고 음수도 그대로 받아들였다). 빈 문자열은 유효한 "미입력"(null)으로 허용한다(D01).
 * @returns {{ok: boolean, value: number|null}} ok=false면 value는 null — 호출부가 이전 값으로 되돌려야 한다.
 */
export function parseIntField(raw) {
  if (raw === '' || raw === null || raw === undefined) return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return { ok: false, value: null };
  return { ok: true, value: n };
}

/** R08 — float 타입 필드 값을 검증한다. 음수는 거부한다. 빈 문자열은 유효한 "미입력"(null)으로 허용한다(D01). */
export function parseFloatField(raw) {
  if (raw === '' || raw === null || raw === undefined) return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, value: null };
  return { ok: true, value: n };
}

export { CHECKLIST_SECTIONS };
