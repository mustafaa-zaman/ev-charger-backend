export type ChargingStatus =
  | 'PENDING'
  | 'START_REQUESTED'
  | 'CHARGING'
  | 'STOP_REQUESTED'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED';

export type LifecycleInput =
  | { type: 'START_REQUESTED' }
  | { type: 'START_ACKNOWLEDGED' }
  | { type: 'TRANSACTION_STARTED' }
  | { type: 'METER_READING' }
  | { type: 'STOP_REQUESTED' }
  | { type: 'STOP_ACKNOWLEDGED' }
  | { type: 'TRANSACTION_ENDED' }
  | { type: 'START_REJECTED' }
  | { type: 'CANCELLED' }
  | { type: 'PHYSICAL_FAILURE'; physicalOutcomeConfirmed: boolean }
  | { type: 'TIMEOUT' };

export interface LifecycleDecision {
  status: ChargingStatus;
  changed: boolean;
  requiresReconciliation: boolean;
}

export class InvalidChargingTransition extends Error {
  constructor(status: ChargingStatus, input: LifecycleInput['type']) {
    super(`Cannot apply ${input} to ${status}`);
  }
}

// Call under a locked charging-session row, then persist the state and event together.
export function decideChargingTransition(
  status: ChargingStatus,
  input: LifecycleInput,
): LifecycleDecision {
  let next: ChargingStatus = status;
  let requiresReconciliation = false;

  switch (input.type) {
    case 'START_REQUESTED':
      if (status !== 'PENDING') throw new InvalidChargingTransition(status, input.type);
      next = 'START_REQUESTED';
      break;
    case 'START_ACKNOWLEDGED':
      if (status !== 'START_REQUESTED') throw new InvalidChargingTransition(status, input.type);
      break;
    case 'TRANSACTION_STARTED':
      if (status !== 'START_REQUESTED') throw new InvalidChargingTransition(status, input.type);
      next = 'CHARGING';
      break;
    case 'METER_READING':
      if (status !== 'CHARGING' && status !== 'STOP_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      break;
    case 'STOP_REQUESTED':
      if (status !== 'CHARGING') throw new InvalidChargingTransition(status, input.type);
      next = 'STOP_REQUESTED';
      break;
    case 'STOP_ACKNOWLEDGED':
      if (status !== 'STOP_REQUESTED') throw new InvalidChargingTransition(status, input.type);
      break;
    case 'TRANSACTION_ENDED':
      if (status !== 'CHARGING' && status !== 'STOP_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      next = 'COMPLETED';
      break;
    case 'START_REJECTED':
      if (status !== 'PENDING' && status !== 'START_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      next = 'FAILED';
      break;
    case 'CANCELLED':
      if (status !== 'PENDING' && status !== 'START_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      next = 'CANCELLED';
      break;
    case 'PHYSICAL_FAILURE':
      if (status !== 'CHARGING' && status !== 'STOP_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      if (input.physicalOutcomeConfirmed) next = 'FAILED';
      else requiresReconciliation = true;
      break;
    case 'TIMEOUT':
      if (status !== 'START_REQUESTED' && status !== 'CHARGING' && status !== 'STOP_REQUESTED') {
        throw new InvalidChargingTransition(status, input.type);
      }
      requiresReconciliation = true;
      break;
  }

  return { status: next, changed: next !== status, requiresReconciliation };
}
