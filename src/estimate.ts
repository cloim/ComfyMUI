import type { Job } from './domain';

export type EstimateResult = {
  remainingSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  queueAheadCount: number;
  sampleCount: number;
  confidence: 'low' | 'medium';
};

export function getJobDurationMs(job: Job): number | null {
  // Queue time must not inflate the measured generation duration.
  if (job.status !== 'complete' || !job.startedAt || !job.completedAt) return null;
  const duration = job.completedAt - job.startedAt;
  return duration > 0 ? duration : null;
}

export function jobsAhead(jobs: Job[], current: Job): Job[] {
  if (current.status !== 'queued') return [];
  return jobs.filter(
    (job) =>
      job.id !== current.id &&
      job.base === current.base &&
      (job.status === 'running' || (job.status === 'queued' && job.createdAt < current.createdAt)),
  );
}

// A workflow decides its own model, size and steps, so earlier runs of the same workflow
// on the same server are the measure. Their durations are compared as they are.
export function calculateRemainingEstimate(
  historyJobs: Job[],
  currentJob: Job,
  queueAheadCount = 0,
): EstimateResult | null {
  const name = currentJob.settings.workflowName;
  if (!['submitting', 'queued', 'running'].includes(currentJob.status) || !name) return null;
  const samples = historyJobs
    .filter((job) => {
      const duration = getJobDurationMs(job);
      return (
        job.id !== currentJob.id &&
        job.base === currentJob.base &&
        job.settings.workflowName === name &&
        Boolean(job.video) === Boolean(currentJob.video) &&
        duration !== null &&
        duration >= 1000 &&
        duration <= 3600000
      );
    })
    .sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0))
    .slice(0, 20);
  if (samples.length < 2) return null;
  const durations = samples.map((job) => getJobDurationMs(job)! / 1000).sort((a, b) => a - b);
  const median =
    durations.length % 2
      ? durations[Math.floor(durations.length / 2)]
      : (durations[durations.length / 2 - 1] + durations[durations.length / 2]) / 2;
  const q1 = durations[Math.floor((durations.length - 1) * 0.25)];
  const q3 = durations[Math.ceil((durations.length - 1) * 0.75)];
  const progress =
    currentJob.status === 'running' ? Math.min(99, Math.max(0, currentJob.progress)) / 100 : 0;
  const left = 1 - progress;
  return {
    remainingSeconds: Math.max(1, Math.round(median * left)),
    minSeconds: Math.max(1, Math.floor(Math.min(q1, median * 0.8) * left)),
    maxSeconds: Math.max(2, Math.ceil(Math.max(q3, median * 1.25) * left)),
    queueAheadCount,
    sampleCount: samples.length,
    confidence: samples.length >= 5 ? 'medium' : 'low',
  };
}
