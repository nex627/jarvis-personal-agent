# qwen-image-mcp — 数字员工头像生成 MCP 服务

对接 DashScope 原生文生图 API（qwen-image-3.0-pro），为 Sanshi-Claw 数字员工体系提供 AI 头像生成能力。

## 状态

- 部署日期：2026-08-28
- 注册用户：admin（sanshishiye）
- 端点：`{base}/api/v1/services/aigc/multimodal-generation/generation`（同步，当前 MaaS 应用 token 唯一可用路径，已实测 200/768×768 PNG）
- 用户指令中指定的公共异步端点 `https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis` 对该 token 返回 401 InvalidApiKey（应用级凭证不被公共端点接受）；代码已实现该异步任务制路径（submit + `X-DashScope-Async` + 轮询），把 `credentials.json` 的 `baseUrl` 改为 `https://dashscope.aliyuncs.com`、`async: true` 并换标准 DASHSCOPE_API_KEY 即切换。

## 文件

| 路径 | 作用 |
|---|---|
| `index.mjs` | MCP 服务（纯 Node，stdio 协议，零外部依赖装——symlink 复用主进程 node_modules） |
| `data/config/qwen-image/credentials.json` | 凭据（0600，从原 Provider 配置迁移） |
| `data/groups/main/assets/qwen-image/` | 资产库（图片按日期分目录 + assets.jsonl 台账） |

## 工具：agent_generate_avatar

入参：`agent_name`(string)、`dept`(string)、`style_ref_asset_id`(string|null)、`count`(int，1-2)

业务约束：
1. 模拟演示模式（`QWEN_IMAGE_DEMO=1` 或无凭据）：直接返回 `qimg_demo_*` 占位资产ID，禁止外呼
2. count 上限 2；滑动窗口限流 6 次/分钟（`QWEN_IMAGE_RATE_LIMIT` 可调）
3. 总超时 120s；429/5xx/网络错误允许 1 次重试；失败输出结构化错误 `{ok:false,error:{code,message,retried}}` 并推 stderr 告警（`HAPPYCLAW_WS_ALERT_URL` 注入时走 WebSocket）
4. 双模板：`real_secretary`（写实秘书人像）/ `cartoon_staff`（统一风格商务卡通）——按 dept/名称自动匹配，秘书/总调度走写实
5. `style_ref_asset_id` 启用画风锁定（prompt 强约束 + 异步端点的 ref_image 参数位）
6. 成功后图片下载落资产库，台账绑定 task_id、agent_name、prompt、model、template、variant；只返回内部 `asset_id`，不透出外部 URL

## 回滚（关闭全部生图能力）

```bash
# 方式一：Web 界面 /mcp-servers 停用 qwen-image-mcp（推荐，立即生效于新会话）
# 方式二：命令行
node -e "
const fs=require('fs');
const p='/root/happyclaw/data/mcp-servers/adcc0a24-6439-4537-874e-b4a5ec348e81/servers.json';
const d=JSON.parse(fs.readFileSync(p,'utf8'));
if(d.servers['qwen-image-mcp']){d.servers['qwen-image-mcp'].enabled=false;fs.writeFileSync(p,JSON.stringify(d,null,2)+'\n');console.log('disabled')}
"
```

彻底移除：`rm -rf /root/happyclaw/mcp-servers/qwen-image-mcp` + 删除上述 servers.json 条目 + （可选）删除资产库目录。

恢复 qwen-image-3.0-pro 为对话 Provider（不建议，它是生图模型）：`cp data/config/claude-provider.json.bak-qwen-20260828 data/config/claude-provider.json`。

## 前端对接

- `AgentProfilesPage` 【AI 生成头像】按钮：发消息给主 Agent → 轮询回复提取 `qimg_*` 资产ID → 下载 → 回填 avatar 字段
- 协同办公室（DashboardPage 工位视图）：智能体 avatar 字段经 `avatar_url` 渲染，AI 生成头像回填后自动生效（画布节点读取同一字段）
