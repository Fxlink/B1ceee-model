# -*- coding: utf-8 -*-
"""服务器部署配置读取器。

优先级：环境变量 > server/server.conf > 代码默认值。
这样同一份代码在个人电脑上零配置运行，在服务器上只改 server.conf 即可。
"""

import os

CONF_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'server.conf')
_cache = None


def _load_file():
    global _cache
    if _cache is not None:
        return _cache
    data = {}
    try:
        with open(CONF_PATH, encoding='utf-8-sig') as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                key, value = line.split('=', 1)
                data[key.strip()] = value.strip().strip('"').strip("'")
    except OSError:
        pass
    _cache = data
    return data


def conf(key, default=''):
    """读取配置项；环境变量优先。"""
    return os.environ.get(key, _load_file().get(key, default))


def conf_int(key, default):
    try:
        return int(conf(key, str(default)))
    except (TypeError, ValueError):
        return default
