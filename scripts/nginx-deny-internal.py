#!/usr/bin/env python3
"""在 waimao 的 nginx 里 deny /api/internal（内部接口只该同机工具服务访问）。

不加这条也能用（有共享密钥兜底），但「公网可达」本身就是风险面：
密钥一旦泄漏/被爆破，海关库就对外了。纵深防御：网络层先挡掉。
"""
import subprocess, datetime, shutil, sys

CONF = '/etc/nginx/conf.d/waimao.sanshiai.com.conf'
BAK = f'{CONF}.bak.internal-deny-{datetime.datetime.now():%Y%m%d-%H%M%S}'

s = open(CONF, encoding='utf-8').read()

if '/api/internal/' in s:
    print('已有规则，跳过')
    sys.exit(0)

anchor = "    location / {\n        proxy_pass http://127.0.0.1:3010;"
if anchor not in s:
    print('✗ 没找到 location / 锚点')
    sys.exit(1)

block = """    # ══════════════════════════════════════════════════════════════════
    #  内部接口：只给同机工具服务（ai-crm-tools）用，公网一律挡掉
    #  引擎侧另有共享密钥校验（INTERNAL_TOOL_TOKEN），这里是第二道。
    #  ^~ 前缀匹配优先于下面的 location /，所以不会被通配吃掉。
    # ══════════════════════════════════════════════════════════════════
    location ^~ /api/internal/ {
        return 404;
    }

"""

shutil.copy2(CONF, BAK)
open(CONF, 'w', encoding='utf-8').write(s.replace(anchor, block + anchor, 1))
print(f'已写入，备份 {BAK}')

r = subprocess.run(['nginx', '-t'], capture_output=True, text=True)
print(r.stdout.strip() or r.stderr.strip())
if r.returncode != 0:
    shutil.copy2(BAK, CONF)
    print('✗ 配置测试失败，已回滚')
    sys.exit(1)

subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
print('✔ nginx 已 reload')
