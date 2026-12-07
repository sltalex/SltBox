# Windows 10 runtime detection correction — 2026-12-05

User supplied C:/Users/Administrator/Desktop/install-test.log. Log records x64 Windows 10 19045, elevated upgrade into D:/Program Files/DeskBox, windowsAppRuntimeMissing=0 twice, no runtime installation during this repeat attempt. Application then reports missing Windows App Runtime 2.x >=2.4.0.0. This establishes a false-positive readiness result, not the exact missing package on the remote PC.

Previous detection checked only the framework MSIX inventory and accepted AllUsers registrations. On Windows 10 this does not prove that the application's bootstrap, DDLM, and current-user registration succeed. Runtime installation also used runas, which can register the runtime for a different account.

Correction: scripts/check-windows-app-runtime.ps1 loads the exact published bootstrap DLL and invokes MddBootstrapInitialize2 without UI, using release 0x00020004 and minimum 2.4.0.0. Installer executes the probe and runtime installer as the original interactive user. Negative bootstrap result triggers download and installation; post-install probe must pass. Runtime installers remain downloaded on demand, not embedded. .NET and WebView2 paths retain existing handling.

Verification: real bootstrap probe on local Windows 10 19045 returns 0x00000000 for 2.4.0.0 and 0x80670016 for impossible 65535.0.0.0; 37 targeted x64 tests pass; x64 Inno installer compiles and online payload audit passes. The initial red test exposed missing installer integration; the initial probe test path was corrected from Debug output to restored x64 SDK bootstrap.

Output/OnlineInstallFix_20261205 contains rebuilt installer, original-user diagnostic entry point, check script, SHA256, and instructions. ZIP Output/SltBox_OnlineInstallFix_20261205_x64.zip is the handoff. Installer SHA256 ccc1a846b7d22da06d1c05202dac4a95accc65dac84eaa0ac228325565599b25.

User retest: on 2026-12-05, the user confirmed “没问题了” for the corrected installer on the previously failing Windows 10 computer and requested this method as the project's standing packaging policy. This is user-reported target-machine acceptance. No runtime uninstall or system policy change was used to simulate a broken machine. No server upload or release publication. ARM64 installer code changed symmetrically but was not executed on ARM64 hardware; this confirmation does not establish ARM64 or Windows 11 acceptance.

## Standing packaging policy

All future Direct packages use the online dependency workflow in `scripts/publish-aot-retail.ps1` and `scripts/build-online-installer.ps1`. Do not embed runtime installers or private shared runtimes. Keep Native AOT for the main program/updater and framework-dependent managed helpers. Download only missing dependencies from Microsoft and verify signatures.

Windows App Runtime readiness must be checked using `scripts/check-windows-app-runtime.ps1` and the bootstrap DLL from the actual payload. Execute both its probe and installer as the original interactive user, and require a successful post-install initialization before continuing. Never replace this check with package presence or AllUsers inventory. Preserve install and runtime diagnostic logs for cross-machine tests, include SHA-256 with test packages, and retain unrelated release artifacts. An offline bundle requires a new explicit user request; Store dependencies retain their separate policy.
