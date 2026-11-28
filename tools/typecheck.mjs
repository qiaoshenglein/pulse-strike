// 类型检查并把结果存成报告（tools/reports/typecheck-时间.txt + typecheck-latest.txt），方便直接读取，不用复制终端输出
//   npm run typecheck:report        只做类型检查
//   npm run nettest                 会先自动跑一次（有类型错误也继续往下测，只在终端里提醒）
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const strict = process.argv.includes('--strict');   // 有错误时退出码 1（默认总是 0，不挡后面的命令）
const t0 = Date.now();
let out = '', code = 0;
if (!existsSync(tsc)) { out = '找不到 TypeScript（node_modules/typescript）。先运行 npm install'; code = 2; }
else {
  const r = spawnSync(process.execPath, [tsc, '--noEmit', '--pretty', 'false'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  out = ((r.stdout || '') + (r.stderr || '')).trim(); code = r.status ?? 1;
}
const errs = out.split(/\r?\n/).filter(l => /error TS\d+/.test(l));
const head = `# 类型检查（tsc --noEmit）\n时间：${new Date().toLocaleString()} · 用时 ${((Date.now() - t0) / 1000).toFixed(1)} 秒 · 退出码 ${code}\n结论：${code === 0 ? '没有类型错误' : `${errs.length} 个类型错误`}\n`;
const text = head + '\n' + (out || '（没有输出）') + '\n';
const dir = join(ROOT, 'tools', 'reports'); mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
writeFileSync(join(dir, `typecheck-${stamp}.txt`), text, 'utf8');
writeFileSync(join(dir, 'typecheck-latest.txt'), text, 'utf8');
console.log(code === 0 ? '类型检查：没有错误' : `类型检查：${errs.length} 个错误（前 10 个如下），完整结果在 tools/reports/typecheck-latest.txt`);
if (code !== 0) console.log(errs.slice(0, 10).join('\n'));
process.exit(strict ? (code === 0 ? 0 : 1) : 0);
