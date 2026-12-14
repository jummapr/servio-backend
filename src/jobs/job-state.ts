import 'reflect-metadata';

/**
 * J01 — the authoritative job state machine (docs/05 §7).
 *
 * Every status and the guarded transitions between them live in one table so
 * the transition helper (JobsService) can enforce them against concurrent
 * writes (row lock) and record the immutable `job_status_events` trail.
 *
 *   quote_pending      worker accepted; waiting worker quote
 *   quote_submitted    worker quoted; waiting customer decision
 *   quote_approved     customer approved the ₹ amount
 *   start_pending      start OTP generated; waiting worker entry
 *   in_progress        start OTP verified; worker on-site
 *   completion_pending worker done; completion OTP waiting
 *   completed          completion OTP verified → payment + rating (Phase 5)
 *   cancelled / cancelled_after_start / disputed
 */
export const JobStatus = {
  QUOTE_PENDING: 'quote_pending',
  QUOTE_SUBMITTED: 'quote_submitted',
  QUOTE_APPROVED: 'quote_approved',
  START_PENDING: 'start_pending',
  IN_PROGRESS: 'in_progress',
  COMPLETION_PENDING: 'completion_pending',
  COMPLETED: 'completed',
  CANCELLED: 'cancelled',
  CANCELLED_AFTER_START: 'cancelled_after_start',
  DISPUTED: 'disputed',
} as const;

export type JobStatus = (typeof JobStatus)[keyof typeof JobStatus];

/** Actors allowed to perform a transition (rows carry actorType/actorId). */
export const JobActor = {
  CUSTOMER: 'customer',
  WORKER: 'worker',
  SYSTEM: 'system',
  ADMIN: 'admin',
} as const;
export type JobActor = (typeof JobActor)[keyof typeof JobActor];

/**
 * Transition table: from → Set<to>. Anything not listed is a hard
 * `ConflictError` (409). This is the single source of truth — every
 * `JobsService` mutation goes through `transition()`.
 */
const TRANSITIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  [JobStatus.QUOTE_PENDING]: new Set([
    JobStatus.QUOTE_SUBMITTED, // worker submits quote
    JobStatus.CANCELLED, // customer cancels pre-quote
  ]),
  [JobStatus.QUOTE_SUBMITTED]: new Set([
    JobStatus.QUOTE_APPROVED, // customer approves
    JobStatus.CANCELLED, // customer rejects / quote expiry (sweeper)
  ]),
  [JobStatus.QUOTE_APPROVED]: new Set([
    JobStatus.START_PENDING, // customer reveals the start OTP
    JobStatus.CANCELLED, // customer cancels before start
  ]),
  [JobStatus.START_PENDING]: new Set([
    JobStatus.IN_PROGRESS, // worker verifies the start OTP
    JobStatus.CANCELLED, // customer cancels before verification
  ]),
  [JobStatus.IN_PROGRESS]: new Set([
    JobStatus.COMPLETION_PENDING, // worker marks done → complete OTP
    JobStatus.CANCELLED_AFTER_START, // admin ops
  ]),
  [JobStatus.COMPLETION_PENDING]: new Set([
    JobStatus.COMPLETED, // worker verifies the complete OTP
    JobStatus.CANCELLED_AFTER_START, // admin ops
  ]),
  [JobStatus.COMPLETED]: new Set([
    JobStatus.DISPUTED, // customer opens a dispute (admin-mediated)
  ]),
  [JobStatus.DISPUTED]: new Set([]), // terminal pending admin resolution
  [JobStatus.CANCELLED]: new Set([]),
  [JobStatus.CANCELLED_AFTER_START]: new Set([]),
};

export function canTransition(from: JobStatus, to: JobStatus): boolean {
  return TRANSITIONS[from]?.has(to) ?? false;
}

/** Statuses where the job has not yet started (pre-start cancel allowed). */
const PRE_START = new Set<JobStatus>([
  JobStatus.QUOTE_PENDING,
  JobStatus.QUOTE_SUBMITTED,
  JobStatus.QUOTE_APPROVED,
  JobStatus.START_PENDING,
]);

export function isPreStart(status: JobStatus): boolean {
  return PRE_START.has(status);
}
