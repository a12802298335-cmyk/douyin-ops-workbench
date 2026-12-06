/**
 * 将 web/app.mjs 与 @modelcontextprotocol/ext-apps 打包成单个零外部依赖 HTML（dist/workbench.html）
 * 满足 Antigravity MCP App 的 default-src 'none' 严格 CSP，且可直接作为本地 Web 工作台打开。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const result = await esbuild.build({
  entryPoints: [path.join(root, 'web', 'app.mjs')],
  bundle: true,
  format: 'esm',
  minify: true,
  write: false,
  target: ['es2022'],
});

const bundledJs = result.outputFiles[0].text;
const tpl = fs.readFileSync(path.join(root, 'web', 'template.html'), 'utf8');
const html = tpl.replace('/*__INLINE_JS__*/', () => bundledJs);

const distDir = path.join(root, 'dist');
fs.mkdirSync(distDir, { recursive: true });
const outPath = path.join(distDir, 'workbench.html');
fs.writeFileSync(outPath, html, 'utf8');
console.log(`[build-web] 生成成功: ${outPath} (${(Buffer.byteLength(html, 'utf8') / 1024).toFixed(1)} KB)`);
