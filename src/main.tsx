import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { SchoolAdminInvitesPage, SchoolAdminRosterPreviewPage, SchoolAdminRosterReviewPage, SchoolAdminStudentActivationPage, SchoolJoinPage, StudentActivationPage } from './SchoolTenantPages.tsx';
import './index.css';

const path = window.location.pathname;
const joinMatch = path.match(/^\/join\/([0-9a-f-]{36})\/?$/i);
const root = createRoot(document.getElementById('root')!);

if (joinMatch) {
  root.render(<SchoolJoinPage inviteId={joinMatch[1]} />);
} else if (path.replace(/\/$/, '') === '/school-admin/invites') {
  root.render(<SchoolAdminInvitesPage />);
} else if (path.replace(/\/$/, '') === '/school-admin/roster-review') {
  root.render(<SchoolAdminRosterReviewPage />);
} else if (path.replace(/\/$/, '') === '/school-admin/roster-preview') {
  root.render(<SchoolAdminRosterPreviewPage />);
} else if (path.replace(/\/$/, '') === '/school-admin/student-activation') {
  root.render(<SchoolAdminStudentActivationPage />);
} else if (path.replace(/\/$/, '') === '/student/activate') {
  root.render(<StudentActivationPage />);
} else {
  root.render(<App />);
}
