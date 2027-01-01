/**
 * SISKOR-SKI — Firestore-backed tenant identity and class authorization.
 *
 * GAS COPY/STAGING ONLY. Add alongside SISKOR_GAS_FirestoreRest.gs.
 * This module is read-only and uses the Firestore schema already present in
 * the SISKOR Firestore Admin backend:
 *   schools/{schoolId}
 *   schoolMemberships/{uid}
 *   schools/{schoolId}/classes/{classId}
 *   schools/{schoolId}/classAssignments/{classId}_{teacherUid}
 *   schools/{schoolId}/students/{studentId}
 *
 * It is intentionally not wired to secure_v2 yet. Do not mix this context with
 * Sheets-backed task/submission/grade mutations until those resources are
 * migrated together and their ownership rules have been tested.
 */

function sksFirestoreResolveTenantPrincipal_(verifiedPrincipal, requestedSchoolId) {
  if (!verifiedPrincipal || !verifiedPrincipal.uid) {
    throw new Error('UNAUTHENTICATED: Identitas Firebase terverifikasi wajib ada.');
  }

  var uid = String(verifiedPrincipal.uid);
  var membership = sksFirestoreGetDocument_('schoolMemberships/' + uid);
  if (!membership) {
    throw new Error('FORBIDDEN: Keanggotaan sekolah aktif tidak ditemukan.');
  }

  var member = membership.fields || {};
  var schoolId = String(member.schoolId || '').trim();
  var role = String(member.role || '').trim().toLowerCase();
  var status = String(member.status || '').trim().toLowerCase();

  if (!/^[A-Za-z0-9_-]{2,100}$/.test(schoolId) ||
      status !== 'active' ||
      ['school_admin', 'teacher', 'student'].indexOf(role) < 0) {
    throw new Error('FORBIDDEN: Data keanggotaan sekolah tidak valid atau tidak aktif.');
  }

  var requested = String(requestedSchoolId || '').trim();
  if (requested && requested !== schoolId) {
    throw new Error('FORBIDDEN: Akun tidak terdaftar pada sekolah yang diminta.');
  }

  var schoolDoc = sksFirestoreGetDocument_('schools/' + schoolId);
  if (!schoolDoc || String((schoolDoc.fields || {}).status || '').toLowerCase() !== 'active') {
    throw new Error('FORBIDDEN: Sekolah tidak ditemukan atau tidak aktif.');
  }

  var studentId = String(member.studentId || '').trim();
  if (role === 'student' && !/^[a-f0-9]{40}$/i.test(studentId)) {
    throw new Error('FORBIDDEN: Ikatan identitas siswa belum valid.');
  }

  return {
    uid: uid,
    schoolId: schoolId,
    role: role,
    email: String(verifiedPrincipal.email || ''),
    studentId: role === 'student' ? studentId : ''
  };
}

function sksFirestoreRequireClassAccess_(principal, classId) {
  if (!principal || !principal.uid || !principal.schoolId ||
      ['school_admin', 'teacher', 'student'].indexOf(principal.role) < 0) {
    throw new Error('UNAUTHENTICATED: Konteks tenant Firestore tidak valid.');
  }

  var id = String(classId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(id)) {
    throw new Error('BAD_REQUEST: Class ID tidak valid.');
  }

  var classDoc = sksFirestoreGetDocument_(
    'schools/' + principal.schoolId + '/classes/' + id
  );
  if (!classDoc) throw new Error('NOT_FOUND: Kelas tidak ditemukan.');
  var klass = classDoc.fields || {};
  if (String(klass.schoolId || '') !== principal.schoolId ||
      String(klass.classId || classDoc.id) !== id ||
      String(klass.status || '').toLowerCase() !== 'active') {
    throw new Error('NOT_FOUND: Kelas tidak aktif atau tidak valid.');
  }

  if (principal.role === 'school_admin') return true;

  if (principal.role === 'teacher') {
    var assignmentId = id + '_' + principal.uid;
    var assignmentDoc = sksFirestoreGetDocument_(
      'schools/' + principal.schoolId + '/classAssignments/' + assignmentId
    );
    var assignment = assignmentDoc ? assignmentDoc.fields || {} : {};
    if (assignmentDoc &&
        String(assignment.schoolId || '') === principal.schoolId &&
        String(assignment.classId || '') === id &&
        String(assignment.teacherUid || '') === principal.uid &&
        String(assignment.role || '') === 'teacher' &&
        String(assignment.status || '').toLowerCase() === 'active') {
      return true;
    }
  }

  if (principal.role === 'student' && principal.studentId) {
    var studentDoc = sksFirestoreGetDocument_(
      'schools/' + principal.schoolId + '/students/' + principal.studentId
    );
    var student = studentDoc ? studentDoc.fields || {} : {};
    if (studentDoc &&
        String(student.uid || '') === principal.uid &&
        String(student.classId || '') === id &&
        String(student.status || '').toLowerCase() === 'active' &&
        String(student.activationStatus || '').toLowerCase() === 'activated') {
      return true;
    }
  }

  throw new Error('FORBIDDEN: Pengguna tidak memiliki akses ke kelas ini.');
}

/**
 * Read-only tenant bootstrap. This does not read task/submission data and must
 * not be treated as a replacement for the existing Sheets-backed task bridge.
 */
function sksFirestoreBuildTenantContext_(params) {
  var input = params && typeof params === 'object' ? params : {};
  var verified = requireFirebasePrincipal_(input);
  var principal = sksFirestoreResolveTenantPrincipal_(verified, input.schoolId);
  var classDocs = sksFirestoreQueryCollection_(
    'schools/' + principal.schoolId + '/classes',
    [{ field: 'status', op: 'EQUAL', value: 'active' }],
    1000
  );

  var allowedClassIds = {};
  if (principal.role === 'school_admin') {
    classDocs.forEach(function(doc) {
      var data = doc.fields || {};
      if (String(data.schoolId || '') === principal.schoolId &&
          String(data.status || '').toLowerCase() === 'active') {
        allowedClassIds[doc.id] = true;
      }
    });
  } else if (principal.role === 'teacher') {
    var assignments = sksFirestoreQueryCollection_(
      'schools/' + principal.schoolId + '/classAssignments',
      [
        { field: 'teacherUid', op: 'EQUAL', value: principal.uid },
        { field: 'status', op: 'EQUAL', value: 'active' }
      ],
      1000
    );
    assignments.forEach(function(doc) {
      var row = doc.fields || {};
      var classId = String(row.classId || '');
      if (String(row.schoolId || '') === principal.schoolId &&
          String(row.teacherUid || '') === principal.uid &&
          String(row.role || '') === 'teacher' &&
          classId && classDocs.some(function(item) { return item.id === classId; })) {
        allowedClassIds[classId] = true;
      }
    });
  } else if (principal.role === 'student') {
    var studentDoc = sksFirestoreGetDocument_(
      'schools/' + principal.schoolId + '/students/' + principal.studentId
    );
    var student = studentDoc ? studentDoc.fields || {} : {};
    if (studentDoc &&
        String(student.uid || '') === principal.uid &&
        String(student.status || '').toLowerCase() === 'active' &&
        String(student.activationStatus || '').toLowerCase() === 'activated') {
      allowedClassIds[String(student.classId || '')] = true;
    }
  }

  var classes = classDocs.filter(function(doc) {
    return !!allowedClassIds[doc.id];
  }).map(function(doc) {
    var row = doc.fields || {};
    return {
      classId: doc.id,
      name: String(row.className || doc.id)
    };
  });

  classes.sort(function(a, b) { return a.name.localeCompare(b.name); });
  var school = sksFirestoreGetDocument_('schools/' + principal.schoolId);
  return {
    ok: true,
    data: {
      school: {
        schoolId: principal.schoolId,
        name: String((school && school.fields && school.fields.name) || '')
      },
      principal: {
        uid: principal.uid,
        role: principal.role,
        email: principal.email
      },
      classes: classes,
      source: 'firestore_read_only'
    }
  };
}
