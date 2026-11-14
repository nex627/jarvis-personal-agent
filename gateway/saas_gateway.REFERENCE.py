#!/usr/bin/env python3
# HC-OWN ──────────────────────────────────────────────────────────────────
# 本平台新增文件（非上游文件，请勿被上游覆盖）。需求: HC-GATEWAY-01
# 用途: SaaS 多租户网关（租户识别 / 功能门禁 / 门户 / 登录）
# 换 harness 时的迁移依据: hc-manifest/REQUIREMENTS.md
# ──────────────────────────────────────────────────────────────────
"""
SaaS 网关（仅用 Python 标准库，无外部依赖）。
在铭洋服务器上验证「单引擎多租户」的隔离模型（阶段1 外壳 + 阶段2 业务数据）。

隔离机制
--------
租户识别【双模】：
  ① Host 子域 demo.<base_domain>（推荐，cookie 天然按域隔离）
  ② 路径前缀 /t/<tenant>/（兼容直连与 IP 访问）
账号：每租户独立账号库（SQLite, 主键 (tenant, username)）。
AI 层：租户 → 允许访问的 workspace(group) jid 白名单，越权 403。
功能：每租户一份 features 开关。
业务数据【阶段2】【关键】：网关用「该租户账号自己的引擎 member 凭据」代发业务请求。
  - 写入：引擎按请求方 user.id 落 owner_user_id ⇒ 写路径天然隔离。
  - 读取：member 可见范围 = 公海 OR 自己；但引擎「公海」是全局的（无租户维度）
          ⇒ 网关对响应做「收边」：owner_user_id 不属于本租户引擎用户集合的记录一律剔除。
          这同时实现「租户内共享公海」与「跨租户隔离」。

凭据来源：网关持引擎 admin 会话（优先「专用管理员账号真实登录」，兜底「服务器
session-secret 重签」），用 admin API 建 member 号（幂等），再用该号登录换 cookie，
按 (tenant,username) 缓存。目标引擎由 engine_base 指定（当前 = newsite :3010）。
"""
import json
import os
import base64
import datetime
import mimetypes
import re
import sqlite3
import threading
import hmac
import hashlib
import secrets
import time
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

CONFIG_PATH = os.environ.get("SAAS_CONFIG", "/opt/wb/saas-test/saas_config.json")
GW_SECRET = secrets.token_hex(32)  # 网关会话密钥（进程级，重启失效，测试足够）
ADMIN_COOKIE = "saas_admin"        # 超管控制台会话 cookie（与租户会话完全分开）
CONFIG = json.load(open(CONFIG_PATH, encoding="utf-8"))
ENGINE_BASE = CONFIG["engine_base"].rstrip("/")
# ADR-07 阶段 4：多租户引擎上游开关。
#   False = 沿用单一全局 ENGINE_BASE（private / 单租户形态，网关只做认证与门禁）
#   True  = 引擎上游按租户登记在 permissions.engine_base；未登记一律 503
# 切换为 True 之前，必须先给目标租户登记 engine_base，否则该租户立刻 503。
MULTI_TENANT_ENGINE = bool(CONFIG.get("multi_tenant_engine", False))
# 引擎那份前端 dist 的**构建期**挂载前缀（vite 的 base）。
#
# 🔴 现役部署是**中性产物**：`VITE_BASE_PATH='/'`，一份 dist 服务所有租户，
#  产物里的资源 URL 是根绝对`src="/assets/x.js"`，所以这里的构建前缀就是 `/`。
#  真实前缀由`_inject_base()` 在响应时按当前租户注入 `window.__APP_BASE__`。
#  ⚠️ 保持为 `/` 很重要：Set-Cookie 的 Path 重写、`_hc_patch_bytes` 的旧前缀
#  替换都拿它做比较基准，写成某个具体租户路径会让这些判断恒不相等。
#  若将来又回到「按客户分别构建」，此处改回 `/saas/t/<tenant>/hc/` 并同步
#  线上 `config.json` 的 engine_build_base。
ENGINE_BUILD_BASE = (CONFIG.get("engine_build_base") or "/").rstrip("/") + "/"

# ── 中性产物的根绝对资源路径改写（2026-10-12）───────────────────────
#  引擎前端已改为「中性产物」：`VITE_BASE_PATH='/'` + 不带 VITE_BRAND_*，
#  品牌与挂载前缀全部运行期由网关注入（一份产物服务所有租户）。
#  代价是产物里的资源 URL 变成根绝对 `src="/assets/x.js"`，
#  浏览器会解析到**站点根**而不是当前租户前缀 ⇒ 静态资源取不到、
#  CSS 因 MIME 不符被拒、JS 不执行、#root 永远空（白屏）。
#
#  🔴 危险之处：这种产物在**首页常常看起来正常**，只在某些路径上白屏
#     （取决于浏览器何时发起子资源请求），极易误判成「前端坏了」。
#  ⇒ 改写必须限定在**同一个标签内**：`[^>]*?` 绝不能写成 `(.*?)`+re.S。
_HC_ROOT_ASSET_RE = re.compile(
    r'\b(src|href)(=)(["\'])/(?!/)([^"\']*)\3', re.I)

# 只给「引擎自己管的静态资源」加前缀。其余根绝对路径一律不动 ——
# 尤其是 /api/... （前端运行期自己推导）与 /ws（nginx 直连，不经本代理）。
_HC_STATIC_EXT = (
    ".js", ".mjs", ".css", ".json", ".svg", ".png", ".jpg", ".jpeg",
    ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".map", ".webmanifest",
)


def _is_hc_static_path(value):
    """该根绝对路径是否属于需要挂回租户前缀的静态资源。"""
    if not value or value.startswith("/"):
        return False
    # manifest / sw / icons / assets / fonts 都是引擎 dist 里的东西
    head = value.split("/", 1)[0]
    if head in ("assets", "icons", "fonts", "static", "manifest.webmanifest", "sw.js", "favicon.svg"):
        return True
    return value.lower().endswith(_HC_STATIC_EXT)
ACCOUNTS_DB = CONFIG.get("accounts_db", "/opt/wb/saas-test/accounts.db")
ENGINE_ACCOUNTS_DB = CONFIG.get("engine_accounts_db", "/opt/wb/saas-test/engine_accounts.db")
PUBLIC_POOL_TAG = CONFIG.get("public_pool_tag", "公海")
PROXY_API_PREFIXES = tuple(CONFIG.get("proxy_api_prefixes", ["business", "erp"]))
# 租户应用（工坊）静态资源根目录；每个 app 一个子目录，按租户功能开关放行。
STATIC_DIR = CONFIG.get("static_dir", "/opt/wb/saas-test/static")
APPS = CONFIG.get("apps", {})
# 视频工坊的后端（工作台的 /api/video/*：MiniMax 同源代理 + 生成编排）。
VIDEO_BACKEND = (CONFIG.get("video_backend") or "").rstrip("/")
# 视频后端是自己的 Authorization: Bearer 鉴权（工作台会话 token）。
# 视频页里的 MINIMAX_KEY 已空（key 挪到后端 .env），所以由网关统一补这个头。
WB_SECRET_FILE = CONFIG.get("video_backend_secret_file", "")
WB_UID = int(CONFIG.get("video_backend_user_id", 1))
WB_ROLE = CONFIG.get("video_backend_role", "admin")
WB_TTL = int(CONFIG.get("video_backend_token_ttl", 30 * 24 * 3600))
# 企业工作台「原生 UI」透传目标（同一台 :8000 上的 FastAPI 工作台，含知识库页面）。
# 该前端全部用相对路径 + 根绝对路径 /api/，而 nginx 已把根 /api/ → :8000（且带 WS 升级头），
# 所以网关只需三件事：透传静态资源、给首页注入登录 token、改写 3 个非 API 根路径
# （/video/、/paixiang/ → 网关托管的工坊；/avatars/ → 落到本工作台前缀）。
WB_UI = (CONFIG.get("workbench_ui") or CONFIG.get("video_backend") or "").rstrip("/")

# Odoo 反代（ADR-04）。网关把 Host 改写成**库名**（erp_<tenant>），Odoo 侧靠
# dbfilter = ^%d$ 选中对应库 —— 实测：Host 决定选库，因此**不能**直接透传
# 租户子域（mingyang.sanshiai.com 的 %d="mingyang" 选不出库）。
# 注意：这一条生效的前提是 Odoo 侧 dbfilter 已切成 ^%d$；只要库多于一个，
# ^(odoo|erp_.*)$ 会让所有请求都掉进 /web/database/selector（实测）。
ODOO_UI = (CONFIG.get("odoo_ui") or os.environ.get("ODOO_UI") or "http://127.0.0.1:8069").rstrip("/")
# WorkHub 看板聚合服务（ai-odoo-tools）：只读 REST，给前端看板供血。
DASH_UI = (CONFIG.get("dash_ui") or os.environ.get("DASH_UI") or "http://127.0.0.1:8802").rstrip("/")
_WB_LOCK = threading.Lock()
_WB_CACHE = {"token": None, "exp": 0}


def workbench_token():
    """用工作台的签名密钥自签一个管理员 token（不改工作台本身）。"""
    if not WB_SECRET_FILE or not os.path.exists(WB_SECRET_FILE):
        return None
    now = int(time.time())
    with _WB_LOCK:
        if _WB_CACHE["token"] and _WB_CACHE["exp"] - 3600 > now:
            return _WB_CACHE["token"]
    try:
        secret = open(WB_SECRET_FILE, encoding="utf-8").read().strip()
    except Exception:
        return None
    if not secret:
        return None
    exp = now + WB_TTL
    payload = {"uid": WB_UID, "role": WB_ROLE, "exp": exp}
    body = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()
    ).decode().rstrip("=")
    sig = hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()
    tok = body + "." + sig
    with _WB_LOCK:
        _WB_CACHE["token"] = tok
        _WB_CACHE["exp"] = exp
    return tok
# 反代子路径前缀（如经 nginx 挂在 /saas 下时设为 /saas）；本机直连时为空字符串。
BASE = os.environ.get("SAAS_BASE", "").rstrip("/")
# 子域模式基域：Host = <tenant>.<base_domain> 时按子域识别租户（如 demo.sanshiai.com）。
BASE_DOMAIN = (CONFIG.get("base_domain") or os.environ.get("SAAS_BASE_DOMAIN") or "").strip().lower()
# 裸入口（不带租户前缀地访问 /saas/ 或根域）落到哪个租户：
# 优先配置项 default_tenant；未配置则自动取 tenants 里的第一个（单租户时即该租户）。
# 注意：不要硬编码某个租户名 —— 租户改名/删除后裸入口会指向不存在的租户而 404。
DEFAULT_TENANT = (
    CONFIG.get("default_tenant")
    or next(iter(CONFIG.get("tenants", {})), "")
)


# ===========================================================================
# 引擎访问层
# ===========================================================================
def _engine_base_for(tenant, tconf):
    """取该租户的引擎上游地址。

    ADR-07 阶段 4：ENGINE_BASE 从「模块级单值」改为「按租户登记」。
    ⚠️ 未登记时返回 None，调用方必须 503 —— **绝不回落全局 ENGINE_BASE**，
    回落会把没配上游的租户指到别人的引擎上（铭洋有真实数据，绝不能串）。
    """
    if not tenant:
        return None
    base = (tconf or {}).get("engine_base") or ""
    base = base.strip().rstrip("/")
    return base or None


def _engine_request(path, method="GET", cookie=None, body=None, ctype="application/json",
                    tenant=None, tconf=None):
    """向引擎发一个请求，返回 (status, headers, raw_bytes)。不抛 HTTPError。

    ADR-07 阶段 4：上游按租户解析，并注入 X-HC-Tenant 让引擎绑定租户上下文。
    """
    data = body
    headers = {}
    if cookie:
        headers["Cookie"] = cookie
    if data is not None:
        headers["Content-Type"] = ctype
    # 租户身份：引擎据此选择 messages.db 与 data/tenants/<id>/（库级隔离）。
    if tenant:
        headers["X-HC-Tenant"] = tenant
    # 上游地址解析顺序：显式传入的租户配置 → 全局 ENGINE_BASE（仅未启用多租户时）
    base = _engine_base_for(tenant, tconf) if tenant else None
    if base is None and not MULTI_TENANT_ENGINE:
        base = ENGINE_BASE
    if base is None:
        raise _EngineNotConfigured(tenant)
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, dict(r.headers.items()), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers.items()), e.read()


class _EngineNotConfigured(Exception):
    """该租户未登记 engine_base —— 调用方应回 503，绝不回落全局上游。"""

    def __init__(self, tenant):
        super().__init__(f"engine_base not configured for tenant {tenant!r}")
        self.tenant = tenant


def _upstream_request(url, method="GET", body=None, ctype="application/json", timeout=120, extra_headers=None):
    """向任意上游（非引擎，如视频工坊后端）发请求，返回 (status, headers, raw)。"""
    headers = dict(extra_headers or {})
    if body is not None:
        headers["Content-Type"] = ctype
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, dict(r.headers.items()), r.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers.items()), e.read()
    except Exception as e:
        return 502, {}, json.dumps({"error": "upstream_unreachable", "detail": str(e)}).encode("utf-8")


def _hget(headers, name, default=""):
    """大小写不敏感地取响应头。

    坑：uvicorn/nginx 发的头名是小写（content-type），而 urllib 的
    dict(r.headers.items()) 保留原始大小写 —— 直接 headers.get("Content-Type")
    会落空，进而把 JS 当成 octet-stream 原样透传（改写逻辑静默失效）。
    """
    low = name.lower()
    for k, v in (headers or {}).items():
        if k.lower() == low:
            return v
    return default


# 🔴 ADR-07 品牌运行期注入用的占位标记。取一个正常 HTML 里绝不会出现的串，
#    替换完再删掉脚本 —— 这样「本轮已注入过」不会和上游自带的同名变量冲突。
_BRAND_MARK = "__HC_BRAND_INJECTED__"


def _inject_html_base(raw: bytes, pfx: str) -> bytes:
    """注入 <base href="<租户站点根>/">，让相对资源 URL 与路由深度解耦。

    🔴 2026-10-12 事故（二级路由整页白屏，与登录白屏是同一族但更隐蔽）：
    中性产物用相对 base（vite base:'./'），index.html 里是
    `src="./assets/index-xxx.js"`。浏览器以**当前目录**为基准解析：
      - /saas/t/<t>/hc/chat                → /saas/t/<t>/hc/assets/...   ✅
      - /saas/t/<t>/hc/chat/<folder>       → /saas/t/<t>/hc/chat/assets/...  ❌ 404
    后果：进工作区后**刷新**页面 ⇒ 空白（连入口 React 都没加载）。
    从界面点进去（SPA 内部跳转不重载 HTML）不会暴露，只有整页加载才炸 ——
    所以极易被误判成"工作区/智能体坏了"。

    注入 <base href> 后，assets / icons / manifest 等所有相对 URL
    一律以租户根为基准，与路由层数无关。必须排在 __APP_BASE__ 与品牌脚本
    之前（<base> 只认第一个，且要出现在任何相对 URL 之前）。
    """
    if not pfx:
        return raw
    if not pfx.endswith("/"):
        pfx = pfx + "/"
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw
    if re.search(r"<base\b", html, re.I):      # 幂等 / 上游已带 base
        return raw
    tag = '<base href="%s">' % pfx
    m = re.search(r"<head[^>]*>", html, re.I)
    if m:
        return (html[: m.end()] + tag + html[m.end():]).encode("utf-8")
    return (tag + html).encode("utf-8")


def _inject_base(raw: bytes, new_pfx: str) -> bytes:
    """把「当前租户的挂载前缀」注入给前端运行期使用。

    🔴 为什么必须注入（2026-10-12 真实事故：登录后跳到站点根 → Unauthorized）：
    前端的 `APP_BASE` 原本只有**两个**来源 —— 构建期烘焙的 `import.meta.env.BASE_URL`
    和「末段锚点法」（拿`hc` 这类末段名去地址栏里找）。改成中性产物后
    `BUILD_BASE === '/'`，两个来源全部失效 ⇒ `APP_BASE` 恒为 `/` ⇒
    `replaceInApp('/login')` 跳到 `https://<host>/login` —— 那是**另一个实例**
    （nginx 默认 server block → /hc/ → :3000 主引擎），它不认这个会话 ⇒ Unauthorized。

    注入 `window.__APP_BASE__` 后，前端 `deriveRuntimeBase()` 第一顺位读它，
    `withBasePath` / 路由 basename / API 与 WS 地址就都对齐到当前租户了。
    与 `_hc_patch_bytes` 是**同一件事的两面**：那里改 HTML 里的静态资源 URL，
    这里改 JS 运行期的路径推导；**只做前者就会出现「页面能显示但登录跳转炸」**。
    """
    if not new_pfx or new_pfx == "/":
        return raw
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw
    if "__APP_BASE__" in html:          # 幂等
        return raw
    tag = "<script>window.__APP_BASE__=%s;</script>" % json.dumps(new_pfx)
    m = re.search(r"<head[^>]*>", html, re.I)
    if m:
        return (html[: m.end()] + tag + html[m.end():]).encode("utf-8")
    return (tag + html).encode("utf-8")


def _inject_brand(raw: bytes, display_name: str) -> bytes:
    """把引擎 HTML 里的品牌改成当前租户的。

    为什么必须运行期做：ADR-07 下一份 dist 同时服务多个租户，而 `<title>` 与
    `VITE_BRAND_NAME` 都是**构建期**写死的 —— 不改的话，第二个租户打开页面
    会看到构建时那个客户的名字（品牌红线，见 memory「客户可见面禁止出现别家客户名」）。

    做两件事：
      1. `<title>xxx</title>` → `<title>当前租户</title>`
      2. 注入 `window.__BRAND_NAME__` —— 前端 tenant.ts 运行期优先读它，
         优先级高于构建期的 VITE_BRAND_NAME（见 web/src/config/tenant.ts）。
    """
    name = (display_name or "").strip()
    if not name:
        return raw
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw

    # ① <title>
    html = re.sub(r"<title>.*?</title>",
                  "<title>%s</title>" % _html_escape(name),
                  html, count=1, flags=re.S | re.I)

    # ①b iOS「添加到主屏幕」后的应用名。同样是构建期写死的客户名，
    #     不改的话三施智造的用户在 iOS 主屏上会看到「东光铭洋」。
    #  🔴 属性值必须用 `[^>]*?`限定在**同一个标签内**：早前用 `(.*?)` + re.S 会
    #     跨过">" 匹配到后面别的 meta 上（实测把 viewport 的 content 一起吞掉、
    #     连锁把 <title> 也毁了）。标签内匹配是最稳的写法。
    esc = _html_escape(name)
    html = re.sub(r'(<meta\b[^>]*?\bname=["\']apple-mobile-web-app-title["\'][^>]*?\bcontent=["\'])[^>]*?(["\'])',
                  lambda m: m.group(1) + esc + m.group(2), html, flags=re.I)
    html = re.sub(r'(<meta\b[^>]*?\bcontent=["\'])[^>]*?(["\'][^>]*?\bname=["\']apple-mobile-web-app-title["\'])',
                  lambda m: m.group(1) + esc + m.group(2), html, flags=re.I)

    # ② 已有注入标记则不重复注入
    if _BRAND_MARK in html:
        return html.encode("utf-8")

    # ③ 注入脚本。放<head> 内、且在任何模块脚本之前 —— 否则前端读不到。
    tag = ('<script>window.__BRAND_NAME__=%s;window.%s=1;</script>'
           % (json.dumps(name, ensure_ascii=False), _BRAND_MARK))
    m = re.search(r"<head[^>]*>", html, re.I)
    if m:
        html = html[: m.end()] + tag + html[m.end():]
    else:
        html = tag + html

    # ④ 构建期 VITE_BRAND_NAME 被内联进产物后，会作为 JS 兜底常量残留
    #    （形如 var fallback = '东光铭洋'）。运行时有 __BRAND_NAME__ 兜着不会显示，
    #    但**字面量仍在客户可见面的源码里** —— 属品牌红线。
    #    这里替换成当前租户名：宁可让兜底变成本租户名，也不能留别家客户名。
    #    ⚠️ 不要加「html 里已含 name 就跳过」这类条件：改写 <title> 之后
    #       html 必然含本租户名，会把这一步整个跳掉（实测残留 1 处）。
    html = re.sub(r"(var\s+fallback\s*=\s*)'[^']*'",
                  lambda mm: mm.group(1) + "'%s'" % esc, html)
    html = re.sub(r'(var\s+fallback\s*=\s*)"[^"]*"',
                  lambda mm: mm.group(1) + '"%s"' % esc, html)
    return html.encode("utf-8")


def _html_escape(s: str) -> str:
    return (s.replace("&", "&amp;").replace("<", "&lt;")
             .replace(">", "&gt;").replace('"', "&quot;"))


# 🔴 ADR-07 工坊（门户外部应用）运行期注入用的占位标记（同 _BRAND_MARK 套路）。
_WORKSHOP_MARK = "__HC_WORKSHOP_INJECTED__"
# 卡片外观缺省值：外观是展示层细节，部署时可不写；但 key/feature 是**门禁**，
# 必须来自网关应用目录（saas_config.json 的 apps），不能由前端写死。
_WORKSHOP_DEFAULT_ICON = "Blocks"
_WORKSHOP_DEFAULT_ACCENT = "from-slate-500 to-slate-700"


def workshop_apps_for(tconf):
    """本租户「工坊」页应展示的卡片 = 应用目录 ∩ 本租户已开通功能。

    🔴 为什么必须运行期算（2026-10-12 真实事故「工坊不见了」）：
      工坊清单原先**只有构建期通道**（`VITE_WORKSHOP_APPS` 被 vite 内联成
      字面量）。而 ADR-07 要求「一份中性 dist 服务所有租户」，中性构建不带
      任何客户档案 ⇒ 清单恒为 `[]` ⇒ **所有租户的工坊页都变成
      「尚未开通工坊」**（铭洋的排样工坊就此消失，其实工坊静态页还好好的：
      `/saas/t/mingyang/apps/paixiang/` 仍返回 200）。
      改由网关按租户算，同一份 dist 就能让不同租户看到不同工坊。

    ⚠️ 门禁口径**必须与 `_serve_app` 完全一致**（都以 `features.<feature>`
    为准）：卡片列出来点进去却 403、或反过来「能进但没卡片」，都会被当成
    「系统坏了」。
    """
    feats = tconf.get("features", {}) or {}
    out = []
    for key, meta in APPS.items():
        if not feats.get(meta.get("feature", key)):
            continue
        out.append({
            "key": key,
            "title": meta.get("title") or key,
            "description": meta.get("desc") or meta.get("description") or "",
            "path": meta.get("path") or ("apps/%s/" % key),
            "icon": meta.get("icon") or _WORKSHOP_DEFAULT_ICON,
            "accent": meta.get("accent") or _WORKSHOP_DEFAULT_ACCENT,
        })
    return out


def _inject_workshop_apps(raw: bytes, apps) -> bytes:
    """把本租户的工坊清单注入 `window.__WORKSHOP_APPS__`。

    与 `_inject_brand` 是同一件事的两面：一份 dist 服务多租户，清单只能
    **响应时**算（构建期内联的字面量在源码里，网关切不动）。必须在 <head>
    内、任何模块脚本之前注入，否则前端模块加载时读不到。

    空清单也注入（`=[]`）：让前端能区分「网关明确说本租户没有工坊」与
    「网关没注入（本地开发 / 私有化单实例）」—— 后者才该回落到构建期变量。
    """
    try:
        html = raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw
    if _WORKSHOP_MARK in html:          # 幂等
        return raw
    payload = json.dumps(apps, ensure_ascii=False).replace("<", "\\u003c")
    tag = ('<script>window.__WORKSHOP_APPS__=%s;window.%s=1;</script>'
           % (payload, _WORKSHOP_MARK))
    m = re.search(r"<head[^>]*>", html, re.I)
    if m:
        html = html[: m.end()] + tag + html[m.end():]
    else:
        html = tag + html
    return html.encode("utf-8")


ADMIN_LOCK = threading.Lock()
_ADMIN_CACHE = {}


def _admin_cookie_from_config(tenant=None, tconf=None):
    """按配置构造引擎管理员 cookie，两种方式二选一：

    ① engine_admin_username / engine_admin_password —— 用专用管理员账号真实登录。
       推荐：不依赖引擎「会话密钥格式 / cookie 名」这类内部实现（newsite fork 就是把
       cookie 名改成了 happyclaw-newsite_session，重签路线会直接 401）。
    ② session_secret_file + engine_session_token + engine_cookie_name —— 用服务器会话
       密钥重签（旧做法，仅作兜底）。cookie 名必须与目标引擎一致，否则同样 401。

    ADR-07 阶段 4：两条路线都**依赖租户** ——
       ① 登录要落到该租户的引擎库；② 重签读的 `session_secret_file` 是
          **每租户独立**的密钥文件（ADR-07 D1），读错租户会签出无效 cookie。
    """
    user = CONFIG.get("engine_admin_username")
    pw = CONFIG.get("engine_admin_password")
    if user and pw:
        return engine_login(user, pw, tenant=tenant, tconf=tconf)
    # ⚠️ 重签路线在多租户下不可用：配置里的 session_secret_file 是单一路径，
    #    而密钥已按租户拆分。用它去签别的租户 = 签出无效会话。
    if tenant and MULTI_TENANT_ENGINE:
        raise _EngineNotConfigured(tenant)
    name = CONFIG.get("engine_cookie_name", "happyclaw_session")
    secret = open(CONFIG["session_secret_file"], encoding="utf-8").read().strip()
    token = CONFIG["engine_session_token"]
    sig = hmac.new(secret.encode(), token.encode(), hashlib.sha256).hexdigest()
    return name + "=" + token + "." + sig


def engine_admin_cookie(tenant=None, tconf=None):
    """取得引擎管理员 cookie。

    ADR-07 阶段 4：**按租户缓存** —— 多租户引擎下每个租户的管理员会话是不同的
    （账号与库都按租户隔离），共用一份缓存会拿到别租户的会话。
    """
    key = tenant or "__default__"
    with ADMIN_LOCK:
        if _ADMIN_CACHE.get(key):
            return _ADMIN_CACHE[key]
    ck = _admin_cookie_from_config(tenant=tenant, tconf=tconf)
    if ck:
        with ADMIN_LOCK:
            _ADMIN_CACHE[key] = ck
    return ck


def _admin_invalidate(tenant=None):
    key = tenant or "__default__"
    with ADMIN_LOCK:
        _ADMIN_CACHE[key] = None


def engine_admin_request(path, method="GET", body=None, ctype="application/json",
                         tenant=None, tconf=None):
    """以管理员身份请求引擎；遇 401 自动重登一次（会话过期自愈）。

    ADR-07 阶段 4：多租户引擎下**必须**传 tenant —— 管理接口若不带租户，
    引擎侧会因拿不到上下文而拒绝（这正是我们要的行为：宁可报错，不要写到错的库）。
    未传时回落到全局 ENGINE_BASE，仅在非多租户模式下可用。
    """
    st, headers, raw = 0, {}, b'{"error":"no_admin_cookie"}'
    for attempt in (0, 1):
        ck = engine_admin_cookie(tenant=tenant, tconf=tconf)
        if not ck:
            break
        st, headers, raw = _engine_request(path, method, cookie=ck, body=body, ctype=ctype,
                                          tenant=tenant, tconf=tconf)
        if st == 401 and attempt == 0:
            _admin_invalidate(tenant)
            continue
        break
    return st, headers, raw


def engine_get(path, tenant=None):
    st, _, raw = engine_admin_request(path, tenant=tenant,
                                      tconf=tenant_engine_conf(tenant) if tenant else None)
    if st != 200:
        raise RuntimeError("engine HTTP %d: %s" % (st, raw[:160].decode("utf-8", "ignore")))
    return json.loads(raw.decode("utf-8"))


# ---------- 引擎账号映射（租户账号 → 引擎 member 用户） ----------
EDB_LOCK = threading.Lock()
_edb = sqlite3.connect(ENGINE_ACCOUNTS_DB, check_same_thread=False)
_edb.execute(
    "CREATE TABLE IF NOT EXISTS engine_accounts "
    "(tenant TEXT, username TEXT, engine_username TEXT, engine_user_id TEXT, engine_password TEXT, "
    "PRIMARY KEY(tenant, username))"
)
_edb.commit()

_USERNAME_OK = set("abcdefghijklmnopqrstuvwxyz0123456789_")


def _engine_username(tenant: str, username: str) -> str:
    """生成引擎侧用户名（全局唯一、符合引擎 3-32 位 [a-z0-9_] 规则）。"""
    raw = ("t_%s_%s" % (tenant, username)).lower()
    raw = "".join(ch if ch in _USERNAME_OK else "_" for ch in raw)
    return raw[:32]


def _map_get(tenant, username):
    with EDB_LOCK:
        return _edb.execute(
            "SELECT engine_username, engine_user_id, engine_password FROM engine_accounts "
            "WHERE tenant=? AND username=?",
            (tenant, username),
        ).fetchone()


def _map_put(tenant, username, eu, uid, pw):
    with EDB_LOCK:
        _edb.execute(
            "INSERT OR REPLACE INTO engine_accounts "
            "(tenant, username, engine_username, engine_user_id, engine_password) VALUES (?,?,?,?,?)",
            (tenant, username, eu, uid, pw),
        )
        _edb.commit()


def _find_engine_user_id(engine_username):
    """按用户名查引擎用户 id（用于「已存在」时的幂等回收）。"""
    try:
        data = engine_get("/api/admin/users")
    except Exception:
        return None
    items = data.get("users", data if isinstance(data, list) else [])
    for u in items:
        if str(u.get("username", "")).lower() == engine_username:
            return u.get("id")
    return None


def ensure_engine_account(tenant: str, username: str):
    """确保 (tenant,username) 在引擎侧有对应 member 用户。返回 dict 或 None。"""
    row = _map_get(tenant, username)
    if row and row[1]:
        return {"engine_username": row[0], "engine_user_id": row[1], "engine_password": row[2]}
    eu = _engine_username(tenant, username)
    pw = "S_" + secrets.token_hex(12)  # 仅网关内部使用；桥接用户不经密码登录
    payload = json.dumps({
        "username": eu,
        "password": pw,
        "display_name": "%s@%s" % (username, tenant),
        "role": "member",
        "must_change_password": False,
    }).encode("utf-8")
    # ADR-07 阶段 4：在**该租户**的引擎库里建用户 —— 用户是租户内实体，
    # 建到默认租户会导致该用户在别的租户里查不到自己的数据。
    st, _, raw = engine_admin_request("/api/admin/users", "POST", body=payload,
                                      tenant=tenant, tconf=tenant_engine_conf(tenant))
    if st == 201:
        try:
            uid = json.loads(raw.decode("utf-8"))["user"]["id"]
        except Exception:
            return None
    elif st == 409:  # 已存在（历史/并发）→ 幂等回收 id
        uid = _find_engine_user_id(eu)
        if not uid:
            return None
    else:
        return None
    _map_put(tenant, username, eu, uid, pw)
    return {"engine_username": eu, "engine_user_id": uid, "engine_password": pw}


_COOKIE_LOCK = threading.Lock()
_COOKIE_CACHE = {}  # (tenant, username) -> cookie string


def engine_login(engine_username: str, password: str, tenant=None, tconf=None):
    """用引擎账号密码登录，返回 cookie 值（happyclaw_session=...）。

    ADR-07 阶段 4：登录也必须落到**该租户**的引擎库 ——
    账号是租户内的 user，若登录请求不带 X-HC-Tenant，引擎会按默认租户建用户，
    之后所有数据都会写在错误的库���。
    """
    payload = json.dumps({"username": engine_username, "password": password}).encode("utf-8")
    st, headers, _ = _engine_request("/api/auth/login", "POST", cookie=None, body=payload,
                                     tenant=tenant, tconf=tconf)
    if st != 200:
        return None
    sc = headers.get("Set-Cookie") or headers.get("set-cookie") or ""
    return sc.split(";")[0] if sc else None


def tenant_engine_conf(tenant):
    """取该租户的引擎相关配置（engine_base）。查不到返回 {}。"""
    try:
        # ⚠️ 这里原来写的是 `with LOCK:`，而 LOCK **从未被定义**（模块里只有 DB_LOCK）。
        #    NameError 被下面 except Exception 吞掉 → 恒返回 {} → 每个租户都判成
        #    「未登记 engine_base」而 503。本轮方案B 预演实测踩到（表现为全租户 503）。
        with DB_LOCK:
            row = _conn.execute(
                "SELECT engine_base FROM permissions WHERE tenant=?", (tenant,)
            ).fetchone()
        if row is None:
            return {}
        keys = row.keys() if hasattr(row, "keys") else []
        return {"engine_base": (row["engine_base"] if "engine_base" in keys else None)}
    except Exception:
        return {}


def engine_cookie_for(tenant: str, username: str):
    """取得代表 (tenant,username) 调引擎的 cookie（缓存；失效则重建）。"""
    key = (tenant, username)
    with _COOKIE_LOCK:
        if key in _COOKIE_CACHE:
            return _COOKIE_CACHE[key]
    acct = ensure_engine_account(tenant, username)
    if not acct:
        return None
    ck = engine_login(acct["engine_username"], acct["engine_password"],
                      tenant=tenant, tconf=tenant_engine_conf(tenant))
    if not ck:
        return None
    with _COOKIE_LOCK:
        _COOKIE_CACHE[key] = ck
    return ck


def tenant_owner_ids(tenant: str):
    """本租户已知的全部引擎 user_id 集合（= 租户内的 owner 域，公海共享边界）。"""
    with EDB_LOCK:
        rows = _edb.execute(
            "SELECT engine_user_id FROM engine_accounts WHERE tenant=?", (tenant,)
        ).fetchall()
    return {r[0] for r in rows if r[0]}


# ---------- 业务响应收边（公海跨租户泄漏的唯一堵点） ----------
_DROP = object()


def scope_filter(obj, allowed):
    """递归剔除 owner_user_id 不属于本租户的记录。

    引擎 member 可见范围是「公海 OR 自己」，而公海标签是全局的 ⇒ 必须由网关收边。
    记录被 release 到公海时 owner_user_id 不变，因此「owner ∈ 本租户」既保留
    了租户内共享公海，又挡住了跨租户。
    """
    if isinstance(obj, dict):
        oid = obj.get("owner_user_id")
        if isinstance(oid, str) and oid and oid not in allowed:
            return _DROP
        out = {}
        for k, v in obj.items():
            fv = scope_filter(v, allowed)
            if fv is not _DROP:
                out[k] = fv
        return out
    if isinstance(obj, list):
        out = []
        for x in obj:
            fx = scope_filter(x, allowed)
            if fx is not _DROP:
                out.append(x if fx is x else fx)
        return out
    return obj


def _recount_stats(data):
    """收边后重算 CRM 看板指标（口径照搬引擎 business.ts:isWonCustomer/isOverdueCustomer），
    否则明细已收边、汇总却还是全量，会出现「看得见数字、看不见记录」的穿帮。"""
    if not isinstance(data, dict):
        return data
    cust = data.get("customers")
    if not (isinstance(cust, list) and isinstance(data.get("stats"), dict)):
        return data
    rows = [r for r in cust if isinstance(r, dict)]

    def is_won(r):
        return str(r.get("lifecycle_stage") or "") in ("落地", "续约") or r.get("stage") == "成交签约"

    def is_won_or_closed(r):
        return is_won(r) or r.get("stage") == "搁置流失"

    def overdue(r, today):
        nf = r.get("next_follow_up_at")
        return bool(nf) and str(nf)[:10] < today and not is_won_or_closed(r)

    today = datetime.date.today().isoformat()
    st = dict(data["stats"])
    st["publicTotal"] = sum(1 for r in rows if r.get("pool") == "public")
    st["privateTotal"] = sum(1 for r in rows if r.get("pool") == "private")
    st["newLeads"] = sum(1 for r in rows if (r.get("lifecycle_stage") or "线索") == "线索" or r.get("stage") == "初步接触")
    st["pendingFollowUp"] = sum(1 for r in rows if r.get("next_follow_up_at") and not overdue(r, today))
    st["intentCustomers"] = sum(1 for r in rows if str(r.get("lifecycle_stage") or "") in ("意向", "方案", "洽谈"))
    st["wonCustomers"] = sum(1 for r in rows if is_won(r))
    st["overdueWarnings"] = sum(1 for r in rows if overdue(r, today))
    data["stats"] = st
    return data


# ===========================================================================
# 网关会话（签名 Cookie）与账号库
# ===========================================================================
def sign_session(payload: dict) -> str:
    # payload 用 base64url 编码：cookie 值里绝不能出现空格/引号/逗号（浏览器会拒收这种 cookie）
    data = base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    ).decode("ascii").rstrip("=")
    sig = hmac.new(GW_SECRET.encode(), data.encode(), hashlib.sha256).hexdigest()
    return data + "." + sig


def verify_gw_session(cookie_val: str):
    if not cookie_val or "." not in cookie_val:
        return None
    data, sig = cookie_val.rsplit(".", 1)
    exp = hmac.new(GW_SECRET.encode(), data.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(exp, sig):
        return None
    try:
        pad = "=" * (-len(data) % 4)
        return json.loads(base64.urlsafe_b64decode(data + pad).decode("utf-8"))
    except Exception:
        return None


DB_LOCK = threading.Lock()  # 跨线程保护 sqlite（ThreadingHTTPServer 每请求一线程）

# ---------------------------------------------------------------------------
# 租户配置存储（saas.db）
# 目的：把「每个客户能用哪些功能、能访问哪些资源、有哪些账号」从手工改
#       saas_config.json 升级为可在线读写，并给超管控制台提供数据源。
# 兼容：首次启动（tenants 表为空）时从 saas_config.json 播种，旧部署无感迁移。
# ---------------------------------------------------------------------------
SAAS_DB = CONFIG.get("saas_db", "/opt/wb/saas-test/saas.db")

# 可配置的功能清单 —— 新增功能只改这里，超管控制台会自动多出一个开关。
FEATURE_CATALOG = [
    ("engine", "AI 引擎", "定制版引擎原生界面：对话 / 智能体 / 知识库 / 工坊"),
    ("workbench", "企业工作台", "对话 / 智能体 / 知识库 / 自动化任务（原生界面）"),
    ("paixiang", "排样工坊", "纸箱排样 / 刀模图导出"),
    ("video", "视频工坊", "MiniMax 数字人口播 / 图生视频"),
    ("crm", "客户管理", "CRM 客户、公海与跟进"),
    ("erp", "ERP", "订单 / 产品 / 库存"),
    ("knowledge", "知识库", "企业知识库上传与检索"),
    ("agents", "智能体", "AI 智能体对话与协作"),
    ("automation", "自动化任务", "定时任务与每日简报"),
    ("finance", "财务", "财务报表"),
    ("members", "成员管理", "工作台子账号与角色"),
    ("dashboards", "经营看板", "进销存 / 制造 / CRM 只读看板（WorkHub）"),
]
FEATURE_KEYS = [k for k, _, _ in FEATURE_CATALOG]
FEATURE_TITLES = {k: t for k, t, _ in FEATURE_CATALOG}
FEATURE_DESCS = {k: d for k, _, d in FEATURE_CATALOG}

_conn = sqlite3.connect(SAAS_DB, check_same_thread=False)
_conn.row_factory = sqlite3.Row
_conn.executescript(
    """
    CREATE TABLE IF NOT EXISTS tenants (
      name TEXT PRIMARY KEY, display_name TEXT,
      status TEXT DEFAULT 'active', created_at TEXT);
    CREATE TABLE IF NOT EXISTS features (
      tenant TEXT, key TEXT, enabled INTEGER DEFAULT 0, PRIMARY KEY (tenant, key));
    CREATE TABLE IF NOT EXISTS permissions (
      tenant TEXT PRIMARY KEY, allowed_groups TEXT,
      member_isolation INTEGER DEFAULT 1, exclusive_agents TEXT,
      -- ADR-07 阶段4：多租户引擎上游地址（形如 http://127.0.0.1:3020）。
      -- 空 = 未登记 ⇒ 网关回 503，绝不回落全局 engine_base（会指到别人的引擎）。
      engine_base TEXT);
    CREATE TABLE IF NOT EXISTS accounts (
      tenant TEXT, username TEXT, pw_hash TEXT,
      role TEXT DEFAULT 'admin', is_active INTEGER DEFAULT 1,
      PRIMARY KEY (tenant, username));
    CREATE TABLE IF NOT EXISTS admins (
      username TEXT PRIMARY KEY, pw_hash TEXT, created_at TEXT);
    """
)
# 幂等迁移：ERP 库名（ADR-04）。dbfilter=^%d$ 时 Odoo 用 Host 选库，网关必须
# 知道「这个租户对应哪个库」，故把它落在 permissions 上（与 allowed_groups 同级）。
try:
    _conn.execute("ALTER TABLE permissions ADD COLUMN erp_db_name TEXT")
except sqlite3.OperationalError:
    pass  # 列已存在
# 幂等迁移：看板 Odoo 库名。与 erp_db_name 解耦 ---- 看板门禁是 features.dashboards，
# ERP UI 门禁是 features.erp；两者独立开关，但都指向「该租户的 Odoo 库」。
# /odoo/ 反代时网关以请求头 X-HC-ERP-DB 把库名传给 ai-odoo-tools（见 _proxy_odoo_dash）。
try:
    _conn.execute("ALTER TABLE permissions ADD COLUMN dash_db_name TEXT")
except sqlite3.OperationalError:
    pass  # 列已存在

# 幂等迁移：ADR-07 阶段 4 —— 引擎上游按租户化。
# 背景：ADR-03 初稿把 ENGINE_BASE 写成模块级常量，物理上无法把不同租户送到不同引擎；
#      叠加 nginx 里硬编码的 /saas/t/<t>/hc/ → 某端口，引擎流量根本不经过网关，
#      于是 features.engine / allowed_groups 对引擎界面一律不生效。
# 现在：① engine_base 落在 permissions 上按租户登记；② nginx 把租户入口交给网关；
#      ③ 网关按 _resolve() 出的租户取上游，并把租户身份以 X-HC-Tenant 头注入，
#      引擎据此绑定 AsyncLocalStorage 上下文（库级隔离，见 docs/ENGINE-MULTITENANT-PLAN.md）。
# 未登记 engine_base 的租户一律 503，**绝不回落全局 ENGINE_BASE** ——
# 回落等于把一个没配上游的租户指到别人的引擎上。
try:
    _conn.execute("ALTER TABLE permissions ADD COLUMN engine_base TEXT")
except sqlite3.OperationalError:
    pass  # 列已存在
_conn.commit()


def _now_iso():
    return datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def _sha(pw: str) -> str:
    return hashlib.sha256(pw.encode()).hexdigest()


def _jload(s, default):
    try:
        v = json.loads(s) if s else default
        return v if v is not None else default
    except Exception:
        return default


def _tenant_accounts_from_cfg(t, tc):
    """兼容旧配置里的账号写法：{用户名: 密码} 或 [用户名, ...]。"""
    accts = tc.get("accounts")
    if isinstance(accts, dict) and accts:
        return dict(accts)
    if isinstance(accts, list) and accts:
        return {u: ("admin123" if u == "admin" else "pw_" + t) for u in accts}
    return {"admin": "admin123"}


def seed_from_config():
    """幂等播种：只在对应表为空时执行，不影响已有在线配置。"""
    if _conn.execute("SELECT COUNT(*) FROM tenants").fetchone()[0] == 0:
        for name, tc in (CONFIG.get("tenants") or {}).items():
            _conn.execute(
                "INSERT OR REPLACE INTO tenants (name,display_name,status,created_at) VALUES (?,?,?,?)",
                (name, tc.get("display_name", name), tc.get("status", "active"), _now_iso()),
            )
            feats = tc.get("features") or {}
            for k in FEATURE_KEYS:
                _conn.execute(
                    "INSERT OR REPLACE INTO features (tenant,key,enabled) VALUES (?,?,?)",
                    (name, k, 1 if feats.get(k) else 0),
                )
            _conn.execute(
                "INSERT OR REPLACE INTO permissions "
                "(tenant,allowed_groups,member_isolation,exclusive_agents,engine_base) "
                "VALUES (?,?,?,?,?)",
                (name,
                 json.dumps(tc.get("allowed_groups") or [], ensure_ascii=False),
                 1 if tc.get("member_isolation", True) else 0,
                 json.dumps(tc.get("exclusive_agents") or [], ensure_ascii=False),
                 (tc.get("engine_base") or None)),
            )
            for u, p in _tenant_accounts_from_cfg(name, tc).items():
                _conn.execute(
                    "INSERT OR REPLACE INTO accounts (tenant,username,pw_hash,role,is_active) "
                    "VALUES (?,?,?,?,1)",
                    (name, u, _sha(p), "admin" if u == "admin" else "member"),
                )
        _conn.commit()

    # 功能清单是「一处定义」：新增 FEATURE_KEY 后给已有租户幂等补行，
    # 免得老部署加了新功能、却因 features 表里没这行而永远显示「关」。
    # 补行时的默认值取自 saas_config.json 里该租户的 features（缺省即关）；
    # 已有行一律不动（运行时真源仍是 saas.db）。
    with DB_LOCK:
        _cfg_tenants = CONFIG.get("tenants") or {}
        for _name in all_tenants():
            _dflt = ((_cfg_tenants.get(_name) or {}).get("features")) or {}
            for _k in FEATURE_KEYS:
                _conn.execute(
                    "INSERT OR IGNORE INTO features (tenant,key,enabled) VALUES (?,?,?)",
                    (_name, _k, 1 if _dflt.get(_k) else 0),
                )
        _conn.commit()

    if _conn.execute("SELECT COUNT(*) FROM admins").fetchone()[0] == 0:
        _conn.execute(
            "INSERT OR REPLACE INTO admins (username,pw_hash,created_at) VALUES (?,?,?)",
            (CONFIG.get("admin_username", "superadmin"),
             _sha(CONFIG.get("admin_password", "SuperAdmin#2026")), _now_iso()),
        )
        _conn.commit()


def all_tenants():
    return [r["name"] for r in _conn.execute("SELECT name FROM tenants ORDER BY created_at, name")]


def tenant_of(name: str):
    """返回与旧 tconf 兼容的配置字典（含 features / 权限 / 账号）。"""
    r = _conn.execute("SELECT * FROM tenants WHERE name=?", (name,)).fetchone()
    if not r:
        return None
    feats = {k: False for k in FEATURE_KEYS}
    for fr in _conn.execute("SELECT key,enabled FROM features WHERE tenant=?", (name,)):
        feats[fr["key"]] = bool(fr["enabled"])
    p = _conn.execute("SELECT * FROM permissions WHERE tenant=?", (name,)).fetchone()
    accts = [
        {"username": a["username"], "role": a["role"], "is_active": bool(a["is_active"])}
        for a in _conn.execute(
            "SELECT username,role,is_active FROM accounts WHERE tenant=? ORDER BY username", (name,))
    ]
    return {
        "name": name,
        "display_name": r["display_name"] or name,
        "status": r["status"] or "active",
        "features": feats,
        "allowed_groups": _jload(p["allowed_groups"] if p else None, []),
        "member_isolation": bool(p["member_isolation"]) if p else True,
        "exclusive_agents": _jload(p["exclusive_agents"] if p else None, []),
        # ★ ERP：db_name 为空 = 该租户没建库 ⇒ 网关 /erp/ 返回 503 而不是猜一个库。
        "erp": {"db_name": (p["erp_db_name"] if p else None) or ""},
        # ★ 看板库名（与 erp 解耦）；空 = 让 ai-odoo-tools 用它自己的默认库。
        "dash": {"db_name": (p["dash_db_name"] if p else None) or ""},
        "accounts": accts,
    }


def check_user(tenant: str, username: str, password: str) -> bool:
    with DB_LOCK:
        row = _conn.execute(
            "SELECT pw_hash,is_active FROM accounts WHERE tenant=? AND username=?",
            (tenant, username),
        ).fetchone()
    return bool(row and row["is_active"] and hmac.compare_digest(row["pw_hash"], _sha(password)))


def check_admin(username: str, password: str) -> bool:
    with DB_LOCK:
        row = _conn.execute("SELECT pw_hash FROM admins WHERE username=?", (username,)).fetchone()
    return bool(row and hmac.compare_digest(row["pw_hash"], _sha(password)))


seed_from_config()


# ---------------------------------------------------------------------------
# 配置写入（供超管控制台调用）
# ---------------------------------------------------------------------------
def update_tenant(name, body):
    """按字段局部更新租户配置；只更新 body 里出现的键。"""
    with DB_LOCK:
        if "display_name" in body:
            _conn.execute("UPDATE tenants SET display_name=? WHERE name=?",
                          (str(body["display_name"]), name))
        if "status" in body:
            st = str(body["status"])
            _conn.execute("UPDATE tenants SET status=? WHERE name=?",
                          (st if st in ("active", "disabled") else "active", name))
        if isinstance(body.get("features"), dict):
            for k, v in body["features"].items():
                if k in FEATURE_KEYS:
                    _conn.execute(
                        "INSERT OR REPLACE INTO features (tenant,key,enabled) VALUES (?,?,?)",
                        (name, k, 1 if v else 0))
        if "allowed_groups" in body:
            _conn.execute("UPDATE permissions SET allowed_groups=? WHERE tenant=?",
                          (json.dumps(body["allowed_groups"] or [], ensure_ascii=False), name))
        if "member_isolation" in body:
            _conn.execute("UPDATE permissions SET member_isolation=? WHERE tenant=?",
                          (1 if body["member_isolation"] else 0, name))
        if "exclusive_agents" in body:
            _conn.execute("UPDATE permissions SET exclusive_agents=? WHERE tenant=?",
                          (json.dumps(body["exclusive_agents"] or [], ensure_ascii=False), name))
        if "erp_db_name" in body:
            # ADR-04：该租户对应的 Odoo 库名（网关 /erp/ 反代时改写 Host 用它）。
            # 空字符串 = 清空（该租户没建 ERP 库）。
            _v = str(body["erp_db_name"] or "").strip() or None
            _conn.execute("UPDATE permissions SET erp_db_name=? WHERE tenant=?", (_v, name))
        if "dash_db_name" in body:
            _v = str(body["dash_db_name"] or "").strip() or None
            _conn.execute("UPDATE permissions SET dash_db_name=? WHERE tenant=?", (_v, name))
        _conn.commit()
    _engine_map_invalidate(name)


def add_tenant_account(tenant, username, password, role="member"):
    with DB_LOCK:
        _conn.execute(
            "INSERT OR REPLACE INTO accounts (tenant,username,pw_hash,role,is_active) "
            "VALUES (?,?,?,?,1)",
            (tenant, username, _sha(password), role if role in ("admin", "member") else "member"))
        _conn.commit()
    _engine_map_invalidate(tenant)


def _engine_map_invalidate(tenant):
    """租户配置改了（白名单/账号）→ 该租户的引擎身份映射作废，下次请求重建。"""
    try:
        with EDB_LOCK:
            _edb.execute("DELETE FROM engine_accounts WHERE tenant=?", (tenant,))
            _edb.commit()
    except Exception:
        pass


# ===========================================================================
# HTTP 处理
# ===========================================================================
class Handler(BaseHTTPRequestHandler):
    server_version = "SaaS-Test-Gateway/0.2"

    def log_message(self, *a):  # 静默
        pass

    # ---------- 基础工具 ----------
    def _gw_session(self):
        c = self.headers.get("Cookie", "")
        for part in c.split(";"):
            part = part.strip()
            if part.startswith("saas_session="):
                return verify_gw_session(part[len("saas_session="):])
        return None

    def _read_body(self):
        try:
            n = int(self.headers.get("Content-Length", 0) or 0)
        except Exception:
            n = 0
        return self.rfile.read(n) if n else b""

    def _send_bytes(self, status, body, ctype="application/json; charset=utf-8"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, obj, status=200):
        self._send_bytes(status, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _send_html(self, html: str, status=200):
        body = html.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # ---------- 租户应用（工坊）静态托管 ----------
    def _serve_static(self, root_dir, rel_path, rewrite=None):
        root = os.path.normpath(root_dir)
        full = os.path.normpath(os.path.join(root, rel_path or ""))
        if full != root and not full.startswith(root + os.sep):
            self._send_json({"error": "forbidden"}, 403)
            return
        if os.path.isdir(full):
            full = os.path.join(full, "index.html")
        if not os.path.isfile(full):
            self._send_json({"error": "not_found"}, 404)
            return
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        with open(full, "rb") as f:
            data = f.read()
        if rewrite is not None:
            data = rewrite(data.decode("utf-8", "ignore")).encode("utf-8")
            ctype = "text/html; charset=utf-8"
        self._send_bytes(200, data, ctype)

    def _serve_app(self, tenant, tconf, sub):
        """按租户功能开关放行应用；video 页内的 /api/video/* 改写成走本租户代理。"""
        rest = sub[len("apps/"):]
        app_key, _, tail = rest.partition("/")
        meta = APPS.get(app_key)
        if not meta:
            self._send_json({"error": "unknown_app", "app": app_key}, 404)
            return
        if not tconf.get("features", {}).get(meta.get("feature", app_key)):
            self._send_html(
                "<h1>功能未开通</h1><p>本租户未开通「%s」，请联系管理员。</p>" % meta.get("title", app_key),
                status=403,
            )
            return
        root = os.path.join(STATIC_DIR, meta.get("dir", app_key))
        rewrite = None
        if app_key == "video":
            pref = BASE + "/t/" + tenant + "/api/video/"

            def rewrite(t):  # noqa: F811
                return t.replace("/api/video/", pref)

        self._serve_static(root, tail, rewrite)

    # ---------- 视频工坊后端代理（/api/video/* → 工作台） ----------
    def _proxy_video(self, method, tenant, tconf, sub, query):
        if not tconf.get("features", {}).get("video"):
            self._send_json({"error": "feature_disabled", "feature": "video"}, 403)
            return
        if not VIDEO_BACKEND:
            self._send_json({"error": "video_backend_not_configured"}, 503)
            return
        url = VIDEO_BACKEND + "/" + sub + (("?" + query) if query else "")
        body = self._read_body() if method in ("POST", "PUT", "PATCH") else None
        ctype = self.headers.get("Content-Type", "application/json")
        extra = {}
        tok = workbench_token()
        if tok:
            extra["Authorization"] = "Bearer " + tok
        st, headers, raw = _upstream_request(url, method, body, ctype, extra_headers=extra)
        self._send_bytes(st, raw, _hget(headers, "Content-Type", "application/json"))

    # ------------------------------------------------------------------
    # 企业工作台「原生 UI」透传（/t/<tenant>/wb/*）
    # 目标：门户里直接看到工作台整套界面（含知识库），不改工作台一行代码。
    # 只做两件「不可省」的事：① 首页注入登录 token（免二次登录）；
    # ② 改写 3 个非 /api 根路径（否则会跑出门户前缀）。/api/* 一律不动 ——
    # 它走同源根路径，由 nginx 直连工作台 :8000（WebSocket 升级也由 nginx 到 :8000）。
    # ------------------------------------------------------------------
    def _wb_patch_html(self, data: bytes) -> bytes:
        tok = workbench_token()
        if not tok:
            # 拿不到工作台签名密钥时不注入：页面会自己弹登录框，功能不受影响。
            return data
        html = data.decode("utf-8", "ignore")
        js = (
            "<script>(function(){try{localStorage.setItem('wb_token',%s);}"
            "catch(e){}})();</script>"
        ) % json.dumps(tok)
        if "</head>" in html:
            html = html.replace("</head>", js + "</head>", 1)
        else:
            html = js + html
        return html.encode("utf-8")

    def _wb_rewrite_js(self, data: bytes, tenant: str) -> bytes:
        t = data.decode("utf-8", "ignore")
        pre = BASE + "/t/" + tenant
        for old, new in (
            ('"/video/"', '"%s/apps/video/"' % pre),
            ("'/video/'", "'%s/apps/video/'" % pre),
            ('"/paixiang/"', '"%s/apps/paixiang/"' % pre),
            ("'/paixiang/'", "'%s/apps/paixiang/'" % pre),
            ('"/avatars/', '"%s/wb/avatars/' % pre),
            ("'/avatars/", "'%s/wb/avatars/" % pre),
        ):
            t = t.replace(old, new)
        return t.encode("utf-8")

    # ------------------------------------------------------------------
    # 引擎原生界面代理（ADR-07 阶段4 / 方案B）
    # 路由形态：<门户前缀>/hc/<引擎相对路径>
    #   - 子域模式：<tenant>.<基域>/hc/chat
    #   - IP 路径：<host>/saas/t/<tenant>/hc/chat
    #
    # 三件必做的事：
    #   ① 门禁 features.engine（未开通 403）——这才是真正的门禁，
    #      门户卡片那里（_app_html）只是把卡片置灰，输入 URL 仍能进。
    #   ② 上游按租户解析（_engine_base_for，未登记 503，绝不回落全局）。
    #   ③ 注入 X-HC-Tenant，让引擎绑定该租户的 messages.db（库级隔离）。
    #
    # ⚠️ 资源前缀重写（本代理最容易踩的坑）：
    #   引擎那份 dist 是按 **构建期** base（铭洋的 /saas/t/mingyang/hc/）打出来的，
    #   index.html 里的 <script src="/saas/t/mingyang/hc/assets/xxx.js"> 是**写死**的
    #   （前端 utils/url.ts 的 BUILD_BASE 注释明确写了「资源 URL 只能用这个」）。
    #   而前端**接口与 WS** 用的是运行期推导的 APP_BASE（deriveRuntimeBase 取末段
    #   "hc" 作锚点在 pathname 里定位），所以同一份产物在 /saas/t/sanshi/hc/ 下
    #   接口与 WS 都正确、**只有静态资源会去请求铭洋的前缀**。
    #   ⇒ 必须把 HTML 里的旧前缀重写成当前租户前缀，否则 sanshi 下白屏（资源 404）。
    #   JS 内部若也烤死了该前缀（import.meta.env.BASE_URL 已进产物）同样要改。
    #
    # ⚠️ WebSocket 不走本代理：http.server 物理上做不了 WS 代理，
    #   /ws 由 nginx 精确匹配后直连引擎并注入同样的 X-HC-Tenant（覆盖语义）。
    # ------------------------------------------------------------------
    _ENGINE_ASSET_PATCHES = ("text/html", "javascript", "ecmascript", "css")

    def _hc_prefix(self, tenant, mode):
        """当前租户挂载引擎的浏览器侧前缀（尾斜杠已含）。"""
        if mode == "sub":
            return "/hc/"
        return BASE + "/t/" + tenant + "/hc/"

    def _hc_patch_bytes(self, raw, ctype, old_pfx, new_pfx):
        """把响应体里的资源挂载前缀换成当前租户的。

        要同时认得**两种产物形态**（2026-10-12 踩坑：只认第一种，
        第二种直接白屏而首页居然正常，极易误判为"前端坏了"）：

        A. 构建期绑定租户（旧）：`src="/saas/t/mingyang/hc/assets/x.js"`
           —— 靠整串替换 old_pfx → new_pfx。
        B. 中性产物（新正解）：`src="/assets/x.js"`

        🔴 早退条件必须比 **两个形态** 都严：原来 `if old_pfx == new_pfx: return raw`
           （"铭洋访问自己就不用改"）在中性产物下是错的——它照样要把根绝对路径
           挂回 `/saas/t/mingyang/hc/`，否则铭洋自己白屏。
           所以只有「旧形态前缀确实存在」时才允许早退。
        """
        try:
            text = raw.decode("utf-8")
        except UnicodeDecodeError:
            return raw  # 二进制（图片/字体）不含前缀，不动
        #🔴 中性产物的构建前缀就是 `/`，**绝不能拿它做整串替换** ——
        #   `text.replace('/', new_pfx)` 会把 HTML 里每一个斜杠都换掉（灾难）。
        #   只有当旧前缀**至少有一段目录名**时才走整串替换。
        bare_old = old_pfx.rstrip("/").lstrip("/")
        bare_new = new_pfx.rstrip("/").lstrip("/")
        has_old = bool(bare_old) and (bare_old in text)
        has_root_asset = ('src="/' in text) or ('href="/' in text)
        if old_pfx == new_pfx and not has_root_asset:
            return raw  # 无需改写，避免无谓的整包解码（dist 很大）
        if has_old:
            text = text.replace(old_pfx, new_pfx)
        # 中性产物：把 src="/xxx" / href="/xxx" 挂回当前租户前缀。
        # 只处理「根绝对且是我们管的静态资源」，避免误伤 API 绝对路径
        # （/api/... 由前端运行期推导，不在这里改）。
        if any(marker in text for marker in ('src="/', 'href="/')):
            # ⚠️ 组 4 是**去掉前导斜杠**的路径，所以比对基准也要去掉斜杠 ——
            #    否则「已带前缀」的判断永远不成立，重复挂前缀成
            #    /saas/t/sanshi/hc/saas/t/sanshi/hc/...（2026-10-12 自测抓出）。

            def _fix_attr(m):
                # 组：1=属性名 2='=' 3=引号 4=根绝对路径（不含前导 /）
                name, eq, quote, value = m.groups()
                if bare_old and value.startswith(bare_old + "/"):
                    return m.group(0)      # 已带构建前缀，幂等不动
                if bare_new and value.startswith(bare_new + "/"):
                    return m.group(0)      # 已带当前租户前缀，幂等不动
                if not _is_hc_static_path(value):
                    return m.group(0)      # /api/... 之类，前端运行期推导
                return "%s%s%s%s%s%s" % (name, eq, quote, new_pfx, value, quote)

            text = _HC_ROOT_ASSET_RE.sub(_fix_attr, text)
        return text.encode("utf-8")

    def _proxy_engine(self, method, tenant, tconf, sub, query, mode):
        if not tconf.get("features", {}).get("engine"):
            self._send_html(
                "<h1>功能未开通</h1><p>本租户未开通「AI 引擎」，请联系管理员。</p>",
                status=403)
            return
        # ⚠️ 上游配置必须用 tenant_engine_conf()（专查 permissions.engine_base），
        #    **不能**直接用 tconf —— tconf 来自 tenant_of()，那里没有 engine_base 键，
        #    传错会让每个租户都判成「未登记」而 503（本轮预演实测踩到）。
        ecfg = tenant_engine_conf(tenant)
        # sub 形如 "hc" / "hc/chat" / "hc/assets/x.js" / "hc/api/auth/me"
        rest = sub[len("hc"):].lstrip("/")
        # 引擎根路径本身就是 SPA 入口（回落到 /chat 由前端路由接手）
        url = "/" + rest + (("?" + query) if query else "")
        body = self._read_body() if method in ("POST", "PUT", "PATCH", "DELETE") else None
        ctype = self.headers.get("Content-Type", "application/octet-stream")

        cookie = self.headers.get("Cookie") or None
        try:
            st, headers, raw = _engine_request(
                url, method, cookie=cookie, body=body, ctype=ctype,
                tenant=tenant, tconf=ecfg)
        except _EngineNotConfigured:
            # 未登记上游 ⇒ 503 并说明原因，绝不回落全局 ENGINE_BASE。
            self._send_json(
                {"error": "engine_not_configured", "tenant": tenant,
                 "detail": "该租户未登记 engine_base，请管理员在 saas.db 的 permissions 表登记"},
                503)
            return
        except Exception as e:
            self._send_json(
                {"error": "engine_unreachable", "tenant": tenant, "detail": str(e)}, 502)
            return

        out_ctype = _hget(headers, "Content-Type", "application/octet-stream")
        low = (out_ctype or "").lower()
        if any(k in low for k in self._ENGINE_ASSET_PATCHES):
            raw = self._hc_patch_bytes(raw, out_ctype, ENGINE_BUILD_BASE,
                                       self._hc_prefix(tenant, mode))
        # 🔴 ADR-07 品牌运行期注入：一份 dist 服务多租户，<title> 与
        #    window.__BRAND_NAME__ 必须在**响应时**按当前租户改写。
        #    否则第二个租户会看到构建期那个客户的名（品牌红线）。
        #🔴 顺序要紧：先注入 __APP_BASE__（决定 JS 运行期路径推导），
        #    再注入品牌 —— 两者都改 HTML，但品牌注入会重写 <title>，互不干扰。
        if "text/html" in low:
            # 🔴 base 必须最先注入：<base> 要在 head 内、任何相对 URL 之前，
            #    且只认第一个（见 _inject_html_base 注释里的二级路由白屏事故）。
            raw = _inject_html_base(raw, self._hc_prefix(tenant, mode))
            raw = _inject_base(raw, self._hc_prefix(tenant, mode))
            raw = _inject_brand(raw, (tconf.get("display_name") or "").strip())
            # 🔴 工坊清单同样必须运行期注入：一份中性 dist 不带客户档案 ⇒
            #    构建期清单恒空 ⇒ 所有租户的「工坊」页都是「尚未开通工坊」
            #    （2026-10-12 铭洋排样工坊消失的真因）。按本租户 features 算。
            raw = _inject_workshop_apps(raw, workshop_apps_for(tconf))
        # Set-Cookie 若带了 Path=<构建期前缀>（引擎按自己知道的挂载前缀签发），
        # 必须按当前租户前缀重写，否则浏览器在 /saas/t/sanshi/hc/ 下根本收不到会话。
        sc = _hget(headers, "Set-Cookie", "")
        new_pfx = self._hc_prefix(tenant, mode)
        if sc and ENGINE_BUILD_BASE != new_pfx:
            self.send_response(st)
            self.send_header("Content-Type", out_ctype)
            self.send_header("Set-Cookie",
                             sc.replace("Path=" + ENGINE_BUILD_BASE, "Path=" + new_pfx))
            for hdr in ("Cache-Control", "ETag", "Last-Modified"):
                v = _hget(headers, hdr, "")
                if v:
                    self.send_header(hdr, v)
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        # 🔴 HTML 必须禁止缓存（2026-10-12白屏事故的最后一环）。
        #   index.html 引用的是**带哈希**的 assets，换版后 URL 天然变化；
        #   但浏览器一旦把旧 HTML 缓存住，它仍会请求**旧哈希**的文件 ——
        #   那些文件已被新版覆盖删掉 ⇒ 404 ⇒ CSS 因 MIME 被拒、JS 不执行、
        #   #root 永远空。表现是「服务端明明返回 200，浏览器却是白屏」。
        #   带哈希的 assets 本身可以长期缓存，所以只禁 HTML，不动静态资源。
        if "text/html" in low:
            self.send_response(st)
            self.send_header("Content-Type", out_ctype)
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
            self.send_header("Pragma", "no-cache")
            # 🔴 ETag/Last-Modified 一律不透传：带哈希产物的 ETag 会让浏览器
            #    拿 304 复用旧 HTML，与上面的 no-cache 直接冲突（no-cache
            #    仍允许带校验头的条件请求）。
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._send_bytes(st, raw, out_ctype)

    def _proxy_workbench(self, method, tenant, tconf, sub, query):
        if not tconf.get("features", {}).get("workbench"):
            self._send_html(
                "<h1>功能未开通</h1><p>本租户未开通「企业工作台」，请联系管理员。</p>",
                status=403)
            return
        if not WB_UI:
            self._send_json({"error": "workbench_ui_not_configured"}, 503)
            return
        path = sub[len("wb"):].lstrip("/")
        url = WB_UI + "/" + path + (("?" + query) if query else "")
        body = self._read_body() if method in ("POST", "PUT", "PATCH", "DELETE") else None
        ctype = self.headers.get("Content-Type", "application/octet-stream")
        st, headers, raw = _upstream_request(url, method, body, ctype)
        out_ctype = _hget(headers, "Content-Type", "application/octet-stream")
        low = (out_ctype or "").lower()
        if "text/html" in low:
            raw = self._wb_patch_html(raw)
            out_ctype = "text/html; charset=utf-8"
        elif "javascript" in low or "ecmascript" in low:
            raw = self._wb_rewrite_js(raw, tenant)
        self._send_bytes(st, raw, out_ctype)

    # ------------------------------------------------------------------
    # Odoo 反代（ADR-04：一租户一库 · Host 改写为库名）
    # 路由形态：<门户前缀>/erp/<odoo 原始路径>
    #   - 子域模式：mingyang.sanshiai.com/erp/web/login
    #   - IP 路径：101.43.152.61/saas/t/mingyang/erp/web/login
    # 三件必做的事：① 门禁 features.erp ② Host 改写为 tconf.erp.db_name
    # ③ 上游给的根绝对跳转（Location: /web/...）与页面内根绝对路径都要挂回
    #    门户前缀，否则浏览器一跳就出了反代范围。
    # ⚠️ 已知取舍：只对 html/js/css/json 里的 "/web" "/odoo" "/static" 等
    #    根绝对路径做前缀改写，属于尽力而为；Odoo 前端较重的页面（编辑器/
    #    邮件内嵌）可能仍有漏网路径。真正干净的形态是给 ERP 单独一个子域，
    #    让它根挂载 —— 那属于后续决策，不在本轮。
    # ------------------------------------------------------------------
    def _odoo_prefix(self, tenant, mode):
        return "" if mode == "sub" else (BASE + "/t/" + tenant)

    def _odoo_rewrite(self, raw: bytes, ctype: str) -> bytes:
        low = (ctype or "").lower()
        if not any(k in low for k in ("html", "javascript", "css", "json", "text/plain")):
            return raw
        t = raw.decode("utf-8", "ignore")
        pre = getattr(self, "_odoo_pre", "")
        if not pre:
            return raw
        for seg in ("/web", "/odoo", "/static", "/longpolling", "/web_editor", "/mail", "/bus"):
            t = t.replace('"%s/' % seg, '"%s%s/' % (pre, seg))
            t = t.replace("'%s/" % seg, "'%s%s/" % (pre, seg))
            t = t.replace("url(%s/" % seg, "url(%s%s/" % (pre, seg))
        return t.encode("utf-8")

    def _proxy_odoo(self, method, tenant, tconf, sub, query, mode):
        if not (tconf.get("features", {}) or {}).get("erp"):
            self._send_html(
                "<h1>功能未开通</h1><p>本租户未开通「ERP」，请联系管理员。</p>",
                status=403)
            return
        db = str(((tconf.get("erp") or {}).get("db_name")) or "").strip()
        if not db:
            self._send_json({
                "error": "erp_db_not_configured",
                "tenant": tenant,
                "hint": "在 saas_config.json 的该租户下补 erp.db_name（如 erp_mingyang），并确认 Odoo dbfilter 已切 ^%d$",
            }, 503)
            return
        pre = self._odoo_prefix(tenant, mode) + "/erp"
        self._odoo_pre = pre
        path = sub[len("erp"):].lstrip("/")
        url = ODOO_UI + "/" + path + (("?" + query) if query else "")
        body = self._read_body() if method in ("POST", "PUT", "PATCH") else None
        ctype = self.headers.get("Content-Type", "application/octet-stream")
        extra = {
            "Host": db,  # ★ 租户隔离的落点：Odoo 用 Host 选库
            "Accept-Encoding": "identity",
            "X-Forwarded-Proto": self.headers.get("X-Forwarded-Proto", "http"),
            "X-Forwarded-Host": self.headers.get("Host", ""),
        }
        ck = self.headers.get("Cookie")
        if ck:
            extra["Cookie"] = ck
        st, headers, raw = _upstream_request(url, method, body, ctype, extra_headers=extra)
        loc = _hget(headers, "Location")
        if loc and loc.startswith("/") and not loc.startswith(pre):
            self.send_response(st if 300 <= st < 400 else 303)
            self.send_header("Location", pre + "/" + loc.lstrip("/"))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        out_ctype = _hget(headers, "Content-Type", "application/octet-stream")
        raw = self._odoo_rewrite(raw, out_ctype)
        self.send_response(st)
        self.send_header("Content-Type", out_ctype)
        sc = _hget(headers, "Set-Cookie")
        if sc:
            # 透传 Odoo 的 session_id（否则登录态不保持）
            self.send_header("Set-Cookie", sc)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    # ------------------------------------------------------------------
    # WorkHub 看板反代（与 /erp/ 同源门禁 features.erp，但纯 JSON REST）
    # 路由形态：<门户前缀>/odoo/<聚合服务路径>
    #   - 子域模式：mingyang.sanshiai.com/odoo/api/odoo/manufacturing
    #   - IP 路径：101.43.152.61/saas/t/mingyang/odoo/api/odoo/manufacturing
    # 三件必做的事：① 门禁 features.erp ② 上游指向 DASH_UI(:8802)
    # ③ 透传 Cookie / 原样回 JSON。看板是只读聚合，不做 HTML 改写。
    # ⚠️ 安全边界：与 /erp/ 同一套 —— 只有开通 ERP 的租户能进；数据来自同一
    #    Odoo 库，故无需额外租户隔离（多租户 ERP 待 E1:8069 收口后随 dbfilter=^%d$ 生效）。
    # ------------------------------------------------------------------
    def _proxy_odoo_dash(self, method, tenant, tconf, sub, query, mode):
        if not (tconf.get("features", {}) or {}).get("dashboards"):
            self._send_html(
                "<h1>功能未开通</h1><p>本租户未开通「经营看板」，请联系管理员。</p>",
                status=403)
            return
        if not str(((tconf.get("dash") or {}).get("db_name")) or "").strip():
            # 未配库名 = 该租户没有自己的 Odoo 库 ⇒ 直接拒绝。
            # 绝不回落到 ai-odoo-tools 的默认库：那会读到别的租户的数据（跨租户泄漏）。
            self._send_json({
                "error": "dash_db_not_configured",
                "tenant": tenant,
                "hint": "给该租户配 dash_db_name（如 erp_mingyang），并确认 Odoo 已建对应库",
            }, 503)
            return
        pre = ("" if mode == "sub" else (BASE + "/t/" + tenant)) + "/odoo"
        path = sub[len("odoo"):].lstrip("/")
        url = DASH_UI + "/" + path + (("?" + query) if query else "")
        body = self._read_body() if method in ("POST", "PUT", "PATCH", "DELETE") else None
        ctype = self.headers.get("Content-Type", "application/json")
        extra = {
            "Accept-Encoding": "identity",
            "X-Forwarded-Proto": self.headers.get("X-Forwarded-Proto", "http"),
            "X-Forwarded-Host": self.headers.get("Host", ""),
        }
        _dash_db = str(((tconf.get("dash") or {}).get("db_name")) or "").strip()
        if _dash_db:
            # ★ 租户隔离落点：ai-odoo-tools 按此头选库（值 = 该租户的 Odoo 库名）。
            extra["X-HC-ERP-DB"] = _dash_db
        ck = self.headers.get("Cookie")
        if ck:
            extra["Cookie"] = ck
        st, headers, raw = _upstream_request(url, method, body, ctype, extra_headers=extra)
        loc = _hget(headers, "Location")
        if loc and loc.startswith("/") and not loc.startswith(pre):
            status = st if 300 <= st < 400 else 303
            self.send_response(status)
            self.send_header("Location", pre + "/" + loc.lstrip("/"))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        out_ctype = _hget(headers, "Content-Type", "application/json; charset=utf-8")
        if "application/json" in (out_ctype or "").lower():
            # 给 JSON 响应补 tenant / 防缓存；不改写内容。
            self.send_response(st)
            self.send_header("Content-Type", out_ctype)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        # 非 JSON（健康检查文本等）原样透传
        self.send_response(st)
        self.send_header("Content-Type", out_ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _resolve(self):
        """解析租户，返回 (tenant, sub, query, mode)。sub 不带前导斜杠。"""
        up = urlparse(self.path)
        host = (self.headers.get("Host", "") or "").split(":")[0].strip().lower()
        if BASE_DOMAIN and host.endswith("." + BASE_DOMAIN):
            label = host[: -len("." + BASE_DOMAIN)]
            if label and "." not in label:
                return label, up.path.strip("/"), up.query, "sub"
        parts = [p for p in up.path.split("/") if p]
        if len(parts) >= 2 and parts[0] == "t":
            return parts[1], "/".join(parts[2:]), up.query, "path"
        return None, None, up.query, "path"

    @staticmethod
    def _is_proxyable(sub: str) -> bool:
        if not sub.startswith("api/"):
            return False
        first = sub[len("api/"):].split("/")[0]
        return first in PROXY_API_PREFIXES

    # ---------- 业务代理（阶段2：按租户凭据 + 公海收边） ----------
    def _proxy_business(self, method, tenant, sub, query, sess):
        ck = engine_cookie_for(tenant, sess.get("username"))
        if not ck:
            self._send_json({"error": "engine_credential_unavailable", "tenant": tenant}, 502)
            return
        url = "/" + sub + (("?" + query) if query else "")
        body = None
        if method in ("POST", "PUT", "PATCH"):
            body = self._read_body()
        ctype = self.headers.get("Content-Type", "application/json")
        st, headers, raw = _engine_request(url, method, cookie=ck, body=body, ctype=ctype,
                                          tenant=tenant, tconf=tenant_engine_conf(tenant))
        ctype_out = headers.get("Content-Type", "application/json; charset=utf-8")
        # 读路径收边：仅对 JSON 且非流式的响应做过滤
        if method == "GET" and "json" in (ctype_out or "").lower():
            try:
                data = json.loads(raw.decode("utf-8"))
                allowed = tenant_owner_ids(tenant)
                data = scope_filter(data, allowed)
                data = _recount_stats(data)
                raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
                ctype_out = "application/json; charset=utf-8"
            except Exception:
                pass  # 解析失败则原样透传
        self._send_bytes(st, raw, ctype_out)

    # ---------- 超管控制台（配置每个客户的功能与权限） ----------
    def _admin_sub(self):
        """请求的是超管控制台路径时返回其子路径（不含前导斜杠），否则 None。"""
        p = urlparse(self.path).path
        if BASE and p.startswith(BASE):
            p = p[len(BASE):]
        if p in ("/admin", "/admin/"):
            return ""
        if p.startswith("/admin/"):
            return p[len("/admin/"):]
        return None

    def _admin_session(self):
        c = self.headers.get("Cookie", "")
        for part in c.split(";"):
            part = part.strip()
            if part.startswith(ADMIN_COOKIE + "="):
                s = verify_gw_session(part[len(ADMIN_COOKIE) + 1:])
                if s and s.get("role") == "superadmin":
                    return s
        return None

    def _admin_guard(self):
        if self._admin_session():
            return True
        self._send_json({"error": "admin_not_authenticated"}, 401)
        return False

    def _set_cookie(self, name, value, max_age, path):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "") == "https" else ""
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header(
            "Set-Cookie",
            name + "=" + value + "; Path=" + path + "; Max-Age=" + str(max_age) +
            "; HttpOnly; SameSite=Lax" + secure,
        )
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _admin_handle(self, sub):
        """超管控制台路由；处理了返回 True。"""
        method = self.command
        if sub in ("", "index.html"):
            self._send_html(_admin_html())
            return True
        if not sub.startswith("api/"):
            return False

        api = sub[len("api/"):]

        if api == "login" and method == "POST":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
            except Exception:
                self._send_json({"error": "bad_body"}, 400)
                return True
            u = str(body.get("username", "")).strip()
            if check_admin(u, str(body.get("password", ""))):
                tok = sign_session({"role": "superadmin", "username": u})
                self._set_cookie(ADMIN_COOKIE, tok, 86400, BASE + "/")
            else:
                self._send_json({"error": "invalid_credentials"}, 401)
            return True

        if api == "logout" and method == "POST":
            self._set_cookie(ADMIN_COOKIE, "", 0, BASE + "/")
            return True

        if not self._admin_guard():
            return True

        if api == "meta":
            self._send_json({
                "features": [{"key": k, "title": t, "desc": d} for k, t, d in FEATURE_CATALOG],
                "admin": (self._admin_session() or {}).get("username"),
                "engine_base": ENGINE_BASE,
            })
            return True

        if api == "engine-groups":
            try:
                data = engine_get("/api/groups")
            except Exception as e:
                self._send_json({"error": str(e)}, 502)
                return True
            raw = data.get("groups", {})
            out = []
            if isinstance(raw, dict):
                for k, v in raw.items():
                    out.append({"jid": k, "name": (v or {}).get("name", k)})
            elif isinstance(raw, list):
                for g in raw:
                    if isinstance(g, dict):
                        out.append({"jid": g.get("jid") or g.get("key"), "name": g.get("name")})
            self._send_json({"groups": out})
            return True

        if api == "tenants":
            if method == "GET":
                self._send_json({"tenants": [tenant_of(t) for t in all_tenants()]})
                return True
            if method == "POST":
                try:
                    body = json.loads(self._read_body().decode("utf-8") or "{}")
                except Exception:
                    self._send_json({"error": "bad_body"}, 400)
                    return True
                name = str(body.get("name", "")).strip().lower()
                if not name or not name.replace("-", "").replace("_", "").isalnum():
                    self._send_json(
                        {"error": "invalid_name", "hint": "租户名只能用小写字母、数字、-、_"}, 400)
                    return True
                with DB_LOCK:
                    if _conn.execute("SELECT 1 FROM tenants WHERE name=?", (name,)).fetchone():
                        self._send_json({"error": "exists"}, 409)
                        return True
                    _conn.execute(
                        "INSERT INTO tenants (name,display_name,status,created_at) VALUES (?,?,?,?)",
                        (name, str(body.get("display_name") or name), "active", _now_iso()))
                    for k in FEATURE_KEYS:
                        _conn.execute(
                            "INSERT OR REPLACE INTO features (tenant,key,enabled) VALUES (?,?,?)",
                            (name, k, 1 if (body.get("features") or {}).get(k) else 0))
                    _conn.execute(
                        "INSERT OR REPLACE INTO permissions "
                        "(tenant,allowed_groups,member_isolation,exclusive_agents) VALUES (?,?,?,?)",
                        (name, json.dumps(body.get("allowed_groups") or [], ensure_ascii=False),
                         1 if body.get("member_isolation", True) else 0, "[]"))
                    _conn.commit()
                pwd = str(body.get("admin_password") or "").strip()
                add_tenant_account(name, "admin", pwd or (name + "#2026"), "admin")
                self._send_json({"ok": True, "tenant": tenant_of(name)})
                return True

        if api.startswith("tenants/"):
            seg = api[len("tenants/"):].split("/")
            name = seg[0]
            if not tenant_of(name):
                self._send_json({"error": "unknown_tenant"}, 404)
                return True
            if len(seg) == 1:
                if method == "DELETE":
                    with DB_LOCK:
                        for tb in ("features", "permissions", "accounts"):
                            _conn.execute("DELETE FROM %s WHERE tenant=?" % tb, (name,))
                        _conn.execute("DELETE FROM tenants WHERE name=?", (name,))
                        _conn.commit()
                    _engine_map_invalidate(name)
                    self._send_json({"ok": True})
                    return True
                if method == "POST":
                    try:
                        body = json.loads(self._read_body().decode("utf-8") or "{}")
                    except Exception:
                        self._send_json({"error": "bad_body"}, 400)
                        return True
                    update_tenant(name, body)
                    self._send_json({"ok": True, "tenant": tenant_of(name)})
                    return True
            if len(seg) >= 2 and seg[1] == "accounts":
                if len(seg) == 2 and method == "POST":
                    try:
                        body = json.loads(self._read_body().decode("utf-8") or "{}")
                    except Exception:
                        self._send_json({"error": "bad_body"}, 400)
                        return True
                    u = str(body.get("username", "")).strip()
                    p = str(body.get("password", ""))
                    if not u or len(p) < 6:
                        self._send_json(
                            {"error": "invalid_account", "hint": "账号名必填，密码至少 6 位"}, 400)
                        return True
                    add_tenant_account(name, u, p, str(body.get("role") or "member"))
                    self._send_json({"ok": True, "accounts": tenant_of(name)["accounts"]})
                    return True
                if len(seg) == 4 and seg[3] == "delete":
                    with DB_LOCK:
                        _conn.execute("DELETE FROM accounts WHERE tenant=? AND username=?",
                                      (name, seg[2]))
                        _conn.commit()
                    _engine_map_invalidate(name)
                    self._send_json({"ok": True, "accounts": tenant_of(name)["accounts"]})
                    return True
        return False

    # ---------- GET ----------
    def do_GET(self):
        asub = self._admin_sub()
        if asub is not None:
            if not self._admin_handle(asub):
                self._send_html("<h1>404</h1>", status=404)
            return
        tenant, sub, query, mode = self._resolve()
        if tenant is None:
            # 裸入口：跳到默认租户（不再硬编码 demo）。
            if DEFAULT_TENANT:
                self.send_response(302)
                self.send_header("Location", BASE + "/t/" + DEFAULT_TENANT + "/")
                self.end_headers()
            else:
                self._send_html("<h1>未配置租户</h1><p>saas_config.json 的 tenants 为空。</p>", status=404)
            return

        tconf = tenant_of(tenant)
        if tconf is None:
            self._send_html("<h1>未知租户</h1><p>没有这个租户。</p>", status=404)
            return
        if tconf.get("status") != "active":
            self._send_html(
                "<h1>该租户已停用</h1><p>租户 %s 已被管理员停用，请联系服务方。</p>" % tenant,
                status=403)
            return

        if sub in ("", "/"):
            # 租户根路径直接进 AI 引擎对话页（2026-10-09 用户要求）。
            # 理由：客户拿到手的就这一个网址，不该先看到一个门户登录、
            # 点进引擎再登第二次。两种形态都由 api_prefix 推导：
            #   子域   mingyang.sanshiai.com/        → 302 /hc/chat
            #   IP路径 101.43.152.61/saas/t/<t>/    → 302 /saas/t/<t>/hc/chat
            # ⚠️ 门户页没有删，挪到 /portal/ 下面（内部看功能开关与 ?debug=1 面板用）。
            _pfx = "" if mode == "sub" else BASE + "/t/" + tenant
            self.send_response(302)
            self.send_header("Location", _pfx + "/hc/chat")
            self.end_headers()
            return

        if sub == "portal":
            # 原门户页（应用入口卡 + ?debug=1 验收面板）。客户默认看不见了。
            self._send_html(self._app_html(tenant, tconf, mode))
            return

        if sub == "hc" or sub.startswith("hc/"):
            # ADR-07 方案B：引擎原生界面走网关（过 features.engine 门禁 + 注入租户头）。
            # ⚠️ WebSocket /ws **不走这里**（http.server 做不了 WS 代理）：
            #    nginx 会用更精确的 location 把 /ws 直连引擎并注入同样的 X-HC-Tenant。
            # 裸 /hc 与 /hc/ 都交给引擎（引擎根即 SPA 入口，index.html 自己回退到 /chat），
            # 不做 302 补斜杠 —— 引擎的静态服务对两种形态都回 index.html。
            self._proxy_engine("GET", tenant, tconf, sub, query, mode)
            return

        sess = self._gw_session()
        # 必须补尾斜杠：否则页面内的相对路径（fonts.css / app.js）会解析到父级目录。
        # 坑：_resolve() 重建 sub 时会丢掉尾部斜杠（"/wb/" 与 "/wb" 都变成 "wb"），
        # 所以只能看原始 path 判断是否已带斜杠，否则 /wb/ 会被无限 302 循环。
        if sub == "wb" and not urlparse(self.path).path.endswith("/"):
            tail = "/wb/" if mode == "sub" else (BASE + "/t/" + tenant + "/wb/")
            self.send_response(302)
            self.send_header("Location", tail)
            self.end_headers()
            return
        if sub == "wb" or sub.startswith("wb/"):
            if not sess or sess.get("tenant") != tenant:
                loc = "/" if mode == "sub" else (BASE + "/t/" + tenant + "/")
                self.send_response(302)
                self.send_header("Location", loc)
                self.end_headers()
                return
            self._proxy_workbench("GET", tenant, tconf, sub, query)
            return
        if sub == "erp" or sub.startswith("erp/"):
            # 免门户会话：口径是「租户功能开关 features.erp」，由 _proxy_odoo 判定
            # （与 apps/ 工坊同一套理由：客户从引擎点过来不该被弹去门户登录）。
            # 裸 /erp 补尾斜杠，否则 Odoo 相对路径会解析到 /erp 的父级。
            if sub == "erp" and not urlparse(self.path).path.endswith("/"):
                tail = "/erp/" if mode == "sub" else (BASE + "/t/" + tenant + "/erp/")
                self.send_response(302)
                self.send_header("Location", tail)
                self.end_headers()
                return
            self._proxy_odoo("GET", tenant, tconf, sub, query, mode)
            return
        if sub == "odoo" or sub.startswith("odoo/"):
            # WorkHub 看板（ai-odoo-tools）：与 /erp/ 同源门禁 features.erp。
            # 裸 /odoo 补尾斜杠，否则相对路径解析到父级。
            if sub == "odoo" and not urlparse(self.path).path.endswith("/"):
                tail = "/odoo/" if mode == "sub" else (BASE + "/t/" + tenant + "/odoo/")
                self.send_response(302)
                self.send_header("Location", tail)
                self.end_headers()
                return
            self._proxy_odoo_dash("GET", tenant, tconf, sub, query, mode)
            return
        if sub.startswith("apps/"):
            # 工坊免登（2026-10-09）：不再要求门户会话，放行口径改为「租户功能开关」——
            # 具体判定在 _serve_app 内（未开通返回 403），故这里直接放行。
            # 背景：门户 cookie(saas_session) 与引擎 cookie(app_session) 是两套，
            # 客户从引擎点工坊会被弹去门户登录，体验断裂。
            self._serve_app(tenant, tconf, sub)
            return
        if sub == "api/video" or sub.startswith("api/video/"):
            # 工坊免登的连带项：视频工坊页内会调 /api/video/*，
            # 若这里仍要门户会话，页面能打开但生成接口 401。
            # ⚠️ 必须同时判 `sub == "api/video"`：_resolve() 会丢掉尾部斜杠
            #    （见上方 wb 的注释），只写 startswith("api/video/") 会漏掉裸路径。
            # ⚠️ 放行后 = 拿到链接即可调用（会消耗 MiniMax 额度），
            #    开关仍由 features.video 把关（见 _proxy_video）。
            self._proxy_video("GET", tenant, tconf, sub, query)
            return
        if sub.startswith("api/"):
            if not sess or sess.get("tenant") != tenant:
                self._send_json({"error": "not_authenticated"}, 401)
                return
            if sub == "api/me":
                self._send_json({
                    "tenant": tenant,
                    "tenant_display": tconf.get("display_name", tenant),
                    "username": sess.get("username"),
                    "features": tconf.get("features", {}),
                })
                return
            if sub == "api/features":
                self._send_json(tconf.get("features", {}))
                return
            if sub == "api/engine-identity":
                # 展示「本租户账号 ↔ 引擎 member」的映射（验证用）
                eng = ensure_engine_account(tenant, sess.get("username")) or {}
                self._send_json({
                    "tenant": tenant,
                    "gateway_username": sess.get("username"),
                    "engine_username": eng.get("engine_username"),
                    "engine_user_id": eng.get("engine_user_id"),
                    "tenant_owner_ids": sorted(tenant_owner_ids(tenant)),
                })
                return
            if sub == "api/agent-profiles":
                try:
                    data = engine_get("/api/agent-profiles")
                except Exception as e:
                    self._send_json({"error": str(e)}, 502)
                    return
                profiles = data.get("profiles", [])
                exclusive = set(tconf.get("exclusive_agents", []))
                out = []
                for p in profiles:
                    pid = p.get("id")
                    out.append({
                        "id": pid,
                        "name": p.get("name"),
                        "exclusive_to_this_tenant": pid in exclusive,
                    })
                self._send_json({"profiles": out})
                return
            if sub == "api/groups":
                try:
                    data = engine_get("/api/groups")
                except Exception as e:
                    self._send_json({"error": str(e)}, 502)
                    return
                raw = data.get("groups", {})
                allowed = set(tconf.get("allowed_groups", []))
                out = []
                if isinstance(raw, dict):
                    for k, v in raw.items():
                        if k in allowed:
                            out.append({"jid": k, "name": (v or {}).get("name", k)})
                self._send_json({"groups": out, "total_allowed": len(allowed)})
                return
            if sub.startswith("api/groups/") and sub.endswith("/messages"):
                jid = sub[len("api/groups/"):-len("/messages")].strip("/")
                allowed = set(tconf.get("allowed_groups", []))
                if jid not in allowed:
                    self._send_json({
                        "error": "forbidden",
                        "reason": "jid 不在本租户白名单",
                        "jid": jid,
                    }, 403)
                    return
                try:
                    st, headers, raw = _engine_request(
                        "/api/groups/" + jid + "/messages?limit=20",
                        cookie=engine_cookie_for(tenant, sess.get("username")),
                        tenant=tenant, tconf=tenant_engine_conf(tenant),
                    )
                    self._send_bytes(st, raw, headers.get("Content-Type", "application/json"))
                except _EngineNotConfigured as e:
                    self._send_json(
                        {"error": "engine_not_configured", "tenant": e.tenant,
                         "hint": "gateway permissions.engine_base is empty for this tenant"},
                        503,
                    )
                except Exception as e:
                    self._send_json({"error": str(e)}, 502)
                return
            # 业务 API → 代理 + 收边
            if self._is_proxyable(sub):
                self._proxy_business("GET", tenant, sub, query, sess)
                return
            self._send_json({"error": "not_found"}, 404)
            return

        self._send_html("<h1>404</h1>", status=404)

    # ---------- POST ----------
    def do_POST(self):
        asub = self._admin_sub()
        if asub is not None:
            if not self._admin_handle(asub):
                self._send_json({"error": "bad_route"}, 404)
            return
        tenant, sub, query, mode = self._resolve()
        if tenant is None:
            self._send_json({"error": "bad_route"}, 404)
            return
        tconf = tenant_of(tenant)
        if tconf is None:
            self._send_json({"error": "unknown_tenant"}, 404)
            return
        if tconf.get("status") != "active":
            self._send_json({"error": "tenant_disabled", "tenant": tenant}, 403)
            return

        if sub == "api/login":
            try:
                body = json.loads(self._read_body().decode("utf-8") or "{}")
            except Exception:
                self._send_json({"error": "bad_body"}, 400)
                return
            username = str(body.get("username", "")).strip()
            password = str(body.get("password", ""))
            if check_user(tenant, username, password):
                sess = sign_session({"tenant": tenant, "username": username})
                ok_body = b'{"ok":true}'
                cpath = "/" if mode == "sub" else (BASE + "/t/" + tenant + "/")
                secure = "; Secure" if self.headers.get("X-Forwarded-Proto", "") == "https" else ""
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header(
                    "Set-Cookie",
                    "saas_session=" + sess + "; Path=" + cpath + "; Max-Age=604800; HttpOnly; SameSite=Lax" + secure,
                )
                self.send_header("Content-Length", str(len(ok_body)))
                self.end_headers()
                self.wfile.write(ok_body)
            else:
                self._send_json({"error": "invalid_credentials"}, 401)
            return

        if sub == "hc" or sub.startswith("hc/"):
            # ADR-07 方案B：引擎界面的写操作（含 /hc/api/auth/login、/hc/api/* 的 POST/PUT）。
            # 会话是引擎自己的 cookie，网关原样透传，不与门户会话混用。
            self._proxy_engine("POST", tenant, tconf, sub, query, mode)
            return

        if sub == "erp" or sub.startswith("erp/"):
            # 写路径同样免门户会话（Odoo 表单一律 POST /web/dataset/call_kw）
            self._proxy_odoo("POST", tenant, tconf, sub, query, mode)
            return
        if sub == "odoo" or sub.startswith("odoo/"):
            # WorkHub 看板写路径（预警 ack 等）：同源门禁 features.erp
            self._proxy_odoo_dash("POST", tenant, tconf, sub, query, mode)
            return

        sess = self._gw_session()
        if sub == "api/video" or sub.startswith("api/video/"):
            # 工坊免登：POST 侧同样放行（生成 / 轮询等写操作）
            self._proxy_video("POST", tenant, tconf, sub, query)
            return
        if sub.startswith("api/"):
            if not sess or sess.get("tenant") != tenant:
                self._send_json({"error": "not_authenticated"}, 401)
                return
            if self._is_proxyable(sub):
                self._proxy_business("POST", tenant, sub, query, sess)
                return
        self._send_json({"error": "bad_route"}, 404)

    # ---------- DELETE（仅超管控制台用） ----------
    def do_DELETE(self):
        asub = self._admin_sub()
        if asub is not None and self._admin_handle(asub):
            return
        self._send_json({"error": "bad_route"}, 404)

    # ---------- 前端页面 ----------
    def _app_html(self, tenant: str, tconf: dict, mode: str = "path") -> str:
        disp = tconf.get("display_name", tenant)
        api_prefix = "" if mode == "sub" else BASE + "/t/" + tenant
        feats = tconf.get("features", {})
        feat_html = "".join(
            '<span class="badge %s">%s: %s</span>' % (
                "on" if v else "off", k, "开" if v else "关")
            for k, v in feats.items()
        )
        app_cards = []
        for _key, _meta in APPS.items():
            _feat = _meta.get("feature", _key)
            if not feats.get(_feat):
                continue  # 未开通（或已屏蔽）的应用不在客户门户上露出，避免"我为什么没开通"的疑问
            _url = api_prefix + "/apps/" + _key + "/"
            app_cards.append(
                '<a class="appcard on" href="%s"><b>%s</b><span>%s</span></a>' % (
                    _url, _meta.get("title", _key), _meta.get("desc", ""),
                )
            )
        wb_on = bool(feats.get("workbench"))
        wb_url = api_prefix + "/wb/"
        wb_card = (
            '<a class="appcard %s" href="%s"%s><b>企业工作台</b><span>%s</span></a>'
            % ("on" if wb_on else "off",
               wb_url if wb_on else "#",
               "" if wb_on else ' onclick="return false;"',
               "对话 · 智能体 · 知识库 · 自动化任务" if wb_on else "未开通")
        )
        eng_on = bool(feats.get("engine"))
        eng_url = api_prefix + "/hc/"
        eng_card = (
            '<a class="appcard %s" href="%s"%s><b>AI 引擎</b><span>%s</span></a>'
            % ("on" if eng_on else "off",
               eng_url if eng_on else "#",
               ' target="_blank" rel="noopener"' if eng_on else ' onclick="return false;"',
               "对话 · 智能体 · 知识库 · 内容工坊" if eng_on else "未开通")
        )
        # CRM 客户管理是引擎内页面（/hc/crm），不属于 /apps/<key>/ 通用工坊，单独成卡。
        crm_on = bool(feats.get("crm"))
        crm_url = api_prefix + "/hc/crm"
        crm_card = (
            '<a class="appcard %s" href="%s"%s><b>客户管理</b><span>%s</span></a>'
            % ("on" if crm_on else "off",
               crm_url if crm_on else "#",
               ' target="_blank" rel="noopener"' if crm_on else ' onclick="return false;"',
               "客户 360° · 公海私海 · 跟进时间线" if crm_on else "未开通")
        )
        apps_html = eng_card + crm_card + wb_card + ("".join(app_cards) or "") or '<span class="hint">（本部署未配置应用）</span>'
        cross = ""
        mine = set(tconf.get("allowed_groups") or [])
        for _tn in all_tenants():
            if _tn == tenant:
                continue
            for _g in ((tenant_of(_tn) or {}).get("allowed_groups") or []):
                if _g not in mine:
                    cross = _g
                    break
            if cross:
                break
        return """<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__DISP__ · 智能工作台</title>
<style>
 :root{--bg:#f4f6fa;--card:#fff;--line:#e4e8f0;--tx:#1b2430;--tx2:#6d788a;--acc:#2f6fed;
       --sh:0 1px 2px rgba(16,24,40,.04),0 8px 24px rgba(16,24,40,.07)}
 *{box-sizing:border-box}
 body{margin:0;font:15px/1.65 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;
      background:var(--bg);color:var(--tx);min-height:100vh}
 .bar{background:#fff;border-bottom:1px solid var(--line);padding:0 22px;height:58px;
      display:flex;justify-content:space-between;align-items:center}
 .brand{display:flex;align-items:center;gap:9px;font-weight:600;font-size:16px;letter-spacing:.2px}
 .mk{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#2f6fed,#5b9bff);
      color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;flex:0 0 auto}
 .hint{color:var(--tx2);font-size:13px}
 .wrap{max-width:880px;margin:0 auto;padding:0 18px 48px}
 input{padding:11px 13px;width:100%;border-radius:10px;border:1px solid var(--line);
      background:#fff;color:var(--tx);font:inherit;outline:none}
 input:focus{border-color:var(--acc);box-shadow:0 0 0 3px rgba(47,111,237,.12)}
 button{background:var(--acc);color:#fff;border:0;padding:11px 18px;border-radius:10px;cursor:pointer;
      font:inherit;font-weight:500;width:100%;margin-top:6px}
 button:hover{background:#2559c9}
 .err{color:#d64545}
 pre{white-space:pre-wrap;word-break:break-all;margin:8px 0 0}

 #loginCard{max-width:404px;margin:72px auto 0;background:var(--card);border:1px solid var(--line);
      border-radius:16px;padding:34px 32px 28px;box-shadow:var(--sh);text-align:center}
 #loginCard .logo{width:54px;height:54px;border-radius:16px;margin:0 auto 18px;
      background:linear-gradient(135deg,#2f6fed,#5b9bff);color:#fff;display:flex;align-items:center;
      justify-content:center;font-size:24px;font-weight:700}
 #loginCard h2{margin:0 0 6px;font-size:20px;font-weight:600}
 #loginCard .sub{margin:0 0 26px;color:var(--tx2);font-size:13.5px}
 #loginCard .f{margin-bottom:14px;text-align:left}
 #loginCard label{display:block;font-size:13px;color:var(--tx2);margin:0 0 6px}
 #loginMsg{margin-top:12px;min-height:18px}

 .sec{margin:30px 0 13px;font-size:15px;font-weight:600}
 .apps{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
 .appcard{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;
      padding:15px 17px;text-decoration:none;color:var(--tx);transition:.15s}
 .appcard:hover{border-color:#c3d3f5;box-shadow:var(--sh);transform:translateY(-1px)}
 .appcard b{display:block;color:var(--acc);margin-bottom:5px;font-size:14.5px}
 .appcard span{font-size:12.5px;color:var(--tx2);line-height:1.55}
 .appcard.off{opacity:.5}
 .appcard.off b{color:var(--tx2)}

 #dbgCard{display:none;margin-top:34px;border-top:1px dashed var(--line);padding-top:18px}
 #dbgCard .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:15px 17px;margin:12px 0}
 #dbgCard h3{margin:0 0 9px;font-size:14px;font-weight:600}
 #dbgCard button{width:auto;padding:7px 14px;font-size:13.5px;margin:0 6px 0 0;display:inline-block}
 .badge{display:inline-block;margin:3px;padding:3px 9px;border-radius:10px;font-size:12px}
 .badge.on{background:#e3f6ec;color:#128a5b} .badge.off{background:#eef0f4;color:#8b93a3}
</style></head><body>
<div class="bar">
  <div class="brand"><span class="mk">__MK__</span>__DISP__</div>
  <div id="who" class="hint"></div>
</div>
<div class="wrap">
 <div id="loginCard">
   <div class="logo">__MK__</div>
   <h2>__DISP__ 智能工作台</h2>
   <p class="sub">AI 助手 · 企业知识库 · 自动化任务</p>
   <div class="f"><label>账号</label><input id="u" placeholder="请输入账号" autocomplete="username"></div>
   <div class="f"><label>密码</label><input id="p" type="password" placeholder="请输入密码" autocomplete="current-password"></div>
   <button onclick="login()">登 录</button>
   <div id="loginMsg" class="hint"></div>
 </div>

 <div id="appCard" style="display:none">
   <h3 class="sec">应用入口</h3>
   <div class="apps">__APPS__</div>
 </div>

 <div id="dbgCard">
   <div class="card">
     <h3>① 功能开关（按租户）</h3>
     <div>__FEATS__</div>
   </div>
   <div class="card">
     <h3>② AI 层隔离（workspace 白名单）</h3>
     <div><button onclick="loadGroups()">拉取本租户 workspace 列表</button></div>
     <pre id="groupsOut" class="hint"></pre>
   </div>
   <div class="card">
     <h3>③ 跨租户拦截</h3>
     <div class="hint">尝试访问<b>另一租户</b>的 workspace 消息 —— 应被网关拦截返回 403。</div>
     <div><button onclick="crossTest()">跨租户访问测试（应 403）</button></div>
     <pre id="crossOut" class="hint"></pre>
   </div>
   <div class="card">
     <h3>④ 业务数据隔离（阶段2）</h3>
     <div class="hint">网关用<b>本租户自己的引擎凭据</b>读 CRM 客户，并对响应收边（剔除他租户记录）。</div>
     <div><button onclick="engineIdentity()">查看引擎身份映射</button>
          <button onclick="bizCustomers()">读本租户 CRM 客户</button></div>
     <pre id="bizOut" class="hint"></pre>
   </div>
   <div class="card"><div class="hint">本页按 __MODETXT__ 切分租户；账号、workspace、功能开关、业务数据均按租户隔离，跨租户越权直接 403。地址后加 <code>?debug=1</code> 可显示本区块。</div></div>
 </div>
</div>
<script>
const TENANT="__TENANT__";
const API="__API__";
const DBG=/[?&]debug=1/.test(location.search);
const NL=String.fromCharCode(10);
async function login(){
  const u=document.getElementById("u").value.trim(), p=document.getElementById("p").value;
  const msg=document.getElementById("loginMsg");
  if(!u||!p){ msg.textContent="请输入账号和密码"; return; }
  msg.textContent="登录中…";
  const r=await fetch(API+"/api/login",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username:u,password:p})});
  if(r.status===200){ msg.textContent=""; await init(true); }
  else { const d=await r.json().catch(()=>({}));
         msg.innerHTML='<span class="err">账号或密码不正确</span>'+(d.error?"（"+d.error+"）":""); }
}
async function loadGroups(){
  const r=await fetch(API+"/api/groups"); const d=await r.json();
  document.getElementById("groupsOut").textContent="本租户可见 workspace 数（白名单）: "+(d.total_allowed||0)+NL+JSON.stringify(d.groups,null,2);
}
async function crossTest(){
  const r=await fetch(API+"/api/groups/__CROSS__/messages");
  const d=await r.json().catch(()=>({}));
  document.getElementById("crossOut").textContent="HTTP "+r.status+NL+JSON.stringify(d,null,2)+(r.status===403?NL+"隔离生效：跨租户被拦截":NL+"警告：未拦截！");
}
async function engineIdentity(){
  const r=await fetch(API+"/api/engine-identity"); const d=await r.json();
  document.getElementById("bizOut").textContent="引擎身份映射："+NL+JSON.stringify(d,null,2);
}
async function bizCustomers(){
  const r=await fetch(API+"/api/business/crm/customers"); const d=await r.json().catch(()=>({}));
  const rows=(d.customers||[]);
  const own={}; rows.forEach(x=>{const k=(x.owner_user_id||"?").slice(0,8); own[k]=(own[k]||0)+1;});
  document.getElementById("bizOut").textContent=
    "读 /api/business/crm/customers → HTTP "+r.status+NL+
    "可见客户数（收边后）: "+rows.length+NL+
    "owner 分布: "+JSON.stringify(own)+NL+
    "本租户 owner 白名单: "+JSON.stringify(d.__allowed_owners||"(见 engine-identity)")+NL+
    "stats: "+JSON.stringify(d.stats||null);
}
let _inited=false;
async function init(force){
  if(_inited && !force) return;
  const r=await fetch(API+"/api/me");
  if(r.status===200){
    const d=await r.json();
    _inited=true;
    document.getElementById("loginCard").style.display="none";
    document.getElementById("appCard").style.display="block";
    document.getElementById("who").textContent="已登录："+(d.username||"");
    if(DBG) document.getElementById("dbgCard").style.display="block";
  }
}
init();
</script></body></html>""".replace("__TENANT__", tenant).replace("__DISP__", disp).replace("__MK__", (disp or tenant)[:1]).replace("__FEATS__", feat_html).replace("__CROSS__", cross).replace("__API__", api_prefix).replace("__APPS__", apps_html).replace(
            "__MODETXT__",
            ("子域名（%s.&lt;基域&gt;）" % tenant) if mode == "sub" else ("路径前缀 /t/%s/" % tenant),
        )


def _admin_html() -> str:
    """超管控制台页面（自包含，无外部依赖）。数据全部走 /admin/api/*。"""
    return """<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>SaaS 控制台 · 租户配置</title>
<style>
:root{--bg:#f4f5f7;--card:#fff;--line:#e2e5eb;--tx:#1f2430;--tx2:#6b7280;--acc:#2f6fed;--ok:#0f7a4d;--off:#98a2b3;--danger:#c0392b}
*{box-sizing:border-box}
body{margin:0;font:14px/1.6 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;background:var(--bg);color:var(--tx)}
header{background:#fff;border-bottom:1px solid var(--line);padding:11px 20px;display:flex;justify-content:space-between;align-items:center;position:sticky;top:0;z-index:5}
header .t{font-weight:500}
header .t span{color:var(--tx2);font-weight:400;margin-left:8px}
button{font:inherit;cursor:pointer;border:1px solid var(--line);background:#fff;border-radius:8px;padding:6px 12px;color:var(--tx)}
button:hover{border-color:#c8ced9}
button.pri{background:var(--acc);border-color:var(--acc);color:#fff}
button.dgr{color:var(--danger)}
button.sm{padding:3px 9px;font-size:13px}
input,select{font:inherit;padding:7px 9px;border:1px solid var(--line);border-radius:8px;background:#fff;color:var(--tx);width:100%}
label{display:block;font-size:12px;color:var(--tx2);margin:8px 0 3px}
.wrap{display:flex;gap:16px;padding:16px 20px;align-items:flex-start;max-width:1240px;margin:0 auto}
.side{width:240px;flex:0 0 240px}
.main{flex:1;min-width:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin-bottom:14px}
.card h3{margin:0 0 10px;font-size:14px;font-weight:500;display:flex;justify-content:space-between;align-items:center;gap:8px}
.titem{padding:8px 10px;border-radius:8px;cursor:pointer}
.titem:hover{background:#eef1f6}
.titem.on{background:#e7efff}
.titem .n{font-weight:500}
.titem .s{font-size:12px;color:var(--tx2)}
.dot{width:7px;height:7px;border-radius:50%;display:inline-block;margin-right:5px}
.dot.a{background:var(--ok)}.dot.d{background:var(--off)}
.fgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:8px}
.fitem{border:1px solid var(--line);border-radius:8px;padding:9px 11px;display:flex;gap:9px;align-items:flex-start;cursor:pointer;margin:0}
.fitem.on{border-color:var(--acc);background:#f2f7ff}
.fitem input{width:auto;margin:3px 0 0}
.fitem .ft{font-weight:500}
.fitem .fd{font-size:12px;color:var(--tx2)}
.glist{max-height:230px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:8px}
.gitem{display:flex;gap:8px;align-items:center;padding:4px 2px;font-size:13px;margin:0}
.gitem input{width:auto}
.gitem code{font-size:12px;color:var(--tx2)}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:7px 6px;border-bottom:1px solid var(--line);font-size:13px}
th{color:var(--tx2);font-weight:400;font-size:12px}
.muted{color:var(--tx2);font-size:13px}
.row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}
.row>div{flex:1;min-width:130px}
.pill{font-size:12px;padding:1px 8px;border-radius:99px;border:1px solid var(--line);color:var(--tx2)}
.hide{display:none!important}
#login{max-width:340px;margin:90px auto}
.toast{position:fixed;left:50%;transform:translateX(-50%);bottom:26px;background:#1f2430;color:#fff;padding:9px 16px;border-radius:8px;font-size:13px;opacity:0;transition:opacity .18s;pointer-events:none}
.toast.show{opacity:1}
</style></head><body>
<header>
  <div class="t">SaaS 控制台<span>租户功能与权限</span></div>
  <div><span id="who" class="muted"></span> <button id="logoutBtn" class="sm hide" onclick="logout()">退出</button></div>
</header>

<div id="login" class="card hide">
  <h3>管理员登录</h3>
  <label>账号</label><input id="au" placeholder="superadmin">
  <label>密码</label><input id="ap" type="password" onkeydown="if(event.key==='Enter')doLogin()">
  <div style="margin-top:12px"><button class="pri" onclick="doLogin()">登录</button> <span id="lmsg" class="muted"></span></div>
</div>

<div id="app" class="wrap hide">
  <div class="side">
    <div class="card">
      <h3>租户 <button class="sm" onclick="newTenant()">+ 新建</button></h3>
      <div id="tlist"></div>
    </div>
    <div class="card">
      <div class="muted">引擎：<code id="eng"></code></div>
      <div class="muted" style="margin-top:6px">改完开关记得点「保存本租户配置」。</div>
    </div>
  </div>
  <div class="main" id="detail"></div>
</div>
<div id="toast" class="toast"></div>
<script>
var ROOT = location.pathname;
if (ROOT.slice(-10) === "index.html") ROOT = ROOT.slice(0, -10);
if (ROOT.slice(-1) !== "/") ROOT = ROOT + "/";
var META = {features: []}, TENANTS = [], CUR = null, GROUPS = null;

function toast(m){var t=document.getElementById("toast");t.textContent=m;t.classList.add("show");setTimeout(function(){t.classList.remove("show");},1700);}
function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c];});}
function api(p,method,body){
  var o={method:method||"GET",headers:{}};
  if(body!==undefined){o.headers["Content-Type"]="application/json";o.body=JSON.stringify(body);}
  return fetch(ROOT+p,o).then(function(r){return r.json().catch(function(){return {};}).then(function(j){return {s:r.status,j:j};});});
}
function doLogin(){
  api("api/login","POST",{username:document.getElementById("au").value,password:document.getElementById("ap").value})
   .then(function(r){ if(r.s===200){start();}else{document.getElementById("lmsg").textContent="登录失败 (HTTP "+r.s+")";} });
}
function logout(){ api("api/logout","POST",{}).then(function(){location.reload();}); }

function start(){
  document.getElementById("login").classList.add("hide");
  document.getElementById("app").classList.remove("hide");
  document.getElementById("logoutBtn").classList.remove("hide");
  api("api/meta").then(function(r){
    if(r.s!==200){location.reload();return;}
    META=r.j; GROUPS=null;
    document.getElementById("eng").textContent=r.j.engine_base||"-";
    document.getElementById("who").textContent="已登录："+(r.j.admin||"");
    return loadTenants();
  });
}
function loadTenants(){
  return api("api/tenants").then(function(r){
    TENANTS=(r.j&&r.j.tenants)||[];
    if(TENANTS.length&&!CUR) CUR=TENANTS[0].name;
    if(CUR&&!TENANTS.some(function(t){return t.name===CUR;})) CUR=TENANTS.length?TENANTS[0].name:null;
    renderList(); renderDetail();
  });
}
function cur(){ return TENANTS.filter(function(x){return x.name===CUR;})[0]; }

function renderList(){
  document.getElementById("tlist").innerHTML = TENANTS.map(function(t){
    var on=t.status==="active";
    var n=META.features.filter(function(f){return t.features&&t.features[f.key];}).length;
    return '<div class="titem'+(t.name===CUR?' on':'')+'" data-name="'+esc(t.name)+'">'+
      '<div class="n">'+esc(t.display_name||t.name)+'</div>'+
      '<div class="s"><span class="dot '+(on?'a':'d')+'"></span>'+esc(t.name)+' · 功能 '+n+'/'+META.features.length+'</div></div>';
  }).join("") || '<div class="muted">还没有租户</div>';
}
function pick(n){ CUR=n; GROUPS=null; renderList(); renderDetail(); }

function renderDetail(){
  var t=cur(), d=document.getElementById("detail");
  if(!t){ d.innerHTML='<div class="card"><div class="muted">左侧选择租户，或点「+ 新建」创建一个。</div></div>'; return; }
  var fh=META.features.map(function(f){
    var on=t.features&&t.features[f.key];
    return '<label class="fitem'+(on?' on':'')+'"><input type="checkbox" data-f="'+esc(f.key)+'"'+(on?' checked':'')+
      '><span><span class="ft">'+esc(f.title)+'</span><br><span class="fd">'+esc(f.desc)+'</span></span></label>';
  }).join("");
  var ah=(t.accounts||[]).map(function(a){
    return '<tr><td>'+esc(a.username)+'</td><td><span class="pill">'+esc(a.role)+'</span></td>'+
      '<td style="text-align:right"><button class="sm dgr" data-del-user="'+esc(a.username)+'">删除</button></td></tr>';
  }).join("") || '<tr><td colspan="3" class="muted">暂无账号</td></tr>';
  d.innerHTML =
    '<div class="card"><h3><span>'+esc(t.display_name||t.name)+'</span><span>'+
      '<button class="sm" onclick="openPortal()">打开门户 &#8599;</button> '+
      '<button class="sm dgr" onclick="delTenant()">删除租户</button></span></h3>'+
      '<div class="row">'+
        '<div><label>显示名称</label><input id="dname" value="'+esc(t.display_name||"")+'"></div>'+
        '<div><label>状态</label><select id="status">'+
          '<option value="active"'+(t.status==="active"?" selected":"")+'>启用</option>'+
          '<option value="disabled"'+(t.status!=="active"?" selected":"")+'>停用</option></select></div>'+
        '<div><label>租户标识（不可改）</label><input value="'+esc(t.name)+'" disabled></div>'+
      '</div></div>'+
    '<div class="card"><h3><span>功能开关</span><span class="muted">按客户开通</span></h3>'+
      '<div class="fgrid" id="fgrid">'+fh+'</div></div>'+
    '<div class="card"><h3><span>权限 · workspace 白名单</span>'+
      '<button class="sm" onclick="loadGroups()">从引擎拉取</button></h3>'+
      '<div class="glist" id="glist"><div class="muted">点右上「从引擎拉取」列出全部工作区，勾选本租户可见的。</div></div>'+
      '<div style="margin-top:10px"><label style="display:inline-block;margin:0">'+
      '<input type="checkbox" id="miso"'+(t.member_isolation?' checked':'')+
      ' style="width:auto;vertical-align:-2px"> 成员隔离（各成员只看自己的 + 公海）</label></div>'+
      '<div class="muted" style="margin-top:6px">已选：<span id="gnum">'+((t.allowed_groups||[]).length)+'</span> 个工作区</div></div>'+
    '<div class="card"><h3><span>账号</span><span class="muted">每租户可有多个账号</span></h3>'+
      '<table><thead><tr><th>用户名</th><th>角色</th><th></th></tr></thead><tbody>'+ah+'</tbody></table>'+
      '<div class="row" style="margin-top:12px">'+
        '<div><label>新账号用户名</label><input id="nu" placeholder="如 zhangsan"></div>'+
        '<div><label>密码（≥6 位）</label><input id="np" type="text" placeholder="建议 12 位以上"></div>'+
        '<div style="flex:0 0 110px"><label>角色</label><select id="nr"><option value="member">member</option><option value="admin">admin</option></select></div>'+
        '<div style="flex:0 0 auto"><button onclick="addAccount()">添加</button></div>'+
      '</div></div>'+
    '<div style="margin-bottom:36px"><button class="pri" onclick="save()">保存本租户配置</button> '+
      '<span class="muted" id="smsg"></span></div>';
  bindF();
}
function bindF(){
  document.querySelectorAll("#fgrid input[data-f]").forEach(function(b){
    b.addEventListener("change",function(){ b.closest(".fitem").classList.toggle("on", b.checked); });
  });
  document.querySelectorAll("#detail button[data-del-user]").forEach(function(b){
    b.addEventListener("click",function(){ delAccount(b.getAttribute("data-del-user")); });
  });
  var tl=document.getElementById("tlist");
  if(!tl._bound){ tl.addEventListener("click",function(e){ var el=e.target.closest(".titem"); if(el) pick(el.getAttribute("data-name")); }); tl._bound=1; }
}
function openPortal(){
  var base=ROOT.slice(0,-("admin/".length));
  window.open(base+"t/"+encodeURIComponent(CUR)+"/","_blank");
}
function loadGroups(){
  api("api/engine-groups").then(function(r){
    if(r.s!==200){toast("拉取失败：HTTP "+r.s);return;}
    var t=cur()||{}, sel={}; (t.allowed_groups||[]).forEach(function(g){sel[g]=1;});
    GROUPS=r.j.groups||[];
    document.getElementById("glist").innerHTML=GROUPS.map(function(g){
      return '<label class="gitem"><input type="checkbox" data-g="'+esc(g.jid)+'"'+(sel[g.jid]?' checked':'')+
        '><span>'+esc(g.name||g.jid)+' <code>'+esc(g.jid)+'</code></span></label>';
    }).join("")||'<div class="muted">引擎上没有工作区</div>';
    var boxes=document.querySelectorAll("#glist input[data-g]");
    function n(){var c=0;boxes.forEach(function(b){if(b.checked)c++;});document.getElementById("gnum").textContent=c;}
    boxes.forEach(function(b){b.addEventListener("change",n);});
    n();
  });
}
function save(){
  var t=cur(); if(!t) return;
  var feats={};
  document.querySelectorAll("#fgrid input[data-f]").forEach(function(b){feats[b.getAttribute("data-f")]=b.checked;});
  var body={ display_name:document.getElementById("dname").value,
             status:document.getElementById("status").value,
             features:feats,
             member_isolation:document.getElementById("miso").checked };
  if(GROUPS){ var arr=[]; document.querySelectorAll("#glist input[data-g]").forEach(function(b){if(b.checked)arr.push(b.getAttribute("data-g"));}); body.allowed_groups=arr; }
  api("api/tenants/"+encodeURIComponent(CUR),"POST",body).then(function(r){
    document.getElementById("smsg").textContent = r.s===200?"已保存 ✓":("保存失败 HTTP "+r.s);
    toast(r.s===200?"已保存":"保存失败");
    loadTenants();
  });
}
function newTenant(){
  var name=prompt("租户标识（小写字母/数字/-/_，如 mingyang）"); if(!name) return;
  var disp=prompt("显示名称",name)||name;
  var pwd=prompt("初始管理员密码（admin 账号，≥6 位）",name+"#2026"); if(!pwd) return;
  api("api/tenants","POST",{name:name,display_name:disp,admin_password:pwd}).then(function(r){
    if(r.s===200){CUR=r.j.tenant.name;toast("已创建");loadTenants();}
    else{toast("创建失败："+((r.j&&(r.j.hint||r.j.error))||r.s));}
  });
}
function delTenant(){
  if(!confirm("确认删除租户 "+CUR+" ？该租户的配置与账号会一并删除（引擎侧数据不动）。")) return;
  api("api/tenants/"+encodeURIComponent(CUR),"DELETE").then(function(r){
    if(r.s===200){CUR=null;toast("已删除");loadTenants();}else{toast("删除失败 HTTP "+r.s);}
  });
}
function addAccount(){
  var u=document.getElementById("nu").value.trim(), p=document.getElementById("np").value;
  if(!u||p.length<6){toast("用户名必填、密码至少 6 位");return;}
  api("api/tenants/"+encodeURIComponent(CUR)+"/accounts","POST",
      {username:u,password:p,role:document.getElementById("nr").value}).then(function(r){
    if(r.s===200){toast("已添加");loadTenants();}else{toast("添加失败："+((r.j&&r.j.hint)||r.s));}
  });
}
function delAccount(u){
  if(!confirm("删除账号 "+u+" ？")) return;
  api("api/tenants/"+encodeURIComponent(CUR)+"/accounts/"+encodeURIComponent(u)+"/delete","POST",{}).then(function(r){
    if(r.s===200){toast("已删除");loadTenants();}else{toast("删除失败 HTTP "+r.s);}
  });
}
api("api/meta").then(function(r){
  if(r.s===200){start();}else{document.getElementById("login").classList.remove("hide");}
});
</script></body></html>"""


def main():
    port = int(os.environ.get("SAAS_PORT", "8100"))
    srv = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print("SaaS gateway v0.2 on :%d (base=%r, domain=%r)" % (port, BASE, BASE_DOMAIN), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
