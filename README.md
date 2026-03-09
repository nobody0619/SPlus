# Tuition Center Internal ERP (Google Apps Script + Google Sheets)

本项目是可直接部署的 Google Apps Script Web App，使用 Google Sheets 作为数据库，适用于老师与 admin 的内部 ERP。

## 1) 功能覆盖

- 固定月费制度：每月固定收费（无补课、无按出席收费、无转班逻辑）
- 每月 1 号自动生成 MONTHLY 账单，并写死金额快照
- Billing 不提供编辑/删除接口；Payment 不提供编辑/删除接口，仅 admin 可 VOID/REFUND
- teacher/admin 都可开 Adjustment Bill（正负都支持）
- 少收自动生成 BALANCE_DUE；多收记录 change_given
- Attendance 仅 PRESENT/ABSENT，可修改并记录 updated_by/updated_at
- RBAC：teacher 与 admin 权限分离
- 报表：欠费名单、收款记录、老师出席统计、学生历史账单
- CSV 导出：欠费/收款/出席/审计等关键表
- 安全：密码 hash、token + role 校验、关键操作审计
- 自动备份：每日 2AM 复制全表；每日导出关键 CSV

## 2) 文件结构

- `Code.gs`：后端 API、业务逻辑、触发器、备份、CSV 导出
- `index.html`：前端单页入口
- `app.html`：前端 JS
- `style.html`：前端 CSS
- `appsscript.json`：GAS 项目配置

## 3) 初始化 Google Sheet（必须）

1. 新建 Google Sheet（作为数据库）
2. 打开：扩展程序 → Apps Script
3. 将本仓库所有文件内容复制到 Apps Script 项目中（文件名保持一致）
4. 在 Apps Script 编辑器运行 `initializeSystem()`（首次授权）

执行后会自动创建这些工作表（含完整字段）：

- Users
- Students
- Classes
- Enrollments
- FeeRules
- Billing
- Payments
- Attendance
- AuditLog
- Settings

并写入默认管理员账号（email 为当前脚本执行者邮箱，默认密码 `ChangeMe123!`）。

## 4) 触发器配置

1. 在 Apps Script 执行 `installTriggers()`
2. 会自动创建：
   - 每月 1 号 1AM：`runMonthlyBillingTrigger`
   - 每天 2AM：`runDailyBackupTrigger`
   - 每天 3AM：`runDailyCsvExportTrigger`

> 注意：先在 `Settings` 工作表设置：
> - `BACKUP_FOLDER_ID`
> - `CSV_EXPORT_FOLDER_ID`

## 5) Web App 部署

1. Apps Script 中点击“部署”→“新建部署”
2. 类型选择“网页应用”
3. 执行身份：`USER_DEPLOYING`
4. 访问权限：按你们机构需求（内部建议仅组织内）
5. 部署并复制 Web App URL

## 6) 使用说明

- 登录后 teacher 可：
  - 查看学生/班级/账单
  - 新增学生
  - 点名
  - 收款
  - 开 Adjustment Bill
- admin 额外可：
  - 创建老师/admin账号
  - 新增 FeeRules
  - VOID/REFUND
  - 查看 AuditLog

## 7) 业务规则说明（实现细节）

- MONTHLY 账单金额快照字段：
  - `amount_original`
  - `discount_rate_snapshot`
  - `discount_amount_snapshot`
  - `admin_adjust_amount`
  - `amount_due_snapshot`
- 收款：
  - 更新 `Billing.amount_paid_total`
  - 自动更新 `Billing.status`（UNPAID/PARTIAL/PAID）
  - shortfall > 0 自动生成 `BALANCE_DUE`
- 收据编号：`RCPT-YYYYMM-0001`
- 账单编号：`BILL-YYYYMM-0001`
- Attendance 允许修改，且记录 `updated_by` 与 `updated_at`

## 8) 注意事项

- Billing/Payments 不提供编辑或删除 API，保持不可篡改
- 退款采用新增 REFUND 记录方式，不回写原 Payment 内容
- 强烈建议把默认管理员密码修改为强密码（可在后续版本加改密界面）


## 9) 本地预览（解决 preview not found）

如果你在代码托管平台的预览里看到 `preview not found`，请使用仓库中的 `preview.html`：

1. 在仓库根目录运行：`python -m http.server 8000`
2. 浏览器打开：`http://127.0.0.1:8000/preview.html`
3. 该页面为**纯前端本地预览模式**（不连接 GAS 后端），用于检查 UI 是否正常加载。

正式功能请以 Apps Script Web App 部署地址（`/exec`）为准。

## 10) PDF 试卷自动切题（40题输出40张图）

仓库提供 `split_exam_pdf.py`，可按题号把一份 PDF 试卷自动切成单题图片，并支持跨页题目自动拼接。

### 安装依赖

```bash
pip install pymupdf pillow
```

### 使用示例

```bash
python split_exam_pdf.py exam.pdf --count 40 --out-dir questions
```

输出文件默认命名为：`q01.png ... q40.png`（识别到的题号会输出）。

> 提示：该脚本依赖 PDF 的可提取文本层来识别题号（如 `1.` / `1、` / `第1题`）。若 PDF 是纯扫描图，可先 OCR 后再切题，或改造脚本接入 OCR。
