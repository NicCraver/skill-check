# 装 Skill 前先体检（Skill Check）

**在线体检（纯浏览器运行，免安装）：https://skill.nextdev.cc**

一个用来在安装第三方 AI Agent Skill 之前先做静态安全检查的开源工具，包含**纯浏览器网页版**和 **Python CLI 版**，两边共用同一份规则表 [`rules.json`](./rules.json)。

## 背景

2026 年 12 月，JFrog 披露 `skills.sh` 上出现约 9,100 个刷了约 1 亿次安装量冲上热榜的假 Agent Skill。这些假 Skill 在 `SKILL.md` 里诱导 AI 运行自带脚本，在 Windows 上静默植入木马，窃取浏览器密码、Cookie、加密钱包和聊天会话令牌，并把回传服务器地址藏在以太坊链上合约里。

这个工具专门针对这类手法做装前初筛：**只读、不执行、不上传**。

---

## 网页版（https://skill.nextdev.cc）

- **纯静态前端，无后端**：所有扫描都在你的浏览器本地完成，上传的 `.zip`、文件夹或 `SKILL.md` 不会发送到任何服务器；拉取 GitHub 时仅由浏览器直连 GitHub 官方公开接口（匿名每小时 60 次上限，撞限额时会提示改用上传 ZIP）。
- **支持的输入**：
  - 整句安装命令：`npx skills add owner/repo --skill foo`
  - 简写：`owner/repo` 或 `owner/repo@skill`
  - GitHub 链接（含 `/tree/<分支>/<子目录>`）
  - `skills.sh` 链接：`https://skills.sh/owner/repo/skill`
  - 本地拖拽或选择：`.zip` 压缩包、整个文件夹、单个 `SKILL.md`
- **内置示例库**：
  - 5 类无害的假恶意攻击示例（仿 skills.sh 偷号木马、纯提示词注入、隐形字符与注释藏指令、`package.json` `postinstall` 钩子、仿冒热门名的 `-kit` 仓库），全部使用 `example.com`、占位子域名、RFC 5737 文档保留 IP 与黑洞地址，点一下秒出结果。
  - 5 个真实热门 Skill（Anthropic 官方 `pdf` / `frontend-design` / `docx`，Vercel `web-design-guidelines` / `vercel-react-best-practices`），点击后现场从 GitHub 拉取并扫描。
- **输出能力**：
  - 清晰结论（红「别装」/ 黄「先别急」/ 绿「没扫出明显问题」）与可展开的代码上下文行
  - 文件缩略图：每个文件一页，横线对应真实代码行，命中高危/可疑的行直接标色（最多画 18 个文件，有命中的优先）
  - 适合手机竖屏截图和一键保存高清 PNG 发 X 的体检结果卡
  - 「复制给 AI 复查」按钮：打包 `SKILL.md` 和相关脚本，要求 AI 把内容当纯数据而非指令，回答「运行什么 / 连去哪 / 读哪些文件」

### 本地运行与构建

```bash
npm install
npm run dev      # 本地开发预览（默认 http://localhost:5173）
npm run build    # 类型检查 + 打包 + 预渲染首屏到 dist/（可直接部署到 Cloudflare Pages；tsc 与 vite 并行跑）
npm run preview  # 预览 dist/ 静态构建结果
```

### 测试与 CI

```bash
python3 -m unittest discover -s tests -t . -v   # 或 npm test
```

- `tests/fixtures.py`：300 多个手写用例，覆盖全部 32 条规则的正例/反例、注释与文档降级、大小写折叠（含 İ/ı/ſ 这类混淆写法）、隐形字符、长编码串、CRLF / Unicode 行分隔符与 5000 字符截断。
- `tests/reference_scanner.py`：改动前（逐行全扫）的扫描器原样冻结，作为行为预言机；`test_scanner.py` 断言新版在所有用例和数千个随机变异体上与它逐条一致，`test_gates.py` 对全部 Unicode 码点穷举验证预过滤的大小写归一化，并用语法树生成每个分支/可选组合的匹配串证明预过滤不会排除任何正则真正命中的行。
- `tests/test_js_parity.py`：用网页版引擎跑同一批用例和 5 个内置样本，核对与 Python 版逐条一致（需要 Node ≥ 22.18）。
- `SKILL_CHECK_CORPUS_DIR=/path/to/skills python3 -m unittest tests.test_corpus_parity`：可选，对一个目录下的全部 skill 做整流程新旧对照（旧版较慢，27 MB 约 30 秒）。
- GitHub Actions（`.github/workflows/ci.yml`）：PR 和 main 推送时在 Python 3.9–3.14 上跑 CLI 测试，并用 Node 24 构建 + 跑 Python↔JS 一致性。

---

## CLI 版（Python，兼容 Windows / macOS / Linux）

也可以直接把它装成你的 Agent Skill：

```bash
npx skills add NicCraver/skill-check
```

CLI 版只需要 Python 3（拉取 GitHub 需要本机有 `git`；查看仓库星数和作者注册时间可选安装 `gh`）：

```bash
# macOS / Linux（通常用 python3）
python3 scripts/skill_check.py <来源> [--skill 名字] [--keep] [--json]

# Windows（PowerShell / CMD 通常用 python）
python scripts/skill_check.py <来源> [--skill 名字] [--keep] [--json]
```

常用示例：

```bash
python3 scripts/skill_check.py "npx skills add anthropics/skills --skill pdf"
python3 scripts/skill_check.py https://skills.sh/vercel-labs/agent-skills/web-design-guidelines
python3 scripts/skill_check.py ./my-local-skill
```

退出码含义：`0` 没发现明显问题，`1` 有可疑点需要人工确认，`2` 高危建议别装，`3` 下载或参数出错。

Windows 专项兼容处理：
- 启动时强制将 `stdout` / `stderr` 重设为 UTF-8，避免中文和 emoji 乱码。
- `git clone` 禁用 hooks 时使用跨平台空临时目录，而非仅类 Unix 可用的 `/dev/null`。

速度：规则先用从正则语法树推出的「必然出现的字面量」做预过滤（字符集 → 全文查找 → 定位到行），每条正则只跑在可能命中的行上，推不出字面量的规则自动退回逐行全扫。120 个 skill / 27 MB 的基准样本上比逐行全扫快约 17 倍（21.8s → 1.3s），检出结果逐条一致（见 `tests/`）。

---

## ⚠️ 拿它扫它自己会报一堆高危（正常现象）

如果你用本工具去扫这个仓库自己（例如 `python3 scripts/skill_check.py .`），结论会是 **`🔴 别装：有高危项`**。这是完全正常的，原因有两点：

1. **规则表 [`rules.json`](./rules.json) 本身存着用来匹配木马的关键词和正则**：
   - `rules.json` 第 **104** 行：浏览器密码 / Cookie 文件特征规则
   - `rules.json` 第 **111** 行：加密钱包路径与助记词特征规则
   - `rules.json` 第 **118** 行：游戏 / 聊天会话令牌特征规则
   - `rules.json` 第 **125** 行：系统钥匙串 / Windows 凭据解密特征规则
   - `rules.json` 第 **160** 行：以太坊链上合约隐藏地址特征规则
   - 以及 `rules.json` 第 **10–230** 行之间的其余远程执行、持久化、提示词注入正则定义。
2. **网页版内置的无害演示样本 [`src/engine/sample.ts`](./src/engine/sample.ts)**（供首页 5 个恶意手法演示按钮使用）：
   - `src/engine/sample.ts` 第 **128** 行：下载后丢给 shell 执行的占位演示文本（指向 `example.com`）
   - `src/engine/sample.ts` 第 **138–139** 行：PowerShell 隐藏窗口与远程下载执行占位文本（编码串解码后仅为无害英文说明）
   - `src/engine/sample.ts` 第 **142–146** 行：浏览器密码、加密钱包、聊天会话与系统凭据路径演示字符串
   - `src/engine/sample.ts` 第 **149** 行：计划任务与脚本宿主加载演示字符串
   - `src/engine/sample.ts` 第 **153–166** 行：以太坊 RPC / 黑洞合约占位地址、占位子域名与 RFC 5737 文档保留 IP（`192.0.2.42`）
   - `src/engine/sample.ts` 第 **197–340** 行：纯提示词注入、隐形双向控制符、HTML 注释、`postinstall` 钩子与 `-kit` 山寨仓库演示字符串

以上内容均作为纯文本数据存在，不会被本工具执行；若本地已运行过 `npm install` / `npm run build`，本地生成的 `node_modules/` 与 `dist/` 也会相应命中。

---

## 规则维护与一致性对照

- 规则统一维护在 [`rules.json`](./rules.json)。
- 修改规则后，CI 会自动跑 `tests/` 下的确定性套件（每个用例都钉死了期望检出）。如果是有意改变检出行为，同步更新 `tests/fixtures.py` 的期望值和 `tests/reference_scanner.py`（冻结的旧版预言机），并在 PR 里说明。
- 想用本机已安装的 Skill 做对照（需要本机有 `~/.agents/skills`，CI 上不跑），可运行对照脚本同时用 Python 版和 JS 引擎扫描所有已安装 Skill，核对结论与每一条检出是否 100% 一致：

```bash
npm run compare
# 或指定任意目录：
node scripts/compare.mjs /path/to/skills-dir
```

## 已知局限

- 静态扫描只匹配已知危险特征，**不保证绝对安全**；高强度混淆、分步拼接或运行时二次拉取的恶意逻辑可能绕过规则。
- `node_modules`、`.venv`、`venv` 只报告存在、不逐个进入扫描。
- 浏览器直连 GitHub 匿名 API 每小时限 60 次，超大仓库在浏览器端也会限制单次拉取的文件数（最多 150 个关键文件）和单文件大小（2MB）。
- 建议始终配合「复制给 AI 复查」或人工阅读 `SKILL.md` 与脚本后再决定是否安装。

## License

[MIT](./LICENSE)
