/**
 * SISKOR-SKI — GAS roster preview and review snapshot (staging).
 * Mirrors the server-side read-only preview contract. No canonical roster writes.
 */
function sksRosterCleanText_(v) { return typeof v === 'string' ? v.normalize('NFKC').trim() : ''; }
function sksRosterClassKey_(v) { return String(v || '').normalize('NFKC').trim().replace(/\\s+/g, ' ').toLocaleLowerCase('id-ID'); }
function sksRosterNis_(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  var s = String(v).normalize('NFKC').trim().replace(/\\s+/g, '').toUpperCase();
  return s || null;
}
function sksRosterPreview_(input) {
  var errors = [];
  if (!Array.isArray(input) || !input.length || input.length > 100) {
    return { ok:false, mode:'read_only_preview', canWriteFirestore:false, canIssueActivationCodes:false,
      requiresSchoolAdminApproval:true, classes:[], errors:[!Array.isArray(input) ? 'Data roster harus berupa daftar kelas.' : 'Roster harus berisi 1 sampai 100 kelas.'],
      summary:{classCount:0,studentCount:0,invalidClassCount:0,invalidStudentCount:0,duplicateNisCount:0,duplicateStudentNumberCount:0} };
  }
  var seenClasses = {}, studentCount=0, invalidClassCount=0, invalidStudentCount=0, duplicateNisCount=0, duplicateStudentNumberCount=0;
  var classes = input.map(function(raw, sourceIndex) {
    var classIssues=[];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      invalidClassCount++;
      return {sourceIndex:sourceIndex,className:'',normalizedClassKey:'',status:'invalid',students:[],issues:['Struktur data kelas tidak valid.']};
    }
    var className=sksRosterCleanText_(raw.className), key=sksRosterClassKey_(className);
    if (!className) classIssues.push('Nama kelas wajib diisi.');
    if (!Array.isArray(raw.students)) classIssues.push('Daftar siswa tidak valid.');
    if (key && Object.prototype.hasOwnProperty.call(seenClasses,key)) classIssues.push('Nama kelas duplikat dengan entri kelas ke-'+(seenClasses[key]+1)+'.');
    else if (key) seenClasses[key]=sourceIndex;
    var students=(Array.isArray(raw.students)?raw.students:[]).map(function(s,rowIndex) {
      var issues=[];
      if (!s || typeof s !== 'object' || Array.isArray(s)) return {rowIndex:rowIndex,no:0,name:'',nis:null,normalizedNis:null,status:'invalid',issues:['Struktur baris siswa tidak valid.']};
      var no=s.no, name=sksRosterCleanText_(s.name), nis=typeof s.nis==='string'?s.nis:null, normalizedNis=sksRosterNis_(s.nis);
      if (typeof no!=='number' || !Number.isSafeInteger(no) || no<=0) issues.push('Nomor urut siswa harus berupa bilangan bulat positif.');
      if (!name) issues.push('Nama siswa wajib diisi.');
      if (s.nis!==undefined && s.nis!==null && typeof s.nis!=='string' && typeof s.nis!=='number') issues.push('Format NIS tidak valid.');
      return {rowIndex:rowIndex,no:typeof no==='number'&&Number.isSafeInteger(no)&&no>0?no:0,name:name,nis:nis,normalizedNis:normalizedNis,status:issues.length?'invalid':'candidate',issues:issues};
    });
    var numbers={}, nises={};
    students.forEach(function(s) {
      if (s.no>0) (numbers[s.no]||(numbers[s.no]=[])).push(s.rowIndex);
      if (s.normalizedNis) (nises[s.normalizedNis]||(nises[s.normalizedNis]=[])).push(s.rowIndex);
    });
    Object.keys(numbers).forEach(function(k) { var ix=numbers[k]; if(ix.length>1){duplicateStudentNumberCount++;ix.forEach(function(i){students[i].issues.push('Nomor urut siswa duplikat dalam kelas.');if(students[i].status!=='invalid')students[i].status='needs_review';});}});
    Object.keys(nises).forEach(function(k) { var ix=nises[k]; if(ix.length>1){duplicateNisCount++;ix.forEach(function(i){students[i].issues.push('NIS duplikat dalam kelas; identitas wajib diverifikasi manual.');if(students[i].status!=='invalid')students[i].status='needs_review';});}});
    studentCount+=students.length;
    invalidStudentCount+=students.filter(function(s){return s.status==='invalid';}).length;
    var hasReview=students.some(function(s){return s.status!=='candidate';}), hasInvalid=students.some(function(s){return s.status==='invalid';});
    var status=classIssues.length||hasInvalid?'invalid':hasReview?'needs_review':'ready_for_admin_review';
    if(status==='invalid') invalidClassCount++;
    return {sourceIndex:sourceIndex,className:className,normalizedClassKey:key,status:status,students:students,issues:classIssues};
  });
  var cross={};
  classes.forEach(function(c,ci){c.students.forEach(function(s){if(s.normalizedNis)(cross[s.normalizedNis]||(cross[s.normalizedNis]=[])).push({ci:ci,ri:s.rowIndex});});});
  Object.keys(cross).forEach(function(k){var entries=cross[k], seen={};entries.forEach(function(e){seen[e.ci]=true;});if(entries.length>1&&Object.keys(seen).length>1){duplicateNisCount++;entries.forEach(function(e){var c=classes[e.ci],s=c.students[e.ri],msg='NIS duplikat lintas kelas; identitas wajib diverifikasi manual.';if(s.issues.indexOf(msg)<0)s.issues.push(msg);if(s.status==='candidate')s.status='needs_review';if(c.status==='ready_for_admin_review')c.status='needs_review';});}});
  return {ok:invalidClassCount===0&&invalidStudentCount===0,mode:'read_only_preview',canWriteFirestore:false,canIssueActivationCodes:false,
    requiresSchoolAdminApproval:true,classes:classes,errors:errors,summary:{classCount:classes.length,studentCount:studentCount,invalidClassCount:invalidClassCount,invalidStudentCount:invalidStudentCount,duplicateNisCount:duplicateNisCount,duplicateStudentNumberCount:duplicateStudentNumberCount}};
}
function sksRosterAdmin_(input) { return sksTenantRequireAdmin_(input || {}); }
function sksRosterIso_(v) { if(!v)return null;var d=new Date(v);return isNaN(d.getTime())?null:d.toISOString(); }
function sksRosterPreviewAction_(input) {
  sksRosterAdmin_(input);
  return {ok:true,data:sksRosterPreview_(input.rosters)};
}
function sksRosterCreateImport_(input) {
  var admin=sksRosterAdmin_(input), key=String(input.idempotencyKey||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) throw new Error('BAD_REQUEST: Kunci permintaan impor tidak valid.');
  var preview=sksRosterPreview_(input.rosters), serialized=JSON.stringify(preview);
  if(!preview.classes.length || preview.errors.length || preview.summary.invalidClassCount || preview.summary.invalidStudentCount) {
    // Preserve reviewable duplicate flags; structurally invalid data is rejected.
    if(preview.summary.invalidClassCount || preview.summary.invalidStudentCount) throw new Error('BAD_REQUEST: Perbaiki struktur kelas dan siswa yang tidak valid sebelum menyimpan.');
  }
  if(Utilities.newBlob(serialized).getBytes().length>700*1024) throw new Error('BAD_REQUEST: Hasil pratinjau terlalu besar. Pecah roster menjadi beberapa paket.');
  var id=sksTenantSha256_(key), path='schools/'+admin.schoolId+'/rosterImports/'+id, payloadHash=sksTenantSha256_(serialized), now=sksTenantNow_();
  var tx=sksFirestoreBeginTransaction_();
  try {
    var old=sksFirestoreGetDocumentInTransaction_(tx,path);
    if(old) {
      var v=old.fields||{};
      if(String(v.sourcePayloadHash||v.payloadHash||'')!==payloadHash || String(v.createdByUid||'')!==admin.uid) throw new Error('CONFLICT: Kunci permintaan sudah digunakan untuk data impor berbeda.');
      sksFirestoreRollbackTransaction_(tx);
      return {ok:true,data:{importId:id,status:v.status||'pending_review',alreadyCreated:true,createdAt:sksRosterIso_(v.createdAt),summary:v.summary||preview.summary}};
    }
    sksFirestoreCommitTransaction_(tx,[
      {type:'create',path:path,data:{schoolId:admin.schoolId,status:'pending_review',createdByUid:admin.uid,createdAt:now,updatedAt:now,
        idempotencyKeyHash:sksTenantSha256_(key),payloadHash:payloadHash,sourcePayloadHash:payloadHash,preview:preview,summary:preview.summary,
        rowCount:preview.summary.studentCount,classCount:preview.summary.classCount,approval:null,rejection:null,schemaVersion:1}}
    ]);
    return {ok:true,data:{importId:id,status:'pending_review',alreadyCreated:false,createdAt:now.toISOString(),summary:preview.summary}};
  } catch(err) { if(tx.state==='ACTIVE')sksFirestoreRollbackTransaction_(tx);throw err; }
}
function sksRosterListImports_(input) {
  var admin=sksRosterAdmin_(input);
  var docs=sksFirestoreQueryCollection_('schools/'+admin.schoolId+'/rosterImports',[],100);
  var rows=docs.map(function(doc){var v=doc.fields||{};return {importId:doc.id,status:v.status,createdAt:sksRosterIso_(v.createdAt),createdByUid:v.createdByUid,classCount:v.classCount||0,rowCount:v.rowCount||0,summary:v.summary||null};})
    .filter(function(v){return ['pending_review','approved','published','rejected'].indexOf(v.status)>=0;});
  rows.sort(function(a,b){return String(b.createdAt||'').localeCompare(String(a.createdAt||''));});
  return {ok:true,data:rows.slice(0,50)};
}
function sksRosterImportId_(id) { if(!/^[a-f0-9]{64}$/i.test(String(id||''))) throw new Error('NOT_FOUND: Paket impor tidak ditemukan.');return String(id); }
function sksRosterGetImport_(input) {
  var admin=sksRosterAdmin_(input), id=sksRosterImportId_(input.importId);
  var doc=sksFirestoreGetDocument_('schools/'+admin.schoolId+'/rosterImports/'+id);
  if(!doc) throw new Error('NOT_FOUND: Paket impor tidak ditemukan pada sekolah ini.');
  var v=doc.fields||{}, history=sksFirestoreQueryCollection_('schools/'+admin.schoolId+'/rosterImports/'+id+'/correctionHistory',[],100);
  var correctionHistory=history.map(function(h){var x=h.fields||{};return {revision:x.revision,correctedByUid:x.correctedByUid,correctedAt:sksRosterIso_(x.correctedAt),payloadHash:x.payloadHash,kind:x.kind};})
    .filter(function(x){return x.kind==='corrected_preview';}).sort(function(a,b){return Number(a.revision)-Number(b.revision);});
  return {ok:true,data:{importId:id,status:v.status,createdAt:sksRosterIso_(v.createdAt),createdByUid:v.createdByUid,summary:v.summary,preview:v.preview,
    correctionRevision:Number.isSafeInteger(v.correctionRevision)?v.correctionRevision:0,sourcePreviewAvailable:true,correctionHistory:correctionHistory,
    approval:v.approval||null,rejection:v.rejection||null,published:v.published||null}};
}

function sksRosterCorrectImport_(input) {
  var admin=sksRosterAdmin_(input), id=sksRosterImportId_(input.importId);
  var expected=Number(input.expectedRevision);
  if(!Number.isSafeInteger(expected)||expected<0) throw new Error('BAD_REQUEST: Nomor revisi koreksi tidak valid.');
  if(!Array.isArray(input.rosters)||input.rosters.length<1||input.rosters.length>100) throw new Error('BAD_REQUEST: Data koreksi harus berisi 1 sampai 100 kelas.');
  var preview=sksRosterPreview_(input.rosters);
  if(preview.errors.length) throw new Error('BAD_REQUEST: '+preview.errors.join(' '));
  var serialized=JSON.stringify(preview);
  if(Utilities.newBlob(serialized).getBytes().length>700*1024) throw new Error('BAD_REQUEST: Hasil koreksi terlalu besar. Pecah roster menjadi beberapa paket.');
  var base='schools/'+admin.schoolId+'/rosterImports/'+id;
  var history=base+'/correctionHistory', now=sksTenantNow_(), hash=sksTenantSha256_(serialized);
  var tx=sksFirestoreBeginTransaction_();
  try {
    var doc=sksFirestoreGetDocumentInTransaction_(tx,base);
    if(!doc) throw new Error('NOT_FOUND: Paket impor tidak ditemukan pada sekolah ini.');
    var v=doc.fields||{};
    if(v.status!=='pending_review') throw new Error('CONFLICT: Koreksi hanya dapat dilakukan selama paket masih menunggu pemeriksaan.');
    var current=Number.isSafeInteger(v.correctionRevision)?v.correctionRevision:0;
    if(expected!==current) throw new Error('CONFLICT: Paket telah dikoreksi pemeriksa lain. Muat ulang data terbaru.');
    var revision=current+1, sourcePath=history+'/source';
    var source=sksFirestoreGetDocumentInTransaction_(tx,sourcePath);
    var revisionPath=history+'/revision_'+String(revision).padStart(6,'0');
    var writes=[];
    if(!source) writes.push({type:'create',path:sourcePath,data:{kind:'original_source_preview',preview:v.preview,payloadHash:v.payloadHash||null,capturedAt:now}});
    writes.push({type:'create',path:revisionPath,data:{kind:'corrected_preview',revision:revision,preview:preview,summary:preview.summary,payloadHash:hash,correctedByUid:admin.uid,correctedAt:now}});
    writes.push({type:'patch',path:base,data:{preview:preview,summary:preview.summary,payloadHash:hash,rowCount:preview.summary.studentCount,classCount:preview.summary.classCount,correctionRevision:revision,lastCorrection:{correctedByUid:admin.uid,correctedAt:now},updatedAt:now}});
    writes.push({type:'create',path:'schools/'+admin.schoolId+'/auditLogs/'+Utilities.getUuid(),data:{eventType:'school_roster_import_corrected',actorUid:admin.uid,targetImportId:id,correctionRevision:revision,beforePayloadHash:v.payloadHash||null,afterPayloadHash:hash,createdAt:now,effect:'review_snapshot_only_no_canonical_roster_write'}});
    sksFirestoreCommitTransaction_(tx,writes);
    return {ok:true,data:{importId:id,status:'pending_review',correctionRevision:revision,summary:preview.summary}};
  } catch(err) { if(tx.state==='ACTIVE')sksFirestoreRollbackTransaction_(tx);throw err; }
}
function sksRosterPreviewApprovable_(preview) {
  if(!preview||preview.mode!=='read_only_preview'||preview.ok!==true||!Array.isArray(preview.errors)||preview.errors.length||!Array.isArray(preview.classes)||!preview.classes.length||!preview.summary) return false;
  var s=preview.summary;
  if(s.invalidClassCount!==0||s.invalidStudentCount!==0||s.duplicateNisCount!==0||s.duplicateStudentNumberCount!==0) return false;
  return preview.classes.every(function(cls){return !!cls&&cls.status==='ready_for_admin_review'&&Array.isArray(cls.issues)&&cls.issues.length===0&&Array.isArray(cls.students)&&cls.students.every(function(student){return !!student&&student.status==='candidate'&&Array.isArray(student.issues)&&student.issues.length===0;});});
}
function sksRosterDecideImport_(input) {
  var admin=sksRosterAdmin_(input), id=sksRosterImportId_(input.importId);
  var decision=String(input.decision||'');
  if(decision!=='approved'&&decision!=='rejected') throw new Error('BAD_REQUEST: Keputusan pemeriksaan tidak valid.');
  var reason=String(input.reason||'').normalize('NFKC').trim().slice(0,500);
  if(decision==='rejected'&&reason.length<5) throw new Error('BAD_REQUEST: Alasan penolakan wajib diisi minimal 5 karakter.');
  var base='schools/'+admin.schoolId+'/rosterImports/'+id, now=sksTenantNow_();
  var tx=sksFirestoreBeginTransaction_();
  try {
    var doc=sksFirestoreGetDocumentInTransaction_(tx,base);
    if(!doc) throw new Error('NOT_FOUND: Paket impor tidak ditemukan pada sekolah ini.');
    var v=doc.fields||{};
    if(v.status!=='pending_review') throw new Error('CONFLICT: Paket ini sudah diproses; keputusan tidak dapat diubah.');
    if(decision==='approved'&&!sksRosterPreviewApprovable_(v.preview)) throw new Error('CONFLICT: Roster masih memiliki data tidak valid atau perlu verifikasi manual.');
    var data=decision==='approved'
      ? {status:'approved',approval:{approvedByUid:admin.uid,approvedAt:now},rejection:null,updatedAt:now}
      : {status:'rejected',rejection:{rejectedByUid:admin.uid,rejectedAt:now,reason:reason},approval:null,updatedAt:now};
    sksFirestoreCommitTransaction_(tx,[
      {type:'patch',path:base,data:data},
      {type:'create',path:'schools/'+admin.schoolId+'/auditLogs/'+Utilities.getUuid(),data:{eventType:decision==='approved'?'school_roster_import_approved':'school_roster_import_rejected',actorUid:admin.uid,targetImportId:id,reason:decision==='rejected'?reason:null,createdAt:now,effect:'review_status_only_no_canonical_roster_write'}}
    ]);
    return {ok:true,data:{importId:id,status:decision,decidedAt:now.toISOString()}};
  } catch(err) { if(tx.state==='ACTIVE')sksFirestoreRollbackTransaction_(tx);throw err; }
}


/** First publication only. Canonical records and the one-time guard are committed atomically. */
function sksRosterHmac_(value, secret) {
  var bytes=Utilities.computeHmacSha256Signature(String(value),secret,Utilities.Charset.UTF_8);
  return bytes.map(function(b){var n=(b+256)%256;return ('0'+n.toString(16)).slice(-2);}).join('');
}
function sksRosterPublishImport_(input) {
  var admin=sksRosterAdmin_(input), id=sksRosterImportId_(input.importId);
  var pepper=String(PropertiesService.getScriptProperties().getProperty('SISKOR_STUDENT_IDENTITY_PEPPER')||'');
  if(pepper.length<32) throw new Error('BACKEND_NOT_CONFIGURED: Secret identitas siswa belum tersedia pada properti GAS staging. Publikasi ditahan; jangan membuat secret otomatis.');
  var base='schools/'+admin.schoolId, importPath=base+'/rosterImports/'+id;
  var classesPath=base+'/classes', studentsPath=base+'/students';
  var guardPath=base+'/rosterPublicationGuards/initial';
  var tx=sksFirestoreBeginTransaction_();
  try {
    var school=sksFirestoreGetDocumentInTransaction_(tx,base);
    var imp=sksFirestoreGetDocumentInTransaction_(tx,importPath);
    var guard=sksFirestoreGetDocumentInTransaction_(tx,guardPath);
    var v=sksTenantDocFields_(imp), schoolFields=sksTenantDocFields_(school);
    if(!school||schoolFields.status!=='active') throw new Error('FORBIDDEN: Sekolah tidak aktif.');
    if(!imp) throw new Error('NOT_FOUND: Paket impor tidak ditemukan pada sekolah ini.');
    if(v.status==='published'&&v.published&&v.published.importId===id) {
      sksFirestoreRollbackTransaction_(tx);
      return {ok:true,data:{importId:id,status:'published',alreadyPublished:true,classCount:Number(v.published.classCount||0),studentCount:Number(v.published.studentCount||0)}};
    }
    if(v.status!=='approved') throw new Error('CONFLICT: Roster harus disetujui sebelum diterbitkan.');
    if(guard) throw new Error('CONFLICT: Publikasi awal roster sekolah sudah pernah dilakukan.');
    var existingClasses=sksFirestoreQueryCollectionInTransaction_(tx,classesPath,[],1);
    var existingStudents=sksFirestoreQueryCollectionInTransaction_(tx,studentsPath,[],1);
    if(existingClasses.length||existingStudents.length) throw new Error('CONFLICT: Sekolah sudah memiliki roster kanonis. Impor baru memerlukan rekonsiliasi khusus.');
    var preview=v.preview;
    if(!sksRosterPreviewApprovable_(preview)) throw new Error('CONFLICT: Roster tidak lagi memenuhi syarat publikasi.');
    var classes=preview.classes, studentCount=classes.reduce(function(n,cls){return n+cls.students.length;},0);
    var recordCount=classes.length+studentCount;
    if(!recordCount||recordCount>350) throw new Error('PAYLOAD_TOO_LARGE: Publikasi awal dibatasi maksimal 350 data kelas dan siswa.');
    var classIds={},studentIds={},writes=[{type:'create',path:guardPath,data:{importId:id,publishedByUid:admin.uid,createdAt:sksTenantNow_(),classCount:classes.length,studentCount:studentCount}}];
    classes.forEach(function(cls){
      var classId=sksTenantSha256_(cls.normalizedClassKey).slice(0,40);
      if(classIds[classId]) throw new Error('CONFLICT: Kelas duplikat terdeteksi saat publikasi.');
      classIds[classId]=true;
      writes.push({type:'create',path:classesPath+'/'+classId,data:{schoolId:admin.schoolId,classId:classId,className:cls.className,normalizedClassKey:cls.normalizedClassKey,status:'active',sourceImportId:id,sourceIndex:cls.sourceIndex,createdAt:sksTenantNow_(),createdByUid:admin.uid,schemaVersion:1}});
      cls.students.forEach(function(student){
        var identityKey=student.normalizedNis?'nis:'+sksRosterHmac_(student.normalizedNis,pepper):'row:'+id+':'+classId+':'+student.rowIndex;
        var studentId=sksTenantSha256_(identityKey).slice(0,40);
        if(studentIds[studentId]) throw new Error('CONFLICT: Identitas siswa duplikat terdeteksi saat publikasi.');
        studentIds[studentId]=true;
        writes.push({type:'create',path:studentsPath+'/'+studentId,data:{schoolId:admin.schoolId,studentId:studentId,classId:classId,className:cls.className,rosterNumber:student.no,displayName:student.name,nisHash:student.normalizedNis?sksRosterHmac_(student.normalizedNis,pepper):null,identityStatus:student.normalizedNis?'roster_candidate_unverified':'manual_identity_verification_required',activationStatus:'not_activated',status:'active',sourceImportId:id,sourceClassIndex:cls.sourceIndex,sourceRowIndex:student.rowIndex,createdAt:sksTenantNow_(),createdByUid:admin.uid,schemaVersion:1}});
      });
    });
    var now=sksTenantNow_();
    writes.push({type:'patch',path:importPath,data:{status:'published',published:{importId:id,publishedByUid:admin.uid,publishedAt:now,classCount:classes.length,studentCount:studentCount},updatedAt:now}});
    writes.push({type:'create',path:sksTenantAuditPath_(admin.schoolId,sksTenantNewId_()),data:{eventType:'school_roster_published',actorUid:admin.uid,targetImportId:id,classCount:classes.length,studentCount:studentCount,createdAt:now,effect:'created_initial_canonical_roster_no_activation_codes_or_uid_bindings'}});
    sksFirestoreCommitTransaction_(tx,writes);
    return {ok:true,data:{importId:id,status:'published',alreadyPublished:false,classCount:classes.length,studentCount:studentCount}};
  } catch(err) { if(tx.state==='ACTIVE')sksFirestoreRollbackTransaction_(tx);throw err; }
}


/** School-scoped activation candidates; never exposes NIS, hashes, or UID. */
function sksRosterActivationCandidates_(input) {
  var admin=sksRosterAdmin_(input);
  var docs=sksFirestoreQueryCollection_('schools/'+admin.schoolId+'/students',[],1000);
  var rows=docs.map(function(doc){
    var v=sksTenantDocFields_(doc);
    return {studentId:doc.id,displayName:String(v.displayName||''),className:String(v.className||''),activationStatus:String(v.activationStatus||''),identityStatus:String(v.identityStatus||'')};
  }).filter(function(v){return v.activationStatus!=='activated';});
  rows.sort(function(a,b){return (a.className+' '+a.displayName).localeCompare(b.className+' '+b.displayName,'id');});
  return {ok:true,data:rows.slice(0,500)};
}
