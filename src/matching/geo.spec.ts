import 'reflect-metadata';
import { describe, expect, it } from '@jest/globals';
import { haversineMeters, rankCandidates } from './geo';

describe('haversineMeters', () => {
  it('returns ~0 for identical coordinates', () => {
    expect(haversineMeters(12.97, 77.59, 12.97, 77.59)).toBeLessThan(1);
  });

  it('approximates the known Bengaluru–Mysuru great-circle distance (~128 km)', () => {
    const d = haversineMeters(12.9716, 77.5946, 12.2958, 76.6394);
    expect(d).toBeGreaterThan(125_000);
    expect(d).toBeLessThan(131_000);
  });

  it('is symmetric', () => {
    const a = haversineMeters(12.9, 77.5, 13.0, 77.7);
    const b = haversineMeters(13.0, 77.7, 12.9, 77.5);
    expect(Math.abs(a - b)).toBeLessThan(0.01);
  });
});

describe('rankCandidates', () => {
  const base = [
    { workerId: 'a', workerUserId: 'u1', ratingAvg: 4.5, distanceM: 1000 },
    { workerId: 'b', workerUserId: 'u2', ratingAvg: 4.0, distanceM: 600 },
    { workerId: 'c', workerUserId: 'u3', ratingAvg: 3.0, distanceM: 300 },
  ];

  it('orders by distance + (5 - rating) * 200', () => {
    const ranked = rankCandidates(base, 10);
    // c: 300 + 400 = 700; b: 600 + 200 = 800; a: 1000 + 100 = 1100
    expect(ranked.map((r) => r.workerId)).toEqual(['c', 'b', 'a']);
  });

  it('respects the limit', () => {
    expect(rankCandidates(base, 2)).toHaveLength(2);
  });

  it('handles an empty input', () => {
    expect(rankCandidates([], 5)).toEqual([]);
  });
});
