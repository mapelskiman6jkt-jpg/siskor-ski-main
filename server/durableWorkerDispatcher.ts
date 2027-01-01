import { getAdminFirestore } from './firebaseAdmin.ts';
import { runDurableWorkerCycle, type DurableWorkerProcessor } from './durableGradingWorker.ts';

export interface DurableWorkerDispatchResult {
  discoveredWorkspaces: number;
  recovered: number;
  processed: number;
  cycles: number;
}

/**
 * Discover due durable work across all teacher workspaces.
 * Queue documents are stored at workspaces/{uid}/durableGradingQueue/{jobId};
 * the parent workspace document ID is the only UID used for dispatch.
 */
export async function dispatchDueDurableWork(input: {
  maxWorkspaces?: number;
  maxJobsPerWorkspace?: number;
  nowMs?: number;
  processor?: DurableWorkerProcessor;
} = {}): Promise<DurableWorkerDispatchResult> {
  const maxWorkspaces = Math.min(100, Math.max(1, Math.trunc(input.maxWorkspaces ?? 25)));
  const maxJobsPerWorkspace = Math.min(20, Math.max(1, Math.trunc(input.maxJobsPerWorkspace ?? 5)));
  const now = input.nowMs ?? Date.now();
  const queue = getAdminFirestore().collectionGroup('durableGradingQueue');
  const perQuery = Math.min(500, maxWorkspaces * 20);

  const [queued, retrying, expired] = await Promise.all([
    queue.where('status', '==', 'queued').where('availableAtMs', '<=', now).limit(perQuery).get(),
    queue.where('status', '==', 'retry_wait').where('availableAtMs', '<=', now).limit(perQuery).get(),
    queue.where('status', '==', 'running').where('leaseUntilMs', '<=', now).limit(perQuery).get(),
  ]);

  const uidSet = new Set<string>();
  for (const snapshot of [queued, retrying, expired]) {
    for (const doc of snapshot.docs) {
      const workspace = doc.ref.parent.parent;
      if (workspace?.parent?.id === 'workspaces' && workspace.id) uidSet.add(workspace.id);
    }
  }

  const uids = [...uidSet].slice(0, maxWorkspaces);
  let recovered = 0;
  let processed = 0;
  let cycles = 0;
  for (const uid of uids) {
    const result = await runDurableWorkerCycle({
      uid,
      maxJobs: maxJobsPerWorkspace,
      processor: input.processor,
    });
    recovered += result.recovered;
    processed += result.processed;
    cycles += 1;
  }
  return { discoveredWorkspaces: uids.length, recovered, processed, cycles };
}
