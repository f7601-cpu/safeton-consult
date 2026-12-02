// schema.js — 체크리스트 필드 정의
// 데스크톱 프로그램의 checklist_schema.py와 key·label·기본 옵션을 동일하게 유지한다.
// 미확인 등 태블릿 전용 추가 상태는 D01/D06 반영분으로, 기존 key는 절대 변경하지 않는다
// (2단계 JSON 가져오기 호환성 유지 — 기획안 6장 참고).

export const CHECKLIST_SECTIONS = [
  {
    title: '0. 방문 개요',
    key: 'visit',
    fields: [
      { key: 'visit_date', label: '방문일자', type: 'date', required: true, default: 'today' },
      {
        key: 'visit_type', label: '방문목적', type: 'select', required: true,
        options: ['첫 상담', '예비 현장확인', '제안설명', '견적협의', '사후관리'],
        default: '첫 상담',
      },
      { key: 'companion', label: '동행자(고객사)', type: 'text' },
      { key: 'duration_hours', label: '소요시간(시간)', type: 'float' },
    ],
  },
  {
    title: '1. 기본 현황',
    key: 'basic',
    fields: [
      { key: 'biz_reg_no', label: '사업자등록번호', type: 'text' },
      { key: 'industry_process', label: '업종·주요제품', type: 'text' },
      { key: 'direct_employees', label: '직접고용 인원(명)', type: 'int', allowEmpty: true },
      { key: 'subcontract_employees', label: '도급·파견 인원(명)', type: 'int', allowEmpty: true },
      { key: 'subcontract_companies', label: '도급업체 수(개)', type: 'int', allowEmpty: true },
      { key: 'foreign_employees', label: '외국인근로자 수(명)', type: 'int', allowEmpty: true },
      { key: 'foreign_languages', label: '주사용언어', type: 'text' },
      {
        key: 'shift_work', label: '교대근무', type: 'select',
        options: ['미확인', '없음', '있음'], default: '미확인',
      },
      {
        key: 'recent_accident', label: '최근 3년 산업재해', type: 'select',
        options: ['미확인', '없음', '있음'], default: '미확인',
      },
    ],
  },
  {
    title: '2. 현장진단 요약',
    key: 'field',
    fields: [
      {
        key: '위험성평가_상태', label: '위험성평가 실효성', type: 'select',
        options: ['양호', '보완', '미보유', '확인필요'], default: '확인필요',
      },
      {
        key: '협의체_보유', label: '도급 안전보건협의체 운영', type: 'select',
        options: ['미확인', '있음', '없음', '해당없음'], default: '미확인',
      },
      {
        key: 'iso45001_보유', label: 'ISO45001 인증여부', type: 'select',
        options: ['미확인', '보유', '일부', '없음'], default: '미확인',
      },
      {
        key: '밀폐공간_의심장소', label: '밀폐공간 의심장소', type: 'select',
        options: ['미확인', '있음', '없음'], default: '미확인',
      },
      { key: 'current_headcount', label: '현장 인원 요약', type: 'text', placeholder: '예: 도급업체 1곳 포함 약 29명' },
      { key: 'current_shift', label: '근무형태 요약', type: 'text', placeholder: '예: 주간 / 2조 2교대' },
      { key: 'current_foreign', label: '외국인 요약', type: 'text', placeholder: '예: 약 3명, 1개국(베트남)' },
      { key: 'current_safety_mgmt', label: '안전·보건관리 운영주체', type: 'text', placeholder: '예: 자체 운영 / 위탁기관명' },
      { key: 'current_risk_assessment', label: '위험성평가 실시현황', type: 'text', placeholder: '예: 자체 실시, 2025년' },
      { key: 'current_iso', label: 'ISO 구축·인증 이력', type: 'text', placeholder: '해당 없으면 비워두세요' },
      { key: 'current_confined_space', label: '밀폐공간 현황 메모', type: 'text', placeholder: '예: 의심장소 있음(지하 피트)' },
    ],
  },
  {
    title: '3. 법적 예비판단(10항목)',
    key: 'legal',
    fields: [], // legal_checks는 LEGAL_CHECK_ITEMS로 별도 렌더링
  },
  {
    title: '4. 고객 요청사항 및 메모',
    key: 'memo',
    fields: [
      { key: 'customer_request', label: '고객 요청사항', type: 'textarea' },
      { key: 'existing_docs_note', label: '보유 기존자료', type: 'textarea' },
      { key: 'memo', label: '기타 메모(자유서술)', type: 'textarea' },
    ],
  },
];

// 02문서 표5 "법적 적용대상 예비판단" 항목 — 데스크톱과 동일
export const LEGAL_CHECK_ITEMS = [
  ['중대재해처벌법', '중대재해처벌법 적용대상(상시근로자 5명 이상)'],
  ['안전보건관리책임자', '안전보건관리책임자 지정의무'],
  ['안전관리자', '안전관리자 선임 또는 전문기관 위탁 대상'],
  ['보건관리자', '보건관리자 선임 또는 전문기관 위탁 대상'],
  ['관리감독자', '관리감독자 지정·직무수행'],
  ['산업안전보건위원회', '산업안전보건위원회 설치·운영'],
  ['안전보건협의체', '도급업체 안전보건협의체 구성·운영'],
  ['안전보건총괄책임자', '안전보건총괄책임자 지정대상'],
  ['위험성평가', '위험성평가 실시의무'],
  ['도급조치', '도급 시 안전보건조치(산안법 제63~66조)'],
];

export const APPLICABILITY_OPTIONS = ['확인필요', '대상', '비대상'];
// MVP 태블릿 전용: 미확인·해당없음 추가(D06 반영). 데스크톱 STATUS_OPTIONS(보완필요/이행/미이행)는 그대로 부분집합.
export const STATUS_OPTIONS = ['미확인', '보완필요', '이행', '미이행', '해당없음'];

// D06 — 적용여부 ↔ 이행상태 의존 규칙: 적용여부별로 허용되는 이행상태 값
export const STATUS_OPTIONS_BY_APPLICABILITY = {
  확인필요: ['미확인'],
  대상: ['미확인', '보완필요', '이행', '미이행'],
  비대상: ['해당없음'],
};

export function defaultLegalCheckRow() {
  return { applicability: '확인필요', status: '미확인', note: '' };
}

/**
 * R07 — 체크리스트 섹션의 default 값으로 채운 초기 checklist_data를 만든다.
 * 기존에는 emptyConsultation()이 checklist_data를 완전히 빈 객체({})로 만들어서,
 * 화면의 select가 "미확인" 등으로 보이는 것은 <select>가 일치하는 옵션이 없을 때
 * 첫 번째 option을 자동으로 보여주는 브라우저 기본 동작일 뿐이었다 — 사용자가 그 필드를
 * 한 번도 직접 건드리지 않으면 실제 저장값은 undefined로 남아, PDF에는 "(미입력)"으로
 * 찍히는 불일치가 생겼다. 생성 시점에 default를 실제 값으로 명시 저장해 이 불일치를 없앤다.
 * default가 없는 필드(자유 텍스트·숫자 등)는 null로 명시해 "미입력"임을 분명히 한다(D01).
 */
export function defaultChecklistData() {
  const data = {};
  CHECKLIST_SECTIONS.forEach((section) => {
    if (!section.fields.length) return; // legal 섹션은 legal_checks로 별도 관리
    const sectionData = {};
    section.fields.forEach((f) => {
      if (f.default !== undefined && f.default !== 'today') {
        sectionData[f.key] = f.default;
      } else {
        sectionData[f.key] = null; // 'today'(날짜)는 db.js가 로컬 날짜로 채우고, 그 외 미지정 필드는 명시적 미입력
      }
    });
    data[section.key] = sectionData;
  });
  return data;
}

/** R07 — 법적 예비판단 10항목 전체를 defaultLegalCheckRow()로 채운 초기 legal_checks를 만든다. */
export function defaultLegalChecks() {
  const checks = {};
  LEGAL_CHECK_ITEMS.forEach(([key]) => {
    checks[key] = defaultLegalCheckRow();
  });
  return checks;
}
