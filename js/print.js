// print.js — 인쇄 및 PDF 미리보기
// MVP는 브라우저 인쇄(window.print())를 그대로 사용한다. 브라우저는 사용자가 실제로
// 파일을 저장했는지 취소했는지 알려주지 않으므로, "PDF 저장 성공"이 아니라
// "인쇄 요청 시각"만 기록한다(D09 반영). 공유도 OS 공유시트를 앱이 직접 호출하지 않고,
// 사용자가 기기 파일 앱·공유 기능으로 직접 수행한다(D05 반영).

import { CHECKLIST_SECTIONS, LEGAL_CHECK_ITEMS } from './schema.js';
import { recordPrintRequested } from './db.js';
import { APP_VERSION } from './config.js';

function fmt(dt) {
  if (!dt) return '-';
  const d = new Date(dt);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** 미확인 상태로 남은 법적 판단 항목 이름 목록(D05 — PDF 필수 포함 항목). */
function collectUnconfirmedLegalItems(record) {
  return LEGAL_CHECK_ITEMS
    .filter(([key]) => {
      const row = record.legal_checks[key];
      return !row || row.status === '미확인' || row.applicability === '확인필요';
    })
    .map(([key]) => key);
}

export function renderPrintArea(record) {
  const area = document.getElementById('print-area');
  const unconfirmed = collectUnconfirmedLegalItems(record);
  const now = new Date().toISOString();

  let html = '';
  html += `<div class="print-header">
    <div class="print-logo">안전ON <span class="print-version">v${esc(APP_VERSION)}</span></div>
    <h1>1차 상담 체크리스트</h1>
    <div class="print-meta">
      <span>업체명: ${esc(record.company_name_temp || '-')}</span>
      <span>방문일자: ${esc((record.checklist_data.visit || {}).visit_date || '-')}</span>
      <span>상담ID: ${esc(record.consult_id)}</span>
      <span>작성일시: ${fmt(record.created_at)}</span>
      <span>출력일시: ${fmt(now)}</span>
    </div>
  </div>`;

  // R13 — repeat 클래스를 붙여야 print.css의 ".print-disclaimer.repeat{position:fixed;...}"
  // 규칙(매 페이지 하단에 고지문 반복)이 실제로 적용된다. 이전에는 클래스가 빠져 있어 죽은 CSS였다.
  html += `<div class="print-disclaimer repeat">본 판단은 현장 예비확인 기준이며 법적 확정 판단이 아닙니다. · 내부 상담자료 — 외부 제공 전 반드시 검토</div>`;

  // R13 — 법적 예비판단(3번째 탭)을 반복문 중간에 건너뛰고 끝에 따로 렌더링하면 메모(5번째 탭)
  // 뒤에 출력되어 실제 탭 순서(0~4)와 어긋난다. CHECKLIST_SECTIONS를 순회하는 이 자리에서
  // 'legal' 섹션도 바로 렌더링해 원래 탭 순서 그대로 출력되게 한다.
  CHECKLIST_SECTIONS.forEach((section) => {
    if (section.key === 'legal') {
      html += renderLegalSectionHtml(section, record, unconfirmed);
      return;
    }
    html += `<h2>${esc(section.title)}</h2><table class="print-table"><tbody>`;
    section.fields.forEach((f) => {
      const value = (record.checklist_data[section.key] || {})[f.key];
      const shown = value === null || value === undefined || value === '' ? '(미입력)' : esc(value);
      html += `<tr><th>${esc(f.label)}</th><td>${shown}</td></tr>`;
    });
    html += `</tbody></table>`;
  });

  html += `<div class="print-footer">${esc(record.consult_id)} · 스키마 v${record.schema_version} · 미확인 항목은 음영으로 표시됨</div>`;

  area.innerHTML = html;
}

function renderLegalSectionHtml(section, record, unconfirmed) {
  let html = `<h2>${esc(section.title)}</h2><table class="print-table legal"><thead><tr><th>항목</th><th>적용여부</th><th>이행상태</th><th>비고</th></tr></thead><tbody>`;
  LEGAL_CHECK_ITEMS.forEach(([key, desc]) => {
    const row = record.legal_checks[key] || { applicability: '확인필요', status: '미확인', note: '' };
    const flag = unconfirmed.includes(key) ? ' class="unconfirmed"' : '';
    html += `<tr${flag}><th title="${esc(desc)}">${esc(key)}</th><td>${esc(row.applicability)}</td><td>${esc(row.status)}</td><td>${esc(row.note || '')}</td></tr>`;
  });
  html += `</tbody></table>`;
  return html;
}

/**
 * 인쇄창을 호출하고, 호출 시각을 기록한다(저장 성공 여부가 아님 — D09).
 * 사용자가 실제로 PDF로 저장했는지는 화면에서 "사용자 직접 확인" 문구로 안내한다.
 *
 * R22(v0.1.2) — 이전에는 recordPrintRequested()가 반환한 "갱신된 레코드"를 그냥 버리고
 * true만 돌려줬다. 호출부(app.js)의 session.record는 그대로 낡은 last_print_requested_at을
 * 들고 있어서, 인쇄 직후 보여주는 저장확인 화면에 옛 인쇄 요청 일시(또는 "없음")가 표시되는
 * 불일치가 있었다. 이제 갱신된 레코드를 그대로 돌려주어 호출부가 세션에 반영할 수 있게 한다.
 * 또한 afterprint 이벤트가 발생하지 않는 환경(일부 브라우저·자동화 테스트) 대비 안전장치로
 * 타임아웃을 두고, 인쇄 요청 기록 자체가 실패하면(DB 오류 등) 예외를 던지는 대신 null을
 * 돌려줘 호출부가 "인쇄는 됐을 수 있으나 기록은 실패했다"는 것을 사용자에게 안내할 수 있게 한다.
 *
 * R33(v0.1.3) — window.print()나 그 사이의 다른 코드가 예외를 던지면, 그 뒤에 있던
 * `document.body.classList.remove('printing')` 호출이 실행되지 않아 화면 전체가 인쇄용
 * 레이아웃(사실상 빈 화면)에 영구히 갇혀버릴 수 있었다. try/finally로 감싸 어떤 경로로
 * 빠져나가든 반드시 printing 클래스와 안전장치 타이머를 정리하도록 한다.
 *
 * R37(v0.1.4) — v0.1.3의 try/finally는 `.printing` 클래스는 확실히 정리했지만, 타임아웃
 * 타이머와 `afterprint` 리스너는 `done` 프로미스가 정상적으로 settle된 경로(`finish()` 내부)
 * 에서만 정리됐다. `window.print()`가 예외를 던져 `await done`까지 가지 못하면 타이머는 5초
 * 뒤에 혼자 실행되고, `afterprint` 리스너는 그 사이(또는 그 이후 전혀 관계없는 다음 인쇄까지)
 * window에 그대로 남아 있었다. 이번에는 타이머 핸들과 리스너 참조를 바깥 스코프에 두고,
 * finally 한 곳에서 성공·실패·예외 등 모든 종료 경로에 대해 셋(클래스·타이머·리스너)을 예외
 * 없이 항상 정리한다.
 */
export async function requestPrint(record) {
  renderPrintArea(record);
  document.body.classList.add('printing');
  let timeoutId = null;
  let afterPrintHandler = null;
  try {
    const done = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      afterPrintHandler = () => finish();
      window.addEventListener('afterprint', afterPrintHandler, { once: true });
      timeoutId = setTimeout(finish, 5000); // afterprint 미발생 대비 안전장치(R22)
    });
    window.print();
    await done;
  } finally {
    document.body.classList.remove('printing'); // R33 — 예외가 발생해도 반드시 정리
    if (timeoutId !== null) clearTimeout(timeoutId); // R37 — 어떤 경로로 끝나든 타이머 정리
    if (afterPrintHandler) window.removeEventListener('afterprint', afterPrintHandler); // R37 — 리스너도 항상 제거
  }
  try {
    return await recordPrintRequested(record.consult_id);
  } catch (e) {
    console.warn('인쇄 요청 시각 기록 실패', e);
    return null;
  }
}
