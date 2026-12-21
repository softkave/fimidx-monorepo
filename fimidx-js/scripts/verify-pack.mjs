#!/usr/bin/env node
/**
 * Packs fimidx (run `npm run compile` first), installs the tarball into a
 * scratch consumer and checks the Node, browser and TypeScript entry points
 * the way an app would use them. Needs network access for `npm install`.
 */
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const packageDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const work = mkdtempSync(path.join(os.tmpdir(), 'fimidx-pack-'));
const keep = process.argv.includes('--keep');

function run(command, args, cwd) {
  return execFileSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });
}

function step(name) {
  console.log(`- ${name}`);
}

try {
  step('npm pack');
  const tarball = run(
    'npm',
    ['pack', '--silent', '--pack-destination', work],
    packageDir,
  )
    .trim()
    .split('\n')
    .pop();
  const files = run('tar', ['-tzf', path.join(work, tarball)], work)
    .trim()
    .split('\n');
  for (const unwanted of ['__tests__', 'testUtils', '/src/', '.env']) {
    if (files.some(f => f.includes(unwanted))) {
      throw new Error(`Tarball includes ${unwanted} files`);
    }
  }

  step('install into a scratch consumer');
  writeFileSync(
    path.join(work, 'package.json'),
    JSON.stringify({
      name: 'fimidx-pack-consumer',
      private: true,
      type: 'module',
      dependencies: {fimidx: `file:./${tarball}`},
      devDependencies: {
        esbuild: '^0.25.0',
        typescript: '^5.8.3',
        '@types/node': '^22.7.5',
      },
    }),
  );
  run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], work);

  step('Node: root, realtime and realtime/server entry points');
  writeFileSync(
    path.join(work, 'node-check.mjs'),
    `
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {FimidxEndpoints, uploadSourceMaps} from 'fimidx';
import {createRealtimeClient, defineRealtimeEvents} from 'fimidx/realtime';
import {generateRealtimeKeyPair, mintRealtimeToken, createRealtimeTokenRoute} from 'fimidx/realtime/server';

assert.equal(typeof uploadSourceMaps, 'function', 'node entry exports node helpers');
assert.equal(typeof createRealtimeClient, 'function');
assert.equal(typeof defineRealtimeEvents, 'function');
assert.equal(typeof createRealtimeTokenRoute, 'function');

const {privateKey} = generateRealtimeKeyPair();
const minted = mintRealtimeToken({privateKey, kid: 'k1', projectId: 'p1'}, {
  sub: 'u1',
  grants: [{room: 'doc:*', ops: ['subscribe']}],
});
assert.equal(minted.claims.pid, 'p1');
assert.equal(minted.token.split('.').length, 3);

let seen;
const server = createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', () => {
    seen = {method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body)};
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({results: [{room: 'doc:1', status: 'published', epoch: 'e', seq: '1'}]}));
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const sdk = new FimidxEndpoints({
  authToken: 'token-1',
  serverURL: 'http://127.0.0.1:' + server.address().port + '/api',
});
const {results} = await sdk.realtime.publish({
  projectId: 'p1',
  messages: [{room: 'doc:1', event: 'server.saved', data: {v: 1}}],
});
server.close();
assert.equal(results[0].seq, '1');
assert.equal(seen.method, 'POST');
assert.equal(seen.url, '/api/realtime/publish');
assert.equal(seen.auth, 'Bearer token-1');
assert.deepEqual(seen.body.messages[0].data, {v: 1});
console.log('  node ok');
`,
  );
  process.stdout.write(run('node', ['node-check.mjs'], work));

  step('Browser: bundle root and realtime with esbuild');
  const esbuild = createRequire(path.join(work, 'package.json'))('esbuild');
  writeFileSync(
    path.join(work, 'browser-entry.js'),
    `
import {FimidxEndpoints} from 'fimidx';
import {createRealtimeClient} from 'fimidx/realtime';
globalThis.check = [FimidxEndpoints, createRealtimeClient];
`,
  );
  const bundle = await esbuild.build({
    absWorkingDir: work,
    entryPoints: ['browser-entry.js'],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  const code = bundle.outputFiles[0].text;
  if (/\bfrom\s*["']node:|require\(["']node:/.test(code)) {
    throw new Error('Browser bundle references Node built-ins');
  }
  if (code.includes('mintRealtimeToken')) {
    throw new Error('Browser bundle includes signing code');
  }
  if (/\bfrom\s*["']react["']|require\(["']react["']\)/.test(code)) {
    throw new Error('Browser bundle pulled in react without the hooks entry');
  }
  console.log(
    `  browser ok (${Math.round(code.length / 1024)} KiB unminified)`,
  );

  step('Browser: realtime/server stays server-only');
  writeFileSync(
    path.join(work, 'browser-server.js'),
    "import {mintRealtimeToken} from 'fimidx/realtime/server'; globalThis.x = mintRealtimeToken;",
  );
  const leaked = await esbuild
    .build({
      absWorkingDir: work,
      entryPoints: ['browser-server.js'],
      bundle: true,
      platform: 'browser',
      write: false,
      logLevel: 'silent',
    })
    .then(
      () => true,
      () => false,
    );
  if (leaked) {
    throw new Error('fimidx/realtime/server resolved for a browser build');
  }

  step('TypeScript: declarations under nodenext');
  writeFileSync(
    path.join(work, 'types-check.ts'),
    `
import {FimidxEndpoints, type PublishRealtimeArgs, type RealtimeRule} from 'fimidx';
import {createRealtimeClient, type RealtimeStatus} from 'fimidx/realtime';
import {mintRealtimeToken} from 'fimidx/realtime/server';

const args: PublishRealtimeArgs = {projectId: 'p', messages: [{room: 'doc:1', event: 'x'}]};
const sdk = new FimidxEndpoints({authToken: 't'});
const pending: Promise<{results: unknown[]}> = sdk.realtime.publish(args);
const rule = null as unknown as RealtimeRule;
const pattern: string = rule.pattern;
const client = createRealtimeClient({url: 'wss://x', getToken: async () => 't'});
const status: RealtimeStatus = client.status;
const token: string = mintRealtimeToken({privateKey: 'k', kid: 'k', projectId: 'p'}, {sub: 's', grants: []}).token;
export {pending, pattern, status, token};
`,
  );
  writeFileSync(
    path.join(work, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ['node'],
        lib: ['es2022', 'dom'],
      },
      files: ['types-check.ts'],
    }),
  );
  run(path.join(work, 'node_modules/.bin/tsc'), ['-p', '.'], work);
  console.log('  types ok');

  step('React: hooks entry works once react is installed (optional peer)');
  run(
    'npm',
    ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error', 'react@^19', '@types/react@^19'],
    work,
  );
  writeFileSync(
    path.join(work, 'react-check.mjs'),
    `
import assert from 'node:assert/strict';
import {RealtimeProvider, useRealtimeRoom, usePresence} from 'fimidx/realtime/react';
assert.equal(typeof RealtimeProvider, 'function');
assert.equal(typeof useRealtimeRoom, 'function');
assert.equal(typeof usePresence, 'function');
console.log('  react entry ok');
`,
  );
  process.stdout.write(run('node', ['react-check.mjs'], work));
  writeFileSync(
    path.join(work, 'react-types.ts'),
    `
import {useRealtimeRoom, useRealtimeEvent, usePresence} from 'fimidx/realtime/react';
import {defineRealtimeEvents} from 'fimidx/realtime';

const events = defineRealtimeEvents({'x.y': {parse: (v: unknown) => v as {n: number}}});
export function useThing(id: string) {
  const room = useRealtimeRoom(\`x:\${id}\`, {events});
  useRealtimeEvent(room, 'x.y', data => data.n.toFixed());
  return usePresence(room).map(m => m.sub);
}
`,
  );
  writeFileSync(
    path.join(work, 'tsconfig.react.json'),
    JSON.stringify({
      compilerOptions: {
        module: 'nodenext',
        moduleResolution: 'nodenext',
        target: 'es2022',
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ['node'],
        lib: ['es2022', 'dom'],
      },
      files: ['react-types.ts'],
    }),
  );
  run(path.join(work, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.react.json'], work);
  const hooksBundle = await esbuild.build({
    absWorkingDir: work,
    stdin: {
      contents: "export * from 'fimidx/realtime/react';",
      resolveDir: work,
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    external: ['react'],
    write: false,
    logLevel: 'silent',
  });
  if (hooksBundle.outputFiles[0].text.includes('node:')) {
    throw new Error('React hooks bundle references Node built-ins');
  }
  console.log('  react types and browser bundle ok');

  console.log('fimidx package verified');
} finally {
  if (keep) {
    console.log(`Kept ${work}`);
  } else {
    rmSync(work, {recursive: true, force: true});
  }
}
