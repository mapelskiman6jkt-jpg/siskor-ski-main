const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('src/App.tsx', 'utf8');

assert.match(source, /VITE_GAS_WEB_APP_URL/);
assert.doesNotMatch(source, /https:\/\/script\.google\.com\/macros\/s\//);
assert.match(source, /secureAction:\s*operation/);
assert.doesNotMatch(source, /action:\s*'secure_v2',\s*operation\s*,/);
assert.match(source, /secureAction:\s*'ping'/);
assert.match(source, /method:\s*'POST'/);


const studentDetailPage = fs.readFileSync('src/StudentDetailPage.tsx', 'utf8');
const viteConfig = fs.readFileSync('vite.config.ts', 'utf8');
const studentDetailHtml = fs.readFileSync('student-detail.html', 'utf8');

assert.match(studentDetailPage, /linkCurrentWorkspaceToGoogle/);
assert.match(studentDetailPage, /getGasSchoolMembershipSelf/);
assert.match(studentDetailPage, /getGasStudentDetail/);
assert.match(studentDetailPage, /result\.data\.role !== 'teacher'/);
assert.match(studentDetailPage, /studentNo/);
assert.doesNotMatch(studentDetailPage, /localStorage|idToken\s*[:=]|role\s*:\s*['"]teacher['"]/);
assert.match(viteConfig, /studentDetail:\s*path\.resolve\(__dirname, 'student-detail\.html'\)/);
assert.match(studentDetailHtml, /src\/student-detail-main\.tsx/);
assert.match(source, /student-detail\.html/);
assert.match(source, /Detail Siswa Aman/);

console.log('Frontend GAS staging safety contract tests passed');


assert.match(fs.readFileSync('src/lib/gasSecureClient.ts', 'utf8'), /'class_gradebook_get'/);
assert.match(fs.readFileSync('src/lib/gasSecureClient.ts', 'utf8'), /getGasClassGradebook/);
assert.match(fs.readFileSync('src/SecureGradebookPage.tsx', 'utf8'), /getGasClassGradebook/);
assert.match(fs.readFileSync('src/SecureGradebookPage.tsx', 'utf8'), /linkCurrentWorkspaceToGoogle/);
assert.match(fs.readFileSync('src/SecureGradebookPage.tsx', 'utf8'), /student-detail\.html/);
assert.match(fs.readFileSync('src/App.tsx', 'utf8'), /Gradebook Aman/);
assert.match(fs.readFileSync('vite.config.ts', 'utf8'), /secure-gradebook\.html/);

const studentDetailDrawer = fs.readFileSync('src/components/StudentDetailDrawer.tsx', 'utf8');
const classGradebookView = fs.readFileSync('src/components/ClassGradebookView.tsx', 'utf8');
const secureClient = fs.readFileSync('src/lib/gasSecureClient.ts', 'utf8');
assert.match(studentDetailDrawer, /expectedVersion:\s*number/);
assert.match(studentDetailDrawer, /expectedVersion\s*\n\s*\);/);
assert.match(classGradebookView, /expectedVersion=\{Number\(current\.version\)\s*\|\|\s*1\}/);
assert.match(classGradebookView, /updatedAsasScore,\s*expectedVersion,\s*verificationReason/);
assert.match(secureClient, /expectedVersion:\s*number/);
assert.match(secureClient, /Number\.isSafeInteger\(input\.expectedVersion\)/);
