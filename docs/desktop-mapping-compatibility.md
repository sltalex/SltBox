# 桌面映射：兼容性验证结果

验证日期：2026-11-30。当前状态：**真实 Explorer 的单文件隐藏、连续刷新、恢复原位置及控制端异常退出恢复已通过原型测试；尚未接入产品功能**。

## 真实 Explorer 原型验证（第三轮）

新增独立 x64 C++ 控制程序和原生 DLL，源代码位于 `scripts/desktop-mapping-probe/`；`scripts/Test-DesktopMappingNative.ps1` 使用本机 Visual C++ 和 Windows SDK 构建到每次独立的临时目录。该原型不进入 DeskBox 工程、安装器或启动项。选 C++ 是为了直接使用 SDK 声明快速验证，后续生产组件的实现语言尚未据此改变。

首次尝试从 `WM_USER+7` 获得桌面浏览器失败；补充 `IShellWindows → SID_STopLevelBrowser → QueryActiveShellView` 路径后，在 Explorer 桌面线程内成功查询到 `IShellFolderView`。这次是对真实 Explorer 的直接验证，不再只是相同进程测试视图的类比。

实际执行命令：

```powershell
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1 -ExerciseDesktop
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1 -CrashRecovery
```

| 验证项 | 本机 Windows 10 19045 x64 结果 |
| --- | --- |
| 进入真实桌面线程，查询本地 Shell 视图 | 通过 |
| 只隐藏新建的 `DeskBoxMappingProbe-{GUID}.txt` | 通过，外部枚举确认不在图标列表中 |
| 连续 5 次 `IShellView::Refresh` | 通过，过滤回调累计拒绝 5 次，刷新后仍隐藏 |
| 正常还原 | 通过，文件重新出现在桌面列表，原 X/Y 坐标一致 |
| 不移动、不复制、不改变文件属性 | 通过，完整内容、属性、卷号和文件 ID 一致 |
| 其他桌面项目 | 操作前后成员身份集合一致；未验证所有其他图标坐标或选择状态 |
| 正常结束原型会话 | 回调撤销，计时器停止，报告 `Detached=true`、`RetainedInertModule=false` |
| 控制端突然退出 | 子进程完成隐藏后 `ExitProcess(42)`，绕过正常清理；Explorer 监测到控制端退出后恢复测试图标，内容/属性/身份一致 |
| 临时文件清理 | 测试文件已删除，未遗留 `DeskBoxMappingProbe-*`；仅删除内容、属性及文件 ID 仍匹配的测试文件 |

异常退出测试有一个明确残留：恢复图标并撤销回调后，原型保留一个停用的 DLL 模块引用，等待 Explorer 自然重启释放。实际观察只剩异常退出测试的构建 DLL 留在桌面 Explorer 进程中，后续正常会话的 DLL 未保留。没有为清理它而强制重启 Explorer，也没有删除仍加载的 DLL。该残留不继续过滤图标或运行恢复计时器，但**不满足生产级组件升级和卸载要求**。

该原型提供正常命令确认、退出监测和两分钟最大会话期限。它仅用于这一轮研究，不能当作已有可靠通用的桌面过滤服务：未完成通用身份追踪、IPC 鉴权、完整重入约束、正式卸载、原生拖放等。

本轮没有执行物理 F5、逐帧像素或命中区域检测，没有重启 Explorer，没有验证 Windows 11、ARM64、多屏和第三方 Shell 扩展。连续视图刷新通过，不等于保证用户永远看不到瞬间闪现。DeskBox 正在运行的现有 Debug 实例保持原样，没有重新构建或重启应用。

详细使用方式及限制见 `scripts/desktop-mapping-probe/README.md`。下一步适合完善独立组件的卸载/重入/身份模型，再把真实拖入、拖回桌面和 Explorer 重连纳入验证；在这些门槛通过前不加入用户可选的 `DesktopMap` 模式。

## 继续探索后的关键修正

此前的“没有可用隐藏后端”结论只覆盖从外部进程访问桌面的方式，不能推导为功能无法实现。同一个系统上，外部 COM 代理不能取得 `IShellFolderView`，不等于进程内部的 Shell 视图不提供它。

这次先审阅公开源码，再在本机进行两个隔离实验，得到以下证据：

1. 同进程通过 `SHCreateShellFolderView` 创建一个无窗口视图，查询 `IShellFolderView` 返回 `0x00000000`。外部查询真实桌面仍是 `0x80004002`。这是不同对象及不同进程边界的对照，不是对真实 Explorer 内部接口的直接探测。
2. 通过 `IExplorerBrowser` 在不可见测试窗口中展示临时目录的两个文件。`RemoveObject` 使视图从 2 项变成 1 项；`AddObject` 恢复到 2 项。文件仍在原临时目录，哈希与属性未改变。
3. 单独 `RemoveObject` 后刷新，视图恢复为 2 项，证实一次性移除不够。
4. 通过 `SetCallback` 安装同时实现 `IShellFolderViewCB` 与 `IFolderFilter` 的回调，转发原回调，仅对一个测试 PIDL 返回 `S_FALSE`。刷新后视图保持 1 项；关闭过滤再刷新恢复 2 项。命中了过滤回调，文件哈希与属性仍未改变。

可重复执行：

```powershell
pwsh -NoProfile -STA -File .\scripts\Test-DesktopMappingOwnedView.ps1
```

实测 JSON 中：`BaselineCount=2`、`AfterRemoveCount=1`、`AfterAddCount=2`、`AfterRefreshCount=2`、`AfterFilteredRefreshCount=1`、`AfterFilterDisabledRefreshCount=2`；`FileHashesUnchanged`、`FileAttributesUnchanged`、`ViewOnlyRemoveAndRestorePassed`、`FilteredRefreshPassed` 均为 `true`；`RealDesktopTouched=false`。

脚本仅创建随机命名的临时目录、两个已知测试文件和本进程的不可见窗口。结束后删除测试文件及空目录，不递归删除目录。没有向 Explorer 加载 DLL，没有隐藏用户桌面图标，没有修改文件属性、系统配置或 DeskBox 数据。该验证证明机制可行，不证明真实桌面的像素、命中测试、拖放、重启或崩溃恢复已通过。

## 开源实现对照

仅阅读源码，没有运行以下应用或其安装器。链接固定到本次审阅的提交，项目说明和测试清单不视为本机实测结果。

| 项目 | 实际代码采用的方式 | 对 DeskBox 的启示 |
| --- | --- | --- |
| [Rust Desktop Icons](https://github.com/Flybrow/rust-desktop-icons/tree/2b19224c92acb5667d720acc289d762ed9c422f1) | `SetWindowsHookExW(WH_GETMESSAGE)` 将原生 DLL 加载到桌面线程；进程内 `RemoveObject`/`AddObject` 改变成员，`SetCallback` + `IFolderFilter::ShouldShow` 过滤后续枚举 | 与“只隐藏已收纳文件”最接近；必须具备控制端死亡后的恢复 |
| [LucidDesk](https://github.com/Yuch3nE/luciddesk/tree/04c5c37563f5ebb47f2dd689209356c7367c7fff) | 主程序维护面板，独立 Explorer DLL 通过成员协议控制桌面视图；有恢复、进程存活和组件释放处理 | 验证了进程职责分离路线；该版本架构文档也明确列出过滤时可能短暂显示原生项目，不能据此承诺无闪现 |
| [Pickets](https://github.com/chrisdfennell/Pickets/tree/21f17b8a364caed7e8db61025512c9bf9cbb55ce) | 隐藏整体原生图标层，将所有桌面项目组织到自绘格子，未分组项目进入 Desktop 格子 | 路线可行，但意味着接管全部图标，与当前仅增一种收纳模式的改动规模不同 |

核心源码依据：

- Rust Desktop Icons：[DLL 加载与线程 Hook](https://github.com/Flybrow/rust-desktop-icons/blob/2b19224c92acb5667d720acc289d762ed9c422f1/src/keep/inject.rs)、[进程内视图操作](https://github.com/Flybrow/rust-desktop-icons/blob/2b19224c92acb5667d720acc289d762ed9c422f1/hook/src/view.rs)、[枚举过滤](https://github.com/Flybrow/rust-desktop-icons/blob/2b19224c92acb5667d720acc289d762ed9c422f1/hook/src/filter.rs)、[控制端存活与刷新恢复](https://github.com/Flybrow/rust-desktop-icons/blob/2b19224c92acb5667d720acc289d762ed9c422f1/hook/src/guard.rs)。该仓库 Windows 10、多屏等手测条目仍有未勾选项。
- LucidDesk：[架构及兼容边界](https://github.com/Yuch3nE/luciddesk/blob/04c5c37563f5ebb47f2dd689209356c7367c7fff/docs/development/architecture.md)、[Hook 客户端](https://github.com/Yuch3nE/luciddesk/blob/04c5c37563f5ebb47f2dd689209356c7367c7fff/crates/luciddesk-explorer/src/filter/client.rs)、[成员移除、恢复与结果核验](https://github.com/Yuch3nE/luciddesk/blob/04c5c37563f5ebb47f2dd689209356c7367c7fff/crates/luciddesk-explorer/src/filter/items.rs)。
- Pickets：[整体图标层显隐](https://github.com/chrisdfennell/Pickets/blob/21f17b8a364caed7e8db61025512c9bf9cbb55ce/Pickets/Services/DesktopHelper.cs)、[全部项目归属说明](https://github.com/chrisdfennell/Pickets/blob/21f17b8a364caed7e8db61025512c9bf9cbb55ce/README.md)。

这些代码解释了同类效果的实现方式，**不能证明 360 桌面助手也采用相同代码或架构**。本机没有发现运行中的 360 桌面助手或可供核验的桌面助手安装程序，仅存在部分 360Safe 目录，没有为研究安装或运行 360 软件。

## 推荐给 DeskBox 的下一步

推荐先做独立的原生桌面过滤原型，继续保留 Explorer 对未收纳图标的绘制、排列与交互。整体替换图标层会把系统图标、框选、右键菜单、快捷键、辅助功能和多屏布局都变成 DeskBox 的维护责任，不作为首选。

原型分工应固定为：DeskBox 只维护路径/身份与格子归属；一个小型原生 DLL 只负责桌面线程内的过滤、成员核对和恢复。仓库已有 Rust 原生组件基础，可使用独立的 `deskbox-desktop-filter` DLL，避免将现有大组件或托管运行时加载到 Explorer；通过有界 IPC 和明确的应用确认交接隐藏名单。此处是后续设计建议，尚未新增这些组件。

真实桌面试验前必须补齐控制端死亡自动解除过滤、恢复实际存活的文件、Explorer 重启重连、所有回调撤销后才能释放 DLL、超时失败后可恢复、部署路径及 x64/ARM64 架构匹配。尤其不能直接照搬将 DLL 永久 pin 在 Explorer 内的方案作为最终生命周期设计。

优先在独立 Windows 测试账户或虚拟机验证真实 Explorer：仅对专门创建的测试文件操作，覆盖单项/多项映射、F5、多次刷新、复制另存、重命名、拖回桌面、退出、强制结束控制端、Explorer 重启和多屏。采用枚举过滤不代表已消除所有闪现；要通过实际桌面像素和命中测试证明，不能只检查 COM 返回码。

核心机制已经从隔离实验推进到上文真实 Explorer 的受限原型验证。产品接入仍以完整可靠性验证为前置条件；原用户选择的不改文件属性、退出恢复等行为保持不变。

---

以下保留首轮外部接口探测的范围及结果，方便复现和对照。

## 实施边界

桌面映射要求保留文件原路径、内容和属性，仅隐藏桌面图标；资源管理器仍正常显示文件。用户选择先验证可靠性，通过后才开发，不接受自动改成文件隐藏属性，也不接受刷新后图标短暂重现的方案。

后续行为已确认：全局拖入设置增加桌面映射；首期仅覆盖手动拖入；非桌面文件拒绝；拖回桌面解除映射；拖到其他目录默认复制并保留映射；正常退出恢复图标、启动重新隐藏；关闭或禁用格子解除映射；删除仍送入回收站。

## 可重复执行的只读探测

在交互式 Windows 会话运行：

```powershell
pwsh -NoProfile -File .\scripts\Test-DesktopMappingCompatibility.ps1
```

脚本通过 Shell 的桌面自动化对象取得 `SID_STopLevelBrowser`，再通过 `IShellBrowser::QueryActiveShellView` 取得实际桌面视图。它只查询接口、窗口样式及系统版本，不改文件、图标、设置，不刷新或重启 Explorer。

脚本输出 JSON。退出码 `2` 表示功能兼容性门槛尚未通过；异常退出表示探测本身失败。即使找到旧接口，状态也只会是 `BehavioralValidationRequired`，不能视为行为验收通过。

本机观测：Windows 10 企业版，版本 `10.0.19045`，探测进程为 x64。

| 目标 | 检查 | 结果 |
| --- | --- | --- |
| 桌面视图 | `IShellView` | `0x00000000`，可用 |
| 桌面视图 | `IFolderView` | `0x00000000`，可用 |
| 桌面视图 | `IFolderView2` | `0x00000000`，可用 |
| 桌面视图 | `IShellFolderView` | `0x80004002` / `E_NOINTERFACE` |
| 桌面视图 | `IFolderFilterSite` | `0x80004002` / `E_NOINTERFACE` |
| 桌面浏览器 | `IFolderFilterSite` | `0x80004002` / `E_NOINTERFACE` |
| 桌面图标列表 | 窗口样式 | `0x56003A40`，包含 `LVS_OWNERDATA` |

前三项是正向对照，证明探测到实际桌面视图，而不是误把自动化包装对象当成视图。

## 首轮外部接口探测的限制

- 微软将 [`IShellFolderView`](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nn-shlobj_core-ishellfolderview) 标记为自 Windows 7 起不再可用，建议使用 `IFolderView` / `IFolderView2`。本机旧接口确实不可用。
- [`IFolderView2`](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-ifolderview2) 提供读取、选择、布局及显示属性等能力，没有公开的单项隐藏方法。可用不代表满足此功能。
- [`IFolderFilterSite`](https://learn.microsoft.com/en-us/windows/win32/api/shobjidl_core/nn-shobjidl_core-ifolderfiltersite) 需要宿主暴露过滤接口；本机桌面视图和浏览器均未暴露它。
- 桌面列表使用虚拟数据模式。微软的[虚拟列表兼容性说明](https://learn.microsoft.com/en-us/windows/win32/controls/list-view-controls-overview)明确指出：`LVM_DELETEITEM` 在 `LVS_OWNERDATA` 下仅维护选择状态，不真正删除项目；`LVM_SETITEMSTATE` 仅能改变选择和焦点。因此不能把发送列表删除消息或隐藏状态当成可靠实现。
- [`SHShellFolderView_Message`](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-shshellfolderview_message) 也是可能更改或不可用的旧接口。这次没有对真实桌面发送旧消息，也没有证明它可在现代跨进程桌面上可靠使用；不能把它列为已通过的替代方案。[旧 RemoveObject 文档](https://learn.microsoft.com/en-us/windows/win32/api/shlobj_core/nf-shlobj_core-ishellfolderview-removeobject)还说明，数据源随时可能重新添加已移除的项目。

首轮结论仅为：**当时没有经过验证、满足已确认可靠性要求的图标隐藏后端**。后续已补充上文的进程边界对照和隔离过滤实验；不能将外部接口不可用或隔离实验成功，分别外推为所有实现都不可能或真实桌面已经通过验收。

## 首轮交付及验证限制

- 增加只读探测脚本和本报告；脚本通过 PowerShell 语法检查，实机运行得到上述接口及样式结果，按设计返回 `2`。
- 未接入 `DesktopMap` 设置、映射数据或拖放逻辑；没有应用代码变化，因此没有构建或重启 DeskBox。
- 未创建桌面测试文件，未隐藏图标，未修改任何文件属性；未执行 F5、拖放、Explorer 重启、异常退出或 Windows 11 行为测试。这些项目均未通过，不能以接口探测代替。
- 不更改现有移动、复制、跟随系统行为，不改动工作区其他已有修改。

继续接入前必须完成真实桌面的单项隐藏/恢复、无残留命中区域、F5/排序/显示隐藏项目、Explorer 重启、退出及崩溃恢复、拖回桌面和 Windows 10/11 验证；还需证明生产互操作满足 Native AOT。两个探测脚本自身使用动态 COM，仅作诊断，不能直接复制进 Native AOT 生产代码。
