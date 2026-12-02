# 文件格子的桌面映射

在设置的「拖入格子时」选择「桌面映射（仅隐藏图标）」，再把桌面文件或文件夹拖到格子空白处。文件保留原路径和属性，资源管理器仍能正常看到它，只隐藏桌面图标。

- 双击打开、重命名、属性和回收站删除仍作用于原文件。
- 右键「还原到桌面」或拖到桌面可解除映射；拖到其他文件夹默认复制。
- 映射项目在格子之间拖动只变更所属格子。混合选择映射和普通文件时应分开拖动。
- 只接受桌面的直接子项，不接受下载产生的临时文件或其他文件夹的文件。映射只能放在格子根层。
- 关闭或删除格子解除映射；暂时隐藏、折叠不解除。正常退出显示桌面图标但保留记录，下次启动恢复收纳。
- 自动整理、手动一键整理均跳过已经映射的项目。

## 实现

`DesktopMappingService` 保存文件身份、原路径和格子 ID。记录位于本机数据根的 `machine-local/desktop-mappings.json`，不进入可迁移的 `data` 备份和同步内容。文件身份校验防止同名替换文件被误隐藏；后台只协调文件改名、删除、格子删除和 Explorer 重启，不周期性删除桌面图标。

独立 C++ DLL 通过桌面线程的消息钩子进入 Explorer，并在其 STA 内使用 `IShellFolderView` 和 `IFolderFilter`。枚举回调按文件身份过滤，`RemoveObject`/`AddObject` 修改视图成员；不会修改 Hidden/System 属性，不移动或复制文件。原回调和过滤器继续转发。仅一个映射会话占有桌面过滤器。

Explorer 通过进程句柄检测控制进程异常退出并还原视图。正常退出显式解除回调。为避免 COM 延迟释放调用已卸载代码，小型原生模块保留到 Explorer 结束；映射会话、回调和定时器均会解除。模块使用内容寻址的本机缓存，避免锁住 Debug 输出或安装目录。

映射文件的拖出使用只允许复制的 OLE 文件数据；鼠标在桌面释放时先终止复制，再解除映射，避免桌面生成副本。取消拖拽不解除映射。

## 验证

需要 Visual C++ 对应架构构建工具和 Windows SDK。普通 Debug 构建会生成并复制 DLL；ARM64 构建需要 `Microsoft.VisualStudio.Component.VC.Tools.ARM64`。

原生测试使用独占创建的随机桌面临时文件：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build-desktop-mapping.ps1 -OutputDirectory "$env:TEMP\deskbox-mapping-check" -Test
pwsh -NoProfile -File scripts/Test-DesktopMappingManaged.ps1
dotnet test tests/DeskBox.Tests/DeskBox.Tests.csproj --no-restore --verbosity:minimal -p:Platform=x64 -p:RuntimeIdentifier=win-x64
```

已在 Windows 10 x64 验证多项目、五次刷新、选择性恢复、位置恢复、文件改名、同名替换、正常退出、控制进程异常退出，以及真实应用格子内容投影、所属格子变更、还原和重启恢复。物理鼠标拖拽、Windows 11、ARM64、多显示器和 Explorer 实际重启仍需目标设备验收；不要把接口和集成测试当作这些场景的通过记录。
