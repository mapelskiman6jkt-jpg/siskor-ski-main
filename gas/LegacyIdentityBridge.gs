/**
 * SISKOR-SKI GAS legacy identity bridge — additive, read-only.
 *
 * Bridges a verified Firebase principal to one legacy Users row without using
 * legacy passwords or browser-supplied usernames as identity. This module is
 * intentionally not wired to doGet/doPost or legacy handlers.
 *
 * Provisioning of LegacyIdentityLinks is an operator-only migration task.
 * Never create links from a browser request.
 */
var SISKOR_LEGACY_IDENTITY_LINK_HEADERS_ = [
  'schoolId', 'uid', 'legacyUserId', 'status', 'createdAt', 'createdBy'
];

function sksResolveLegacyIdentityLink_(principal) {
  if (!principal || !principal.uid || !principal.schoolId || !principal.role) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var linksSheet = sksGetConfiguredTenantSpreadsheet_().getSheetByName('LegacyIdentityLinks');
  if (!linksSheet || linksSheet.getLastRow() < 2) {
    throw new Error('NOT_FOUND: Pemetaan akun lama belum tersedia.');
  }
  var links = sksReadSheetObjects_(linksSheet).filter(function(row) {
    return String(row.schoolId) === String(principal.schoolId) &&
      String(row.uid) === String(principal.uid) &&
      String(row.status || '').toUpperCase() === 'ACTIVE';
  });
  if (links.length !== 1) {
    throw new Error('FORBIDDEN: Pemetaan akun lama tidak ditemukan atau ambigu.');
  }
  return links[0];
}

function sksReadSheetObjects_(sheet) {
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol < 1) return [];
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  return sheet.getRange(2, 1, lastRow - 1, lastCol).getValues().map(function(values, index) {
    var row = { _rowIndex: index + 2 };
    headers.forEach(function(header, column) { row[header] = values[column]; });
    return row;
  });
}

/**
 * Returns only the caller's own sanitized legacy profile.
 * Requires prior tenant principal resolution and a unique operator-provisioned
 * UID-to-legacyUserId link. Never returns password or settings/secrets.
 */
function sksGetOwnLegacyProfile_(principal) {
  var link = sksResolveLegacyIdentityLink_(principal);
  var usersSheet = sksGetConfiguredTenantSpreadsheet_().getSheetByName('Users');
  if (!usersSheet) throw new Error('NOT_FOUND: Data akun lama belum tersedia.');
  var matches = sksReadSheetObjects_(usersSheet).filter(function(user) {
    return String(user.id) === String(link.legacyUserId);
  });
  if (matches.length !== 1) {
    throw new Error('FORBIDDEN: Data akun lama tidak ditemukan atau ambigu.');
  }
  var user = matches[0];
  var legacyRole = String(user.role || '').toUpperCase();
  var expectedRole = principal.role === 'school_admin' ? 'ADMIN' :
    principal.role === 'teacher' ? 'TEACHER' : 'STUDENT';
  if (legacyRole !== expectedRole) {
    throw new Error('FORBIDDEN: Peran akun lama tidak cocok dengan membership sekolah.');
  }
  return {
    ok: true,
    data: {
      id: String(user.id || ''),
      username: String(user.username || ''),
      role: legacyRole,
      name: String(user.name || ''),
      nisn: String(user.nisn || ''),
      className: String(user.className || ''),
      subjects: String(user.subjects || ''),
      mustChangePass: String(user.mustChangePass || 'false') === 'true'
    }
  };
}


/**
 * Lists sanitized school profiles with strict role scope.
 * Admin: active school members. Teacher: self + active students in assigned
 * classes. Student: self only. Every returned profile requires a unique active
 * UID-to-legacy-user mapping; unmapped/ambiguous identities are omitted.
 */
function sksListTenantProfiles_(principal) {
  if (!principal || !principal.uid || !principal.schoolId ||
      ['school_admin','teacher','student'].indexOf(principal.role) < 0) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var members = sksTenantRows_('SchoolMembers').filter(function(member) {
    return String(member.schoolId) === principal.schoolId &&
      String(member.status || '').toUpperCase() === 'ACTIVE';
  });
  var activeStudentUids = {};
  members.forEach(function(member) {
    if (String(member.role || '').toLowerCase() === 'student') activeStudentUids[String(member.uid)] = true;
  });
  var allowedUids = {};
  if (principal.role === 'school_admin') {
    members.forEach(function(member) { allowedUids[String(member.uid)] = true; });
  } else if (principal.role === 'teacher') {
    allowedUids[principal.uid] = true;
    var assignedClassIds = {};
    sksTenantRows_('ClassAssignments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId &&
          String(row.teacherUid) === principal.uid &&
          String(row.status || '').toUpperCase() === 'ACTIVE') {
        assignedClassIds[String(row.classId)] = true;
      }
    });
    sksTenantRows_('StudentEnrollments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId &&
          assignedClassIds[String(row.classId)] &&
          String(row.status || '').toUpperCase() === 'ACTIVE' &&
          activeStudentUids[String(row.studentUid)]) {
        allowedUids[String(row.studentUid)] = true;
      }
    });
  } else {
    allowedUids[principal.uid] = true;
  }

  var spreadsheet = sksGetConfiguredTenantSpreadsheet_();
  var linksSheet = spreadsheet.getSheetByName('LegacyIdentityLinks');
  var usersSheet = spreadsheet.getSheetByName('Users');
  if (!linksSheet || !usersSheet) return { ok: true, data: { profiles: [] } };
  var links = sksReadSheetObjects_(linksSheet);
  var users = sksReadSheetObjects_(usersSheet);
  var profiles = [];
  Object.keys(allowedUids).forEach(function(uid) {
    var memberMatches = members.filter(function(member) { return String(member.uid) === uid; });
    if (memberMatches.length !== 1) return;
    var linkMatches = links.filter(function(link) {
      return String(link.schoolId) === principal.schoolId && String(link.uid) === uid &&
        String(link.status || '').toUpperCase() === 'ACTIVE';
    });
    if (linkMatches.length !== 1) return;
    var userMatches = users.filter(function(user) {
      return String(user.id) === String(linkMatches[0].legacyUserId);
    });
    if (userMatches.length !== 1) return;
    var user = userMatches[0];
    var memberRole = String(memberMatches[0].role || '').toLowerCase();
    var expectedRole = memberRole === 'school_admin' ? 'ADMIN' :
      memberRole === 'teacher' ? 'TEACHER' : memberRole === 'student' ? 'STUDENT' : '';
    if (!expectedRole || String(user.role || '').toUpperCase() !== expectedRole) return;
    profiles.push({
      uid: uid,
      role: memberRole,
      id: String(user.id || ''),
      username: String(user.username || ''),
      name: String(user.name || ''),
      nisn: String(user.nisn || ''),
      className: String(user.className || ''),
      subjects: String(user.subjects || ''),
      mustChangePass: String(user.mustChangePass || 'false') === 'true'
    });
  });
  profiles.sort(function(a, b) {
    if (a.role !== b.role) return a.role.localeCompare(b.role);
    return a.name.localeCompare(b.name);
  });
  return { ok: true, data: { profiles: profiles } };
}


/**
 * Read-only task/submission bridge. Ownership links are operator-provisioned
 * after review; legacy username/className fields are never authorization data.
 *
 * Required sheets:
 * AssignmentTenantLinks(schoolId,assignmentId,classId,teacherUid,status)
 * SubmissionTenantLinks(schoolId,submissionId,assignmentId,classId,studentUid,status)
 */
function sksListTenantTasksAndSubmissions_(principal) {
  if (!principal || !principal.uid || !principal.schoolId ||
      ['school_admin','teacher','student'].indexOf(principal.role) < 0) {
    throw new Error('UNAUTHENTICATED: Principal tenant wajib terverifikasi.');
  }
  var ss = sksGetConfiguredTenantSpreadsheet_();
  var assignmentLinksSheet = ss.getSheetByName('AssignmentTenantLinks');
  var submissionLinksSheet = ss.getSheetByName('SubmissionTenantLinks');
  if (!assignmentLinksSheet || !submissionLinksSheet) {
    return { ok: true, data: { assignments: [], submissions: [], migrationReady: false } };
  }
  var assignmentsSheet = ss.getSheetByName('Assignments');
  var submissionsSheet = ss.getSheetByName('Submissions');
  if (!assignmentsSheet || !submissionsSheet) {
    return { ok: true, data: { assignments: [], submissions: [], migrationReady: false } };
  }
  var allAssignmentLinks = sksReadSheetObjects_(assignmentLinksSheet).filter(function(link) {
    return String(link.status || '').toUpperCase() === 'ACTIVE';
  });
  var allSubmissionLinks = sksReadSheetObjects_(submissionLinksSheet).filter(function(link) {
    return String(link.status || '').toUpperCase() === 'ACTIVE';
  });
  var assignmentLinks = allAssignmentLinks.filter(function(link) {
    return String(link.schoolId) === principal.schoolId;
  });
  var submissionLinks = allSubmissionLinks.filter(function(link) {
    return String(link.schoolId) === principal.schoolId;
  });
  var classIds = {};
  if (principal.role === 'school_admin') {
    sksTenantRows_('SchoolClasses').forEach(function(klass) {
      if (String(klass.schoolId) === principal.schoolId && sksTenantActive_(klass.status)) classIds[String(klass.classId)] = true;
    });
  } else if (principal.role === 'teacher') {
    sksTenantRows_('ClassAssignments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId && String(row.teacherUid) === principal.uid &&
          sksTenantActive_(row.status)) classIds[String(row.classId)] = true;
    });
  } else {
    sksTenantRows_('StudentEnrollments').forEach(function(row) {
      if (String(row.schoolId) === principal.schoolId && String(row.studentUid) === principal.uid &&
          sksTenantActive_(row.status)) classIds[String(row.classId)] = true;
    });
  }

  var allowedAssignmentIds = {};
  assignmentLinks.forEach(function(link) {
    var id = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    if (!id || !classId || !classIds[classId]) return;
    if (principal.role === 'teacher' && String(link.teacherUid) !== principal.uid) return;
    if (principal.role === 'student') {
      var enrollment = sksTenantRows_('StudentEnrollments').filter(function(row) {
        return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
          String(row.studentUid) === principal.uid && sksTenantActive_(row.status);
      });
      if (enrollment.length !== 1) return;
    }
    allowedAssignmentIds[id] = link;
  });
  var assignmentRows = sksReadSheetObjects_(assignmentsSheet);
  var assignments = [];
  Object.keys(allowedAssignmentIds).forEach(function(id) {
    var mapped = allAssignmentLinks.filter(function(link) { return String(link.assignmentId) === id; });
    var records = assignmentRows.filter(function(row) { return String(row.id) === id; });
    if (mapped.length !== 1 || String(mapped[0].schoolId) !== principal.schoolId || records.length !== 1) return;
    var row = records[0];
    assignments.push({
      id: String(row.id || ''), title: String(row.title || ''), type: String(row.type || ''),
      classId: String(mapped[0].classId || ''), subject: String(row.subject || ''),
      dueDate: String(row.dueDate || ''), maxScore: Number(row.maxScore || 100),
      rubric: String(row.rubric || ''), formUrl: String(row.formUrl || ''),
      questionsJson: String(row.questionsJson || '[]'), createdAt: String(row.createdAt || '')
    });
  });

  // A submission is visible only when its parent assignment passed every
  // ownership and global-uniqueness check above.
  var assignmentSet = {};
  assignments.forEach(function(assignment) { assignmentSet[assignment.id] = assignment; });
  var submissionRows = sksReadSheetObjects_(submissionsSheet);
  var submissions = [];
  submissionLinks.forEach(function(link) {
    var submissionId = String(link.submissionId || '');
    var assignmentId = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    var studentUid = String(link.studentUid || '');
    if (!submissionId || !assignmentSet[assignmentId] || !classIds[classId]) return;
    if (String(assignmentSet[assignmentId].classId) !== classId) return;
    if (principal.role === 'student' && studentUid !== principal.uid) return;
    if (principal.role === 'teacher') {
      var enrolled = sksTenantRows_('StudentEnrollments').filter(function(row) {
        return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
          String(row.studentUid) === studentUid && sksTenantActive_(row.status);
      });
      if (enrolled.length !== 1) return;
    }
    var sameIdLinks = allSubmissionLinks.filter(function(other) { return String(other.submissionId) === submissionId; });
    var sameIdRows = submissionRows.filter(function(row) { return String(row.id) === submissionId; });
    if (sameIdLinks.length !== 1 || String(sameIdLinks[0].schoolId) !== principal.schoolId || sameIdRows.length !== 1 ||
        String(sameIdRows[0].assignmentId) !== assignmentId) return;
    var row = sameIdRows[0];
    submissions.push({
      id: submissionId, assignmentId: assignmentId, studentUid: studentUid,
      studentName: String(row.studentName || ''), classId: classId,
      answerText: String(row.answerText || ''), fileUrl: String(row.fileUrl || ''),
      fileName: String(row.fileName || ''), fileSize: Number(row.fileSize || 0),
      score: row.score === '' ? null : Number(row.score), feedback: String(row.feedback || ''),
      status: String(row.status || ''), submittedAt: String(row.submittedAt || ''),
      gradedAt: String(row.gradedAt || '')
    });
  });
  return { ok: true, data: { assignments: assignments, submissions: submissions, migrationReady: true } };
}


/**
 * Secure grade mutation for the legacy Submissions sheet.
 * This is an additive helper only: it is not routed from doPost and is not deployed.
 * It never trusts browser-supplied role, UID, class, student, or teacher identity.
 */
function sksUpdateTenantSubmissionGrade_(principal, input) {
  if (!principal || principal.role !== 'teacher' || !principal.uid || !principal.schoolId) {
    throw new Error('FORBIDDEN: Hanya guru dengan identitas tenant terverifikasi yang boleh mengubah nilai.');
  }
  var data = input && typeof input === 'object' ? input : {};
  var submissionId = String(data.submissionId || '').trim();
  var requestId = String(data.requestId || '').trim();
  var score = Number(data.score);
  var feedback = String(data.feedback || '').trim();
  if (!submissionId || submissionId.length > 160) throw new Error('BAD_REQUEST: Submission ID tidak valid.');
  if (!/^[A-Za-z0-9._:-]{8,128}$/.test(requestId)) throw new Error('BAD_REQUEST: Request ID idempotensi wajib valid.');
  if (!isFinite(score) || score < 0) throw new Error('BAD_REQUEST: Nilai harus berupa angka nol atau lebih.');
  if (feedback.length > 5000) throw new Error('BAD_REQUEST: Umpan balik terlalu panjang.');

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = sksGetConfiguredTenantSpreadsheet_();
    var required = ['AssignmentTenantLinks','SubmissionTenantLinks','Assignments','Submissions',
      'SchoolClasses','ClassAssignments','StudentEnrollments','SchoolMembers','GradeAudit','GradeMutationRequests'];
    var sheets = {};
    required.forEach(function(name) {
      sheets[name] = ss.getSheetByName(name);
      if (!sheets[name]) throw new Error('BACKEND_NOT_CONFIGURED: Data penilaian tenant belum disiapkan.');
    });

    var requests = sksReadSheetObjects_(sheets.GradeMutationRequests).filter(function(row) {
      return String(row.requestId) === requestId;
    });
    if (requests.length) {
      if (requests.length !== 1 || String(requests[0].schoolId) !== principal.schoolId ||
          String(requests[0].actorUid) !== principal.uid ||
          String(requests[0].submissionId) !== submissionId) {
        throw new Error('FORBIDDEN: Request ID sudah digunakan untuk operasi lain.');
      }
      if (String(requests[0].status) === 'COMMITTED') {
        return { ok: true, idempotent: true, submissionId: submissionId };
      }
      throw new Error('CONFLICT: Permintaan nilai sebelumnya belum selesai dan perlu verifikasi.');
    }

    var assignmentLinks = sksReadSheetObjects_(sheets.AssignmentTenantLinks).filter(function(row) {
      return String(row.assignmentId) === String(sksReadSheetObjects_(sheets.SubmissionTenantLinks).filter(function(link) {
        return String(link.submissionId) === submissionId && String(link.schoolId) === principal.schoolId &&
          sksTenantActive_(link.status);
      })[0] && sksReadSheetObjects_(sheets.SubmissionTenantLinks).filter(function(link) {
        return String(link.submissionId) === submissionId && String(link.schoolId) === principal.schoolId &&
          sksTenantActive_(link.status);
      })[0].assignmentId || '');
    });
    var submissionLinks = sksReadSheetObjects_(sheets.SubmissionTenantLinks).filter(function(row) {
      return String(row.submissionId) === submissionId && sksTenantActive_(row.status);
    });
    if (submissionLinks.length !== 1 || String(submissionLinks[0].schoolId) !== principal.schoolId) {
      throw new Error('FORBIDDEN: Submission tidak terpetakan secara unik ke sekolah ini.');
    }
    var link = submissionLinks[0];
    var assignmentId = String(link.assignmentId || '');
    var classId = String(link.classId || '');
    var studentUid = String(link.studentUid || '');
    if (!assignmentId || !classId || !studentUid) throw new Error('FORBIDDEN: Pemetaan submission tidak lengkap.');

    var allAssignmentLinks = sksReadSheetObjects_(sheets.AssignmentTenantLinks).filter(function(row) {
      return String(row.assignmentId) === assignmentId && sksTenantActive_(row.status);
    });
    if (allAssignmentLinks.length !== 1 || String(allAssignmentLinks[0].schoolId) !== principal.schoolId ||
        String(allAssignmentLinks[0].classId) !== classId || String(allAssignmentLinks[0].teacherUid) !== principal.uid) {
      throw new Error('FORBIDDEN: Tugas bukan milik guru pengampu pada kelas ini.');
    }
    var classes = sksTenantRows_('SchoolClasses').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId && sksTenantActive_(row.status);
    });
    var assignments = sksReadSheetObjects_(sheets.Assignments).filter(function(row) {
      return String(row.id) === assignmentId;
    });
    var submissions = sksReadSheetObjects_(sheets.Submissions).filter(function(row) {
      return String(row.id) === submissionId && String(row.assignmentId) === assignmentId;
    });
    var teacherAssignments = sksTenantRows_('ClassAssignments').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
        String(row.teacherUid) === principal.uid && sksTenantActive_(row.status);
    });
    var studentMemberships = sksTenantRows_('SchoolMembers').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.uid) === studentUid &&
        String(row.role).toLowerCase() === 'student' && sksTenantActive_(row.status);
    });
    var enrollments = sksTenantRows_('StudentEnrollments').filter(function(row) {
      return String(row.schoolId) === principal.schoolId && String(row.classId) === classId &&
        String(row.studentUid) === studentUid && sksTenantActive_(row.status);
    });
    if (classes.length !== 1 || assignments.length !== 1 || submissions.length !== 1 ||
        teacherAssignments.length !== 1 || studentMemberships.length !== 1 || enrollments.length !== 1) {
      throw new Error('FORBIDDEN: Kepemilikan tugas, guru, siswa, atau kelas tidak valid/ambigu.');
    }
    var maxScore = Number(assignments[0].maxScore || 100);
    if (!isFinite(maxScore) || maxScore <= 0 || score > maxScore) {
      throw new Error('BAD_REQUEST: Nilai melebihi batas maksimal tugas.');
    }

    var submissionSheet = sheets.Submissions;
    var headers = submissionSheet.getRange(1, 1, 1, submissionSheet.getLastColumn()).getValues()[0].map(String);
    var columns = {};
    ['score','feedback','status','gradedAt'].forEach(function(name) {
      var positions = [];
      headers.forEach(function(header, index) { if (header === name) positions.push(index + 1); });
      if (positions.length !== 1) throw new Error('BACKEND_NOT_CONFIGURED: Kolom penilaian legacy tidak sesuai.');
      columns[name] = positions[0];
    });
    var before = {
      score: submissions[0].score === '' ? null : Number(submissions[0].score),
      feedback: String(submissions[0].feedback || ''),
      status: String(submissions[0].status || ''),
      gradedAt: String(submissions[0].gradedAt || '')
    };
    var now = new Date().toISOString();
    var after = { score: score, feedback: feedback, status: 'GRADED', gradedAt: now };
    var requestSheet = sheets.GradeMutationRequests;
    requestSheet.appendRow([requestId, principal.schoolId, submissionId, principal.uid, 'PENDING',
      JSON.stringify(before), JSON.stringify(after), now, now]);
    var requestRow = requestSheet.getLastRow();

    submissionSheet.getRange(submissions[0]._rowIndex, columns.score).setValue(score);
    submissionSheet.getRange(submissions[0]._rowIndex, columns.feedback).setValue(feedback);
    submissionSheet.getRange(submissions[0]._rowIndex, columns.status).setValue('GRADED');
    submissionSheet.getRange(submissions[0]._rowIndex, columns.gradedAt).setValue(now);

    sksAppendGradeAudit_(principal, {
      classId: classId, studentUid: studentUid, submissionId: submissionId,
      action: 'GRADE_UPDATE', before: before, after: after
    });
    var requestHeaders = requestSheet.getRange(1, 1, 1, requestSheet.getLastColumn()).getValues()[0].map(String);
    var statusColumn = requestHeaders.indexOf('status') + 1;
    var updatedAtColumn = requestHeaders.indexOf('updatedAt') + 1;
    if (statusColumn < 1 || updatedAtColumn < 1) {
      throw new Error('BACKEND_NOT_CONFIGURED: Kolom idempotensi tidak sesuai.');
    }
    requestSheet.getRange(requestRow, statusColumn).setValue('COMMITTED');
    requestSheet.getRange(requestRow, updatedAtColumn).setValue(new Date().toISOString());
    return { ok: true, idempotent: false, submissionId: submissionId, score: score, gradedAt: now };
  } finally {
    lock.releaseLock();
  }
}
