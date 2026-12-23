# -*- coding: utf-8 -*-
"""启动时日志滚存校验。

运行：python server/test_log_rollover.py
"""
import os
import sys
import tempfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import start_daemon as D  # noqa: E402

pass_n = 0
fail_n = 0


def ok(cond, msg, extra=None):
    global pass_n, fail_n
    if cond:
        pass_n += 1
        print('  [OK] ' + msg)
    else:
        fail_n += 1
        print('  [FAIL] ' + msg + ('' if extra is None else '  -> ' + str(extra)[:200]))


tmp = tempfile.mkdtemp(prefix='wb-logroll-')

# 1. 超过阈值 → 滚存成 .1，原文件清空待追加
big = os.path.join(tmp, '_bridge.log')
with open(big, 'w', encoding='utf-8') as f:
    f.write('x' * (D.MAX_LOG_BYTES + 100))
D._rollover_log(big)
ok(not os.path.exists(big), '超大日志被改名滚走')
ok(os.path.exists(big + '.1'), '生成 .1 备份')
ok(os.path.getsize(big + '.1') == D.MAX_LOG_BYTES + 100, '.1 内容完整',
   os.path.getsize(big + '.1'))

# 2. 再放一份超大的，覆盖上一份 .1，不叠加
with open(big, 'w', encoding='utf-8') as f:
    f.write('y' * (D.MAX_LOG_BYTES + 5))
D._rollover_log(big)
ok(os.path.exists(big + '.1'), '第二次滚存仍生成 .1')
ok(os.path.getsize(big + '.1') == D.MAX_LOG_BYTES + 5, '旧 .1 被覆盖而非追加',
   os.path.getsize(big + '.1'))

# 3. 小日志不动，不产生 .1
small = os.path.join(tmp, '_collector.log')
with open(small, 'w', encoding='utf-8') as f:
    f.write('fresh log\n')
D._rollover_log(small)
ok(os.path.exists(small), '小日志保留原位')
ok(not os.path.exists(small + '.1'), '小日志不生成 .1')
ok(open(small, encoding='utf-8').read() == 'fresh log\n', '小日志内容未被破坏')

# 4. 不存在的文件不报错
missing = os.path.join(tmp, 'nope.log')
D._rollover_log(missing)
ok(not os.path.exists(missing), '缺失文件静默跳过')

print('\n' + ('[OK]' if fail_n == 0 else '[FAIL]') + ' 合计 %d 通过 / %d 失败\n' % (pass_n, fail_n))
sys.exit(1 if fail_n else 0)
