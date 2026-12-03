# -*- coding: utf-8 -*-
"""
一键补齐/刷新本地训练数据（幂等：只抓缺失日期，已有文件不动）。

保存位置（全部在服务器本地 data/_bt_cache/ 下，随项目一起备份，不依赖外网）：
  data/_bt_cache/ths/<YYYYMMDD>.json         同花顺涨停池（全市场，含连板/首封/开板/成交额/换手/流通市值）
  data/_bt_cache/ths_blocks/<YYYYMMDD>.json  同花顺涨停板块榜（官方概念板块前 20，含成员与连板数）
  data/kb-samples.json                       回测样本表（买入池 + 次日收益，训练/验证共用）
  data/kb-sector-mainline.json               文本口径板块主线判读结果
  data/kb-sector-official.json               官方板块口径判读结果

用法：
    python 研究/refresh_training_data.py            # 补齐缺失日期
    python 研究/refresh_training_data.py --verify   # 只体检，不抓数
"""
import os, sys, json, subprocess, argparse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
THS = os.path.join(ROOT, 'data', '_bt_cache', 'ths')
BLK = os.path.join(ROOT, 'data', '_bt_cache', 'ths_blocks')


def count(d):
    if not os.path.isdir(d):
        return []
    return sorted(f[:-5] for f in os.listdir(d) if f.endswith('.json'))


def report():
    ths, blk = count(THS), count(BLK)
    print('涨停池缓存   : %3d 天%s' % (len(ths), ('（%s ~ %s）' % (ths[0], ths[-1])) if ths else ''))
    print('官方板块缓存 : %3d 天%s' % (len(blk), ('（%s ~ %s）' % (blk[0], blk[-1])) if blk else ''))
    miss = [d for d in ths if d not in blk]
    if miss:
        print('板块榜缺 %d 天：%s%s' % (len(miss), '、'.join(miss[:10]), ' …' if len(miss) > 10 else ''))
    else:
        print('两套缓存日期已对齐，无缺口')
    for f, label in (('kb-samples.json', '回测样本表'),
                     ('kb-sector-official.json', '官方口径判读'),
                     ('kb-sector-mainline.json', '文本口径判读')):
        p = os.path.join(ROOT, 'data', f)
        print('%-12s: %s' % (label, ('%.1f MB' % (os.path.getsize(p) / 1048576)) if os.path.exists(p) else '缺失'))


def run(script):
    print('\n=== 运行 %s ===' % script)
    subprocess.run([sys.executable, os.path.join(ROOT, '研究', script)], check=False)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--verify', action='store_true', help='只打印覆盖情况，不抓数')
    args = ap.parse_args()
    if not args.verify:
        run('fetch_kb_pools.py')
        run('fetch_ths_blocks.py')
    print('\n=== 本地训练数据覆盖 ===')
    report()


if __name__ == '__main__':
    main()
