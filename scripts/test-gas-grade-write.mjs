import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const tenantSource=fs.readFileSync(new URL('../gas/Tenant.gs',import.meta.url),'utf8');
const bridgeSource=fs.readFileSync(new URL('../gas/LegacyIdentityBridge.gs',import.meta.url),'utf8');

const schemas={
 AssignmentTenantLinks:['schoolId','assignmentId','classId','teacherUid','status'],
 SubmissionTenantLinks:['schoolId','submissionId','assignmentId','classId','studentUid','status'],
 Assignments:['id','title','type','className','subject','teacherUsername','dueDate','maxScore','rubric','formId','formUrl','editUrl','questionsJson','createdAt'],
 Submissions:['id','assignmentId','studentUsername','studentName','className','answerText','fileUrl','fileId','fileName','fileSize','score','feedback','status','submittedAt','gradedAt','cleanedUp'],
 Schools:['schoolId','name','status','createdAt'],
 SchoolMembers:['schoolId','uid','role','status','email','createdAt'],
 SchoolClasses:['schoolId','classId','name','status','createdAt'],
 ClassAssignments:['schoolId','classId','teacherUid','status','createdAt'],
 StudentEnrollments:['schoolId','classId','studentUid','status','effectiveFrom','effectiveTo','createdAt'],
 GradeAudit:['eventId','schoolId','classId','studentUid','submissionId','actorUid','action','beforeJson','afterJson','createdAt'],
 GradeMutationRequests:['requestId','schoolId','submissionId','actorUid','status','beforeJson','afterJson','createdAt','updatedAt']
};
function makeSheet(name,records=[]){
 const columns=schemas[name];
 const rows=[columns,...records.map(r=>columns.map(k=>r[k]??''))];
 return {
  getLastRow:()=>rows.length,
  getLastColumn:()=>columns.length,
  getRange:(r,c,nr=1,nc=1)=>({
   getValues:()=>rows.slice(r-1,r-1+nr).map(row=>row.slice(c-1,c-1+nc)),
   setValue:value=>{while(rows.length<r)rows.push(Array(columns.length).fill(''));rows[r-1][c-1]=value;}
  }),
  appendRow:row=>rows.push(row.slice()),
  _rows:rows
 };
}
const teacher='teacher-uid',student='student-uid';
function harness(overrides={}){
 const records={
  AssignmentTenantLinks:[{schoolId:'school-a',assignmentId:'A1',classId:'X-A',teacherUid:teacher,status:'ACTIVE'}],
  SubmissionTenantLinks:[{schoolId:'school-a',submissionId:'S1',assignmentId:'A1',classId:'X-A',studentUid:student,status:'ACTIVE'}],
  Assignments:[{id:'A1',title:'Tugas SKI',maxScore:100}],
  Submissions:[{id:'S1',assignmentId:'A1',score:70,feedback:'Awal',status:'SUBMITTED',gradedAt:''}],
  Schools:[{schoolId:'school-a',name:'Sekolah A',status:'ACTIVE'}],
  SchoolMembers:[{schoolId:'school-a',uid:student,role:'student',status:'ACTIVE'}],
  SchoolClasses:[{schoolId:'school-a',classId:'X-A',name:'Kelas X-A',status:'ACTIVE'}],
  ClassAssignments:[{schoolId:'school-a',classId:'X-A',teacherUid:teacher,status:'ACTIVE'}],
  StudentEnrollments:[{schoolId:'school-a',classId:'X-A',studentUid:student,status:'ACTIVE'}],
  GradeAudit:[],GradeMutationRequests:[],
  ...overrides
 };
 const sheets={};
 Object.keys(schemas).forEach(name=>{sheets[name]=makeSheet(name,records[name]||[]);});
 const ss={getSheetByName:name=>sheets[name]||null};
 const context={
  String,Array,Error,JSON,Date,isFinite,Number,
  Utilities:{getUuid:()=> 'audit-uuid'},
  LockService:{getScriptLock:()=>({waitLock:()=>{},releaseLock:()=>{}})},
  sksGetConfiguredTenantSpreadsheet_:()=>ss
 };
 vm.createContext(context);
 vm.runInContext(tenantSource,context);
 vm.runInContext(bridgeSource,context);
 context.sksGetConfiguredTenantSpreadsheet_=()=>ss;
 return {context,sheets};
}
const validPrincipal={uid:teacher,schoolId:'school-a',role:'teacher'};
const validInput={submissionId:'S1',requestId:'req-00000001',score:88,feedback:'Baik dan sesuai rubrik.'};

test('teacher can update only an owned submission and records before/after audit',()=>{
 const {context,sheets}=harness();
 const result=context.sksUpdateTenantSubmissionGrade_(validPrincipal,validInput);
 assert.equal(result.ok,true);
 assert.equal(result.score,88);
 const headers=schemas.Submissions;
 const row=sheets.Submissions._rows[1];
 assert.equal(row[headers.indexOf('score')],88);
 assert.equal(row[headers.indexOf('feedback')],'Baik dan sesuai rubrik.');
 assert.equal(row[headers.indexOf('status')],'GRADED');
 assert.equal(sheets.GradeAudit._rows.length,2);
 const audit=sheets.GradeAudit._rows[1];
 assert.match(audit[7],/70/);
 assert.match(audit[8],/88/);
 assert.equal(sheets.GradeMutationRequests._rows[1][4],'COMMITTED');
});

test('same idempotency key and same payload does not write a second grade or audit',()=>{
 const {context,sheets}=harness();
 context.sksUpdateTenantSubmissionGrade_(validPrincipal,validInput);
 const again=context.sksUpdateTenantSubmissionGrade_(validPrincipal,validInput);
 assert.equal(again.idempotent,true);
 assert.equal(sheets.GradeAudit._rows.length,2);
 assert.equal(sheets.GradeMutationRequests._rows.length,2);
});

test('rejects a reused idempotency key with a different score or feedback',()=>{
 const {context}=harness();
 context.sksUpdateTenantSubmissionGrade_(validPrincipal,validInput);
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_(validPrincipal,{...validInput,score:90}),/isi penilaian berbeda/i);
});

test('school admin and non-assigned teacher cannot change a grade',()=>{
 const {context}=harness();
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_({uid:'admin',schoolId:'school-a',role:'school_admin'},validInput),/Hanya guru/i);
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_({uid:'other-teacher',schoolId:'school-a',role:'teacher'},validInput),/FORBIDDEN/i);
});

test('rejects a submission mapped to another school or duplicated across schools',()=>{
 const {context}=harness({
  SubmissionTenantLinks:[
   {schoolId:'school-a',submissionId:'S1',assignmentId:'A1',classId:'X-A',studentUid:student,status:'ACTIVE'},
   {schoolId:'school-b',submissionId:'S1',assignmentId:'A1',classId:'X-B',studentUid:'other-student',status:'ACTIVE'}
  ]
 });
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_(validPrincipal,validInput),/terpetakan secara unik/i);
});

test('rejects score above assignment maximum and missing idempotency key',()=>{
 const {context}=harness();
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_(validPrincipal,{...validInput,score:101}),/maksimal/i);
 assert.throws(()=>context.sksUpdateTenantSubmissionGrade_(validPrincipal,{...validInput,requestId:''}),/idempotensi/i);
});


test('secure grade_update route derives principal from verified token and ignores client identity fields',()=>{
 const {context}=harness();
 let receivedPrincipal=null, receivedInput=null;
 context.sksRequireTenantContext_=params=>{
  assert.equal(params.schoolId,'school-a');
  return validPrincipal;
 };
 context.sksUpdateTenantSubmissionGrade_=(principal,input)=>{
  receivedPrincipal=principal;
  receivedInput=input;
  return {ok:true,score:88};
 };
 const result=context.sksHandleSecureAction_({
  action:'grade_update',schoolId:'school-a',idToken:'verified-token',
  uid:'attacker-uid',role:'school_admin',submissionId:'S1',requestId:'req-route-0001',score:88
 });
 assert.equal(result.ok,true);
 assert.equal(result.data.score,88);
 assert.equal(receivedPrincipal,validPrincipal);
 assert.equal(receivedInput.uid,'attacker-uid');
 assert.equal(receivedInput.role,'school_admin');
});

test('secure grade_update route rejects a school admin even if the browser claims teacher role',()=>{
 const {context}=harness();
 context.sksRequireTenantContext_=()=>({uid:'admin-uid',schoolId:'school-a',role:'school_admin'});
 const result=context.sksHandleSecureAction_({
  action:'grade_update',schoolId:'school-a',idToken:'verified-token',
  uid:'teacher-uid',role:'teacher',submissionId:'S1',requestId:'req-route-0002',score:88
 });
 assert.equal(result.ok,false);
 assert.equal(result.error.code,'FORBIDDEN');
});

test('secure grade_update is POST-only and unmigrated legacy actions remain denied',()=>{
 const {context}=harness();
 const getResult=context.sksHandleSecureEvent_({httpMethod:'GET',parameter:{action:'grade_update'}});
 assert.equal(getResult.ok,false);
 assert.equal(getResult.error.code,'METHOD_NOT_ALLOWED');
 const legacyResult=context.sksHandleSecureAction_({action:'publish_grade'});
 assert.equal(legacyResult.ok,false);
 assert.equal(legacyResult.error.code,'ACTION_NOT_MIGRATED');
});


test('secure tenant tasks/submissions route resolves principal server-side',()=>{
 const {context}=harness();
 let captured=null;
 context.sksRequireTenantContext_=()=>validPrincipal;
 context.sksListTenantTasksAndSubmissions_=principal=>{
  captured=principal;
  return {ok:true,data:{assignments:[],submissions:[],migrationReady:false}};
 };
 const result=context.sksHandleSecureAction_({
  action:'tenant_tasks_submissions',schoolId:'school-a',idToken:'verified-token',
  uid:'other-user',role:'school_admin'
 });
 assert.equal(result.ok,true);
 assert.equal(result.data.migrationReady,false);
 assert.equal(captured,validPrincipal);
});

test('secure_v2 envelope dispatches allowlisted action and rejects authenticated GET',()=>{
 const {context}=harness();
 const result=context.sksHandleSecureEvent_({
  httpMethod:'POST',
  postData:{contents:JSON.stringify({action:'secure_v2',secureAction:'tenant_context',schoolId:'school-a',idToken:'verified-token'})}
 });
 // Token validation is intentionally not stubbed here, so the route must reject
 // the missing test auth service rather than falling through to the legacy router.
 assert.equal(result.ok,false);
 assert.ok(result.error.code==='BACKEND_NOT_CONFIGURED' || result.error.code==='UNAUTHENTICATED' || result.error.code==='REQUEST_REJECTED');
 const getResult=context.sksHandleSecureEvent_({
  httpMethod:'GET',parameter:{action:'secure_v2',secureAction:'grade_update'}
 });
 assert.equal(getResult.ok,false);
 assert.equal(getResult.error.code,'METHOD_NOT_ALLOWED');
});
