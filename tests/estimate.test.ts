import { describe, it, expect } from 'vitest';
import { calculateRemainingEstimate, getJobDurationMs, jobsAhead } from '../src/estimate';
import type { Job } from '../src/domain';
import { defaults } from '../src/domain';

function makeJob(partial: Partial<Job>, workflowName = 'flows/t2i.json'): Job {
  return {
    id: 'job-' + Math.random(),
    createdAt: Date.now(),
    base: 'http://localhost:8188',
    status: 'complete',
    progress: 100,
    images: [],
    settings: { ...defaults, workflowName },
    ...partial,
  };
}

describe('calculateRemainingEstimate', () => {
  it('ignores queue time, other servers, other workflows and failed jobs', () => {
    const current = makeJob({ status: 'running' });
    const sample = makeJob({ startedAt: 1000, completedAt: 11000 });
    expect(getJobDurationMs(makeJob({ createdAt: 1, completedAt: 11000 }))).toBeNull();
    expect(
      calculateRemainingEstimate([sample, { ...sample, id: 'other', base: 'another' }], current),
    ).toBeNull();
    expect(
      calculateRemainingEstimate(
        [sample, makeJob({ startedAt: 1000, completedAt: 11000 }, 'flows/other.json')],
        current,
      ),
    ).toBeNull();
    expect(
      calculateRemainingEstimate([sample, { ...sample, id: 'video', video: true }], current),
    ).toBeNull();
    expect(
      calculateRemainingEstimate([sample, { ...sample, id: 'failed', status: 'error' }], current),
    ).toBeNull();
  });
  it('has no estimate for records of the earlier model presets', () => {
    const preset = { ...defaults };
    const sample = makeJob({ startedAt: 1000, completedAt: 11000, settings: preset });
    const current = makeJob({ status: 'running', settings: preset });
    expect(calculateRemainingEstimate([sample, { ...sample, id: 'second' }], current)).toBeNull();
  });
  it('uses the durations of the same workflow with a range and sample count', () => {
    const sample = makeJob({ startedAt: 1000, completedAt: 21000 });
    const current = makeJob({ status: 'queued' });
    const result = calculateRemainingEstimate([sample, { ...sample, id: 'second' }], current, 1)!;
    expect(result.remainingSeconds).toBe(20);
    expect(result.minSeconds).toBeLessThan(20);
    expect(result.maxSeconds).toBeGreaterThan(20);
    expect(result.queueAheadCount).toBe(1);
    expect(result.sampleCount).toBe(2);
    expect(result.confidence).toBe('low');
  });
  it('counts down with the progress of a running job', () => {
    const samples = [10, 20, 30, 40, 50].map((seconds, i) =>
      makeJob({ id: `s${i}`, startedAt: 1000, completedAt: 1000 + seconds * 1000 }),
    );
    const current = makeJob({ status: 'running', progress: 50 });
    const result = calculateRemainingEstimate(samples, current)!;
    expect(result.remainingSeconds).toBe(15);
    expect(result.confidence).toBe('medium');
  });
  it('counts only the running and earlier queued jobs of the same server', () => {
    const current = makeJob({ id: 'current', status: 'queued', createdAt: 20 });
    const earlier = makeJob({ id: 'earlier', status: 'queued', createdAt: 10 });
    const later = makeJob({ id: 'later', status: 'queued', createdAt: 30 });
    const running = makeJob({ id: 'running', status: 'running' });
    expect(
      jobsAhead([current, earlier, later, running, { ...earlier, base: 'other' }], current).map(
        (j) => j.id,
      ),
    ).toEqual(['earlier', 'running']);
    expect(jobsAhead([current], running)).toEqual([]);
  });
});
