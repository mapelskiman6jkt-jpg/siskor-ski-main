# GAS Legacy Action Security Map

Audit source: Library file `SISKOR_SKI_Code_GS_LENGKAP_REVISI.gs`, read in full (781 lines), dated 2026-12-23. This document inventories only actions explicitly routed by `handleRequest_`; it is not a claim that the legacy service is safe to expose.

## Critical global findings

1. `doGet` and `doPost` both call `handleRequest_`. The handler currently calls `ensureDatabase_()` before checking the requested action. That initializer can create a spreadsheet when the configured ID is missing, adjusts sheet headers, and seeds a default `admin/admin123` account when no admin is found. Do not expose this handler publicly as-is.
2. The legacy identity model is username/password stored in the `Users` sheet. Passwords are compared and stored as plaintext. There is no verified Firebase UID binding in these legacy handlers.
3. Most actions accept identity/role-like values from request parameters (for example `username`, `teacherUsername`, `studentUsername`) or have no identity argument at all. These are not trustworthy authorization evidence.
4. `get_settings` returns parsed Gemini API keys to the caller. This is a secret disclosure and must never be available to a browser client.
5. Legacy records share one spreadsheet and a shared Drive submissions folder. No school/tenant partition is enforced in these handlers.
6. Until each action has a verified principal, membership/ownership checks, tenant-scoped storage, and tests, the secure router must deny it. There must be no fallback to the legacy action.

## Routed action inventory

| Action | Legacy handler | Operation / data touched | Initial security assessment |
|---|---|---|---|
| empty / `ping` | inline response | Returns backend status; but global `ensureDatabase_` runs first | Low response sensitivity, but currently has initializer side effects; make ping side-effect free |
| `login` | `handleLogin_` | Reads Users; matches username and plaintext password; returns sanitized user and role | Critical: legacy credential model, no Firebase UID binding |
| `change_credentials` | `handleChangeCredentials_` | Updates username/password by request username + current plaintext password | Critical: no Firebase principal binding; plaintext credential storage |
| `get_settings` | `handleGetSettings_` | Reads settings, returns Gemini keys/model/cleanup configuration | Critical: API key disclosure |
| `save_settings` | `handleSaveSettings_` | Writes Gemini keys/model/cleanup settings | Critical: no admin authorization in handler |
| `get_admin_data` | `handleGetAdminData_` | Reads all users, classes, AI queue counts | Critical: school-wide data disclosure |
| `create_class` | `handleCreateClass_` | Appends a class | High: no verified school-admin permission or tenant scope |
| `upsert_user` | `handleUpsertUser_` | Appends a user, accepts role/password/class from request | Critical: arbitrary account/role creation; plaintext password |
| `bulk_import_students` | `handleBulkImportStudents_` | Appends student accounts from request array | High: no verified admin authority or tenant scope |
| `delete_user` | `handleDeleteUser_` | Deletes Users row selected by request username | Critical: destructive action without verified admin/tenant checks |
| `get_teacher_data` | `handleGetTeacherData_` | Reads all classes, all students, all assignments/submissions, queue count | Critical: cross-class and cross-school disclosure |
| `create_assignment` | `handleCreateAssignment_` | Appends assignment with request class/subject/teacher username | High: no verified teacher/class assignment check |
| `extract_rubric_document` | `handleExtractRubricDocument_` | Reads supplied text/file and calls Gemini using stored key | High: no verified teacher/assignment scope; consumes configured AI key |
| `parse_two_documents` | `handleParseTwoDocuments_` | Parses supplied documents using Gemini (handler exists in source) | High: no verified teacher authority; consumes AI resources |
| `create_gform_quiz` | `handleCreateGFormQuiz_` | Creates Google Form quiz and appends assignment metadata | Critical: external resource creation without verified authority or class scope |
| `update_gform_key` | `handleUpdateGFormKey_` | Currently returns success message only; no key update logic in handler | Low current effect; must not imply an actual key update |
| `get_student_data` | `handleGetStudentData_` | Reads assignments filtered by request class and submissions filtered by request username | Critical: caller can claim another student's username/class |
| `submit_assignment` | `handleSubmitAssignment_` | Uploads file to shared Drive folder, appends submission, may call Gemini and enqueue work | Critical: no verified student/assignment/class ownership; shared storage; AI cost exposure |
| `publish_grade` / `update_submission_grade` | `handlePublishGrade_` | Writes score/feedback/status to any matching submission ID | Critical: no teacher assignment authorization, ownership check, or before/after audit |
| `process_ai_queue` | `handleProcessAiQueue_` | Processes pending queue, updates scores/submission and settings key cursor | Critical: no verified operator/teacher authorization; may consume AI quota and alter grades |
| `cleanup_graded_files` | `handleCleanupGradedFiles_` | Trashes Drive files and clears answer/file references after configured age | Critical: destructive shared Drive/data operation; no verified operator permission |
| `list_exam_packages` | `sksListExamPackages_` | Lists packages; optional filter uses request teacher username/year | High: caller-controlled filter is not authorization |
| `archive_exam_package` | `sksArchiveExamPackage_` | Changes archive metadata for selected assignment ID | High: no verified teacher ownership/class scope |
| `clone_exam_package` | `sksCloneExamPackage_` | Copies assignment/package row and metadata | High: no verified teacher ownership/class scope |
| `set_exam_package_status` | `sksSetExamPackageStatus_` | Changes package status/archive metadata by assignment ID | High: no verified teacher ownership/class scope |

## Required secure routing policy

- Keep `gas/Identity.gs` and `gas/Tenant.gs` as additive foundations; neither is yet wired to these legacy actions.
- Verify Firebase ID token first. Derive UID from verified token only; never accept browser-supplied UID, username, role, or school ID as authority.
- Resolve active school membership and role server-side. For teacher operations, check active class assignment and assignment ownership. For student operations, check active enrollment and that the submission belongs to that verified student and assigned class.
- Keep school-admin grade editing denied. Only the assigned teacher may change a grade; write before/after audit.
- Store secrets only in Script Properties/server-side configuration. Never return Gemini API keys in settings responses.
- Use tenant-scoped spreadsheet/Drive locations. Do not use the legacy shared database/folder for a new tenant request.
- For every action not yet ported and tested, return a controlled `ACTION_NOT_MIGRATED` / forbidden response. Do not call the legacy handler as a fallback.
- Make health/ping independent from database initialization and writes.
- Keep destructive cleanup and AI queue execution behind explicit operator/teacher policy, idempotency, and audit controls.

## Current status

This is an inventory and risk classification only. No legacy handler has been rewritten, no action has been wired to the Firebase identity gateway, no production spreadsheet or Drive file has been changed, and no GAS deployment has been performed. The next implementation unit is a secure action router with a deny-by-default allowlist, followed by action-by-action ports and tests. Existing features remain in the legacy source until their secure replacements are proven.
