/**
 * SISKOR-SKI — Stage 4 Modules (GAS COPY/STAGING ONLY).
 *
 * Implements:
 *   1. Mandatory server-side authorization resolver: requireVerifiedMember_(input, allowedRoles)
 *   2. Rubric CRUD with Firestore transactions, optimistic locking (VERSION_CONFLICT),
 *      and immutable audit logs under schools/{schoolId}/auditLogs/{auditId}.
 *   3. student_detail_get with strict class access & student actorUid ownership checks.
 *
 * Security invariants:
 *   - schoolId is derived EXCLUSIVELY from the verified Firestore membership document.
 *   - Frontend-supplied schoolId is never trusted for authorization.
 *   - Existing rubricSnapshot on graded submissions is never modified on rubric update/delete.
 */

var SKS_STAGE4_SAFE_ID_RE_ = /^[A-Za-z0-9_-]{1,150}$/;

function sksStage4AssertSafeId_(value, fieldName) {
  var id = String(value || '').trim();
  if (!id || !SKS_STAGE4_SAFE_ID_RE_.test(id)) {
    throw new Error('BAD_REQUEST: ' + (fieldName || 'ID') + ' tidak valid.');
  }
  return id;
}

function sksStage4NowIso_() {
  return new Date().toISOString();
}

function sksStage4BuildAuditId_(prefix, requestId) {
  var base = String(prefix || 'audit').replace(/[^A-Za-z0-9_-]/g, '_');
  var req = String(requestId || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  var suffix = req ? req : String(Date.now());
  return (base + '_' + suffix + '_' + Math.floor(Math.random() * 10000)).slice(0, 140);
}

/**
 * 1. Mandatory Authorization Resolver.
 * Verifies the Firebase ID token, resolves membership strictly from Firestore,
 * ignores/rejects any conflicting schoolId passed by the client, and enforces allowedRoles.
 */
function requireVerifiedMember_(input, allowedRoles) {
  var params = input && typeof input === 'object' ? input : {};
  var verified = requireFirebasePrincipal_(params);

  // Never trust client-supplied schoolId as authorization.
  // Passing '' forces sksFirestoreResolveTenantPrincipal_ to derive schoolId from membership.
  var principal = sksFirestoreResolveTenantPrincipal_(verified, '');

  if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    if (allowedRoles.indexOf(principal.role) < 0) {
      throw new Error('FORBIDDEN: Peran akun tidak diizinkan untuk operasi ini.');
    }
  }
  return principal;
}

/**
 * Validate RubricDefinition structure and weight invariant (sum === 100%).
 */
function sksValidateRubricInput_(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('BAD_REQUEST: Data rubrik harus berupa objek.');
  }

  var title = String(raw.title || '').trim();
  if (!title) {
    throw new Error('BAD_REQUEST: Nama rubrik wajib diisi.');
  }

  var criteria = Array.isArray(raw.criteria) ? raw.criteria : [];
  if (criteria.length === 0) {
    throw new Error('BAD_REQUEST: Rubrik harus memiliki minimal 1 kriteria penilaian.');
  }

  var totalWeight = 0;
  var normalizedCriteria = criteria.map(function(c, idx) {
    if (!c || typeof c !== 'object') {
      throw new Error('BAD_REQUEST: Kriteria ke-' + (idx + 1) + ' tidak valid.');
    }
    var cName = String(c.name || '').trim();
    if (!cName) {
      throw new Error('BAD_REQUEST: Kriteria ke-' + (idx + 1) + ' wajib memiliki nama.');
    }
    var weight = Number(c.weight);
    if (!isFinite(weight) || weight <= 0) {
      throw new Error('BAD_REQUEST: Bobot kriteria "' + cName + '" harus lebih besar dari 0.');
    }
    var scaleMin = Number(c.scaleMin);
    var scaleMax = Number(c.scaleMax);
    if (!isFinite(scaleMin) || !isFinite(scaleMax) || scaleMin >= scaleMax) {
      throw new Error('BAD_REQUEST: Skala kriteria "' + cName + '" tidak valid.');
    }
    totalWeight += weight;

    var levels = [];
    if (Array.isArray(c.levels)) {
      levels = c.levels.map(function(lv, lvIdx) {
        var label = String((lv && lv.label) || '').trim();
        var score = Number(lv && lv.score);
        if (!label) {
          throw new Error('BAD_REQUEST: Label level ke-' + (lvIdx + 1) + ' pada "' + cName + '" wajib diisi.');
        }
        if (!isFinite(score) || score < scaleMin || score > scaleMax) {
          throw new Error('BAD_REQUEST: Skor level "' + label + '" harus berada di antara ' + scaleMin + ' dan ' + scaleMax + '.');
        }
        return {
          score: score,
          label: label,
          description: String((lv && lv.description) || '').trim()
        };
      });
    }

    return {
      id: String(c.id || ('crit_' + (idx + 1))).trim(),
      name: cName,
      description: String(c.description || '').trim(),
      weight: Number(weight.toFixed(2)),
      scaleMin: scaleMin,
      scaleMax: scaleMax,
      levels: levels
    };
  });

  if (Math.abs(totalWeight - 100) > 0.01) {
    throw new Error('BAD_REQUEST: Total bobot seluruh kriteria wajib tepat 100% (saat ini ' + totalWeight.toFixed(2) + '%).');
  }

  return {
    title: title,
    description: String(raw.description || '').trim(),
    criteria: normalizedCriteria
  };
}

function sksRubricCanRead_(principal, fields) {
  if (principal.role === 'school_admin') return true;
  var ownerUid = String(fields.ownerUid || fields.createdByUid || '');
  var visibility = String(fields.visibility || 'private').toLowerCase();
  return ownerUid === principal.uid || visibility === 'shared';
}

function sksRubricRequireOwnerOrAdmin_(principal, fields) {
  if (principal.role === 'school_admin') return;
  var ownerUid = String(fields.ownerUid || fields.createdByUid || '');
  if (ownerUid !== principal.uid) {
    throw new Error('FORBIDDEN: Guru hanya dapat mengubah atau menghapus rubrik miliknya sendiri.');
  }
}

function sksRubricDocToDto_(doc) {
  var f = (doc && doc.fields) || {};
  return {
    rubricId: String(f.rubricId || doc.id),
    title: String(f.title || ''),
    description: String(f.description || ''),
    criteria: Array.isArray(f.criteria) ? f.criteria : [],
    version: Number(f.version) || 1,
    createdAtWIB: String(f.createdAtWIB || f.createdAt || ''),
    updatedAtWIB: String(f.updatedAtWIB || f.updatedAt || '')
  };
}

/**
 * 2A. rubric_list (school_admin, teacher)
 */
function sksRubricList_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var docs = sksFirestoreQueryCollection_(
    'schools/' + principal.schoolId + '/rubrics',
    [{ field: 'status', op: 'EQUAL', value: 'active' }],
    500
  );

  var items = docs.filter(function(doc) {
    var f = doc.fields || {};
    return String(f.schoolId || '') === principal.schoolId &&
           String(f.status || '').toLowerCase() === 'active' &&
           sksRubricCanRead_(principal, f);
  }).map(sksRubricDocToDto_);

  items.sort(function(a, b) {
    return a.title.localeCompare(b.title);
  });

  return { ok: true, data: items };
}

/**
 * 2B. rubric_get (school_admin, teacher)
 */
function sksRubricGet_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var rubricId = sksStage4AssertSafeId_(input && input.rubricId, 'rubricId');
  var doc = sksFirestoreGetDocument_('schools/' + principal.schoolId + '/rubrics/' + rubricId);

  if (!doc || !doc.fields ||
      String(doc.fields.schoolId || '') !== principal.schoolId ||
      String(doc.fields.status || '').toLowerCase() !== 'active' ||
      !sksRubricCanRead_(principal, doc.fields)) {
    throw new Error('NOT_FOUND: Rubrik tidak ditemukan.');
  }

  return { ok: true, data: sksRubricDocToDto_(doc) };
}

/**
 * 2C. rubric_create (school_admin, teacher) with Audit Log
 */
function sksRubricCreate_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestId = sksStage4AssertSafeId_(input && input.requestId, 'requestId');
  var rawRubric = (input && input.rubric) || {};
  var visibility = String(rawRubric.visibility || 'private').toLowerCase();
  if (visibility !== 'private' && visibility !== 'shared') throw new Error('BAD_REQUEST: visibility harus private atau shared.');
  var rubricId = sksStage4AssertSafeId_(rawRubric.rubricId || ('rubric_' + Date.now()), 'rubricId');
  var validated = sksValidateRubricInput_(rawRubric);
  var nowIso = sksStage4NowIso_();

  var rubricPath = 'schools/' + principal.schoolId + '/rubrics/' + rubricId;
  var auditId = sksStage4BuildAuditId_('rubric_create', requestId);
  var auditPath = 'schools/' + principal.schoolId + '/auditLogs/' + auditId;

  var rubricRecord = {
    rubricId: rubricId,
    schoolId: principal.schoolId,
    title: validated.title,
    description: validated.description,
    criteria: validated.criteria,
    version: 1,
    status: 'active',
    ownerUid: principal.uid,
    visibility: visibility,
    createdByUid: principal.uid,
    updatedByUid: principal.uid,
    createdAtWIB: nowIso,
    updatedAtWIB: nowIso,
    lastRequestId: requestId
  };

  var auditRecord = {
    auditId: auditId,
    schoolId: principal.schoolId,
    action: 'rubric_create',
    targetType: 'rubric',
    targetId: rubricId,
    actorUid: principal.uid,
    actorRole: principal.role,
    requestId: requestId,
    versionAfter: 1,
    createdAt: nowIso
  };

  var tx = sksFirestoreBeginTransaction_();
  try {
    var existing = sksFirestoreGetDocumentInTransaction_(tx, rubricPath);
    if (existing) {
      throw new Error('CONFLICT: Rubrik dengan ID tersebut sudah ada.');
    }
    sksFirestoreCommitTransaction_(tx, [
      { type: 'create', path: rubricPath, data: rubricRecord },
      { type: 'create', path: auditPath, data: auditRecord }
    ]);
  } catch (err) {
    sksFirestoreRollbackTransaction_(tx);
    throw err;
  }

  return { ok: true, data: sksRubricDocToDto_({ id: rubricId, fields: rubricRecord }) };
}

/**
 * 2D. rubric_update (school_admin, teacher)
 * Enforces Optimistic Locking (expectedVersion -> VERSION_CONFLICT) + Audit Log.
 */
function sksRubricUpdate_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestId = sksStage4AssertSafeId_(input && input.requestId, 'requestId');
  var rubricId = sksStage4AssertSafeId_(input && input.rubricId, 'rubricId');
  var expectedVersion = Number(input && input.expectedVersion);

  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    throw new Error('BAD_REQUEST: expectedVersion wajib berupa bilangan bulat >= 1.');
  }

  var validated = sksValidateRubricInput_(input && input.rubric);
  var nowIso = sksStage4NowIso_();

  var rubricPath = 'schools/' + principal.schoolId + '/rubrics/' + rubricId;
  var auditId = sksStage4BuildAuditId_('rubric_update', requestId);
  var auditPath = 'schools/' + principal.schoolId + '/auditLogs/' + auditId;

  var tx = sksFirestoreBeginTransaction_();
  var updatedDto = null;
  try {
    var existing = sksFirestoreGetDocumentInTransaction_(tx, rubricPath);
    if (!existing || !existing.fields ||
        String(existing.fields.schoolId || '') !== principal.schoolId ||
        String(existing.fields.status || '').toLowerCase() !== 'active') {
      throw new Error('NOT_FOUND: Rubrik tidak ditemukan.');
    }
    sksRubricRequireOwnerOrAdmin_(principal, existing.fields);

    var currentVersion = Number(existing.fields.version) || 1;
    if (currentVersion !== expectedVersion) {
      throw new Error('VERSION_CONFLICT: Rubrik telah diperbarui di sesi lain (versi saat ini ' + currentVersion + ').');
    }

    var nextVersion = currentVersion + 1;
    var patchData = {
      title: validated.title,
      description: validated.description,
      criteria: validated.criteria,
      version: nextVersion,
      updatedByUid: principal.uid,
      updatedAtWIB: nowIso,
      lastRequestId: requestId
    };

    var auditRecord = {
      auditId: auditId,
      schoolId: principal.schoolId,
      action: 'rubric_update',
      targetType: 'rubric',
      targetId: rubricId,
      actorUid: principal.uid,
      actorRole: principal.role,
      requestId: requestId,
      versionBefore: currentVersion,
      versionAfter: nextVersion,
      createdAt: nowIso
    };

    sksFirestoreCommitTransaction_(tx, [
      { type: 'patch', path: rubricPath, data: patchData },
      { type: 'create', path: auditPath, data: auditRecord }
    ]);

    updatedDto = sksRubricDocToDto_({
      id: rubricId,
      fields: Object.assign({}, existing.fields, patchData)
    });
  } catch (err) {
    sksFirestoreRollbackTransaction_(tx);
    throw err;
  }

  return { ok: true, data: updatedDto };
}

/**
 * 2E. rubric_delete (school_admin, teacher)
 * Soft-deletes the master rubric (preserves historical snapshots) + Audit Log.
 */
function sksRubricDelete_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestId = sksStage4AssertSafeId_(input && input.requestId, 'requestId');
  var rubricId = sksStage4AssertSafeId_(input && input.rubricId, 'rubricId');
  var nowIso = sksStage4NowIso_();

  var rubricPath = 'schools/' + principal.schoolId + '/rubrics/' + rubricId;
  var auditId = sksStage4BuildAuditId_('rubric_delete', requestId);
  var auditPath = 'schools/' + principal.schoolId + '/auditLogs/' + auditId;

  var tx = sksFirestoreBeginTransaction_();
  try {
    var existing = sksFirestoreGetDocumentInTransaction_(tx, rubricPath);
    if (!existing || !existing.fields ||
        String(existing.fields.schoolId || '') !== principal.schoolId ||
        String(existing.fields.status || '').toLowerCase() !== 'active') {
      throw new Error('NOT_FOUND: Rubrik tidak ditemukan.');
    }
    sksRubricRequireOwnerOrAdmin_(principal, existing.fields);

    var currentVersion = Number(existing.fields.version) || 1;
    var nextVersion = currentVersion + 1;

    sksFirestoreCommitTransaction_(tx, [
      {
        type: 'patch',
        path: rubricPath,
        data: {
          status: 'deleted',
          version: nextVersion,
          deletedByUid: principal.uid,
          updatedByUid: principal.uid,
          updatedAtWIB: nowIso,
          lastRequestId: requestId
        }
      },
      {
        type: 'create',
        path: auditPath,
        data: {
          auditId: auditId,
          schoolId: principal.schoolId,
          action: 'rubric_delete',
          targetType: 'rubric',
          targetId: rubricId,
          actorUid: principal.uid,
          actorRole: principal.role,
          requestId: requestId,
          versionBefore: currentVersion,
          versionAfter: nextVersion,
          createdAt: nowIso
        }
      }
    ]);
  } catch (err) {
    sksFirestoreRollbackTransaction_(tx);
    throw err;
  }

  return { ok: true, data: { rubricId: rubricId, deleted: true } };
}

function sksStage4ResolveClassId_(principal, classIdOrName) {
  var requested = String(classIdOrName || '').trim();
  if (!requested || requested.length > 180 || requested.indexOf('/') >= 0) {
    throw new Error('BAD_REQUEST: classId/className tidak valid.');
  }
  // Prefer canonical document ID. If the caller has only a display name,
  // resolve it inside the verified tenant and reject ambiguous names.
  var direct = sksFirestoreGetDocument_('schools/' + principal.schoolId + '/classes/' + requested);
  if (direct) return String(direct.id || requested);
  var matches = sksFirestoreQueryCollection_(
    'schools/' + principal.schoolId + '/classes',
    [{ field: 'className', op: 'EQUAL', value: requested }],
    2
  );
  if (matches.length > 1) throw new Error('CONFLICT: Nama kelas tidak unik pada sekolah ini.');
  if (matches.length === 0) throw new Error('NOT_FOUND: Kelas tidak ditemukan pada sekolah ini.');
  return String(matches[0].id || '');
}

/**
 * 3. student_detail_get (school_admin, teacher)
 * - Enforces tenant schoolId from verified token.
 * - Resolves classId/className only inside the verified school tenant.
 * - Requires active class and teacher assignment access.
 */
function sksStage4StudentKeyMatches_(student, studentDocId, studentKey) {
  var no = String(student.no || '');
  var name = String(student.name || '');
  var canonical = String(no + '_' + name);
  var normalized = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 80);
  var padded = String(no || '0').padStart(3, '0') + '_' + normalized;
  return studentDocId === studentKey ||
    studentDocId === String(studentKey).replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') ||
    canonical === studentKey || padded === studentKey ||
    name.toLowerCase() === String(studentKey).toLowerCase();
}

function sksStage4LoadWorkspaceStudentDetail_(workspaceUid, classNameOrId, studentKey) {
  var safeUid = String(workspaceUid || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(safeUid)) return null;
  var classId = String(classNameOrId || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!classId) return null;
  var classPath = 'workspaces/' + safeUid + '/assessments/' + classId;
  var classDoc = sksFirestoreGetDocument_(classPath);
  if (!classDoc) {
    var allClasses = sksFirestoreQueryCollection_('workspaces/' + safeUid + '/assessments', [], 500);
    classDoc = allClasses.filter(function(doc) {
      return doc.id === classNameOrId ||
        String((doc.fields || {}).className || '').toLowerCase() === String(classNameOrId || '').toLowerCase();
    })[0] || null;
    if (!classDoc) return null;
    classPath = 'workspaces/' + safeUid + '/assessments/' + classDoc.id;
  }

  var students = sksFirestoreQueryCollection_(classPath + '/students', [], 1000);
  for (var i = 0; i < students.length; i++) {
    var stDoc = students[i];
    var st = stDoc.fields || {};
    if (!sksStage4StudentKeyMatches_(st, stDoc.id, studentKey)) continue;

    var subs = sksFirestoreQueryCollection_(classPath + '/students/' + stDoc.id + '/submissions', [], 1000);
    var submissions = subs.map(function(subDoc) {
      var sub = Object.assign({}, subDoc.fields || {});
      sub.id = String(sub.id || subDoc.id);
      var candidates = sksFirestoreQueryCollection_(
        classPath + '/students/' + stDoc.id + '/submissions/' + subDoc.id + '/timestampCandidates', [], 500
      );
      if (candidates.length) {
        sub.timestampCandidates = candidates.map(function(candidate) {
          return candidate.fields || {};
        }).sort(function(a, b) { return Number(a.orderIndex || 0) - Number(b.orderIndex || 0); });
      }
      return sub;
    });
    var result = Object.assign({}, st, { submissions: submissions });
    return result;
  }
  return null;
}

/**
 * 3. student_detail_get (school_admin, teacher)
 * Reads the canonical legacy UID workspace only after tenant class resolution
 * and active class-assignment validation. No client-supplied workspace UID is used.
 */
function sksStudentDetailGet_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestedClass = input && (input.classId || input.className);
  var classId = sksStage4ResolveClassId_(principal, requestedClass);
  var classDoc = sksFirestoreGetDocument_('schools/' + principal.schoolId + '/classes/' + classId);
  if (!classDoc || String((classDoc.fields || {}).status || '').toLowerCase() !== 'active') {
    throw new Error('NOT_FOUND: Kelas aktif tidak ditemukan.');
  }
  var className = String((classDoc.fields || {}).className || classId);
  var studentKey = String((input && input.studentKey) || '').trim();
  if (!studentKey || studentKey.length > 180) {
    throw new Error('BAD_REQUEST: studentKey wajib diisi.');
  }

  var assignmentsPath = 'schools/' + principal.schoolId + '/classAssignments';
  var assignmentId = classId + '_' + principal.uid;
  if (principal.role === 'teacher') {
    var assignment = sksFirestoreGetDocument_(assignmentsPath + '/' + assignmentId);
    var row = assignment ? (assignment.fields || {}) : {};
    // Fail closed: legacy workspace ownership alone is not class authorization.
    // A teacher must have an active, tenant-matching assignment for this class.
    if (!assignment ||
        String(row.schoolId || '') !== principal.schoolId ||
        String(row.classId || '') !== classId ||
        String(row.teacherUid || '') !== principal.uid ||
        String(row.role || '') !== 'teacher' ||
        String(row.status || '').toLowerCase() !== 'active') {
      throw new Error('FORBIDDEN: Guru tidak memiliki penugasan aktif pada kelas ini.');
    }
    var ownDetail = sksStage4LoadWorkspaceStudentDetail_(principal.uid, className, studentKey) ||
      sksStage4LoadWorkspaceStudentDetail_(principal.uid, classId, studentKey);
    if (!ownDetail) throw new Error('NOT_FOUND: Rincian siswa tidak ditemukan pada workspace guru yang ditugaskan.');
    return { ok: true, data: { student: ownDetail } };
  }

  var assignments = sksFirestoreQueryCollection_(assignmentsPath, [
    { field: 'classId', op: 'EQUAL', value: classId },
    { field: 'status', op: 'EQUAL', value: 'active' }
  ], 500);
  var teacherUids = [];
  assignments.forEach(function(doc) {
    var row = doc.fields || {};
    var uid = String(row.teacherUid || '');
    if (String(row.schoolId || '') === principal.schoolId &&
        String(row.classId || '') === classId &&
        String(row.role || '') === 'teacher' &&
        String(row.status || '').toLowerCase() === 'active' &&
        /^[A-Za-z0-9_-]{1,150}$/.test(uid) && teacherUids.indexOf(uid) < 0) {
      teacherUids.push(uid);
    }
  });
  if (!teacherUids.length) throw new Error('FORBIDDEN: Tidak ada penugasan guru aktif untuk kelas ini.');

  for (var i = 0; i < teacherUids.length; i++) {
    var detail = sksStage4LoadWorkspaceStudentDetail_(teacherUids[i], className, studentKey) ||
      sksStage4LoadWorkspaceStudentDetail_(teacherUids[i], classId, studentKey);
    if (detail) return { ok: true, data: { student: detail } };
  }
  throw new Error('NOT_FOUND: Rincian siswa tidak ditemukan pada workspace guru yang ditugaskan.');
}


/**
 * 4. class_gradebook_get — read-only class gradebook.
 * Returns only rows from a teacher workspace after tenant and active assignment checks.
 * School Admin reads from active teacher assignments within their own school.
 */
function sksStage4LoadWorkspaceClassGradebook_(workspaceUid, className, classId) {
  var safeUid = String(workspaceUid || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(safeUid)) return null;
  var base = 'workspaces/' + safeUid + '/assessments/';
  var candidates = [];
  var safeClassId = String(classId || '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (safeClassId) candidates.push(base + safeClassId);
  var safeClassName = String(className || '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  if (safeClassName && candidates.indexOf(base + safeClassName) < 0) candidates.push(base + safeClassName);
  var classDoc = null;
  var classPath = '';
  for (var i = 0; i < candidates.length; i++) {
    classDoc = sksFirestoreGetDocument_(candidates[i]);
    if (classDoc) { classPath = candidates[i]; break; }
  }
  if (!classDoc) {
    var allClasses = sksFirestoreQueryCollection_(base.slice(0, -1), [], 500);
    var matches = allClasses.filter(function(doc) {
      var fields = doc.fields || {};
      return String(doc.id || '') === classId ||
        String(fields.className || '').toLowerCase() === String(className || '').toLowerCase();
    });
    if (matches.length > 1) throw new Error('CONFLICT: Data kelas pada workspace guru tidak unik.');
    if (!matches.length) return null;
    classDoc = matches[0];
    classPath = base + classDoc.id;
  }
  var students = sksFirestoreQueryCollection_(classPath + '/students', [], 501);
  if (students.length > 500) throw new Error('PAYLOAD_TOO_LARGE: Kelas melebihi batas 500 siswa per permintaan.');
  var classFields = classDoc.fields || {};
  var rows = students.map(function(studentDoc) {
    var row = Object.assign({}, studentDoc.fields || {});
    row.no = Number(row.no) || 0;
    row.name = String(row.name || '');
    row.submissions = [];
    return row;
  }).filter(function(row) { return row.no > 0 && row.name; });
  rows.sort(function(a, b) { return a.no - b.no || a.name.localeCompare(b.name); });
  return {
    className: String(classFields.className || className || classId),
    homeroomTeacher: String(classFields.homeroomTeacher || ''),
    updatedAtWIB: String(classFields.updatedAtWIB || classFields.updatedAt || ''),
    version: Number(classFields.version) || 1,
    sourceDocs: Array.isArray(classFields.sourceDocs) ? classFields.sourceDocs : [],
    students: rows
  };
}

function sksStudentClassGradebookGet_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestedClass = input && (input.classId || input.className);
  var classId = sksStage4ResolveClassId_(principal, requestedClass);
  var classDoc = sksFirestoreGetDocument_('schools/' + principal.schoolId + '/classes/' + classId);
  if (!classDoc || String((classDoc.fields || {}).status || '').toLowerCase() !== 'active') {
    throw new Error('NOT_FOUND: Kelas aktif tidak ditemukan.');
  }
  var className = String((classDoc.fields || {}).className || classId);
  var assignmentsPath = 'schools/' + principal.schoolId + '/classAssignments';
  var teacherUids = [];
  if (principal.role === 'teacher') {
    var ownAssignment = sksFirestoreGetDocument_(assignmentsPath + '/' + classId + '_' + principal.uid);
    var own = ownAssignment ? (ownAssignment.fields || {}) : {};
    if (!ownAssignment ||
        String(own.schoolId || '') !== principal.schoolId ||
        String(own.classId || '') !== classId ||
        String(own.teacherUid || '') !== principal.uid ||
        String(own.role || '') !== 'teacher' ||
        String(own.status || '').toLowerCase() !== 'active') {
      throw new Error('FORBIDDEN: Guru tidak memiliki penugasan aktif pada kelas ini.');
    }
    teacherUids.push(principal.uid);
  } else {
    var assignments = sksFirestoreQueryCollection_(assignmentsPath, [
      { field: 'classId', op: 'EQUAL', value: classId },
      { field: 'status', op: 'EQUAL', value: 'active' }
    ], 500);
    assignments.forEach(function(doc) {
      var row = doc.fields || {};
      var uid = String(row.teacherUid || '');
      if (String(row.schoolId || '') === principal.schoolId &&
          String(row.classId || '') === classId &&
          String(row.role || '') === 'teacher' &&
          String(row.status || '').toLowerCase() === 'active' &&
          /^[A-Za-z0-9_-]{1,150}$/.test(uid) && teacherUids.indexOf(uid) < 0) {
        teacherUids.push(uid);
      }
    });
  }
  if (!teacherUids.length) throw new Error('FORBIDDEN: Tidak ada penugasan guru aktif untuk kelas ini.');

  // Aggregate every active teacher workspace for School Admin. A class may have
  // multiple teachers with distinct student rows; returning the first workspace
  // would silently hide the remaining students.
  var merged = {};
  var seen = {};
  var foundWorkspace = false;
  var sourceDocs = [];
  var maxVersion = 1;
  var latestUpdatedAt = '';
  for (var i = 0; i < teacherUids.length; i++) {
    var gradebook = sksStage4LoadWorkspaceClassGradebook_(teacherUids[i], className, classId);
    if (!gradebook) continue;
    foundWorkspace = true;
    maxVersion = Math.max(maxVersion, Number(gradebook.version) || 1);
    if (String(gradebook.updatedAtWIB || '') > latestUpdatedAt) latestUpdatedAt = String(gradebook.updatedAtWIB || '');
    (gradebook.sourceDocs || []).forEach(function(source) {
      var key = String((source && (source.id || source.name || source.url)) || JSON.stringify(source));
      if (!seen['src:' + key]) { seen['src:' + key] = true; sourceDocs.push(source); }
    });
    (gradebook.students || []).forEach(function(student) {
      var no = Number(student.no) || 0;
      var name = String(student.name || '').trim();
      if (!no || !name) return;
      var key = String(no);
      if (merged[key] && String(merged[key].name || '').trim().toLowerCase() !== name.toLowerCase()) {
        throw new Error('CONFLICT: Nomor siswa yang sama memiliki nama berbeda pada workspace guru kelas ini.');
      }
      if (!merged[key]) merged[key] = student;
    });
  }
  if (!foundWorkspace) throw new Error('NOT_FOUND: Data Gradebook kelas belum tersedia pada workspace guru yang ditugaskan.');
  var mergedStudents = Object.keys(merged).map(function(key) { return merged[key]; });
  if (mergedStudents.length > 500) throw new Error('PAYLOAD_TOO_LARGE: Kelas melebihi batas 500 siswa per permintaan.');
  mergedStudents.sort(function(a, b) { return Number(a.no) - Number(b.no) || String(a.name).localeCompare(String(b.name)); });
  return { ok: true, data: {
    className: className,
    homeroomTeacher: String((classDoc.fields || {}).homeroomTeacher || ''),
    updatedAtWIB: latestUpdatedAt,
    version: maxVersion,
    sourceDocs: sourceDocs,
    students: mergedStudents
  } };
}


/**
 * Shared secure mutation preflight for student/submission operations.
 *
 * The caller must either commit or roll back the returned transaction. All
 * authorization inputs are resolved from the verified membership and active
 * class assignment; workspaceUid is never accepted from the browser.
 */
function sksStage4BeginAuthorizedMutation_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var requestedClass = input && (input.classId || input.className);
  var classId = sksStage4ResolveClassId_(principal, requestedClass);
  var requestId = String(input && input.requestId || '').trim();
  if (!/^[A-Za-z0-9_-]{8,120}$/.test(requestId)) {
    throw new Error('BAD_REQUEST: requestId wajib berupa ID unik 8–120 karakter.');
  }
  var expectedVersion = Number(input && input.expectedVersion);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    throw new Error('BAD_REQUEST: expectedVersion wajib berupa bilangan bulat positif.');
  }

  var tenantClassPath = 'schools/' + principal.schoolId + '/classes/' + classId;
  var tenantClass = sksFirestoreGetDocument_(tenantClassPath);
  if (!tenantClass || String((tenantClass.fields || {}).status || '').toLowerCase() !== 'active') {
    throw new Error('NOT_FOUND: Kelas aktif tidak ditemukan.');
  }
  var className = String((tenantClass.fields || {}).className || classId);
  var assignmentsPath = 'schools/' + principal.schoolId + '/classAssignments';
  var teacherUids = [];

  if (principal.role === 'teacher') {
    var ownPath = assignmentsPath + '/' + classId + '_' + principal.uid;
    var ownDoc = sksFirestoreGetDocument_(ownPath);
    var own = ownDoc ? (ownDoc.fields || {}) : {};
    if (!ownDoc ||
        String(own.schoolId || '') !== principal.schoolId ||
        String(own.classId || '') !== classId ||
        String(own.teacherUid || '') !== principal.uid ||
        String(own.role || '') !== 'teacher' ||
        String(own.status || '').toLowerCase() !== 'active') {
      throw new Error('FORBIDDEN: Guru tidak memiliki penugasan aktif pada kelas ini.');
    }
    teacherUids.push(principal.uid);
  } else {
    var assignmentDocs = sksFirestoreQueryCollection_(assignmentsPath, [
      { field: 'classId', op: 'EQUAL', value: classId },
      { field: 'status', op: 'EQUAL', value: 'active' }
    ], 500);
    assignmentDocs.forEach(function(doc) {
      var row = doc.fields || {};
      var uid = String(row.teacherUid || '');
      if (String(row.schoolId || '') === principal.schoolId &&
          String(row.classId || '') === classId &&
          String(row.role || '') === 'teacher' &&
          String(row.status || '').toLowerCase() === 'active' &&
          /^[A-Za-z0-9_-]{1,150}$/.test(uid) &&
          teacherUids.indexOf(uid) < 0) teacherUids.push(uid);
    });
  }
  if (!teacherUids.length) {
    throw new Error('FORBIDDEN: Tidak ada penugasan guru aktif untuk kelas ini.');
  }

  var candidates = [];
  teacherUids.forEach(function(uid) {
    var base = 'workspaces/' + uid + '/assessments/';
    var safeName = className.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
    var directPaths = [base + classId, base + safeName];
    var found = null;
    for (var i = 0; i < directPaths.length; i++) {
      var direct = sksFirestoreGetDocument_(directPaths[i]);
      if (direct) { found = { uid: uid, path: directPaths[i], doc: direct }; break; }
    }
    if (!found) {
      var rows = sksFirestoreQueryCollection_('workspaces/' + uid + '/assessments', [], 500);
      var matches = rows.filter(function(row) {
        return String((row.fields || {}).className || '').toLowerCase() === className.toLowerCase();
      });
      if (matches.length > 1) throw new Error('CONFLICT: Data kelas pada workspace guru tidak unik.');
      if (matches.length === 1) {
        found = { uid: uid, path: base + matches[0].id, doc: matches[0] };
      }
    }
    if (found) candidates.push(found);
  });

  if (candidates.length !== 1) {
    if (candidates.length > 1) {
      throw new Error('CONFLICT: Kelas memiliki lebih dari satu workspace guru aktif; mutasi ditolak demi mencegah perubahan data ganda.');
    }
    throw new Error('NOT_FOUND: Data kelas tidak ditemukan pada workspace guru yang ditugaskan.');
  }

  var selected = candidates[0];
  var tx = sksFirestoreBeginTransaction_();
  try {
    // Revalidate tenant class and every selected teacher assignment in the
    // transaction snapshot so a concurrent revocation cannot authorize a write.
    var tenantClassInTx = sksFirestoreGetDocumentInTransaction_(tx, tenantClassPath);
    if (!tenantClassInTx || String((tenantClassInTx.fields || {}).status || '').toLowerCase() !== 'active') {
      throw new Error('FORBIDDEN: Kelas tidak lagi aktif.');
    }
    var stillAssigned = false;
    teacherUids.forEach(function(uid) {
      var assignmentPath = assignmentsPath + '/' + classId + '_' + uid;
      var assignmentInTx = sksFirestoreGetDocumentInTransaction_(tx, assignmentPath);
      var assignmentFields = assignmentInTx ? (assignmentInTx.fields || {}) : {};
      if (assignmentInTx &&
          String(assignmentFields.schoolId || '') === principal.schoolId &&
          String(assignmentFields.classId || '') === classId &&
          String(assignmentFields.teacherUid || '') === uid &&
          String(assignmentFields.role || '') === 'teacher' &&
          String(assignmentFields.status || '').toLowerCase() === 'active') {
        stillAssigned = true;
      }
    });
    if (!stillAssigned) throw new Error('FORBIDDEN: Penugasan guru tidak lagi aktif.');
    var currentClass = sksFirestoreGetDocumentInTransaction_(tx, selected.path);
    if (!currentClass) throw new Error('NOT_FOUND: Data kelas tidak ditemukan.');
    var currentVersion = Number((currentClass.fields || {}).version) || 1;
    if (currentVersion !== expectedVersion) {
      throw new Error('VERSION_CONFLICT: Versi kelas saat ini v' + currentVersion + '; muat ulang sebelum mengubah data.');
    }
    var idempotencyPath = selected.path + '/idempotencyKeys/' + requestId;
    var previousRequest = sksFirestoreGetDocumentInTransaction_(tx, idempotencyPath);
    if (previousRequest) {
      sksFirestoreRollbackTransaction_(tx);
      return {
        replayed: true,
        principal: principal,
        classId: classId,
        className: className,
        workspaceUid: selected.uid,
        classPath: selected.path,
        classDoc: currentClass,
        currentVersion: currentVersion,
        requestId: requestId,
        transaction: null
      };
    }
    return {
      replayed: false,
      principal: principal,
      classId: classId,
      className: className,
      workspaceUid: selected.uid,
      classPath: selected.path,
      classDoc: currentClass,
      currentVersion: currentVersion,
      requestId: requestId,
      idempotencyPath: idempotencyPath,
      transaction: tx
    };
  } catch (err) {
    sksFirestoreRollbackTransaction_(tx);
    throw err;
  }
}
