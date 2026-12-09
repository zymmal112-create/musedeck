# MuseDeck

[![Release](https://img.shields.io/github/v/release/zymmal112-create/musedeck?label=release)](https://github.com/zymmal112-create/musedeck/releases/latest)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0078d4)](#安装)
[![License](https://img.shields.io/github/license/zymmal112-create/musedeck)](LICENSE)

Windows 上的 **Muse（muse.ai）多账号工作台**：每个账号运行在独立的浏览器会话里，登录一次长期保持；支持每账号独立代理、加密备份、托盘常驻与一键切换。

> 本项目是 clean-room 实现，没有复制任何未授权仓库的代码。

![MuseDeck 账号工作台](docs/screenshot.png)

---

## 功能

- **会话完全隔离**：每个账号使用独立的 `persist:muse-acct-<id>` 分区，Cookie、localStorage、缓存互不干扰，同时登录多个账号不会互相顶掉。
- **每账号独立代理**：支持 `HTTP` / `HTTPS` / `SOCKS5`，可单独填写用户名密码；代理凭据通过 Windows DPAPI 加密后落盘。
- **代理连通性测试**：保存前即可测试连通、延迟与真实出口 IP。
- **快速切换**：卡片式工作台，支持搜索、筛选（运行中 / 未打开 / 独立代理）、拖拽排序、批量打开与全部关闭。
- **页面接力**：把某个账号正在浏览的 muse.ai 页面，一键在另一个账号的窗口里打开。
- **加密备份**：`scrypt + AES-256-GCM` 导出全部账号配置、代理凭据与登录 Cookie；导入以新账号追加，不覆盖现有数据。
- **托盘常驻**：关闭窗口不退出，可从托盘快速打开任意账号或全部关闭。
- **应用内自动更新**：安装版会在后台检查 GitHub Releases，下载完成后一键重启安装；免安装版提供发布页入口，手动覆盖 exe 即可升级。
- **深色优先界面**：深色 / 浅色 / 跟随系统，中英文路径与标签均正常显示。

## 安装

1. 打开本仓库的 **Releases** 页面，下载最新的 `MuseDeck-1.1.0-x64.exe`（安装版）或 `MuseDeck-1.1.0-portable.exe`（免安装版）。
2. 安装版按向导安装；免安装版双击即可运行，数据保存在 exe 同级的 `MuseDeckData` 目录。
3. 首次启动后点击「新增账号」，填写一个名称即可；点击「打开」登录 muse.ai。

> Windows 10/11 x64。安装包未做代码签名，SmartScreen 可能提示"未知发布者"，选择「更多信息 → 仍要运行」即可。

## 使用说明

### 账号与窗口

- 每个账号第一次打开时需要登录 muse.ai，之后会话会保存在本机，重新打开无需再次登录。
- 同时打开的账号数量默认上限为 8，可在「设置与备份」中调整（1–16）。达到上限时请先关闭一个窗口。
- 「全部关闭」只关闭窗口，不会清除登录状态。

### 应用内更新

- 安装版启动约 20 秒后会自动检查更新，之后每 6 小时检查一次；也可以在「设置与备份 → 应用更新」里手动检查。
- 发现新版本后先下载，再点「重启并安装」；账号、Cookie 与代理配置都会保留。
- 免安装版不支持自动替换 exe，请到 Releases 下载新版本覆盖（数据在 exe 同级的 `MuseDeckData`，覆盖程序不会丢数据）。
- 更新包来自本仓库的 GitHub Releases，不经过第三方服务器。

### 代理

| 模式 | 用途 |
| --- | --- |
| 跟随系统 | 使用 Windows 当前的代理设置，所有账号共享出口 |
| 直连 | 绕过系统代理；适合本机已有 TUN 模式代理接管全局流量的情况 |
| HTTP / HTTPS / SOCKS5 | 为该账号单独指定代理服务器，支持用户名密码认证 |

建议在保存前点「测试代理」，确认出口 IP 与预期一致后再打开账号。

### 加密备份

「设置与备份 → 导出加密备份」会生成 `.musedeck` 文件：

- 加密算法：`scrypt(N=32768, r=8, p=1)` 派生密钥 + `AES-256-GCM` 认证加密；
- 文件包含账号配置、代理凭据和 Cookie，**请与密码分开保管**；
- 密码不会保存在任何地方，遗失后无法恢复；
- 导入时会以新账号追加，不会覆盖或删除现有账号。

## 数据位置

| 运行方式 | 数据目录 |
| --- | --- |
| 安装版 | `%APPDATA%\MuseDeck` |
| 免安装版 | exe 同级的 `MuseDeckData` 目录 |

主要文件：

- `state.json`：账号配置与设置（原子写入，自动保留 4 份轮转备份）
- `Partitions/`：每个账号的独立会话数据
- `logs/`：运行日志（按大小轮转）

工作台左下角与状态栏均可点击打开数据目录。高级用法：启动参数 `--data-dir=D:\MuseDeckData` 可以把数据放到任意可写目录。

## 从源码构建

```powershell
npm install
npm test          # 24 个单元测试
npm run smoke     # 启动 Electron 做 UI 冒烟测试，输出 smoke.png
npm run dist      # 生成安装版与免安装版到 release/
```

要求 Node.js 22+。`npm run icon` 可重新生成 `build/icon.ico` 与 `build/icon.png`。

## 安全与隐私

- 所有数据只保存在本机，不上传任何服务器。
- 账号窗口中的新窗口 / 外部链接交给系统浏览器；登录、支付等需要弹窗的域名会在该账号的隔离会话内打开。
- 应用禁止所有网页权限请求（摄像头、麦克风、通知等），禁止嵌入 `<webview>`。
- 代理密码使用 Windows DPAPI（`safeStorage`）加密后写入 `state.json`；备份文件则使用你设置的密码加密。
- 本项目不包含遥测、统计或自动上报。

## 免责声明

本项目为个人使用的多账号管理工具，与 muse.ai 官方无关，也未获得其背书。请遵守 muse.ai 的服务条款与所在地区的法律法规；因多账号操作、代理使用或自动化行为导致的账号限制、封禁或其他损失，由使用者自行承担。请勿将本工具用于绕过付费、滥用配额或其他违规用途。

## 许可证

[MIT](LICENSE)
