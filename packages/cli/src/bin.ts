#!/usr/bin/env node
import { run } from './run.js';

const { stdin, stdout, stderr, env } = process;
// A reader such as `head` may close the pipe early. That only loses output: the command still finishes
// its work, and a failed check still ends with its own exit code.
stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
});
process.exitCode = await run(process.argv.slice(2), { cwd: process.cwd(), env, stdin, stdout, stderr });
