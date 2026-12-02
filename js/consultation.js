// consultation.js — 상담 상태 관리
// 저장 상태(SaveState)와 상담 상태(ConsultStatus)를 독립적으로 관리한다(D08 반영).
// 저장 상태가 SUCCESS일 때만 신규상담·상담완료·PDF출력을 허용한다(통제표 — 화면설계서 7장 참고).
//
// v0.1.1: 독립 검수(R02/R03) 반영 — 변경 버전(_version) 추적 + candidate 저장 성공 후에만 상태 반영.
// v0.1.2: 독립 재검수(R16/R17) 반영 — 저장 직렬화(_inFlight) + 독립 스냅샷(cloneRecord) + 완료 중 입력 차단.
//
// v0.1.3: 독립 재검수(R28/R31/R32) 반영.
// - R28: REV_CONFLICT·DONE_LOCKED(=충돌)와 그 외 일시적 저장 오류를 구분한다. 충돌이면 같은
//   rev로 계속 재시도해봐야 또 충돌할 뿐이므로, `conflict` 플래그를 세우고 사용자가 명시적으로
//   `discardAndReload()`를 호출해 최신 DB 내용을 다시 불러오기 전에는 더 이상 자동 재시도하지 않는다.
//   사용자 동의 없이 로컬 입력을 임의로 버리거나 DB에 강제로 덮어쓰지 않는다.
// - R31: 체크리스트 안에서 방문일자(visit.visit_date)를 고치면 레코드 최상위 visit_date 필드도
//   함께 갱신해, 신규 생성 시점(R21)뿐 아니라 그 이후 수정에서도 두 값이 어긋나지 않게 한다.
// - R32: flush()/complete()가 `_inFlight` 체인 위에 저장 작업을 쌓는데, 그 체인의 한 링크가
//   예상 못한 이유로 거부되면 그 뒤로 체인에 올라가는 모든 `.then()`이 실행 자체가 안 되고
//   거부만 전파되어 이후의 모든 저장이 영구히 멈춰버릴 수 있었다(실제로 발생한 적은 없으나
//   구조적으로 가능). `_runSaveLoop()` 전체를 try/catch로 감싸 저장 루프 자체는 절대 거부되지
//   않게 만들고, 체인을 이어붙이는 지점에도 `.catch(() => {})`를 덧붙여 이중으로 방어한다.
//   추가로, 알고리즘 단위시험 작성 중 같은 종류의 또 다른 취약점을 직접 재현해 발견했다:
//   `_emit()`(화면 쪽 onChange 콜백 호출)이 예외를 던지면 `_scheduleSave()`처럼 "_emit() 호출
//   직후에 타이머를 다시 거는" 자리에서 그 뒤 코드가 실행되지 않아 자동저장이 예약되지 않는
//   문제였다. 이 역시 R32와 같은 취지("콜백 실패가 저장 흐름을 깨면 안 된다")이므로, 호출부마다
//   따로 방어하는 대신 `_emit()` 한 곳에서 콜백 예외를 막도록 고쳤다.

import { SaveState, ConsultStatus, AUTOSAVE_DEBOUNCE_MS } from './config.js';
import { saveConsultation, getConsultation } from './db.js';
import { validateForCompletion } from './validation.js';

/** R16 — structuredClone이 없는 구형 WebView 대비 폴백. */
function cloneRecord(record) {
  if (typeof structuredClone === 'function') return structuredClone(record);
  return JSON.parse(JSON.stringify(record));
}

/** R28 — 다시 시도한다고 해결되지 않는 "충돌성" 오류(낡은 rev, 완료본 잠금)인지 판별한다. */
function isConflictError(e) {
  return !!(e && (e.code === 'REV_CONFLICT' || e.code === 'DONE_LOCKED'));
}

export class ConsultationSession {
  /**
   * @param {object} record emptyConsultation() 또는 기존 레코드
   * @param {(state: {saveState: string, record: object}) => void} onChange
   */
  constructor(record, onChange) {
    this.record = record;
    this.onChange = onChange || (() => {});
    this.saveState = SaveState.IDLE;
    this._timer = null;
    this._pending = false;
    this._version = 0; // R02 — 필드 변경마다 증가하는 "변경 버전"
    this._knownRev = record._rev || 0; // R15/R16 — 이 세션이 마지막으로 확인한 DB상의 _rev
    this._inFlight = null; // R16 — 저장 작업 직렬화 체인
    this._completing = false; // R17 — 완료 처리 진행 중 입력 차단
    this.lastError = null; // R24 — 마지막 저장 실패 사유(화면에 보여주기 위함)
    this.conflict = false; // R28 — 충돌성 오류(REV_CONFLICT/DONE_LOCKED) 여부
  }

  get isReadOnly() {
    return this.record.status === ConsultStatus.DONE;
  }

  /** 가능 여부 — 저장 성공 상태일 때만 true (D08 통제표). */
  canStartNew() {
    return this.saveState === SaveState.SUCCESS && !this.conflict;
  }
  canComplete() {
    return this.saveState === SaveState.SUCCESS && !this.isReadOnly && !this._completing && !this.conflict;
  }
  canPrint() {
    return (this.saveState === SaveState.SUCCESS || this.isReadOnly) && !this.conflict;
    // 완료(읽기전용) 레코드는 이미 저장이 끝난 상태이므로 재출력은 항상 허용(D11)
  }

  /**
   * R32 — 화면 쪽 콜백(onChange)이 무엇을 하다 예외를 던지더라도, 그 예외가 저장 엔진 내부
   * 흐름(자동저장 타이머 재예약·완료 처리 체인 등)을 깨서는 안 된다. 실제로 `_scheduleSave()`처럼
   * `_emit()` 호출 "직후"에 타이머를 다시 거는 코드가 있는 자리에서 콜백이 예외를 던지면, 그
   * 뒤의 코드가 실행되지 않아 이번 입력의 자동저장이 예약되지 않는 문제가 있었다(알고리즘
   * 단위시험으로 재현·확인). `_emit()` 한 곳에서 콜백 예외를 막아, 호출부마다 따로 try/catch를
   * 두지 않아도 저장 엔진의 흐름이 항상 끝까지 실행되게 한다.
   */
  _emit() {
    try {
      this.onChange({ saveState: this.saveState, record: this.record });
    } catch (e) {
      console.error('onChange 콜백 처리 중 오류(저장 엔진 흐름에는 영향 없음):', e);
    }
  }

  /** 필드 변경 — 디바운스 후 자동저장(0.5~1초, 탭 전환 시 즉시 저장은 flush() 사용). */
  setField(sectionKey, fieldKey, value) {
    if (this.isReadOnly || this._completing || this.conflict) return; // D11/R17/R28
    if (!this.record.checklist_data[sectionKey]) this.record.checklist_data[sectionKey] = {};
    this.record.checklist_data[sectionKey][fieldKey] = value;
    if (sectionKey === 'visit' && fieldKey === 'visit_date') {
      // R31 — 최상위 visit_date와 체크리스트 내부 값을 항상 함께 유지한다(신규 생성 이후의 수정도 포함).
      this.record.visit_date = value;
    }
    this._bumpAndSchedule();
  }

  setLegalCheck(itemKey, patch) {
    if (this.isReadOnly || this._completing || this.conflict) return;
    const current = this.record.legal_checks[itemKey] || { applicability: '확인필요', status: '미확인', note: '' };
    this.record.legal_checks[itemKey] = { ...current, ...patch };
    this._bumpAndSchedule();
  }

  setCompanyName(name) {
    if (this.isReadOnly || this._completing || this.conflict) return;
    this.record.company_name_temp = name;
    this._bumpAndSchedule();
  }

  /** R02 — 모든 입력 경로가 공통으로 거치는 지점. 변경 버전을 올리고 저장을 예약한다. */
  _bumpAndSchedule() {
    this._version += 1;
    this._scheduleSave();
  }

  _scheduleSave() {
    this.saveState = SaveState.IDLE;
    this._pending = true;
    this._emit();
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), AUTOSAVE_DEBOUNCE_MS);
  }

  /**
   * 즉시 저장(탭 전환, 신규상담·완료·PDF 요청 직전에 호출).
   * R16 — 자동저장 타이머·탭 이동·목록 이동 등 여러 경로에서 거의 동시에 호출될 수 있으므로,
   * 실제 저장 작업은 `_inFlight` 체인에 올려 한 번에 하나씩만 실행되도록 직렬화한다.
   * R32 — 체인을 이어붙이기 전에 `.catch(() => {})`를 끼워, 이전 링크가 어떤 이유로든 거부된
   * 상태로 남아 있어도 다음 저장 시도가 영구히 막히지 않게 한다.
   */
  flush() {
    clearTimeout(this._timer);
    if (this.conflict) return Promise.resolve(false); // R28 — 충돌 해소 전에는 자동 재시도하지 않는다.
    this._inFlight = (this._inFlight || Promise.resolve())
      .catch(() => {})
      .then(() => this._runSaveLoop());
    return this._inFlight;
  }

  /**
   * 실제 저장 1사이클(버전이 안정될 때까지 재귀) — 반드시 `_inFlight` 체인을 통해서만 호출된다.
   * R32 — 전체를 try/catch로 감싸 이 함수가 반환하는 Promise가 절대 거부되지 않도록 한다
   * (실패는 반환값 false와 this.lastError로 알린다).
   */
  async _runSaveLoop() {
    try {
      if (!this._pending && this.saveState === SaveState.SUCCESS) return true;
      const versionAtStart = this._version; // R02 — 이 저장이 "어느 시점의 입력까지" 반영하는지 기록
      this.saveState = SaveState.SAVING;
      this._emit();
      this.record.updated_at = new Date().toISOString();
      const snapshot = cloneRecord(this.record); // R16 — 저장은 항상 독립된 스냅샷으로, 원본과 공유하지 않음
      const saved = await saveConsultation(snapshot, this._knownRev);
      this._knownRev = saved._rev;
      this.record._rev = saved._rev; // 입력값 자체는 바꾸지 않고 버전표시만 최신화
      if (this._version !== versionAtStart) {
        // R02 — 저장하는 동안 새 입력이 더 들어왔다. "성공"으로 표시하지 않고 즉시 다시 저장한다.
        return this._runSaveLoop();
      }
      this.saveState = SaveState.SUCCESS;
      this._pending = false;
      this.conflict = false;
      this.lastError = null;
      this._emit();
      return true;
    } catch (e) {
      this.saveState = SaveState.FAILURE;
      this.lastError = e; // R24 — 실패 사유를 보존해 화면에서 정확히 안내할 수 있게 한다.
      this.conflict = isConflictError(e); // R28 — 충돌이면 "다시 저장"으로 재시도해도 소용없음을 표시
      this._emit(); // R32 — _emit() 자체가 콜백 예외를 막으므로 저장 루프는 항상 끝까지 실행됨
      return false;
    }
  }

  /**
   * 상담 완료 처리 — 저장 성공 + 필수값 검증 + 사용자 요청이 모두 확인된 뒤에만 확정(D08).
   * R03 — 저장이 실제로 성공한 것을 확인한 뒤에만 record.status를 "작성완료"로 바꾼다.
   * R17 — `_completing` 플래그로 완료 처리 도중의 입력·중복 완료 요청을 차단하고,
   * 저장은 다른 자동저장과 동시에 실행되지 않도록 같은 `_inFlight` 체인에 올린다.
   * R28 — 완료 저장 자체가 REV_CONFLICT로 거부되면(완료 처리 직전에 다른 곳에서 먼저 저장한 경우)
   * 마찬가지로 충돌로 분류하고 자동 재시도하지 않는다.
   */
  async complete() {
    if (this._completing) {
      return { ok: false, errors: ['완료 처리가 이미 진행 중입니다. 잠시 후 다시 확인해 주세요.'] };
    }
    if (this.conflict) {
      return { ok: false, errors: ['다른 화면에서 먼저 저장된 변경이 있어 완료할 수 없습니다. 최신 내용을 먼저 확인해 주세요.'] };
    }
    this._completing = true;
    this._emit(); // 버튼 비활성화 등 화면 갱신(canComplete()가 false가 됨)
    const run = async () => {
      const ok = await this._runSaveLoop(); // 보류 중인 입력부터 같은 직렬화 체인 안에서 먼저 반영
      if (!ok) {
        return {
          ok: false,
          errors: [this.conflict
            ? '다른 화면에서 먼저 저장된 변경이 있어 완료할 수 없습니다. 최신 내용을 먼저 확인해 주세요.'
            : '최신 입력값 저장에 실패했습니다. 다시 시도해 주세요.'],
        };
      }
      const { ok: valid, errors } = validateForCompletion(this.record);
      if (!valid) return { ok: false, errors };
      const candidate = cloneRecord(this.record); // R17 — 원본과 체크리스트 객체를 공유하지 않는 독립 스냅샷
      candidate.status = ConsultStatus.DONE;
      candidate.updated_at = new Date().toISOString();
      try {
        const saved = await saveConsultation(candidate, this._knownRev);
        this._knownRev = saved._rev;
        // 저장 성공을 확인한 지금에서야 메모리 상의 record를 완료 상태로 교체한다.
        this.record = saved;
        this.saveState = SaveState.SUCCESS;
        this._pending = false;
        this.conflict = false;
        this.lastError = null;
        this._emit();
        return { ok: true, errors: [] };
      } catch (e) {
        // this.record.status는 애초에 바꾸지 않았으므로 되돌릴 것이 없다 —
        // 화면도 계속 "작성중/편집 가능" 상태로 정확하게 보여준다.
        this.saveState = SaveState.FAILURE;
        this.lastError = e;
        this.conflict = isConflictError(e); // R28
        this._emit();
        return {
          ok: false,
          errors: [isConflictError(e)
            ? '완료 처리 저장 중 다른 화면에서 먼저 저장된 변경을 발견했습니다. 최신 내용을 먼저 확인해 주세요.'
            : '완료 처리 저장에 실패했습니다. 다시 시도해 주세요.'],
        };
      }
    };
    // R32 — 이전 체인이 거부 상태로 남아 있어도 완료 처리는 정상적으로 실행되도록 방어한다.
    this._inFlight = (this._inFlight || Promise.resolve()).catch(() => {}).then(run);
    try {
      return await this._inFlight;
    } finally {
      this._completing = false;
      this._emit();
    }
  }

  /**
   * R28 — 충돌(REV_CONFLICT/DONE_LOCKED) 해소 전용 복구 경로. 사용자가 명시적으로 요청했을 때만
   * 호출된다(자동으로 호출하지 않음 — 동의 없는 덮어쓰기 금지). DB의 최신 내용을 그대로 불러와
   * 이 세션을 그 내용으로 교체한다 — 이 세션에만 있던 저장되지 않은 로컬 수정은 버려진다는 점을
   * 호출부가 사용자에게 명확히 안내한 뒤에만 호출해야 한다.
   */
  async discardAndReload() {
    const fresh = await getConsultation(this.record.consult_id);
    if (!fresh) throw new Error('상담자료를 찾을 수 없습니다. 삭제되었을 수 있습니다.');
    this.record = fresh;
    this._knownRev = fresh._rev || 0;
    this._version = 0;
    this._pending = false;
    this.conflict = false;
    this.lastError = null;
    this.saveState = SaveState.SUCCESS;
    this._emit();
  }
}

export async function loadSession(consultId, onChange) {
  const record = await getConsultation(consultId);
  if (!record) throw new Error('상담자료를 찾을 수 없습니다.');
  const session = new ConsultationSession(record, onChange);
  // 이미 저장소에서 불러온 레코드이므로 저장 상태를 "저장 성공"으로 시작한다.
  // (기본값 IDLE로 두면 기존 상담을 다시 열었을 때 신규상담·완료·PDF출력이
  // 아무 입력도 하지 않았는데 막혀 버리는 버그가 된다.)
  session.saveState = SaveState.SUCCESS;
  return session;
}
