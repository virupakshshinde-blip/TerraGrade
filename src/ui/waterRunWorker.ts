// The water run model off the main thread: one run over the strips, or the search for the soak-in rate.
import { calibrateSoak, runSets, type RunInput } from '../core/waterRun';

export type RunJob = { kind: 'run'; input: RunInput; strips: Int16Array; sets: number } | { kind: 'soak'; input: RunInput; hours: number };

self.onmessage = (e: MessageEvent<RunJob>) => {
  const job = e.data, post = (m: unknown) => (self as unknown as Worker).postMessage(m), progress = (p: number) => post({ progress: p });
  post({ result: job.kind === 'run' ? runSets(job.input, job.strips, job.sets, progress) : calibrateSoak(job.input, job.hours, progress) });
};
