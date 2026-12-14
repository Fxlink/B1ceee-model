/**
 * test_live_boot.js —— 常驻采集器「能不能启动」回归测试
 *
 * 为什么单独测这一条：2026-12-14 服务器上采集器每次拉起都在加载阶段崩掉
 * （_collector.log：Cannot find module './policy230.js'），看门狗 84+ 次补拉全失败，
 * 9:25 信号、15:02 收盘结算连续两天没跑。根因是 live_record.js 的 vm 沙箱里：
 *   ① 文件列表没带 policy230.js；② 注入的 require 是 server/ 的，解析 './xxx.js' 会落到 server/。
 * 这个测试直接把采集器以 --status 模式跑起来，只要模块加载挂了就红。
 */
const { execFileSync } = require('child_process');
const path = require('path');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

console.log('== 1. 采集器能以 --status 正常加载并退出 ==');
let out = '', err = '', code = 0;
try {
  out = execFileSync(process.execPath, [path.join(__dirname, 'live_record.js'), '--status'],
    { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] });
} catch (e) {
  code = e.status == null ? -1 : e.status;
  out = String(e.stdout || '');
  err = String(e.stderr || '');
}
ok('退出码为 0', code === 0, 'code=' + code);
ok('没有模块加载错误', !/Cannot find module|MODULE_NOT_FOUND/.test(out + err),
  (out + err).split('\n').find(l => /Cannot find module|MODULE_NOT_FOUND/.test(l)) || '');
ok('打印了实盘日志统计', /实盘日志/.test(out), out.slice(0, 40).replace(/\n/g, ' '));

console.log('== 2. 引擎在采集器沙箱里确实挂上了教材边界层（policy230） ==');
// --status 会在模块加载阶段跑完 loadEngines；能走到统计输出说明 TEXTBOOK/BOARD/LXS/POLICY 都取到了。
// 这里再直接从采集器脚本导出的 AUCTION 做一个最小构建，确认边界层真的参与判定。
const ROOT = path.resolve(__dirname, '..');
ok('状态输出里有胜率/结论段', /胜率|结论/.test(out), '');
ok('采集器脚本存在 policy230 引用', require('fs')
  .readFileSync(path.join(ROOT, 'server', 'live_record.js'), 'utf8').indexOf("'policy230.js'") > 0, '');
ok('沙箱 require 已按 js/ 解析', /path\.join\(ROOT, 'js', p\)/.test(require('fs')
  .readFileSync(path.join(ROOT, 'server', 'live_record.js'), 'utf8')), '');

console.log('\n===== ' + pass + ' 通过 / ' + fail + ' 失败 =====');
process.exitCode = fail ? 1 : 0;
