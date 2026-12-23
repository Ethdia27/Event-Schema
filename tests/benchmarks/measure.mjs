/** Collects results and prints them as they come in. */
export class Report {
  sections = [];

  section(name, about) {
    this.sections.push({ name, about, rows: [] });
    console.log(`\n${name}\n${about}\n`);
    console.log(`${'per second'.padStart(12)}${'median'.padStart(11)}${'p99'.padStart(11)}`);
  }

  add(name, { times, perCall = 1, seconds }) {
    times.sort((a, b) => a - b);
    const at = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
    // Sequential work is as fast as its median. Parallel work is counted against the clock.
    const row = {
      name,
      perSecond: seconds ? (times.length * perCall) / seconds : (perCall * 1000) / at(0.5),
      medianMs: at(0.5),
      p99Ms: at(0.99),
      samples: times.length,
    };
    this.sections.at(-1).rows.push(row);
    console.log(
      `${rounded(row.perSecond).padStart(12)}${duration(row.medianMs).padStart(11)}${duration(row.p99Ms).padStart(11)}  ${name}`,
    );
  }
}

const rounded = (n) => (n >= 100 ? Math.round(n).toLocaleString('en') : n.toPrecision(3));
const duration = (ms) =>
  ms >= 1000
    ? `${(ms / 1000).toFixed(2)} s`
    : ms >= 1
      ? `${ms.toPrecision(3)} ms`
      : `${(ms * 1000).toPrecision(3)} µs`;

/**
 * Runs `work` repeatedly for about `budget` milliseconds, after warming up. Very short work is timed in
 * groups, because reading the clock would otherwise take longer than the work.
 */
export async function repeat(work, { budget = 700, perCall = 1 } = {}) {
  const warm = performance.now();
  let calls = 0;
  while (performance.now() - warm < budget / 3 || calls < 3) {
    await work(calls++);
    if (performance.now() - warm > budget) break;
  }
  const group = Math.max(1, Math.round((0.02 * calls) / (performance.now() - warm)));
  const times = [];
  const start = performance.now();
  while (performance.now() - start < budget || times.length < 5) {
    const before = performance.now();
    for (let i = 0; i < group; i++) await work(calls++);
    times.push((performance.now() - before) / group);
  }
  return { times, perCall };
}

/** The same for functions that do not wait for anything, without the cost of a promise per call. */
export function repeatSync(work, { budget = 700, perCall = 1 } = {}) {
  const warm = performance.now();
  let calls = 0;
  while (performance.now() - warm < budget / 3 || calls < 3) {
    sink = work(calls++);
    if (performance.now() - warm > budget) break;
  }
  const group = Math.max(1, Math.round((0.02 * calls) / (performance.now() - warm)));
  const times = [];
  const start = performance.now();
  while (performance.now() - start < budget || times.length < 5) {
    const before = performance.now();
    for (let i = 0; i < group; i++) sink = work(calls++);
    times.push((performance.now() - before) / group);
  }
  return { times, perCall };
}
// Results end up here, so that the compiler cannot drop work whose result is unused.
export let sink;

/** Keeps `parallel` calls going at the same time. */
export async function hammer(work, { budget = 2000, parallel = 32, perCall = 1 } = {}) {
  let calls = 0;
  const times = [];
  let recording = false;
  let end = performance.now() + budget / 4;
  const worker = async () => {
    while (performance.now() < end) {
      const before = performance.now();
      await work(calls++);
      if (recording) times.push(performance.now() - before);
    }
  };
  const all = () => Promise.all(Array.from({ length: parallel }, worker));
  await all();
  recording = true;
  const start = performance.now();
  end = start + budget;
  await all();
  return { times, perCall, seconds: (performance.now() - start) / 1000 };
}
