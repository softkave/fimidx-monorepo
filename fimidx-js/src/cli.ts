#!/usr/bin/env node

import {Command, Option} from 'commander';
import {kDefaultServerURL} from './constants.js';
import {
  createRealtimeKeyCli,
  deleteRealtimeKeyCli,
  formatRealtimeKeys,
  kRealtimeKidEnvName,
  kRealtimePrivateKeyEnvName,
  listRealtimeKeysCli,
  setRealtimeKeyStatusCli,
} from './node/realtimeKeys.js';
import {uploadSourceMaps} from './node/uploadSourceMaps.js';
import {getVersion} from './version.js';

const program = new Command();

program
  .name('fimidx')
  .description('Fimidx CLI')
  // Do not use `--version` here: `source-maps upload` needs `--version
  // <release>` for the bundle/release id; Commander would treat it as the root
  // version flag and exit early.
  .version(
    await getVersion('0.0.0'),
    '-V, --cli-version',
    'output the CLI version',
  );

const sourceMaps = program
  .command('source-maps')
  .description('Source map operations');

sourceMaps
  .command('upload')
  .description('Upload source maps (folder or zip) for a project')
  .requiredOption('--client-token <token>', 'Fimidx client token')
  .requiredOption('--project-id <id>', 'Project ID')
  .requiredOption('--repo <repo>', 'Repo identifier')
  .requiredOption('--version <version>', 'Version')
  .requiredOption('--path <path>', 'Path to folder or zip file')
  .option('--server-url <url>', 'Fimidx API base URL', kDefaultServerURL)
  .option(
    '--fimidara-url <url>',
    'fimidara API base URL (e.g. https://api.fimidara.com)',
  )
  .action(
    async (opts: {
      clientToken: string;
      projectId: string;
      repo: string;
      version: string;
      path: string;
      serverUrl?: string;
      fimidaraUrl?: string;
    }) => {
      try {
        await uploadSourceMaps({
          clientToken: opts.clientToken,
          projectId: opts.projectId,
          repo: opts.repo,
          version: opts.version,
          inputPath: opts.path,
          serverUrl: opts.serverUrl,
          fimidaraUrl: opts.fimidaraUrl,
        });
        console.log('Upload complete.');
      } catch (err) {
        console.error(err);
        process.exit(1);
      }
    },
  );

interface IRealtimeKeyCommandOpts {
  clientToken: string;
  projectId: string;
  serverUrl?: string;
}

function withRealtimeKeyOptions(command: Command) {
  return command
    .addOption(
      new Option('--client-token <token>', 'Fimidx client token')
        .env('FIMIDX_CLIENT_TOKEN')
        .makeOptionMandatory(),
    )
    .addOption(
      new Option('--project-id <id>', 'Project ID')
        .env('FIMIDX_PROJECT_ID')
        .makeOptionMandatory(),
    )
    .addOption(
      new Option('--server-url <url>', 'Fimidx API base URL')
        .env('FIMIDX_SERVER_URL')
        .default(kDefaultServerURL),
    );
}

function runOrExit(fn: () => Promise<void>) {
  return fn().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

const realtimeKeys = program
  .command('realtime')
  .description('Realtime operations')
  .command('keys')
  .description(
    'Manage realtime signing keys (needs a client token with realtime:configure)',
  );

withRealtimeKeyOptions(
  realtimeKeys
    .command('create')
    .description('Generate a key pair locally and register only the public key')
    .requiredOption('--name <name>', 'Key name, e.g. prod-2026-12')
    .option(
      '--env-file <path>',
      `Write ${kRealtimeKidEnvName} and ${kRealtimePrivateKeyEnvName} to this dotenv file instead of printing them`,
    )
    .option(
      '--allowed-origin <origin...>',
      'Browser origins allowed to connect, e.g. https://app.example.com',
    )
    .option('--allow-no-origin', 'Allow connections without an Origin header')
    .option('--issuer <issuer>', 'Token issuer (default fimidx:project:<id>)'),
).action(
  (
    opts: IRealtimeKeyCommandOpts & {
      name: string;
      envFile?: string;
      allowedOrigin?: string[];
      allowNoOrigin?: boolean;
      issuer?: string;
    },
  ) =>
    runOrExit(async () => {
      const {key, privateKey} = await createRealtimeKeyCli({
        ...opts,
        allowedOrigins: opts.allowedOrigin,
      });
      if (opts.envFile) {
        console.log(
          `Created key ${key.kid}; wrote ${kRealtimeKidEnvName} and ${kRealtimePrivateKeyEnvName} to ${opts.envFile}.`,
        );
      } else {
        console.error(
          `Created key ${key.kid}. Store the private key in your server's secrets; it can't be shown again.`,
        );
        console.log(`${kRealtimeKidEnvName}=${key.kid}`);
        console.log(`${kRealtimePrivateKeyEnvName}=${privateKey}`);
      }
    }),
);

withRealtimeKeyOptions(
  realtimeKeys.command('list').description('List the project realtime keys'),
).action((opts: IRealtimeKeyCommandOpts) =>
  runOrExit(async () => {
    console.log(formatRealtimeKeys(await listRealtimeKeysCli(opts)));
  }),
);

for (const [name, status, description] of [
  [
    'disable',
    'disabled',
    'Stop accepting tokens signed with a key and close its connections',
  ],
  ['enable', 'active', 'Accept tokens signed with a disabled key again'],
] as const) {
  withRealtimeKeyOptions(
    realtimeKeys
      .command(name)
      .description(description)
      .argument('<key>', 'Key ID or kid'),
  ).action((key: string, opts: IRealtimeKeyCommandOpts) =>
    runOrExit(async () => {
      const updated = await setRealtimeKeyStatusCli({...opts, key, status});
      console.log(`Key ${updated.kid} is now ${updated.status}.`);
    }),
  );
}

withRealtimeKeyOptions(
  realtimeKeys
    .command('delete')
    .description('Delete a disabled key')
    .argument('<key>', 'Key ID or kid')
    .option('--force', 'Delete even if the key is still active'),
).action((key: string, opts: IRealtimeKeyCommandOpts & {force?: boolean}) =>
  runOrExit(async () => {
    const deleted = await deleteRealtimeKeyCli({...opts, key});
    console.log(`Deleted key ${deleted.kid}.`);
  }),
);

program.parse();
