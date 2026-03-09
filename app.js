let STATE = { token: '', user: null, bootstrap: null };

const IS_LOCAL_PREVIEW = typeof window !== 'undefined' && !!window.__LOCAL_PREVIEW__;

async function mockApi_(action, data = {}) {
  const now = new Date().toISOString();
  if (action === 'login') {
    return { ok: true, data: { token: 'preview-token', user: { user_id: 'USR-PREVIEW', name: 'Preview Admin', email: 'admin@example.com', role: 'admin' } } };
  }
  if (action === 'bootstrapData') {
    return { ok: true, data: { students: [{ student_id: 'STD-001', name: 'Alice', phone: '012-3456789' }, { student_id: 'STD-002', name: 'Bob', phone: '013-9876543' }] } };
  }
  if (action === 'receivePayment') {
    return { ok: true, data: { payment: { receipt_no: 'RCPT-202601-0001', amount_due: 120, amount_received: Number(data.amount_received || 120), change_given: Math.max(0, Number(data.amount_received || 120) - 120), method: data.method || 'CASH', handled_by: 'USR-PREVIEW', created_at: now } } };
  }
  if (action === 'getReports') {
    return { ok: true, data: { month: data.billing_month || '2026-01', outstanding: [{ student_id: 'STD-002', bill_no: 'BILL-202601-0002', amount_due_snapshot: 120, amount_paid_total: 0, status: 'UNPAID' }], payment_records: [], teacher_attendance_stats: [{ teacher_id: 'USR-T001', unique_students_taught: 2, present_count: 10, total_marked: 12 }] } };
  }
  if (action === 'listAuditLog') {
    return { ok: true, data: [{ action: 'PREVIEW', entity: 'SYSTEM', at: now }] };
  }
  return { ok: true, data: { mocked: true, action } };
}

async function api(action, data = {}) {
  if (IS_LOCAL_PREVIEW) return mockApi_(action, data);
  const res = await fetch('', {
    method: 'POST',
    contentType: 'application/json',
    body: JSON.stringify({ action, token: STATE.token, data, email: data.email, password: data.password })
  });
  const json = await res.json();
  if (!json.ok && action !== 'login') throw new Error(json.error || 'API error');
  return json;
}

function el(id){ return document.getElementById(id); }
function notify(msg){ alert(msg); }

async function login() {
  const email = el('email').value.trim();
  const password = el('password').value;
  const res = await api('login', { email, password });
  if (!res.ok) return notify(res.error || '登录失败');
  STATE.token = res.data.token;
  STATE.user = res.data.user;
  localStorage.setItem('erp_token', STATE.token);
  localStorage.setItem('erp_user', JSON.stringify(STATE.user));
  await refreshData();
  el('loginView').classList.add('hidden');
  el('mainView').classList.remove('hidden');
  el('userInfo').innerText = `${STATE.user.name} (${STATE.user.role})`;
  if (STATE.user.role === 'admin') el('adminPanel').classList.remove('hidden');
}

async function refreshData() {
  const res = await api('bootstrapData');
  STATE.bootstrap = res.data;
  renderStudents();
}

function renderStudents() {
  const rows = (STATE.bootstrap?.students || []).map(s => `${s.student_id} | ${s.name} | ${s.phone}`).join('\n');
  el('students').innerText = rows || '暂无学生';
}

async function addStudent() {
  const payload = {
    name: el('stuName').value,
    phone: el('stuPhone').value,
    guardian_name: el('guardianName').value,
    guardian_phone: el('guardianPhone').value
  };
  await api('createStudent', payload);
  notify('新增成功');
  await refreshData();
}

async function markAttendance() {
  await api('upsertAttendance', {
    class_id: el('attClassId').value,
    student_id: el('attStudentId').value,
    attendance_date: el('attDate').value,
    status: el('attStatus').value
  });
  notify('点名已保存');
}

async function receivePayment() {
  const res = await api('receivePayment', {
    bill_id: el('payBillId').value,
    amount_received: Number(el('payAmount').value),
    method: el('payMethod').value
  });
  const p = res.data.payment;
  el('receiptBox').innerText =
`收据号: ${p.receipt_no}
应收: ${p.amount_due}
实收: ${p.amount_received}
找零: ${p.change_given}
付款方式: ${p.method}
经手老师: ${p.handled_by}
时间: ${p.created_at}`;
  await refreshData();
}

async function createAdjustment() {
  await api('createAdjustmentBill', {
    student_id: el('adjStudentId').value,
    billing_month: el('adjMonth').value,
    amount_due_snapshot: Number(el('adjAmount').value)
  });
  notify('Adjustment Bill 已创建');
  await refreshData();
}

async function loadReport() {
  const res = await api('getReports', { billing_month: el('reportMonth').value });
  el('reportBox').innerText = JSON.stringify(res.data, null, 2);
}

function exportCsv(table) {
  if (IS_LOCAL_PREVIEW) {
    notify('本地预览模式不导出 CSV。');
    return;
  }
  const url = `?action=downloadCsv&table=${encodeURIComponent(table)}&token=${encodeURIComponent(STATE.token)}`;
  window.open(url, '_blank');
}

async function createUser() {
  await api('createUser', {
    name: el('newUserName').value,
    email: el('newUserEmail').value,
    password: el('newUserPassword').value,
    role: el('newUserRole').value
  });
  notify('用户创建成功');
}

async function createFeeRule() {
  await api('updateFeeRule', {
    class_id: el('feeClassId').value,
    monthly_fee: Number(el('feeMonthly').value),
    discount_rate: Number(el('feeDiscount').value),
    active_from: el('feeFrom').value,
    active_to: el('feeTo').value
  });
  notify('FeeRule 创建成功');
}

async function voidPayment() {
  await api('voidPayment', { payment_id: el('adminPaymentId').value });
  notify('VOID 成功');
}

async function refundPayment() {
  await api('refundPayment', { payment_id: el('adminPaymentId').value, method: el('refundMethod').value });
  notify('REFUND 成功');
}

async function loadAudit() {
  const res = await api('listAuditLog');
  el('adminBox').innerText = JSON.stringify(res.data, null, 2);
}

(function bindEvents(){
  el('loginBtn').onclick = () => login().catch(e => notify(e.message));
  el('refreshBtn').onclick = () => refreshData().catch(e => notify(e.message));
  el('addStudentBtn').onclick = () => addStudent().catch(e => notify(e.message));
  el('markAttendanceBtn').onclick = () => markAttendance().catch(e => notify(e.message));
  el('receivePaymentBtn').onclick = () => receivePayment().catch(e => notify(e.message));
  el('adjBtn').onclick = () => createAdjustment().catch(e => notify(e.message));
  el('reportBtn').onclick = () => loadReport().catch(e => notify(e.message));
  document.querySelectorAll('.exportBtn').forEach(btn => btn.onclick = () => exportCsv(btn.dataset.table));
  el('createUserBtn').onclick = () => createUser().catch(e => notify(e.message));
  el('feeBtn').onclick = () => createFeeRule().catch(e => notify(e.message));
  el('voidBtn').onclick = () => voidPayment().catch(e => notify(e.message));
  el('refundBtn').onclick = () => refundPayment().catch(e => notify(e.message));
  el('auditBtn').onclick = () => loadAudit().catch(e => notify(e.message));

  const savedToken = localStorage.getItem('erp_token');
  const savedUser = localStorage.getItem('erp_user');
  if (savedToken && savedUser) {
    STATE.token = savedToken;
    STATE.user = JSON.parse(savedUser);
    refreshData().then(() => {
      el('loginView').classList.add('hidden');
      el('mainView').classList.remove('hidden');
      el('userInfo').innerText = `${STATE.user.name} (${STATE.user.role})`;
      if (STATE.user.role === 'admin') el('adminPanel').classList.remove('hidden');
    }).catch(() => {
      localStorage.removeItem('erp_token');
      localStorage.removeItem('erp_user');
    });
  }
})();
