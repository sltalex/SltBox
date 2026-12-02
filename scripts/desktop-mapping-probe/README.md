# Desktop mapping native research probe

This is an opt-in, x64-only compatibility harness, not a DeskBox runtime feature.
It builds a separate native controller and DLL in a fresh temporary directory.
Nothing is added to the app project, installer, settings, or startup registration.

```powershell
# Compile only. Visual Studio C++ x64 tools and a Windows SDK are required.
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1 -BuildOnly

# Briefly load the DLL on Explorer's desktop thread and query the local view.
# Creates and removes one uniquely named test file on the user desktop.
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1

# Hide that fixture, refresh five times, restore, check identity and coordinates,
# then detach. Does not hide or modify existing user files.
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1 -ExerciseDesktop

# Child controller exits via ExitProcess(42), bypassing cleanup/destructors.
# Parent verifies automatic recovery by the Explorer-side process monitor.
pwsh -NoProfile -File scripts/Test-DesktopMappingNative.ps1 -CrashRecovery
```

The crash test intentionally leaves one inert module reference inside Explorer
after removing the callback and timer. It is released by a later natural Explorer
restart. Do not delete that loaded build directory, and do not automatically
restart Explorer to clean it up. Normal detachment does not intentionally retain
the module; if callbacks retain references, the harness reports conservative
retention instead. This is a known prototype limitation, not production unloading.

The native filter accepts one absolute fixture path over a session-local mapping,
verifies the desktop belongs to the shell PID, then resolves an existing child
PIDL. It installs a forwarding `IShellFolderViewCB`/`IFolderFilter` only for the
exercise, uses `RemoveObject` for immediate hiding, and `AddObject` for restoration.
There are no file writes in the DLL. The controller owns the fixture and deletes
it only if its volume/file ID, attributes and full content still match.

The callback retains an independent reference to its mapping and PIDL. A
200 ms timer detects controller termination; a two-minute maximum session lease
also requests restoration. Errors keep the disabled callback and module alive
rather than freeing executable memory still referenced by the shell.

Important limits:

- No DeskBox integration, drag/drop implementation, persisted mapping, or general
  file handling is provided.
- Refresh checks use `IShellView::Refresh`, not physical keyboard input or
  frame-by-frame screenshots. No claim of visually flicker-free behavior.
- Desktop snapshots verify member identities, not all unrelated icon coordinates,
  selection, focus, wallpaper or other Explorer state.
- No Explorer restart, Windows 11, ARM64, multimonitor, installer or security-product
  compatibility test is included.
- Normal DLL detachment and controller-death recovery have been tested; production
  deferred unloading, authentication/versioning of IPC and reentrancy hardening
  remain separate work.
- Returned HRESULTs and membership snapshots must be checked. A successful hook
  registration alone is not evidence that the filter is active.

The module uses native C++ to keep this experiment small and avoid a managed
runtime in Explorer. It uses installed SDK interface declarations. It does not
copy source from other desktop organizer projects.
