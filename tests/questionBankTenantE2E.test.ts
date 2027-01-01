import assert from 'node:assert/strict';
import { setAuthTokenVerifierForTests } from '../server/authMiddleware.ts';

process.env.NODE_ENV = 'test';
process.env.NETLIFY = 'true';
const A1='qb_teacher_a1', A2='qb_teacher_a2', ADMIN_A='qb_admin_a', B1='qb_teacher_b1', ADMIN_B='qb_admin_b';
const SA='qb_school_alpha', SB='qb_school_beta';
const tokens: Record<string,{uid:string;aud:string;email:string}> = {
  a1:{uid:A1,aud:'siskor-ski',email:'a1@example.test'}, a2:{uid:A2,aud:'siskor-ski',email:'a2@example.test'},
  adminA:{uid:ADMIN_A,aud:'siskor-ski',email:'adminA@example.test'}, b1:{uid:B1,aud:'siskor-ski',email:'b1@example.test'},
  adminB:{uid:ADMIN_B,aud:'siskor-ski',email:'adminB@example.test'},
};
setAuthTokenVerifierForTests(async token=>tokens[token]||Promise.reject(new Error('invalid test token')));
const [{app},{getAdminFirestore}] = await Promise.all([import('../server.ts'),import('../server/firebaseAdmin.ts')]);
const db=getAdminFirestore(), server=app.listen(0,'127.0.0.1');
await new Promise<void>(resolve=>server.once('listening',resolve));
const address=server.address(); if(!address||typeof address==='string') throw new Error('Question Bank E2E server failed.');
const base='http://127.0.0.1:'+address.port;
async function request(path:string,token:string,init:RequestInit={}) {
 const headers=new Headers(init.headers); headers.set('Authorization','Bearer '+token);
 if(init.body&&!headers.has('Content-Type')) headers.set('Content-Type','application/json');
 const response=await fetch(base+path,{...init,headers}); const raw=await response.text(); let body:any=null;
 try{body=raw?JSON.parse(raw):null}catch{body=raw}; return {status:response.status,body};
}
const question=(text:string)=>({questionText:text,subject:'Sejarah Kebudayaan Islam',className:'X',chapter:'Bab 1',topic:'Abbasiyah',semester:'ganjil',questionType:'multiple_choice',difficulty:'sedang',year:2027,creator:'Guru SKI',status:'active',options:['A','B','C','D'],answerKey:'A',explanation:'Pembahasan',points:1});
async function main(){
 if(!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Question Bank E2E requires Firestore Emulator.');
 const docs=[db.doc('schools/'+SA),db.doc('schools/'+SB),...[[A1,SA,'teacher'],[A2,SA,'teacher'],[ADMIN_A,SA,'school_admin'],[B1,SB,'teacher'],[ADMIN_B,SB,'school_admin']].map(([uid,schoolId,role])=>db.doc('schoolMemberships/'+uid))];
 const legacyId='legacy_qb_a1', legacyRef=db.doc('workspaces/'+A1+'/questionBank/'+legacyId);
 const schoolA=db.collection('schools').doc(SA).collection('questionBanks');
 const created:string[]=[];
 try{
  await Promise.all([
   db.doc('schools/'+SA).set({name:'Question Bank School A',status:'active'}),
   db.doc('schools/'+SB).set({name:'Question Bank School B',status:'active'}),
   db.doc('schoolMemberships/'+A1).set({uid:A1,schoolId:SA,role:'teacher',status:'active'}),
   db.doc('schoolMemberships/'+A2).set({uid:A2,schoolId:SA,role:'teacher',status:'active'}),
   db.doc('schoolMemberships/'+ADMIN_A).set({uid:ADMIN_A,schoolId:SA,role:'school_admin',status:'active'}),
   db.doc('schoolMemberships/'+B1).set({uid:B1,schoolId:SB,role:'teacher',status:'active'}),
   db.doc('schoolMemberships/'+ADMIN_B).set({uid:ADMIN_B,schoolId:SB,role:'school_admin',status:'active'}),
   legacyRef.set({...question('Legacy Question'),questionId:legacyId,createdAtWIB:'2026-01-01',updatedAtWIB:'2026-01-01',version:1}),
  ]);
  const legacy=await request('/api/question-bank/'+legacyId,'a1'); assert.equal(legacy.status,200);
  const legacyList=await request('/api/question-bank','a1'); assert.equal(legacyList.status,200);
  assert(legacyList.body.some((x:any)=>x.questionId===legacyId));
  const createdRes=await request('/api/question-bank','a1',{method:'POST',body:JSON.stringify(question('Private A1 Question'))});
  assert.equal(createdRes.status,201); const id=createdRes.body.questionId; created.push(id);
  assert.equal(createdRes.body.schoolId,SA); assert.equal(createdRes.body.ownerUid,A1); assert.equal(createdRes.body.visibility,'private');
  assert((await db.doc('schools/'+SA+'/questionBanks/'+id).get()).exists);
  assert.equal((await request('/api/question-bank/'+id,'a2')).status,403);
  assert.equal((await request('/api/question-bank/'+id,'a2',{method:'PUT',body:JSON.stringify({...question('Tamper'),version:1})})).status,403);
  assert.equal((await request('/api/question-bank/'+id,'a2',{method:'DELETE'})).status,403);
  const share=await request('/api/question-bank/'+id,'adminA',{method:'PUT',body:JSON.stringify({...question('Shared by Admin'),version:1,visibility:'shared'})});
  assert.equal(share.status,200); assert.equal(share.body.ownerUid,A1); assert.equal(share.body.visibility,'shared');
  assert.equal((await request('/api/question-bank/'+id,'a2')).status,200);
  assert.equal((await request('/api/question-bank/'+id,'a2',{method:'PUT',body:JSON.stringify({...question('A2 tamper'),version:2})})).status,403);
  assert.equal((await request('/api/question-bank/'+id,'a2',{method:'DELETE'})).status,403);
  const adminUpdate=await request('/api/question-bank/'+id,'adminA',{method:'PUT',body:JSON.stringify({...question('Admin update'),version:2})});
  assert.equal(adminUpdate.status,200); assert.equal(adminUpdate.body.visibility,'shared'); assert.equal(adminUpdate.body.version,3);
  assert.equal((await request('/api/question-bank/'+id,'b1')).status,403);
  assert.equal((await request('/api/question-bank/'+id,'adminB')).status,403);
  assert.equal((await request('/api/question-bank/'+id,'b1',{method:'PUT',body:JSON.stringify({...question('Cross school'),version:3})})).status,403);
  assert.equal((await request('/api/question-bank/'+id,'adminB',{method:'DELETE'})).status,403);
  // Unknown/cross-school PUT must not create a local copy in the caller's school.
  const forged='qb_foreign_nonexistent';
  assert.equal((await request('/api/question-bank/'+forged,'b1',{method:'PUT',body:JSON.stringify({...question('Forged'),version:1})})).status,403);
  assert.equal((await db.doc('schools/'+SB+'/questionBanks/'+forged).get()).exists,false);
  // School Admin can manage another teacher's same-school bank.
  const a2=await request('/api/question-bank','a2',{method:'POST',body:JSON.stringify(question('A2 private'))});
  assert.equal(a2.status,201); created.push(a2.body.questionId);
  assert.equal((await request('/api/question-bank/'+a2.body.questionId,'adminA')).status,200);
  assert.equal((await request('/api/question-bank/'+a2.body.questionId,'adminA',{method:'DELETE'})).status,200);
  // Editing a legacy item migrates it, preserves owner, and does not delete source.
  const migrated=await request('/api/question-bank/'+legacyId,'adminA',{method:'PUT',body:JSON.stringify({...question('Migrated Legacy'),version:1})});
  assert.equal(migrated.status,200); assert.equal(migrated.body.ownerUid,A1); assert.equal(migrated.body.schoolId,SA);
  assert.equal((await legacyRef.get()).exists,true);
  assert.equal((await request('/api/question-bank/'+legacyId,'a1')).status,200);
  // Deleting a legacy item writes a tenant tombstone; original UID record remains intact.
  const legacyDeleteId='legacy_qb_delete_a1';
  const deleteLegacyRef=db.doc('workspaces/'+A1+'/questionBank/'+legacyDeleteId);
  await deleteLegacyRef.set({...question('Legacy to hide'),questionId:legacyDeleteId,version:1});
  assert.equal((await request('/api/question-bank/'+legacyDeleteId,'a1',{method:'DELETE'})).status,200);
  assert.equal((await deleteLegacyRef.get()).exists,true);
  assert.equal((await db.doc('schools/'+SA+'/questionBanks/'+legacyDeleteId).get()).get('tenantDeleted'),true);
  assert((await db.collection('schools').doc(SA).collection('questionBankAuditLogs').get()).size>=5);
  console.log('Question Bank tenant E2E passed: owner, shared read, admin, cross-school 403, PUT non-creation, legacy fallback/migration/tombstone, audit.');
 } finally {
  await Promise.all(created.map(id=>schoolA.doc(id).delete().catch(()=>undefined)));
  await Promise.all([legacyRef,db.doc('workspaces/'+A1+'/questionBank/legacy_qb_delete_a1')].map(ref=>ref.delete().catch(()=>undefined)));
  await Promise.all([A1,A2,ADMIN_A,B1,ADMIN_B].map(uid=>db.doc('schoolMemberships/'+uid).delete().catch(()=>undefined)));
  await Promise.all([SA,SB].map(id=>db.doc('schools/'+id).delete().catch(()=>undefined)));
  await new Promise<void>((resolve,reject)=>server.close(err=>err?reject(err):resolve()));
 }
}
await main();
