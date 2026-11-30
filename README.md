# 锋芒Agent · iOS/Web 版（无 Mac 方案）

把 Android 版「锋芒Agent 创作」做成 **iPhone 能用** 的版本，全程不需要 Mac、不需要
Apple 开发者账号、不上架 App Store。

## 为什么这样做

Android 版的本质是「Jetpack Compose 界面 + 调用本机 `dreamina-canvas` CLI」。
但 iOS 有两条硬限制：

1. iOS 沙盒**禁止运行子进程**，没法像 Android 那样 `exec` 那个 Go 二进制。
2. 没有 Mac 就没法用 Xcode 编译/签名原生 App。

所以采用「**瘦后端 + PWA**」：

- 后端 `server.js`（Node，零依赖）跑在你那台已经装好并登录 `dreamina-canvas` 的
  Windows 电脑上，复用同一个 CLI 完成即梦的视频/图片生成，并透传豆包语音 / 火山方舟
  的生图、生视频、文案接口。
- 前端是一个 PWA（`public/`），iPhone 用 Safari 打开后「添加到主屏幕」，就能像 App
  一样全屏使用，图标、底部导航、深色主题都与 Android 版对齐。

## 快速开始

```powershell
cd D:\AI_Work\AGENT合作\锋芒AGENT-iOS
node server.js
```

默认监听 `0.0.0.0:8787`。启动后终端会打印局域网地址，例如：

```
局域网   : http://192.168.1.23:8787
```

> 首次使用请确认命令行里 `dreamina-canvas` 已登录（`dreamina-canvas auth status`）。
> 后端会自动沿用它的登录态。

## iPhone 安装（添加到主屏幕）

1. 让 iPhone 与电脑连**同一个 Wi-Fi**。
2. Safari 打开 `http://<电脑局域网IP>:8787`。
3. 点底部「分享」→「添加到主屏幕」→「添加」。
4. 主屏出现「锋芒Agent」图标，点开即全屏使用。

生成视频/图片前，先在 App 里点右上角人像登录即梦（会自动弹出授权链接，在手机浏览器
完成授权即可）。

配音需要豆包语音 API Key：进「设置」填 `火山引擎语音技术 API Key`，仅保存在手机
`localStorage`，不上传后端。

## 局域网外使用（可选）

想让手机不在家也能用，任选其一：

- **Cloudflare Tunnel**（免费）：`cloudflared tunnel --url http://localhost:8787`，
  得到一个 `https://xxx.trycloudflare.com`，手机直接访问。
- **Tailscale**：电脑和手机装 Tailscale 组网，手机访问电脑的 Tailscale IP。
- **租一台 Linux VPS**：把后端和 `dreamina-canvas`（Linux 版）装上去，配 HTTPS 常驻。

## 目录结构

```
锋芒AGENT-iOS/
├─ server.js              后端（复用 dreamina-canvas CLI + 透传 Ark/豆包）
├─ package.json
├─ public/                 PWA 前端
│  ├─ index.html  app.js  styles.css  sw.js
│  ├─ manifest.webmanifest  icon.svg
└─ outputs/               生成后取回的图片/视频（自动创建）
```

## 接口清单（后端）

- 即梦：`/api/auth/status|account|login|wait|logout`、`/api/models`、`/api/canvas/current|ls`、
  `/api/upload`、`/api/node/image|video`、`/api/node/status`、`/api/node/download`、
  `/api/node/history`（历史视频列表）、`/api/node/params`（复用提示词与参考图）
- 豆包语音：`/api/ark/tts`
- 方舟：`/api/ark/image`、`/api/ark/video`（POST/GET）、`/api/ark/chat`
- 媒体：`/media/<文件名>`

## 已同步 Android 功能

- 历史视频复用：视频页「历史视频 · 复用」读回提示词/模型/比例/分辨率/时长与参考图，参考图复用原 resourceId 不重复上传。
- 批量生成（对齐 Android v2.1.x）：多批次素材分组 + 提示词 `【批量N】` 标记；每轮从各批次各取 1 个素材，按「最少批次素材数」循环生成并收集成片，素材多的批次随机抽取；生成中可点「停止批量」，当前这条完成即停。批量由前端编排，复用现有 `/api/node/video|status|download` 与 `/api/upload`，无需新增后端接口。
- 批量标签防护（对齐 Android v2.1.3）：选完批次素材自动补插 `【批量N】`；面板里的批次标签可直接点击补插；标签被删时显示「未插入提示词」并禁用批量按钮；清空提示词同步清空批次素材；历史提示词回填自动保留已有标签；提交前统一剥离标签，不污染提示词。批量参考图上限按本轮实际数量推导出的模式计算，不再被默认模式错误截断。

## 生成 `.ipa`（原生 App，个人侧载）

本项目已内置 Capacitor iOS 工程（`ios/`）和云端编译工作流。编译和签名必须用 macOS，
所以 `.ipa` 在 **GitHub Actions 的 macOS 云机器**上产出——你本机不需要 Mac。

### 第 1 步：推到 GitHub

在 `D:\AI_Work\AGENT合作\锋芒AGENT-iOS` 里初始化并推送（需要你自己的 GitHub 仓库）：

```powershell
git init
git add -A
git commit -m "锋芒Agent iOS (Capacitor)"
git branch -M main
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

### 第 2 步：云端编译出 .ipa

1. 打开仓库的 **Actions** 页。
2. 左侧选 **Build iOS IPA (unsigned)** → **Run workflow**。
3. 跑完后在产物里下载 `锋芒Agent-unsigned-ipa`，解压得到 `锋芒Agent-unsigned.ipa`。

> 这个 `.ipa` 未签名，是给第 3 步的 Sideloadly 用自己的 Apple ID 签名用的。
> 想要直接签好名的正式包，需要 $99/年 Apple Developer 账号，再配 App Store Connect API Key
> （可在此基础上加 fastlane/`xcodebuild` 签名步骤）。

### 第 3 步：用 Sideloadly 签名并装到 iPhone

1. Windows 装 **Sideloadly**（sideloadly.io）和 **iTunes**（提供 iPhone 驱动）。
2. iPhone 用数据线连电脑，解锁并「信任此电脑」。
3. Sideloadly 打开：IPA 选 `锋芒Agent-unsigned.ipa`，Apple ID 填你自己的免费 Apple ID。
4. 点 **Start**，输入 Apple ID 密码/验证码，等待签名安装完成。
5. iPhone 首次会提示「未受信任的开发者」：到 **设置 → 通用 → VPN与设备管理**，信任你的
   Apple ID，然后就能打开。

> 免费 Apple ID 签名的 App **7 天过期**，过期后重新用 Sideloadly 签一次即可（数据保留）。
> 想长期不折腾，用 $99/年开发者账号 + AltStore 自动续签，或直接走 TestFlight。

### 原生 App 首次使用

打开 App 后先到「设置」填「后端地址」为电脑的局域网地址（如 `http://192.168.10.2:8787`），
再登录即梦即可使用。其余用法与 PWA 一致。

## 验证状态

后端与 PWA 已在 Windows 本机验证：`version` / `auth status` / `auth account` /
`model ls` / `canvas ls` / `node/history` / `node/params` 等免费接口端到端正常；
视频页批量卡片用无头浏览器验证渲染与交互：缺标签时按钮禁用并提示、点标签补插后恢复「批量生成 N 条」、手动删标签再次禁用、清空提示词同步清空素材、历史回填保留标签，全部通过且无 JS 报错。
视频/图片/批量真实生成会消耗即梦积分，未在交付时代跑，由用户在手机上点一次确认。
