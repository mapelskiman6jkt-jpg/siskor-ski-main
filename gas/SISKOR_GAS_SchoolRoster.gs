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
