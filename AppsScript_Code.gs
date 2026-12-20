/**
 * 자동채점 시스템 — Apps Script 백엔드
 *
 * 사용 방법:
 * 1. 새 Google Sheet를 만든다.
 * 2. 확장 프로그램 → Apps Script 를 연다.
 * 3. 이 파일 내용 전체를 복사해서 Code.gs에 붙여넣는다.
 * 4. 상단 실행 드롭다운에서 setup 함수를 한 번 실행한다 (시트 탭 자동 생성 + 초기 비밀번호 설정).
 *    처음 실행 시 권한 승인 창이 뜨면 허용한다.
 * 5. 배포 → 새 배포 → 유형: 웹 앱
 *    - 실행할 사용자: 나(본인)
 *    - 액세스 권한이 있는 사용자: 모든 사용자(익명 사용자 포함)
 *    - 배포를 누르면 웹 앱 URL이 나온다. 이 URL을 js/config.js의 API_URL에 붙여넣는다.
 * 6. 코드를 수정할 때마다 "새 배포"가 아니라 기존 배포에서 "배포 관리 → 수정 → 새 버전"으로
 *    업데이트해야 URL이 안 바뀐다.
 */

const SHEET_EXAMS = 'Exams';
const SHEET_SCORES = 'Scores';
const SHEET_QUESTIONS = 'Questions';
const SHEET_ROSTER = 'Rosters';          // 반 명단 (반 이름, 학생 이름 목록)
const SHEET_ASSIGN = 'Assignments';     // 시험 예약: 어느 학생이 언제까지 어떤 시험을 내야 하는지
const DRIVE_FOLDER_NAME = '자동채점_시험지PDF';
const BANK_FOLDER_NAME = '자동채점_문제은행이미지';

// ── 실행: 시트 탭과 기본 비밀번호를 만든다 (여러 번 실행해도 기존 데이터는 지워지지 않는다) ──
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, SHEET_EXAMS, ['id', 'title', 'answers', 'createdAt', 'pdfFileId', 'pdfUrl']);
  ensureSheet_(ss, SHEET_SCORES, ['examId', 'studentName', 'answers', 'score', 'total', 'submittedAt']);
  ensureSheet_(ss, SHEET_QUESTIONS, ['id', 'unit', 'answer', 'source', 'textPreview', 'createdAt', 'fileId']);

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('TEACHER_PASSWORD')) {
    props.setProperty('TEACHER_PASSWORD', 'changeme');  // 배포 후 반드시 앱에서 변경하세요
  }
  // 해설지용 열 머리글 (기존 시트에도 안전하게 추가)
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 8).setValue('explFileId');
  ss.getSheetByName(SHEET_SCORES).getRange(1, 7).setValue('score100');
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 9).setValue('difficulty');
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 10).setValue('diffScore');
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 11).setValue('numRect');
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 12).setValue('explNumRect');
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 13).setValue('grade');    // 학년 (중1, 중2 …)
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 14).setValue('kind');     // 구분 (일반 / 기출)
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 15).setValue('school');   // 기출문제의 학교·시험 이름
  ss.getSheetByName(SHEET_QUESTIONS).getRange(1, 16).setValue('year');     // 기출문제 출제년도
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 7).setValue('explUrl');
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 8).setValue('sourceQuestionIds');
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 9).setValue('composeRecipe');
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 10).setValue('questionTexts');
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 12).setValue('aliasIds');      // 삭제 후 같은 이름으로 다시 올린 시험지가 이어받은 예전 시험 번호들 (예전 QR이 이 시험지로 열리게)
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 11).setValue('essay');      // 서술형으로 표시한 문항 번호 (예: 24,25,26). 비어 있으면 맨 뒤에 이어진 주관식을 서술형으로 본다. 0 = 서술형 없음
  ss.getSheetByName(SHEET_EXAMS).getRange(1, 13).setValue('regions');      // 선생님이 고른 문제·답안 영역 좌표(JSON) — 다른 컴퓨터에서도 이어서 고치려고 서버에 보관
  assignSheet_();
  Logger.log('설정 완료. (이미 있던 데이터는 그대로 유지돼요)');
}

function ensureSheet_(ss, name, headers) {
  let sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) sh.appendRow(headers);
  return sh;
}

function getBankFolder_() {
  const it = DriveApp.getFoldersByName(BANK_FOLDER_NAME);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(BANK_FOLDER_NAME);
}

function getOrCreateFolder_() {
  const it = DriveApp.getFoldersByName(DRIVE_FOLDER_NAME);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(DRIVE_FOLDER_NAME);
}

// 비밀번호를 짧은 시간에 너무 많이 틀리면 10분 동안 모든 시도를 막는다 (누가 비밀번호를 계속 넣어 보는 것 방지)
const PW_FAIL_MAX = 20, PW_LOCK_SEC = 600;
function pwLocked_() { try { return !!CacheService.getScriptCache().get('pwlock'); } catch (e) { return false; } }
function checkPassword_(pw) {
  if (pwLocked_()) return false;
  const stored = PropertiesService.getScriptProperties().getProperty('TEACHER_PASSWORD');
  if (pw === stored) return true;
  if (pw) {       // 비어 있는 값(로그인 전 화면 등)은 틀린 횟수에 세지 않는다
    try {
      const c = CacheService.getScriptCache(), n = (parseInt(c.get('pwfail'), 10) || 0) + 1;
      if (n >= PW_FAIL_MAX) { c.put('pwlock', '1', PW_LOCK_SEC); c.remove('pwfail'); } else c.put('pwfail', String(n), PW_LOCK_SEC);
    } catch (e) {}
  }
  return false;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  return handle_(e);
}
function doPost(e) {
  return handle_(e);
}

function handle_(e) {
  try {
    let params = {};
    if (e.postData && e.postData.contents) {
      params = JSON.parse(e.postData.contents);
    } else {
      params = e.parameter;
    }
    const action = params.action;
    let result;
    if (!/^(list|get|stu(Status|Home|Weak|Wrong|Login|PushInfo)|weakReport|reviewReport|noticeRoster|bankUnitMap|stats|retryLog|retryRounds|teacherPushInfo|suggestName|homeBadges|login)/.test(String(action))) bustCache_();
    switch (action) {
      case 'login': result = actionLogin_(params); break;
      case 'backupNow': result = actionBackupNow_(params); break;
      case 'listHistory': result = actionListHistory_(params); break;
      case 'startNewTerm': result = actionStartNewTerm_(params); break;
      case 'changePassword': result = actionChangePassword_(params); break;
      case 'createExam': result = actionCreateExam_(params); break;
      case 'listExams': result = actionListExams_(params); break;
      case 'getExamPublic': result = actionGetExamPublic_(params); break;
      case 'myExamStatus': result = stuGuard_(params) || actionMyExamStatus_(params); break;
      case 'getBookPublic': result = actionGetBookPublic_(params); break;
      case 'getExamDetail': result = actionGetExamDetail_(params); break;
      case 'submitAnswer': result = stuGuard_(params) || submitOnce_(params, actionSubmitAnswer_); break;
      case 'afterSubmit': result = actionAfterSubmit_(params); break;
      case 'retryCheck': result = stuGuard_(params) || actionRetryCheck_(params); break;
      case 'listSubmissions': result = actionListSubmissions_(params); break;
      case 'deleteSubmission': result = actionDeleteSubmission_(params); break;
      case 'updateSubmissionScore': result = actionUpdateSubmissionScore_(params); break;
      case 'attachExplanation': result = actionAttachExplanation_(params); break;
      case 'saveQuestions': result = actionSaveQuestions_(params); break;
      case 'listQuestions': result = actionListQuestions_(params); break;
      case 'listTaxonomy': result = actionListTaxonomy_(params); break;
      case 'updateQuestion': result = actionUpdateQuestion_(params); break;
      case 'getToc': result = actionGetToc_(params); break;
      case 'setToc': result = actionSetToc_(params); break;
      case 'getPresets': result = actionGetPresets_(params); break;
      case 'setPresets': result = actionSetPresets_(params); break;
      case 'updateQuestions': result = actionUpdateQuestions_(params); break;
      case 'setQuestionHeads': result = actionSetQuestionHeads_(params); break;
      case 'deleteQuestions': result = actionDeleteQuestions_(params); break;
      case 'updateExamAnswers': result = actionUpdateExamAnswers_(params); break;
      case 'deleteExamQuestions': result = actionDeleteExamQuestions_(params); break;
      case 'setExamQuestionTexts': result = actionSetExamQuestionTexts_(params); break;
      case 'replaceExamPdf': result = actionReplaceExamPdf_(params); break;
      case 'saveRedoUnits': result = actionSaveRedoUnits_(params); break;
      case 'getRedoUnits': result = actionGetRedoUnits_(params); break;
      case 'getExamRegions': result = actionGetExamRegions_(params); break;
      case 'saveExamRegions': result = actionSaveExamRegions_(params); break;
      case 'markExam': result = actionMarkExam_(params); break;
      case 'getExamMarks': result = actionGetExamMarks_(params); break;
      case 'linkBook': result = actionLinkBook_(params); break;
      case 'relinkOldQr': result = actionRelinkOldQr_(params); break;
      case 'orphanRecords': result = actionOrphanRecords_(params); break;
      case 'moveOrphanRecords': result = actionMoveOrphanRecords_(params); break;
      case 'editSubmission': result = submitOnce_(params, actionEditSubmission_); break;
      case 'requestFix': result = actionRequestFix_(params); break;
      case 'getFixStatus': result = actionGetFixStatus_(params); break;
      case 'approveFix': result = actionApproveFix_(params); break;
      case 'unlinkOldQr': result = actionUnlinkOldQr_(params); break;
      case 'setExamSources': result = actionSetExamSources_(params); break;
      case 'renameBook': result = actionRenameBook_(params); break;
      case 'deleteExam': result = actionDeleteExam_(params); break;
      case 'deleteExams': result = actionDeleteExams_(params); break;
      case 'getExamPdf': result = actionGetExamPdf_(params); break;
      case 'getExamOcr': result = actionGetExamOcr_(params); break;
      case 'saveExamOcr': result = actionSaveExamOcr_(params); break;
      case 'mergeUpload': result = actionMergeUpload_(params); break;
      case 'retryWrongLog': result = actionRetryWrongLog_(params); break;
      case 'mergeSession': result = actionMergeSession_(params); break;
      case 'mergeDlCopy': result = actionMergeDlCopy_(params); break;
      case 'driveToken': result = checkPassword_(params.password) ? { ok: true, token: ScriptApp.getOAuthToken() } : { ok: false, error: '로그인이 필요해요.' }; break;
      case 'mergeCleanup': result = actionMergeCleanup_(params); break;
      case 'mergeList': result = actionMergeList_(params); break;
      case 'mergeMark': result = actionMergeMark_(params); break;
      case 'listUndo': result = actionListUndo_(params); break;
      case 'undoBatch': result = actionUndoBatch_(params); break;
      case 'auditDates': result = actionAuditDates_(params); break;
      case 'mergeGetPart': result = actionMergeGetPart_(params); break;
      case 'mergeDelete': result = actionMergeDelete_(params); break;
      case 'deleteQuestion': result = actionDeleteQuestion_(params); break;
      case 'getQuestionImages': result = actionGetQuestionImages_(params); break;
      case 'getRosters': result = actionGetRosters_(params); break;
      case 'noticeRoster': result = actionNoticeRoster_(params); break;
      case 'setRosters': result = actionSetRosters_(params); break;
      case 'getDeadline': result = actionGetDeadline_(params); break;
      case 'createAssignments': result = actionCreateAssignments_(params); break;
      case 'listAssignments': result = actionListAssignments_(params); break;
      case 'deleteAssignment': result = actionDeleteAssignment_(params); break;
      case 'getAlertSettings': result = actionGetAlertSettings_(params); break;
      case 'setAlertSettings': result = actionSetAlertSettings_(params); break;
      case 'listAlerts': result = actionListAlerts_(params); break;
      case 'installAlertTrigger': result = actionInstallAlertTrigger_(params); break;
      case 'resendMissMail': result = actionResendMissMail_(params); break;
      case 'stuStatus': result = actionStuStatus_(params); break;
      case 'stuRegister': result = actionStuRegister_(params); break;
      case 'stuLogin': result = actionStuLogin_(params); break;
      case 'stuHome': result = actionStuHome_(params); break;
      case 'stuWrong': result = actionStuWrong_(params); break;
      case 'resetStudentPin': result = actionResetStudentPin_(params); break;
      case 'stuSaveToken': result = actionStuSaveToken_(params); break;
      case 'stuPushInfo': result = actionStuPushInfo_(params); break;
      case 'setPushConfig': result = actionSetPushConfig_(params); break;
      case 'approveStudent': result = actionApproveStudent_(params); break;
      case 'installBackup': result = actionInstallBackup_(params); break;
      case 'studentNames': result = actionStudentNames_(params); break;
      case 'nameGroups': result = actionNameGroups_(params); break;
      case 'mergeNames': result = actionMergeNames_(params); break;
      case 'dataStatus': result = actionDataStatus_(params); break;
      case 'healthCheck': result = actionHealthCheck_(params); break;
      case 'driveUsage': result = actionDriveUsage_(params); break;
      case 'dataTrim': result = actionDataTrim_(params); break;
      case 'backupTabs': result = actionBackupTabs_(params); break;
      case 'backupRestore': result = actionBackupRestore_(params); break;
      case 'retryCheck': result = stuGuard_(params) || actionRetryCheck_(params); break;
      case 'resetRetryTries': result = actionResetRetryTries_(params); break;
      case 'retryLog': result = actionRetryLog_(params); break;
      case 'retryRounds': result = actionRetryRounds_(params); break;
      case 'weakReport': result = actionWeakReport_(params); break;
      case 'teacherPushInfo': result = actionTeacherPushInfo_(params); break;
      case 'teacherSaveToken': result = actionTeacherSaveToken_(params); break;
      case 'stuWeak': result = actionStuWeak_(params); break;
      case 'stuClear': result = actionStuClear_(params); break;
      case 'reviewReport': result = actionReviewReport_(params); break;
      case 'homeBadges': result = actionHomeBadges_(params); break;
      case 'updateExamTitle': result = actionUpdateExamTitle_(params); break;
      case 'addHomework': result = actionAddHomework_(params); break;
      case 'homeworkDone': result = actionStuHomeworkDone_(params); break;
      case 'homeworkSeen': result = actionStuHomeworkSeen_(params); break;
      case 'setFeedback': result = actionSetFeedback_(params); break;
      case 'listHomework': result = actionListHomework_(params); break;
      case 'purgeHomework': result = actionPurgeHomework_(params); break;
      case 'duplicateExam': result = actionDuplicateExam_(params); break;
      case 'nudgeMissing': result = actionNudgeMissing_(params); break;
      case 'listTrash': result = actionListTrash_(params); break;
      case 'restoreTrash': result = actionRestoreTrash_(params); break;
      case 'bankUnitMap': result = actionBankUnitMap_(params); break;
      case 'suggestName': result = actionSuggestName_(params); break;
      case 'setStuOptions': result = actionSetStuOptions_(params); break;
      case 'statsOverview': result = actionStatsOverview_(params); break;
      case 'statsExam': result = actionStatsExam_(params); break;
      case 'listStudents': result = actionListStudents_(params); break;
      default: result = { ok: false, error: 'unknown action' };
    }
    // 쓰기가 끝난 뒤에도 한 번 더 비운다: 시작할 때만 비우면, 쓰는 도중에 들어온 목록 요청이 옛 값을 새 버전 이름으로 10분 동안 저장해 둬서 방금 고친 값이 되돌아간 것처럼 보였다
    if (!/^(list|get|stu(Status|Home|Weak|Wrong|Login|PushInfo)|weakReport|reviewReport|noticeRoster|bankUnitMap|stats|retryLog|retryRounds|teacherPushInfo|suggestName|homeBadges|login)/.test(String(action))) bustCache_();
    return json_(result);
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function actionLogin_(p) {
  if (pwLocked_()) return { ok: false, locked: true, error: '비밀번호를 너무 많이 틀려서 10분 동안 막혔어요. 잠시 뒤에 다시 해 주세요.' };
  return { ok: checkPassword_(p.password) };
}

function actionChangePassword_(p) {
  if (!checkPassword_(p.oldPassword)) return { ok: false, error: '기존 비밀번호가 틀렸어요.' };
  PropertiesService.getScriptProperties().setProperty('TEACHER_PASSWORD', p.newPassword);
  return { ok: true };
}

// 시험지 복사: 정답·문항·PDF는 그대로 두고 새 시험(제목 + ' (복사)')으로 만든다. 제출 기록은 따라오지 않는다.
function actionDuplicateExam_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sheet = ss.getSheetByName(SHEET_EXAMS), found = findExamRow_(sheet, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const row = found.row.slice(), newId = 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  row[0] = newId; row[1] = cleanText_(p.title, 120) || (String(row[1]) + ' (복사)'); row[3] = new Date().toISOString();
  { const rc2 = safeJson_(row[8], null); if (rc2 && rc2.aliases) { delete rc2.aliases; row[8] = JSON.stringify(rc2); } }      // 예전 QR 이어붙임은 원본에만 남긴다
  sheet.appendRow(row);
  return { ok: true, id: newId, title: String(row[1]) };
}
// 미제출 학생에게 독촉 푸시: ids 를 주면 그 예약만, 없으면 기한이 지난 미제출 전부
function actionNudgeMissing_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = assignSheet_(), last = sh.getLastRow();
  if (last < 2) return { ok: true, sent: 0, targets: 0 };
  const want = (p.ids && p.ids.length) ? {} : null; (p.ids || []).forEach(function (i) { want[String(i)] = 1; });
  let sent = 0, targets = 0;
  sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
    if (want ? !want[String(r[0])] : String(r[5]) !== 'missed') return;
    if (String(r[5]) === 'done' || String(r[5]) === 'late') return;
    targets++;
    try { if (pushToStudent_(String(r[2]), '📌 아직 제출하지 않은 시험이 있어요', examTitleOf_(ss, r[1]) + ' · 지금 바로 제출해 주세요')) sent++; } catch (e) {}
  });
  return { ok: true, sent: sent, targets: targets };
}
// 같은 시험지를 다시 올려 등록할 때 (replaceId): 새 시험 번호를 만들지 않고 기존 시험지 줄을 그대로 쓴다. QR·제출 기록·단원 연결은 그대로, PDF·정답·문항 글만 새로 바뀐다. 예전 PDF는 휴지통으로 간다
// 시험지를 다시 올리기 전에 문항별 단원·소단원을 적어 두고(다른 컴퓨터에서도 불러올 수 있게 서버에 보관), 다시 등록 화면에서 불러온다
function actionSaveRedoUnits_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || ''); if (!id) return { ok: false, error: '시험 번호가 없어요.' };
  let txt = JSON.stringify(p.units || {});
  if (txt.length > 8500) return { ok: false, error: '기록이 너무 커요.' };
  PropertiesService.getScriptProperties().setProperty('redo_' + id, txt);
  return { ok: true };
}
// 정답 점검의 「확인함」「수정함」 표시를 서버에 보관해서 다른 컴퓨터에서도 보이게 한다 (시험지마다 작은 속성 하나: "확인한 날|수정한 날")
function actionMarkExam_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || ''); if (!id) return { ok: false, error: '시험 번호가 없어요.' };
  const sp = PropertiesService.getScriptProperties(), key = 'acm_' + id, cur = String(sp.getProperty(key) || '|').split('|');
  let okD = cur[0] || '', doneD = cur[1] || '';
  if (p.ok !== undefined) okD = String(p.ok || '').slice(0, 10);
  if (p.done !== undefined) doneD = String(p.done || '').slice(0, 10);
  if (!okD && !doneD) sp.deleteProperty(key); else sp.setProperty(key, okD + '|' + doneD);
  return { ok: true };
}
function actionGetExamMarks_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const all = PropertiesService.getScriptProperties().getProperties(), marks = {};
  Object.keys(all).forEach(function (k) { if (k.indexOf('acm_') !== 0) return; const v = String(all[k]).split('|'); marks[k.slice(4)] = { ok: v[0] || '', done: v[1] || '' }; });
  return { ok: true, marks: marks };
}
function actionGetRedoUnits_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const v = PropertiesService.getScriptProperties().getProperty('redo_' + String(p.id || ''));
  return { ok: true, units: v ? safeJson_(v, null) : null };
}
// 문제·답안 영역 좌표를 시험지마다 서버(시트 13번째 칸)에 보관한다 → 다른 컴퓨터에서 열어도 고른 영역이 그대로 보이고 이어서 고칠 수 있다
// 형식: { q: { 번호: {rect, extra} }, a: { 번호: [ {page, rect} ... ] } }
function actionGetExamRegions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const exams = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS), found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '시험지를 찾지 못했어요.' };
  return { ok: true, regions: safeJson_(String(found.row[12] || ''), { q: {}, a: {} }) };
}
function actionSaveExamRegions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.kind !== 'q' && p.kind !== 'a') return { ok: false, error: '종류가 잘못됐어요.' };
  const n = parseInt(p.n, 10); if (!(n > 0 && n < 200)) return { ok: false, error: '문항 번호가 잘못됐어요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const found = findExamRow_(exams, p.id);
    if (!found) return { ok: false, error: '시험지를 찾지 못했어요.' };
    const cur = safeJson_(String(found.row[12] || ''), null) || {};
    cur.q = cur.q || {}; cur.a = cur.a || {};
    if (p.value === null || p.value === undefined) delete cur[p.kind][n]; else cur[p.kind][n] = p.value;
    const txt = JSON.stringify(cur);
    if (txt.length > 45000) return { ok: false, error: '영역 정보가 너무 커요.' };
    exams.getRange(found.rowIndex, 13).setValue(txt);
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function replaceExamFromRegistration_(p) {
  if (!p.pdfBase64) return { ok: false, error: '새 PDF가 없어요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(exams, p.replaceId);
  if (!found) return { ok: false, error: '다시 등록할 시험지를 찾지 못했어요.' };
  const id = String(found.row[0]), old = examAnswers_(found.row), next = (p.answers || []).map(normAns_);
  let hasSub = false;
  const sc = ss.getSheetByName(SHEET_SCORES), last = sc.getLastRow();
  if (last >= 2) { const ids = sc.getRange(2, 1, last - 1, 1).getValues(); for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === id) { hasSub = true; break; } }
  if (hasSub && next.length !== old.length) return { ok: false, error: '이 시험지에는 제출 기록이 있어서 문항 수(' + old.length + '개)가 다른 PDF로는 바꿀 수 없어요. 새 시험지로 등록해 주세요.' };
  const bytes = Utilities.base64Decode(p.pdfBase64);
  const file = getOrCreateFolder_().createFile(Utilities.newBlob(bytes, 'application/pdf', (p.filename || String(found.row[1] || 'exam')) + '.pdf'));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const url = 'https://drive.google.com/uc?export=download&id=' + file.getId(), oldPdf = String(found.row[4] || '');
  exams.getRange(found.rowIndex, 5, 1, 2).setValues([[file.getId(), url]]);
  if (p.essayNums !== undefined) exams.getRange(found.rowIndex, 11).setValue(essayCell_(p.essayNums));
  if (p.questionTexts) exams.getRange(found.rowIndex, 10).setValue(JSON.stringify(p.questionTexts));
  if (oldPdf) { try { DriveApp.getFileById(oldPdf).setTrashed(true); } catch (e) {} }
  if (next.length === old.length) {
    if (next.join(',') !== old.join(',')) { const r = actionUpdateExamAnswers_({ password: p.password, id: id, answers: next }); if (!r.ok) return r; }
  } else exams.getRange(found.rowIndex, 3).setValue(next.join(','));
  bustCache_();
  return { ok: true, id: id, pdfUrl: url, replaced: true };
}
function actionCreateExam_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.replaceId) return replaceExamFromRegistration_(p);
  // 같은 번호(id)로 이미 등록돼 있으면 다시 만들지 않고 그 결과를 돌려준다 — 인터넷이 끊겨 응답을 못 받고 다시 보낸 경우에 시험지가 두 개 생기지 않게
  try { const f0 = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS), l0 = f0.getLastRow(); if (p.id && l0 >= 2) { const ids0 = f0.getRange(2, 1, l0 - 1, 1).getValues(); for (let q = 0; q < ids0.length; q++) if (String(ids0[q][0]) === String(p.id)) { const row0 = f0.getRange(q + 2, 1, 1, 6).getValues()[0]; return { ok: true, id: p.id, pdfUrl: String(row0[5] || ''), relinkedOldQr: 0, already: true }; } } } catch (e) {}
  let fileId = '', pdfUrl = '';
  if (p.pdfBase64) {
    const folder = getOrCreateFolder_();
    const bytes = Utilities.base64Decode(p.pdfBase64);
    const blob = Utilities.newBlob(bytes, 'application/pdf', (p.filename || 'exam') + '.pdf');
    const file = folder.createFile(blob);
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    fileId = file.getId();
    pdfUrl = 'https://drive.google.com/uc?export=download&id=' + fileId;
  }
  const answersCell = (p.answers || []).map(normAns_).join(',');

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_EXAMS);
  sheet.appendRow([p.id, p.title, answersCell, new Date().toISOString(), fileId, pdfUrl, '',
    p.sourceQuestionIds ? JSON.stringify(p.sourceQuestionIds) : '',
    p.composeRecipe ? JSON.stringify(p.composeRecipe) : '',
    p.questionTexts ? JSON.stringify(p.questionTexts) : '',
    essayCell_(p.essayNums)]);
  const relinked = linkDeletedExamIds_(ss, sheet, p.id, p.title);
  return { ok: true, id: p.id, pdfUrl: pdfUrl, relinkedOldQr: relinked };
}

// 서술형으로 표시한 문항 번호 → 시트 칸 값 (표시를 안 했으면 빈 칸, 표시했는데 하나도 없으면 0)
function essayCell_(v) {
  if (v === undefined || v === null || v === '') return '';
  const a = (Array.isArray(v) ? v : String(v).split(',')).map(Number).filter(function (n) { return n > 0 && n < 200; });
  return a.length ? a.sort(function (x, y) { return x - y; }).join(',') : '0';
}
// 시험의 정답 배열 (주관식 문항은 '-'로 표시되어 있고, 자동 채점에서 빠진다)
// 시트 칸에 남은 값이 JSON이 아니어도(예전 버전 흔적 등) 죽지 않고 안전하게 읽는다
function safeJson_(v, fallback) {
  if (!v) return fallback;
  try { return JSON.parse(v); } catch (e) { return fallback; }
}

function examAnswers_(row) {
  return String(row[2]).split(',').filter(String);
}
function isSubjective_(a) { return String(a) === '-'; }
// 정답 문자열을 정리한다: "3,5"·"③⑤"·"53" → "35" (1~9 숫자만, 중복 제거, 오름차순). 주관식은 '-' 그대로.
// 정답이 여러 개인 문항(예: 3번과 5번을 모두 골라야 정답)은 이렇게 숫자를 이어붙인 "35"로 저장한다.
function normAns_(a) {
  let s = String(a === undefined || a === null ? '' : a).trim();
  if (s === '-') return '-';
  s = s.replace(/[①-⑨]/g, function (c) { return String(c.charCodeAt(0) - 0x2460 + 1); });
  // "1/2" = 1번 또는 2번 중 하나만 맞아도 정답(OR)
  const seenP = {}, uniq = [];
  s.split('/').forEach(function (part) {
    const ds = part.match(/[1-9]/g) || [];
    const seen = {}, out = [];
    ds.forEach(function (d) { if (!seen[d]) { seen[d] = 1; out.push(d); } });
    const x = out.sort().join('');
    if (x && !seenP[x]) { seenP[x] = 1; uniq.push(x); }
  });
  return uniq.sort().join('/');
}
// 학생 답이 정답과 맞는지 (정답이 "1/2"면 둘 중 하나만 같아도 맞음)
function ansMatches_(student, correct) {
  const c = normAns_(correct);
  if (student === undefined || student === '' || !c || c === '-') return false;
  return c.split('/').indexOf(normAns_(student)) >= 0;
}
// 학년·구분·학교 글자 정리 (앞뒤 공백 제거, 너무 길면 자름). 구분은 "기출" 아니면 모두 "일반".
function cleanText_(v, max) { return String(v === undefined || v === null ? '' : v).trim().slice(0, max || 120); }
// 출제년도: 숫자 4자리(2000~2099)만 받는다. 아니면 빈 값
function normYear_(v) { const m = String(v === undefined || v === null ? '' : v).match(/20\d\d/); return m ? m[0] : ''; }
function numOrBlank_(v) { const n = parseInt(v, 10); return n > 0 ? n : ''; }
function normKind_(v) { v = String(v || ''); return v.indexOf('교재') >= 0 ? '교재' : (v.indexOf('기출') >= 0 ? '기출' : '일반'); }

// 정답이 2개 이상인(복수정답) 문항 번호 (1부터)
function multiNumbers_(answers) {
  const out = [];
  answers.forEach(function (a, i) { if (!isSubjective_(a) && String(a).length > 1) out.push(i + 1); });
  return out;
}
// 객관식 정답 비율을 100점 만점으로 환산 (예: 25문항 중 22개 → 88점). 객관식이 없으면 0
function score100_(score, total) { return total > 0 ? Math.round(score / total * 100) : 0; }

function subjectiveNumbers_(answers) {
  const out = [];
  answers.forEach(function (a, i) { if (isSubjective_(a)) out.push(i + 1); });
  return out;
}

// 삭제한 시험지의 (이름, 시험 번호)를 기억해 두었다가, 같은 이름으로 다시 올리면 예전 QR이 새 시험지로 열리게 한다
const DELEXAM_HEADERS_ = ['title', 'oldId', 'at'];
function titleKey_(t) { return String(t === undefined || t === null ? '' : t).replace(/\s+/g, '').toLowerCase(); }
function rememberDeletedExams_(ss, rows) {      // rows: 지워지는 Exams 행들
  try {
    const out = [], now = new Date().toISOString();
    rows.forEach(function (r) {
      const ids = [String(r[0])].concat(String(r[11] || '').split(',').filter(String));      // 자기 번호 + 이미 이어받은 예전 번호 (두 번 지워도 이어진다)
      ids.forEach(function (id) { out.push([String(r[1]), id, now]); });
    });
    if (!out.length) return;
    const sh = ensureSheet_(ss, 'DeletedExams', DELEXAM_HEADERS_);
    sh.getRange(sh.getLastRow() + 1, 1, out.length, 3).setValues(out);
  } catch (e) {}
}
function linkDeletedExamIds_(ss, examsSheet, newId, title) {
  try {
    const sh = ss.getSheetByName('DeletedExams'); if (!sh || sh.getLastRow() < 2) return 0;
    const key = titleKey_(title); if (!key) return 0;
    const live = {}; const last = examsSheet.getLastRow();
    examsSheet.getRange(2, 1, Math.max(0, last - 1), 1).getValues().forEach(function (r) { live[String(r[0])] = 1; });
    const ids = [];
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      if (titleKey_(r[0]) === key && !live[String(r[1])] && ids.indexOf(String(r[1])) < 0) ids.push(String(r[1]));
    });
    if (!ids.length) return 0;
    for (let i = last; i >= 2; i--) {      // 방금 추가한 줄은 맨 아래쪽에 있다
      if (String(examsSheet.getRange(i, 1).getValue()) === String(newId)) { examsSheet.getRange(i, 12).setValue(ids.join(',')); return ids.length; }
      if (last - i > 30) break;
    }
  } catch (e) {}
  return 0;
}
// 시험 번호 → 제목 (삭제 후 다시 등록해 이어 준 예전 번호도 새 시험지 제목으로)
function fillTitleOf_(ss, titleOf) {
  ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues().slice(1).forEach(function (r) {
    titleOf[String(r[0])] = String(r[1]);
    const t = String(r[8] || ''); if (t.indexOf('"aliases"') < 0) return;
    const rc = safeJson_(t, null); if (rc && rc.aliases) rc.aliases.forEach(function (al) { if (!titleOf[String(al)]) titleOf[String(al)] = String(r[1]); });
  });
}
function findExamRow_(sheet, examId) {
  // 시험지가 수백 개로 늘어도 빠르도록: 먼저 ID 열만 읽어 줄을 찾고, 그 한 줄만 전체를 읽는다 (예전에는 매번 시트 전체를 읽었다)
  const last = sheet.getLastRow(), lc = sheet.getLastColumn();
  if (last < 2) return null;
  const want = String(examId), ids = sheet.getRange(2, 1, last - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0]) === want) return { rowIndex: i + 2, row: sheet.getRange(i + 2, 1, 1, lc).getValues()[0] };
  }
  // 삭제하고 다시 등록한 시험지: 예전 QR(예전 시험 번호)이 새 시험지로 이어지게 한다 (recipe 의 aliases)
  if (lc >= 9) {
    const rec = sheet.getRange(2, 9, last - 1, 1).getValues();
    for (let i = 0; i < rec.length; i++) {
      const t = String(rec[i][0] || ''); if (t.indexOf('"aliases"') < 0) continue;
      const rc = safeJson_(t, null);
      if (rc && (rc.aliases || []).map(String).indexOf(want) >= 0) return { rowIndex: i + 2, row: sheet.getRange(i + 2, 1, 1, lc).getValues()[0] };
    }
  }
  if (lc >= 12) {      // 삭제 후 같은 이름으로 다시 올릴 때 자동으로 이어 둔 예전 시험 번호
    const al = sheet.getRange(2, 12, last - 1, 1).getValues();
    for (let i = 0; i < al.length; i++) {
      const t = String(al[i][0] || ''); if (!t) continue;
      if (t.split(',').indexOf(want) >= 0) return { rowIndex: i + 2, row: sheet.getRange(i + 2, 1, 1, lc).getValues()[0] };
    }
  }
  return null;
}

const CACHE_KEYS_ = ['c_listExams', 'c_weak_count'];
function bustCache_() { try { const c = CacheService.getScriptCache(); c.removeAll(CACHE_KEYS_); c.put('dver', String(Date.now()) + Math.floor(Math.random() * 1000), 21600); } catch (e) {} }
// 데이터가 바뀔 때마다 번호가 바뀌는 버전. 이 번호를 키에 넣어 두면, 쓰기가 있는 순간 옛 캐시는 저절로 안 쓰인다
function dataVer_() { try { const c = CacheService.getScriptCache(); let v = c.get('dver'); if (!v) { v = String(Date.now()); c.put('dver', v, 21600); } return v; } catch (e) { return '0'; } }
// 100KB 가 넘는 결과는 조각으로 나눠 저장한다
function bigPut_(key, obj, ttl) {
  try {
    const t = JSON.stringify(obj), size = 90000, n = Math.ceil(t.length / size); if (n > 40) return;
    const c = CacheService.getScriptCache(), m = {}; m[key + '#n'] = String(n);
    for (let i = 0; i < n; i++) m[key + '#' + i] = t.substr(i * size, size);
    c.putAll(m, ttl);
  } catch (e) {}
}
function bigGet_(key) {
  try {
    const c = CacheService.getScriptCache(), n = Number(c.get(key + '#n') || 0); if (!n) return null;
    const ks = []; for (let i = 0; i < n; i++) ks.push(key + '#' + i);
    const m = c.getAll(ks); let t = ''; for (let i = 0; i < n; i++) { const part = m[key + '#' + i]; if (part === undefined || part === null) return null; t += part; }
    return JSON.parse(t);
  } catch (e) { return null; }
}
function cachePut_(k, obj, ttl) { try { const t = JSON.stringify(obj); if (t.length < 90000) CacheService.getScriptCache().put(k, t, ttl); } catch (e) {} }
function cacheGet_(k) { try { const t = CacheService.getScriptCache().get(k); return t ? JSON.parse(t) : null; } catch (e) { return null; } }
function actionListExams_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const hit = cacheGet_('c_listExams'); if (hit) return hit;
  const out = listExamsBuild_(); cachePut_('c_listExams', out, 120); return out;
}
function listExamsBuild_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const examsData = ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues();
  const scoresSheet = ss.getSheetByName(SHEET_SCORES), sLast = scoresSheet.getLastRow();

  const countByExam = {};      // 제출 수만 필요해서 시험 ID 열만 읽는다 (답안 열까지 전부 읽으면 기록이 쌓일수록 느려져요)
  if (sLast >= 2) scoresSheet.getRange(2, 1, sLast - 1, 1).getValues().forEach(function (r) {
    const eid = String(r[0]); countByExam[eid] = (countByExam[eid] || 0) + 1;
  });

  const exams = [];
  for (let i = 1; i < examsData.length; i++) {
    const row = examsData[i];
    const ans = examAnswers_(row);
    const rc = row[8] ? safeJson_(row[8], null) : null;      // 조합 기록(JSON)은 한 번만 해석한다
    exams.push({
      id: row[0], title: row[1],
      answerCount: ans.length,
      subjectiveCount: subjectiveNumbers_(ans).length,
      createdAt: row[3], pdfUrl: row[5],
      hasRecipe: !!row[8] && !(rc && rc.book),
      bookTitle: (rc && rc.bookTitle) || '',
      recipeLabel: (rc && rc.book && rc.label) || '',      // 교재 합본 등록 시 단원 이름+태그 (교재 이름이 달라도 같은 단원을 알아보려고)
      ansSig: String(row[2] || ''),
      essay: (row[10] === '' || row[10] === undefined) ? null : String(row[10]).split(',').map(Number).filter(function (n) { return n > 0; }),
      submissionCount: countByExam[String(row[0])] || 0,
    });
  }
  exams.reverse();  // 최신 순
  return { ok: true, exams: exams };
}

function actionGetExamPublic_(p) {
  // 학생용: 정답은 절대 내려주지 않고, 문항 수만 알려준다.
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const answers = examAnswers_(found.row);
  const rc = safeJson_(found.row[8], null);
  return { ok: true, title: found.row[1], answerCount: answers.length, subjective: subjectiveNumbers_(answers), multi: multiNumbers_(answers), book: (rc && rc.book) ? String(rc.book) : '', nums: (rc && rc.nums && rc.nums.length === answers.length) ? rc.nums : undefined };
}

// 교재 한 권(여러 단원 시험)의 단원 목록: 학생이 한 화면에서 여러 단원을 골라 한꺼번에 채점할 수 있게 한다. 정답은 내려주지 않는다.
function actionGetBookPublic_(p) {
  const data = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS).getDataRange().getValues();
  const exams = []; let bookTitle = '';
  for (let i = 1; i < data.length; i++) {
    const rc = safeJson_(data[i][8], null);
    if (!rc || !rc.book) continue;
    if (String(rc.book) !== String(p.book) && (rc.books || []).map(String).indexOf(String(p.book)) < 0) continue;      // 같은 단원 시험을 다른 교재 파일에서 다시 쓴 경우(books)도 그 교재 QR에서 보인다
    bookTitle = rc.bookTitle || bookTitle;
    exams.push({ id: data[i][0], title: data[i][1], label: rc.label || data[i][1], unit: rc.unit || '', unitName: rc.unitName || '', tag: rc.tag || '', order: Number(rc.order) || i, count: examAnswers_(data[i]).length });
  }
  if (!exams.length) return { ok: false, error: '이 교재의 단원 정보를 찾지 못했어요.' };
  exams.sort(function (a, b) { return a.order - b.order; });
  return { ok: true, bookTitle: bookTitle, exams: exams };
}

function actionGetExamDetail_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };

  const scoresData = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  const submissions = [];
  for (let i = 1; i < scoresData.length; i++) {
    if (String(scoresData[i][0]) === String(p.id)) {
      submissions.push({
        studentName: scoresData[i][1], answers: scoresData[i][2],
        score: scoresData[i][3], total: scoresData[i][4], submittedAt: scoresData[i][5],
        score100: (scoresData[i][6] === '' || scoresData[i][6] === undefined) ? (Number(scoresData[i][4]) ? Math.round(Number(scoresData[i][3]) / Number(scoresData[i][4]) * 100) : 0) : Number(scoresData[i][6]),
      });
    }
  }
  submissions.reverse();

  return {
    ok: true, id: found.row[0], title: found.row[1],
    answers: examAnswers_(found.row),
    createdAt: found.row[3], pdfUrl: found.row[5], explUrl: found.row[6] || '',
    sourceQuestionIds: safeJson_(found.row[7], []),
    composeRecipe: safeJson_(found.row[8], null),
    questionTexts: safeJson_(found.row[9], []),
    submissions: submissions,
  };
}

// (옛 형식 · 쓰지 않음) 같은 이름의 함수가 아래에 또 있어서 이 함수는 불리지 않았다 → 이름을 바꿔 둔다. 실제 retryCheck는 아래 「오답노트 QR」 쪽 함수.
function actionRetryCheckOld_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const correct = examAnswers_(found.row), results = [];
  for (let i = 0; i < correct.length; i++) {
    const a = (p.answers || [])[i];
    if (a === undefined || a === null || String(a).trim() === '' || isSubjective_(correct[i])) { results.push(''); continue; }
    results.push(ansMatches_(normAns_(a), correct[i]) ? 'ok' : 'x');
  }
  return { ok: true, results: results };
}

// 제출 직후 학생 화면에 결과가 먼저 뜨도록, 알림·메일·반복오답 분석은 따로 부른다 (방금 저장된 그 학생의 마지막 점수 기록을 읽는다)
function actionAfterSubmit_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(), nm = String(p.studentName || '이름없음');
  for (let i = sd.length - 1; i >= 1; i--) {
    if (String(sd[i][0]) !== String(p.id) || String(sd[i][1]) !== nm) continue;
    if (Date.now() - new Date(sd[i][5]).getTime() > 10 * 60 * 1000) break;      // 10분 넘은 기록이면 알림을 다시 보내지 않는다
    afterSubmit_(ss, found, p, Number(sd[i][3]), Number(sd[i][4]), Number(sd[i][6]));
    return { ok: true };
  }
  return { ok: false, error: '방금 제출한 기록을 찾지 못했어요.' };
}

// 학생 제출은 앱이 같은 제출 번호(sid)로 다시 보낼 수 있다(서버가 바쁘거나 응답이 끊겼을 때).
// 같은 sid는 한 번만 저장하고, 두 번째부터는 처음 결과를 그대로 돌려준다 → 기록이 두 번 생기지 않는다.
function submitOnce_(p, fn) {
  const sid = String(p.sid || '').replace(/[^\w-]/g, '').slice(0, 40);
  if (!sid) return fn(p);
  const c = CacheService.getScriptCache(), k = 'sid_' + sid;
  let hit = c.get(k);
  if (hit === 'busy') {      // 앞 요청이 아직 처리 중 → 끝날 때까지 잠깐 기다렸다가 그 결과를 돌려준다
    for (let i = 0; i < 25 && hit === 'busy'; i++) { Utilities.sleep(1000); hit = c.get(k); }
    if (hit === 'busy') return { ok: false, error: '서버가 바빠서 아직 채점 중이에요. 잠시 뒤에 다시 눌러 주세요. (입력한 답은 화면에 그대로 있어요)' };
  }
  if (hit) { try { return JSON.parse(hit); } catch (e) {} }
  try { c.put(k, 'busy', 120); } catch (e) {}
  let r;
  try { r = fn(p); }
  catch (e) { try { c.remove(k); } catch (x) {} throw e; }
  try { if (r && r.ok) c.put(k, JSON.stringify(r), 3600); else c.remove(k); } catch (e) { try { c.remove(k); } catch (x) {} }
  return r;
}
function actionSubmitAnswer_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };

  const correctAnswers = examAnswers_(found.row);
  // 학생이 「안 푸는 문항」으로 뺀 번호는 답 대신 '~'로 온다 → 채점·문항 수에서 뺀다
  const studentAnswers = (p.answers || []).map(function (a) { return String(a === undefined || a === null ? '' : a).trim() === '~' ? '~' : normAns_(a); });   // 복수정답은 "35"처럼 정리해서 비교
  const g = gradeAnswers_(correctAnswers, studentAnswers), score = g.score, objective = g.objective, skipped = g.skipped, results = g.results;

  // 100점 만점 환산 (객관식만 채점, 주관식은 합산하지 않음)
  const score100 = objective ? Math.round(score / objective * 100) : 0;

  const scoresSheet = ss.getSheetByName(SHEET_SCORES);
  let submittedAt = new Date().toISOString();
  let oor = oorClean_(p.outOfRange, studentAnswers);      // 「시험 범위가 아니라서」 뺀 문항 (나중에 풀 문항과 구분, 12열)
  // 같은 학생이 같은 시험에 「나중에 풀기」로 비워 둔 문항이 남은 기록이 있으면(「이어서 입력」을 거치지 않고 새로 제출해도) 새 기록을 만들지 않고 그 기록에 합친다.
  // 이미 낸 답은 그대로 두고(바꿀 수 없다), 비워 둔 문항만 이번 답으로 채운다.
  let mergedInto = false, lastScore = score, lastObjective = objective, lastScore100 = score100, lastResults = results, lastAnswers = studentAnswers, lastSkipped = skipped;
  // 학생 제출은 선생님의 다른 저장 작업(문제은행 저장 등)이 잠금을 오래 쥐고 있어도 멈추면 안 된다 → 잠금은 4초만 기다리고, 못 잡으면 합치지 않고 그냥 새 기록으로 저장한다
  const lock0 = LockService.getScriptLock(); let got0 = false; try { got0 = lock0.tryLock(4000); } catch (e) {}
  try {
    const eid0 = String(found.row[0]), nm1 = String(p.studentName || '이름없음').trim(), lastRow0 = scoresSheet.getLastRow();
    if (got0 && lastRow0 >= 2) {
      const d0 = scoresSheet.getRange(2, 1, lastRow0 - 1, 12).getValues();
      for (let i = d0.length - 1; i >= 0; i--) {
        if (String(d0[i][0]) !== eid0 || String(d0[i][1]).trim() !== nm1) continue;
        const t0 = new Date(d0[i][5]).getTime();
        if (isFinite(t0) && Date.now() - t0 <= EDIT_WINDOW_MS_ && pendingOf_(d0[i]) > 0) {
          const oldA = String(d0[i][2]).split(',').map(function (a) { return String(a).trim(); });
          let oorOld0 = []; try { oorOld0 = d0[i][11] ? (JSON.parse(String(d0[i][11])) || []) : []; } catch (e) {}
          const mer = []; let filled = 0;
          for (let k = 0; k < correctAnswers.length; k++) {
            const o = oldA[k] === undefined ? '' : oldA[k];
            if (o !== '' && o !== '~') mer.push(o);
            else if (oorOld0.indexOf(k + 1) >= 0) mer.push('~');
            else { const nv = studentAnswers[k] === undefined ? '~' : studentAnswers[k]; if (nv !== '~' && nv !== '') filled++; mer.push(nv === '' ? '~' : nv); }
          }
          if (filled > 0) {
            const g2 = gradeAnswers_(correctAnswers, mer), s100 = g2.objective ? Math.round(g2.score / g2.objective * 100) : 0;
            const oorAll0 = oorClean_(oorOld0.concat(Array.isArray(p.outOfRange) ? p.outOfRange : []), mer);
            scoresSheet.getRange(i + 2, 12).setValue(oorAll0.length ? JSON.stringify(oorAll0) : '');
            scoresSheet.getRange(i + 2, 3).setValue(mer.join(','));
            scoresSheet.getRange(i + 2, 4, 1, 2).setValues([[g2.score, g2.objective]]);
            scoresSheet.getRange(i + 2, 7).setValue(s100);
            mergedInto = true; submittedAt = (d0[i][5] instanceof Date) ? d0[i][5].toISOString() : String(d0[i][5]);
            oor = oorAll0; lastScore = g2.score; lastObjective = g2.objective; lastScore100 = s100; lastResults = g2.results; lastAnswers = mer; lastSkipped = g2.skipped;
          }
        }
        break;      // 가장 최근 기록 하나만 본다
      }
    }
    if (!mergedInto) {
      const rowVals = [String(found.row[0]), p.studentName || '이름없음', studentAnswers.join(','), score, objective, submittedAt, score100];
      if (oor.length) { rowVals.push('', '', '', '', JSON.stringify(oor)); }
      scoresSheet.appendRow(rowVals);
    }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} if (got0) lock0.releaseLock(); }
  if (p.defer) {      // 가장 빠른 알림: 제출을 받자마자 이름·점수만 먼저 보낸다 (자세한 분석은 뒤의 afterSubmit 에서)
    try {
      const nm0 = String(p.studentName || '이름없음');
      CacheService.getScriptCache().put('ep_' + String(found.row[0]) + '|' + nm0, '1', 300);
      pushToTeacher_((lastObjective > 0 && lastScore100 < 70 ? '📉 ' : '📝 ') + nm0 + ' 학생 ' + (mergedInto ? '이어서 제출' : '제출') + ' · ' + lastScore100 + '점' + (lastObjective > 0 && lastScore100 < 70 ? ' (70점 미만)' : ''), String(found.row[1]) + '\n' + lastScore + '/' + lastObjective, '?sub=' + encodeURIComponent(String(found.row[0])) + '&stu=' + encodeURIComponent(nm0));
    } catch (e) {}
  }
  if (!p.defer) { try { afterSubmit_(ss, found, p, lastScore, lastObjective, lastScore100); } catch (e) {} }      // 알림 때문에 제출이 실패하면 안 된다. defer면 학생에게 결과부터 보내고 알림은 따로(afterSubmit) 보낸다

  return {
    ok: true, score: lastScore, total: lastObjective, score100: lastScore100, subjective: subjectiveNumbers_(correctAnswers), skipped: lastSkipped.filter(function (n) { return oor.indexOf(n) < 0; }), outOfRange: oor,
    results: lastResults, studentAnswers: lastAnswers, submittedAt: submittedAt, shiftSuspect: shiftSuspect_(correctAnswers, lastAnswers), merged: mergedInto,
  };
}

// 나중에 풀기로 하고 아직 입력하지 않은 문항 수 ('~' 중 시험 범위 밖으로 뺀 것을 제외). 범위 밖/나중에 풀기 구분이 생기기 전(OOR_CUTOVER_)의 기록은 구분할 수 없어서 0으로 본다.
const OOR_CUTOVER_ = Date.parse('2026-11-19T05:00:00+09:00');
function pendingOf_(r) {
  try {
    if (!(new Date(r[5]).getTime() >= OOR_CUTOVER_)) return 0;
    const sk = String(r[2]).split(',').filter(function (a) { return String(a).trim() === '~'; }).length;
    const oo = r[11] ? (JSON.parse(String(r[11])) || []).length : 0;
    return Math.max(0, sk - oo);
  } catch (e) { return 0; }
}
// 학생이 「시험 범위가 아니라서」 뺀 문항 번호(1부터): 실제로 '~'(안 품)인 문항만 남긴다
function oorClean_(list, studentAnswers) {
  const out = []; (Array.isArray(list) ? list : []).forEach(function (n) { n = Number(n); if (n >= 1 && studentAnswers[n - 1] === '~' && out.indexOf(n) < 0) out.push(n); });
  return out.sort(function (a, b) { return a - b; });
}
// 답이 한 줄(몇 칸)씩 밀려 입력된 것 같은지: 학생 답을 몇 칸 옮겼을 때 정답과 훨씬 많이 맞으면 true (정답 자체는 알려 주지 않고 참/거짓만 쓴다)
function shiftSuspect_(correct, student) {
  const idx = []; for (let i = 0; i < correct.length; i++) if (!isSubjective_(correct[i]) && student[i] !== undefined && student[i] !== '~' && student[i] !== '') idx.push(i);
  if (idx.length < 8) return false;
  const hit = function (k) { let c = 0, n = 0; idx.forEach(function (i) { const j = i + k; if (j < 0 || j >= correct.length || isSubjective_(correct[j])) return; n++; if (ansMatches_(student[i], correct[j])) c++; }); return { c: c, n: n }; };
  const base = hit(0);
  for (let k = -3; k <= 3; k++) {
    if (!k) continue;
    const h = hit(k);
    if (h.n >= 8 && h.c >= h.n * 0.5 && h.c >= base.c + 4) return true;
  }
  return false;
}

// 채점: 주관식·안 푼 문항('~')은 빼고 객관식만 센다. results 는 문항별 'subj'·'skip'·'ok'·'x'
function gradeAnswers_(correctAnswers, studentAnswers) {
  let score = 0, objective = 0;
  const skipped = [], results = [];
  for (let i = 0; i < correctAnswers.length; i++) {
    if (isSubjective_(correctAnswers[i])) { results.push('subj'); continue; }
    if (studentAnswers[i] === '~' || studentAnswers[i] === undefined) { skipped.push(i + 1); results.push('skip'); continue; }
    objective++;
    if (ansMatches_(studentAnswers[i], correctAnswers[i])) { score++; results.push('ok'); } else results.push('x');
  }
  return { score: score, objective: objective, skipped: skipped, results: results };
}

// 학생이 제출한 답안을 나중에 고치거나(밀려 쓴 경우) 비워 둔 구간을 이어서 채울 때: 기록을 새로 만들지 않고 그 기록을 고친다.
// 제출했을 때 받은 시각(submittedAt)과 이름이 맞아야 한다. 비워 둔 문항을 채우는 것은 기간 제한이 없고, 이미 입력한 답을 고치는 것은 30분 안에 한 번만 된다. 정답은 알려 주지 않는다.
const EDIT_WINDOW_MS_ = 3 * 24 * 3600 * 1000;
// 학생이 마킹 실수 수정을 요청한다 (선생님 승인 전에는 고칠 수 없다)
function actionRequestFix_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const sheet = ss.getSheetByName(SHEET_SCORES), row = fixRow_(sheet, String(found.row[0]), p.studentName, p.submittedAt);
  if (!row) return { ok: false, error: '기록을 찾지 못했어요.' };
  if ((Number(sheet.getRange(row, 8).getValue()) || 0) >= 1) return { ok: false, error: '이미 한 번 고쳐서 더 고칠 수 없어요. 선생님께 말씀해 주세요.' };
  const already = !!sheet.getRange(row, 9).getValue();
  sheet.getRange(row, 9).setValue(Date.now());
  if (!already) { try { pushToTeacher_('🙋 ' + String(p.studentName || '학생') + ' 마킹 실수 수정 요청', String(found.row[1]) + '\n시험 기록 화면에서 승인해 주세요', '?sub=' + encodeURIComponent(String(found.row[0])) + '&stu=' + encodeURIComponent(String(p.studentName || '')), 'records.html'); } catch (e) {} }
  return { ok: true };
}
function actionGetFixStatus_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const sheet = ss.getSheetByName(SHEET_SCORES), row = fixRow_(sheet, String(found.row[0]), p.studentName, p.submittedAt);
  if (!row) return { ok: false, error: '기록을 찾지 못했어요.' };
  const m = sheet.getRange(row, 8, 1, 3).getValues()[0], ok = Number(m[2]) || 0;
  return { ok: true, edited: (Number(m[0]) || 0) >= 1, rejected: String(m[1]) === 'N', requested: !!m[1] && String(m[1]) !== 'N', approved: !!ok && Date.now() - ok <= 24 * 3600 * 1000 };
}
function actionApproveFix_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES), row = fixRow_(sheet, String(p.examId), p.studentName, p.submittedAt);
  if (!row) return { ok: false, error: '기록을 찾을 수 없어요.' };
  sheet.getRange(row, 10).setValue(p.approve === false ? '' : Date.now());
  if (p.approve === false) sheet.getRange(row, 9).setValue('N');      // 거절 표시 (학생 화면에 거절됐다고 알려 준다)
  return { ok: true };
}
// 시험 id·이름·제출 시각이 모두 맞는 기록의 행 번호 (제출 시각은 시트 값(Date)과 밀리초까지 비교)
function fixRow_(sheet, examId, name, submittedAt) {
  const last = sheet.getLastRow(); if (last < 2) return 0;
  const want = new Date(submittedAt).getTime(); if (!isFinite(want)) return 0;
  const d = sheet.getRange(2, 1, last - 1, 6).getValues(), nm = String(name || '').trim();
  for (let i = d.length - 1; i >= 0; i--) if (String(d[i][0]) === String(examId) && String(d[i][1]).trim() === nm && new Date(d[i][5]).getTime() === want) return i + 2;
  return 0;
}
function actionEditSubmission_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const correctAnswers = examAnswers_(found.row);
  const studentAnswers = (p.answers || []).map(function (a) { return String(a === undefined || a === null ? '' : a).trim() === '~' ? '~' : normAns_(a); });
  const want = new Date(p.submittedAt).getTime(); if (!isFinite(want)) return { ok: false, error: '고칠 기록을 찾지 못했어요.' };
  const lock = LockService.getScriptLock(); if (!lock.tryLock(10000)) return { ok: false, error: '서버가 바빠서 저장하지 못했어요. 잠시 뒤에 다시 눌러 주세요. (입력한 답은 화면에 그대로 있어요)' };
  try {
    const sheet = ss.getSheetByName(SHEET_SCORES), last = sheet.getLastRow();
    if (last < 2) return { ok: false, error: '고칠 기록을 찾지 못했어요.' };
    const data = sheet.getRange(2, 1, last - 1, 7).getValues();
    const eid = String(found.row[0]), nm = String(p.studentName || '').trim();
    let hit = -1;
    for (let i = data.length - 1; i >= 0; i--) {
      if (String(data[i][0]) !== eid || String(data[i][1]).trim() !== nm) continue;
      if (new Date(data[i][5]).getTime() === want) { hit = i; break; }
    }
    if (hit < 0) return { ok: false, error: '고칠 기록을 찾지 못했어요. (선생님이 기록을 지웠거나 이름이 달라요)' };
    // 이미 입력한 답을 바꾸는 것은 딱 한 번만 (결과를 보고 답을 바꿔 찍는 것을 막는다).
    //  · 답이 밀려 입력된 것으로 감지되면: 제출한 지 30분 안에 학생이 바로 고칠 수 있다.
    //  · 그 밖의 마킹 실수: 선생님이 승인(10열)해 준 뒤 24시간 안에만 고칠 수 있다.
    // 비워 둔('~') 문항을 채우는 것은 기간 제한 없이 된다. 9열=수정 요청 시각, 10열=승인 시각, 11열=고치기 전 점수
    const oldAns = String(data[hit][2]).split(','), nOld = oldAns.length;
    let changed = 0; for (let i = 0; i < nOld; i++) { const o0 = String(oldAns[i]).trim(), n0 = String(studentAnswers[i] === undefined ? '' : studentAnswers[i]).trim(); if (o0 !== '~' && o0 !== '' && o0 !== n0) changed++; }
    if (changed) {
      const meta = sheet.getRange(hit + 2, 8, 1, 4).getValues()[0], cnt = Number(meta[0]) || 0;
      if (cnt >= 1) return { ok: false, error: '답안은 한 번만 고칠 수 있어요. 선생님께 말씀해 주세요.' };
      const shifted = shiftSuspect_(correctAnswers, oldAns.map(function (a) { return String(a).trim(); }));
      if (shifted) {
        if (Date.now() - want > 30 * 60 * 1000) return { ok: false, error: '이미 입력한 답은 제출한 지 30분 안에만 고칠 수 있어요. 선생님께 말씀해 주세요.' };
      } else {
        const ok = Number(meta[2]) || 0;
        if (!ok) return { ok: false, error: '마킹을 잘못 눌렀다면 선생님께 수정 요청을 보내고, 승인을 받은 뒤에 고칠 수 있어요.' };
        if (Date.now() - ok > 24 * 3600 * 1000) return { ok: false, error: '승인받은 지 하루가 지났어요. 선생님께 다시 말씀해 주세요.' };
      }
      sheet.getRange(hit + 2, 8).setValue(cnt + 1);
      if (!meta[3]) sheet.getRange(hit + 2, 11).setValue(data[hit][6] === '' ? score100_(Number(data[hit][3]), Number(data[hit][4])) : Number(data[hit][6]));
    }
    const g = gradeAnswers_(correctAnswers, studentAnswers), score100 = g.objective ? Math.round(g.score / g.objective * 100) : 0;
    let oorOld = []; try { oorOld = JSON.parse(String(sheet.getRange(hit + 2, 12).getValue() || '[]')) || []; } catch (e) {}
    const oorAll = oorClean_(oorOld.concat(Array.isArray(p.outOfRange) ? p.outOfRange : []), studentAnswers);
    sheet.getRange(hit + 2, 12).setValue(oorAll.length ? JSON.stringify(oorAll) : '');
    sheet.getRange(hit + 2, 3).setValue(studentAnswers.join(','));
    sheet.getRange(hit + 2, 4, 1, 2).setValues([[g.score, g.objective]]);
    sheet.getRange(hit + 2, 7).setValue(score100);
    return { ok: true, score: g.score, total: g.objective, score100: score100, subjective: subjectiveNumbers_(correctAnswers), skipped: g.skipped.filter(function (n) { return oorAll.indexOf(n) < 0; }), outOfRange: oorAll, results: g.results, studentAnswers: studentAnswers, submittedAt: p.submittedAt, edited: true };
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
}


// ────────────── 문제은행 ──────────────
// 시트가 「4/5」「1/2」 같은 복수정답을 날짜로 바꿔 저장해 둔 값을 「4/5」 글자로 되돌려 읽는다
function ansCellStr_(v) {
  if (v instanceof Date) { try { return Utilities.formatDate(v, SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone(), 'M/d'); } catch (e) { return (v.getMonth() + 1) + '/' + v.getDate(); } }
  return String(v === undefined || v === null ? '' : v);
}
// 정답 칸(3열)을 글자 서식으로 바꿔 앞으로는 날짜로 변환되지 않게 하고, 이미 날짜가 된 칸은 「4/5」 글자로 고친다 (처음 한 번만)
function ensureAnswerTextFormat_(sh) {
  try {
    const pr = PropertiesService.getScriptProperties();
    if (pr.getProperty('ansTextFmt_v1')) return;
    sh.getRange(1, 3, sh.getMaxRows(), 1).setNumberFormat('@');
    [2, 4, 5, 13, 14, 15, 19].forEach(function (c) { try { sh.getRange(2, c, Math.max(1, sh.getMaxRows() - 1), 1).setNumberFormat('@'); } catch (e) {} });   // 단원·출처·학교·소단원도 날짜로 바뀌지 않게
    try { const ex = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS); if (ex) [2, 3].forEach(function (c) { ex.getRange(2, c, Math.max(1, ex.getMaxRows() - 1), 1).setNumberFormat('@'); }); } catch (e) {}
    const last = sh.getLastRow();
    if (last >= 2) {
      const rg = sh.getRange(2, 3, last - 1, 1), v = rg.getValues(); let ch = false;
      v.forEach(function (r) { if (r[0] instanceof Date) { r[0] = ansCellStr_(r[0]); ch = true; } });
      if (ch) rg.setValues(v);
    }
    pr.setProperty('ansTextFmt_v1', '1');
  } catch (e) {}
}
// 글자여야 하는 칸(단원·소단원·출처·학교·시험 이름·정답)이 시트에서 날짜로 바뀐 것이 있는지 훑어서 알려 준다 (읽기만 하고 바꾸지 않는다)
function actionAuditDates_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), out = [];
  const scan = function (sh, label, cols) {
    const last = sh.getLastRow(); if (last < 2) return;
    const hdr = sh.getRange(1, 1, 1, Math.max.apply(null, cols)).getValues()[0];
    cols.forEach(function (c) {
      sh.getRange(2, c, last - 1, 1).getValues().forEach(function (r, i) {
        if (r[0] instanceof Date) out.push({ sheet: label, row: i + 2, col: String(hdr[c - 1] || c), value: ansCellStr_(r[0]) });
      });
    });
  };
  try { scan(questionsSheet_(), '문제은행', [2, 3, 4, 13, 15, 19]); } catch (e) {}
  try { const ex = ss.getSheetByName(SHEET_EXAMS); if (ex) scan(ex, '시험지', [2, 3]); } catch (e) {}
  return { ok: true, count: out.length, samples: out.slice(0, 8) };
}
function questionsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ensureSheet_(ss, SHEET_QUESTIONS, ['id', 'unit', 'answer', 'source', 'textPreview', 'createdAt', 'fileId']);
  if (sh.getMaxColumns() < 20) sh.insertColumnsAfter(sh.getMaxColumns(), 20 - sh.getMaxColumns());   // 20열(year·num·head·sub·auto)까지 보장
  if (!sh.getRange(1, 16).getValue()) sh.getRange(1, 16).setValue('year');
  if (!sh.getRange(1, 17).getValue()) sh.getRange(1, 17).setValue('num');      // 원래 시험지에서의 문항 번호
  if (!sh.getRange(1, 18).getValue()) sh.getRange(1, 18).setValue('head');     // 연관 문제의 대표(첫) 문항 번호 (없으면 빈칸)
  if (!sh.getRange(1, 19).getValue()) sh.getRange(1, 19).setValue('sub');      // 소단원 이름 (없으면 빈칸 = 대단원 전체)
  if (!sh.getRange(1, 20).getValue()) sh.getRange(1, 20).setValue('auto');     // 소단원을 자동 추정으로 채웠으면 1 (사람이 고치면 빈칸)
  ensureAnswerTextFormat_(sh);
  return sh;
}

// 저장 속도: 파일마다 setSharing을 부르면 파일당 1~2초가 더 걸린다.
// 폴더 전체를 "링크가 있는 누구나 보기"로 한 번만 열어 두면 안에 만든 파일은 그 권한을 이어받으므로, 파일별 공유 설정을 건너뛴다.
// (첫 파일이 실제로 이어받았는지 확인해서, 아니면 예전처럼 파일마다 설정한다)
function makeBankFile_(folder, blob, state) {
  const file = folder.createFile(blob);
  if (state.inherit === undefined) {
    let ok = false;
    try { ok = file.getSharingAccess() === DriveApp.Access.ANYONE_WITH_LINK; } catch (e) {}
    state.inherit = ok;
  }
  if (!state.inherit) file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file;
}

// 한 번만 실행하세요: 위쪽 함수 선택 칸에서 authorizeFetch를 고르고 ▶ 실행 → "권한 검토"에서 허용.
// (그림을 드라이브에 빠르게 올리는 방식은 "외부 서비스에 연결" 권한이 있어야 쓸 수 있어요)
function authorizeFetch() {
  const r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  Logger.log('응답 코드: ' + r.getResponseCode() + ' (200이면 빠른 방식을 쓸 수 있어요. 403이면 아래 내용을 보내 주세요)\n' + r.getContentText().slice(0, 300));
}

// 그림 파일 여러 개를 드라이브에 동시에 올린다 (UrlFetchApp.fetchAll). 드라이브 API를 쓸 수 없거나 일부가 실패하면 그 파일만 예전 방식(DriveApp)으로 올린다.
function uploadBankFiles_(folder, jobs, state) {
  const ids = new Array(jobs.length);
  const cache = CacheService.getScriptCache();
  let restOk = !cache.get('noDriveRest');
  if (restOk && jobs.length) {
    try {
      const token = ScriptApp.getOAuthToken(), fid = folder.getId();
      const reqs = jobs.map(function (j) {
        const B = 'bnd' + Utilities.getUuid().replace(/-/g, '');
        const body = '--' + B + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ name: j.name, parents: [fid], mimeType: 'image/png' }) +
          '\r\n--' + B + '\r\nContent-Type: image/png\r\nContent-Transfer-Encoding: base64\r\n\r\n' + j.b64 + '\r\n--' + B + '--';
        return { url: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', method: 'post', contentType: 'multipart/related; boundary=' + B,
          payload: body, headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
      });
      const resps = UrlFetchApp.fetchAll(reqs);
      let denied = 0;
      state.rest = state.rest || { fast: 0, slow: 0, code: '', msg: '' };
      resps.forEach(function (r, k) {
        if (r.getResponseCode() === 200) { try { ids[k] = JSON.parse(r.getContentText()).id; state.rest.fast++; } catch (e) {} }
        else { state.rest.code = String(r.getResponseCode()); if (!state.rest.msg) state.rest.msg = r.getContentText().replace(/\s+/g, ' ').slice(0, 160); if (r.getResponseCode() === 401 || r.getResponseCode() === 403) denied++; }
      });
      if (denied === resps.length) cache.put('noDriveRest', '1', 600);      // 드라이브 API를 못 쓰는 설정이면 한동안 시도하지 않는다
      // 폴더 공유를 이어받았는지 한 번만 확인 (아니면 파일마다 공유 설정)
      const first = ids.filter(function (x) { return x; })[0];
      if (first && state.inherit === undefined) {
        let ok = false;
        try { ok = DriveApp.getFileById(first).getSharingAccess() === DriveApp.Access.ANYONE_WITH_LINK; } catch (e) {}
        state.inherit = ok;
      }
      if (first && !state.inherit) ids.forEach(function (id) { if (id) { try { DriveApp.getFileById(id).setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {} } });
    } catch (e) { state.rest = state.rest || { fast: 0, slow: 0, code: '', msg: '' }; state.rest.code = 'error'; state.rest.msg = String(e && e.message || e).slice(0, 160); /* 아래에서 실패한 것을 예전 방식으로 올린다 */ }
  }
  state.rest = state.rest || { fast: 0, slow: 0, code: '', msg: '' };
  if (!restOk && !state.rest.code) state.rest.code = 'skip';       // 최근에 막혀서 빠른 방식을 건너뛰었다
  jobs.forEach(function (j, k) {
    if (ids[k]) return;
    state.rest.slow++;
    const blob = Utilities.newBlob(Utilities.base64Decode(j.b64), 'image/png', j.name);
    ids[k] = makeBankFile_(folder, blob, state).getId();
  });
  return ids;
}

function actionSaveQuestions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const folder = getBankFolder_();
  try {
    if (folder.getSharingAccess() !== DriveApp.Access.ANYONE_WITH_LINK) folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {}
  const state = {};
  const sheet = questionsSheet_();
  const rows = [];
  const qs = p.questions || [];
  // 저장 속도: 문항 그림(과 해설 그림)을 한 번에 모아서 드라이브에 동시에 올린다 (하나씩 올리면 파일당 1~3초씩 걸린다)
  const jobs = [];
  qs.forEach(function (q, i) {
    jobs.push({ qi: i, kind: 'q', name: q.id + '.png', b64: q.imageBase64 });
    if (q.explBase64) jobs.push({ qi: i, kind: 'e', name: q.id + '_expl.png', b64: q.explBase64 });
  });
  const T0 = Date.now();
  const ids = uploadBankFiles_(folder, jobs, state);
  const msUp = Date.now() - T0;
  qs.forEach(function (q, i) {
    let fileId = '', explId = '';
    jobs.forEach(function (j, k) { if (j.qi === i) { if (j.kind === 'q') fileId = ids[k]; else explId = ids[k]; } });
    rows.push([q.id, q.unit, normAns_(q.answer), q.source || '', q.textPreview || '', new Date().toISOString(), fileId, explId, q.difficulty || '', (q.diffScore === undefined || q.diffScore === null) ? '' : q.diffScore,
      q.numRect ? JSON.stringify(q.numRect) : '', q.explNumRect ? JSON.stringify(q.explNumRect) : '',
      cleanText_(q.grade, 20), normKind_(q.kind), cleanText_(q.school, 80), normYear_(q.year), numOrBlank_(q.num), (Number(q.head) < 0 ? -1 : numOrBlank_(q.head)), cleanText_(q.sub, 80), q.auto ? (Number(q.auto) || 1) : '']);
  });
  let msLock = 0, msSheet = 0;
  if (rows.length) {
    // 연결이 끊겨 같은 요청을 다시 보낸 경우 같은 문항이 두 번 쌓이지 않게, 이미 있는 id는 건너뛴다
    try {
      const last = sheet.getLastRow();
      if (last > 1) {
        const have = {}; sheet.getRange(2, 1, last - 1, 1).getValues().forEach(function (r) { have[r[0]] = 1; });
        for (let i = rows.length - 1; i >= 0; i--) if (have[rows[i][0]]) rows.splice(i, 1);
      }
    } catch (e) {}
  }
  if (rows.length) {
    // 여러 저장 요청이 동시에 와도 행이 겹쳐 쓰이지 않게, 시트에 쓰는 순간만 잠근다
    const lock = LockService.getScriptLock();
    const L0 = Date.now();
    lock.waitLock(30000);
    msLock = Date.now() - L0;
    const S0 = Date.now();
    try { const st0 = sheet.getLastRow() + 1; sheet.getRange(st0, 3, rows.length, 1).setNumberFormat('@'); sheet.getRange(st0, 1, rows.length, 20).setValues(rows); SpreadsheetApp.flush(); }      // flush: 잠금을 놓기 전에 시트에 실제로 써 둬야, 동시에 온 다음 요청이 같은 행에 덮어써서 5문항이 통째로 사라지는 일이 없다
    finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
    msSheet = Date.now() - S0;
  }
  // 걸린 시간(밀리초)을 같이 돌려준다: 드라이브에 그림 올리기 / 시트 쓰기 차례 기다리기 / 시트 쓰기 — 어디서 느린지 화면의 ⏱ 표에서 볼 수 있게
  return { ok: true, saved: rows.length, ms: { up: msUp, lock: msLock, sheet: msSheet, total: Date.now() - T0, files: jobs.length, fast: (state.rest && state.rest.fast) || 0, slow: (state.rest && state.rest.slow) || 0, code: (state.rest && state.rest.code) || '', msg: (state.rest && state.rest.msg) || '' } };
}

// 시트에 JSON 문자열로 저장한 [x0,top,x1,bottom]을 배열로 읽는다 (없거나 깨졌으면 null)
function parseRect_(v) {
  if (!v) return null;
  try { const a = JSON.parse(v); return (Array.isArray(a) && a.length === 4 && a.every(function (n) { return isFinite(n); })) ? a : null; } catch (e) { return null; }
}

function actionListQuestions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ck = 'lq_' + dataVer_(), hit = p.fresh ? null : bigGet_(ck); if (hit) return hit;      // fresh: 정답 점검처럼 방금 고친 값이 꼭 보여야 하는 화면은 기억해 둔 목록을 건너뛴다
  const out = listQuestionsBuild_(); bigPut_(ck, out, 600); return out;
}
function listQuestionsBuild_() {
  const data = questionsSheet_().getDataRange().getValues();
  const questions = [];
  for (let i = 1; i < data.length; i++) {
    const r = data[i];
    questions.push({ id: r[0], unit: r[1], answer: ansCellStr_(r[2]), source: r[3], textPreview: r[4], createdAt: r[5], fileId: r[6], explFileId: r[7] || '', difficulty: r[8] || '', diffScore: (r[9] === '' || r[9] === undefined) ? null : Number(r[9]),
      numRect: parseRect_(r[10]), explNumRect: parseRect_(r[11]),
      grade: String(r[12] || ''), kind: normKind_(r[13]), school: String(r[14] || ''), year: normYear_(r[15]), num: Number(r[16]) || 0, head: Number(r[17]) || 0, sub: String(r[18] || ''), auto: Number(r[19]) || 0 });
  }
  return { ok: true, questions: questions };
}

function findQuestionRow_(sheet, id) {
  const ids = sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), 1).getValues();
  for (let i = 1; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 1;
  return -1;
}

function actionUpdateQuestion_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  // 다른 요청(많은 문항을 한꺼번에 고치는 요청 등)과 동시에 시트를 고치면, 한쪽이 읽어 둔 옛 값을 다시 써서 방금 고친 단원·소단원이 되돌아갈 수 있다 → 같은 잠금 안에서 고친다
  let newExplId = '';      // 해설 그림만 새로 붙이는 요청 (서술형 기준표를 나중에 올린 경우): 드라이브에는 잠금 밖에서 올린다
  if (p.explBase64) { try { newExplId = uploadBankFiles_(getBankFolder_(), [{ qi: 0, kind: 'e', name: String(p.id) + '_expl.png', b64: p.explBase64 }], {})[0] || ''; } catch (e) { return { ok: false, error: '해설 그림을 올리지 못했어요: ' + e.message }; } }
  let newImgId = '';      // 문제 그림 영역을 고쳐서 문제 그림을 새로 바꾸는 요청
  if (p.imgBase64) { try { newImgId = uploadBankFiles_(getBankFolder_(), [{ qi: 0, kind: 'q', name: String(p.id) + '.png', b64: p.imgBase64 }], {})[0] || ''; } catch (e) { return { ok: false, error: '문제 그림을 올리지 못했어요: ' + e.message }; } if (!newImgId) return { ok: false, error: '문제 그림을 올리지 못했어요.' }; }
  const lockU = LockService.getScriptLock();
  lockU.waitLock(55000);
  try {
    const sheet = questionsSheet_();
    const row = findQuestionRow_(sheet, p.id);
    if (row < 0) return { ok: false, error: '문항을 찾을 수 없어요.' };
    let snap1 = null; try { const o = sheet.getRange(row, 1, 1, 20).getValues()[0], f = {}; Object.keys(QCOL).forEach(function (k) { const hasNew = (k === 'fileId' && newImgId) || (k === 'explFileId' && newExplId) || (k === 'numRect' && p.numRect !== undefined && p.imgBase64); if (hasNew || (k !== 'fileId' && k !== 'explFileId' && k !== 'numRect' && p[k] !== undefined)) { const v = o[QCOL[k] - 1]; f[k] = k === 'answer' ? ansCellStr_(v) : (v instanceof Date ? ansCellStr_(v) : v); } }); if (Object.keys(f).length) snap1 = { items: [{ id: String(p.id), f: f }], fields: Object.keys(f) }; } catch (e) {}
    if (newImgId) { const oldI = sheet.getRange(row, 7).getValue(); sheet.getRange(row, 7).setValue(newImgId); if (oldI) { try { DriveApp.getFileById(oldI).setTrashed(true); } catch (e) {} } }
    if (newExplId) { const oldE = sheet.getRange(row, 8).getValue(); sheet.getRange(row, 8).setValue(newExplId); if (oldE) { try { DriveApp.getFileById(oldE).setTrashed(true); } catch (e) {} } }
    if (p.numRect !== undefined && p.imgBase64) sheet.getRange(row, 11).setValue(Array.isArray(p.numRect) && p.numRect.length === 4 ? JSON.stringify(p.numRect) : '');      // 문제 그림 영역을 고치면 그림 안의 번호 위치도 같이 바꾼다
    if (p.unit !== undefined) sheet.getRange(row, 2).setValue(p.unit);
    if (p.answer !== undefined) sheet.getRange(row, 3).setValue(normAns_(p.answer));
    if (p.difficulty !== undefined) sheet.getRange(row, 9).setValue(String(p.difficulty));
    if (p.grade !== undefined) sheet.getRange(row, 13).setValue(cleanText_(p.grade, 20));
    if (p.kind !== undefined) sheet.getRange(row, 14).setValue(normKind_(p.kind));
    if (p.school !== undefined) sheet.getRange(row, 15).setValue(cleanText_(p.school, 80));
    if (p.sub !== undefined) sheet.getRange(row, 19).setValue(cleanText_(p.sub, 80));
    if (p.auto !== undefined) sheet.getRange(row, 20).setValue(Number(p.auto) || '');
    if (p.year !== undefined) sheet.getRange(row, 16).setValue(normYear_(p.year));
    try { undoPushQ_(snap1, 1); } catch (e) {}

  SpreadsheetApp.flush();
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lockU.releaseLock(); }
  return { ok: true };
}

function actionDeleteQuestion_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const lockD = LockService.getScriptLock();
  lockD.waitLock(30000);
  try {
    const sheet = questionsSheet_();
    const row = findQuestionRow_(sheet, p.id);
    if (row < 0) return { ok: true };
    try { const lc = sheet.getLastColumn(), v = sheet.getRange(row, 1, 1, lc).getValues()[0]; trashPut_(SpreadsheetApp.getActiveSpreadsheet(), Utilities.getUuid(), 'question', trashQLabel_(v), v); } catch (e) {}
    const fileId = sheet.getRange(row, 7).getValue();
    try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {}
    const explId = sheet.getRange(row, 8).getValue();
    if (explId) { try { DriveApp.getFileById(explId).setTrashed(true); } catch (e) {} }
    sheet.deleteRow(row);
    return { ok: true };
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lockD.releaseLock(); }
}

function actionGetQuestionImages_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const images = (p.fileIds || []).map(function (fid) {
    const blob = DriveApp.getFileById(fid).getBlob();
    return { fileId: fid, base64: Utilities.base64Encode(blob.getBytes()) };
  });
  return { ok: true, images: images };
}


// 시험에 해설지 PDF를 붙인다 (시험 등록 직후 호출)
function actionAttachExplanation_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(sheet, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const blob = Utilities.newBlob(Utilities.base64Decode(p.explBase64), 'application/pdf', (p.filename || 'exam') + '_해설.pdf');
  const file = getOrCreateFolder_().createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const url = 'https://drive.google.com/file/d/' + file.getId() + '/view';
  sheet.getRange(found.rowIndex, 7).setValue(url);
  return { ok: true, explUrl: url };
}


// 여러 문항의 단원·정답·난이도를 한 번에 바꾼다.
// 문항 수와 상관없이 시트 접근은 "읽기 1번 + 쓰기 최대 2번"이라 빠르다.
// updates: [{id, unit?, answer?, difficulty?}, ...]
// 문항 수가 아무리 많아도(수백~수천), 이 함수의 속도는 "이번에 바뀐 문항 수"에만 좌우되게 만든다.
// 예전에는 정답 하나만 고쳐도 전체 시트를 통째로 다시 썼는데, 그러면 문항이 많아질수록 느려졌다.
// 연관 문제(앞 문항의 그림·표를 같이 쓰는 문항) 수동 지정: items [{id, head}] — head는 대표(그림이 있는) 문항 번호, 0이면 해제
function actionSetQuestionHeads_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const items = p.items || []; if (!items.length) return { ok: true, updated: 0 };
  const lock = LockService.getScriptLock(); lock.waitLock(55000);
  try {
    const sheet = questionsSheet_(), last = sheet.getLastRow(); if (last < 2) return { ok: true, updated: 0 };
    const ids = sheet.getRange(2, 1, last - 1, 1).getValues(), rowOf = {};
    for (let i = 0; i < ids.length; i++) rowOf[String(ids[i][0])] = i + 2;
    let n = 0;
    items.forEach(function (it) { const r = rowOf[String(it.id)]; if (!r) return; sheet.getRange(r, 18).setValue(Number(it.head) < 0 ? -1 : numOrBlank_(it.head)); n++; });
    bustCache_();
    return { ok: true, updated: n };
  } finally { lock.releaseLock(); }
}

// ───────── 수정 되돌리기: 문항·시험지를 고칠 때마다 고치기 전 값을 UndoLog 시트에 적어 두고, 데이터 관리에서 되돌린다 ─────────
const QCOL = { unit: 2, answer: 3, difficulty: 9, grade: 13, kind: 14, school: 15, year: 16, sub: 19, auto: 20, fileId: 7, explFileId: 8, numRect: 11 };
const QLAB = { unit: '단원', answer: '정답', difficulty: '난이도', grade: '학년', kind: '구분', school: '학교', year: '연도', sub: '소단원', auto: '자동분류 표시', fileId: '문제 그림', explFileId: '해설 그림', numRect: '번호 위치' };
function undoSheet_() { return ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), 'UndoLog', ['id', 'at', 'kind', 'label', 'count', 'payload', 'undoneAt']); }
function undoPush_(kind, label, count, payload) {
  try {
    const js = JSON.stringify(payload); if (js.length > 45000) return false;
    const sh = undoSheet_(), id = 'u' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
    sh.appendRow([id, new Date().toISOString(), kind, label, count, js, '']);
    const last = sh.getLastRow(); if (last > 61) sh.deleteRows(2, last - 61);
    return true;
  } catch (e) { return false; }
}
function undoSnapQ_(sheet, last, rowOf, updates) {
  const fields = []; updates.forEach(function (u) { Object.keys(QCOL).forEach(function (f) { if (u[f] !== undefined && fields.indexOf(f) < 0 && f !== 'fileId' && f !== 'explFileId' && f !== 'numRect') fields.push(f); }); });
  if (!fields.length) return null;
  const cols = {}; fields.forEach(function (f) { cols[f] = sheet.getRange(2, QCOL[f], last - 1, 1).getValues(); });
  const items = [];
  updates.forEach(function (u) {
    const row = rowOf[String(u.id)]; if (!row) return;
    const f = {}; fields.forEach(function (k) { if (u[k] !== undefined) { const v = cols[k][row - 2][0]; f[k] = k === 'answer' ? ansCellStr_(v) : (v instanceof Date ? ansCellStr_(v) : v); } });
    if (Object.keys(f).length) items.push({ id: String(u.id), f: f });
  });
  return { items: items, fields: fields };
}
function undoPushQ_(snap, n) {
  if (!snap || !snap.items.length) return;
  const label = snap.fields.map(function (f) { return QLAB[f]; }).join('·') + ' ' + snap.items.length + '문항 변경';
  undoPush_('q', label, snap.items.length, { items: snap.items });
}
function actionListUndo_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = undoSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: true, items: [] };
  const rows = sh.getRange(2, 1, last - 1, 7).getValues().reverse().slice(0, 30);
  return { ok: true, items: rows.map(function (r) { return { id: String(r[0]), at: String(r[1]), kind: String(r[2]), label: String(r[3]), count: Number(r[4]) || 0, undone: !!r[6] }; }) };
}
function actionUndoBatch_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = undoSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: false, error: '되돌릴 기록이 없어요.' };
  const rows = sh.getRange(2, 1, last - 1, 7).getValues(); let ri = -1;
  for (let i = 0; i < rows.length; i++) if (String(rows[i][0]) === String(p.id)) { ri = i; break; }
  if (ri < 0) return { ok: false, error: '그 기록을 찾을 수 없어요. (오래된 기록은 지워져요)' };
  if (rows[ri][6]) return { ok: false, error: '이미 되돌린 기록이에요.' };
  let payload = null; try { payload = JSON.parse(rows[ri][5]); } catch (e) {}
  if (!payload) return { ok: false, error: '기록이 깨져서 되돌릴 수 없어요.' };
  const kind = String(rows[ri][2]);
  if (kind === 'exam') {
    const r = actionUpdateExamAnswers_({ password: p.password, id: payload.examId, answers: String(payload.old).split(','), keepBlank: true, noUndo: true });
    if (!r.ok) return r;
    sh.getRange(ri + 2, 7).setValue(new Date().toISOString());
    return { ok: true, restored: 1, regraded: r.regraded };
  }
  const lock = LockService.getScriptLock(); lock.waitLock(55000);
  try {
    const sheet = questionsSheet_(), lq = sheet.getLastRow(), ids = lq >= 2 ? sheet.getRange(2, 1, lq - 1, 1).getValues() : [], rowOf = {};
    for (let i = 0; i < ids.length; i++) rowOf[String(ids[i][0])] = i + 2;
    let n = 0, missing = 0;
    (payload.items || []).forEach(function (it) {
      const row = rowOf[it.id]; if (!row) { missing++; return; }
      Object.keys(it.f).forEach(function (f) {
        if (!QCOL[f]) return;
        const v = it.f[f];
        if (f === 'fileId' || f === 'explFileId') {
          const cur = String(sheet.getRange(row, QCOL[f]).getValue() || '');
          if (cur && cur !== v) { try { DriveApp.getFileById(cur).setTrashed(true); } catch (e) {} }
          if (v) { try { DriveApp.getFileById(v).setTrashed(false); } catch (e) {} }
        }
        sheet.getRange(row, QCOL[f]).setValue(v);
      });
      n++;
    });
    sh.getRange(ri + 2, 7).setValue(new Date().toISOString());
    SpreadsheetApp.flush();
    return { ok: true, restored: n, missing: missing };
  } finally { lock.releaseLock(); }
}
function actionUpdateQuestions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const updates = p.updates || [];
  if (!updates.length) return { ok: true, updated: 0 };
  if (updates.length >= 30) preBackup_('단원 일괄저장');
  const lock = LockService.getScriptLock();
  lock.waitLock(55000);
  try {
    const sheet = questionsSheet_();
    const last = sheet.getLastRow();
    if (last < 2) return { ok: true, updated: 0 };
    // id는 A열 하나만 읽어서 각 id가 몇 번째 행인지만 파악한다 (전체 9열을 읽지 않음)
    const ids = sheet.getRange(2, 1, last - 1, 1).getValues();
    const rowOf = {};
    for (let i = 0; i < ids.length; i++) rowOf[String(ids[i][0])] = i + 2;
    let snapQ = null; try { snapQ = undoSnapQ_(sheet, last, rowOf, updates); } catch (e) {}

    const BULK_THRESHOLD = 30;  // 자동분류처럼 한 번에 많이 바뀔 때만 "전체 다시 쓰기" 방식을 쓴다
    let n = 0;
    if (updates.length > BULK_THRESHOLD) {
      const data = sheet.getRange(2, 1, last - 1, 9).getValues();
      const idxOf = {};
      for (let i = 0; i < data.length; i++) idxOf[String(data[i][0])] = i;
      let ua = false, df = false;
      updates.forEach(function (u) {
        const i = idxOf[String(u.id)];
        if (i === undefined) return;
        if (u.unit !== undefined) { data[i][1] = String(u.unit); ua = true; }
        if (u.answer !== undefined) { data[i][2] = normAns_(u.answer); ua = true; }
        if (u.difficulty !== undefined) { data[i][8] = String(u.difficulty); df = true; }
        n++;
      });
      if (ua) sheet.getRange(2, 2, data.length, 2).setValues(data.map(function (r) { return [r[1], r[2]]; }));
      if (df) sheet.getRange(2, 9, data.length, 1).setValues(data.map(function (r) { return [r[8]]; }));
      // 학년·구분·학교(13~15열)는 따로 읽고 따로 쓴다
      if (updates.some(function (u) { return u.grade !== undefined || u.kind !== undefined || u.school !== undefined || u.year !== undefined; })) {
        const meta = sheet.getRange(2, 13, last - 1, 4).getValues();
        updates.forEach(function (u) {
          const i = idxOf[String(u.id)];
          if (i === undefined) return;
          if (u.grade !== undefined) meta[i][0] = cleanText_(u.grade, 20);
          if (u.kind !== undefined) meta[i][1] = normKind_(u.kind);
          if (u.school !== undefined) meta[i][2] = cleanText_(u.school, 80);
          if (u.year !== undefined) meta[i][3] = normYear_(u.year);
        });
        sheet.getRange(2, 13, last - 1, 4).setValues(meta);
      }
      if (updates.some(function (u) { return u.sub !== undefined; })) {
        const subs = sheet.getRange(2, 19, last - 1, 1).getValues();
        updates.forEach(function (u) { const i = idxOf[String(u.id)]; if (i !== undefined && u.sub !== undefined) subs[i][0] = cleanText_(u.sub, 80); });
        sheet.getRange(2, 19, last - 1, 1).setValues(subs);
      }
      if (updates.some(function (u) { return u.auto !== undefined; })) {
        const au = sheet.getRange(2, 20, last - 1, 1).getValues();
        updates.forEach(function (u) { const i = idxOf[String(u.id)]; if (i !== undefined && u.auto !== undefined) au[i][0] = Number(u.auto) || ''; });
        sheet.getRange(2, 20, last - 1, 1).setValues(au);
      }
    } else {
      // 바뀐 행만 콕 집어서 쓴다 → 문제은행 전체 크기와 상관없이 항상 빠르다
      updates.forEach(function (u) {
        const row = rowOf[String(u.id)];
        if (!row) return;
        if (u.unit !== undefined) sheet.getRange(row, 2).setValue(String(u.unit));
        if (u.answer !== undefined) sheet.getRange(row, 3).setValue(normAns_(u.answer));
        if (u.difficulty !== undefined) sheet.getRange(row, 9).setValue(String(u.difficulty));
        if (u.grade !== undefined) sheet.getRange(row, 13).setValue(cleanText_(u.grade, 20));
        if (u.kind !== undefined) sheet.getRange(row, 14).setValue(normKind_(u.kind));
        if (u.school !== undefined) sheet.getRange(row, 15).setValue(cleanText_(u.school, 80));
        if (u.year !== undefined) sheet.getRange(row, 16).setValue(normYear_(u.year));
        if (u.sub !== undefined) sheet.getRange(row, 19).setValue(cleanText_(u.sub, 80));
        if (u.auto !== undefined) sheet.getRange(row, 20).setValue(Number(u.auto) || '');
        n++;
      });
    }
    try { undoPushQ_(snapQ, n); } catch (e) {}
    return { ok: true, updated: n };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    lock.releaseLock();
  }
}

// ────────────── 문항 구성 프리셋 (기초/기본/심화의 상·중·하 %) ──────────────
function actionGetPresets_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const raw = PropertiesService.getScriptProperties().getProperty('PRESETS');
  let presets = null;
  try { presets = raw ? JSON.parse(raw) : null; } catch (e) {}
  return { ok: true, presets: presets };
}

function actionSetPresets_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const clean = {};
  const src = p.presets || {};
  Object.keys(src).forEach(function (name) {
    const v = src[name] || {};
    const row = { '상': Number(v['상']), '중': Number(v['중']), '하': Number(v['하']) };
    if (['상', '중', '하'].some(function (k) { return !isFinite(row[k]) || row[k] < 0; })) return;
    clean[String(name)] = row;
  });
  if (!Object.keys(clean).length) return { ok: false, error: '저장할 프리셋이 없어요.' };
  PropertiesService.getScriptProperties().setProperty('PRESETS', JSON.stringify(clean));
  return { ok: true, presets: clean };
}


// ────────────── 시험기록(제출 내역) 관리 ──────────────
// 제출 행에는 별도 id가 없어서, (시험id + 학생이름 + 제출시각)을 고유 키로 써서 찾는다.
// 제출시각은 초 단위까지 기록되므로 사실상 겹치지 않는다.
function findSubmissionRow_(sheet, examId, studentName, submittedAt) {
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][0]) === String(examId) && String(data[i][1]) === String(studentName) && String(data[i][5]) === String(submittedAt)) {
      return { rowIndex: i + 1, row: data[i] };
    }
  }
  return null;
}

// ────────────── 백업 · 새 학기 ──────────────
// 이 스프레드시트 전체(시험지·학생 기록·문제은행 목록)를 복사본으로 만들어 드라이브의 「자동채점 백업」 폴더에 둔다.
function makeBackup_(label) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const it = DriveApp.getFoldersByName('자동채점 백업');
  const folder = it.hasNext() ? it.next() : DriveApp.createFolder('자동채점 백업');
  const stamp = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HHmm');
  const file = DriveApp.getFileById(ss.getId()).makeCopy('자동채점 백업 ' + stamp + (label ? ' ' + label : ''), folder);
  return { name: file.getName(), url: 'https://docs.google.com/spreadsheets/d/' + file.getId() + '/edit', folderUrl: folder.getUrl() };
}

function actionBackupNow_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  try { const b = makeBackup_(cleanText_(p.label, 30)); return { ok: true, backup: b }; }
  catch (e) { return { ok: false, error: '백업을 만들지 못했어요: ' + e.message }; }
}

// 이름의 공백을 없애 같은 학생으로 묶는다 ("홍 길동"과 "홍길동")
function histName_(n) { return String(n === undefined || n === null ? '' : n).replace(/\s+/g, ''); }

// 학생 제출 기록을 (학생, 월)별 점수 합계·횟수로 줄여서 「history」 시트에 더한다. 시트: 학생 | 월(yyyy-MM) | 점수합(100점 환산) | 횟수 | 표시 이름
function foldIntoHistory_(scoresSheet) {
  const last = scoresSheet.getLastRow();
  if (last < 2) return;
  const data = scoresSheet.getRange(2, 1, last - 1, 7).getValues();
  const add = {};
  data.forEach(function (r) {
    const name = histName_(r[1]);
    if (!name || name === '이름없음' || !r[5]) return;
    const total = Number(r[4]);
    if (!total) return;                                  // 객관식이 없는 시험은 점수가 없다
    let sc = (r[6] === '' || r[6] === undefined) ? Math.round(Number(r[3]) / total * 100) : Number(r[6]);
    if (!isFinite(sc)) return;
    const d = new Date(r[5]);
    if (isNaN(d.getTime())) return;
    const month = Utilities.formatDate(d, 'Asia/Seoul', 'yyyy-MM'), key = name + '|' + month;
    const o = add[key] || (add[key] = { name: name, shown: String(r[1]).trim(), month: month, sum: 0, n: 0 });
    o.sum += sc; o.n++;
  });
  const keys = Object.keys(add);
  if (!keys.length) return;
  const sh = ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), 'history', ['student', 'month', 'sum', 'count', 'shownName']);
  const lastH = sh.getLastRow();
  const rows = lastH > 1 ? sh.getRange(2, 1, lastH - 1, 5).getValues() : [];
  const idx = {};
  rows.forEach(function (r, i) { idx[String(r[0]) + '|' + String(r[1])] = i; });
  keys.forEach(function (k) {
    const o = add[k];
    if (idx[k] !== undefined) { const r = rows[idx[k]]; r[2] = Number(r[2]) + o.sum; r[3] = Number(r[3]) + o.n; }
    else rows.push([o.name, o.month, o.sum, o.n, o.shown]);
  });
  sh.getRange(2, 1, rows.length, 5).setValues(rows);
}

function actionListHistory_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('history');
  if (!sh || sh.getLastRow() < 2) return { ok: true, history: [] };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues();
  return { ok: true, history: rows.map(function (r) { return { name: String(r[0]), month: String(r[1]), sum: Number(r[2]) || 0, count: Number(r[3]) || 0, shown: String(r[4] || r[0]) }; }) };
}

// 새 학기 시작: 먼저 전체 백업을 만들고, 백업이 성공했을 때만 학생 제출 기록을 비운다. (시험지·문제은행·QR은 그대로 쓴다)
function actionStartNewTerm_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.confirm !== 'yes') return { ok: false, error: '확인 표시가 없어서 중단했어요.' };
  const noBackup = p.mode === 'delete';       // 'delete': 백업 없이 기록만 지운다 (기본은 백업 후 비우기)
  let backup = null;
  if (!noBackup) {
    try { backup = makeBackup_(cleanText_(p.label, 30) || '새학기 전'); }
    catch (e) { return { ok: false, error: '백업을 만들지 못해서 기록은 지우지 않았어요: ' + e.message }; }
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let removed = 0;
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES);
    const last = sh.getLastRow();
    // 기록을 비우기 전에 학생별·월별 평균을 「history」 시트에 남긴다 (성적 추이 그래프가 지난 학기까지 이어지게). 실패하면 기록은 지우지 않는다.
    if (!(noBackup && p.keepHistory === false)) {      // 백업 없이 지울 때도 기본으로 월별 성적 요약은 남긴다 (그래프용) — 「요약도 지우기」를 고르면 남기지 않는다
      try { foldIntoHistory_(sh); }
      catch (e) { return { ok: false, error: '월별 성적을 보관하지 못해서 기록은 지우지 않았어요' + (backup ? ' (백업은 만들었어요)' : '') + ': ' + e.message, backup: backup }; }
    }
    if (last > 1) { removed = last - 1; sh.deleteRows(2, removed); }
    // 오답 복습 기록(맞힘/틀림)과 다시풀기(2차·3차) 기록도 같이 비운다 — 지난 학기 시험의 기록이라 새 학기에는 쓸모가 없고, 쌓이면 느려진다 (백업에는 남아 있어요)
    ['Cleared', 'ReviewFail', 'Retries', 'RetryWrong', RETRY_ROUNDS_SHEET].forEach(function (nm) { try { const rs = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nm); if (rs && rs.getLastRow() > 1) rs.deleteRows(2, rs.getLastRow() - 1); } catch (e) {} });
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  bustCache_();
  return { ok: true, removed: removed, backup: backup };
}

// 문제은행 문항 id → 학년·단원만 (기록 화면에서 단원 집계용. 전체 문제 목록보다 훨씬 가벼워요)
function actionBankUnitMap_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = questionsSheet_(), last = sh.getLastRow();
  if (last < 2) return { ok: true, items: [] };
  const rows = sh.getRange(2, 1, last - 1, 13).getValues();
  return { ok: true, items: rows.filter(function (r) { return r[0]; }).map(function (r) { return [String(r[0]), String(r[1]), String(r[12] || '')]; }) };
}
function actionListSubmissions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ck = 'ls_' + dataVer_();
  let out = bigGet_(ck); if (!out) { out = listSubmissionsBuild_(); bigPut_(ck, out, 300); }
  if (p.student) {       // 학생 이름(일부)으로 거른 기록만 보낸다 — 기록이 많아도 빠르게
    const q = histName_(p.student).toLowerCase(), subs = (out.submissions || []).filter(function (r) { return histName_(r.studentName).toLowerCase().indexOf(q) >= 0; }), ex = {};
    subs.forEach(function (r) { const id = String(r.examId); if (out.exams && out.exams[id]) ex[id] = out.exams[id]; });
    const o2 = {}; Object.keys(out).forEach(function (k) { o2[k] = out[k]; }); o2.submissions = subs; o2.exams = ex; o2.filtered = true; return o2;
  }
  return out;
}
// 학생 이름 목록만 가볍게 (검색창 자동완성용)
function actionStudentNames_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ck = 'ls_' + dataVer_(); let out = bigGet_(ck); if (!out) { out = listSubmissionsBuild_(); bigPut_(ck, out, 300); }
  const seen = {}, names = []; (out.submissions || []).forEach(function (r) { const n = String(r.studentName || '').trim(); if (n && !seen[n]) { seen[n] = 1; names.push(n); } });
  names.sort(); return { ok: true, names: names };
}
function listSubmissionsBuild_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const examsData = ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues();
  const examOf = {};
  for (let i = 1; i < examsData.length; i++) {
    const row = examsData[i];
    examOf[String(row[0])] = {
      title: row[1], correctAnswers: examAnswers_(row),
      sourceQuestionIds: safeJson_(row[7], []),
    };
  }

  // 삭제 후 다시 등록해 이어 준 시험지: 예전 시험 번호로 남은 기록도 새 시험지의 제목·정답으로 보여 준다 (오답노트·틀린 문제 다시 풀기가 되게)
  for (let i = 1; i < examsData.length; i++) {
    const t = String(examsData[i][8] || ''); if (t.indexOf('"aliases"') < 0) continue;
    const rc = safeJson_(t, null), base = examOf[String(examsData[i][0])];
    if (rc && base) (rc.aliases || []).forEach(function (al) { if (!examOf[String(al)]) examOf[String(al)] = base; });
  }
  const scoresData = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  const subs = [];
  for (let i = 1; i < scoresData.length; i++) {
    const r = scoresData[i];
    const ex = examOf[String(r[0])];
    subs.push({      // 시험마다 같은 정답·문항 목록을 줄마다 반복해서 보내면 느려서, 아래 exams에 한 번만 담는다
      examId: r[0], studentName: r[1],
      answers: r[2], score: r[3], total: r[4], submittedAt: r[5],
      score100: (r[6] === '' || r[6] === undefined) ? score100_(Number(r[3]), Number(r[4])) : Number(r[6]),
      pending: pendingOf_(r), outOfRange: (function () { try { return r[11] ? (JSON.parse(String(r[11])) || []).length : 0; } catch (e) { return 0; } })(), edited: (Number(r[7]) || 0) >= 1, origScore100: (r[10] === '' || r[10] === undefined) ? null : Number(r[10]),
      feedback: String(r[12] || ''), feedbackAt: r[13] ? String(r[13]) : '',
      fixRequested: !!r[8] && String(r[8]) !== 'N' && !r[9] && !(Number(r[7]) >= 1), fixApproved: !!r[9] && !(Number(r[7]) >= 1),
    });
  }
  subs.reverse();  // 최신 순
  const exams = {};
  Object.keys(examOf).forEach(function (id) { exams[id] = { title: examOf[id].title, correctAnswers: examOf[id].correctAnswers, sourceQuestionIds: examOf[id].sourceQuestionIds }; });
  return { ok: true, submissions: subs, exams: exams };
}


// 강사가 학생의 제출 점수를 보고 남기는 한마디 (학생 앱 홈·결과에 「선생님 확인」으로 뜬다). 13열=멘트, 14열=남긴 시각. 빈 멘트로 보내면 지운다
function actionSetFeedback_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES), items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) return { ok: false, error: '보낼 항목이 없어요.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let n = 0, miss = 0; const notify = [];      // 새로 남기거나 바뀐 멘트만 학생에게 알림을 보낸다 (같은 멘트를 다시 보내는 재시도에는 알림이 또 가지 않는다)
  try {
    if (String(sheet.getRange(1, 13).getValue()) !== 'feedback') { sheet.getRange(1, 13).setValue('feedback'); sheet.getRange(1, 14).setValue('feedbackAt'); }
    const now = new Date().toISOString();
    const ln = sheet.getLastRow(), d = ln >= 2 ? sheet.getRange(2, 1, ln - 1, 6).getValues() : [];      // 시트를 한 번만 읽고, 멘트 열(13·14열)은 한 번에 쓴다 (건마다 읽고 쓰면 느리다)
    const cur = ln >= 2 ? sheet.getRange(2, 13, ln - 1, 2).getValues() : [], exact = {}, latest = {};
    for (let q = 0; q < d.length; q++) {
      const t0 = new Date(d[q][5]).getTime(), nk = String(d[q][0]) + '|' + nameKey_(d[q][1]);
      exact[nk + '|' + (isFinite(t0) ? t0 : String(d[q][5]))] = q; latest[nk] = q;
    }
    items.forEach(function (it) {
      const nk = String(it.examId) + '|' + nameKey_(it.studentName), t1 = new Date(it.submittedAt).getTime();
      let q = exact[nk + '|' + (isFinite(t1) ? t1 : String(it.submittedAt))]; if (q === undefined) q = latest[nk];
      if (q === undefined) { miss++; return; }
      const t = String(it.text === undefined || it.text === null ? '' : it.text).replace(/\s+/g, ' ').trim().slice(0, 200);
      if (t && String(cur[q][0] || '') !== t) notify.push({ name: String(it.studentName), examId: String(it.examId), text: t });
      cur[q] = [t, t ? now : '']; n++;
    });
    if (n) sheet.getRange(2, 13, cur.length, 2).setValues(cur);
  } finally { lock.releaseLock(); }
  bustCache_();
  let pushed = 0;
  try {
    const ss1 = SpreadsheetApp.getActiveSpreadsheet();
    notify.slice(0, 40).forEach(function (x) { try { if (pushToStudent_(x.name, '👩‍🏫 선생님이 확인했어요', examTitleOf_(ss1, x.examId) + ' · ' + x.text.slice(0, 80))) pushed++; } catch (e) {} });
  } catch (e) {}
  return { ok: true, saved: n, missed: miss, pushed: pushed };
}
function actionDeleteSubmission_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES);
  const found = findSubmissionRow_(sheet, p.examId, p.studentName, p.submittedAt);
  if (!found) return { ok: false, error: '기록을 찾을 수 없어요. (이미 삭제되었거나 목록이 바뀌었을 수 있어요)' };
  try { const v = sheet.getRange(found.rowIndex, 1, 1, Math.max(7, sheet.getLastColumn())).getValues()[0]; const ss0 = SpreadsheetApp.getActiveSpreadsheet(); trashPut_(ss0, Utilities.getUuid(), 'submission', String(v[1]) + ' · ' + examTitleOf_(ss0, v[0]) + ' · ' + v[6] + '점', v); } catch (e) {}
  sheet.deleteRow(found.rowIndex);
  return { ok: true };
}

// 이미 등록한 시험의 정답을 고친다. 문항 수는 그대로여야 하고, 이미 제출된 학생 기록도 새 정답으로 다시 채점한다.
// 시험지 이름 바꾸기: 시험 시트의 이름과, 문제은행 문항의 「출처」(시험지 이름과 맞춰 찾기 때문에)를 함께 바꾼다
// 시험지가 쓰는 문제은행 문항 연결을 다시 맞춘다 (문제은행 문항을 지웠다가 다시 저장했을 때)
function actionSetExamSources_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ids = (p.sourceQuestionIds || []).map(String), texts = p.questionTexts || [];
  if (!ids.length) return { ok: false, error: '연결할 문항이 없어요.' };
  const exams = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS), found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try { exams.getRange(found.rowIndex, 8).setValue(JSON.stringify(ids)); if (texts.length) exams.getRange(found.rowIndex, 10).setValue(JSON.stringify(texts)); } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  return { ok: true, n: ids.length };
}
function actionUpdateExamTitle_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const nt = cleanText_(p.title, 120); if (!nt) return { ok: false, error: '새 이름을 입력해 주세요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const oldT = String(found.row[1]);
  if (oldT === nt) return { ok: true, title: nt, renamedQuestions: 0 };
  const all = exams.getDataRange().getValues();
  for (let i = 1; i < all.length; i++) if (String(all[i][0]) !== String(p.id) && String(all[i][1]).trim() === nt) return { ok: false, error: '같은 이름의 시험지가 이미 있어요.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let n = 0;
  try {
    exams.getRange(found.rowIndex, 2).setValue(nt);
    const qs = questionsSheet_(), last = qs.getLastRow();
    if (last >= 2) {
      const col = qs.getRange(2, 4, last - 1, 1).getValues(); let changed = false;
      for (let i = 0; i < col.length; i++) if (String(col[i][0]) === oldT) { col[i][0] = nt; n++; changed = true; }
      if (changed) qs.getRange(2, 4, last - 1, 1).setValues(col);
    }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  return { ok: true, title: nt, renamedQuestions: n };
}
// 이미 있던 단원 시험을 다른 교재 파일(교재 QR 합본)에서 다시 쓸 때, 그 교재 번호를 시험에 덧붙여 둔다. 그래야 새 합본의 「여러 단원 한꺼번에 채점」 QR에서도 이 단원이 보인다. 원래 교재 QR은 그대로 동작한다.
function actionLinkBook_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const book = String(p.book || '').trim(); if (!book) return { ok: false, error: '교재 번호가 없어요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const ids = (p.ids || []).map(String), lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let n = 0;
  try {
    ids.forEach(function (id) {
      const found = findExamRow_(exams, id); if (!found) return;
      const rc = safeJson_(found.row[8], null); if (!rc || !rc.book) return;
      if (String(rc.book) === book) return;
      const bs = (rc.books || []).map(String); if (bs.indexOf(book) >= 0) return;
      bs.push(book); rc.books = bs;
      exams.getRange(found.rowIndex, 9).setValue(JSON.stringify(rc)); n++;
    });
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  if (n) bustCache_();
  return { ok: true, linked: n };
}

// 교재 이름 바꾸기: 그 교재로 등록한 시험지 제목·교재 이름, 문제은행 교재 문항의 출처 이름 앞부분을 새 이름으로 바꾼다. QR(시험 번호·교재 번호)은 그대로라 이미 나눠 준 교재도 계속 동작한다.
function actionRenameBook_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const oldN = String(p.oldName || '').trim(), newN = String(p.newName || '').trim();
  if (!oldN || !newN) return { ok: false, error: '교재 이름이 비어 있어요.' };
  if (oldN === newN) return { ok: true, exams: 0, questions: 0 };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), lock = LockService.getScriptLock();
  lock.waitLock(30000);
  let ne = 0, nq = 0;
  try {
    const es = ss.getSheetByName(SHEET_EXAMS), el = es.getLastRow();
    if (el >= 2) {
      const titles = es.getRange(2, 2, el - 1, 1).getValues(), recs = es.getRange(2, 9, el - 1, 1).getValues();
      for (let i = 0; i < recs.length; i++) {
        const rc = recs[i][0] ? safeJson_(recs[i][0], null) : null;
        if (!rc || !rc.book || String(rc.bookTitle || '').trim() !== oldN) continue;
        const t = String(titles[i][0]);
        if (t.indexOf(oldN) === 0) titles[i][0] = newN + t.slice(oldN.length);
        rc.bookTitle = newN; recs[i][0] = JSON.stringify(rc); ne++;
      }
      if (ne) { es.getRange(2, 2, el - 1, 1).setValues(titles); es.getRange(2, 9, el - 1, 1).setValues(recs); }
    }
    const qs = questionsSheet_(), ql = qs.getLastRow();
    if (ql >= 2) {
      const src = qs.getRange(2, 4, ql - 1, 1).getValues(), kind = qs.getRange(2, 14, ql - 1, 1).getValues();
      for (let i = 0; i < src.length; i++) {
        if (normKind_(kind[i][0]) !== '교재') continue;
        const s = String(src[i][0]);
        if (s === oldN || s.indexOf(oldN + ' ') === 0) { src[i][0] = newN + s.slice(oldN.length); nq++; }
      }
      if (nq) qs.getRange(2, 4, ql - 1, 1).setValues(src);
    }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  if (ne || nq) bustCache_();
  return { ok: true, exams: ne, questions: nq };
}

// 이미 등록된 시험지의 PDF를 새 PDF로 바꾼다 (예: 정답지를 뒤에 붙인 PDF). 시험 번호·QR·정답·제출 기록은 그대로이고, 예전 PDF는 휴지통으로 보낸다(드라이브 휴지통에서 복구 가능)
function actionReplaceExamPdf_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (!p.pdfBase64) return { ok: false, error: '새 PDF가 없어요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const exams = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const bytes = Utilities.base64Decode(p.pdfBase64);
  if (bytes.length < 1000 || String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) !== '%PDF') return { ok: false, error: 'PDF 파일이 아니에요.' };
  const oldId = String(found.row[4] || '');
  const file = getOrCreateFolder_().createFile(Utilities.newBlob(bytes, 'application/pdf', (p.filename || String(found.row[1] || 'exam')) + '.pdf'));
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  const url = 'https://drive.google.com/uc?export=download&id=' + file.getId();
  exams.getRange(found.rowIndex, 5, 1, 2).setValues([[file.getId(), url]]);
  if (oldId) { try { DriveApp.getFileById(oldId).setTrashed(true); } catch (e) {} }
  return { ok: true, id: String(found.row[0]), pdfUrl: url };
}

function actionUpdateExamAnswers_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const exams = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const old = examAnswers_(found.row);
  const next = (p.answers || []).map(normAns_);
  // 맨 뒤에 서술형(-)만 덧붙이는 것은 허용한다 (서술형이 빠진 채 등록된 시험지를 고칠 때). 객관식 문항 수를 바꾸거나 중간을 늘리는 것은 안 된다
  if (next.length > old.length) {
    let okAdd = true;
    for (let i = old.length; i < next.length; i++) if (!isSubjective_(next[i])) okAdd = false;
    if (!okAdd) return { ok: false, error: '문항 수(' + old.length + '개)는 바꿀 수 없어요. 맨 뒤에 서술형(-)만 더할 수 있어요.' };
  } else if (next.length !== old.length) return { ok: false, error: '문항 수(' + old.length + '개)는 바꿀 수 없어요.' };
  // keepBlank: 정답 한두 칸만 고치는 일괄 보정에서, 다른 칸이 원래 비어 있어도 그대로 두고 저장한다
  if (!p.keepBlank && next.some(function (a) { return !a; })) return { ok: false, error: '비어 있는 정답이 있어요. 주관식은 - 로 적어 주세요.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    if (!p.noUndo) { try { const chg = next.reduce(function (a, x, i) { return a + (old[i] !== x ? 1 : 0); }, 0); if (chg && next.length === old.length) undoPush_('exam', '시험지 정답 ' + chg + '칸 변경 · ' + String(found.row[1]).slice(0, 30), chg, { examId: String(p.id), old: old.join(',') }); } catch (e) {} }
    exams.getRange(found.rowIndex, 3).setValue(next.join(','));
    if (p.essayNums !== undefined) exams.getRange(found.rowIndex, 11).setValue(essayCell_(p.essayNums));
    const sheet = ss.getSheetByName(SHEET_SCORES);
    const last = sheet.getLastRow();
    let regraded = 0;
    if (last >= 2) {
      const data = sheet.getRange(2, 1, last - 1, 7).getValues();
      const out = [];
      for (let i = 0; i < data.length; i++) {
        const r = data[i];
        if (String(r[0]) === String(p.id)) {
          const given = String(r[2]).split(',');
          let score = 0, objective = 0;
          for (let k = 0; k < next.length; k++) {
            if (!next[k] || isSubjective_(next[k])) continue;      // 정답이 비어 있는 칸은 채점에서 뺀다
            if (String(given[k]).trim() === '~') continue;       // 학생이 안 푼다고 뺀 문항
            objective++;
            if (ansMatches_(given[k], next[k])) score++;
          }
          out.push([score, objective, r[5], objective ? Math.round(score / objective * 100) : 0]);
          regraded++;
        } else out.push([r[3], r[4], r[5], r[6]]);
      }
      sheet.getRange(2, 4, out.length, 4).setValues(out);
    }
    return { ok: true, regraded: regraded };
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
}

// 이미 등록된 시험지에서 잘못 잡힌(없는) 문항을 지운다. 뒤 번호는 한 칸씩 당겨진다.
// 학생 제출 기록이 있으면 맨 뒤 번호만 지울 수 있다 (중간 번호를 빼면 학생 답이 어긋나므로). 제출 기록이 없으면 어느 번호든 된다.
// 시험지에 기록된 번호별 문항 글자를 일부 번호만 채워 넣는다 (「빠진 번호 채우기」에서 이미 문제은행에 있던 문항과 이어 주려고)
function actionSetExamQuestionTexts_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const exams = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_EXAMS), found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const items = p.items || {}, total = examAnswers_(found.row).length;
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const cur = safeJson_(exams.getRange(found.rowIndex, 10).getValue(), []), arr = Array.isArray(cur) ? cur.slice() : [];
    while (arr.length < total) arr.push('');
    Object.keys(items).forEach(function (k) { const n = Number(k); if (n >= 1 && n <= total) arr[n - 1] = String(items[k] || '').slice(0, 400); });
    const txt = JSON.stringify(arr); if (txt.length > 45000) return { ok: false, error: '글자 기록이 너무 커요.' };
    exams.getRange(found.rowIndex, 10).setValue(txt);
  } finally { lock.releaseLock(); }
  try { bustCache_(); } catch (e) {}
  return { ok: true };
}
function actionDeleteExamQuestions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS), found = findExamRow_(exams, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const old = examAnswers_(found.row), total = old.length;
  const nums = (p.nums || []).map(Number).filter(function (n) { return n >= 1 && n <= total; }).filter(function (n, i, a) { return a.indexOf(n) === i; }).sort(function (a, b) { return a - b; });
  if (!nums.length) return { ok: false, error: '지울 문항 번호가 없어요.' };
  if (nums.length >= total) return { ok: false, error: '모든 문항을 지울 수는 없어요.' };
  const del = {}; nums.forEach(function (n) { del[n] = true; });
  const newNo = function (n) { let c = 0; nums.forEach(function (d) { if (d < n) c++; }); return n - c; };
  const sheet = ss.getSheetByName(SHEET_SCORES), last = sheet.getLastRow();
  let subs = 0;
  if (last >= 2) { const ids = sheet.getRange(2, 1, last - 1, 1).getValues(); for (let i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(p.id)) subs++; }
  const trailing = nums.every(function (n, i) { return n === total - nums.length + 1 + i; });
  if (subs && !trailing) return { ok: false, error: '이 시험지는 학생 제출 기록이 ' + subs + '건 있어서 맨 뒤 번호(' + (total - nums.length + 1) + '번부터 끝까지)만 지울 수 있어요. 중간 번호를 지우면 학생 답이 어긋나요.' };
  preBackup_('시험 문항 삭제');
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const next = old.filter(function (a, i) { return !del[i + 1]; });
    exams.getRange(found.rowIndex, 3).setValue(next.join(','));
    const ec = String(exams.getRange(found.rowIndex, 11).getValue() || '');
    if (ec) { const es = ec.split(',').map(Number).filter(function (n) { return n > 0 && !del[n]; }).map(newNo); exams.getRange(found.rowIndex, 11).setValue(es.length ? es.join(',') : '0'); }
    let regraded = 0;
    if (subs) {
      const data = sheet.getRange(2, 1, last - 1, 7).getValues(), out = [];
      for (let i = 0; i < data.length; i++) {
        const r = data[i];
        if (String(r[0]) === String(p.id)) {
          const given = String(r[2]).split(',').filter(function (g, k) { return !del[k + 1]; });
          let score = 0, objective = 0;
          for (let k = 0; k < next.length; k++) { if (!next[k] || isSubjective_(next[k])) continue; if (String(given[k]).trim() === '~') continue; objective++; if (ansMatches_(given[k], next[k])) score++; }
          out.push([given.join(','), score, objective, r[5], objective ? Math.round(score / objective * 100) : 0]); regraded++;
        } else out.push([r[2], r[3], r[4], r[5], r[6]]);
      }
      sheet.getRange(2, 3, out.length, 5).setValues(out);
    }
    // 문제은행: 지운 번호의 문항은 지우고, 남은 문항은 번호(num·head)를 당긴다
    const bank = p.bankIds || {}, delIds = nums.map(function (n) { return bank[n]; }).filter(Boolean);
    const keep = {}; Object.keys(bank).forEach(function (k) { if (!del[+k] && bank[k]) keep[String(bank[k])] = +k; });
    const qs = questionsSheet_(), ql = qs.getLastRow();
    if (ql >= 2) {
      const ids = qs.getRange(2, 1, ql - 1, 1).getValues(), nm = qs.getRange(2, 17, ql - 1, 2).getValues();
      for (let i = 0; i < ids.length; i++) { const k = keep[String(ids[i][0])]; if (k) { nm[i][0] = newNo(k); const h = Number(nm[i][1]); if (h) nm[i][1] = del[h] ? '' : newNo(h); } }
      qs.getRange(2, 17, ql - 1, 2).setValues(nm);
    }
    try { bustCache_(); } catch (e) {}
    var resultAns = next, resultRegraded = regraded, bankToDelete = delIds;
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  // 같은 잠금을 두 번 잡지 않도록, 잠금을 놓은 뒤에 문제은행 문항을 지운다
  let delBank = 0;
  if (bankToDelete.length) { const r2 = actionDeleteQuestions_({ password: p.password, ids: bankToDelete }); delBank = (r2 && r2.deleted) || 0; }
  return { ok: true, answers: resultAns, regraded: resultRegraded, deletedBank: delBank };
}

function actionUpdateSubmissionScore_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES);
  const found = findSubmissionRow_(sheet, p.examId, p.studentName, p.submittedAt);
  if (!found) return { ok: false, error: '기록을 찾을 수 없어요. (이미 삭제되었거나 목록이 바뀌었을 수 있어요)' };
  const score = Math.max(0, parseInt(p.score, 10) || 0);
  const total = Math.max(0, parseInt(p.total, 10) || 0);
  if (total > 0 && score > total) return { ok: false, error: '정답 수가 전체 문항 수보다 클 수 없어요.' };
  const s100 = score100_(score, total);
  sheet.getRange(found.rowIndex, 4, 1, 4).setValues([[score, total, found.row[5], s100]]);
  return { ok: true, score: score, total: total, score100: s100 };
}


// 문제은행 문항 여러 개를 한 번에 지운다 (한 개씩 지우는 것보다 훨씬 빠르다 — 행을 뒤에서부터
// 지워서 번호가 밀리는 문제를 피한다)
function actionDeleteQuestions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ids = p.ids || [];
  if (!ids.length) return { ok: true, deleted: 0 };
  if (ids.length >= 3) preBackup_('문항 삭제');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = questionsSheet_();
    const last = sheet.getLastRow();
    if (last < 2) return { ok: true, deleted: 0 };
    const data = sheet.getRange(2, 1, last - 1, 8).getValues();
    const want = {}; ids.forEach(function (id) { want[String(id)] = true; });
    const rowsToDelete = [], gidQ = Utilities.getUuid(), lcQ = sheet.getLastColumn(), fullQ = sheet.getRange(2, 1, last - 1, lcQ).getValues(), fileIds = [], trashRows = [];
    for (let i = 0; i < data.length; i++) {
      if (!want[String(data[i][0])]) continue;
      rowsToDelete.push(i + 2);
      try { trashRows.push.apply(trashRows, trashRows_(gidQ, 'question', trashQLabel_(fullQ[i]), fullQ[i])); } catch (e) {}
      if (data[i][6]) fileIds.push(data[i][6]);
      if (data[i][7]) fileIds.push(data[i][7]);
    }
    // 복구용 기록은 한 번에 쓰고, 드라이브 휴지통 이동은 동시에 처리한다 (하나씩 하면 매우 느리다)
    if (trashRows.length) { try { const tsh = trashSheet_(SpreadsheetApp.getActiveSpreadsheet()); tsh.getRange(tsh.getLastRow() + 1, 1, trashRows.length, TRASH_HEADERS.length).setValues(trashRows); } catch (e) {} }
    trashFilesFast_(fileIds);
    // 이어진 행은 한 번에 지운다 (한 줄씩 지우면 문항 수만큼 시트 호출이 일어나 매우 느리다)
    rowsToDelete.sort(function (a, b) { return b - a; });
    for (let k = 0; k < rowsToDelete.length; ) {
      let m = k; while (m + 1 < rowsToDelete.length && rowsToDelete[m + 1] === rowsToDelete[m] - 1) m++;
      sheet.deleteRows(rowsToDelete[m], m - k + 1); k = m + 1;
    }
    return { ok: true, deleted: rowsToDelete.length };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    lock.releaseLock();
  }
}

// 드라이브 주소에서 파일 id를 뽑는다
function fileIdFromUrl_(u) { const m = String(u || '').match(/[-\w]{25,}/); return m ? m[0] : ''; }

// 시험지 여러 개를 한꺼번에 지운다 (PDF·해설 파일 + 원하면 제출 기록까지)
function actionDeleteExams_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ids = p.ids || [];
  if (!ids.length) return { ok: true, deleted: 0, removedScores: 0 };
  preBackup_('시험지 삭제');
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const examsSheet = ss.getSheetByName(SHEET_EXAMS);
    const want = {}; ids.forEach(function (id) { want[String(id)] = true; });
    const data = examsSheet.getDataRange().getValues();
    const rows = [], gidE = Utilities.getUuid(), goneRows = [];
    for (let i = 1; i < data.length; i++) {
      if (!want[String(data[i][0])]) continue;
      rows.push(i + 1); goneRows.push(data[i]);
      try { trashPut_(ss, gidE, 'exam', String(data[i][1]), data[i]); } catch (e) {}
      const pdfId = data[i][4], explId = fileIdFromUrl_(data[i][6]);
      if (pdfId) { try { DriveApp.getFileById(pdfId).setTrashed(true); } catch (e) {} }
      if (explId) { try { DriveApp.getFileById(explId).setTrashed(true); } catch (e) {} }
    }
    rememberDeletedExams_(ss, goneRows);
    rows.sort(function (a, b) { return b - a; }).forEach(function (r) { examsSheet.deleteRow(r); });
    let removedScores = 0;
    if (p.deleteSubmissions) {
      const scoresSheet = ss.getSheetByName(SHEET_SCORES);
      const sd = scoresSheet.getDataRange().getValues(), keep = [];
      for (let i = sd.length - 1; i >= 1; i--) {
        if (want[String(sd[i][0])]) { keep.push(sd[i]); scoresSheet.deleteRow(i + 1); removedScores++; }
      }
      if (keep.length) { try { trashPut_(ss, gidE, 'scores', '제출 기록 ' + keep.length + '건', keep); } catch (e) {} }
    }
    return { ok: true, deleted: rows.length, removedScores: removedScores };
  } finally {
    try { SpreadsheetApp.flush(); } catch (e) {}
    lock.releaseLock();
  }
}

// 등록된 시험지를 지운다 (PDF/해설 파일 + 제출 기록까지 함께 정리)
function actionDeleteExam_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const examsSheet = ss.getSheetByName(SHEET_EXAMS);
  const found = findExamRow_(examsSheet, p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const fileId = found.row[4], explId1 = fileIdFromUrl_(found.row[6]), gid1 = Utilities.getUuid();
  try { trashPut_(ss, gid1, 'exam', String(found.row[1]), found.row); } catch (e) {}
  rememberDeletedExams_(ss, [found.row]);
  if (fileId) { try { DriveApp.getFileById(fileId).setTrashed(true); } catch (e) {} }
  if (explId1) { try { DriveApp.getFileById(explId1).setTrashed(true); } catch (e) {} }
  examsSheet.deleteRow(found.rowIndex);

  let removedScores = 0;
  if (p.deleteSubmissions) {
    const scoresSheet = ss.getSheetByName(SHEET_SCORES);
    const data = scoresSheet.getDataRange().getValues(), keep1 = [];
    for (let i = data.length - 1; i >= 1; i--) {
      if (String(data[i][0]) === String(p.id)) { keep1.push(data[i]); scoresSheet.deleteRow(i + 1); removedScores++; }
    }
    if (keep1.length) { try { trashPut_(ss, gid1, 'scores', '제출 기록 ' + keep1.length + '건', keep1); } catch (e) {} }
  }
  return { ok: true, removedScores: removedScores };
}


// 등록된 시험지 PDF를 base64로 내려준다.
// 브라우저가 구글 드라이브 주소를 직접 읽으면 보안 규칙(CORS)에 막혀서("Failed to fetch"),
// 서버를 거쳐서 받는다. (비슷한 문제 찾기가 예전 시험의 PDF 글자를 다시 읽을 때 쓴다)

// ── 교재 QR 합본 PDF를 드라이브에 보관해 다른 기기에서도 내려받게 한다 (조각으로 나눠 올리고 마지막 조각에서 한 파일로 합친다) ──
const MERGE_FOLDER_NAME = '교재 QR 합본 PDF';
// 드라이브가 가끔 내는 일시적 '서비스 오류'는 잠깐 쉬고 다시 시도한다
function driveRetry_(fn) { let last; for (let i = 0; i < 3; i++) { try { return fn(); } catch (e) { last = e; Utilities.sleep(700 * (i + 1)); } } throw last; }
function mergeFolder_() {
  return driveRetry_(function () { const it = DriveApp.getFoldersByName(MERGE_FOLDER_NAME); return it.hasNext() ? it.next() : DriveApp.createFolder(MERGE_FOLDER_NAME); });
}
// ── 시험용: 브라우저가 드라이브로 직접 올릴 수 있게 '이어 올리기 주소'만 만들어 준다 (Origin 을 함께 등록해야 브라우저가 직접 올릴 수 있다)
function actionMergeSession_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || '').replace(/[^A-Za-z0-9_-]/g, ''), kind = p.kind === 'student' ? 'student' : 'teacher', totalBytes = parseInt(p.totalBytes, 10);
  const origin = String(p.origin || '');
  if (!id || !(totalBytes > 0) || !/^https:\/\/[A-Za-z0-9.-]+$/.test(origin)) return { ok: false, error: '잘못된 요청이에요.' };
  if (p.finish) {      // 올리기가 끝난 뒤: 방금 올라온 파일만 남기고 같은 이름의 예전 파일은 지운다
    const newId = String(p.fileId || ''), f0 = DriveApp.getFileById(newId), same = mergeFolder_().getFilesByName(id + '__' + kind + '.pdf');
    while (same.hasNext()) { const f = same.next(); if (f.getId() !== newId) f.setTrashed(true); }
    return { ok: true, size: f0.getSize() };
  }
  try {
    const res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
      method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': 'application/pdf', 'X-Upload-Content-Length': String(totalBytes), Origin: origin },
      payload: JSON.stringify({ name: id + '__' + kind + '.pdf', parents: [mergeFolder_().getId()], mimeType: 'application/pdf', description: JSON.stringify({ name: String(p.name || ''), date: new Date().toISOString() }) })
    });
    const hd = res.getAllHeaders(), loc = hd['Location'] || hd['location'];
    if (res.getResponseCode() !== 200 || !loc) return { ok: false, error: '세션 만들기 실패 ' + res.getResponseCode() + ' ' + String(res.getContentText()).slice(0, 160) };
    return { ok: true, url: loc };
  } catch (e) { return { ok: false, error: '세션 만들기 오류: ' + e }; }
}
// 구글 드라이브에서 바로 받을 때 보기 좋은 파일 이름이 되도록, 합본을 '내려받기용' 폴더에 사람이 읽는 이름으로 복사해 준다(원본 파일 이름은 그대로 둔다)
function actionMergeDlCopy_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const fid = String(p.fileId || ''); if (!fid) return { ok: false, error: '잘못된 요청이에요.' };
  const nice = String(p.name || '교재').replace(/[\\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) + '.pdf';
  try {
    const folder = mergeFolder_(), sub = (function () { const it = folder.getFoldersByName('내려받기용'); return it.hasNext() ? it.next() : folder.createFolder('내려받기용'); })();
    const same = sub.getFilesByName(nice); while (same.hasNext()) same.next().setTrashed(true);
    const old = sub.getFiles(), lim = Date.now() - 24 * 3600 * 1000; while (old.hasNext()) { const f = old.next(); if (f.getDateCreated().getTime() < lim) f.setTrashed(true); }
    const c = DriveApp.getFileById(fid).makeCopy(nice, sub);
    return { ok: true, fileId: c.getId() };
  } catch (e) { return { ok: false, error: '복사하지 못했어요: ' + e }; }
}
function actionMergeUpload_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || '').replace(/[^A-Za-z0-9_-]/g, ''), kind = p.kind === 'student' ? 'student' : 'teacher';
  const idx = parseInt(p.idx, 10), total = parseInt(p.total, 10);
  if (!id || !(total >= 1) || !(idx >= 0 && idx < total)) return { ok: false, error: '잘못된 요청이에요.' };
  const folder = mergeFolder_();
  // ── 큰 파일 방식: 드라이브 이어 올리기(resumable)로 조각을 바로 이어 붙인다. 서버가 파일 전체를 메모리에 모으지 않아서 100MB가 넘어도 된다.
  const totalBytes = parseInt(p.totalBytes, 10);
  if (totalBytes > 0 && p.mode !== 'legacy') {
    try {
      const propKey = 'UP_' + id + '_' + kind, props = PropertiesService.getScriptProperties(), token = ScriptApp.getOAuthToken();
      if (idx === 0) {
        const res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
          method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
          headers: { Authorization: 'Bearer ' + token, 'X-Upload-Content-Type': 'application/pdf', 'X-Upload-Content-Length': String(totalBytes) },
          payload: JSON.stringify({ name: id + '__' + kind + '.pdf', parents: [folder.getId()], mimeType: 'application/pdf', description: JSON.stringify({ name: String(p.name || ''), date: new Date().toISOString() }) })
        });
        const hd = res.getAllHeaders(), loc = hd['Location'] || hd['location'];
        if (res.getResponseCode() !== 200 || !loc) return { ok: false, error: 'RESUMABLE_FAIL ' + res.getResponseCode() + ' ' + String(res.getContentText()).slice(0, 160) };
        props.setProperty(propKey, loc);
      }
      const loc = props.getProperty(propKey); if (!loc) return { ok: false, error: '올리기 세션이 없어요. 처음부터 다시 올려 주세요.' };
      const bytes = Utilities.base64Decode(String(p.data || '')), start = parseInt(p.start, 10), end = start + bytes.length - 1;
      const r = UrlFetchApp.fetch(loc, { method: 'put', contentType: 'application/octet-stream', muteHttpExceptions: true, followRedirects: false, headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + totalBytes }, payload: bytes });
      const code = r.getResponseCode();
      if (code === 308) return { ok: true, done: false };
      if (code !== 200 && code !== 201) return { ok: false, error: '드라이브에 올리지 못했어요(' + code + ') ' + String(r.getContentText()).slice(0, 160) };
      // 마지막 조각까지 모두 도착: 방금 만든 파일만 남기고 같은 이름의 예전 파일은 지운다
      const newId = JSON.parse(r.getContentText()).id, same = folder.getFilesByName(id + '__' + kind + '.pdf');
      while (same.hasNext()) { const f = same.next(); if (f.getId() !== newId) f.setTrashed(true); }
      props.deleteProperty(propKey);
      return { ok: true, done: true, size: DriveApp.getFileById(newId).getSize() };
    } catch (e) { return { ok: false, error: 'RESUMABLE_FAIL ' + e }; }
  }
  // ── 예전 방식(작은 파일): 조각 파일을 모아 한 PDF로
  // 첫 조각이면 예전에 올리다 만 조각을 먼저 치운다 (남은 조각이 새 조각과 섞여 파일이 깨지는 것을 막는다)
  try {
    if (idx === 0) { driveRetry_(function () { const st = folder.searchFiles("title contains '__chunk__" + id + '_' + kind + "_'"); while (st.hasNext()) st.next().setTrashed(true); }); }
    driveRetry_(function () { folder.createFile('__chunk__' + id + '_' + kind + '_' + ('000' + idx).slice(-3) + '.txt', String(p.data || ''), MimeType.PLAIN_TEXT); });
  } catch (e) { return { ok: false, error: '조각 저장 단계 오류: ' + e }; }
  if (idx < total - 1) return { ok: true, done: false };
  // 마지막 조각: 모아서 한 PDF로
  const bytes = [];
  const names = [];
  for (let i = 0; i < total; i++) names.push('__chunk__' + id + '_' + kind + '_' + ('000' + i).slice(-3) + '.txt');
  const files = [];
  for (let i = 0; i < total; i++) {
    const it = folder.getFilesByName(names[i]);
    if (!it.hasNext()) return { ok: false, error: '올리다 만 조각이 있어요. 다시 올려 주세요.' };
    files.push(it.next());
  }
  files.forEach(function (f) { const b = Utilities.base64Decode(f.getBlob().getDataAsString()); for (let k = 0; k < b.length; k++) bytes.push(b[k]); });
  // 새 파일을 먼저 만든 뒤에 예전 파일을 지운다 (만들다 실패해도 예전 파일은 남는다)
  const oldFiles = []; const old = folder.getFilesByName(id + '__' + kind + '.pdf'); while (old.hasNext()) oldFiles.push(old.next());
  const out = folder.createFile(Utilities.newBlob(bytes, 'application/pdf', id + '__' + kind + '.pdf'));
  oldFiles.forEach(function (f) { f.setTrashed(true); });
  out.setDescription(JSON.stringify({ name: String(p.name || ''), date: new Date().toISOString() }));
  files.forEach(function (f) { f.setTrashed(true); });
  return { ok: true, done: true, size: bytes.length };
}
// 강사용 합본의 목차를 고쳤다는 표시(고친 날짜·학생 쪽수 포함 여부)를 서버 파일 설명에 적어 둔다. 파일을 새로 올리면 표시는 사라진다.
function actionMergeMark_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || '').replace(/[^A-Za-z0-9_-]/g, ''), kind = p.kind === 'student' ? 'student' : 'teacher';
  if (!id) return { ok: false, error: '잘못된 요청이에요.' };
  const it = mergeFolder_().getFilesByName(id + '__' + kind + '.pdf'); let f = null, best = 0;
  while (it.hasNext()) { const x = it.next(); if (x.getLastUpdated().getTime() >= best) { best = x.getLastUpdated().getTime(); f = x; } }
  if (!f) return { ok: false, error: '서버에 그 파일이 없어요.' };
  let meta = {}; try { meta = JSON.parse(f.getDescription() || '{}'); } catch (e) {}
  meta.toc = { fixed: !!p.fixed, student: !!p.student, sections: Number(p.sections) || 0, at: new Date().toISOString() };
  f.setDescription(JSON.stringify(meta));
  return { ok: true, size: f.getSize(), updated: f.getLastUpdated().toISOString() };
}
function actionMergeList_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  // 폴더 전체를 훑지 않고 합본 PDF만 찾는다 (올리다 만 조각 파일이 많이 쌓여 있어도 느려지지 않게)
  const folder = mergeFolder_(), by = {};
  ['__teacher.pdf', '__student.pdf'].forEach(function (suf) {
    const it = folder.searchFiles("title contains '" + suf + "'");
    while (it.hasNext()) {
      const f = it.next(), m = f.getName().match(/^([A-Za-z0-9_-]+)__(teacher|student)\.pdf$/); if (!m) continue;
      let meta = {}; try { meta = JSON.parse(f.getDescription() || '{}'); } catch (e) {}
      const r = by[m[1]] = by[m[1]] || { id: m[1], name: meta.name || m[1], date: meta.date || f.getDateCreated().toISOString() };
      r[m[2]] = { fileId: f.getId(), size: f.getSize(), updated: f.getLastUpdated().toISOString(), toc: meta.toc || null };
    }
  });
  return { ok: true, merges: Object.keys(by).map(function (k) { return by[k]; }) };
}
// 올리다 만 임시 조각 파일 정리 (2시간 넘게 남아 있는 것만 지운다)
function actionMergeCleanup_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.count) { let c = 0; const ci = mergeFolder_().searchFiles("title contains '__chunk__'"), t1 = Date.now(); while (ci.hasNext() && Date.now() - t1 < 25000) { ci.next(); c++; } return { ok: true, total: c, partial: ci.hasNext() }; }
  const folder = mergeFolder_(), it = folder.searchFiles("title contains '__chunk__'"), limit = p.all ? Date.now() + 1000 : Date.now() - 2 * 3600 * 1000; let n = 0, t0 = Date.now();      // all: 지금 올리는 것이 없을 때 모든 임시 조각 정리
  while (it.hasNext() && Date.now() - t0 < 6000) { const f = it.next(); if (f.getDateCreated().getTime() < limit) { f.setTrashed(true); n++; } }
  return { ok: true, removed: n };
}
function actionMergeGetPart_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const fileId = String(p.fileId || '');
  const size0 = Math.max(100000, Math.min(parseInt(p.partSize, 10) || 1000000, 3000000)), part0 = parseInt(p.part, 10) || 0;
  try {      // 큰 파일도 되게: 파일 전체를 메모리에 올리지 않고 필요한 구간만 받는다
    const fsz = DriveApp.getFileById(fileId).getSize(), a = part0 * size0, b = Math.min(fsz, (part0 + 1) * size0) - 1;
    if (fsz > 0 && a <= b) {
      const rr = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + a + '-' + b }, muteHttpExceptions: true });
      if (rr.getResponseCode() === 206 || rr.getResponseCode() === 200) { const by = rr.getContent(); if (by.length === b - a + 1) return { ok: true, total: Math.ceil(fsz / size0), base64: Utilities.base64Encode(by) }; }
    }
  } catch (e) {}
  const f = DriveApp.getFileById(fileId), all = f.getBlob().getBytes();
  const size = size0, part = part0;
  const total = Math.ceil(all.length / size);
  return { ok: true, total: total, base64: Utilities.base64Encode(all.slice(part * size, Math.min(all.length, (part + 1) * size))) };
}
function actionMergeDelete_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const id = String(p.id || '').replace(/[^A-Za-z0-9_-]/g, ''); if (!id) return { ok: false, error: '잘못된 요청이에요.' };
  const folder = mergeFolder_();
  // kind 를 주면 그 쪽(teacher/student) 파일만, 안 주면 둘 다 지운다
  const only = (p.kind === 'teacher' || p.kind === 'student') ? [p.kind] : ['teacher', 'student'];
  only.forEach(function (k) { const it = folder.getFilesByName(id + '__' + k + '.pdf'); while (it.hasNext()) it.next().setTrashed(true); });
  return { ok: true, kindAware: true };
}

// 사진(스캔) 시험지의 글자 읽기 결과를 시험지별로 보관한다 → 다른 컴퓨터에서 영역 조정을 열어도 다시 읽지 않는다.
// 「OcrCache」 시트에 (시험 id, 조각 번호, 글자 덩어리)로 나눠 저장한다 (한 칸 5만 글자 제한 때문에 4만 글자씩 나눔).
const OCR_CACHE_SHEET_ = 'OcrCache';
function actionGetExamOcr_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(OCR_CACHE_SHEET_);
  if (!sh || sh.getLastRow() < 2) return { ok: true, text: '' };
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().filter(function (r) { return String(r[0]) === String(p.id); });
  rows.sort(function (a, b) { return Number(a[1]) - Number(b[1]); });
  return { ok: true, text: rows.map(function (r) { return String(r[2]); }).join('') };
}
function actionSaveExamOcr_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const text = String(p.text || ''), id = String(p.id || '');
  if (!id || !text) return { ok: false, error: '내용이 없어요.' };
  if (text.length > 400000) return { ok: false, error: '글자 읽기 결과가 너무 커요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ensureSheet_(ss, OCR_CACHE_SHEET_, ['id', 'part', 'text']);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const last = sh.getLastRow();
    if (last >= 2) { const ids = sh.getRange(2, 1, last - 1, 1).getValues(); for (let i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === id) sh.deleteRow(i + 2); }
    const rows = []; for (let i = 0, k = 0; i < text.length; i += 40000, k++) rows.push([id, k, text.substring(i, i + 40000)]);
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 3).setValues(rows);
  } finally { lock.releaseLock(); }
  return { ok: true };
}
function actionGetExamPdf_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const fileId = found.row[4];
  if (!fileId) return { ok: false, error: '시험지 PDF 파일을 찾을 수 없어요.' };
  let bytes;
  try { bytes = DriveApp.getFileById(fileId).getBlob().getBytes(); }
  catch (e) { return { ok: false, error: '드라이브에서 PDF를 읽지 못했어요. (파일이 지워졌을 수 있어요)' }; }
  if (bytes.length > 30 * 1024 * 1024) return { ok: false, error: 'PDF가 너무 커서(30MB 초과) 불러올 수 없어요.' };
  return { ok: true, base64: Utilities.base64Encode(bytes) };
}


// 문제은행에 이미 있는 분류(학년·단원·구분·학교)와 문항 수. 가져오기 화면의 자동완성 후보로 쓴다.
// (문항 전체를 내려받지 않아서 listQuestions보다 가볍다)
function actionListTaxonomy_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sheet = questionsSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return { ok: true, taxonomy: [] };
  const data = sheet.getRange(2, 1, last - 1, 16).getValues();
  const seen = {}, out = [];
  data.forEach(function (r) {
    const grade = String(r[12] || ''), unit = String(r[1] || ''), kind = normKind_(r[13]), school = String(r[14] || '');
    const key = [grade, unit, kind, school].join('\u0001');
    if (!seen[key]) { seen[key] = { grade: grade, unit: unit, kind: kind, school: school, count: 0 }; out.push(seen[key]); }
    seen[key].count++;
  });
  return { ok: true, taxonomy: out };
}


// ────────────── 과학 목차 (단원 이름 목록; 문제 단원 분류의 기준) ──────────────
function actionGetToc_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const raw = PropertiesService.getScriptProperties().getProperty('TOC_TEXT') || '';
  return { ok: true, text: raw };
}

function actionSetToc_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const text = String(p.text || '');
  if (text.length > 8500) return { ok: false, error: '목차가 너무 길어요(8,500자까지). 키워드를 줄여주세요.' };
  PropertiesService.getScriptProperties().setProperty('TOC_TEXT', text);
  return { ok: true };
}


// ────────────── 시험 예약 · 알림 ──────────────
// 시험 예약: (시험, 학생 이름, 제출 기한). 학생이 제출하면 '제출', 기한이 지나도 안 내면 '미제출'로 바뀌고 선생님께 알려요.
const ASSIGN_HEADERS = ['id', 'examId', 'studentName', 'deadline', 'createdAt', 'status', 'notifiedAt', 'submittedAt', 'remindedAt', 'remind1At', 'remind2At'];
function assignSheet_() { const sh = ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), SHEET_ASSIGN, ASSIGN_HEADERS); if (sh.getMaxColumns() < ASSIGN_HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), ASSIGN_HEADERS.length - sh.getMaxColumns()); if (!sh.getRange(1, 9).getValue()) sh.getRange(1, 9).setValue('remindedAt'); if (!sh.getRange(1, 10).getValue()) sh.getRange(1, 10).setValue('remind1At'); if (!sh.getRange(1, 11).getValue()) sh.getRange(1, 11).setValue('remind2At'); return sh; }
function nameKey_(n) { return String(n === undefined || n === null ? '' : n).replace(/\s+/g, '').toLowerCase(); }
function fmtKst_(iso) { try { return Utilities.formatDate(new Date(iso), 'Asia/Seoul', 'M/d(E) HH:mm'); } catch (e) { return String(iso); } }
function alertSettings_() {
  const pr = PropertiesService.getScriptProperties();
  let email = pr.getProperty('ALERT_EMAIL') || '';
  if (!email) { try { email = Session.getEffectiveUser().getEmail() || ''; } catch (e) {} }
  return { email: email, notifySubmit: pr.getProperty('ALERT_SUBMIT') !== 'off', notifyMiss: pr.getProperty('ALERT_MISS') !== 'off' };
}
let LAST_MAIL_ERR = '';
function sendAlertMail_(subject, body) {
  LAST_MAIL_ERR = '';
  const st = alertSettings_();
  if (!st.email) { LAST_MAIL_ERR = '받을 이메일 주소가 없어요.'; return false; }
  try { MailApp.sendEmail({ to: st.email, subject: subject, body: body, name: '자동채점 시스템' }); return true; } catch (e) { LAST_MAIL_ERR = String(e && e.message ? e.message : e); return false; }
}
function examTitleOf_(ss, examId) {
  const f = findExamRow_(ss.getSheetByName(SHEET_EXAMS), examId);
  return f ? String(f.row[1]) : '(삭제된 시험)';
}

// 학생이 제출한 직후: 예약 상태 갱신 + 선생님께 이메일
function afterSubmit_(ss, found, p, score, objective, score100) {
  const title = String(found.row[1]), name = String(p.studentName || '이름없음');
  const now = new Date();
  const sh = assignSheet_(), last = sh.getLastRow();
  let reserved = false, late = false;
  if (last >= 2) {
    const data = sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues();
    for (let i = 0; i < data.length; i++) {
      const r = data[i];
      if (String(r[1]) !== String(p.id) || nameKey_(r[2]) !== nameKey_(name)) continue;
      if (String(r[5]) === 'done' || String(r[5]) === 'late') continue;
      reserved = true;
      const isLate = now.getTime() > new Date(r[3]).getTime();
      if (isLate) late = true;
      sh.getRange(i + 2, 6).setValue(isLate ? 'late' : 'done');
      sh.getRange(i + 2, 8).setValue(now.toISOString());
      break;
    }
  }
  let lowText = '';
  try {      // 낮은 점수: 70점 미만이거나, 이 학생의 바로 전 시험보다 20점 이상 떨어졌을 때
    if (objective > 0) {
      const shS = ss.getSheetByName(SHEET_SCORES), lnS = shS.getLastRow(), st0 = Math.max(2, lnS - 399), sd = [[]].concat(lnS >= 2 ? shS.getRange(st0, 1, lnS - st0 + 1, 7).getValues() : []), kk = nameKey_(name);      // 최근 400줄만 본다 (기록이 많아도 알림이 늦지 않게)
      let skipped = false, prev = null;
      for (let i = sd.length - 1; i >= 1; i--) { if (nameKey_(sd[i][1]) !== kk) continue; if (!skipped) { skipped = true; continue; } prev = (sd[i][6] === '' || sd[i][6] === undefined) ? score100_(Number(sd[i][3]), Number(sd[i][4])) : Number(sd[i][6]); break; }
      const bits = [];
      if (score100 < 70) bits.push('70점 미만');
      if (prev !== null && prev - score100 >= 20) bits.push('지난 시험보다 ' + (prev - score100) + '점 하락');
      lowText = bits.join(' · ');
    }
  } catch (e) {}
  // 선생님 알림을 가장 먼저(느린 분석보다 앞서) 보낸다 — 반복 오답 문구는 뒤쪽 이메일에 들어간다.
  let early = false; try { early = !!CacheService.getScriptCache().get('ep_' + String(p.id) + '|' + name); } catch (e) {}
  if (early) {      // 이미 제출 직후에 알림을 보냈으면 중복으로 보내지 않는다 (점수 하락 알림은 따로 보내지 않는다)
  } else try { pushToTeacher_((lowText ? '📉 ' : '📝 ') + name + ' 학생 제출 · ' + score100 + '점' + (lowText ? ' (' + lowText + ')' : ''), title + '\n' + score + '/' + objective + (late ? ' · 기한 지남' : ''), '?sub=' + encodeURIComponent(String(p.id)) + '&stu=' + encodeURIComponent(name)); } catch (e) {}
  let repText = '';
  try {
    const wk = weakOfStudent_(ss, name); repText = weakText_(wk, title);
    if (!repText && wk.weakUnits.length) repText = weakText_({ repeatQ: [], weakUnits: wk.weakUnits }, '');
    if (repText) pushToStudent_(name, '🔁 반복해서 틀리는 문제가 있어요', repText + ' — 앱에서 「틀린 것 다시 풀기」를 해 보세요');
  } catch (e) {}
  try { if (objective > 0) pushToStudent_(name, '✅ 채점 결과: ' + score100 + '점', title + ' · ' + score + '/' + objective + '개 정답' + (objective - score > 0 ? ' · 틀린 문제 ' + (objective - score) + '개는 「틀린 것 다시 풀기」에서 복습해요' : ' · 모두 맞았어요! 🎉')); } catch (e) {}
  if (alertSettings_().notifySubmit) {
    sendAlertMail_('[자동채점] ' + name + ' 학생이 시험을 제출했어요' + (late ? ' (기한 지남)' : '') + (repText ? ' ⚠️ 반복 오답' : ''),
      name + ' 학생이 「' + title + '」을 제출했어요.\n점수: ' + score + '/' + objective + ' (' + score100 + '점)' + (reserved ? (late ? '\n※ 예약한 기한이 지난 뒤에 제출했어요.' : '\n※ 예약한 기한 안에 제출했어요.') : '') + '\n제출 시각: ' + fmtKst_(now.toISOString()) + (lowText ? '\n📉 낮은 점수: ' + lowText : '') + (repText ? '\n⚠️ 반복 오답: ' + repText : ''));
  }
}

function actionCreateAssignments_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.examId)) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const dl = new Date(p.deadline);
  if (isNaN(dl.getTime())) return { ok: false, error: '기한이 올바르지 않아요.' };
  const names = (p.students || []).map(function (n) { return String(n).trim(); }).filter(Boolean);
  if (!names.length) return { ok: false, error: '학생 이름을 한 명 이상 적어 주세요.' };
  const sh = assignSheet_(), now = new Date().toISOString(), rows = [];
  const exist = {};
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 3).getValues().forEach(function (r) { exist[String(r[1]) + '|' + nameKey_(r[2])] = 1; });
  let skipped = 0;
  names.forEach(function (n, i) {
    const k = String(p.examId) + '|' + nameKey_(n);
    if (exist[k]) { skipped++; return; }
    exist[k] = 1;
    rows.push(['a' + Date.now().toString(36) + i + Math.random().toString(36).slice(2, 5), p.examId, n, dl.toISOString(), now, 'wait', '', '', '', '', '']);
  });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, ASSIGN_HEADERS.length).setValues(rows);
  try { const ttl = examTitleOf_(ss, p.examId); rows.forEach(function (r) { pushToStudent_(r[2], '📝 새 시험이 예약됐어요', ttl + ' · ' + fmtKst_(r[3]) + '까지 제출'); }); } catch (e) {}
  return { ok: true, added: rows.length, skipped: skipped };
}

// 상태: 이미 제출한 학생이면 예약 이후 제출 기록으로 보정해서 돌려준다
function actionListAssignments_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = assignSheet_(), last = sh.getLastRow();
  const out = [];
  if (last >= 2) {
    const titleOf = {};
    fillTitleOf_(ss, titleOf);
    const lastSub = {};      // 시험·학생별 가장 최근 제출: 점수와 보낸 멘트 (예약 알림 화면에서 바로 피드백을 보내기 위해)
    try { const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(); for (let i = 1; i < sd.length; i++) lastSub[String(sd[i][0]) + '|' + nameKey_(sd[i][1])] = { score100: sd[i][6], subAt: (sd[i][5] instanceof Date) ? sd[i][5].toISOString() : String(sd[i][5]), feedback: String(sd[i][12] || '') }; } catch (e) {}
    sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
      const ls = lastSub[String(r[1]) + '|' + nameKey_(r[2])] || null;
      out.push({ score100: ls ? ls.score100 : '', subAt: ls ? ls.subAt : '', feedback: ls ? ls.feedback : '', id: r[0], examId: r[1], examTitle: titleOf[String(r[1])] || '(삭제된 시험)', studentName: r[2], deadline: r[3], createdAt: r[4], status: String(r[5] || 'wait'), notifiedAt: r[6], submittedAt: r[7] });
    });
  }
  out.sort(function (a, b) { return String(b.deadline).localeCompare(String(a.deadline)); });
  return { ok: true, assignments: out };
}

function actionDeleteAssignment_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = assignSheet_(), last = sh.getLastRow();
  if (last < 2) return { ok: true, removed: 0 };
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === String(p.id)) { sh.deleteRow(i + 2); return { ok: true, removed: 1 }; }
  return { ok: true, removed: 0 };
}

function actionGetAlertSettings_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const st = alertSettings_();
  let trig = false;
  try { trig = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'checkDeadlines_'; }); } catch (e) {}
  let lm = null; try { lm = JSON.parse(PropertiesService.getScriptProperties().getProperty('LAST_MISS_MAIL') || 'null'); } catch (e) {}
  return { ok: true, email: st.email, notifySubmit: st.notifySubmit, notifyMiss: st.notifyMiss, triggerOn: trig, lastMissMail: lm, backupOn: hasTrigger_('autoBackup_') };
}

function actionSetAlertSettings_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const pr = PropertiesService.getScriptProperties();
  if (p.email !== undefined) {
    const e = String(p.email).trim();
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { ok: false, error: '이메일 주소가 올바르지 않아요.' };
    pr.setProperty('ALERT_EMAIL', e);
  }
  if (p.notifySubmit !== undefined) pr.setProperty('ALERT_SUBMIT', p.notifySubmit ? 'on' : 'off');
  if (p.notifyMiss !== undefined) pr.setProperty('ALERT_MISS', p.notifyMiss ? 'on' : 'off');
  let sent = false;
  if (p.test) sent = sendAlertMail_('[자동채점] 알림 메일 테스트', '이 메일이 보이면 알림 메일이 잘 가는 거예요.');
  return { ok: true, testSent: sent, testError: sent ? '' : LAST_MAIL_ERR };
}

// 앱 안 알림: since(ISO) 이후 새 제출 + 기한이 지난 미제출
function actionListAlerts_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  checkDeadlines_();      // 트리거가 없어도, 앱을 열 때마다 기한이 지난 것을 바로 반영한다
  ensureDailyReview_();
  const since = p.since ? new Date(p.since).getTime() : 0;
  const titleOf = {};
  fillTitleOf_(ss, titleOf);
  const recent = [];
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  for (let i = sd.length - 1; i >= 1 && recent.length < 50; i--) {
    const t = new Date(sd[i][5]).getTime();
    if (!(t > since)) { if (since) break; }
    recent.push({ examId: sd[i][0], examTitle: titleOf[String(sd[i][0])] || '(삭제된 시험)', studentName: sd[i][1], score: sd[i][3], total: sd[i][4], score100: sd[i][6], submittedAt: sd[i][5], feedback: String(sd[i][12] || '') });
  }
  const missed = [];
  const sh = assignSheet_(), last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
    if (String(r[5]) === 'missed') missed.push({ id: r[0], examId: r[1], examTitle: titleOf[String(r[1])] || '(삭제된 시험)', studentName: r[2], deadline: r[3] });
  });
  return { ok: true, recent: recent, missed: missed, now: new Date().toISOString() };
}

// 기한이 지났는데 제출하지 않은 예약 → '미제출'로 바꾸고 선생님께 메일 1통 (10분마다 자동 실행 + 앱을 열 때)
function checkDeadlines_() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    try { hwRemind_(); } catch (e) {}      // 숙제 마감 알림 (시험 예약이 없어도 돈다)
    const sh = assignSheet_(), last = sh.getLastRow();
    if (last < 2) return;
    const data = sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues();
    const now = Date.now(), nowIso = new Date().toISOString(), newly = [];
    let scores = null;
    for (let i = 0; i < data.length; i++) {
      const r = data[i];
      if (String(r[5]) !== 'wait' || !(new Date(r[3]).getTime() < now)) continue;
      if (!scores) scores = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
      let sub = null;      // 앱 밖에서 제출 기록이 이미 있으면 제출로 본다
      for (let k = scores.length - 1; k >= 1; k--) if (String(scores[k][0]) === String(r[1]) && nameKey_(scores[k][1]) === nameKey_(r[2]) && new Date(scores[k][5]).getTime() >= new Date(r[4]).getTime()) { sub = scores[k][5]; break; }
      if (sub) { sh.getRange(i + 2, 6).setValue(new Date(sub).getTime() > new Date(r[3]).getTime() ? 'late' : 'done'); sh.getRange(i + 2, 8).setValue(String(sub)); continue; }
      sh.getRange(i + 2, 6).setValue('missed'); sh.getRange(i + 2, 7).setValue(nowIso);
      newly.push({ name: r[2], exam: examTitleOf_(ss, r[1]), deadline: r[3] });
    }
    try { if (newly.length) pushToTeacher_('⏰ 미제출 학생 ' + newly.length + '명', newly.slice(0, 6).map(function (x) { return x.name + ' — ' + x.exam; }).join('\n') + (newly.length > 6 ? '\n외 ' + (newly.length - 6) + '명' : '')); } catch (e) {}
    try { newly.forEach(function (x) { pushToStudent_(x.name, '⏰ 제출 기한이 지났어요', x.exam + ' · 지금 바로 제출해 주세요'); }); } catch (e) {}
    try { remindSoon_(sh, data, ss); } catch (e) {}
    try { deadlineSummary_(ss, sh); } catch (e) {}
    if (newly.length && alertSettings_().notifyMiss) {
      const okMail = sendAlertMail_('[자동채점] 기한 안에 제출하지 않은 학생 ' + newly.length + '명',
        newly.map(function (x) { return '· ' + x.name + ' — ' + x.exam + ' (기한 ' + fmtKst_(x.deadline) + ')'; }).join('\n') + '\n\n앱의 「시험 예약·알림」에서 카카오톡 안내 문구를 복사해 보낼 수 있어요.');
      PropertiesService.getScriptProperties().setProperty('LAST_MISS_MAIL', JSON.stringify({ at: nowIso, ok: !!okMail, err: LAST_MAIL_ERR, n: newly.length }));
    } else if (newly.length) {
      PropertiesService.getScriptProperties().setProperty('LAST_MISS_MAIL', JSON.stringify({ at: nowIso, ok: false, err: '「기한이 지났는데 안 낸 학생이 있으면 메일 받기」가 꺼져 있어요.', n: newly.length }));
    }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
}

// 마감 요약: 같은 시험·같은 기한의 예약이 모두 정리(제출/기한 지남)되면 선생님께 한 번만 알려 준다 (최근 24시간 안에 마감된 것만)
function deadlineSummary_(ss, sh) {
  const last = sh.getLastRow(); if (last < 2) return;
  const pr = PropertiesService.getScriptProperties(), done = safeJson_(pr.getProperty('SUMMARIZED'), []);
  const rows = sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues(), now = Date.now(), groups = {};
  rows.forEach(function (r) { const dl = new Date(r[3]).getTime(); if (!r[1] || isNaN(dl) || dl > now || now - dl > 24 * 3600 * 1000) return; const k = r[1] + '|' + r[3]; (groups[k] = groups[k] || []).push(r); });
  const keys = Object.keys(groups).filter(function (k) { return done.indexOf(k) < 0 && groups[k].every(function (r) { return String(r[5]) !== 'wait'; }); });
  if (!keys.length) return;
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  keys.forEach(function (k) {
    const g = groups[k], examId = k.split('|')[0], title = examTitleOf_(ss, examId), scores = [], miss = [];
    g.forEach(function (r) {
      if (String(r[5]) === 'missed') { miss.push(r[2]); return; }
      for (let i = sd.length - 1; i >= 1; i--) if (String(sd[i][0]) === String(examId) && nameKey_(sd[i][1]) === nameKey_(r[2])) { scores.push((sd[i][6] === '' || sd[i][6] === undefined) ? score100_(Number(sd[i][3]), Number(sd[i][4])) : Number(sd[i][6])); break; }
    });
    const avg = scores.length ? Math.round(scores.reduce(function (a, b) { return a + b; }, 0) / scores.length) : null;
    pushToTeacher_('📋 마감: ' + title, g.length + '명 중 ' + (g.length - miss.length) + '명 제출' + (avg !== null ? ' · 평균 ' + avg + '점' : '') + (miss.length ? '\n미제출: ' + miss.slice(0, 8).join(', ') + (miss.length > 8 ? ' 외 ' + (miss.length - 8) + '명' : '') : '\n전원 제출 🎉'));
    done.push(k);
  });
  pr.setProperty('SUMMARIZED', JSON.stringify(done.slice(-150)));
}
function actionResendMissMail_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = assignSheet_(), last = sh.getLastRow(), list = [];
  if (last >= 2) sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
    if (String(r[5]) === 'missed') list.push('· ' + r[2] + ' — ' + examTitleOf_(ss, r[1]) + ' (기한 ' + fmtKst_(r[3]) + ')');
  });
  if (!list.length) return { ok: true, sent: false, error: '미제출 학생이 없어요.' };
  const ok = sendAlertMail_('[자동채점] 미제출 학생 ' + list.length + '명 (다시 보내기)', list.join('\n'));
  PropertiesService.getScriptProperties().setProperty('LAST_MISS_MAIL', JSON.stringify({ at: new Date().toISOString(), ok: !!ok, err: LAST_MAIL_ERR, n: list.length }));
  return { ok: true, sent: !!ok, error: ok ? '' : LAST_MAIL_ERR, n: list.length };
}

// 10분마다 checkDeadlines_ 를 실행하는 시간 트리거 (여러 번 눌러도 하나만 만든다)
function installAlertTrigger_() {
  const has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'checkDeadlines_'; });
  if (!has) ScriptApp.newTrigger('checkDeadlines_').timeBased().everyMinutes(10).create();
  return true;
}
function actionInstallAlertTrigger_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  try { installAlertTrigger_(); return { ok: true }; } catch (e) { return { ok: false, error: '자동 확인을 켜지 못했어요: ' + e.message }; }
}
// ▶ 편집기에서 이 함수를 한 번 실행해 권한을 허용하세요 (메일 보내기 · 자동 실행 권한)
function setupAlerts() {
  assignSheet_();
  installAlertTrigger_();
  ensureDailyReview_();
  if (!hasTrigger_('autoBackup_')) ScriptApp.newTrigger('autoBackup_').timeBased().onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(3).create();
  MailApp.getRemainingDailyQuota();
  Logger.log('알림 설정 완료. 이제 웹 앱을 새 버전으로 배포하세요.');
}


// ────────────── 반 명단 · 학생 화면의 제출 기한 ──────────────
function actionGetRosters_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), SHEET_ROSTER, ['className', 'students']), last = sh.getLastRow();
  const out = [];
  if (last >= 2) sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) {
    if (!String(r[0]).trim()) return;
    out.push({ name: String(r[0]), students: safeJson_(r[1], []) });
  });
  return { ok: true, rosters: out };
}
// 알림장 앱 학생 명단 (30분 캐시. 느린 외부 호출이라 반 명단과 따로 불러온다)
function actionNoticeRoster_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  try { const nn = noticeNames_(!!p.refresh); return nn.length ? { ok: true, roster: { name: '📒 알림장 전체', students: nn, auto: true } } : { ok: true, roster: null, noticeError: '알림장에서 학생을 찾지 못했어요' }; }
  catch (e) { return { ok: true, roster: null, noticeError: '알림장 연동 실패: ' + e.message }; }
}
function actionSetRosters_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), SHEET_ROSTER, ['className', 'students']);
  const list = (p.rosters || []).map(function (r) {
    const seen = {}, names = [];
    (r.students || []).forEach(function (n) { n = String(n).trim(); const k = nameKey_(n); if (n && !seen[k]) { seen[k] = 1; names.push(n); } });
    return [String(r.name || '').trim().slice(0, 40), JSON.stringify(names)];
  }).filter(function (r) { return r[0]; });
  const last = sh.getLastRow();
  if (last >= 2) sh.getRange(2, 1, last - 1, 2).clearContent();
  if (list.length) sh.getRange(2, 1, list.length, 2).setValues(list);
  return { ok: true, count: list.length };
}
// 학생 시험 화면용(로그인 없음): 이 시험에 예약된 이 학생의 제출 기한만 돌려준다
function actionGetDeadline_(p) {
  const key = nameKey_(p.studentName);
  if (!p.examId || !key) return { ok: true, deadline: '' };
  const sh = assignSheet_(), last = sh.getLastRow();
  if (last < 2) return { ok: true, deadline: '' };
  const rows = sh.getRange(2, 1, last - 1, ASSIGN_HEADERS.length).getValues();
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (String(r[1]) === String(p.examId) && nameKey_(r[2]) === key && (String(r[5]) === 'wait' || String(r[5]) === 'missed')) return { ok: true, deadline: r[3] };
  }
  return { ok: true, deadline: '' };
}


// ────────────── 학생용 앱 (이름 + 4자리 숫자로 로그인) ──────────────
const SHEET_STU = 'Students';
function stuSheet_() { return ensureSheet_(SpreadsheetApp.getActiveSpreadsheet(), SHEET_STU, ['name', 'salt', 'hash', 'createdAt', 'lastLogin', 'tokens', 'status']); }
function stuFind_(name) {
  const sh = stuSheet_(), last = sh.getLastRow(), key = nameKey_(name);
  if (last < 2 || !key) return null;
  const rows = sh.getRange(2, 1, last - 1, 7).getValues();
  for (let i = 0; i < rows.length; i++) if (nameKey_(rows[i][0]) === key) return { rowIndex: i + 2, row: rows[i] };
  return null;
}
function stuHash_(salt, pin, name) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + String(pin) + '|' + nameKey_(name));
  return bytes.map(function (b) { return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2); }).join('');
}
// 가입할 수 있는 학생 = 반 명단에 있거나 시험 예약에 이름이 있는 학생
function stuAllowed_(name) {
  const key = nameKey_(name); if (!key) return false;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const rs = ss.getSheetByName(SHEET_ROSTER);
  if (rs && rs.getLastRow() >= 2) {
    const rows = rs.getRange(2, 1, rs.getLastRow() - 1, 2).getValues();
    for (let i = 0; i < rows.length; i++) { const list = safeJson_(rows[i][1], []); for (let k = 0; k < list.length; k++) if (nameKey_(list[k]) === key) return true; }
  }
  const sh = assignSheet_();
  if (sh.getLastRow() >= 2) {
    const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues();
    for (let i = 0; i < rows.length; i++) if (nameKey_(rows[i][2]) === key) return true;
  }
  try { const nn = noticeNames_(); for (let i = 0; i < nn.length; i++) if (nameKey_(nn[i]) === key) return true; } catch (e) {}
  return false;
}
// 알림장 앱(Apps Script)의 학생 명단을 가져온다. 5분 동안 캐시. 주소는 스크립트 속성 NOTICE_URL로 바꿀 수 있다.
const NOTICE_URL_DEFAULT = 'https://script.google.com/macros/s/AKfycbypEPpo_ah7GwsKXHm7K8gnrWkhHtJcSyafLysb2_-5B5Wq9tf1rdc8NQXmG22YvOUg/exec';
function noticeNames_(force) {
  const cache = CacheService.getScriptCache();
  if (!force) { const c = cache.get('notice_names'); if (c) { try { return JSON.parse(c); } catch (e) {} } }
  const url = PropertiesService.getScriptProperties().getProperty('NOTICE_URL') || NOTICE_URL_DEFAULT;
  const res = UrlFetchApp.fetch(url + (url.indexOf('?') < 0 ? '?' : '&') + 'action=getData', { muteHttpExceptions: true, followRedirects: true });
  const d = JSON.parse(res.getContentText());
  const arr = d.students || (d.data && d.data.students) || [];
  const seen = {}, names = [];
  arr.forEach(function (x) { const n = String(typeof x === 'string' ? x : (x['이름'] || x.name || '')).trim(), k = nameKey_(n); if (n && !seen[k]) { seen[k] = 1; names.push(n); } });
  if (names.length) { try { cache.put('notice_names', JSON.stringify(names), 1800); } catch (e) {} }
  return names;
}

// ────────────── 통합 계정: 과학 연구소 대시보드·면접앱과 같은 가입 서버(ACCT)를 공용 계정 저장소로 쓴다 ──────────────
// 어느 앱에서 가입하든 같은 이름 + 같은 비밀번호로 채점기·대시보드·면접앱에 모두 로그인된다.
// 스크립트 속성 ACCT_KEY = 면접앱 앱스크립트의 APPROVE_KEY (넣어 두면 여기서 승인할 때 대시보드 쪽도 같이 승인됨)
const ACCT_URL_DEFAULT = 'https://script.google.com/macros/s/AKfycbz13PbCOXl3A-RcF-sPaFb1YTMpbqYALuBH5_0ITR3yUtbPJauXjQnnrCkZKUyvLmvv4w/exec';
function acctUrl_() { return PropertiesService.getScriptProperties().getProperty('ACCT_URL') || ACCT_URL_DEFAULT; }
// 스크립트 속성 설정이 번거로우면 아래 따옴표 안에 관리자 키(APPROVE_KEY)를 직접 적어도 된다 (저장소에는 비워 둔 채로 두세요)
const ACCT_KEY_DEFAULT = '';
function acctKey_() { return PropertiesService.getScriptProperties().getProperty('ACCT_KEY') || ACCT_KEY_DEFAULT; }
function acctHash_(name, pw) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(name).trim() + ':' + String(pw), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b < 0 ? b + 256 : b).toString(16)).slice(-2); }).join('');
}
function acctGet_(name) {
  try {
    const res = UrlFetchApp.fetch(acctUrl_() + '?action=getAcct&name=' + encodeURIComponent(String(name).trim()), { muteHttpExceptions: true, followRedirects: true });
    const j = JSON.parse(res.getContentText());
    if (j && j.ok && j.supported) return { exists: !!j.exists, hash: String(j.hash || ''), pending: String(j.status || '') === '대기' };
  } catch (e) {}
  return null;   // 서버에 못 닿음 (이때는 채점기 자체 계정만 쓴다)
}
function acctPost_(obj) {
  try { UrlFetchApp.fetch(acctUrl_(), { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify(obj), muteHttpExceptions: true, followRedirects: true }); return true; } catch (e) { return false; }
}
function acctApprove_(name) { const k = acctKey_(); if (k) acctPost_({ action: 'approve', name: String(name).trim(), key: k }); }
// 공용 계정에서 이미 승인된 학생이 올바른 비밀번호를 넣었으면 채점기 계정을 만들거나 맞춰 준다. 성공하면 true
function stuSyncFromAcct_(name, pin) {
  const a = acctGet_(name);
  if (!a || !a.exists || a.pending || a.hash !== acctHash_(name, pin)) return false;
  const sh = stuSheet_(), salt = Utilities.getUuid(), h = stuHash_(salt, pin, name), f = stuFind_(name);
  if (f) { sh.getRange(f.rowIndex, 2).setValue(salt); sh.getRange(f.rowIndex, 3).setValue(h); sh.getRange(f.rowIndex, 7).setValue('ok'); }
  else sh.appendRow([String(name).trim(), salt, h, new Date().toISOString(), '', '[]', 'ok']);
  return true;
}
// 채점기에만 있던 기존 학생이 로그인에 성공하면 공용 계정에도 올려 준다 (하루에 한 번만 확인)
function stuPushToAcct_(name, pin) {
  const cache = CacheService.getScriptCache(), ck = 'acctpush_' + nameKey_(name);
  if (cache.get(ck)) return;
  const a = acctGet_(name); if (!a) return;
  if (!a.exists) { acctPost_({ action: 'signup', name: String(name).trim(), hash: acctHash_(name, pin) }); acctApprove_(name); }
  cache.put(ck, '1', 21600);
}
// 이름·번호 확인. 5번 틀리면 10분 동안 잠근다.
function stuAuth_(p) {
  const key = nameKey_(p.name), pw = String(p.pin || '');
  if (!key || pw.length < 4 || pw.length > 40) return { ok: false, error: '이름과 비밀번호(4자 이상)를 입력해 주세요.' };
  const cache = CacheService.getScriptCache(), ck = 'stufail_' + key;
  if (Number(cache.get(ck) || 0) >= 5) return { ok: false, locked: true, error: '여러 번 틀려서 10분 동안 잠겼어요. 잠시 뒤에 다시 해 주세요. (급하면 선생님께 말씀드리세요)' };
  let f = stuFind_(p.name);
  const mine = f && String(f.row[6]) !== 'pending' && stuHash_(String(f.row[1]), pw, p.name) === String(f.row[2]);
  if (!mine) {
    if (stuSyncFromAcct_(p.name, pw)) f = stuFind_(p.name);          // 다른 앱에서 가입·승인했거나 비밀번호를 바꾼 경우
    else {
      if (!f) {
        const a = acctGet_(p.name);
        if (a && a.exists) {
          if (a.pending) return { ok: false, pending: true, error: '선생님이 승인하면 들어올 수 있어요. 조금만 기다려 주세요.' };
          cache.put(ck, String(Number(cache.get(ck) || 0) + 1), 600);
          return { ok: false, error: '이름 또는 비밀번호가 맞지 않아요.' };
        }
        return { ok: false, notRegistered: true, error: '아직 가입하지 않은 이름이에요.' };
      }
      if (String(f.row[6]) === 'pending') return { ok: false, pending: true, error: '선생님이 승인하면 들어올 수 있어요. 조금만 기다려 주세요.' };
      cache.put(ck, String(Number(cache.get(ck) || 0) + 1), 600);
      return { ok: false, error: '이름 또는 비밀번호가 맞지 않아요.' };
    }
  }
  cache.remove(ck);
  return { ok: true, display: String(f.row[0]), rowIndex: f.rowIndex };
}
// ── 학생 비밀번호 확인: 가입·승인된 학생 이름으로 답안 제출 / 기록 보기 / 다시 풀기를 하려면 그 학생의 비밀번호가 맞아야 한다 ──
// 가입하지 않은 이름은 예전처럼 비밀번호 없이 쓸 수 있다. 막히면 {ok:false, needPin:true}를 돌려주고, 통과하면 null.
function stuGuard_(p) {
  const name = String((p && p.studentName) || '').trim(); if (!nameKey_(name)) return null;
  const ck = 'stureg_' + nameKey_(name), cache = CacheService.getScriptCache();
  let reg = cache.get(ck);
  if (reg === null) {
    reg = '0';
    try {
      const f = stuFind_(name);
      if (f) { if (String(f.row[6]) !== 'pending') reg = '1'; }
      else { const a = acctGet_(name); if (a && a.exists && !a.pending) reg = '1'; }
    } catch (e) { reg = '0'; }
    if (reg === '1') cache.put(ck, '1', 300);
  }
  if (reg !== '1') return null;
  const pin = String(p.pin || '');
  if (pin.length < 4) return { ok: false, needPin: true, error: '이 이름은 가입한 학생이에요. 비밀번호를 입력해 주세요.' };
  const a = stuAuth_({ name: name, pin: pin });
  if (a.ok) { p.studentName = a.display; return null; }
  return { ok: false, needPin: true, locked: !!a.locked, error: a.error || '비밀번호가 맞지 않아요.' };
}
function actionStuClear_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const n = Number(p.n); if (!p.examId || !(n >= 1)) return { ok: false, error: '문항 정보가 없어요.' };
  const okFlag = !(p.ok === false || p.ok === 'false');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureSheet_(ss, okFlag ? 'Cleared' : 'ReviewFail', ['examId', 'name', 'n', 'at']).appendRow([String(p.examId), a.display, n, new Date().toISOString()]);
  return { ok: true };
}
function actionStuWeak_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const ck = 'sw_' + dataVer_() + '_' + nameKey_(a.display), hit = cacheGet_(ck); if (hit) return hit;
  const ss0 = SpreadsheetApp.getActiveSpreadsheet();
  const out = { ok: true, weak: weakOfStudent_(ss0, a.display), review: reviewProgress_(ss0, a.display) };
  cachePut_(ck, out, 300); return out;
}
function actionStuStatus_(p) {
  const name = String(p.name || '').trim();
  if (!nameKey_(name)) return { ok: false, error: '이름을 입력해 주세요.' };
  const f = stuFind_(name); return { ok: true, allowed: stuAllowed_(name), registered: !!f, pending: !!f && String(f.row[6]) === 'pending' };
}
function actionStuRegister_(p) {
  const name = String(p.name || '').trim(), pin = String(p.pin || '');
  if (!nameKey_(name)) return { ok: false, error: '이름을 입력해 주세요.' };
  if (pin.length < 4 || pin.length > 40) return { ok: false, error: '비밀번호는 4자 이상으로 정해 주세요.' };
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    if (stuFind_(name)) return { ok: false, error: '이미 가입한 이름이에요. 비밀번호를 잊었으면 선생님께 초기화를 부탁하세요.' };
    const ac = acctGet_(name);
    if (ac && ac.exists) return { ok: false, error: '다른 앱(과학 대시보드 등)에서 이미 가입한 이름이에요. 그때 정한 비밀번호로 로그인해 보세요.' };
    const salt = Utilities.getUuid();
    stuSheet_().appendRow([name, salt, stuHash_(salt, pin, name), new Date().toISOString(), '', '[]', 'pending']);
    acctPost_({ action: 'signup', name: name, hash: acctHash_(name, pin) });      // 대시보드·면접앱에서도 같은 계정으로 로그인되게
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  try { pushToTeacher_('🙋 가입 신청이 왔어요', name + ' 학생이 가입을 신청했어요' + (stuAllowed_(name) ? '' : '\n⚠️ 반/알림장 명단에 없는 이름이에요') + '\n앱의 「학생용 앱」에서 승인해 주세요'); } catch (e) {}
  return { ok: true, display: name, pending: true };
}
function actionStuLogin_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  stuSheet_().getRange(a.rowIndex, 5).setValue(new Date().toISOString());
  try { stuPushToAcct_(a.display, p.pin); } catch (e) {}
  return { ok: true, display: a.display };
}
// 학생 홈: 내게 예약된 시험(제출 기한), 전체 시험 목록, 내 제출 기록
function actionStuHome_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const key = nameKey_(a.display);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  try { const cc = CacheService.getScriptCache(); if (!cc.get('cd_run')) { cc.put('cd_run', '1', 60); checkDeadlines_(); } } catch (e) {}
  if (p.login) { try { stuSheet_().getRange(a.rowIndex, 5).setValue(new Date().toISOString()); } catch (e) {} try { stuPushToAcct_(a.display, p.pin); } catch (e) {} }
  const ed = ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues();
  const titleOf = {}, exams = [], correctOf = {};
  for (let i = 1; i < ed.length; i++) {
    const r = ed[i]; if (!r[0]) continue;
    titleOf[String(r[0])] = String(r[1]);
    const rc = safeJson_(r[8], null);
    if (rc && rc.aliases) rc.aliases.forEach(function (al) { if (!titleOf[String(al)]) titleOf[String(al)] = String(r[1]); });      // 삭제 후 다시 등록해 이어 준 예전 시험 번호
    correctOf[String(r[0])] = examAnswers_(r); if (rc && rc.aliases) rc.aliases.forEach(function (al) { if (!correctOf[String(al)]) correctOf[String(al)] = correctOf[String(r[0])]; });
    exams.push({ id: String(r[0]), title: String(r[1]), count: examAnswers_(r).length, createdAt: r[3], book: (rc && rc.book) ? String(rc.book) : '' });
  }
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(), records = [], doneIds = {}, best = {};
  for (let i = sd.length - 1; i >= 1; i--) {
    if (nameKey_(sd[i][1]) !== key) continue;
    const id = String(sd[i][0]);
    // 결과 보기에서 몇 번을 틀렸고 무엇을 썼는지 보이게: 내 답과 틀린 번호(정답은 보내지 않는다)
    const my = String(sd[i][2] || '').split(','), cor = correctOf[id] || [], wr = [], sk = [];
    for (let k = 0; k < cor.length; k++) {
      const a = String(my[k] === undefined ? '' : my[k]).trim();
      if (isSubjective_(cor[k])) continue;
      if (a === '~' || a === '') { sk.push(k + 1); continue; }
      if (!ansMatches_(normAns_(a), cor[k])) wr.push(k + 1);
    }
    records.push({ examId: id, title: titleOf[id] || '(삭제된 시험)', score: sd[i][3], total: sd[i][4], score100: sd[i][6], submittedAt: sd[i][5], answers: my, wrong: wr, skipped: sk, feedback: String(sd[i][12] || ''), feedbackAt: sd[i][13] ? String(sd[i][13]) : '' });
    doneIds[id] = 1; if (best[id] === undefined || sd[i][6] > best[id]) best[id] = sd[i][6];
  }
  const asg = [], sh = assignSheet_();
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
    if (nameKey_(r[2]) !== key || !titleOf[String(r[1])]) return;
    asg.push({ examId: String(r[1]), title: titleOf[String(r[1])], deadline: r[3], status: String(r[5]), submittedAt: String(r[7] || '') });
  });
  asg.sort(function (x, y) { return new Date(x.deadline) - new Date(y.deadline); });
  exams.sort(function (x, y) { return new Date(y.createdAt) - new Date(x.createdAt); });
  const list = exams.slice(0, 120).map(function (e) { e.done = !!doneIds[e.id]; e.best = best[e.id] === undefined ? null : best[e.id]; return e; });
  const pending = asg.filter(function (x) { return x.status === 'wait' || x.status === 'missed'; });
  return { ok: true, display: a.display, now: new Date().toISOString(), assignments: asg, pendingCount: pending.length, exams: [], records: records.slice(0, 300), homework: hwItemsFor_(key) };
}
// 오답 복습: 이 시험의 내 가장 최근 제출에서 틀린 문항 (문제 그림 + 내 답 + 정답)

// 시험 제목 ↔ 문제은행 출처(파일 이름 등)를 느슨하게 맞춘다: .pdf·괄호·공백·특수문자를 빼고 비교, 한쪽이 다른 쪽을 포함하면 같은 시험으로 본다
function normTitle_(t) {
  return String(t || '').toLowerCase().replace(/\.pdf$/i, '').replace(/[\(\[（【][^\)\]）】]*[\)\]）】]/g, '').replace(/[\s_\-·.,~!@#$%^&*+=:;'"]+/g, '');
}
function sameTitle_(a, b) {
  const x = normTitle_(a), y = normTitle_(b);
  if (!x || !y) return false;
  if (x === y) return true;
  return Math.min(x.length, y.length) >= 6 && (x.indexOf(y) >= 0 || y.indexOf(x) >= 0);
}
// 이 시험의 문항 번호 → 문제은행 문항. 문제은행에서 조합한 시험은 sourceQuestionIds, 업로드한 시험은 출처 이름으로 찾는다.
function bankMapForExam_(qrows, title, srcIds, count) {
  const map = {}, byId = {};
  qrows.forEach(function (r) { if (r[0]) byId[String(r[0])] = r; });
  if (srcIds && srcIds.length === count) srcIds.forEach(function (id, i) { if (byId[String(id)]) map[i + 1] = byId[String(id)]; });
  const exact = {}, loose = {};
  qrows.forEach(function (r) {
    const n = Number(r[16]) || 0; if (n < 1) return;
    const src = String(r[3] || '');
    if (src === title) exact[n] = r; else if (sameTitle_(src, title) && !loose[n]) loose[n] = r;
  });
  for (let n = 1; n <= count; n++) if (!map[n]) { const r = exact[n] || loose[n]; if (r) map[n] = r; }
  return map;
}
function actionStuWrong_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const ck = 'sx_' + dataVer_() + '_' + nameKey_(a.display) + '_' + p.examId, hit = cacheGet_(ck); if (hit) return hit;
  const out = stuWrongBuild_(p, a); if (out && out.ok) cachePut_(ck, out, 300); return out;
}
function stuWrongBuild_(p, a) {
  const key = nameKey_(a.display), ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.examId);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  let mine = null;
  for (let i = sd.length - 1; i >= 1; i--) if (String(sd[i][0]) === String(p.examId) && nameKey_(sd[i][1]) === key) { mine = sd[i]; break; }
  if (!mine) return { ok: false, error: '아직 이 시험을 제출하지 않았어요.' };
  const correct = examAnswers_(found.row), my = String(mine[2]).split(',');
  const title = String(found.row[1]);
  const qd = questionsSheet_().getDataRange().getValues().slice(1), byNum = {};
  const bm = bankMapForExam_(qd, title, safeJson_(found.row[7], []), correct.length);
  Object.keys(bm).forEach(function (n) { byNum[n] = { fileId: String(bm[n][6] || ''), explFileId: String(bm[n][7] || '') }; });
  const hide = stuRevealHidden_(p.examId), evM = reviewEvents_(ss, key);
  const wrong = [];
  for (let i = 0; i < correct.length; i++) {
    if (isSubjective_(correct[i]) || my[i] === '~' || my[i] === undefined || my[i] === '') continue;
    if (ansMatches_(normAns_(my[i]), correct[i])) continue;
    const q = byNum[i + 1] || {}, itS = itemState_(evM[key + '|' + p.examId + '|' + (i + 1)], new Date(mine[5]).getTime(), Date.now());
    wrong.push({ n: i + 1, mine: my[i], correct: hide ? '' : correct[i], fileId: q.fileId || '', explFileId: hide ? '' : (q.explFileId || ''), done: itS.state === 'solved' || itS.state === 'mastered', state: itS.state, dueInDays: itS.dueInDays });
  }
  return { ok: true, title: title, submittedAt: mine[5], score100: mine[6], total: mine[4], wrong: wrong, hidden: hide, pdfUrl: found.row[4] ? 'https://drive.google.com/file/d/' + found.row[4] + '/view' : '' };
}
// 강사용: 학생 번호 초기화 / 가입한 학생 목록
function actionResetStudentPin_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const f = stuFind_(p.name);
  if (!f) return { ok: false, error: '가입한 학생이 아니에요.' };
  stuSheet_().deleteRow(f.rowIndex);
  try { const k = acctKey_(); if (k) acctPost_({ action: 'reject', name: String(f.row[0]).trim(), key: k }); } catch (e) {}
  CacheService.getScriptCache().remove('stufail_' + nameKey_(p.name));
  return { ok: true };
}
function actionListStudents_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = stuSheet_(), out = [];
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().forEach(function (r) { out.push({ name: String(r[0]), offRoster: !stuAllowed_(String(r[0])), createdAt: r[3], lastLogin: r[4], pending: String(r[6]) === 'pending', push: safeJson_(r[5], []).length > 0 }); });
  return { ok: true, students: out, reveal: PropertiesService.getScriptProperties().getProperty('STU_REVEAL') || 'always' };
}


// ────────────── 학생 알림 (Firebase 푸시) ──────────────
// 기한 3시간 안으로 남았는데 아직 안 낸 학생에게 한 번만 알려 준다 (10분마다 도는 checkDeadlines_ 에서 호출)
function remindSoon_(sh, data, ss) {
  const now = Date.now();
  for (let i = 0; i < data.length; i++) {
    const r = data[i];
    if (String(r[5]) === 'missed' && !r[10]) {          // 기한이 지나고 하루 뒤에도 못 냈으면 한 번 더 (3일 넘게 지난 건 보내지 않아요)
      const past = now - new Date(r[3]).getTime();
      if (past >= 24 * 3600 * 1000 && past <= 72 * 3600 * 1000) {
        sh.getRange(i + 2, 11).setValue(new Date().toISOString());
        pushToStudent_(r[2], '📌 아직 제출하지 않은 시험이 있어요', examTitleOf_(ss, r[1]) + ' · 기한이 지났어도 지금 제출하면 선생님이 확인해요');
      }
      continue;
    }
    if (String(r[5]) !== 'wait') continue;
    const left = new Date(r[3]).getTime() - now;
    if (!(left > 0)) continue;
    const title = examTitleOf_(ss, r[1]);
    if (!r[8] && left <= 3 * 3600 * 1000) {          // 기한 3시간 안: 한 번
      sh.getRange(i + 2, 9).setValue(new Date().toISOString());
      if (left <= 3600 * 1000) { sh.getRange(i + 2, 10).setValue(new Date().toISOString()); pushToStudent_(r[2], '⏰ 제출 기한 1시간 전이에요', title + ' · ' + fmtKst_(r[3]) + '까지 · 지금 제출해 주세요'); }
      else pushToStudent_(r[2], '⏳ 곧 제출 기한이에요', title + ' · ' + fmtKst_(r[3]) + '까지');
    } else if (r[8] && !r[9] && left <= 3600 * 1000) {      // 기한 1시간 안: 한 번 더
      sh.getRange(i + 2, 10).setValue(new Date().toISOString());
      pushToStudent_(r[2], '⏰ 제출 기한 1시간 전이에요', title + ' · ' + fmtKst_(r[3]) + '까지 · 지금 제출해 주세요');
    }
  }
}
function pendingCountFor_(name) {
  const key = nameKey_(name), sh = assignSheet_();
  if (sh.getLastRow() < 2) return 0;
  return sh.getRange(2, 1, sh.getLastRow() - 1, ASSIGN_HEADERS.length).getValues().filter(function (r) { return nameKey_(r[2]) === key && (String(r[5]) === 'wait' || String(r[5]) === 'missed'); }).length;
}
function fcmAccessToken_() {
  const pr = PropertiesService.getScriptProperties(), raw = pr.getProperty('FCM_SA');
  if (!raw) return null;
  const cache = CacheService.getScriptCache(), c = cache.get('fcm_at');
  if (c) return c;
  const sa = JSON.parse(raw), now = Math.floor(Date.now() / 1000);
  const b64 = function (o) { return Utilities.base64EncodeWebSafe(typeof o === 'string' ? o : JSON.stringify(o)).replace(/=+$/, ''); };
  const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeRsaSha256Signature(unsigned, sa.private_key)).replace(/=+$/, '');
  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/token', { method: 'post', payload: { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }, muteHttpExceptions: true });
  const j = JSON.parse(res.getContentText() || '{}');
  if (!j.access_token) throw new Error('FCM 인증 실패: ' + (j.error_description || j.error || res.getResponseCode()));
  cache.put('fcm_at', j.access_token, 3300);
  return j.access_token;
}
function stuTokens_(name) {
  const f = stuFind_(name); if (!f) return null;
  const list = safeJson_(f.row[5], []);
  return { rowIndex: f.rowIndex, tokens: Array.isArray(list) ? list : [] };
}
function pushToStudent_(name, title, body) {
  const pr = PropertiesService.getScriptProperties();
  if (!pr.getProperty('FCM_SA')) return false;
  const st = stuTokens_(name); if (!st || !st.tokens.length) return false;
  const pid = JSON.parse(pr.getProperty('FCM_SA')).project_id, at = fcmAccessToken_(), url = pr.getProperty('STU_APP_URL') || '';
  const count = String(pendingCountFor_(name)), keep = []; let okCount = 0; PUSH_LAST_ERR = '';
  st.tokens.forEach(function (tk) {
    const res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + pid + '/messages:send', {
      method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + at }, muteHttpExceptions: true,
      payload: JSON.stringify({ message: { token: tk, data: { title: title, body: body, url: url, count: count } } })
    });
    const code = res.getResponseCode();
    if (code !== 200) PUSH_LAST_ERR = 'FCM ' + code + ': ' + String(res.getContentText()).slice(0, 240); else okCount++;
    if (code === 200 || !(code === 404 || code === 400)) keep.push(tk);      // 만료된 기기(404/400)만 목록에서 뺀다
  });
  if (keep.length !== st.tokens.length) stuSheet_().getRange(st.rowIndex, 6).setValue(JSON.stringify(keep));
  return okCount > 0;
}
let PUSH_LAST_ERR = '';
// ───────── 강사용 푸시 (선생님 폰·컴퓨터) ─────────
function teacherTokens_() { return safeJson_(PropertiesService.getScriptProperties().getProperty('TEACHER_TOKENS'), []); }
function missedCount_() { try { const cc = CacheService.getScriptCache(), hit = cc.get('missed_cnt'); if (hit !== null) return Number(hit) || 0; const n0 = missedCountRaw_(); cc.put('missed_cnt', String(n0), 60); return n0; } catch (e) { return missedCountRaw_(); } }
function missedCountRaw_() { try { const sh = assignSheet_(), last = sh.getLastRow(); if (last < 2) return 0; let n = 0; sh.getRange(2, 6, last - 1, 1).getValues().forEach(function (r) { if (String(r[0]) === 'missed') n++; }); return n; } catch (e) { return 0; } }
function pushToTeacher_(title, body, link, page) {
  const pr = PropertiesService.getScriptProperties();
  if (!pr.getProperty('FCM_SA')) return false;
  const tokens = teacherTokens_(); if (!tokens.length) return false;
  const pid = JSON.parse(pr.getProperty('FCM_SA')).project_id, at = fcmAccessToken_(); let url = pr.getProperty('TEACHER_APP_URL') || ''; const count = String(missedCount_()), keep = [];
  if (link && url) url = url.replace(/[?#].*$/, '').replace(/[^\/]*$/, page || 'alerts.html') + link;
  let okCount = 0; PUSH_LAST_ERR = '';
  // 기기가 여러 대여도 한꺼번에 보낸다 (하나씩 보내면 기기 수만큼 늦어진다)
  const reqs = tokens.map(function (tk) {
    return { url: 'https://fcm.googleapis.com/v1/projects/' + pid + '/messages:send', method: 'post', contentType: 'application/json', headers: { Authorization: 'Bearer ' + at }, muteHttpExceptions: true,
      payload: JSON.stringify({ message: { token: tk, android: { priority: 'HIGH' }, webpush: { headers: { Urgency: 'high', TTL: '600' } }, data: { title: title, body: body, url: url, count: count, sticky: '1', icon: 'icons/icon-192.png' } } }) };
  });
  const resps = UrlFetchApp.fetchAll(reqs);
  resps.forEach(function (res, i) {
    const code = res.getResponseCode(), tk = tokens[i];
    if (code !== 200) PUSH_LAST_ERR = 'FCM ' + code + ': ' + String(res.getContentText()).slice(0, 240); else okCount++;
    if (code === 200 || !(code === 404 || code === 400)) keep.push(tk);
  });
  if (keep.length !== tokens.length) pr.setProperty('TEACHER_TOKENS', JSON.stringify(keep));
  return okCount > 0;
}
function actionTeacherPushInfo_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const pr = PropertiesService.getScriptProperties();
  return { ok: true, enabled: !!pr.getProperty('FCM_SA') && !!pr.getProperty('FCM_WEB'), web: safeJson_(pr.getProperty('FCM_WEB'), null), devices: teacherTokens_().length };
}
function actionTeacherSaveToken_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const tk = String(p.token || '').trim(); if (!tk) return { ok: false, error: '기기 정보가 없어요.' };
  const pr = PropertiesService.getScriptProperties();
  const list = teacherTokens_().filter(function (x) { return x !== tk; }); list.push(tk);
  pr.setProperty('TEACHER_TOKENS', JSON.stringify(list.slice(-5)));
  if (p.appUrl) pr.setProperty('TEACHER_APP_URL', String(p.appUrl));
  let tested = false;
  if (p.test) { try { tested = pushToTeacher_('🔔 선생님 알림이 켜졌어요', '학생이 제출하거나 기한을 놓치면 이렇게 알려 드려요.'); } catch (e) {} }
  return { ok: true, tested: tested, error: tested || !p.test ? '' : PUSH_LAST_ERR };
}
function actionStuSaveToken_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const tk = String(p.token || '').trim(); if (!tk) return { ok: false, error: '기기 정보가 없어요.' };
  const sh = stuSheet_(), cur = safeJson_(sh.getRange(a.rowIndex, 6).getValue(), []);
  const list = (Array.isArray(cur) ? cur : []).filter(function (x) { return x !== tk; }); list.push(tk);
  sh.getRange(a.rowIndex, 6).setValue(JSON.stringify(list.slice(-4)));         // 학생 한 명당 기기 4대까지
  if (p.appUrl) PropertiesService.getScriptProperties().setProperty('STU_APP_URL', String(p.appUrl));
  return { ok: true, push: !!PropertiesService.getScriptProperties().getProperty('FCM_SA') };
}
function actionStuPushInfo_(p) {
  const pr = PropertiesService.getScriptProperties();
  return { ok: true, enabled: !!pr.getProperty('FCM_SA') && !!pr.getProperty('FCM_WEB'), web: safeJson_(pr.getProperty('FCM_WEB'), null) };
}
// 강사용: 푸시 설정 저장 (Firebase 서비스 계정 JSON) / 테스트
function actionSetPushConfig_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const pr = PropertiesService.getScriptProperties();
  if (p.serviceAccount !== undefined) {
    const t = String(p.serviceAccount).trim();
    if (!t) { pr.deleteProperty('FCM_SA'); CacheService.getScriptCache().remove('fcm_at'); return { ok: true, enabled: false }; }
    let j; try { j = JSON.parse(t); } catch (e) { return { ok: false, error: 'JSON 형식이 아니에요. 파일 내용을 통째로 붙여넣어 주세요.' }; }
    if (!j.private_key || !j.client_email || !j.project_id) return { ok: false, error: '서비스 계정 JSON이 아니에요. (private_key, client_email, project_id가 있어야 해요)' };
    pr.setProperty('FCM_SA', JSON.stringify(j)); CacheService.getScriptCache().remove('fcm_at');
  }
  if (p.webConfig !== undefined) {
    const t = String(p.webConfig).trim();
    if (!t) pr.deleteProperty('FCM_WEB');
    else {
      let j = null;
      try { j = JSON.parse(t); } catch (e) {
        // 파이어베이스가 보여 주는 자바스크립트 모양(const firebaseConfig = { apiKey: "..", ... })도 받아 준다
        const o = {}; t.replace(/(\w+)\s*:\s*["']([^"']+)["']/g, function (m, k, v) { o[k] = v; return m; }); j = o;
      }
      if (!j || !j.apiKey || !j.projectId || !j.messagingSenderId || !j.appId) return { ok: false, error: '웹 앱 설정에 apiKey, projectId, messagingSenderId, appId가 모두 있어야 해요.' };
      if (p.vapidKey) j.vapidKey = String(p.vapidKey).trim();
      if (!j.vapidKey) return { ok: false, error: '웹 푸시 인증서 키(VAPID 키)가 필요해요.' };
      pr.setProperty('FCM_WEB', JSON.stringify(j));
    }
  }
  if (p.testName) {
    try { const ok = pushToStudent_(p.testName, '🔔 테스트 알림', '알림이 잘 오고 있어요!'); return { ok: true, enabled: true, tested: ok, error: ok ? '' : (PUSH_LAST_ERR || '그 학생은 아직 알림을 켜지 않았어요.') }; }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  }
  return { ok: true, enabled: !!pr.getProperty('FCM_SA'), webOk: !!pr.getProperty('FCM_WEB') };
}

function actionApproveStudent_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const names = p.all ? null : [].concat(p.name);
  const sh = stuSheet_(), last = sh.getLastRow(); let n = 0;
  if (last >= 2) sh.getRange(2, 1, last - 1, 7).getValues().forEach(function (r, i) {
    if (String(r[6]) !== 'pending') return;
    if (names && names.map(nameKey_).indexOf(nameKey_(r[0])) < 0) return;
    sh.getRange(i + 2, 7).setValue('ok'); n++;
    try { acctApprove_(r[0]); } catch (e) {}
  });
  return { ok: true, approved: n };
}


// ────────────── 보완: 자동 백업 · 이름 추천 · 정답 공개 시점 · 통계 ──────────────
function hasTrigger_(fn) {
  try { return ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === fn; }); } catch (e) { return false; }
}
// 매일 새벽에 시트를 통째로 복사해 두고, 자동 백업은 최근 14개만 남긴다
function trimBackups_(pattern, keep) {
  const it = DriveApp.getFoldersByName('자동채점 백업');
  if (!it.hasNext()) return;
  const files = [], fi = it.next().getFiles();
  while (fi.hasNext()) { const f = fi.next(); if (pattern.test(f.getName())) files.push(f); }
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(keep).forEach(function (f) { f.setTrashed(true); });
}
function autoBackup_() {
  makeBackup_('자동');
  trimBackups_(/ 자동$/, 14);
}
// 되돌리기 어려운 큰 작업(문항 여러 개 삭제, 시험지 삭제, 이름 합치기, 단원 일괄 저장)을 하기 직전에 한 번 백업한다.
// 20분 안에 이미 백업했으면 건너뛴다 (연달아 눌러도 백업이 쌓이지 않게). 백업이 실패해도 작업은 막지 않는다. 「작업전」 백업은 최근 6개만 남긴다.
function preBackup_(why, force) {
  try {
    const props = PropertiesService.getScriptProperties(), last = Number(props.getProperty('preBackupAt')) || 0;
    if (!force && Date.now() - last < 20 * 60 * 1000) return;
    props.setProperty('preBackupAt', String(Date.now()));
    makeBackup_('작업전 ' + String(why || '').slice(0, 12));
    trimBackups_(/ 작업전/, 6);
    trimBackups_(/ 복원전/, 6);
  } catch (e) {}
}
function actionInstallBackup_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  try {
    ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'autoBackup_') ScriptApp.deleteTrigger(t); });      // 예전 「매주」 예약은 지우고 「매일」로 다시 만든다
    ScriptApp.newTrigger('autoBackup_').timeBased().everyDays(1).atHour(3).create();
    return { ok: true };
  } catch (e) { return { ok: false, error: '자동 백업을 켜지 못했어요: ' + e.message + ' (편집기에서 setupAlerts를 한 번 실행해 권한을 허용해 주세요)' }; }
}
// ── 학생 이름 합치기: 철자가 다르게 적힌 같은 학생의 기록을 한 이름으로 통일 ──
function actionNameGroups_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES), cnt = {}, last = {};
  if (sh && sh.getLastRow() >= 2) sh.getRange(2, 2, sh.getLastRow() - 1, 5).getValues().forEach(function (r) { const n = String(r[0]).trim(); if (!n) return; cnt[n] = (cnt[n] || 0) + 1; const t = String(r[4]); if (!last[n] || t > last[n]) last[n] = t; });
  const names = Object.keys(cnt).sort(), list = names.map(function (n) { return { name: n, count: cnt[n], last: last[n] || '' }; });
  const sim = [];       // 띄어쓰기·대소문자만 다르거나, 3글자 이상에서 한 글자만 다른 이름 쌍
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
    const a = names[i], b = names[j], ka = nameKey_(a), kb = nameKey_(b);
    if (ka === kb || (ka.length >= 3 && kb.length >= 3 && Math.abs(ka.length - kb.length) <= 1 && lev_(ka, kb) <= 1)) sim.push([a, b]);
  }
  return { ok: true, names: list, similar: sim };
}
function actionMergeNames_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const to = String(p.to || '').trim(), from = (Array.isArray(p.from) ? p.from : []).map(function (x) { return String(x).trim(); }).filter(function (x) { return x && x !== to; });
  if (!to || !from.length) return { ok: false, error: '합칠 이름을 고르고, 통일할 이름을 정해 주세요.' };
  preBackup_('이름 합치기');
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    try { makeBackup_('이름합치기 전'); } catch (e) {}
    const ss = SpreadsheetApp.getActiveSpreadsheet(), set = {}; from.forEach(function (x) { set[x] = 1; });
    let n = 0;
    [[SHEET_SCORES, 2], ['RetryWrong', 2], [SHEET_ASSIGN, 3]].forEach(function (pr) {
      const sh = ss.getSheetByName(pr[0]); if (!sh || sh.getLastRow() < 2) return;
      const rng = sh.getRange(2, pr[1], sh.getLastRow() - 1, 1), v = rng.getValues(); let ch = false;
      v.forEach(function (r) { const x = String(r[0]).trim(); if (set[x]) { r[0] = to; n++; ch = true; } });
      if (ch) rng.setValues(v);
    });
    bustCache_();
    return { ok: true, changed: n, to: to, from: from };
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
}
// ── 데이터 관리: 백업·드라이브 사용 현황, 오래된 백업 정리 ──
function backupFiles_() {
  const it = DriveApp.getFoldersByName('자동채점 백업'); if (!it.hasNext()) return [];
  const out = [], fi = it.next().getFiles();
  while (fi.hasNext()) { const f = fi.next(); out.push(f); }
  out.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  return out;
}
// 드라이브 용량: 계정 전체 사용량 + 이 앱이 쓰는 폴더별 용량 (폴더가 크면 시간이 걸려서 폴더마다 시간 제한을 둔다)
function actionDriveUsage_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const t0 = Date.now(), names = [DRIVE_FOLDER_NAME, BANK_FOLDER_NAME, MERGE_FOLDER_NAME, '자동채점 백업'], out = [];
  function walk(folder, st, deadline) {
    const fi = folder.getFiles();
    while (fi.hasNext()) { if (Date.now() > deadline) { st.partial = true; return; } const f = fi.next(); st.count++; st.bytes += f.getSize(); }
    const sub = folder.getFolders();
    while (sub.hasNext()) { if (Date.now() > deadline) { st.partial = true; return; } walk(sub.next(), st, deadline); }
  }
  names.forEach(function (n, i) {
    const st = { name: n, count: 0, bytes: 0, partial: false };
    try { const it = DriveApp.getFoldersByName(n); while (it.hasNext()) walk(it.next(), st, Math.min(t0 + 40000, Date.now() + 14000)); } catch (e) { st.error = String(e && e.message || e); }
    out.push(st);
  });
  let used = null, limit = null;
  try { used = DriveApp.getStorageUsed(); limit = DriveApp.getStorageLimit(); } catch (e) {}
  return { ok: true, used: used, limit: limit, folders: out };
}

// ───────── 데이터 점검 (읽기만 한다. 아무것도 고치거나 지우지 않는다) ─────────
function actionHealthCheck_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), out = { noAnswer: [], allSubjective: [], dupSubmit: [], oddTitle: [], exams: 0, submissions: 0, bank: 0, emptyFile: 0 };
  const ex = ss.getSheetByName(SHEET_EXAMS), exRows = ex && ex.getLastRow() >= 2 ? ex.getRange(2, 1, ex.getLastRow() - 1, 3).getValues() : [];
  const titleOf = {};
  exRows.forEach(function (r) {
    if (!r[0]) return; out.exams++; const id = String(r[0]), t = String(r[1]), a = String(r[2]).split(',').filter(String); titleOf[id] = t;
    if (!a.length) out.noAnswer.push(t);
    else if (a.every(function (x) { return String(x).trim() === '-' || String(x).trim() === ''; })) out.allSubjective.push(t);
    if (/중\s?\d-[\d,]+단원/.test(t) && /\d-\d-\d\./.test(t)) out.oddTitle.push(t);
  });
  const sc = ss.getSheetByName(SHEET_SCORES);
  if (sc && sc.getLastRow() >= 2) {
    const d = sc.getRange(2, 1, sc.getLastRow() - 1, 12).getValues(), seen = {};
    d.forEach(function (r, i) {
      out.submissions++; const k = String(r[0]) + '|' + nameKey_(r[1]), t = new Date(r[5]).getTime() || 0;
      if (seen[k] && Math.abs(t - seen[k].t) < 3 * 24 * 3600 * 1000 && (pendingOf_(seen[k].r) > 0 || pendingOf_(r) > 0)) out.dupSubmit.push((titleOf[String(r[0])] || String(r[0])) + ' · ' + String(r[1]));
      seen[k] = { t: t, r: r };
    });
  }
  try { const qs = questionsSheet_(); if (qs.getLastRow() >= 2) { const q = qs.getRange(2, 1, qs.getLastRow() - 1, 7).getValues(); q.forEach(function (r) { if (!r[0]) return; out.bank++; if (!String(r[6] || '').trim()) out.emptyFile++; }); } } catch (e) {}
  ['noAnswer', 'allSubjective', 'dupSubmit', 'oddTitle'].forEach(function (k) { out[k] = out[k].filter(function (x, i, a) { return a.indexOf(x) === i; }).slice(0, 30); });
  return { ok: true, result: out };
}

function actionDataStatus_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), t0 = Date.now();
  let rows = 0, cells = 0; ss.getSheets().forEach(function (sh) { rows += Math.max(0, sh.getLastRow() - 1); cells += sh.getLastRow() * sh.getLastColumn(); });
  const bk = backupFiles_().map(function (f) { return { id: f.getId(), name: f.getName(), at: f.getDateCreated().toISOString(), auto: / 자동$/.test(f.getName()) }; });
  let pdfBytes = 0, pdfCount = 0, chunks = 0;
  try { const it = mergeFolder_().getFiles(); while (it.hasNext() && Date.now() - t0 < 12000) { const f = it.next(), n = f.getName(); if (n.indexOf('__chunk__') >= 0) chunks++; else { pdfCount++; pdfBytes += f.getSize(); } } } catch (e) {}
  return { ok: true, rows: rows, cells: cells, sheetCount: ss.getSheets().length, backups: bk, autoOn: hasTrigger_('autoBackup_'), pdfCount: pdfCount, pdfBytes: pdfBytes, chunks: chunks, partial: Date.now() - t0 >= 12000 };
}

// ────────────── 백업에서 되돌리기 ──────────────
// 백업 파일의 탭(시트)을 골라 지금 시트로 되돌린다. 되돌리기 직전에 「복원전」 백업을 한 번 더 만들어 두므로, 잘못 눌러도 다시 되돌릴 수 있다.
const RESTORE_TABS_ = ['Exams', 'Questions', 'Scores', 'Retries', 'RetryWrong', 'RetryRounds', 'Cleared', 'Rosters', 'Assignments', 'Homework'];
function backupById_(id) {
  const ok = backupFiles_().some(function (f) { return f.getId() === id; });      // 「자동채점 백업」 폴더 안의 파일만 허용
  if (!ok) throw new Error('백업 파일을 찾을 수 없어요.');
  return SpreadsheetApp.openById(id);
}
function actionBackupTabs_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  try {
    const bk = backupById_(String(p.id || '')), live = SpreadsheetApp.getActiveSpreadsheet(), out = [];
    RESTORE_TABS_.forEach(function (n) {
      const b = bk.getSheetByName(n); if (!b) return;
      const l = live.getSheetByName(n);
      out.push({ name: n, backupRows: Math.max(0, b.getLastRow() - 1), liveRows: l ? Math.max(0, l.getLastRow() - 1) : 0 });
    });
    return { ok: true, tabs: out };
  } catch (e) { return { ok: false, error: e.message }; }
}
// mode 'missing': 지금 시트에 없는 줄만 백업에서 다시 붙인다 (실수로 지운 것을 되살릴 때. 지금 데이터는 그대로 둔다)
// mode 'replace': 그 탭을 백업 상태로 통째로 바꾼다 (백업 이후에 쌓인 기록은 사라진다)
function actionBackupRestore_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const tabs = (p.tabs || []).filter(function (n) { return RESTORE_TABS_.indexOf(n) >= 0; });
  if (!tabs.length) return { ok: false, error: '되돌릴 항목을 골라 주세요.' };
  const mode = p.mode === 'replace' ? 'replace' : 'missing';
  let bk; try { bk = backupById_(String(p.id || '')); } catch (e) { return { ok: false, error: e.message }; }
  preBackup_('복원전', true);
  const lock = LockService.getScriptLock(); lock.waitLock(55000);
  const live = SpreadsheetApp.getActiveSpreadsheet(), report = [], fileIds = [];
  try {
    tabs.forEach(function (name) {
      const b = bk.getSheetByName(name); if (!b || b.getLastRow() < 1) return;
      const bv = b.getDataRange().getValues(), bh = bv[0].map(String), brows = bv.slice(1).filter(function (r) { return r.some(function (c) { return c !== ''; }); });
      let l = live.getSheetByName(name);
      if (!l) { l = live.insertSheet(name); l.getRange(1, 1, 1, bh.length).setValues([bh]); }
      const lh = l.getRange(1, 1, 1, Math.max(1, l.getLastColumn())).getValues()[0].map(String);
      const map = lh.map(function (h) { return bh.indexOf(h); });
      const conv = function (r) { return map.map(function (i) { return i < 0 ? '' : r[i]; }); };
      const keyOf = function (r, hdr) { return (name === 'Exams' || name === 'Questions') ? String(r[0]) : r.map(String).join('\u0001'); };
      let add;
      if (mode === 'replace') {
        add = brows.map(conv);
        const old = l.getLastRow() - 1; if (old > 0) l.getRange(2, 1, old, lh.length).clearContent();
      } else {
        const lastRow = l.getLastRow(), have = {};
        if (lastRow > 1) l.getRange(2, 1, lastRow - 1, lh.length).getValues().forEach(function (r) { have[keyOf(r)] = true; });
        add = brows.map(conv).filter(function (r) { return !have[keyOf(r)]; });
      }
      if (add.length) {
        const start = mode === 'replace' ? 2 : l.getLastRow() + 1, need = start + add.length - 1;
        if (need > l.getMaxRows()) l.insertRowsAfter(l.getMaxRows(), need - l.getMaxRows());
        l.getRange(start, 1, add.length, lh.length).setValues(add);
        // 문항·시험지는 지울 때 드라이브 파일이 휴지통으로 가므로, 되살린 줄의 파일도 휴지통에서 꺼낸다
        if (name === 'Questions') add.forEach(function (r) { [lh.indexOf('fileId'), lh.indexOf('explFileId')].forEach(function (ci) { if (ci >= 0 && r[ci]) fileIds.push(String(r[ci])); }); });
        if (name === 'Exams') add.forEach(function (r) { [lh.indexOf('pdfFileId')].forEach(function (ci) { if (ci >= 0 && r[ci]) fileIds.push(String(r[ci])); }); });
      }
      report.push({ name: name, added: add.length });
    });
  } finally { lock.releaseLock(); }
  let revived = 0;
  fileIds.slice(0, 400).forEach(function (id) { try { const f = DriveApp.getFileById(id); if (f.isTrashed()) { f.setTrashed(false); revived++; } } catch (e) {} });
  bustCache_();
  return { ok: true, mode: mode, report: report, revivedFiles: revived };
}
function actionDataTrim_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const keep = Math.max(1, Math.min(parseInt(p.keep, 10) || 4, 20)); let n = 0;
  backupFiles_().filter(function (f) { return / 자동$/.test(f.getName()); }).slice(keep).forEach(function (f) { f.setTrashed(true); n++; });
  return { ok: true, removed: n, keep: keep };
}
function lev_(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = []; for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
// 시험 화면에서 이름을 잘못 적은 것 같으면 비슷한 이름을 추천한다 (반 명단·예약·가입 학생 기준)
function actionSuggestName_(p) {
  const key = nameKey_(p.name); if (key.length < 2) return { ok: true, exact: false, suggestions: [] };
  const known = {}, ss = SpreadsheetApp.getActiveSpreadsheet();
  const rs = ss.getSheetByName(SHEET_ROSTER);
  if (rs && rs.getLastRow() >= 2) rs.getRange(2, 1, rs.getLastRow() - 1, 2).getValues().forEach(function (r) { safeJson_(r[1], []).forEach(function (n) { known[nameKey_(n)] = String(n).trim(); }); });
  const sh = assignSheet_();
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(function (r) { if (!p.examId || String(r[1]) === String(p.examId)) known[nameKey_(r[2])] = String(r[2]).trim(); });
  if (known[key]) return { ok: true, exact: true, name: known[key], suggestions: [] };
  const out = [];
  Object.keys(known).forEach(function (k) { if (Math.abs(k.length - key.length) <= 1 && lev_(k, key) <= 1) out.push(known[k]); });
  return { ok: true, exact: false, suggestions: out.slice(0, 3) };
}
function actionSetStuOptions_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.reveal === 'always' || p.reveal === 'after') PropertiesService.getScriptProperties().setProperty('STU_REVEAL', p.reveal);
  return { ok: true, reveal: PropertiesService.getScriptProperties().getProperty('STU_REVEAL') || 'always' };
}
// 정답 공개를 「기한 뒤」로 해 두었고, 이 시험에 아직 기한이 안 지난 예약이 있으면 정답을 가린다
function stuRevealHidden_(examId) {
  if ((PropertiesService.getScriptProperties().getProperty('STU_REVEAL') || 'always') !== 'after') return false;
  const sh = assignSheet_(); if (sh.getLastRow() < 2) return false;
  const now = Date.now();
  return sh.getRange(2, 1, sh.getLastRow() - 1, ASSIGN_HEADERS.length).getValues().some(function (r) { return String(r[1]) === String(examId) && String(r[5]) === 'wait' && new Date(r[3]).getTime() > now; });
}

// 통계: 시험별 제출 수·평균, 오래 안 낸 학생
function actionStatsOverview_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ed = ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues(), sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues();
  const agg = {};
  for (let i = 1; i < sd.length; i++) { const id = String(sd[i][0]), a = agg[id] || (agg[id] = { n: 0, sum: 0, cnt: 0 }); a.n++; if (Number(sd[i][4])) { a.sum += Number(sd[i][6]) || 0; a.cnt++; } }
  const exams = [];
  for (let i = 1; i < ed.length; i++) { const id = String(ed[i][0]); if (!id) continue; const a = agg[id] || { n: 0, sum: 0, cnt: 0 }; exams.push({ id: id, title: String(ed[i][1]), createdAt: ed[i][3], submissions: a.n, avg: a.cnt ? Math.round(a.sum / a.cnt) : null }); }
  exams.sort(function (x, y) { return new Date(y.createdAt) - new Date(x.createdAt); });
  const miss = {}, sh = assignSheet_();
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, ASSIGN_HEADERS.length).getValues().forEach(function (r) {
    const st = String(r[5]); const m = miss[nameKey_(r[2])] || (miss[nameKey_(r[2])] = { name: String(r[2]), missed: 0, late: 0, total: 0 });
    m.total++; if (st === 'missed') m.missed++; if (st === 'late') m.late++;
  });
  const overdue = Object.keys(miss).map(function (k) { return miss[k]; }).filter(function (m) { return m.missed || m.late; }).sort(function (a, b) { return (b.missed * 2 + b.late) - (a.missed * 2 + a.late); }).slice(0, 15);
  return { ok: true, exams: exams.slice(0, 60), overdue: overdue };
}
// 한 시험: 문항별 정답률(자주 틀리는 문항), 학생별 점수 (학생마다 가장 최근 제출만)
function actionStatsExam_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const correct = examAnswers_(found.row), sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(), latest = {};
  for (let i = 1; i < sd.length; i++) if (String(sd[i][0]) === String(p.id)) latest[nameKey_(sd[i][1])] = sd[i];
  const q = correct.map(function () { return { ok: 0, x: 0, wrongAns: {} }; }), students = [];
  Object.keys(latest).forEach(function (k) {
    const r = latest[k], my = String(r[2]).split(',');
    for (let i = 0; i < correct.length; i++) {
      if (isSubjective_(correct[i]) || my[i] === '~' || my[i] === undefined || my[i] === '') continue;
      if (ansMatches_(normAns_(my[i]), correct[i])) q[i].ok++; else { q[i].x++; q[i].wrongAns[my[i]] = (q[i].wrongAns[my[i]] || 0) + 1; }
    }
    students.push({ name: String(r[1]), score100: Number(r[6]) || 0, score: r[3], total: r[4], at: r[5] });
  });
  const items = q.map(function (o, i) {
    const n = o.ok + o.x; let top = '', tc = 0; Object.keys(o.wrongAns).forEach(function (a) { if (o.wrongAns[a] > tc) { tc = o.wrongAns[a]; top = a; } });
    return { n: i + 1, answer: correct[i], tried: n, rate: n ? Math.round(o.ok / n * 100) : null, topWrong: top, topWrongCount: tc, subjective: isSubjective_(correct[i]) };
  });
  students.sort(function (a, b) { return b.score100 - a.score100; });
  return { ok: true, title: String(found.row[1]), items: items, students: students };
}

// 오답노트 QR: 틀린 문항만 다시 풀어 보기. 정답은 알려주지 않고 맞았는지(ok/x)만 돌려준다. 시험 점수 기록에는 넣지 않고 「Retries」 시트에만 남긴다.
function actionRetryCheck_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const correct = examAnswers_(found.row), results = {}, left = {};
  let okN = 0, tried = 0;
  // 찍어서 맞히기 방지: 한 문항은 하루에 RETRY_DAILY_TRIES번까지만 확인할 수 있다 (다 쓰면 'locked' → 해설을 보고 다음 날 다시)
  const tries = p.studentName ? retryTriesToday_(ss, p.id, p.studentName) : null;
  (p.answers || []).forEach(function (it) {
    const n = Number(it.n); if (!(n >= 1 && n <= correct.length)) return;
    if (isSubjective_(correct[n - 1])) { results[n] = 'subj'; return; }
    const a = normAns_(it.a);
    if (!a) return;
    if (tries && tries.count(n) >= RETRY_DAILY_TRIES) { results[n] = 'locked'; left[n] = 0; return; }
    tried++;
    if (ansMatches_(a, correct[n - 1])) { results[n] = 'ok'; okN++; }
    else { results[n] = 'x'; if (tries) { tries.add(n); left[n] = Math.max(0, RETRY_DAILY_TRIES - tries.count(n)); } }      // left[n] === 0 이면 오늘은 더 못 푼다
  });
  if (tries) tries.save();
  // 기회를 다 쓴 문항: 학생 앱이 없는 학생도 공부할 수 있게 정답·해설을 알려 준다 (기한 중인 친구가 있으면 숨김). 점수·해결 기록에는 넣지 않는다.
  const reveal = {}, hidden = stuRevealHidden_(p.id);
  const outN = Object.keys(left).filter(function (n) { return left[n] === 0; });
  if (tries && outN.length && !hidden) {
    let bm = {};
    try { bm = bankMapForExam_(questionsSheet_().getDataRange().getValues().slice(1), String(found.row[1]), safeJson_(found.row[7], []), correct.length); } catch (e) {}
    outN.forEach(function (n) { const q = bm[n] || []; reveal[n] = { correct: correct[n - 1], fileId: String(q[6] || ''), explFileId: String(q[7] || '') }; });
  }
  try {
    const sh = ensureSheet_(ss, 'Retries', ['examId', 'studentName', 'tried', 'correct', 'at']);
    sh.appendRow([p.id, String(p.studentName || '이름없음'), tried, okN, new Date().toISOString()]);
    if (p.studentName) { const cl = ensureSheet_(ss, 'Cleared', ['examId', 'name', 'n', 'at']), nowIso = new Date().toISOString(); Object.keys(results).forEach(function (n) { if (results[n] === 'ok') cl.appendRow([String(p.id), String(p.studentName).trim(), Number(n), nowIso]); else if (results[n] === 'x') ensureSheet_(ss, 'ReviewFail', ['examId', 'name', 'n', 'at']).appendRow([String(p.id), String(p.studentName).trim(), Number(n), nowIso]); }); }
    if (p.studentName) { const rw = ensureSheet_(ss, 'RetryWrong', ['examId', 'name', 'n', 'at']), nowIso2 = new Date().toISOString(); Object.keys(results).forEach(function (n) { if (results[n] === 'x') rw.appendRow([p.id, String(p.studentName), Number(n), nowIso2]); }); }      // 다시 풀고도 틀린 문항: 「N번 틀림」 표시에 쓴다
  } catch (e) {}
  let rs = null;
  try { if (p.studentName) rs = recordRetryRound_(ss, found, p, results); } catch (e) {}
  return { ok: true, results: results, left: left, reveal: reveal, revealHidden: !!(tries && outN.length && hidden), dailyTries: RETRY_DAILY_TRIES, tried: tried, correct: okN, round: rs ? rs.round : undefined, score100: rs ? rs.score100 : undefined, roundScore: rs || undefined };
}
// QR을 다시 찍었을 때 한 화면에서 이어 가도록: 이 학생이 이 시험에서 틀린 문항과 각 문항의 상태(해결/오늘 남은 기회)
// 학생이 쓴 답이나 정답은 보내지 않는다 (다른 친구 이름으로 봐도 답을 베낄 수 없게)
function actionMyExamStatus_(p) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), found = findExamRow_(ss.getSheetByName(SHEET_EXAMS), p.id);
  if (!found) return { ok: false, error: '존재하지 않는 시험이에요.' };
  const nk = nameKey_(p.studentName); if (!nk) return { ok: true, submitted: false };
  const ids = {}; ids[String(p.id)] = 1; ids[String(found.row[0])] = 1;
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(); let mine = null;
  for (let i = sd.length - 1; i >= 1; i--) if (ids[String(sd[i][0])] && nameKey_(sd[i][1]) === nk) { mine = sd[i]; break; }
  if (!mine) return { ok: true, submitted: false };
  const correct = examAnswers_(found.row), my = String(mine[2]).split(','), at = new Date(mine[5]).getTime() || 0;
  const cleared = {}, cl = ss.getSheetByName('Cleared');
  if (cl && cl.getLastRow() >= 2) cl.getRange(2, 1, cl.getLastRow() - 1, 4).getValues().forEach(function (r) { if (ids[String(r[0])] && nameKey_(r[1]) === nk && (new Date(r[3]).getTime() || 0) >= at) cleared[Number(r[2])] = 1; });
  const tries = retryTriesToday_(ss, found.row[0], p.studentName), wrong = [];
  for (let k = 0; k < correct.length; k++) {
    const a = String(my[k] === undefined ? '' : my[k]).trim();
    if (isSubjective_(correct[k]) || a === '~' || a === '') continue;
    if (ansMatches_(normAns_(a), correct[k])) continue;
    wrong.push({ n: k + 1, cleared: !!cleared[k + 1], left: Math.max(0, RETRY_DAILY_TRIES - tries.count(k + 1)) });
  }
  return { ok: true, submitted: true, submittedAt: mine[5], score100: mine[6], score: mine[3], total: mine[4], wrong: wrong, dailyTries: RETRY_DAILY_TRIES };
}
// ── 다시 풀기 하루 기회 (문항마다 하루 2번까지 틀릴 수 있다) ──
const RETRY_DAILY_TRIES = 2;
function retryTriesToday_(ss, examId, name) {
  const sh = ensureSheet_(ss, 'RetryTries', ['day', 'examId', 'name', 'n', 'wrongCount', 'at']);
  const day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd'), nk = nameKey_(name), map = {}, dirty = {};
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(function (r, i) {
    if (String(r[0]) === day && String(r[1]) === String(examId) && nameKey_(r[2]) === nk) map[Number(r[3])] = { row: i + 2, c: Number(r[4]) || 0 };
  });
  return {
    count: function (n) { return map[n] ? map[n].c : 0; },
    add: function (n) { if (!map[n]) map[n] = { row: 0, c: 0 }; map[n].c++; dirty[n] = 1; },
    save: function () {
      const now = new Date().toISOString(), add = [];
      Object.keys(dirty).forEach(function (n) { const m = map[n]; if (m.row) sh.getRange(m.row, 5, 1, 2).setValues([[m.c, now]]); else add.push([day, String(examId), String(name).trim(), Number(n), m.c, now]); });
      if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 6).setValues(add);
    }
  };
}
// 선생님용: 학생의 오늘 다시 풀기 잠금 풀기 (examId를 비우면 그 학생의 오늘 잠금 전부)
function actionResetRetryTries_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('RetryTries');
  if (!sh || sh.getLastRow() < 2) return { ok: true, removed: 0 };
  const nk = nameKey_(p.name), v = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
  const keep = v.filter(function (r) { return !(nameKey_(r[2]) === nk && (!p.examId || String(r[1]) === String(p.examId))); });
  const removed = v.length - keep.length;
  if (removed) { sh.getRange(2, 1, v.length, 6).clearContent(); if (keep.length) sh.getRange(2, 1, keep.length, 6).setValues(keep); }
  return { ok: true, removed: removed };
}

// ───────── 다시 풀기 회차(2차·3차) 점수 ─────────
// 오답노트·다시풀기는 회차가 있다: 1차 = 처음 제출 기록, 2차 = 1차에서 틀린 문항을 다시 푼 것, 3차 = 2차에서 또 틀린 문항을 다시 푼 것.
// N차 점수 = 1차에서 맞힌 수 + 2~N차 다시 풀기에서 「처음 고른 답」으로 맞힌 수 (같은 문항을 여러 번 눌러 맞혀도 처음 답만 센다).
const RETRY_ROUNDS_SHEET = 'RetryRounds';
function latestScoreOf_(ss, examId, name) {
  const sh = ss.getSheetByName(SHEET_SCORES); if (!sh || sh.getLastRow() < 2) return null;
  const d = sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues(), nk = nameKey_(name); let best = null;
  d.forEach(function (r) { if (String(r[0]) === String(examId) && nameKey_(r[1]) === nk) { const t = new Date(r[5]).getTime() || 0; if (!best || t >= best.t) best = { t: t, answers: String(r[2]).split(','), score: Number(r[3]) || 0, objective: Number(r[4]) || 0 }; } });
  return best;
}
function roundScore_(ss, found, name, upTo) {
  const base = latestScoreOf_(ss, found.row[0], name); if (!base) return null;
  const correct = examAnswers_(found.row), wrong1 = {};
  correct.forEach(function (c, i) { if (isSubjective_(c)) return; const a = base.answers[i]; if (a === '~' || a === undefined || a === '') return; if (!ansMatches_(a, c)) wrong1[i + 1] = true; });
  const sh = ss.getSheetByName(RETRY_ROUNDS_SHEET), okByRound = {}, tried = {}, seen = {}, nk = nameKey_(name);
  if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().forEach(function (r) {
    if (String(r[0]) !== String(found.row[0]) || nameKey_(r[1]) !== nk) return;
    const rd = Number(r[2]) || 1, n = Number(r[3]); if (rd > upTo || seen[rd + ':' + n]) return; seen[rd + ':' + n] = 1;
    tried[rd] = (tried[rd] || 0) + 1;
    if (String(r[4]) === 'ok' && wrong1[n] && !seen['got:' + n]) { seen['got:' + n] = 1; okByRound[rd] = (okByRound[rd] || 0) + 1; }
  });
  let gain = 0; for (let k = 2; k <= upTo; k++) gain += okByRound[k] || 0;
  const total = base.objective, sc = base.score + gain;
  return { round: upTo, base: base.score, gain: gain, objective: total, score: sc, score100: total ? Math.round(sc / total * 100) : 0, tried: tried[upTo] || 0, okThis: okByRound[upTo] || 0 };
}
function recordRetryRound_(ss, found, p, results) {
  const round = Math.max(2, Math.min(9, parseInt(p.round, 10) || 2));        // 다시 풀기는 2차부터 (1차 = 처음 제출)
  const sh = ensureSheet_(ss, RETRY_ROUNDS_SHEET, ['examId', 'name', 'round', 'n', 'result', 'at', 'key']), nk = nameKey_(p.studentName);
  const have = {};
  if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) { if (String(r[0]) === String(p.id) && nameKey_(r[1]) === nk) have[(Number(r[2]) || 1) + ':' + Number(r[3])] = 1; });
  const now = new Date().toISOString(), rows = [];
  Object.keys(results).forEach(function (n) { const v = results[n]; if (v !== 'ok' && v !== 'x') return; if (have[round + ':' + n]) return; rows.push([String(p.id), String(p.studentName).trim(), round, Number(n), v, now, '']); });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, 7).setValues(rows);
  return roundScore_(ss, found, p.studentName, round);
}
// 선생님용: 오답노트·다시풀기 회차 만들 때 「N차에서 처음 틀린 문항」을 알려 준다
function actionRetryRounds_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RETRY_ROUNDS_SHEET);
  if (!sh || sh.getLastRow() < 2) return { ok: true, rows: [] };
  return { ok: true, rows: sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().map(function (r) { return [String(r[0]), String(r[1]), Number(r[2]) || 2, Number(r[3]), String(r[4])]; }) };
}

// 다시 풀기에서 또 틀린 문항 기록 (오답노트·다시풀기 PDF의 「N번 틀림」 표시용)
function actionRetryWrongLog_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('RetryWrong');
  if (!sh || sh.getLastRow() < 2) return { ok: true, rows: [] };
  return { ok: true, rows: sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().map(function (r) { return [String(r[0]), String(r[1]), Number(r[2])]; }) };
}
// 오답 다시 풀기 기록 조회 (강사용): 시험 기록 화면에 「오답노트」 배지로 함께 보여준다
function actionRetryLog_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName('Retries');
  if (!sh) return { ok: true, rows: [] };
  const titleOf = {};
  fillTitleOf_(ss, titleOf);
  const rows = sh.getDataRange().getValues().slice(1).map(function (r) {
    return { examId: String(r[0]), examTitle: titleOf[String(r[0])] || '(삭제된 시험)', studentName: String(r[1]), total: Number(r[2]) || 0, score: Number(r[3]) || 0, submittedAt: String(r[4]) };
  });
  // 회차별 다시 풀기(2차·3차…) 기록: 같은 학생·시험·회차를 한 줄로 묶어 N차 점수를 붙인다
  const seenRound = {}, roundRows = [];
  const rsh = ss.getSheetByName(RETRY_ROUNDS_SHEET);
  if (rsh && rsh.getLastRow() >= 2) {
    const ex = {}; ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues().slice(1).forEach(function (r) { if (r[0]) ex[String(r[0])] = r; });
    const agg = {};
    rsh.getRange(2, 1, rsh.getLastRow() - 1, 6).getValues().forEach(function (r) { const k = r[0] + '|' + nameKey_(r[1]) + '|' + (Number(r[2]) || 2); const a = agg[k] = agg[k] || { examId: String(r[0]), studentName: String(r[1]), round: Number(r[2]) || 2, total: 0, score: 0, at: '' }; a.total++; if (String(r[4]) === 'ok') a.score++; const t = String(r[5]); if (t > a.at) a.at = t; });
    Object.keys(agg).forEach(function (k) { const a = agg[k]; seenRound[a.examId + '|' + nameKey_(a.studentName)] = 1; const found = ex[a.examId] ? { row: ex[a.examId] } : null; let rs = null; try { if (found) rs = roundScore_(ss, found, a.studentName, a.round); } catch (e) {}
      roundRows.push({ examId: a.examId, examTitle: titleOf[a.examId] || '(삭제된 시험)', studentName: a.studentName, round: a.round, total: a.total, score: a.score, score100: rs ? rs.score100 : undefined, submittedAt: a.at }); });
  }
  const legacy = rows.filter(function (r) { return !seenRound[r.examId + '|' + nameKey_(r.studentName)]; });
  const all = roundRows.concat(legacy);
  all.sort(function (a, b) { return String(b.submittedAt) < String(a.submittedAt) ? -1 : 1; });
  return { ok: true, rows: all.slice(0, 300) };
}

// ───────── 약점 분석: 오답률 높은 문항 · 반복 오답 ─────────
// 시험 문항 → 문제은행 문항 연결: 문제은행에서 조합한 시험은 sourceQuestionIds로, 시험지로 올린 시험은 (시험 제목, 번호)로 찾는다.
// 반환: items(문항별 오답 통계, onlyKey 없을 때만), students(학생별 반복 오답·약점 단원)
const WEAK_Q_REPEAT = 2;      // 같은 문항을 이 횟수 이상 틀리면 "반복 오답"
const WEAK_UNIT_SCORE = 70;   // 한 시험에서 한 단원 점수가 이 점수 미만이고
const WEAK_UNIT_EXAMS = 2;    // 그런 시험이 이 개수 이상이면 "약점 단원" (단원 문항이 2개 이상인 시험만 셈)
function weakBuild_(ss, onlyKey) {
  const exam = {};
  ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues().slice(1).forEach(function (r) {
    if (!r[0]) return;
    exam[String(r[0])] = { id: String(r[0]), title: String(r[1]), correct: examAnswers_(r), src: safeJson_(r[7], []) };
  });
  const qById = {}, qByTN = {};
  questionsSheet_().getDataRange().getValues().slice(1).forEach(function (r) {
    if (!r[0]) return;
    const q = { id: String(r[0]), unit: String(r[1] || ''), source: String(r[3] || ''), fileId: String(r[6] || ''), grade: String(r[12] || ''), num: Number(r[16]) || 0 };
    qById[q.id] = q; if (q.source && q.num > 0) qByTN[q.source + '|' + q.num] = q;
  });
  const qrowsAll = questionsSheet_().getDataRange().getValues().slice(1), bmCache = {};
  const resolve = function (e, n) {
    if (e.src.length === e.correct.length && e.src[n - 1] && qById[String(e.src[n - 1])]) return qById[String(e.src[n - 1])];
    if (!bmCache[e.id]) { const m = bankMapForExam_(qrowsAll, e.title, [], e.correct.length), o = {}; Object.keys(m).forEach(function (k) { o[k] = qById[String(m[k][0])]; }); bmCache[e.id] = o; }
    return bmCache[e.id][n] || qByTN[e.title + '|' + n] || null;
  };
  const clr = {};      // 학생이 다시 풀어서 맞힌 기록 (이름|시험|번호 → 마지막으로 맞힌 시각). 그 뒤로 또 틀리지 않았다면 반복 오답에서 뺀다
  try { const cs = ss.getSheetByName('Cleared'); if (cs && cs.getLastRow() >= 2) cs.getRange(2, 1, cs.getLastRow() - 1, 4).getValues().forEach(function (r) { const k = nameKey_(r[1]) + '|' + r[0] + '|' + r[2], t = new Date(r[3]).getTime(); if (!(clr[k] >= t)) clr[k] = t; }); } catch (e) {}
  const items = {}, stu = {};
  ss.getSheetByName(SHEET_SCORES).getDataRange().getValues().slice(1).forEach(function (r) {
    const e = exam[String(r[0])]; if (!e) return;
    const key = nameKey_(r[1]), mine = !onlyKey || key === onlyKey;
    if (onlyKey && !mine) return;
    const given = String(r[2]).split(',');
    const st = mine ? (stu[key] || (stu[key] = { name: String(r[1]), q: {}, ue: {}, seen: {}, subs: 0 })) : null;
    const cur = {}, rts = new Date(r[5]).getTime();
    if (st) st.subs++;
    for (let n = 1; n <= e.correct.length; n++) {
      const c = e.correct[n - 1]; if (isSubjective_(c)) continue;
      const g = (given[n - 1] || '').trim(); if (g === '~') continue;
      const bq = resolve(e, n), ik = bq ? bq.id : (e.id + '|' + n), bad = !ansMatches_(g, c);
      if (!onlyKey) {
        const it = items[ik] || (items[ik] = { key: ik, qid: bq ? bq.id : '', examTitle: e.title, n: n, unit: bq ? bq.unit : '', grade: bq ? bq.grade : '', fileId: bq ? bq.fileId : '', tried: 0, wrong: 0 });
        it.tried++; if (bad) it.wrong++;
      }
      if (st) {
        if (bq) st.seen[bq.id] = 1;
        const badEff = bad && !(clr[key + '|' + e.id + '|' + n] >= rts);      // 다시 풀어서 맞힌 문항은 맞은 것으로 본다
        if (badEff) {
          const x = st.q[ik] || (st.q[ik] = { qid: bq ? bq.id : '', examTitle: e.title, n: n, unit: bq ? bq.unit : '', times: 0 });
          x.times++;
        }
        if (bq && bq.unit) { const u = cur[bq.unit] || (cur[bq.unit] = { tried: 0, wrong: 0 }); u.tried++; if (badEff) u.wrong++; }
      }
    }
    if (st) Object.keys(cur).forEach(function (un) { (st.ue[un] = st.ue[un] || {})[e.id] = cur[un]; });      // 같은 시험을 다시 냈으면 가장 최근 점수로 바꾼다
  });
  const students = {};
  Object.keys(stu).forEach(function (k) {
    const st = stu[k];
    const repeatQ = Object.keys(st.q).map(function (x) { return st.q[x]; }).filter(function (x) { return x.times >= WEAK_Q_REPEAT; }).sort(function (a, b) { return b.times - a.times; });
    const weakUnits = Object.keys(st.ue).map(function (un) {
      const low = Object.keys(st.ue[un]).map(function (id) { return st.ue[un][id]; }).filter(function (u) { return u.tried >= 2 && (u.tried - u.wrong) / u.tried * 100 < WEAK_UNIT_SCORE; });
      return { unit: un, count: low.length, avg: low.length ? Math.round(low.reduce(function (a, u) { return a + (u.tried - u.wrong) / u.tried * 100; }, 0) / low.length) : 0 };
    }).filter(function (u) { return u.count >= WEAK_UNIT_EXAMS; }).sort(function (a, b) { return b.count - a.count || a.avg - b.avg; });
    students[k] = { name: st.name, repeatQ: repeatQ, weakUnits: weakUnits, seen: st.seen };
  });
  return { items: Object.keys(items).map(function (k) { return items[k]; }), students: students, qById: qById };
}

// 강사용: 오답률 높은 문항 + 반복 오답 학생(유사 문항 후보 포함)
function actionWeakReport_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  if (p.countOnly) { const c = cacheGet_('c_weak_count'); if (c) return c; }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const w = weakBuild_(ss, '');
  const minTried = Math.max(1, Number(p.minTried) || 3), minRate = Math.max(1, Math.min(100, Number(p.minRate) || 50));
  const hard = w.items.filter(function (i) { return i.tried >= minTried && i.wrong / i.tried * 100 >= minRate; })
    .map(function (i) { i.rate = Math.round(i.wrong / i.tried * 100); return i; })
    .sort(function (a, b) { return b.rate - a.rate || b.tried - a.tried; }).slice(0, 120);
  const byUnit = {};
  Object.keys(w.qById).forEach(function (id) { const q = w.qById[id]; if (q.unit) (byUnit[q.unit] = byUnit[q.unit] || []).push(id); });
  const students = [];
  Object.keys(w.students).forEach(function (k) {
    const st = w.students[k];
    if (!st.repeatQ.length && !st.weakUnits.length) return;
    const similar = [];
    st.weakUnits.forEach(function (u) { (byUnit[u.unit] || []).filter(function (id) { return !st.seen[id]; }).slice(0, 8).forEach(function (id) { similar.push(id); }); });
    students.push({ name: st.name, repeatQ: st.repeatQ.slice(0, 10), weakUnits: st.weakUnits, similarIds: similar });
  });
  students.sort(function (a, b) { return (b.repeatQ.length + b.weakUnits.length) - (a.repeatQ.length + a.weakUnits.length); });
  const out = { ok: true, hard: hard, students: students, count: students.length };
  if (p.countOnly) { const lite = { ok: true, hard: [], students: [], count: students.length }; cachePut_('c_weak_count', lite, 600); return lite; }
  return out;
}

// 한 학생의 반복 오답 요약 (학생 앱·제출 알림용)
function weakOfStudent_(ss, name) {
  try { const w = weakBuild_(ss, nameKey_(name)), st = w.students[nameKey_(name)]; return st ? { repeatQ: st.repeatQ.slice(0, 5), weakUnits: st.weakUnits.slice(0, 3) } : { repeatQ: [], weakUnits: [] }; } catch (e) { return { repeatQ: [], weakUnits: [] }; }
}
function weakText_(wk, examTitle) {
  const bits = [];
  wk.repeatQ.forEach(function (x) { if (!examTitle || x.examTitle === examTitle) bits.push(x.examTitle + ' ' + x.n + '번(' + x.times + '번째 오답)'); });
  wk.weakUnits.forEach(function (u) { bits.push('「' + u.unit + '」 단원 ' + u.count + '개 시험에서 ' + WEAK_UNIT_SCORE + '점 미만'); });
  return bits.slice(0, 4).join(', ');
}


// ────────────── 오답 복습 (간격 복습 · 연속 일수 · 칭찬) ──────────────
// 흐름: 못 푼 문제(todo) → 다시 풀어서 맞힘(solved, 3일 뒤 다시 확인) → 3일 뒤 다시 맞힘(mastered 완전 해결)
//       중간에 한 번이라도 틀리면 다시 todo.  solved 상태로 3일이 지나면 due(다시 확인할 문제)로 바뀐다.
const REVIEW_GAP_MS = 3 * 24 * 3600 * 1000;
// 맞힘(Cleared)/틀림(ReviewFail) 기록 → "이름|시험|번호" 별 시간순 목록. onlyKey 가 있으면 그 학생 것만.
function reviewEvents_(ss, onlyKey) {
  const out = {};
  [['Cleared', true], ['ReviewFail', false]].forEach(function (d) {
    try {
      const sh = ss.getSheetByName(d[0]); if (!sh || sh.getLastRow() < 2) return;
      sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
        const k = nameKey_(r[1]); if (onlyKey && k !== onlyKey) return;
        const t = new Date(r[3]).getTime(); if (!t) return;
        const id = k + '|' + r[0] + '|' + r[2];
        (out[id] || (out[id] = [])).push({ t: t, ok: d[1] });
      });
    } catch (e) {}
  });
  Object.keys(out).forEach(function (k) { out[k].sort(function (a, b) { return a.t - b.t; }); });
  return out;
}
function itemState_(evs, subTs, now) {
  let stage = 'todo', solvedAt = 0;
  (evs || []).forEach(function (e) {
    if (e.t < subTs) return;
    if (!e.ok) { stage = 'todo'; solvedAt = 0; return; }
    if (stage === 'todo') { stage = 'solved'; solvedAt = e.t; }
    else if (stage === 'solved' && e.t - solvedAt >= REVIEW_GAP_MS) stage = 'mastered';
  });
  if (stage === 'solved') {
    const left = solvedAt + REVIEW_GAP_MS - now;
    if (left <= 0) return { state: 'due', dueInDays: 0 };
    return { state: 'solved', dueInDays: Math.ceil(left / (24 * 3600 * 1000)) };
  }
  return { state: stage, dueInDays: 0 };
}
function kstDay_(t) { return Utilities.formatDate(new Date(t), 'Asia/Seoul', 'yyyy-MM-dd'); }
// 학생별 복습 현황 (onlyKey 없으면 전체 학생)
function reviewCore_(ss, onlyKey) {
  const now = Date.now(), evM = reviewEvents_(ss, onlyKey);
  const exam = {};
  ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues().slice(1).forEach(function (r) { if (r[0]) exam[String(r[0])] = { title: String(r[1]), correct: examAnswers_(r) }; });
  const latest = {};
  ss.getSheetByName(SHEET_SCORES).getDataRange().getValues().slice(1).forEach(function (r) {
    const key = nameKey_(r[1]); if (!key || (onlyKey && key !== onlyKey) || !exam[String(r[0])]) return;
    const id = key + '|' + r[0], t = new Date(r[5]).getTime() || 0;
    if (!latest[id] || t >= latest[id].t) latest[id] = { key: key, name: String(r[1]), examId: String(r[0]), given: String(r[2]).split(','), t: t };
  });
  const stu = {};
  const get = function (key, name) { return stu[key] || (stu[key] = { name: name, total: 0, todo: 0, due: 0, solved: 0, mastered: 0, okTotal: 0, byExam: {}, days: {}, lastAt: 0 }); };
  Object.keys(latest).forEach(function (id) {
    const L = latest[id], e = exam[L.examId], s = get(L.key, L.name);
    for (let i = 0; i < e.correct.length; i++) {
      const c = e.correct[i], g = L.given[i];
      if (isSubjective_(c) || g === '~' || g === undefined || g === '') continue;
      if (ansMatches_(normAns_(g), c)) continue;
      const st = itemState_(evM[L.key + '|' + L.examId + '|' + (i + 1)], L.t, now);
      s.total++; s[st.state]++;
      const b = s.byExam[L.examId] || (s.byExam[L.examId] = { total: 0, done: 0 });
      b.total++; if (st.state === 'solved' || st.state === 'mastered') b.done++;
    }
  });
  Object.keys(evM).forEach(function (k) {
    const key = k.split('|')[0], s = stu[key]; if (!s) return;
    evM[k].forEach(function (e) { s.days[kstDay_(e.t)] = 1; if (e.ok) s.okTotal++; if (e.t > s.lastAt) s.lastAt = e.t; });
  });
  const today = kstDay_(now), yest = kstDay_(now - 24 * 3600 * 1000);
  Object.keys(stu).forEach(function (key) {
    const s = stu[key]; let streak = 0, t = s.days[today] ? now : (s.days[yest] ? now - 24 * 3600 * 1000 : 0);
    while (t && s.days[kstDay_(t)]) { streak++; t -= 24 * 3600 * 1000; }
    s.streak = streak; s.today = !!s.days[today];
  });
  return stu;
}
// 학생 화면용
function reviewProgress_(ss, name) {
  const key = nameKey_(name);
  try {
    const s = reviewCore_(ss, key)[key];
    if (!s) return { total: 0, done: 0, todo: 0, due: 0, mastered: 0, streak: 0, okTotal: 0, today: false, byExam: {} };
    return { total: s.total, done: s.solved + s.mastered, todo: s.todo, due: s.due, mastered: s.mastered, streak: s.streak, okTotal: s.okTotal, today: s.today, byExam: s.byExam };
  } catch (e) { return { total: 0, done: 0, todo: 0, due: 0, mastered: 0, streak: 0, okTotal: 0, today: false, byExam: {} }; }
}
// 선생님용: 학생별 복습 현황
function actionReviewReport_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), st = reviewCore_(ss, null), now = Date.now();
  const rows = Object.keys(st).map(function (k) {
    const s = st[k];
    return { name: s.name, total: s.total, todo: s.todo, due: s.due, solved: s.solved, mastered: s.mastered, streak: s.streak, okTotal: s.okTotal, lastAt: s.lastAt ? new Date(s.lastAt).toISOString() : '', idleDays: s.lastAt ? Math.floor((now - s.lastAt) / (24 * 3600 * 1000)) : null };
  }).filter(function (r) { return r.total > 0; });
  rows.sort(function (a, b) { return (b.todo + b.due) - (a.todo + a.due); });
  return { ok: true, rows: rows };
}
// 매일 저녁 6시: 복습할 문제가 남은 학생에게 푸시
function dailyReviewPush_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), st = reviewCore_(ss, null);
  Object.keys(st).forEach(function (k) {
    const s = st[k], left = s.todo + s.due; if (!left || s.today) return;
    const body = s.due ? '다시 확인할 문제 ' + s.due + '개 포함 · 5분이면 끝나요' : '틀린 문제 다시 풀면 점점 줄어들어요';
    const head = s.streak > 0 ? '🔥 ' + s.streak + '일 연속 복습 중! 오늘 복습할 문제 ' + left + '개' : '📝 오늘 복습할 문제 ' + left + '개';
    try { pushToStudent_(s.name, head, body); } catch (e) {}
  });
}
function ensureDailyReview_() {
  try {
    const c = CacheService.getScriptCache(); if (c.get('daily_rv')) return;
    if (!hasTrigger_('dailyReviewPush_')) ScriptApp.newTrigger('dailyReviewPush_').timeBased().everyDays(1).atHour(18).inTimezone('Asia/Seoul').create();
    c.put('daily_rv', '1', 21600);
  } catch (e) {}
}


// 홈 화면 배지(새 제출·미제출, 가입 승인 대기, 반복 오답)를 한 번에 — 요청을 3번 보내던 것을 1번으로
function actionHomeBadges_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const out = { ok: true };
  try { out.alerts = actionListAlerts_(p); } catch (e) { out.alerts = null; }
  try { const r = actionListStudents_(p); out.pending = r.ok ? r.students.filter(function (x) { return x.pending; }).length : 0; } catch (e) { out.pending = 0; }
  try { const sc = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES), ln = sc.getLastRow(); let n = 0; if (ln >= 2) sc.getRange(2, 8, ln - 1, 3).getValues().forEach(function (r) { if (r[1] && String(r[1]) !== 'N' && !r[2] && !(Number(r[0]) >= 1)) n++; }); out.fixReq = n; } catch (e) { out.fixReq = 0; }
  try { const sc2 = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_SCORES); out.scoreRows = sc2 ? Math.max(0, sc2.getLastRow() - 1) : 0; } catch (e) { out.scoreRows = 0; }      // 제출 기록 줄 수 (홈에서 「새 학기 정리 권장」 안내용)
  try { const w = actionWeakReport_({ password: p.password, countOnly: true }); out.weak = w.ok ? w.count : 0; } catch (e) { out.weak = 0; }
  return out;
}


// ────────────── 최근 삭제 (휴지통): 시험지·문항·제출 기록을 지울 때 내용을 「Trash」 시트에 남겨 두었다가 30일 안에 되살린다 ──
const TRASH_HEADERS = ['gid', 'itemId', 'type', 'label', 'deletedAt', 'idx', 'n', 'data'];
const TRASH_DAYS = 30;
function trashSheet_(ss) { return ensureSheet_(ss, 'Trash', TRASH_HEADERS); }
function trashQLabel_(v) { return (String(v[3] || '') + (v[16] ? ' ' + v[16] + '번' : '') + ' · ' + String(v[1] || '')).trim(); }
// 내용을 JSON 으로 만들어 4만 자씩 나눠 저장한다 (한 칸에는 5만 자까지만 들어가요). 숫자처럼 보이는 조각이 숫자로 바뀌지 않게 앞에 J 를 붙인다.
function trashRows_(gid, type, label, payload) {
  const t = JSON.stringify(payload), size = 40000, n = Math.max(1, Math.ceil(t.length / size));
  const itemId = Utilities.getUuid().slice(0, 8), now = new Date().toISOString(), rows = [];
  for (let i = 0; i < n; i++) rows.push([gid, itemId, type, label, now, i, n, 'J' + t.substr(i * size, size)]);
  return rows;
}
// 드라이브 파일을 휴지통으로: UrlFetchApp.fetchAll로 동시에 처리하고, 실패한 것만 DriveApp으로 하나씩 처리한다
function trashFilesFast_(ids) {
  ids = ids.filter(function (x) { return x; });
  if (!ids.length) return;
  const failed = [];
  try {
    const token = ScriptApp.getOAuthToken();
    for (let a = 0; a < ids.length; a += 100) {
      const part = ids.slice(a, a + 100);
      const reqs = part.map(function (id) { return { url: 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?supportsAllDrives=true&fields=id', method: 'patch', contentType: 'application/json', payload: '{"trashed":true}', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true }; });
      const resps = UrlFetchApp.fetchAll(reqs);
      resps.forEach(function (r, k) { if (r.getResponseCode() !== 200 && r.getResponseCode() !== 404) failed.push(part[k]); });
    }
  } catch (e) { failed.length = 0; ids.forEach(function (x) { failed.push(x); }); }
  failed.forEach(function (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} });
}
function trashPut_(ss, gid, type, label, payload) {
  const sh = trashSheet_(ss), t = JSON.stringify(payload), size = 40000, n = Math.max(1, Math.ceil(t.length / size));
  const itemId = Utilities.getUuid().slice(0, 8), now = new Date().toISOString(), rows = [];
  for (let i = 0; i < n; i++) rows.push([gid, itemId, type, label, now, i, n, 'J' + t.substr(i * size, size)]);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, TRASH_HEADERS.length).setValues(rows);
}
function trashRead_(ss) {
  const sh = trashSheet_(ss), last = sh.getLastRow(); if (last < 2) return { sh: sh, items: [] };
  const vals = sh.getRange(2, 1, last - 1, TRASH_HEADERS.length).getValues(), by = {}, order = [];
  vals.forEach(function (r, i) {
    const id = String(r[1]); if (!by[id]) { by[id] = { gid: String(r[0]), itemId: id, type: String(r[2]), label: String(r[3]), at: String(r[4]), parts: [], rows: [] }; order.push(id); }
    by[id].parts[Number(r[5])] = String(r[7]).slice(1); by[id].rows.push(i + 2);
  });
  return { sh: sh, items: order.map(function (id) { return by[id]; }) };
}
function actionListTrash_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tr = trashRead_(ss), cutoff = Date.now() - TRASH_DAYS * 86400000;
  // 30일이 지난 것은 비운다 (드라이브 휴지통도 30일 뒤에 비워져요)
  const old = []; tr.items.forEach(function (it) { if (new Date(it.at).getTime() < cutoff) it.rows.forEach(function (r) { old.push(r); }); });
  if (old.length) { old.sort(function (a, b) { return b - a; }).forEach(function (r) { try { tr.sh.deleteRow(r); } catch (e) {} }); return actionListTrash_(p); }
  const groups = {}, order = [];
  tr.items.forEach(function (it) {
    const g = groups[it.gid] || (groups[it.gid] = { gid: it.gid, at: it.at, exams: [], questions: 0, submissions: 0, scores: 0, qLabels: [] }); if (!groups[it.gid].seen) { groups[it.gid].seen = 1; order.push(it.gid); }
    if (it.type === 'exam') g.exams.push(it.label); else if (it.type === 'question') { g.questions++; if (g.qLabels.length < 3) g.qLabels.push(it.label); } else if (it.type === 'submission') { g.submissions++; g.qLabels.push(it.label); } else if (it.type === 'scores') { const m = it.label.match(/\d+/); g.scores += m ? Number(m[0]) : 0; }
    if (it.at > g.at) g.at = it.at;
  });
  const list = order.map(function (gid) {
    const g = groups[gid]; let kind, label;
    if (g.exams.length) { kind = 'exam'; label = g.exams.length === 1 ? g.exams[0] : g.exams[0] + ' 외 ' + (g.exams.length - 1) + '개'; if (g.scores) label += ' (제출 기록 ' + g.scores + '건 포함)'; }
    else if (g.questions) { kind = 'question'; label = '문제은행 문항 ' + g.questions + '개 · ' + g.qLabels.join(', ') + (g.questions > 3 ? ' …' : ''); }
    else { kind = 'submission'; label = g.qLabels.join(', '); }
    return { gid: gid, kind: kind, label: label, at: g.at, count: g.exams.length || g.questions || g.submissions || 1 };
  }).sort(function (a, b) { return a.at < b.at ? 1 : -1; });
  return { ok: true, items: list, days: TRASH_DAYS };
}
function actionRestoreTrash_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const gid = String(p.gid || ''); if (!gid) return { ok: false, error: '되살릴 항목이 없어요.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tr = trashRead_(ss), mine = tr.items.filter(function (it) { return it.gid === gid; });
  if (!mine.length) { lock.releaseLock(); return { ok: false, error: '이미 되살렸거나 보관 기간(30일)이 지난 항목이에요.' }; }
  const out = { exams: 0, questions: 0, submissions: 0, scores: 0, skipped: 0 }, doneRows = [];
  try {
    const untrash = function (id) { if (id) { try { DriveApp.getFileById(id).setTrashed(false); } catch (e) {} } };
    const appendRows = function (sheet, rows) { if (!rows.length) return; const w = Math.max.apply(null, rows.map(function (r) { return r.length; })); const fixed = rows.map(function (r) { const c = r.slice(); while (c.length < w) c.push(''); return c; }); sheet.getRange(sheet.getLastRow() + 1, 1, fixed.length, w).setValues(fixed); };
    const examsSheet = ss.getSheetByName(SHEET_EXAMS), haveExam = {};
    examsSheet.getDataRange().getValues().slice(1).forEach(function (r) { haveExam[String(r[0])] = 1; });
    mine.forEach(function (it) {
      let payload; try { payload = JSON.parse(it.parts.join('')); } catch (e) { return; }
      if (it.type === 'exam') {
        if (haveExam[String(payload[0])]) { out.skipped++; } else { appendRows(examsSheet, [payload]); untrash(payload[4]); untrash(fileIdFromUrl_(payload[6])); out.exams++; haveExam[String(payload[0])] = 1; }
      } else if (it.type === 'scores') { appendRows(ss.getSheetByName(SHEET_SCORES), payload); out.scores += payload.length; }
      else if (it.type === 'question') {
        const qs = questionsSheet_(); const exist = {}; if (qs.getLastRow() >= 2) qs.getRange(2, 1, qs.getLastRow() - 1, 1).getValues().forEach(function (r) { exist[String(r[0])] = 1; });
        if (exist[String(payload[0])]) { out.skipped++; } else { appendRows(qs, [payload]); untrash(payload[6]); untrash(payload[7]); out.questions++; }
      } else if (it.type === 'submission') { appendRows(ss.getSheetByName(SHEET_SCORES), [payload]); out.submissions++; }
      it.rows.forEach(function (r) { doneRows.push(r); });
    });
    doneRows.sort(function (a, b) { return b - a; }).forEach(function (r) { try { tr.sh.deleteRow(r); } catch (e) {} });
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  return { ok: true, restored: out };
}


// ────────────── 숙제 (알림장 앱 → 학생 앱) ──────────────
// 알림장 앱에서 「카톡/문자로 공유할 내용 복사」를 누를 때 같은 내용이 학생 앱 숙제란에도 올라오고 푸시 알림이 가요.
const HW_HEADERS = ['id', 'studentName', 'createdAt', 'date', 'bookLesson', 'homework', 'text', 'doneAt', 'pushedAt', 'dueAt', 'remindAt', 'remindedAt', 'readAt'];
function hwSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('Homework');
  if (sh && sh.getLastColumn() >= HW_HEADERS.length) return sh;          // 빠른 길: 매번 서식·머리글을 다시 만지지 않는다 (학생 앱을 열 때마다 불리는 함수)
  sh = ensureSheet_(ss, 'Homework', HW_HEADERS);
  try { if (sh.getLastColumn() < HW_HEADERS.length) sh.getRange(1, 1, 1, HW_HEADERS.length).setValues([HW_HEADERS]); } catch (e) {}   // 예전 시트에 마감 열 추가
  try { sh.getRange(1, 1, sh.getMaxRows(), HW_HEADERS.length).setNumberFormat('@'); } catch (e) {}   // 날짜·'1-1' 같은 글자가 시트에서 날짜로 바뀌지 않게 글자 서식으로
  return sh;
}
function hwStr_(v, fmt) { return v instanceof Date ? Utilities.formatDate(v, 'Asia/Seoul', fmt || 'yyyy-MM-dd') : String(v == null ? '' : v); }
function hwItemsFor_(key) {
  try {
    const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return [];
    const cut = Date.now() - 30 * 86400000, out = [];
    sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues().forEach(function (r) {
      if (nameKey_(r[1]) !== key) return;
      if (new Date(r[2]).getTime() < cut) return;
      out.push({ id: String(r[0]), date: hwStr_(r[3]), bookLesson: hwStr_(r[4]), homework: String(r[5]), text: String(r[6]), doneAt: hwStr_(r[7], "yyyy-MM-dd'T'HH:mm:ss"), dueAt: hwStr_(r[9], "yyyy-MM-dd'T'HH:mm:ss"), readAt: hwStr_(r[12], "yyyy-MM-dd'T'HH:mm:ss") });
    });
    out.sort(function (a, b) { return a.date < b.date ? 1 : (a.date > b.date ? -1 : 0); });
    return out.slice(0, 30);
  } catch (e) { return []; }
}
// 한 달(30일) 지난 숙제는 시트에서 지운다 (숙제를 올릴 때마다 함께 정리)
function hwPurgeOld_(sh) {
  try {
    const last = sh.getLastRow(); if (last < 2) return;
    const cut = Date.now() - 30 * 86400000, vals = sh.getRange(2, 3, last - 1, 1).getValues();
    for (let i = vals.length - 1; i >= 0; i--) { const t = new Date(vals[i][0]).getTime(); if (t && t < cut) sh.deleteRow(i + 2); }
  } catch (e) {}
}
function hwIso_(v) { if (!v) return ''; const d = new Date(v); return isNaN(d.getTime()) ? '' : d.toISOString(); }
// 마감 알림 기본 시각: 마감일 전날 밤 10시(한국 시간)
function hwDefaultRemind_(dueIso) {
  const d = new Date(new Date(dueIso).getTime() + 9 * 3600000 - 86400000);     // 한국 시간 기준 전날
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 22 - 9, 0, 0)).toISOString();
}
// 10분마다 도는 기한 확인에서 호출: 알림 시각이 지났고 아직 안 한 숙제에만 푸시
function hwRemind_() {
  const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return;
  const vals = sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues(), now = Date.now();
  vals.forEach(function (r, i) {
    const rem = r[10] ? new Date(r[10]).getTime() : 0, due = r[9] ? new Date(r[9]).getTime() : 0;
    if (!rem || r[11] || r[7] || rem > now || (due && now > due + 6 * 3600000)) return;
    sh.getRange(i + 2, 12).setValue(new Date().toISOString());
    try { pushToStudent_(String(r[1]), '⏰ 숙제 마감이 다가와요', (r[4] ? r[4] + ' · ' : '') + String(r[5]).replace(/\s+/g, ' ').slice(0, 60) + (due ? ' · 마감 ' + Utilities.formatDate(new Date(due), 'Asia/Seoul', 'M/d(E) HH:mm') : '')); } catch (e) {}
  });
}
function actionAddHomework_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const name = cleanText_(p.studentName, 40), hw = cleanText_(p.homework, 2000), bl = cleanText_(p.bookLesson, 200), text = cleanText_(p.text, 3000);
  if (!name) return { ok: false, error: '학생 이름이 없어요.' };
  if (!hw || hw === '-') return { ok: true, skipped: true };
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  let changed = true, isNew = true;
  try {
    const sh = hwSheet_(), last = sh.getLastRow(), key = nameKey_(name), today = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd');
    let row = 0;
    if (last >= 2) {
      const vals = sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues();
      for (let i = vals.length - 1; i >= 0; i--) if (nameKey_(vals[i][1]) === key && hwStr_(vals[i][3]) === today && hwStr_(vals[i][4]) === bl) { row = i + 2; changed = String(vals[i][5]) !== hw; break; }
    }
    const dueIso = hwIso_(p.dueAt), remIso = hwIso_(p.remindAt) || (dueIso ? hwDefaultRemind_(dueIso) : '');
    if (row) { isNew = false; if (changed) { sh.getRange(row, 6, 1, 4).setValues([[hw, text, '', '']]); sh.getRange(row, 10, 1, 3).setValues([[dueIso, remIso, '']]); } else { sh.getRange(row, 7).setValue(text); if (dueIso) sh.getRange(row, 10, 1, 2).setValues([[dueIso, remIso]]); } }
    else sh.appendRow([Utilities.getUuid().slice(0, 12), name, new Date().toISOString(), today, bl, hw, text, '', '', dueIso, remIso, '', '']);
    hwPurgeOld_(sh);
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  let pushed = false;
  if (isNew || changed) { try { pushed = pushToStudent_(name, '📚 오늘 숙제가 올라왔어요', (bl ? bl + ' · ' : '') + hw.replace(/\s+/g, ' ').slice(0, 90)); } catch (e) {} }
  return { ok: true, isNew: isNew, pushed: pushed, registered: !!stuFind_(name) };
}
// 학생 앱 홈에서 숙제가 화면에 보였을 때 「읽음」으로 기록 (처음 본 시각만 남긴다)
function actionStuHomeworkSeen_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const ids = {}; (Array.isArray(p.ids) ? p.ids : []).slice(0, 40).forEach(function (x) { ids[String(x)] = 1; });
  const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: true, marked: 0 };
  const vals = sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues(), key = nameKey_(a.display), now = new Date().toISOString(); let n = 0;
  for (let i = 0; i < vals.length; i++) if (ids[String(vals[i][0])] && nameKey_(vals[i][1]) === key && !vals[i][12]) { sh.getRange(i + 2, 13).setValue(now); n++; }
  return { ok: true, marked: n };
}
function actionStuHomeworkDone_(p) {
  const a = stuAuth_(p); if (!a.ok) return a;
  const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: false, error: '숙제를 찾지 못했어요.' };
  const vals = sh.getRange(2, 1, last - 1, 1).getValues(), key = nameKey_(a.display);
  for (let i = 0; i < vals.length; i++) if (String(vals[i][0]) === String(p.id)) {
    if (nameKey_(sh.getRange(i + 2, 2).getValue()) !== key) return { ok: false, error: '내 숙제가 아니에요.' };
    const done = !(p.done === false || p.done === 'false');
    sh.getRange(i + 2, 8).setValue(done ? new Date().toISOString() : '');
    return { ok: true, doneAt: done ? 'now' : '' };
  }
  return { ok: false, error: '숙제를 찾지 못했어요.' };
}
// 선생님용: 최근 며칠(기본 7일) 숙제만 남기고 나머지 숙제 기록 삭제 (알림장 앱 「최근 1주일만 남기고 삭제」)
function actionPurgeHomework_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const days = Math.max(1, Number(p.keepDays) || 7);
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: true, removed: 0 };
    const vals = sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues();
    const cut = Date.now() - days * 86400000;
    const keep = vals.filter(function (r) { const t = new Date(r[2]).getTime(); return !t || t >= cut; });
    const removed = vals.length - keep.length;
    if (!removed) return { ok: true, removed: 0 };
    sh.getRange(2, 1, last - 1, HW_HEADERS.length).clearContent();
    if (keep.length) { sh.getRange(2, 1, keep.length, HW_HEADERS.length).setValues(keep); if (last - 1 > keep.length) sh.deleteRows(keep.length + 2, last - 1 - keep.length); }
    return { ok: true, removed: removed };
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
}
// 선생님용: 최근 숙제와 학생별 확인 여부
function actionListHomework_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const sh = hwSheet_(), last = sh.getLastRow(); if (last < 2) return { ok: true, items: [] };
  const cut = Date.now() - 14 * 86400000, out = [];
  sh.getRange(2, 1, last - 1, HW_HEADERS.length).getValues().forEach(function (r) { if (new Date(r[2]).getTime() >= cut) out.push({ name: String(r[1]), date: hwStr_(r[3]), bookLesson: hwStr_(r[4]), homework: String(r[5]), doneAt: hwStr_(r[7]), dueAt: hwStr_(r[9], "yyyy-MM-dd'T'HH:mm:ss"), readAt: hwStr_(r[12], "yyyy-MM-dd'T'HH:mm:ss") }); });
  out.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  return { ok: true, items: out.slice(0, 300) };
}


// 삭제한 뒤 같은 단원으로 다시 등록한 시험지를 찾아, 예전 QR(예전 시험 번호)이 새 시험지로 열리게 이어 준다.
// 휴지통(30일)에 있는 삭제된 시험지의 교재 번호+단원 이름이 지금 시험지와 같으면 짝으로 본다.
// p.apply 가 없으면 「후보만 보여 주기」(아무것도 바꾸지 않음), 있으면 [{oldId,newId}] 중 후보와 일치하는 것만 이어 준다.
function actionRelinkOldQr_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  const cands = []; let noneN = 0, linked = 0;
  try {
    const tr = trashRead_(ss), data = exams.getDataRange().getValues(), live = [];
    for (let i = 1; i < data.length; i++) { const rc = safeJson_(data[i][8], null); if (rc && rc.book) live.push({ i: i, id: String(data[i][0]), rc: rc, title: String(data[i][1]) }); }
    const have = {}; data.slice(1).forEach(function (r) { have[String(r[0])] = 1; });
    const seen = {};
    tr.items.forEach(function (it) {
      if (it.type !== 'exam') return;
      let row; try { row = JSON.parse(it.parts.join('')); } catch (e) { return; }
      const oldId = String(row[0]); if (have[oldId] || seen[oldId]) return; seen[oldId] = 1;
      const orc = safeJson_(row[8], null); if (!orc || !orc.book) return;
      const books = [String(orc.book)].concat((orc.books || []).map(String));
      const label = String(orc.label || row[1]);
      const cand = live.filter(function (x) { const xb = [String(x.rc.book)].concat((x.rc.books || []).map(String)); return xb.some(function (b) { return books.indexOf(b) >= 0; }) && String(x.rc.label || x.title) === label; });
      if (cand.length !== 1) { noneN++; return; }
      const c = cand[0];
      if ((c.rc.aliases || []).map(String).indexOf(oldId) >= 0) return;      // 이미 이어져 있음
      cands.push({ oldId: oldId, newId: c.id, label: label, oldTitle: String(row[1]), newTitle: c.title, deletedAt: it.at, _c: c });
    });
    if (p.auto === true && Array.isArray(p.newIds)) {      // 교재를 다시 등록할 때: 이번에 등록한 시험지에 대해서만 자동으로 이어 준다
      const nw = {}; p.newIds.forEach(function (x) { nw[String(x)] = 1; });
      p.apply = cands.filter(function (k) { return nw[k.newId]; }).map(function (k) { return { oldId: k.oldId, newId: k.newId }; });
    }
    if (Array.isArray(p.apply)) {
      const want = {}; p.apply.forEach(function (x) { want[String(x.oldId) + '>' + String(x.newId)] = 1; });
      cands.forEach(function (k) {
        if (!want[k.oldId + '>' + k.newId]) return;
        const al = (k._c.rc.aliases || []).map(String); al.push(k.oldId); k._c.rc.aliases = al;
        exams.getRange(k._c.i + 1, 9).setValue(JSON.stringify(k._c.rc)); linked++;
      });
    }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  if (linked) bustCache_();
  return { ok: true, linked: linked, candidates: cands.map(function (k) { return { oldId: k.oldId, newId: k.newId, label: k.label, oldTitle: k.oldTitle, newTitle: k.newTitle, deletedAt: k.deletedAt }; }), noneCount: noneN };
}

// 이 시험지에 이어붙인 예전 QR(별칭)을 모두 해제한다. 해제하면 그 예전 QR은 다시 「존재하지 않는 시험」이 된다.
function actionUnlinkOldQr_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  let n = 0;
  try {
    if (p.all === true) {
      const all = exams.getDataRange().getValues();
      for (let i = 1; i < all.length; i++) {
        const t = String(all[i][8] || ''); if (t.indexOf('"aliases"') < 0) continue;
        const rc0 = safeJson_(t, null); if (rc0 && rc0.aliases && rc0.aliases.length) { n += rc0.aliases.length; delete rc0.aliases; exams.getRange(i + 1, 9).setValue(JSON.stringify(rc0)); }
      }
      if (n) bustCache_();
      return { ok: true, removed: n };
    }
    const data = exams.getDataRange().getValues();
    let rowIndex = 0; for (let i = 1; i < data.length; i++) if (String(data[i][0]) === String(p.id)) { rowIndex = i + 1; break; }
    if (!rowIndex) return { ok: false, error: '존재하지 않는 시험이에요.' };
    const rc = safeJson_(data[rowIndex - 1][8], null);
    if (rc && rc.aliases && rc.aliases.length) { n = rc.aliases.length; delete rc.aliases; exams.getRange(rowIndex, 9).setValue(JSON.stringify(rc)); }
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  if (n) bustCache_();
  return { ok: true, removed: n };
}


// ───────── 「(삭제된 시험)」 기록을 지금 시험지로 옮기기 ─────────
// 휴지통 기간(30일)이 지났거나, 교재로 등록하지 않아 자동 후보가 안 나오는 삭제된 시험지의 기록을 선생님이 직접 고른 시험지로 옮긴다.
// 옮기면 그 기록이 새 시험지의 제목·정답으로 다시 채점되어, 오답노트·틀린 문제 다시 풀기·성적 추이에 정상으로 나온다.
function actionOrphanRecords_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), ed = ss.getSheetByName(SHEET_EXAMS).getDataRange().getValues();
  const live = {}, exams = [];
  for (let i = 1; i < ed.length; i++) {
    const r = ed[i]; if (!r[0]) continue; live[String(r[0])] = 1;
    const rc = safeJson_(r[8], null); if (rc && rc.aliases) rc.aliases.forEach(function (al) { live[String(al)] = 1; });
    exams.push({ id: String(r[0]), title: String(r[1]), count: examAnswers_(r).length, createdAt: r[3] instanceof Date ? r[3].toISOString() : String(r[3] || '') });
  }
  exams.sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; });
  const trashTitle = {};
  try { trashRead_(ss).items.forEach(function (it) { if (it.type !== 'exam') return; try { const row = JSON.parse(it.parts.join('')); trashTitle[String(row[0])] = String(row[1]); } catch (e) {} }); } catch (e) {}
  const sd = ss.getSheetByName(SHEET_SCORES).getDataRange().getValues(), by = {};
  for (let i = 1; i < sd.length; i++) {
    const id = String(sd[i][0]); if (!id || live[id]) continue;
    const o = by[id] || (by[id] = { oldId: id, count: 0, names: [], answerCount: 0, last: '' });
    o.count++;
    const nm = String(sd[i][1] || '').trim(); if (nm && o.names.indexOf(nm) < 0) o.names.push(nm);
    o.answerCount = Math.max(o.answerCount, String(sd[i][2] || '').split(',').length);
    const t = sd[i][5] instanceof Date ? sd[i][5].toISOString() : String(sd[i][5] || ''); if (t > o.last) o.last = t;
  }
  const items = Object.keys(by).map(function (k) { const o = by[k]; o.title = trashTitle[k] || ''; return o; }).sort(function (a, b) { return a.last < b.last ? 1 : -1; });
  return { ok: true, items: items, exams: exams };
}
function actionMoveOrphanRecords_(p) {
  if (!checkPassword_(p.password)) return { ok: false, error: '로그인이 필요해요.' };
  const oldId = String(p.oldId || ''), newId = String(p.newId || '');
  if (!oldId || !newId || oldId === newId) return { ok: false, error: '옮길 시험지를 골라 주세요.' };
  const ss = SpreadsheetApp.getActiveSpreadsheet(), exams = ss.getSheetByName(SHEET_EXAMS);
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  const moved = {};
  try {
    const ed = exams.getRange(2, 1, Math.max(1, exams.getLastRow() - 1), 1).getValues();
    if (ed.some(function (r) { return String(r[0]) === oldId; })) return { ok: false, error: '이 시험지는 아직 있어요. 삭제된 시험지 기록만 옮길 수 있어요.' };
    let tRow = 0; for (let i = 0; i < ed.length; i++) if (String(ed[i][0]) === newId) { tRow = i + 2; break; }
    if (!tRow) return { ok: false, error: '옮길 시험지를 찾지 못했어요.' };
    const target = exams.getRange(tRow, 1, 1, exams.getLastColumn()).getValues()[0], correct = examAnswers_(target);
    // 1) 점수 기록: 시험 번호를 바꾸고 새 시험지 정답으로 다시 채점
    const sc = ss.getSheetByName(SHEET_SCORES), last = sc.getLastRow();
    if (last >= 2) {
      const d = sc.getRange(2, 1, last - 1, 7).getValues();
      const mism = d.filter(function (r) { return String(r[0]) === oldId && String(r[2]).split(',').length !== correct.length; }).length;
      if (mism && !p.force) return { ok: false, mismatch: true, error: '문항 수가 달라요 (삭제된 시험지 기록 ' + String(d.find(function (r) { return String(r[0]) === oldId; })[2]).split(',').length + '문항 · 고른 시험지 ' + correct.length + '문항). 다른 시험지를 고르거나, 그래도 옮기려면 「그래도 옮기기」를 눌러 주세요.' };
      let n = 0;
      d.forEach(function (r, i) {
        if (String(r[0]) !== oldId) return;
        const ans = String(r[2]).split(',').map(function (a) { return String(a).trim(); });
        while (ans.length < correct.length) ans.push('~');
        const g = gradeAnswers_(correct, ans.slice(0, correct.length));
        sc.getRange(i + 2, 1).setValue(newId);
        sc.getRange(i + 2, 3, 1, 3).setValues([[ans.slice(0, correct.length).join(','), g.score, g.objective]]);
        sc.getRange(i + 2, 7).setValue(g.objective ? Math.round(g.score / g.objective * 100) : 0);
        n++;
      });
      moved.scores = n;
    }
    // 2) 다시 풀기·오답 복습·예약 기록도 같은 시험지로
    [['Retries', 1], ['Cleared', 1], ['ReviewFail', 1], ['RetryWrong', 1], [RETRY_ROUNDS_SHEET, 1], [SHEET_ASSIGN, 2]].forEach(function (pr) {
      const sh = ss.getSheetByName(pr[0]); if (!sh || sh.getLastRow() < 2) return;
      const rg = sh.getRange(2, pr[1], sh.getLastRow() - 1, 1), v = rg.getValues(); let c = 0;
      v.forEach(function (r) { if (String(r[0]) === oldId) { r[0] = newId; c++; } });
      if (c) { rg.setValues(v); moved[pr[0]] = c; }
    });
  } finally { try { SpreadsheetApp.flush(); } catch (e) {} lock.releaseLock(); }
  bustCache_();
  return { ok: true, moved: moved };
}
