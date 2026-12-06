import { build } from 'esbuild';
await build({
  entryPoints: ['src/launch.js'], bundle: true, outfile: 'dist/launch.js', format: 'iife', globalName: 'QpadLaunch',
  platform: 'browser', target: 'es2020', minify: true, inject: ['src/shim.js'],
  define: { global: 'globalThis', 'process.env.NODE_ENV': '"production"' }, logLevel: 'info',
});
