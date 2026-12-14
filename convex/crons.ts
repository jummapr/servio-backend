import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();

// PostgreSQL's 30s sweeper is authoritative for presence; this keeps Convex's
// matching index from ever serving a stale online worker if a sync was lost.
crons.interval(
  'expire stale worker presence',
  { minutes: 1 },
  internal.maintenance.expireStalePresence,
);

crons.daily(
  'prune app presence history',
  { hourUTC: 3, minuteUTC: 17 },
  internal.maintenance.prunePresence,
);

export default crons;
