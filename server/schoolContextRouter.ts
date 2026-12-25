import { Router } from 'express';
import { createFirestoreTenantRepository } from './firestoreTenantRepository.ts';
import {
  resolveSchoolPrincipal,
  TenantAuthorizationError,
} from './tenantAuthorization.ts';
import type { TenantRepository } from '../shared/tenantTypes.ts';

/**
 * Read-only school context endpoint.
 * Identity comes only from requireAuth's verified Firebase token (req.actorUid).
 */
export function createSchoolContextRouter(repository?: TenantRepository) {
  const router = Router();

  router.get('/:schoolId/context', async (req, res) => {
    try {
      const tenantRepository = repository ?? createFirestoreTenantRepository();
      const principal = await resolveSchoolPrincipal(
        req.actorUid,
        req.params.schoolId,
        tenantRepository
      );
      res.json({
        schoolId: principal.schoolId,
        role: principal.role,
        classIds: principal.classIds,
      });
    } catch (error) {
      if (error instanceof TenantAuthorizationError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error('Failed to resolve school context:', error);
      res.status(500).json({ error: 'Gagal memuat konteks sekolah.' });
    }
  });

  return router;
}
