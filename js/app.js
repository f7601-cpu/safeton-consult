// app.js — 화면 제어(라우팅 + 렌더링)
// 전체 흐름: 상담목록 → 시작화면(신규/기존) → 체크리스트 입력(5개 탭) → 저장확인 → PDF 출력 → 상담목록 복귀
// (D02/D07/D10 반영)
//
// v0.1.2: 독립 재검수(R18~R24) 반영.
// - R18/D08: 저장이 실패한 상태에서는 "그래도 이동" 확인창 없이 이동 자체를 막는다(명시적 재시도 버튼 제공).
// - R19: 상단 탭 버튼과 이전·다음 버튼이 같은 goToTab()을 거치도록 통일(둘 다 저장 성공을 확인한 뒤에만 이동).
// - R20: 법적 판단의 "비고" 입력은 input 이벤트로 자동저장하되, 입력 중에는 화면을 다시 그리지 않는다.
// - R21: 신규 상담 생성 시 방문개요의 다른 기본값(동행자·소요시간 등)을 지우지 않고, 최상위 visit_date도 함께 맞춘다.
// - R22: 인쇄 요청 결과(last_print_requested_at·_rev)를 세션에 반영해 화면과 DB가 어긋나지 않게 한다.
// - R23: 영구 저장소 권한 요청 결과를 화면에 안내한다.
// - R24: 저장 실패 상태를 "재시도 중"처럼 보이게 하지 않고, 실제로 다시 시도할 수 있는 버튼을 제공한다.
//
// v0.1.3: 독립 재검수(R26~R34) 반영.
// - 개별 버튼마다 임시 조건을 추가하는 대신, 화면 전체가 공유하는 작업 상태(taskState)를 두어
//   완료·인쇄·신규생성·화면이동 같은 비동기 작업이 서로 겹치지 않도록 한 곳에서 통제한다
//   (저장 엔진 내부의 saveState/상담 상태와는 별개의, "화면 제어" 레이어의 잠금이다).
// - R26: 완료·인쇄·이동을 시작할 때 현재 `session`을 지역 변수(activeSession)로 고정해 둔다 —
//   작업이 끝난 뒤 화면을 갱신하기 전에 `session === activeSession`을 확인해, 그 사이 다른
//   상담으로 바뀌었거나 세션이 사라졌다면 이미 끝난 작업의 결과로 화면을 덮어쓰지 않는다.
// - R27: 완료 처리 중에는 실제 HTML 입력 요소도 잠근다(저장 엔진은 이미 _completing으로 입력을
//   무시하고 있었지만, 화면의 입력칸은 계속 활성화된 상태라 사용자가 입력했는데 무시되는
//   신뢰성 문제가 있었다). 완료가 끝나면(성공/실패 모두) 다시 그려서 상태를 정확히 반영한다.
// - R28: REV_CONFLICT·DONE_LOCKED는 "다시 저장" 버튼으로 해결되지 않으므로 별도의 충돌 안내
//   배너와 "최신 내용 다시 불러오기" 버튼으로 분리했다(사용자 동의 없이 자동으로 덮어쓰지 않음).
// - R29/R30: 신규 상담 생성, 인쇄 요청의 중복 실행을 taskState로 차단한다.
// - R34: 탭 이동이 저장 실패로 막혔을 때 불필요하게 화면 전체를 다시 그리지 않는다
//   (onSessionChange가 이미 버튼·칩 상태를 갱신하므로 충분하다).
//
// v0.1.4: 최종 재검수(R35~R38) 반영 — 저장 엔진 구조는 그대로 두고, 누락된 화면 이벤트 처리만 보완.
// - R35: 저장확인 화면의 "상담목록으로"(#btn-back-list)에도 다른 이동 경로와 동일하게 공통
//   작업 잠금(isBusy())을 적용해, 인쇄 처리 중에는 목록으로 나갈 수 없게 한다.
// - R36: openConsultation()이 실제로 상담자료를 불러오는 동안(loadSession 대기 중)에도
//   taskState를 NAVIGATING으로 잠가, 목록에서 서로 다른 항목을 거의 동시에 클릭해도 두 번째
//   불러오기가 끼어들지 않게 한다. try/finally로 어떤 경로로 끝나든 잠금이 풀리게 한다.
// - R38: doPrint()에 catch를 추가해, 인쇄 자체(window.print() 등)가 예외를 던져도 사용자에게
//   실패를 안내하고(화면은 그대로 두어) 잠금이 풀리는 즉시 같은 버튼으로 재시도할 수 있게 한다.

import { CHECKLIST_SECTIONS, LEGAL_CHECK_ITEMS, STATUS_OPTIONS_BY_APPLICABILITY } from './schema.js';
import { emptyConsultation, listConsultations, getConsultation, requestPersistentStorage, localDateStr } from './db.js';
import { ConsultationSession, loadSession } from './consultation.js';
import { requestPrint } from './print.js';
import { SaveState, ConsultStatus } from './config.js';
import { parseIntField, parseFloatField } from './validation.js';

const views = ['list', 'start', 'check', 'confirm'];
let session = null;
let currentTabIndex = 0;

// R26/R29/R30 — 화면 전체가 공유하는 단일 작업 상태. 완료·인쇄·신규생성·화면이동 중 하나라도
// 진행 중이면 다른 작업은 시작하지 않는다(개별 버튼마다 플래그를 따로 두지 않기 위함).
const TaskState = Object.freeze({
  NORMAL: 'NORMAL',
  CREATING: 'CREATING',
  COMPLETING: 'COMPLETING',
  PRINTING: 'PRINTING',
  NAVIGATING: 'NAVIGATING',
});
let taskState = TaskState.NORMAL;
function isBusy() { return taskState !== TaskState.NORMAL; }

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function showView(name) {
  views.forEach((v) => {
    $(`#view-${v}`).hidden = v !== name;
  });
}

function fmtShort(dt) {
  if (!dt) return '-';
  const d = new Date(dt);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// R24/R28 — 저장 실패 사유를 사람이 읽을 수 있는 문장으로 바꾼다. 오류에 code가 없으면(네트워크·
// 저장공간 부족 등 일반적인 IndexedDB 오류) 기본 안내문을 쓴다.
function failureReasonText(session) {
  const code = session && session.lastError && session.lastError.code;
  if (code === 'DONE_LOCKED') return '이미 완료된 상담자료라 저장할 수 없습니다.';
  if (code === 'REV_CONFLICT') return '다른 화면(탭)에서 먼저 저장된 변경이 있습니다.';
  return '기기 저장공간 부족 등으로 저장에 실패했습니다.';
}

// ---------- 헤더(업체명 · 저장상태 상시 표시 — D10) ----------
function renderHeader() {
  const chip = $('#save-chip');
  const company = $('#header-company');
  if (!session) {
    chip.textContent = '저장 대기';
    chip.dataset.state = 'idle';
    company.textContent = '—';
    return;
  }
  company.textContent = session.record.company_name_temp || '(업체명 미입력)';
  const labels = {
    [SaveState.IDLE]: '저장 대기',
    [SaveState.SAVING]: '저장 중…',
    [SaveState.SUCCESS]: '오프라인 저장됨',
    // R24 — 실제로는 아무 것도 재시도하고 있지 않았는데 "재시도 중"이라고 표시하던 문제를 고친다.
    [SaveState.FAILURE]: '저장 안됨 — 다시 저장 필요',
  };
  if (session.conflict) {
    chip.textContent = '저장 충돌 — 확인 필요';
    chip.dataset.state = 'failure';
    return;
  }
  chip.textContent = session.isReadOnly ? '작성완료(읽기전용)' : labels[session.saveState];
  chip.dataset.state = session.isReadOnly ? 'success' : session.saveState;
}

// R28 — 충돌(REV_CONFLICT/DONE_LOCKED) 안내 배너. "다시 저장"으로는 해결되지 않으므로 별도 UI.
function renderConflictBanner() {
  const banner = $('#conflict-banner');
  if (!banner) return;
  if (!session || !session.conflict) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  $('#conflict-reason', banner).textContent = failureReasonText(session);
}

// ---------- 상담목록 ----------
async function renderList() {
  const rows = await listConsultations();
  const ul = $('#consult-list');
  ul.innerHTML = '';
  $('#consult-list-empty').hidden = rows.length > 0;
  rows.forEach((r) => {
    const li = document.createElement('li');
    li.className = 'consult-row';
    const statusTag = r.status === ConsultStatus.DONE ? '완료' : '작성중';
    li.innerHTML = `
      <div class="consult-row-main">
        <strong>${escapeHtml(r.company_name_temp || '(업체명 미입력)')}</strong>
        <span class="tag tag-${r.status === ConsultStatus.DONE ? 'done' : 'draft'}">${statusTag}</span>
      </div>
      <div class="consult-row-sub">방문일자 ${escapeHtml((r.checklist_data.visit || {}).visit_date || '-')} · 수정 ${fmtShort(r.updated_at)}</div>
    `;
    li.addEventListener('click', () => openConsultation(r.consult_id));
    ul.appendChild(li);
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/**
 * R36(v0.1.4) — 상담자료를 불러오는 동안에도(비동기 구간) 다른 작업이 끼어들지 않도록
 * taskState를 NAVIGATING으로 잠근다. 예전에는 isBusy()로 "시작 가능 여부"만 확인하고 정작
 * loadSession()이 끝날 때까지는 작업 상태를 바꾸지 않아, 상담목록에서 서로 다른 항목을 거의
 * 동시에 두 번 클릭하면 두 불러오기가 겹쳐 실행될 수 있는 구조였다. try/finally로 감싸 어떤
 * 경로로 끝나든(성공이든 예외든) 잠금이 반드시 풀리게 한다.
 */
async function openConsultation(consultId) {
  if (isBusy()) return; // 다른 작업(완료·인쇄·이동 등) 진행 중에는 새 상담을 열지 않는다.
  taskState = TaskState.NAVIGATING;
  let loaded;
  try {
    loaded = await loadSession(consultId, onSessionChange); // 실제 비동기 구간은 이것뿐
  } finally {
    // 잠금은 비동기로 기다리는 구간(loadSession)에만 걸어 둔다. 아래 렌더링 호출들은
    // updateActionButtons()에서 isBusy()를 참조하므로(PDF 재출력 버튼 등), 잠금을 먼저 풀고
    // 그 다음에 그려야 "방금 불러온 화면인데 버튼이 잘못 비활성화되는" 문제가 생기지 않는다.
    taskState = TaskState.NORMAL;
  }
  session = loaded;
  currentTabIndex = 0;
  renderHeader();
  renderChecklistView();
  showView('check');
}

// ---------- 시작화면 ----------
function populateVisitTypeSelect() {
  const sel = $('#start-visit-type');
  sel.innerHTML = '';
  const field = CHECKLIST_SECTIONS[0].fields.find((f) => f.key === 'visit_type');
  field.options.forEach((opt) => {
    const o = document.createElement('option');
    o.value = opt;
    o.textContent = opt;
    sel.appendChild(o);
  });
}

function goToStart() {
  if (isBusy()) return;
  populateVisitTypeSelect();
  $('#start-company').value = '';
  $('#start-date').value = localDateStr(); // R12 — UTC(toISOString)가 아닌 로컬 날짜 기준
  showView('start');
}

/** R29 — 신규 상담 생성 버튼을 빠르게 두 번 눌러도 서로 다른 UUID를 가진 레코드가 두 개 생기지 않게 한다. */
async function handleStartSubmit(e) {
  e.preventDefault();
  if (isBusy()) return;
  const company = $('#start-company').value.trim();
  if (!company) return;
  taskState = TaskState.CREATING;
  const submitBtn = $('#start-form button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;
  try {
    const record = emptyConsultation();
    record.company_name_temp = company;
    // R21 — 방문개요의 다른 기본값(동행자·소요시간 등, defaultChecklistData()가 이미 채워둔 값)을
    // 통째로 지우지 않고 방문일자·방문목적만 덮어쓴다. 최상위 visit_date도 함께 맞춰, 상담목록
    // 카드가 읽는 값(checklist_data.visit.visit_date)과 레코드 최상위 필드가 어긋나지 않게 한다.
    const chosenDate = $('#start-date').value || record.visit_date;
    record.visit_date = chosenDate;
    record.checklist_data.visit = {
      ...record.checklist_data.visit,
      visit_date: chosenDate,
      visit_type: $('#start-visit-type').value,
    };
    session = new ConsultationSession(record, onSessionChange);
    const ok = await session.flush(); // 최초 저장
    currentTabIndex = 0;
    renderHeader();
    renderChecklistView();
    showView('check');
    if (!ok) {
      alert('최초 저장에 실패했습니다. 화면의 "다시 저장" 버튼으로 다시 시도해 주세요.');
    }
  } finally {
    if (submitBtn) submitBtn.disabled = false;
    taskState = TaskState.NORMAL;
  }
}

// ---------- 체크리스트 입력(5개 탭) ----------
function onSessionChange() {
  renderHeader();
  renderConflictBanner();
  updateAutosaveIndicator();
  updateActionButtons();
}

function updateAutosaveIndicator() {
  const el = $('#autosave-indicator');
  if (!session) return;
  const map = {
    [SaveState.IDLE]: '입력 중…',
    [SaveState.SAVING]: '저장 중…',
    [SaveState.SUCCESS]: '임시저장됨 ✓',
    [SaveState.FAILURE]: '저장 안됨 — 다시 저장 필요',
  };
  el.textContent = session.conflict ? '저장 충돌 — 확인 필요' : session.isReadOnly ? '읽기 전용(완료됨)' : map[session.saveState];
}

function updateActionButtons() {
  if (!session) return;
  $('#btn-complete').disabled = !session.canComplete();
  $('#btn-complete').textContent = session.isReadOnly
    ? '완료됨(읽기전용)'
    : session._completing ? '완료 처리 중…' : '상담 완료';
  // R09 — 완료된(읽기전용) 상담자료를 다시 열었을 때 PDF를 재출력할 방법이 전혀 없던 문제를 고친다.
  const reprintBtn = $('#btn-reprint');
  if (reprintBtn) {
    reprintBtn.hidden = !session.isReadOnly;
    reprintBtn.disabled = !session.canPrint() || isBusy();
  }
  const printBtn = $('#btn-print');
  if (printBtn) printBtn.disabled = isBusy() && taskState === TaskState.PRINTING;
  // R24/R28 — 충돌(conflict)은 "다시 저장"으로 해결되지 않으므로 그 버튼은 숨기고 충돌 배너로 안내한다.
  const retryBtn = $('#btn-retry-save');
  if (retryBtn) {
    retryBtn.hidden = session.isReadOnly || session.conflict || session.saveState !== SaveState.FAILURE;
  }
}

/**
 * R19 — 상단 탭 버튼과 이전·다음 버튼이 각자 다른 방식으로 이동을 처리하던 것을 하나로 통일한다.
 * R18/D08 — 저장이 실패한 상태에서는 "그래도 이동"을 허용하지 않고 이동 자체를 막는다.
 * R26 — 작업 시작 시점의 세션을 고정해, 이동 처리 도중 세션이 바뀌어도 엉뚱한 세션을 건드리지 않는다.
 * R34 — 이동이 막혔을 때 화면 전체를 다시 그리지 않는다(버튼·칩 갱신은 onSessionChange로 충분).
 */
async function goToTab(index) {
  if (index < 0 || index >= CHECKLIST_SECTIONS.length) return;
  if (isBusy()) return;
  const activeSession = session;
  if (activeSession && !activeSession.isReadOnly) {
    if (activeSession.conflict) {
      alert('저장 충돌을 먼저 해결해야 다른 탭으로 이동할 수 있습니다. 화면의 안내를 확인해 주세요.');
      return;
    }
    taskState = TaskState.NAVIGATING;
    let ok;
    try {
      ok = await activeSession.flush();
    } finally {
      taskState = TaskState.NORMAL;
    }
    if (session !== activeSession) return; // R26 — 그 사이 다른 상담으로 바뀌었으면 이 이동은 포기한다.
    if (!ok) {
      alert('저장이 실패한 상태에서는 다른 탭으로 이동할 수 없습니다.\n"다시 저장" 버튼으로 저장을 다시 시도한 뒤 이동해 주세요.');
      return; // R34 — 불필요한 재렌더링 없이 그대로 둔다.
    }
  }
  currentTabIndex = index;
  renderChecklistView();
}

function renderTabBar() {
  const bar = $('#tab-bar');
  bar.innerHTML = '';
  CHECKLIST_SECTIONS.forEach((section, i) => {
    const btn = document.createElement('button');
    btn.className = 'tab-btn' + (i === currentTabIndex ? ' active' : '');
    btn.textContent = section.title.replace(/^\d+\.\s*/, '').split('(')[0].trim();
    btn.addEventListener('click', () => goToTab(i));
    bar.appendChild(btn);
  });
}

function fieldInputHtml(section, field, value) {
  // R27/R28 — 완료 처리 중(_completing) 또는 저장 충돌 해소 전(conflict)에도 실제 입력 요소를 잠근다.
  // 저장 엔진은 이미 이 상태에서 입력을 무시하지만, 화면의 입력칸까지 잠그지 않으면 사용자가 뭔가
  // 입력했는데 조용히 버려지는 신뢰성 문제가 생긴다.
  const disabled = (session.isReadOnly || session._completing || session.conflict) ? 'disabled' : '';
  const shown = value === null || value === undefined ? '' : value;
  if (field.type === 'select') {
    const opts = field.options.map((o) => `<option value="${escapeHtml(o)}" ${o === shown ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('');
    return `<select data-section="${section.key}" data-field="${field.key}" ${disabled}>${opts}</select>`;
  }
  if (field.type === 'textarea') {
    return `<textarea data-section="${section.key}" data-field="${field.key}" ${disabled}>${escapeHtml(shown)}</textarea>`;
  }
  if (field.type === 'date') {
    return `<input type="date" data-section="${section.key}" data-field="${field.key}" value="${escapeHtml(shown)}" ${disabled} />`;
  }
  if (field.type === 'int' || field.type === 'float') {
    // R08 — 스키마 의도(0 이상)를 HTML 단에서도 드러낸다. 실제 거부는 wireFieldEvents()의
    // parseIntField/parseFloatField가 담당(브라우저 min 속성만으로는 입력을 막지 못하므로).
    return `<input type="number" min="0" step="${field.type === 'int' ? '1' : 'any'}" data-section="${section.key}" data-field="${field.key}" value="${shown}" placeholder="미입력 가능" ${disabled} />`;
  }
  return `<input type="text" data-section="${section.key}" data-field="${field.key}" value="${escapeHtml(shown)}" placeholder="${escapeHtml(field.placeholder || '')}" ${disabled} />`;
}

function renderLegalTab() {
  // R27/R28 — fieldInputHtml과 동일한 이유로 완료 처리 중·충돌 중에는 실제 입력 요소를 잠근다.
  const disabled = (session.isReadOnly || session._completing || session.conflict) ? 'disabled' : '';
  let html = `<p class="legal-intro">각 항목마다 적용여부·이행상태·비고를 입력합니다. 기본값: 적용여부=확인필요, 이행상태=미확인.
  적용여부가 "확인필요"면 이행상태는 미확인만, "비대상"이면 이행상태는 해당없음으로 고정되고 비고(판단근거)가 필수입니다(D06).</p>`;
  html += `<table class="legal-table"><thead><tr><th>항목</th><th>적용여부</th><th>이행상태</th><th>비고(판단근거)</th></tr></thead><tbody>`;
  LEGAL_CHECK_ITEMS.forEach(([key, desc]) => {
    const row = session.record.legal_checks[key] || { applicability: '확인필요', status: '미확인', note: '' };
    const allowed = STATUS_OPTIONS_BY_APPLICABILITY[row.applicability] || [];
    const appOpts = ['확인필요', '대상', '비대상'].map((o) => `<option value="${o}" ${o === row.applicability ? 'selected' : ''}>${o}</option>`).join('');
    const statusOpts = allowed.map((o) => `<option value="${o}" ${o === row.status ? 'selected' : ''}>${o}</option>`).join('');
    html += `<tr>
      <th title="${escapeHtml(desc)}">${escapeHtml(key)}</th>
      <td><select data-legal="${key}" data-part="applicability" ${disabled}>${appOpts}</select></td>
      <td><select data-legal="${key}" data-part="status" ${disabled}>${statusOpts}</select></td>
      <td><input type="text" data-legal="${key}" data-part="note" value="${escapeHtml(row.note || '')}" placeholder="${row.applicability === '비대상' ? '필수: 비대상 판단근거' : ''}" ${disabled} /></td>
    </tr>`;
  });
  html += `</tbody></table>`;
  return html;
}

function renderChecklistView() {
  $('#check-title').textContent = session.record.company_name_temp || '체크리스트 입력';
  renderTabBar();
  const section = CHECKLIST_SECTIONS[currentTabIndex];
  const panels = $('#tab-panels');
  if (section.key === 'legal') {
    panels.innerHTML = renderLegalTab();
  } else {
    let html = '<div class="field-grid">';
    section.fields.forEach((f) => {
      const value = (session.record.checklist_data[section.key] || {})[f.key];
      html += `<label>${escapeHtml(f.label)}${f.required ? ' <span class="req">*</span>' : ''}${fieldInputHtml(section, f, value)}</label>`;
    });
    html += '</div>';
    panels.innerHTML = html;
  }
  wireFieldEvents();
  renderConflictBanner();
  updateAutosaveIndicator();
  updateActionButtons();
  $('#btn-prev-tab').disabled = currentTabIndex === 0;
  $('#btn-next-tab').disabled = currentTabIndex === CHECKLIST_SECTIONS.length - 1;
}

/** R08 — 잘못된 입력(음수·정수 필드의 소수 등)은 저장하지 않고, 입력창을 잠깐 붉게 표시해 알린다. */
function flashFieldWarning(el, message) {
  el.classList.add('field-invalid');
  el.title = message;
  clearTimeout(el._warnTimer);
  el._warnTimer = setTimeout(() => {
    el.classList.remove('field-invalid');
    el.removeAttribute('title');
  }, 1500);
}

function wireFieldEvents() {
  $$('#tab-panels [data-section]').forEach((el) => {
    const section = el.dataset.section;
    const field = el.dataset.field;
    const fieldDef = CHECKLIST_SECTIONS.find((s) => s.key === section).fields.find((f) => f.key === field);
    // R05 — select·date는 선택 즉시 값이 바뀌므로 'change'로 충분하지만, 텍스트·숫자·textarea는
    // 포커스를 벗어나야만 발생하는 'change'만으로는 "0.5~1초 내 자동저장" 규격을 지킬 수 없다
    // (계속 입력 중인데 필드를 벗어나지 않으면 저장 자체가 트리거되지 않았다). 'input'으로 바꾼다.
    const eventName = fieldDef.type === 'select' || fieldDef.type === 'date' ? 'change' : 'input';
    el.addEventListener(eventName, () => {
      let value = el.value;
      if (fieldDef.type === 'int' || fieldDef.type === 'float') {
        const parser = fieldDef.type === 'int' ? parseIntField : parseFloatField;
        const { ok, value: parsed } = parser(value);
        if (!ok) {
          // R08 — 거부: 저장하지 않고 입력창을 마지막 저장값으로 되돌린다.
          const prevRaw = (session.record.checklist_data[section] || {})[field];
          el.value = prevRaw === null || prevRaw === undefined ? '' : prevRaw;
          flashFieldWarning(el, fieldDef.type === 'int' ? '0 이상의 정수만 입력할 수 있습니다.' : '0 이상의 숫자만 입력할 수 있습니다.');
          return;
        }
        value = parsed;
      }
      session.setField(section, field, value);
    });
  });
  // R20 — "비고(판단근거)"는 자유 텍스트라 계속 입력 중일 수 있으므로 input 이벤트로 자동저장하되,
  // 적용여부·이행상태(select)와 달리 화면을 다시 그리지 않는다. 입력 중에 전체 화면을 다시 그리면
  // <input>이 통째로 새로 만들어져 커서 위치·포커스가 날아가 버리기 때문이다.
  $$('#tab-panels [data-legal][data-part="note"]').forEach((el) => {
    el.addEventListener('input', () => {
      session.setLegalCheck(el.dataset.legal, { note: el.value });
    });
  });
  $$('#tab-panels select[data-legal]').forEach((el) => {
    el.addEventListener('change', () => {
      const key = el.dataset.legal;
      const part = el.dataset.part;
      if (part === 'applicability') {
        // R06 — 적용여부가 바뀌면 이행상태도 새 적용여부에서 허용되는 값으로 "같은" setLegalCheck
        // 호출 안에서 함께 맞춘다.
        const newApplicability = el.value;
        const allowed = STATUS_OPTIONS_BY_APPLICABILITY[newApplicability] || [];
        const current = session.record.legal_checks[key] || { applicability: '확인필요', status: '미확인', note: '' };
        const nextStatus = allowed.includes(current.status) ? current.status : allowed[0];
        session.setLegalCheck(key, { applicability: newApplicability, status: nextStatus });
      } else {
        session.setLegalCheck(key, { [part]: el.value });
      }
      renderChecklistView(); // 적용여부·이행상태 변경 시 옵션 갱신(비고 입력에는 적용 안 함)
    });
  });
}

// ---------- 저장확인·PDF ----------
function renderConfirmView() {
  const r = session.record;
  $('#confirm-summary').innerHTML = `
    <p>✔ 저장 완료 — <strong>${escapeHtml(r.company_name_temp)}</strong></p>
    <p>상담ID: ${escapeHtml(r.consult_id)}</p>
    <p>상담 상태: ${r.status}</p>
    <p>마지막 인쇄 요청: ${r.last_print_requested_at ? fmtShort(r.last_print_requested_at) : '없음'}</p>
  `;
  showView('confirm');
}

/**
 * R22 — 인쇄 요청 후 받은 최신 레코드(last_print_requested_at·_rev)를 세션에 반영한다.
 * R26/R30 — 인쇄를 시작한 세션을 고정해 두고(activeSession), 그 사이 다른 상담으로 이동했다면
 * 인쇄가 끝난 뒤에도 화면을 건드리지 않는다. taskState로 인쇄 중 중복 요청·다른 작업 시작을 막는다.
 */
async function doPrint() {
  if (isBusy()) return;
  const activeSession = session;
  if (!activeSession) return;
  taskState = TaskState.PRINTING;
  updateActionButtons();
  try {
    const updated = await requestPrint(activeSession.record);
    if (session !== activeSession) return; // R26 — 그 사이 다른 상담으로 바뀌었으면 결과를 반영하지 않는다.
    if (updated) {
      activeSession.record.last_print_requested_at = updated.last_print_requested_at;
      activeSession.record._rev = updated._rev;
      activeSession._knownRev = updated._rev; // R30 — 세션이 알던 rev도 함께 최신화(저장 충돌 예방)
    } else {
      alert('인쇄 요청 시각 기록에 실패했습니다. 인쇄 자체는 진행되었을 수 있으니 출력물을 직접 확인해 주세요.');
    }
    renderConfirmView();
  } catch (e) {
    // R38(v0.1.4) — requestPrint() 자체(window.print() 등)가 예외를 던지는 경우, 이전에는
    // finally에서 작업 잠금은 풀렸지만 사용자에게는 아무 안내도 하지 않아 왜 인쇄가 안 됐는지
    // 알 수 없었다. 실패를 알리고, 화면은 그대로 두어(다른 화면으로 튕기지 않음) 잠금이 풀리는
    // 즉시 같은 버튼으로 다시 시도할 수 있게 한다.
    console.error('인쇄 처리 중 오류', e);
    if (session === activeSession) {
      alert('인쇄 중 오류가 발생했습니다. 잠시 후 "PDF 출력"/"PDF 재출력" 버튼으로 다시 시도해 주세요.');
    }
  } finally {
    taskState = TaskState.NORMAL;
    if (session === activeSession) updateActionButtons();
  }
}

// ---------- 이벤트 바인딩 ----------
function wireStaticEvents() {
  $$('[data-nav="list"]').forEach((el) => el.addEventListener('click', async () => {
    // R04 — "← 상담목록"으로 나가기 전에 디바운스 중인 입력을 먼저 저장한다.
    // R18/D08 — 저장 실패 상태에서는 "그래도 이동" 확인창으로 빠져나갈 수 있게 두지 않고 이동 자체를 막는다.
    // R26 — 이동을 시작한 세션을 고정해 두고 처리한다.
    if (isBusy()) return;
    const activeSession = session;
    if (activeSession && !activeSession.isReadOnly) {
      if (activeSession.conflict) {
        alert('저장 충돌을 먼저 해결해야 상담목록으로 이동할 수 있습니다. 화면의 안내를 확인해 주세요.');
        return;
      }
      taskState = TaskState.NAVIGATING;
      let ok;
      try {
        ok = await activeSession.flush();
      } finally {
        taskState = TaskState.NORMAL;
      }
      if (session !== activeSession) return; // 그 사이 다른 상담으로 바뀌었으면 이 클릭은 포기한다.
      if (!ok) {
        alert('저장이 실패한 상태에서는 상담목록으로 이동할 수 없습니다.\n화면의 "다시 저장" 버튼으로 저장을 다시 시도한 뒤 이동해 주세요.');
        return;
      }
    }
    session = null;
    await renderList();
    showView('list');
  }));
  $('#btn-new-consult').addEventListener('click', goToStart);
  $('#start-form').addEventListener('submit', handleStartSubmit);

  // R19 — 상단 탭 버튼과 동일하게 goToTab()을 거쳐, 저장 성공을 확인한 뒤에만 이동한다.
  $('#btn-prev-tab').addEventListener('click', () => goToTab(currentTabIndex - 1));
  $('#btn-next-tab').addEventListener('click', () => goToTab(currentTabIndex + 1));
  $('#btn-complete').addEventListener('click', async () => {
    // R26/R29 — 완료 처리도 공통 작업 잠금을 거치고, 시작 시점의 세션을 고정한다.
    if (isBusy()) return;
    const activeSession = session;
    if (!activeSession) return;
    taskState = TaskState.COMPLETING;
    const resultPromise = activeSession.complete(); // 이 시점에 이미 session._completing=true로 설정됨(동기 구간)
    renderChecklistView(); // R27 — 지금 다시 그리면 입력 요소가 즉시 잠긴 상태로 보인다.
    try {
      const result = await resultPromise;
      if (session !== activeSession) return; // R26 — 그 사이 다른 상담으로 바뀌었으면 결과를 반영하지 않는다.
      renderChecklistView(); // R27 — 성공/실패와 무관하게 _completing이 풀린 최신 상태를 반영(입력 잠금 해제 등)
      if (!result.ok) {
        alert('상담을 완료할 수 없습니다:\n- ' + result.errors.join('\n- '));
        return;
      }
      renderConfirmView();
    } finally {
      taskState = TaskState.NORMAL;
    }
  });
  $('#btn-print').addEventListener('click', doPrint);
  // R09 — 완료된(읽기전용) 상담을 다시 열었을 때 PDF를 재출력하는 유일한 경로.
  const reprintBtn = $('#btn-reprint');
  if (reprintBtn) reprintBtn.addEventListener('click', doPrint);
  // R24 — 저장이 실패했을 때 실제로 다시 저장을 시도할 수 있는 버튼(충돌이 아닌 일시적 실패 전용).
  const retryBtn = $('#btn-retry-save');
  if (retryBtn) {
    retryBtn.addEventListener('click', async () => {
      if (isBusy() || !session) return;
      const activeSession = session;
      const ok = await activeSession.flush();
      if (session !== activeSession) return;
      if (!ok) alert('다시 저장을 시도했지만 또 실패했습니다: ' + failureReasonText(activeSession));
    });
  }
  // R28 — 저장 충돌(REV_CONFLICT/DONE_LOCKED)은 "다시 저장"이 아니라 최신 내용을 명시적으로
  // 다시 불러와야 해결된다. 이 버튼을 누르기 전까지는 로컬 입력을 임의로 버리지 않는다.
  const reloadBtn = $('#btn-conflict-reload');
  if (reloadBtn) {
    reloadBtn.addEventListener('click', async () => {
      if (!session) return;
      const activeSession = session;
      const sure = confirm('최신 내용을 다시 불러오면 지금까지 이 화면에서 입력한 내용 중 저장되지 않은 부분은 사라집니다.\n계속할까요?');
      if (!sure) return;
      try {
        await activeSession.discardAndReload();
      } catch (e) {
        alert('최신 내용을 불러오지 못했습니다: ' + e.message);
        return;
      }
      if (session !== activeSession) return;
      currentTabIndex = 0;
      renderChecklistView();
    });
  }
  $('#btn-back-list').addEventListener('click', async () => {
    // R35(v0.1.4) — 저장확인 화면의 다른 이동 경로(체크리스트→목록, 체크리스트→다른 탭 등)에는
    // 이미 공통 작업 잠금이 적용돼 있었지만, 이 버튼만 빠져 있었다. 인쇄가 진행 중일 때(taskState
    // === PRINTING) 이 버튼으로 세션을 먼저 날려버리면, doPrint()가 끝난 뒤 `session === activeSession`
    // 가드로 결과 반영은 막아 주지만 애초에 "인쇄 중 목록으로 나가기"를 허용할 이유가 없으므로
    // 다른 이동 경로와 동일하게 isBusy()로 차단한다.
    if (isBusy()) return;
    taskState = TaskState.NAVIGATING;
    try {
      session = null;
      await renderList();
      showView('list');
    } finally {
      taskState = TaskState.NORMAL;
    }
  });
}

async function init() {
  wireStaticEvents();
  // R23 — 영구 저장소 권한 요청 결과를 사용자에게 안내한다(이전에는 결과를 버리기만 했다).
  const persisted = await requestPersistentStorage();
  const banner = $('#storage-banner');
  if (banner) banner.hidden = !!persisted;
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW 등록 실패', e); }
  }
  await renderList();
  showView('list');
}

init();
