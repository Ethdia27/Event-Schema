#!/usr/bin/env node
import { run } from './run.js';

const { stdin, stdout, stderr, env } = process;
// A reader such as `head` may close the pipe early, which is not an error.
stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});
process.exitCode = await run(process.argv.slice(2), { cwd: process.cwd(), env, stdin, stdout, stderr });
