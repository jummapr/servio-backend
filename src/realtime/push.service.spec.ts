import 'reflect-metadata';
import { routeForNotification } from './push.service';

describe('routeForNotification', () => {
  it('routes job-scoped notifications at the specific job', () => {
    expect(routeForNotification('quote_approved', { jobId: 'job-123' })).toBe(
      '/(tabs)/job/job-123',
    );
    expect(routeForNotification('job_completed', { jobId: 'job-9' })).toBe(
      '/(tabs)/job/job-9',
    );
  });

  it('routes wallet notifications at the wallet', () => {
    // A jobId is deliberately ignored here — these are wallet-scoped, and the
    // worker needs the balances, not the job.
    expect(routeForNotification('payment_received', { jobId: 'job-1' })).toBe(
      '/(tabs)/wallet',
    );
    expect(routeForNotification('commission_dues', {})).toBe('/(tabs)/wallet');
    expect(routeForNotification('dues_cleared', {})).toBe('/(tabs)/wallet');
    expect(routeForNotification('payout_processed', { payoutId: 'p1' })).toBe(
      '/(tabs)/wallet',
    );
  });

  it('routes an incoming request at the offer inbox', () => {
    expect(routeForNotification('request_new', { requestId: 'req-1' })).toBe(
      '/(tabs)',
    );
  });

  it('falls back to the job list when a job id is missing', () => {
    expect(routeForNotification('quote_approved', {})).toBe('/(tabs)/jobs');
    expect(routeForNotification('quote_approved', undefined)).toBe(
      '/(tabs)/jobs',
    );
  });

  it('ignores a non-string job id rather than building a broken route', () => {
    expect(routeForNotification('quote_approved', { jobId: 42 })).toBe(
      '/(tabs)/jobs',
    );
    expect(routeForNotification('quote_approved', { jobId: '' })).toBe(
      '/(tabs)/jobs',
    );
  });

  it('returns null for types with no destination, so a tap just opens the app', () => {
    expect(routeForNotification('broadcast', { broadcastId: 'b1' })).toBeNull();
    // Customer-side echoes: the worker app has nothing to show for these.
    expect(
      routeForNotification('worker_accepted', { requestId: 'r' }),
    ).toBeNull();
    expect(routeForNotification('quote_submitted', { jobId: 'j1' })).toBeNull();
  });
});
