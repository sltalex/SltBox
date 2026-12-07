# 联网安装默认策略及验证（2026-12-04）

用户要求后续默认提供联网安装包，缺少运行环境时自动下载安装，不将运行环境放入安装包。此要求取代此前离线捆绑默认值，已写入 AGENTS.md 和长期偏好记录。

2026-12-05 更新：Windows 10 安装后的运行时误判已修复，用户复测确认正常。后续打包必须沿用 [Windows 10 修正后的安装策略](windows10-runtime-install-fix-20261205.md)：用实际 bootstrap 初始化验证原登录用户的运行环境，Windows App Runtime 也在原登录用户下安装，安装后再次验证；不能仅根据框架包存在或 AllUsers 清单放行。下文为 12 月 4 日的历史验证记录。

## 实现

- scripts/publish-aot-retail.ps1 默认在线依赖；主程序与更新器保留 Native AOT，WindowsAppSDKSelfContained=false，MoYuHost、TemperatureProbe 使用共享 .NET 10 运行时。
- scripts/build-online-installer.ps1 在编译安装器前审计运行时及清单，拒绝误带私有运行时或运行时安装器。
- x64/ARM64 安装器检测 .NET 10 Desktop Runtime、Windows App Runtime 2.4 和 WebView2；缺少时从微软下载、验证有效微软签名、安装并重新检测。已有依赖复用，失败时停止安装。
- 安装升级继续按清单清理旧版私有运行时，不触及用户数据。离线模式仅在用户明确要求时使用 -OfflineRuntime。
- README.zh-CN.md、入门及故障排查说明已更新。

## 本地证据

- 完整 x64 回归：5462/5463 通过；唯一失败是旧的离线 Insights 资源打包预期。更新该测试以区分在线与明确离线模式后，相关打包/升级/宿主发布/载荷审计共 52/52 通过。未把这两轮结果描述成再次完整回归通过。
- x64 正式 Native AOT 构建通过；runtime-audit.json 确认 8119 个文件、370827218 字节，不包含被审计禁止的私有共享运行时或运行时安装器。
- x64 联网安装器编译成功：.artifacts/online-retail-20261204/installer/SltBox_Setup_2026120401_x64.exe。
- 安装器大小 158329323 字节（158.3 MB / 151.0 MiB）。此前离线安装器 .artifacts/release-2026120401/installer/SltBox_Setup_2026120401_x64.exe 为 532601721 字节；减少约 70.3%。
- SHA256：0b0331806bc9ab3ba7366c654850b252f7d20955532bc0d0822ba4f946131012，校验文件位于安装器旁。
- 微软 x64 三类依赖下载地址均完成 HTTP HEAD 跟随重定向检查，返回 200；这不等同于缺少环境时真实下载并安装的端到端验证。
- Debug 构建通过（已有警告），最终仅运行 D:\work\C#\deskbox\src\DeskBox\bin\Debug\net10.0-windows10.0.22621.0\DeskBox.exe，PID 43428。占用单实例入口的外部 smoke-install 测试进程已关闭。

## 验证边界

未上传服务器、未发布 Release、未修改 stable.json；没有卸载开发机运行环境来模拟干净系统。缺少全部依赖的干净 Windows、离线失败重试、UAC/重启，以及 ARM64/Windows 11 目标环境实机安装仍需验收。
