import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { CompatibilityReport } from '@eventschema/compatibility';
import { type CompatibilityPolicy, EventSchemaError, formatEventRef } from '@eventschema/core';
import type { GovernanceResult } from '@eventschema/governance';
import type { RegisterInput, SubmissionResult } from '@eventschema/registry';
import { paginate } from '@eventschema/sdk';
import type { Command } from 'commander';
import { createLocalRegistry } from '../backend.js';
import { absolute, CONFIG_FILE, DEFAULT_REGISTRY, isAddress, loadConfig } from '../config.js';
import {
  CheckFailed,
  type CommonFlags,
  collect,
  common,
  createContext,
  type Environment,
  policyOption,
  wholeNumber,
} from '../context.js';
import { reportToGitHub } from '../github.js';
import { inspectSource } from '../inspector.js';
import { type Output, style } from '../output.js';
import {
  bad,
  caution,
  good,
  printChanges,
  printCompatibility,
  printDependencies,
  printFields,
  printGovernance,
  printImpact,
  words,
} from '../report.js';
import { collectSources, readText, type SourceFlags } from '../sources.js';
import { checkSources } from './check.js';

const exists = (path: string): Promise<boolean> =>
  readText(path).then(
    () => true,
    () => false,
  );

export function schemaCommands(program: Command, environment: Environment): void {
  const { cwd } = environment;

  common(program.command('init').description('create a registry and a configuration file in this folder'))
    .option('--server <url>', 'use a registry server instead of a file')
    .action(async (flags: CommonFlags & { server?: string }) => {
      const { out } = await createContext(environment, flags);
      const path = join(cwd, CONFIG_FILE);
      // A configuration in this folder may already say where the registry belongs.
      const existing = (await exists(path)) ? await loadConfig(cwd) : undefined;
      const registry = flags.server ?? flags.registry ?? existing?.registry ?? DEFAULT_REGISTRY;
      const created: string[] = [];
      if (flags.server && !isAddress(flags.server))
        throw new EventSchemaError(
          'INVALID_INPUT',
          '--server expects an address that starts with http:// or https://',
        );
      if (!isAddress(registry) && !(await exists(absolute(cwd, registry)))) {
        await createLocalRegistry(absolute(cwd, registry));
        created.push(registry);
      }
      if (!(await exists(path))) {
        await writeFile(path, `${JSON.stringify({ registry, schemas: [] }, null, 2)}\n`);
        created.push(CONFIG_FILE);
      }
      out.data({ registry, created });
      for (const file of created) out.line(good(`Created ${file}`));
      if (created.length === 0) out.line('Everything exists already.');
      out.line();
      out.line(
        isAddress(registry)
          ? 'Set EVENTSCHEMA_API_KEY, then register a schema:'
          : 'Commit both files. Next, register a schema:',
      );
      out.line(`  eventschema register${existing?.schemas.length ? '' : ' ./schemas/order-created.json'}`);
    });

  common(
    program
      .command('register')
      .description('register schemas, or new versions of them')
      .argument('[files...]', 'schema files; by default those in the configuration'),
  )
    .option('--event <name>', 'event name, if it differs from the file name')
    .option('--namespace <name>', 'namespace of the event')
    .option('--format <format>', 'schema format, if it is not recognised')
    .option('--message <name>', 'message to use from a file with several')
    .option('--all', 'use every message in the file')
    .option('--owner <team>', 'team that owns the event')
    .option('--description <text>', 'what the event means')
    .option('--tag <tags>', 'tags, separated by commas', collect)
    .option('--changelog <text>', 'what changed in this version')
    .addOption(policyOption())
    .option('--dry-run', 'only tell what would happen')
    .action(async (files: string[], flags: CommonFlags & SourceFlags & { dryRun?: boolean }) => {
      const context = await createContext(environment, flags);
      const { out } = context;
      const collected = await collectSources(cwd, context.config, files, flags);
      const backend = await context.open();
      if (flags.dryRun) {
        const results = await checkSources(backend, collected);
        out.data({ dryRun: true, results });
        printChecks(out, results);
        if (results.some((r) => r.outcome === 'would_be_rejected' || r.outcome === 'error'))
          throw new CheckFailed();
        return;
      }
      const registered: Array<{ file: string } & SubmissionResult> = [];
      const failed: Array<{
        file: string;
        event: string | null;
        error: { code: string; message: string; details: unknown };
      }> = [];
      for (const { file, error } of collected.broken) {
        failed.push({
          file,
          event: null,
          error: { code: error.code, message: error.message, details: error.details ?? null },
        });
        out.line(bad(`${file}: ${error.message}`));
      }
      for (const { file, input } of collected.sources) {
        try {
          const result = await backend.schemas.register(input);
          registered.push({ file, ...result });
          printRegistration(out, result);
        } catch (error) {
          // With one file, the error speaks for itself.
          if (!(error instanceof EventSchemaError) || (files.length === 1 && !isRefusal(error))) throw error;
          failed.push({
            file,
            event: input.event,
            error: { code: error.code, message: error.message, details: error.details ?? null },
          });
          printRefusal(out, input, error);
        }
      }
      out.data({ registered, failed });
      if (failed.length > 0) throw new CheckFailed();
    });

  common(
    program
      .command('check')
      .description('tell what registering the schemas would do, for pull requests')
      .argument('[files...]', 'schema files; by default those in the configuration'),
  )
    .option(
      '--base <revision>',
      'compare with the registry file at this git revision, for example origin/main',
    )
    .option('--event <name>', 'event name, for a single file')
    .option('--namespace <name>', 'namespace of the events')
    .option('--format <format>', 'schema format')
    .option('--message <name>', 'message to use from a file with several')
    .option('--all', 'use every message in the file')
    .option('--strict', 'also fail when an approval would be needed')
    .option('--github', 'mark problems in the pull request when running in GitHub Actions')
    .action(
      async (files: string[], flags: CommonFlags & SourceFlags & { strict?: boolean; github?: boolean }) => {
        const context = await createContext(environment, flags);
        const { out } = context;
        const sources = await collectSources(cwd, context.config, files, flags);
        const backend = await context.open();
        const results = await checkSources(backend, sources);
        const failing = results.filter(
          (r) =>
            r.outcome === 'would_be_rejected' ||
            r.outcome === 'error' ||
            (flags.strict && r.outcome === 'would_need_approval'),
        );
        out.data({ passed: failing.length === 0, comparedWith: backend.location, results });
        printChecks(out, results);
        out.line(style(`Compared with ${backend.location}`, 'dim'));
        if (flags.github)
          await reportToGitHub(results, {
            cwd,
            env: environment.env,
            write: (text) => void environment[flags.json ? 'stderr' : 'stdout'].write(text),
          });
        if (failing.length > 0) throw new CheckFailed();
      },
    );

  common(program.command('list').description('list schemas'))
    .option('--search <text>', 'words in name, description, owner or tags')
    .option('--namespace <name>', 'only this namespace')
    .option('--format <format>', 'only this format')
    .option('--owner <team>', 'only this owner')
    .option('--tag <tag>', 'only this tag')
    .option('--limit <number>', 'how many to show', wholeNumber, 200)
    .action(
      async ({
        search,
        limit,
        json,
        registry,
        ...filter
      }: CommonFlags & {
        search?: string;
        limit: number;
        namespace?: string;
        format?: string;
        owner?: string;
        tag?: string;
      }) => {
        const { out, open } = await createContext(environment, {
          ...(json ? { json } : {}),
          ...(registry ? { registry } : {}),
        });
        const backend = await open();
        const schemas = [];
        let more = false;
        for await (const schema of paginate((page) =>
          backend.schemas.list({ ...page, ...filter, ...(search ? { text: search } : {}) }),
        )) {
          if (schemas.length === limit) {
            more = true;
            break;
          }
          schemas.push(schema);
        }
        out.data({ schemas, more });
        if (schemas.length === 0) return out.line('No schemas found.');
        out.table(
          ['EVENT', 'VERSION', 'FORMAT', 'POLICY', 'OWNER', 'STATUS'],
          schemas.map((s) => [
            formatEventRef(s),
            s.latestVersion === null ? null : `v${s.latestVersion}`,
            s.format,
            s.compatibilityPolicy,
            s.owner,
            s.status === 'deprecated' ? style('deprecated', 'yellow') : s.status,
          ]),
        );
        if (more) out.line(style(`  Only the first ${limit} are shown. See --limit.`, 'dim'));
      },
    );

  common(
    program
      .command('inspect')
      .description('show an event with its fields, versions and services, or a schema file')
      .argument('<event|file>'),
  )
    .option('--version <number>', 'version to show', wholeNumber)
    .action(async (target: string, flags: CommonFlags & { version?: number }) => {
      const { out, open } = await createContext(environment, flags);
      const path = resolve(cwd, target);
      if (/[\\/.]/.test(target) && (await exists(path))) {
        const inspection = inspectSource(await readText(path, target), target);
        out.data(inspection);
        out.line(`${style(inspection.name ?? target, 'bold')}  ${inspection.format}`);
        if (inspection.description) out.line(inspection.description);
        out.line();
        printFields(out, inspection.fields);
        for (const d of inspection.diagnostics) out.line(caution(`${d.path || '(root)'}: ${d.message}`));
        if (inspection.entries.length > 1)
          out.line(`\nMessages in this file: ${inspection.entries.map((e) => e.name).join(', ')}`);
        return;
      }
      const backend = await open();
      const [event, detail] = await Promise.all([
        backend.events.get(target),
        backend.schemas.version(target, flags.version ?? 'latest'),
      ]);
      out.data({ ...event, version: detail.version, fields: detail.fields, diagnostics: detail.diagnostics });
      const { schema, version } = detail;
      out.line(
        `${style(formatEventRef(schema), 'bold')} v${version.version}  ${schema.format}  ${version.state === 'published' ? '' : style(words(version.state), 'yellow')}`,
      );
      if (schema.description) out.line(schema.description);
      out.line(
        style(`Owner ${schema.owner ?? '-'}, policy ${schema.compatibilityPolicy}, id ${schema.id}`, 'dim'),
      );
      if (version.deprecation)
        out.line(caution(`Deprecated: ${version.deprecation.message || 'no reason given'}`));
      out.line();
      printFields(out, detail.fields);
      out.line();
      out.table(
        ['VERSION', 'STATE', 'CREATED', 'BY', 'CHANGE'],
        event.versions.map((v) => [
          `v${v.version}`,
          words(v.state),
          v.createdAt.slice(0, 10),
          v.createdBy,
          v.changelog,
        ]),
      );
      const services = [...event.producers, ...event.consumers];
      out.line();
      if (services.length > 0) printDependencies(out, services);
      else out.line(style('  No service is known to produce or consume this event.', 'dim'));
    });

  common(program.command('diff').description('show what changed between two versions').argument('<event>'))
    .option('--from <version>', 'older version', wholeNumber)
    .option('--to <version>', 'newer version; the latest by default', wholeNumber)
    .action(async (event: string, flags: CommonFlags & { from?: number; to?: number }) => {
      const { out, open } = await createContext(environment, flags);
      const backend = await open();
      const to = flags.to ?? (await backend.schemas.get(event)).latestVersion;
      const from = flags.from ?? (to === null ? null : to - 1);
      if (to === null || !from)
        throw new EventSchemaError(
          'INVALID_INPUT',
          `${event} has only one version, so there is nothing to compare`,
        );
      const diff = await backend.schemas.diff(event, from, to);
      out.data(diff);
      out.line(
        `${style(event, 'bold')}  v${from} → v${to}: ${diff.changes.length === 0 ? 'no difference in structure' : `${diff.changes.length} ${diff.changes.length === 1 ? 'change' : 'changes'}`}`,
      );
      if (diff.changes.length > 0)
        out.line(style(`  backward ${diff.backward}, forward ${diff.forward}`, 'dim'));
      printChanges(out, diff.changes);
    });

  common(
    program
      .command('compatibility')
      .description('check a version or a file against earlier versions')
      .argument('<event>'),
  )
    .option('--version <number>', 'version to check; the latest by default', wholeNumber)
    .option('--file <path>', 'check this file instead of a registered version')
    .addOption(policyOption())
    .action(
      async (
        event: string,
        flags: CommonFlags & { version?: number; file?: string; policy?: CompatibilityPolicy },
      ) => {
        const { out, open } = await createContext(environment, flags);
        const source =
          flags.file === undefined ? {} : { source: await readText(resolve(cwd, flags.file), flags.file) };
        const report = await (await open()).schemas.checkCompatibility(event, {
          ...source,
          ...(flags.version ? { version: flags.version } : {}),
          ...(flags.policy ? { policy: flags.policy } : {}),
        });
        out.data(report);
        printCompatibility(out, report);
        if (!report.compatible) throw new CheckFailed();
      },
    );

  common(
    program
      .command('impact')
      .description('show which services a version or a file would affect')
      .argument('<event>'),
  )
    .option('--version <number>', 'version to analyse; the latest by default', wholeNumber)
    .option('--file <path>', 'analyse this file instead of a registered version')
    .option('--environment <name>', 'only services in this environment')
    .option('--fail-on-breaking', 'exit with code 1 if a service would break')
    .action(
      async (
        event: string,
        flags: CommonFlags & {
          version?: number;
          file?: string;
          environment?: string;
          failOnBreaking?: boolean;
        },
      ) => {
        const { out, open } = await createContext(environment, flags);
        const source =
          flags.file === undefined ? {} : { source: await readText(resolve(cwd, flags.file), flags.file) };
        const report = await (await open()).events.impact(event, {
          ...source,
          ...(flags.version ? { version: flags.version } : {}),
          ...(flags.environment ? { environment: flags.environment } : {}),
        });
        out.data(report);
        printImpact(out, report);
        if (flags.failOnBreaking && report.status === 'breaking') throw new CheckFailed();
      },
    );

  common(
    program
      .command('generate')
      .description('generate types: typescript, zod, python, go or java')
      .argument('<language>')
      .argument('<event>'),
  )
    .option('--version <number>', 'version to generate for; the latest by default', wholeNumber)
    .option('--out <folder>', 'write files here instead of printing them')
    .option('--package <name>', 'package name, for Go and Java')
    .option('--check', 'only compare with the files in the folder, and exit with code 1 if they differ')
    .action(
      async (
        language: string,
        event: string,
        flags: CommonFlags & { version?: number; out?: string; package?: string; check?: boolean },
      ) => {
        const { out, open } = await createContext(environment, flags);
        if (flags.check && !flags.out)
          throw new EventSchemaError('INVALID_INPUT', '--check needs --out, the folder with the files');
        const result = await (await open()).schemas.generate(event, language, {
          ...(flags.version ? { version: flags.version } : {}),
          ...(flags.package ? { package: flags.package } : {}),
        });
        if (!flags.out) {
          if (out.json) return out.data(result);
          for (const file of result.files) {
            if (result.files.length > 1) out.line(style(`// ${file.path}`, 'dim'));
            out.raw(file.content);
          }
          for (const note of result.notes) environment.stderr.write(`note: ${note}\n`);
          return;
        }
        const changed: string[] = [];
        for (const { path, content } of result.files) {
          const target = resolve(cwd, flags.out, path);
          if ((await readText(target).catch(() => undefined)) === content) continue;
          changed.push(join(flags.out, path));
          if (flags.check) continue;
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content);
        }
        out.data({
          language,
          rootType: result.rootType,
          files: result.files.map((f) => join(flags.out!, f.path)),
          changed,
          notes: result.notes,
        });
        for (const file of changed)
          out.line(flags.check ? bad(`${file} is out of date`) : good(`Wrote ${file}`));
        if (changed.length === 0) out.line(good('Everything is up to date.'));
        for (const note of result.notes) out.line(style(wrapNote(note), 'dim'));
        if (flags.check && changed.length > 0) throw new CheckFailed();
      },
    );

  common(
    program
      .command('deprecate')
      .description('mark an event, or one of its versions, as deprecated')
      .argument('<event>'),
  )
    .option('--version <number>', 'only this version', wholeNumber)
    .option('--message <text>', 'why, and what to use instead')
    .option('--sunset <date>', 'when it will stop being supported, for example 2027-01-31')
    .option('--replacement <version>', 'version that replaces it', wholeNumber)
    .action(
      async (
        event: string,
        flags: CommonFlags & { version?: number; message?: string; sunset?: string; replacement?: number },
      ) => {
        const { out, open } = await createContext(environment, flags);
        const sunset = flags.sunset === undefined ? undefined : new Date(flags.sunset);
        if (sunset && Number.isNaN(sunset.getTime()))
          throw new EventSchemaError('INVALID_INPUT', `"${flags.sunset}" is not a date`);
        const input = {
          ...(flags.message ? { message: flags.message } : {}),
          ...(sunset ? { sunsetAt: sunset.toISOString() } : {}),
        };
        const backend = await open();
        const result = flags.version
          ? await backend.schemas.deprecateVersion(event, flags.version, {
              ...input,
              ...(flags.replacement ? { replacementVersion: flags.replacement } : {}),
            })
          : await backend.schemas.deprecate(event, input);
        out.data(result);
        out.line(good(`${event}${flags.version ? ` v${flags.version}` : ''} is deprecated`));
      },
    );
}

const wrapNote = (note: string): string => `  note: ${note}`;
const isRefusal = (error: EventSchemaError): boolean =>
  error.code === 'COMPATIBILITY_VIOLATION' || error.code === 'GOVERNANCE_VIOLATION';

function printRegistration(
  out: Output,
  { schema, version, created, compatibility, governance, approval }: SubmissionResult,
): void {
  const name = `${formatEventRef(schema)} v${version.version}`;
  if (!created) {
    out.line(good(`${name} is registered already`));
    return;
  }
  out.line(approval ? caution(`${name} waits for approval (${approval.id})`) : good(`Registered ${name}`));
  printGovernance(out, governance);
  if (compatibility && compatibility.status !== 'compatible' && compatibility.changes.length > 0)
    printChanges(out, compatibility.changes);
}

function printRefusal(out: Output, input: RegisterInput, error: EventSchemaError): void {
  const { compatibility, governance } = (error.details ?? {}) as {
    compatibility?: CompatibilityReport;
    governance?: GovernanceResult;
  };
  out.line(bad(`${input.event} was not registered: ${error.message}`));
  if (compatibility) printCompatibility(out, compatibility);
  if (governance) printGovernance(out, governance);
  if (error.hint && !governance) out.line(`  → ${error.hint}`);
}

function printChecks(out: Output, results: Awaited<ReturnType<typeof checkSources>>): void {
  for (const { file, event, outcome, version, proposal, reasons } of results) {
    const name = `${event ?? file}${version ? ` v${version}` : ''}`;
    if (outcome === 'unchanged') out.line(good(`${name} is registered already`));
    else if (outcome === 'would_publish') out.line(good(`${name} would be published`));
    else if (outcome === 'would_need_approval')
      out.line(caution(`${name} would need approval: ${reasons.join(' ')}`));
    else if (outcome === 'would_be_rejected') out.line(bad(`${name} would be rejected`));
    else out.line(bad(`${file}: ${reasons.join(' ')}`));
    if (outcome === 'unchanged' || !proposal) continue;
    printGovernance(out, proposal.governance);
    if (proposal.compatibility && proposal.compatibility.changes.length > 0)
      printCompatibility(out, proposal.compatibility);
  }
}
