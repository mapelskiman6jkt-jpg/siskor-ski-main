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
function sksStudentDetailGet_(input) {
  var principal = requireVerifiedMember_(input, ['school_admin', 'teacher']);
  var classId = sksStage4ResolveClassId_(principal, input && (input.classId || input.className));
  var studentKey = String((input && input.studentKey) || '').trim();
  if (!studentKey || studentKey.length > 200) {
    throw new Error('BAD_REQUEST: studentKey wajib diisi.');
  }

  // Enforce school class access (handles school_admin, assigned teacher, or enrolled student)
  sksFirestoreRequireClassAccess_(principal, classId);

  var assessmentDoc = sksFirestoreGetDocument_(
    'schools/' + principal.schoolId + '/assessments/' + classId
  );
  if (!assessmentDoc || !assessmentDoc.fields ||
      String(assessmentDoc.fields.schoolId || '') !== principal.schoolId) {
    throw new Error('NOT_FOUND: Data penilaian kelas tidak ditemukan.');
  }

  var students = Array.isArray(assessmentDoc.fields.students) ? assessmentDoc.fields.students : [];
  var targetStudent = null;
  for (var i = 0; i < students.length; i++) {
    var st = students[i];
    if (!st) continue;
    var candidateKey = String(st.no) + '_' + String(st.name || '');
    if (candidateKey === studentKey ||
        String(st.studentId || '') === studentKey ||
        String(st.name || '') === studentKey) {
      targetStudent = st;
      break;
    }
  }

  if (!targetStudent) {
    throw new Error('NOT_FOUND: Data siswa tidak ditemukan di kelas ini.');
  }

  // Strict actorUid ownership check for student role
  if (principal.role === 'student') {
    var ownerUid = String(targetStudent.actorUid || targetStudent.uid || '').trim();
    var ownerStudentId = String(targetStudent.studentId || '').trim();
    var matchesUid = ownerUid && ownerUid === principal.uid;
    var matchesStudentId = ownerStudentId && principal.studentId && ownerStudentId === principal.studentId;

    if (!matchesUid && !matchesStudentId) {
      throw new Error('FORBIDDEN: Siswa hanya dapat melihat rincian tugas dan nilainya sendiri.');
    }
  }

  return {
    ok: true,
    data: {
      student: targetStudent
    }
  };
}