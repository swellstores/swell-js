// Packs swell-js, installs the tarball into a clean project and type-checks
// consumers under each module resolution mode, with library checking enabled.
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const tsc = join(root, 'node_modules/.bin/tsc');
const dir = mkdtempSync(join(tmpdir(), 'swell-js-types-'));

const consumers = [
  ['nodenext', 'nodenext', 'esm.mts'],
  ['nodenext', 'nodenext', 'cjs.cts'],
  ['nodenext', 'nodenext', 'storefront.cts', ['--exactOptionalPropertyTypes']],
  ['esnext', 'bundler', 'esm.mts'],
  ['esnext', 'bundler', 'bundler.ts'],
  ['commonjs', 'node10', 'bundler.ts'],
  ['commonjs', 'node10', 'cjs.cts'],
  ['commonjs', 'node10', 'storefront.cts', ['--exactOptionalPropertyTypes']],
  ['commonjs', 'node10', 'global.ts', ['--types', 'swell-js']],
];

try {
  execFileSync('npm', ['pack', '--pack-destination', dir], { cwd: root });
  const filename = readdirSync(dir).find((name) => name.endsWith('.tgz'));

  writeFileSync(join(dir, 'package.json'), '{ "private": true }');
  execFileSync(
    'npm',
    ['install', '--no-audit', '--no-fund', '--omit=dev', `./${filename}`],
    { cwd: dir, stdio: 'inherit' },
  );

  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const require = createRequire(import.meta.url);
    for (const load of [specifier => import(specifier), require]) {
      const { createClient } = await load('swell-js/storefront');
      const { withPayments } = await load('swell-js/payments');
      const c = createClient({ storeId: 'store', publicKey: 'pk' }, {
        transport: { type: 'swell-js-5' },
      });
      assert.equal(c.payment, undefined);
      assert.equal(withPayments(c), c);
      assert.equal(typeof c.payment.methods, 'function');
      c.dispose();
      await assert.rejects(c.cart.get(), /disposed/);
    }
  `], { cwd: dir, stdio: 'inherit' });

  for (const [module, moduleResolution, file, extra = []] of consumers) {
    copyFileSync(join(here, file), join(dir, file));
    console.log(
      `tsc --module ${module} --moduleResolution ${moduleResolution} ${file}`,
    );
    execFileSync(
      tsc,
      [
        '--noEmit',
        '--strict',
        '--esModuleInterop',
        '--target',
        'es2022',
        '--module',
        module,
        '--moduleResolution',
        moduleResolution,
        ...extra,
        file,
      ],
      { cwd: dir, stdio: 'inherit' },
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
