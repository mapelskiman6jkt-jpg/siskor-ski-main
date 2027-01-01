/**
 * Typed Firestore path builders for the future school-tenant storage adapter.
 *
 * IMPORTANT: These helpers only construct paths. They do not authorize access,
 * resolve membership, or change any existing store. Callers must first resolve
 * TenantContext from server-owned membership data and enforce resource roles.
 * Legacy UID paths remain unchanged until an explicit migration is approved.
 */

const SAFE_SEGMENT = /^[A-Za-z0-9_-]{1,150}$/;

function segment(value: string, label: string): string {
  const normalized = String(value || '').trim();
  if (!SAFE_SEGMENT.test(normalized)) {
    throw new Error(`Invalid ${label} path segment.`);
  }
  return normalized;
}

export type SchoolSharedResource =
  | 'classes'
  | 'assignments'
  | 'rubrics'
  | 'questionBank'
  | 'assessments';

export type UserPrivateResource =
  | 'preferences'
  | 'drafts'
  | 'integrations'
  | 'notifications';

export function schoolResourceCollectionPath(
  schoolId: string,
  resource: SchoolSharedResource,
): string {
  return `schools/${segment(schoolId, 'schoolId')}/${resource}`;
}

export function schoolResourceDocumentPath(
  schoolId: string,
  resource: SchoolSharedResource,
  resourceId: string,
): string {
  return `${schoolResourceCollectionPath(schoolId, resource)}/${segment(resourceId, 'resourceId')}`;
}

export function userPrivateCollectionPath(
  uid: string,
  resource: UserPrivateResource,
): string {
  return `users/${segment(uid, 'uid')}/${resource}`;
}

export function userPrivateDocumentPath(
  uid: string,
  resource: UserPrivateResource,
  documentId: string,
): string {
  return `${userPrivateCollectionPath(uid, resource)}/${segment(documentId, 'documentId')}`;
}

/** Existing per-UID workspace namespace; retained for compatibility. */
export function legacyWorkspaceCollectionPath(uid: string, resource: string): string {
  return `workspaces/${segment(uid, 'uid')}/${segment(resource, 'resource')}`;
}

export function legacyWorkspaceDocumentPath(
  uid: string,
  resource: string,
  documentId: string,
): string {
  return `${legacyWorkspaceCollectionPath(uid, resource)}/${segment(documentId, 'documentId')}`;
}
