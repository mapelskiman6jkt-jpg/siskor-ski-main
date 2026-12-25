import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../gas/LegacyIdentityBridge.gs', import.meta.url), 'utf8');
const headers = {
  LegacyIdentityLinks:['schoolId','uid','legacyUserId','status','createdAt','createdBy'],
  Users:['id','username','password','role','name','nisn','className','subjects','mustChangePass','createdAt'],
  SchoolMembers:['schoolId','uid','role','status'],
  SchoolClasses:['schoolId','classId','name','status'],
  ClassAssignments:['schoolId','classId','teacherUid','status'],
  StudentEnrollments:['schoolId','classId','studentUid','status'],
  Assignments:['id','title','type','className','subject','teacherUsername','dueDate','maxScore','rubric','formId','formUrl','editUrl','questionsJson','createdAt'],
  Submissions:['id','assignmentId','studentUsername','studentName','className','answerText','fileUrl','fileId','fileName','fileSize','score','feedback','status','submittedAt','gradedAt','cleanedUp'],
  AssignmentTenantLinks:['schoolId','assignmentId','classId','teacherUid','status'],
  SubmissionTenantLinks:['schoolId','submissionId','assignmentId','classId','studentUid','status']
};
function makeSheet(columns, records) {
  const rows=[columns,...records.map(record=>columns.map(key=>record[key] ?? ''))];
  return {getLastRow:()=>rows.length,getLastColumn:()=>columns.length,
    getRange:(r,c,nr,nc)=>({getValues:()=>rows.slice(r-1,r-1+nr).map(row=>row.slice(c-1,c-1+nc))})};
}
function harness(data={}) {
  const sheets={};
  Object.keys(headers).forEach(name=>{if(data[name]) sheets[name]=makeSheet(headers[name],data[name]);});
  const context={String,Array,Error,JSON,
    sksGetConfiguredTenantSpreadsheet_:()=>({getSheetByName:name=>sheets[name]||null}),
    sksTenantRows_:name=>data[name]||[],
    sksTenantActive_:value=>String(value||'').trim().toUpperCase()==='ACTIVE'};
  vm.createContext(context); vm.runInContext(source,context); return context;
}
const principal={uid:'firebase-u1',schoolId:'school-a',role:'teacher'};
const link={schoolId:'school-a',uid:'firebase-u1',legacyUserId:'legacy-1',status:'ACTIVE'};
const user={id:'legacy-1',username:'guru01',password:'do-not-return',role:'TEACHER',name:'Guru Satu',nisn:'',className:'',subjects:'SKI',mustChangePass:'false'};
test('resolves exactly one active identity link scoped to UID and school',()=>{
 const c=harness({LegacyIdentityLinks:[link],Users:[user]});
 assert.equal(c.sksResolveLegacyIdentityLink_(principal).legacyUserId,'legacy-1');
 assert.throws(()=>c.sksResolveLegacyIdentityLink_({...principal,uid:'firebase-u2'}),/pemetaan akun lama/i);
 assert.throws(()=>c.sksResolveLegacyIdentityLink_({...principal,schoolId:'school-b'}),/pemetaan akun lama/i);
});
test('fails closed for duplicate or inactive identity links',()=>{
 assert.throws(()=>harness({LegacyIdentityLinks:[link,link]}).sksResolveLegacyIdentityLink_(principal),/ambigu/i);
 assert.throws(()=>harness({LegacyIdentityLinks:[{...link,status:'SUSPENDED'}]}).sksResolveLegacyIdentityLink_(principal),/pemetaan akun lama/i);
});
test('returns only sanitized own profile without password',()=>{
 const result=harness({LegacyIdentityLinks:[link],Users:[user]}).sksGetOwnLegacyProfile_(principal);
 assert.equal(result.data.username,'guru01');
 assert.equal(Object.hasOwn(result.data,'password'),false);
 assert.equal(JSON.stringify(result).includes('do-not-return'),false);
});
test('rejects role mismatch and duplicate legacy user records',()=>{
 assert.throws(()=>harness({LegacyIdentityLinks:[link],Users:[{...user,role:'ADMIN'}]}).sksGetOwnLegacyProfile_(principal),/peran akun lama tidak cocok/i);
 assert.throws(()=>harness({LegacyIdentityLinks:[link],Users:[user,user]}).sksGetOwnLegacyProfile_(principal),/tidak ditemukan atau ambigu/i);
});
test('rejects missing verified principal context',()=>{
 assert.throws(()=>harness().sksResolveLegacyIdentityLink_({uid:'firebase-u1'}),/principal tenant/i);
});
const teacher='firebase-u1', studentA='firebase-s1', studentB='firebase-s2';
const memberRows=[
 {schoolId:'school-a',uid:teacher,role:'teacher',status:'ACTIVE'},
 {schoolId:'school-a',uid:studentA,role:'student',status:'ACTIVE'},
 {schoolId:'school-a',uid:studentB,role:'student',status:'ACTIVE'},
 {schoolId:'school-b',uid:'outside',role:'student',status:'ACTIVE'}
];
const links=[
 {schoolId:'school-a',uid:teacher,legacyUserId:'t1',status:'ACTIVE'},
 {schoolId:'school-a',uid:studentA,legacyUserId:'s1',status:'ACTIVE'},
 {schoolId:'school-a',uid:studentB,legacyUserId:'s2',status:'ACTIVE'},
 {schoolId:'school-b',uid:'outside',legacyUserId:'x1',status:'ACTIVE'}
];
const userRows=[
 {...user,id:'t1',username:'guru',role:'TEACHER',name:'Guru'},
 {...user,id:'s1',username:'murid1',role:'STUDENT',name:'Murid 1'},
 {...user,id:'s2',username:'murid2',role:'STUDENT',name:'Murid 2'},
 {...user,id:'x1',username:'luar',role:'STUDENT',name:'Luar'}
];
test('teacher sees self and only students in assigned classes',()=>{
 const data={SchoolMembers:memberRows,ClassAssignments:[{schoolId:'school-a',classId:'X-A',teacherUid:teacher,status:'ACTIVE'}],
 StudentEnrollments:[{schoolId:'school-a',classId:'X-A',studentUid:studentA,status:'ACTIVE'},{schoolId:'school-a',classId:'X-B',studentUid:studentB,status:'ACTIVE'}],
 LegacyIdentityLinks:links,Users:userRows};
 const result=harness(data).sksListTenantProfiles_({uid:teacher,schoolId:'school-a',role:'teacher'});
 assert.deepEqual(Array.from(result.data.profiles,p=>p.uid).sort(),[teacher,studentA].sort());
 assert.equal(JSON.stringify(result).includes('do-not-return'),false);
});
test('student sees only own profile',()=>{
 const data={SchoolMembers:memberRows,LegacyIdentityLinks:links,Users:userRows};
 const result=harness(data).sksListTenantProfiles_({uid:studentA,schoolId:'school-a',role:'student'});
 assert.deepEqual(Array.from(result.data.profiles,p=>p.uid),[studentA]);
});
test('school admin sees only active members of own school',()=>{
 const data={SchoolMembers:[...memberRows,{schoolId:'school-a',uid:'disabled',role:'student',status:'SUSPENDED'}],
 LegacyIdentityLinks:links,Users:userRows};
 const result=harness(data).sksListTenantProfiles_({uid:'admin1',schoolId:'school-a',role:'school_admin'});
 assert.equal(result.data.profiles.some(p=>p.uid==='outside'),false);
 assert.equal(result.data.profiles.some(p=>p.uid==='disabled'),false);
});

const taskData = {
 SchoolMembers: memberRows,
 SchoolClasses:[
  {schoolId:'school-a',classId:'X-A',name:'Kelas X-A',status:'ACTIVE'},
  {schoolId:'school-a',classId:'X-B',name:'Kelas X-B',status:'ACTIVE'},
  {schoolId:'school-b',classId:'X-OUT',name:'Kelas luar',status:'ACTIVE'}
 ],
 ClassAssignments:[{schoolId:'school-a',classId:'X-A',teacherUid:teacher,status:'ACTIVE'}],
 StudentEnrollments:[
  {schoolId:'school-a',classId:'X-A',studentUid:studentA,status:'ACTIVE'},
  {schoolId:'school-a',classId:'X-B',studentUid:studentB,status:'ACTIVE'}
 ],
 AssignmentTenantLinks:[
  {schoolId:'school-a',assignmentId:'A1',classId:'X-A',teacherUid:teacher,status:'ACTIVE'},
  {schoolId:'school-a',assignmentId:'A2',classId:'X-B',teacherUid:'firebase-u2',status:'ACTIVE'}
 ],
 SubmissionTenantLinks:[
  {schoolId:'school-a',submissionId:'S1',assignmentId:'A1',classId:'X-A',studentUid:studentA,status:'ACTIVE'},
  {schoolId:'school-a',submissionId:'S2',assignmentId:'A2',classId:'X-B',studentUid:studentB,status:'ACTIVE'}
 ],
 Assignments:[
  {id:'A1',title:'Tugas kelas X-A',type:'TASK',className:'X-A',subject:'SKI',dueDate:'2026-12-30',maxScore:100,rubric:'Rubrik A',formUrl:'',questionsJson:'[]'},
  {id:'A2',title:'Tugas kelas X-B',type:'TASK',className:'X-B',subject:'SKI',dueDate:'2026-12-30',maxScore:100,rubric:'Rubrik B',formUrl:'',questionsJson:'[]'}
 ],
 Submissions:[
  {id:'S1',assignmentId:'A1',studentName:'Murid 1',answerText:'Jawaban A',fileUrl:'https://drive.example/a',fileName:'a.pdf',fileSize:12,score:90,feedback:'Baik',status:'GRADED',submittedAt:'2026-12-25'},
  {id:'S2',assignmentId:'A2',studentName:'Murid 2',answerText:'Jawaban B',fileUrl:'https://drive.example/b',fileName:'b.pdf',fileSize:13,score:80,feedback:'Baik',status:'GRADED',submittedAt:'2026-12-25'}
 ]
};
test('teacher task and submission reads are limited to assigned class and enrolled students',()=>{
 const result=harness(taskData).sksListTenantTasksAndSubmissions_({uid:teacher,schoolId:'school-a',role:'teacher'});
 assert.deepEqual(Array.from(result.data.assignments,a=>a.id),['A1']);
 assert.deepEqual(Array.from(result.data.submissions,s=>s.id),['S1']);
 assert.equal(result.data.submissions[0].score,90);
});
test('student task and submission reads are limited to own active enrollment and submission',()=>{
 const result=harness(taskData).sksListTenantTasksAndSubmissions_({uid:studentA,schoolId:'school-a',role:'student'});
 assert.deepEqual(Array.from(result.data.assignments,a=>a.id),['A1']);
 assert.deepEqual(Array.from(result.data.submissions,s=>s.id),['S1']);
});
test('school admin task reads remain within active school classes',()=>{
 const result=harness(taskData).sksListTenantTasksAndSubmissions_({uid:'admin1',schoolId:'school-a',role:'school_admin'});
 assert.deepEqual(Array.from(result.data.assignments,a=>a.id).sort(),['A1','A2']);
 assert.deepEqual(Array.from(result.data.submissions,s=>s.id).sort(),['S1','S2']);
});
test('task bridge returns empty and not-ready when ownership mapping sheets are absent',()=>{
 const result=harness({}).sksListTenantTasksAndSubmissions_({uid:teacher,schoolId:'school-a',role:'teacher'});
 assert.equal(result.data.migrationReady,false);
 assert.equal(result.data.assignments.length,0);
});

test('submission mapping must match the linked assignment class',()=>{
 const broken={...taskData,SubmissionTenantLinks:[
  {...taskData.SubmissionTenantLinks[0],classId:'X-B'},
  taskData.SubmissionTenantLinks[1]
 ]};
 const result=harness(broken).sksListTenantTasksAndSubmissions_({uid:teacher,schoolId:'school-a',role:'teacher'});
 assert.equal(result.data.submissions.length,0);
});

test('rejects cross-school duplicate assignment and submission ownership links',()=>{
 const broken={
  ...taskData,
  AssignmentTenantLinks:[...taskData.AssignmentTenantLinks,
   {schoolId:'school-b',assignmentId:'A1',classId:'X-OUT',teacherUid:'outside',status:'ACTIVE'}],
  SubmissionTenantLinks:[...taskData.SubmissionTenantLinks,
   {schoolId:'school-b',submissionId:'S1',assignmentId:'A1',classId:'X-OUT',studentUid:'outside',status:'ACTIVE'}]
 };
 const result=harness(broken).sksListTenantTasksAndSubmissions_({uid:teacher,schoolId:'school-a',role:'teacher'});
 assert.equal(result.data.assignments.length,0);
 assert.equal(result.data.submissions.length,0);
});
