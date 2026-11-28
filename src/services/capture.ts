import type { CaptureDraft, ProposedChangeSet, ProposalConflict, WorkOperation, WorkPartition } from '../types';
import { newId } from './storage';
import { sameValue } from '../../shared/persistence-core.mjs';
import { cloneJson } from './nlp/clone';

const equal = (a: unknown, b: unknown) => sameValue(a, b);
const sourceId = (sessionId: string, version: number) => `source-${sessionId}-${version}`;
const wireValue = (value: unknown) => (value === undefined ? null : cloneJson(value));
const meaningful = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key]) => key !== 'updatedAt'));
};

export function createCaptureDraft(now = Date.now()): CaptureDraft {
  const sessionId = newId('capture');
  return {
    id: 'active-work',
    sessionId,
    mode: 'work',
    text: '',
    sourceVersion: 0,
    draftVersion: 0,
    sourceMessageId: sourceId(sessionId, 0),
    status: 'editing',
    updatedAt: now,
  };
}

export function reviseCaptureDraft(draft: CaptureDraft, patch: Partial<CaptureDraft>, now = Date.now()): CaptureDraft {
  const allowed = ['text', 'selectedEngagementId', 'newClientName', 'newProjectTitle', 'proposal', 'conflicts', 'status'] as const;
  const next = cloneJson(draft);
  const nextRecord = next as unknown as Record<string, unknown>;
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      if (patch[key] === undefined) delete nextRecord[key];
      else nextRecord[key] = cloneJson(patch[key]);
    }
  }
  if (allowed.every(key => equal(next[key], draft[key]))) return next;
  const changedInput = ['text', 'selectedEngagementId', 'newClientName', 'newProjectTitle'].some(key => !equal(next[key], draft[key]));
  next.draftVersion = draft.draftVersion + 1;
  next.updatedAt = now;
  if (changedInput) {
    next.sourceVersion = draft.sourceVersion + 1;
    next.sourceMessageId = sourceId(draft.sessionId, next.sourceVersion);
    delete next.proposal;
    delete next.conflicts;
    next.status = 'editing';
  }
  return next;
}

function currentFor(partition: WorkPartition, operation: WorkOperation): Record<string, unknown> | null {
  const rows: readonly { id: string }[] =
    operation.target === 'engagement'
      ? partition.engagements
      : operation.target === 'task'
        ? partition.tasks
        : operation.target === 'followup'
          ? partition.followUps || []
          : operation.target === 'condition'
            ? partition.conditions || []
            : operation.target === 'artifact'
              ? partition.artifacts || []
              : partition.memories;
  return (rows.find(row => row.id === operation.entityId) as Record<string, unknown> | undefined) || null;
}

function conflict(operation: WorkOperation, field: string, original: unknown, current: unknown, proposed: unknown): ProposalConflict {
  return {
    id: `${operation.target}:${operation.entityId}:${field}`,
    target: operation.target,
    entityId: operation.entityId,
    field,
    original: wireValue(original),
    current: wireValue(current),
    proposed: wireValue(proposed),
  };
}

export function rebaseProposal(proposal: ProposedChangeSet, partition: WorkPartition): { proposal: ProposedChangeSet; conflicts: ProposalConflict[] } {
  const conflicts: ProposalConflict[] = [];
  const operations: WorkOperation[] = [];
  for (const original of proposal.operations) {
    const operation = cloneJson(original);
    const current = currentFor(partition, operation);
    if (!operation.before || !operation.after || !current) {
      if (equal(current, operation.after)) continue;
      if (!equal(current, operation.before)) conflicts.push(conflict(operation, '$entity', operation.before, current, operation.after));
      operation.before = cloneJson(current) as unknown as WorkOperation['before'];
      operations.push(operation);
      continue;
    }
    const before = operation.before as unknown as Record<string, unknown>;
    const proposed = operation.after as unknown as Record<string, unknown>;
    const after: Record<string, unknown> = cloneJson(current);
    for (const field of new Set([...Object.keys(before), ...Object.keys(proposed)])) {
      if (field === 'id' || field === 'updatedAt' || equal(before[field], proposed[field])) continue;
      if (!equal(current[field], before[field]) && !equal(current[field], proposed[field])) {
        conflicts.push(conflict(operation, field, before[field], current[field], proposed[field]));
      }
      if (proposed[field] === undefined) delete after[field];
      else after[field] = cloneJson(proposed[field]);
    }
    if ('updatedAt' in after) {
      const curTs = typeof current.updatedAt === 'number' ? current.updatedAt : 0;
      const propTs = typeof proposed.updatedAt === 'number' ? proposed.updatedAt : 0;
      after.updatedAt = Math.max(curTs, propTs);
    }
    if (!equal(meaningful(after), meaningful(current))) {
      operations.push({ ...operation, before: cloneJson(current), after } as unknown as WorkOperation);
    }
  }
  return { proposal: { ...cloneJson(proposal), baseRevision: partition.revision, operations }, conflicts };
}

export function resolveProposalConflict(proposal: ProposedChangeSet, conflicts: ProposalConflict[], id: string, choice: 'current' | 'proposed') {
  const selected = conflicts.find(item => item.id === id);
  if (!selected || !['current', 'proposed'].includes(choice)) return { proposal: cloneJson(proposal), conflicts: cloneJson(conflicts) };
  const operations = proposal.operations.flatMap(operation => {
    if (operation.target !== selected.target || operation.entityId !== selected.entityId) return [cloneJson(operation)];
    if (selected.field === '$entity') {
      if (choice === 'current') return [];
      return [{ ...cloneJson(operation), before: cloneJson(selected.current), after: cloneJson(selected.proposed) } as unknown as WorkOperation];
    }
    const after = cloneJson(operation.after) as unknown as Record<string, unknown>;
    const value = selected[choice];
    if (value === null) delete after[selected.field];
    else after[selected.field] = cloneJson(value);
    if (equal(meaningful(operation.before), meaningful(after))) return [];
    return [{ ...cloneJson(operation), after } as unknown as WorkOperation];
  });
  return { proposal: { ...cloneJson(proposal), operations }, conflicts: conflicts.filter(item => item.id !== id).map(cloneJson) };
}
