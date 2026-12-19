// Usage: node scripts/build.ts, as `npm run build`.
//
// Bundles `src/bin.ts`, `test-inventory` and `oxc-parser`'s WASI binding into a self-contained `dist/bin.js` plus
// `dist/parser.wasm32-wasip1.wasm`, so the action runs offline on every runner OS with no `npm ci` or `node_modules`.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const require = createRequire(import.meta.url);

const corePkg = require('test-inventory/package.json') as { version: string };
const oxcPkg = require('oxc-parser/package.json') as { version: string };
const wasiPkgPath = require.resolve('@oxc-parser/binding-wasm32-wasip1/package.json');
const wasiPkg = JSON.parse(readFileSync(wasiPkgPath, 'utf8')) as { version: string };
if (oxcPkg.version !== wasiPkg.version) {
  throw new Error(
    `oxc-parser (${oxcPkg.version}) and @oxc-parser/binding-wasm32-wasip1 (${wasiPkg.version}) must match.`,
  );
}

const oxcWasmEntry = require.resolve('oxc-parser/src-js/wasm.js');
const wasiDir = path.dirname(wasiPkgPath);
const wasiRequire = createRequire(wasiPkgPath);
const emnapiCoreEntry = wasiRequire.resolve('@emnapi/core');
const emnapiRuntimeEntry = wasiRequire.resolve('@emnapi/runtime');
const wasiBrowserEntry = path.join(wasiDir, 'parser.wasip1-browser.js');
const wasmArtifact = path.join(wasiDir, 'parser.wasm32-wasip1.wasm');

const FETCH_WASM_BLOCK =
  /const __wasmUrl = new URL\('\.\/parser\.wasm32-wasip1\.wasm', import\.meta\.url\)\.href[\s\S]*?const __wasmFile = await __wasmResponse\.arrayBuffer\(\)/;

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const result = await esbuild.build({
  absWorkingDir: root,
  entryPoints: ['src/bin.ts'],
  outfile: 'dist/bin.js',
  bundle: true,
  platform: 'node',
  target: 'node22.12',
  format: 'esm',
  legalComments: 'inline',
  write: false,
  banner: {
    js: "import { createRequire as __bundleCreateRequire } from 'node:module'; const require = __bundleCreateRequire(import.meta.url);",
  },
  plugins: [
    {
      name: 'wasm-oxc-and-version',
      setup(build) {
        build.onResolve({ filter: /^oxc-parser$/ }, () => ({ path: oxcWasmEntry }));
        build.onResolve({ filter: /^@oxc-parser\/binding-wasm32-wasip1$/ }, () => ({ path: wasiBrowserEntry }));
        build.onResolve({ filter: /^@emnapi\/core$/ }, () => ({ path: emnapiCoreEntry }));
        build.onResolve({ filter: /^@emnapi\/runtime$/ }, () => ({ path: emnapiRuntimeEntry }));
        build.onLoad({ filter: /parser\.wasip1-browser\.js$/ }, (args) => {
          const source = readFileSync(args.path, 'utf8');
          if (!FETCH_WASM_BLOCK.test(source)) {
            throw new Error('Expected WASI fetch loader block in @oxc-parser/binding-wasm32-wasip1.');
          }
          const contents = [
            "import { readFileSync as __readWasmFileSync } from 'node:fs';",
            source.replace(
              FETCH_WASM_BLOCK,
              "const __wasmFile = __readWasmFileSync(new URL('./parser.wasm32-wasip1.wasm', import.meta.url))",
            ),
          ].join('\n');
          return { contents, loader: 'js' };
        });
        build.onLoad({ filter: /test-inventory[\\/]package\.json$/ }, () => ({
          contents: JSON.stringify({ version: corePkg.version }),
          loader: 'json',
        }));
        build.onLoad({ filter: /test-inventory[\\/]dist[\\/]version\.js$/ }, () => ({
          contents: `export const toolVersion = ${JSON.stringify(corePkg.version)};\n`,
          loader: 'js',
        }));
      },
    },
  ],
});

const output = result.outputFiles[0].text.replaceAll('\r\n', '\n');
writeFileSync(path.join(dist, 'bin.js'), output);
copyFileSync(wasmArtifact, path.join(dist, 'parser.wasm32-wasip1.wasm'));
