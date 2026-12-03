// Where a job's files live. The local stand-in points these at folders on this machine, so the same code finds
// them here and on Starwish.
import { join } from 'node:path';

/** For the job program and for scripts under run_command. On Starwish the roots are /job and /agent. */
export function jobPaths(env = process.env) {
  const job = env.AGENT_JOB_ROOT || '/job';
  const agent = env.AGENT_ROOT || '/agent';
  return { job, agent, work: join(job, 'work'), output: join(job, 'output'), toolOutput: join(job, 'tool-output') };
}

/**
 * For a tool's own program. `files` is the job's folder, read-only to a tool on Starwish; `output` is the folder
 * this call writes into, and is undefined outside a tool call.
 */
export function toolPaths(env = process.env) {
  return { files: env.AGENT_JOB_FILES || '/job/files', output: env.STARWISH_OUTPUT_DIR };
}
