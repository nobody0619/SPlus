/* Tuition Center Internal ERP - Google Apps Script */

const APP_CONFIG = {
  SHEETS: {
    Users: ['user_id','name','email','password_hash','role','active','created_at','created_by','updated_at','updated_by'],
    Students: ['student_id','student_no','name','phone','guardian_name','guardian_phone','active','created_at','created_by','updated_at','updated_by'],
    Classes: ['class_id','class_name','teacher_id','active','created_at','created_by','updated_at','updated_by'],
    Enrollments: ['enrollment_id','student_id','class_id','active','created_at','created_by','updated_at','updated_by'],
    FeeRules: ['fee_rule_id','class_id','monthly_fee','discount_rate','active_from','active_to','active','created_at','created_by','updated_at','updated_by'],
    Billing: ['bill_id','bill_no','bill_type','billing_month','student_id','amount_original','discount_rate_snapshot','discount_amount_snapshot','admin_adjust_amount','amount_due_snapshot','amount_paid_total','status','created_at','created_by','paid_at'],
    Payments: ['payment_id','receipt_no','bill_id','student_id','billing_month','method','amount_due','amount_received','change_given','shortfall','status','handled_by','created_at','refund_ref_payment_id'],
    Attendance: ['attendance_id','class_id','student_id','attendance_date','status','created_at','created_by','updated_at','updated_by'],
    AuditLog: ['log_id','at','actor_id','action','entity','entity_id','before_json','after_json'],
    Settings: ['key','value']
  },
  ROLES: { ADMIN: 'admin', TEACHER: 'teacher' },
  BILL_STATUS: { UNPAID: 'UNPAID', PARTIAL: 'PARTIAL', PAID: 'PAID' },
  BILL_TYPE: { MONTHLY: 'MONTHLY', BALANCE_DUE: 'BALANCE_DUE', ADJUSTMENT: 'ADJUSTMENT' },
  PAYMENT_STATUS: { PAID: 'PAID', VOID: 'VOID', REFUND: 'REFUND' },
  ATTENDANCE: { PRESENT: 'PRESENT', ABSENT: 'ABSENT' },
  METHODS: ['CASH','TNG','BANK']
};

function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || '';
  if (action === 'downloadCsv') {
    return handleCsvDownload_(e);
  }
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('Tuition ERP')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    const action = payload.action;

    if (action === 'login') {
      return jsonOutput_(login_(payload));
    }

    const session = requireAuth_(payload.token);
    const handlerMap = {
      bootstrapData: () => bootstrapData_(session),
      createStudent: () => createStudent_(session, payload.data),
      upsertAttendance: () => upsertAttendance_(session, payload.data),
      receivePayment: () => receivePayment_(session, payload.data),
      createAdjustmentBill: () => createAdjustmentBill_(session, payload.data),
      getReports: () => getReports_(session, payload.data),
      listAuditLog: () => listAuditLog_(session),
      createUser: () => createUser_(session, payload.data),
      updateFeeRule: () => updateFeeRule_(session, payload.data),
      voidPayment: () => voidPayment_(session, payload.data),
      refundPayment: () => refundPayment_(session, payload.data),
      studentHistory: () => studentHistory_(session, payload.data)
    };

    if (!handlerMap[action]) throw new Error('Unsupported action: ' + action);
    const data = handlerMap[action]();
    return jsonOutput_({ ok: true, data: data });
  } catch (err) {
    return jsonOutput_({ ok: false, error: err.message || String(err) });
  }
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/* ================= Initialization ================= */

function initializeSystem() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(APP_CONFIG.SHEETS).forEach(name => {
    const headers = APP_CONFIG.SHEETS[name];
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    sh.clear();
    sh.getRange(1,1,1,headers.length).setValues([headers]);
    sh.setFrozenRows(1);
  });

  const actor = 'SYSTEM';
  const adminEmail = Session.getActiveUser().getEmail() || 'admin@example.com';
  const adminUser = {
    user_id: newId_('USR'),
    name: 'System Admin',
    email: adminEmail,
    password_hash: hashPassword_('ChangeMe123!'),
    role: APP_CONFIG.ROLES.ADMIN,
    active: true,
    created_at: nowIso_(),
    created_by: actor,
    updated_at: nowIso_(),
    updated_by: actor
  };
  appendRowObj_('Users', adminUser);

  setSetting_('TOKEN_TTL_HOURS', '12');
  setSetting_('BACKUP_FOLDER_ID', '');
  setSetting_('CSV_EXPORT_FOLDER_ID', '');
  setSetting_('LAST_BILL_NO', '0');
  setSetting_('LAST_RCPT_NO', '0');

  logAudit_(actor, 'INITIALIZE_SYSTEM', 'Settings', 'SYSTEM', null, {
    message: 'System initialized. Default admin password: ChangeMe123!'
  });
}

/* ================= Auth ================= */

function login_(payload) {
  const email = String(payload.email || '').trim().toLowerCase();
  const password = String(payload.password || '');
  if (!email || !password) throw new Error('Email and password are required.');

  const users = getRows_('Users').filter(r => String(r.email).toLowerCase() === email && normalizeBool_(r.active));
  if (!users.length) throw new Error('Invalid credentials.');
  const user = users[0];
  const hash = hashPassword_(password);
  if (hash !== user.password_hash) throw new Error('Invalid credentials.');

  const token = issueToken_(user.user_id, user.role);
  logAudit_(user.user_id, 'LOGIN', 'Users', user.user_id, null, { token_issued: true });
  return {
    token: token,
    user: { user_id: user.user_id, name: user.name, email: user.email, role: user.role }
  };
}

function issueToken_(userId, role) {
  const ttlHours = Number(getSetting_('TOKEN_TTL_HOURS') || '12');
  const payload = {
    user_id: userId,
    role: role,
    issued_at: nowIso_(),
    expires_at: new Date(Date.now() + ttlHours * 3600000).toISOString(),
    nonce: Utilities.getUuid()
  };
  const json = JSON.stringify(payload);
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(json, getScriptSecret_()));
  return Utilities.base64EncodeWebSafe(json) + '.' + sig;
}

function requireAuth_(token) {
  if (!token) throw new Error('Unauthorized: missing token.');
  const parts = token.split('.');
  if (parts.length !== 2) throw new Error('Unauthorized: malformed token.');
  const json = Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString();
  const expectedSig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(json, getScriptSecret_()));
  if (expectedSig !== parts[1]) throw new Error('Unauthorized: bad token signature.');
  const session = JSON.parse(json);
  if (new Date(session.expires_at).getTime() < Date.now()) throw new Error('Unauthorized: token expired.');

  const user = getRows_('Users').find(u => u.user_id === session.user_id && normalizeBool_(u.active));
  if (!user) throw new Error('Unauthorized: user not found/inactive.');
  return { user_id: user.user_id, role: user.role, name: user.name };
}

function ensureRole_(session, roles) {
  if (roles.indexOf(session.role) === -1) throw new Error('Forbidden: insufficient role.');
}

function getScriptSecret_() {
  const prop = PropertiesService.getScriptProperties();
  let secret = prop.getProperty('APP_SECRET');
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    prop.setProperty('APP_SECRET', secret);
  }
  return secret;
}

function hashPassword_(password) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, password, Utilities.Charset.UTF_8);
  return digest.map(function(byte) {
    const v = (byte < 0 ? byte + 256 : byte).toString(16);
    return v.length === 1 ? '0' + v : v;
  }).join('');
}

/* ================= API handlers ================= */

function bootstrapData_(session) {
  const students = getRows_('Students').filter(s => normalizeBool_(s.active));
  const classes = getRows_('Classes').filter(c => normalizeBool_(c.active));
  const feeRules = getRows_('FeeRules').filter(f => normalizeBool_(f.active));
  const bills = getRows_('Billing');
  const payments = getRows_('Payments');
  return { user: session, students: students, classes: classes, feeRules: feeRules, bills: bills, payments: payments };
}

function createStudent_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  if (!data || !data.name) throw new Error('Student name required.');
  const row = {
    student_id: newId_('STD'),
    student_no: nextSeqDisplay_('STDNO', 'STU-', 4),
    name: data.name,
    phone: data.phone || '',
    guardian_name: data.guardian_name || '',
    guardian_phone: data.guardian_phone || '',
    active: true,
    created_at: nowIso_(),
    created_by: session.user_id,
    updated_at: nowIso_(),
    updated_by: session.user_id
  };
  appendRowObj_('Students', row);
  logAudit_(session.user_id, 'CREATE_STUDENT', 'Students', row.student_id, null, row);
  return row;
}

function upsertAttendance_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  if (!data || !data.class_id || !data.student_id || !data.attendance_date) throw new Error('Missing attendance fields.');
  if ([APP_CONFIG.ATTENDANCE.PRESENT, APP_CONFIG.ATTENDANCE.ABSENT].indexOf(data.status) === -1) throw new Error('Invalid attendance status.');

  const sh = getSheet_('Attendance');
  const rows = getRows_('Attendance');
  const existing = rows.find(r => r.class_id === data.class_id && r.student_id === data.student_id && r.attendance_date === data.attendance_date);
  if (!existing) {
    const row = {
      attendance_id: newId_('ATT'),
      class_id: data.class_id,
      student_id: data.student_id,
      attendance_date: data.attendance_date,
      status: data.status,
      created_at: nowIso_(),
      created_by: session.user_id,
      updated_at: nowIso_(),
      updated_by: session.user_id
    };
    appendRowObj_('Attendance', row);
    logAudit_(session.user_id, 'CREATE_ATTENDANCE', 'Attendance', row.attendance_id, null, row);
    return row;
  }

  const before = JSON.parse(JSON.stringify(existing));
  existing.status = data.status;
  existing.updated_at = nowIso_();
  existing.updated_by = session.user_id;
  updateRowById_(sh, 'attendance_id', existing.attendance_id, existing);
  logAudit_(session.user_id, 'UPDATE_ATTENDANCE', 'Attendance', existing.attendance_id, before, existing);
  return existing;
}

function receivePayment_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  if (!data || !data.bill_id || !data.method) throw new Error('Missing payment fields.');
  if (APP_CONFIG.METHODS.indexOf(data.method) === -1) throw new Error('Invalid method.');
  const amountReceived = Number(data.amount_received);
  if (!(amountReceived > 0)) throw new Error('amount_received must be > 0.');

  const shBill = getSheet_('Billing');
  const bill = getRows_('Billing').find(b => b.bill_id === data.bill_id);
  if (!bill) throw new Error('Bill not found.');
  if (Number(bill.amount_due_snapshot) <= Number(bill.amount_paid_total)) throw new Error('Bill already fully paid.');

  const outstanding = Number(bill.amount_due_snapshot) - Number(bill.amount_paid_total);
  const applied = Math.min(outstanding, amountReceived);
  const changeGiven = amountReceived > outstanding ? amountReceived - outstanding : 0;
  const shortfall = amountReceived < outstanding ? outstanding - amountReceived : 0;

  bill.amount_paid_total = Number(bill.amount_paid_total) + applied;
  bill.status = bill.amount_paid_total >= Number(bill.amount_due_snapshot)
    ? APP_CONFIG.BILL_STATUS.PAID
    : APP_CONFIG.BILL_STATUS.PARTIAL;
  if (bill.status === APP_CONFIG.BILL_STATUS.PAID) bill.paid_at = nowIso_();
  updateRowById_(shBill, 'bill_id', bill.bill_id, bill);

  const payment = {
    payment_id: newId_('PAY'),
    receipt_no: nextReceiptNo_(),
    bill_id: bill.bill_id,
    student_id: bill.student_id,
    billing_month: bill.billing_month,
    method: data.method,
    amount_due: outstanding,
    amount_received: amountReceived,
    change_given: changeGiven,
    shortfall: shortfall,
    status: APP_CONFIG.PAYMENT_STATUS.PAID,
    handled_by: session.user_id,
    created_at: nowIso_(),
    refund_ref_payment_id: ''
  };
  appendRowObj_('Payments', payment);

  let balanceBill = null;
  if (shortfall > 0) {
    balanceBill = createBalanceDueBill_(session.user_id, bill, shortfall);
  }

  logAudit_(session.user_id, 'RECEIVE_PAYMENT', 'Payments', payment.payment_id, null, payment);
  logAudit_(session.user_id, 'UPDATE_BILL_PAID_TOTAL', 'Billing', bill.bill_id, null, bill);
  return { payment: payment, bill: bill, balance_bill: balanceBill };
}

function createAdjustmentBill_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  if (!data || !data.student_id || !data.billing_month) throw new Error('Missing adjustment fields.');
  const amount = Number(data.amount_due_snapshot);
  if (isNaN(amount) || amount === 0) throw new Error('Adjustment amount cannot be zero.');

  const bill = {
    bill_id: newId_('BIL'),
    bill_no: nextBillNo_(data.billing_month.replace('-', '')),
    bill_type: APP_CONFIG.BILL_TYPE.ADJUSTMENT,
    billing_month: data.billing_month,
    student_id: data.student_id,
    amount_original: amount,
    discount_rate_snapshot: 0,
    discount_amount_snapshot: 0,
    admin_adjust_amount: 0,
    amount_due_snapshot: amount,
    amount_paid_total: 0,
    status: APP_CONFIG.BILL_STATUS.UNPAID,
    created_at: nowIso_(),
    created_by: session.user_id,
    paid_at: ''
  };
  appendRowObj_('Billing', bill);
  logAudit_(session.user_id, 'CREATE_ADJUSTMENT_BILL', 'Billing', bill.bill_id, null, bill);
  return bill;
}

function getReports_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  const month = (data && data.billing_month) || currentMonth_();
  const bills = getRows_('Billing').filter(b => b.billing_month === month);
  const payments = getRows_('Payments').filter(p => p.billing_month === month);

  const outstanding = bills.filter(b => b.status !== APP_CONFIG.BILL_STATUS.PAID)
    .map(b => ({ student_id: b.student_id, bill_no: b.bill_no, amount_due_snapshot: b.amount_due_snapshot, amount_paid_total: b.amount_paid_total, status: b.status }));

  const attendance = getRows_('Attendance');
  const classes = getRows_('Classes');
  const teacherStatsMap = {};
  attendance.forEach(a => {
    const cls = classes.find(c => c.class_id === a.class_id);
    if (!cls) return;
    if (!teacherStatsMap[cls.teacher_id]) {
      teacherStatsMap[cls.teacher_id] = { teacher_id: cls.teacher_id, unique_students: {}, present_count: 0, total_marked: 0 };
    }
    const rec = teacherStatsMap[cls.teacher_id];
    rec.unique_students[a.student_id] = true;
    rec.total_marked += 1;
    if (a.status === APP_CONFIG.ATTENDANCE.PRESENT) rec.present_count += 1;
  });

  const teacherAttendanceStats = Object.keys(teacherStatsMap).map(tid => ({
    teacher_id: tid,
    unique_students_taught: Object.keys(teacherStatsMap[tid].unique_students).length,
    present_count: teacherStatsMap[tid].present_count,
    total_marked: teacherStatsMap[tid].total_marked
  }));

  return {
    month: month,
    outstanding: outstanding,
    payment_records: payments,
    teacher_attendance_stats: teacherAttendanceStats
  };
}

function listAuditLog_(session) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN]);
  return getRows_('AuditLog');
}

function createUser_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN]);
  if (!data || !data.email || !data.password || !data.role) throw new Error('Missing user fields.');
  if ([APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER].indexOf(data.role) === -1) throw new Error('Invalid role.');

  const all = getRows_('Users');
  if (all.some(u => String(u.email).toLowerCase() === String(data.email).toLowerCase())) throw new Error('Email exists.');
  const row = {
    user_id: newId_('USR'),
    name: data.name || data.email,
    email: String(data.email).toLowerCase(),
    password_hash: hashPassword_(data.password),
    role: data.role,
    active: true,
    created_at: nowIso_(),
    created_by: session.user_id,
    updated_at: nowIso_(),
    updated_by: session.user_id
  };
  appendRowObj_('Users', row);
  logAudit_(session.user_id, 'CREATE_USER', 'Users', row.user_id, null, Object.assign({}, row, { password_hash: '***' }));
  return { user_id: row.user_id, email: row.email, role: row.role, name: row.name };
}

function updateFeeRule_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN]);
  if (!data || !data.class_id) throw new Error('class_id required');
  const row = {
    fee_rule_id: newId_('FEE'),
    class_id: data.class_id,
    monthly_fee: Number(data.monthly_fee || 0),
    discount_rate: Number(data.discount_rate || 0),
    active_from: data.active_from,
    active_to: data.active_to || '',
    active: true,
    created_at: nowIso_(),
    created_by: session.user_id,
    updated_at: nowIso_(),
    updated_by: session.user_id
  };
  appendRowObj_('FeeRules', row);
  logAudit_(session.user_id, 'CREATE_FEE_RULE', 'FeeRules', row.fee_rule_id, null, row);
  return row;
}

function voidPayment_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN]);
  if (!data || !data.payment_id) throw new Error('payment_id required');
  const shPay = getSheet_('Payments');
  const shBill = getSheet_('Billing');
  const payment = getRows_('Payments').find(p => p.payment_id === data.payment_id);
  if (!payment) throw new Error('Payment not found');
  if (payment.status !== APP_CONFIG.PAYMENT_STATUS.PAID) throw new Error('Only PAID payment can be voided');

  payment.status = APP_CONFIG.PAYMENT_STATUS.VOID;
  updateRowById_(shPay, 'payment_id', payment.payment_id, payment);

  const bill = getRows_('Billing').find(b => b.bill_id === payment.bill_id);
  if (bill) {
    const applied = Number(payment.amount_received) - Number(payment.change_given);
    bill.amount_paid_total = Math.max(0, Number(bill.amount_paid_total) - applied);
    bill.status = bill.amount_paid_total <= 0 ? APP_CONFIG.BILL_STATUS.UNPAID : APP_CONFIG.BILL_STATUS.PARTIAL;
    bill.paid_at = '';
    updateRowById_(shBill, 'bill_id', bill.bill_id, bill);
  }

  logAudit_(session.user_id, 'VOID_PAYMENT', 'Payments', payment.payment_id, null, payment);
  return payment;
}

function refundPayment_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN]);
  if (!data || !data.payment_id || !data.method) throw new Error('payment_id and method required');
  const original = getRows_('Payments').find(p => p.payment_id === data.payment_id);
  if (!original) throw new Error('Original payment not found');
  if (original.status !== APP_CONFIG.PAYMENT_STATUS.PAID) throw new Error('Only PAID payment can be refunded');

  const refund = {
    payment_id: newId_('PAY'),
    receipt_no: nextReceiptNo_(),
    bill_id: original.bill_id,
    student_id: original.student_id,
    billing_month: original.billing_month,
    method: data.method,
    amount_due: original.amount_due,
    amount_received: -Math.abs(Number(data.amount_received || original.amount_received)),
    change_given: 0,
    shortfall: 0,
    status: APP_CONFIG.PAYMENT_STATUS.REFUND,
    handled_by: session.user_id,
    created_at: nowIso_(),
    refund_ref_payment_id: original.payment_id
  };
  appendRowObj_('Payments', refund);

  const shBill = getSheet_('Billing');
  const bill = getRows_('Billing').find(b => b.bill_id === original.bill_id);
  if (bill) {
    bill.amount_paid_total = Math.max(0, Number(bill.amount_paid_total) + Number(refund.amount_received));
    bill.status = bill.amount_paid_total <= 0 ? APP_CONFIG.BILL_STATUS.UNPAID : APP_CONFIG.BILL_STATUS.PARTIAL;
    bill.paid_at = '';
    updateRowById_(shBill, 'bill_id', bill.bill_id, bill);
  }

  logAudit_(session.user_id, 'REFUND_PAYMENT', 'Payments', refund.payment_id, null, refund);
  return refund;
}

function studentHistory_(session, data) {
  ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
  if (!data || !data.student_id) throw new Error('student_id required');
  return {
    bills: getRows_('Billing').filter(b => b.student_id === data.student_id),
    payments: getRows_('Payments').filter(p => p.student_id === data.student_id)
  };
}

/* ================= Scheduled jobs ================= */

function runMonthlyBillingTrigger() {
  const actor = 'SYSTEM';
  const month = currentMonth_();
  const students = getRows_('Students').filter(s => normalizeBool_(s.active));
  const enrollments = getRows_('Enrollments').filter(e => normalizeBool_(e.active));
  const feeRules = getRows_('FeeRules').filter(f => normalizeBool_(f.active));

  students.forEach(student => {
    const enrollment = enrollments.find(e => e.student_id === student.student_id);
    if (!enrollment) return;

    const existing = getRows_('Billing').find(b => b.student_id === student.student_id && b.billing_month === month && b.bill_type === APP_CONFIG.BILL_TYPE.MONTHLY);
    if (existing) return;

    const rule = findEffectiveFeeRule_(feeRules, enrollment.class_id, month);
    if (!rule) return;

    const amountOriginal = Number(rule.monthly_fee);
    const discountRate = Number(rule.discount_rate || 0);
    const discountAmount = amountOriginal * discountRate;
    const amountDue = amountOriginal - discountAmount;

    const bill = {
      bill_id: newId_('BIL'),
      bill_no: nextBillNo_(month.replace('-', '')),
      bill_type: APP_CONFIG.BILL_TYPE.MONTHLY,
      billing_month: month,
      student_id: student.student_id,
      amount_original: amountOriginal,
      discount_rate_snapshot: discountRate,
      discount_amount_snapshot: discountAmount,
      admin_adjust_amount: 0,
      amount_due_snapshot: amountDue,
      amount_paid_total: 0,
      status: APP_CONFIG.BILL_STATUS.UNPAID,
      created_at: nowIso_(),
      created_by: actor,
      paid_at: ''
    };
    appendRowObj_('Billing', bill);
    logAudit_(actor, 'GENERATE_MONTHLY_BILL', 'Billing', bill.bill_id, null, bill);
  });
}

function createBalanceDueBill_(actorId, sourceBill, amount) {
  const bill = {
    bill_id: newId_('BIL'),
    bill_no: nextBillNo_(sourceBill.billing_month.replace('-', '')),
    bill_type: APP_CONFIG.BILL_TYPE.BALANCE_DUE,
    billing_month: sourceBill.billing_month,
    student_id: sourceBill.student_id,
    amount_original: amount,
    discount_rate_snapshot: 0,
    discount_amount_snapshot: 0,
    admin_adjust_amount: 0,
    amount_due_snapshot: amount,
    amount_paid_total: 0,
    status: APP_CONFIG.BILL_STATUS.UNPAID,
    created_at: nowIso_(),
    created_by: actorId,
    paid_at: ''
  };
  appendRowObj_('Billing', bill);
  logAudit_(actorId, 'GENERATE_BALANCE_DUE', 'Billing', bill.bill_id, null, bill);
  return bill;
}

function runDailyBackupTrigger() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const folderId = getSetting_('BACKUP_FOLDER_ID');
  if (!folderId) throw new Error('BACKUP_FOLDER_ID is empty in Settings.');
  const folder = DriveApp.getFolderById(folderId);
  const date = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd');
  const copy = DriveApp.getFileById(ss.getId()).makeCopy('TuitionDB_BACKUP_' + date, folder);
  logAudit_('SYSTEM', 'DAILY_BACKUP', 'Spreadsheet', ss.getId(), null, { backup_file_id: copy.getId() });
}

function runDailyCsvExportTrigger() {
  const folderId = getSetting_('CSV_EXPORT_FOLDER_ID');
  if (!folderId) throw new Error('CSV_EXPORT_FOLDER_ID is empty in Settings.');
  const folder = DriveApp.getFolderById(folderId);
  ['Students','Billing','Payments','Attendance','AuditLog'].forEach(name => {
    const csv = sheetToCsv_(name);
    const date = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMMdd');
    folder.createFile(name + '_' + date + '.csv', csv, MimeType.CSV);
  });
  logAudit_('SYSTEM', 'DAILY_CSV_EXPORT', 'Settings', 'CSV_EXPORT', null, { done: true });
}

function installTriggers() {
  deleteManagedTriggers_();
  ScriptApp.newTrigger('runMonthlyBillingTrigger').timeBased().onMonthDay(1).atHour(1).create();
  ScriptApp.newTrigger('runDailyBackupTrigger').timeBased().everyDays(1).atHour(2).create();
  ScriptApp.newTrigger('runDailyCsvExportTrigger').timeBased().everyDays(1).atHour(3).create();
}

function deleteManagedTriggers_() {
  const funcs = ['runMonthlyBillingTrigger','runDailyBackupTrigger','runDailyCsvExportTrigger'];
  ScriptApp.getProjectTriggers().forEach(t => {
    if (funcs.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  });
}

/* ================= CSV download ================= */

function handleCsvDownload_(e) {
  try {
    const token = e.parameter.token;
    const table = e.parameter.table;
    const session = requireAuth_(token);
    ensureRole_(session, [APP_CONFIG.ROLES.ADMIN, APP_CONFIG.ROLES.TEACHER]);
    if (['Students','Billing','Payments','Attendance','AuditLog'].indexOf(table) === -1) throw new Error('Unsupported CSV table');
    const csv = sheetToCsv_(table);
    return ContentService.createTextOutput(csv).setMimeType(ContentService.MimeType.CSV);
  } catch (err) {
    return ContentService.createTextOutput('Error: ' + err.message).setMimeType(ContentService.MimeType.TEXT);
  }
}

/* ================= Helpers ================= */

function getSheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet: ' + name);
  return sh;
}

function getRows_(sheetName) {
  const sh = getSheet_(sheetName);
  const values = sh.getDataRange().getValues();
  if (values.length < 2) return [];
  const headers = values[0];
  return values.slice(1).filter(r => r.join('') !== '').map(r => {
    const obj = {};
    headers.forEach((h, i) => obj[h] = r[i]);
    return obj;
  });
}

function appendRowObj_(sheetName, obj) {
  const sh = getSheet_(sheetName);
  const headers = APP_CONFIG.SHEETS[sheetName];
  sh.appendRow(headers.map(h => obj[h] !== undefined ? obj[h] : ''));
}

function updateRowById_(sh, idField, idValue, obj) {
  const values = sh.getDataRange().getValues();
  const headers = values[0];
  const idx = headers.indexOf(idField);
  if (idx < 0) throw new Error('ID field not found: ' + idField);
  for (let r = 1; r < values.length; r++) {
    if (values[r][idx] === idValue) {
      const row = headers.map(h => obj[h] !== undefined ? obj[h] : '');
      sh.getRange(r + 1, 1, 1, headers.length).setValues([row]);
      return;
    }
  }
  throw new Error('Record not found by id: ' + idValue);
}

function setSetting_(key, value) {
  const sh = getSheet_('Settings');
  const rows = getRows_('Settings');
  const found = rows.find(r => r.key === key);
  if (!found) {
    sh.appendRow([key, value]);
    return;
  }
  const values = sh.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (values[i][0] === key) {
      sh.getRange(i + 1, 2).setValue(value);
      return;
    }
  }
}

function getSetting_(key) {
  const rows = getRows_('Settings');
  const row = rows.find(r => r.key === key);
  return row ? row.value : '';
}

function nextBillNo_(yyyymm) {
  const curr = Number(getSetting_('LAST_BILL_NO') || '0') + 1;
  setSetting_('LAST_BILL_NO', String(curr));
  return 'BILL-' + yyyymm + '-' + pad_(curr, 4);
}

function nextReceiptNo_() {
  const yyyymm = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyyMM');
  const curr = Number(getSetting_('LAST_RCPT_NO') || '0') + 1;
  setSetting_('LAST_RCPT_NO', String(curr));
  return 'RCPT-' + yyyymm + '-' + pad_(curr, 4);
}

function nextSeqDisplay_(counterKey, prefix, padLen) {
  const val = Number(getSetting_(counterKey) || '0') + 1;
  setSetting_(counterKey, String(val));
  return prefix + pad_(val, padLen);
}

function newId_(prefix) {
  return prefix + '-' + Utilities.getUuid();
}

function pad_(n, w) {
  const s = String(n);
  return s.length >= w ? s : new Array(w - s.length + 1).join('0') + s;
}

function nowIso_() {
  return new Date().toISOString();
}

function currentMonth_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM');
}

function normalizeBool_(v) {
  return v === true || String(v).toLowerCase() === 'true' || String(v) === '1';
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function logAudit_(actorId, action, entity, entityId, beforeObj, afterObj) {
  const row = {
    log_id: newId_('LOG'),
    at: nowIso_(),
    actor_id: actorId,
    action: action,
    entity: entity,
    entity_id: entityId,
    before_json: beforeObj ? JSON.stringify(beforeObj) : '',
    after_json: afterObj ? JSON.stringify(afterObj) : ''
  };
  appendRowObj_('AuditLog', row);
}

function findEffectiveFeeRule_(rules, classId, month) {
  const start = new Date(month + '-01T00:00:00Z');
  return rules
    .filter(r => r.class_id === classId)
    .filter(r => {
      const from = new Date(r.active_from + 'T00:00:00Z');
      const to = r.active_to ? new Date(r.active_to + 'T23:59:59Z') : null;
      return from <= start && (!to || to >= start);
    })
    .sort((a,b) => new Date(b.active_from).getTime() - new Date(a.active_from).getTime())[0];
}

function sheetToCsv_(sheetName) {
  const values = getSheet_(sheetName).getDataRange().getDisplayValues();
  return values.map(r => r.map(cell => {
    const txt = String(cell).replace(/"/g, '""');
    return /[",\n]/.test(txt) ? '"' + txt + '"' : txt;
  }).join(',')).join('\n');
}
