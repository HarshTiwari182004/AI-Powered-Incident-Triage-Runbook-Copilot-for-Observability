import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const esbuild = require('../client/node_modules/esbuild/lib/main.js');

const clientDir = path.resolve('client');
const distDir = path.join(clientDir, 'dist');
const assetsDir = path.join(distDir, 'assets');

await fs.rm(distDir, { recursive: true, force: true });
await fs.mkdir(assetsDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(clientDir, 'src/main.jsx')],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'esm',
  outdir: assetsDir,
  entryNames: 'main-[hash]',
  loader: {
    '.js': 'jsx',
    '.jsx': 'jsx',
    '.css': 'css',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  metafile: true,
});

const outputs = Object.keys(result.metafile.outputs);
const jsFile = outputs.find((f) => f.endsWith('.js'));
const cssFile = outputs.find((f) => f.endsWith('.css'));

const jsRel = path.posix.join('/assets', path.basename(jsFile));
const cssRel = cssFile ? path.posix.join('/assets', path.basename(cssFile)) : null;

let html = await fs.readFile(path.join(clientDir, 'index.html'), 'utf8');
html = html.replace(
  '<script type="module" src="/src/main.jsx"></script>',
  `${cssRel ? `<link rel="stylesheet" href="${cssRel}" />\n    ` : ''}<script type="module" src="${jsRel}"></script>`
);

await fs.writeFile(path.join(distDir, 'index.html'), html, 'utf8');
console.log(`[build] Built client/dist (${path.basename(jsFile)}${cssFile ? `, ${path.basename(cssFile)}` : ''})`);
