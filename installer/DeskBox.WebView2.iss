#if Int(DeskBoxBundledRuntime)
#ifndef DeskBoxWebView2Installer
  #error Bundled installers must include the signed WebView2 offline installer. Use scripts/build-bundled-runtime-installer.ps1.
#endif

[Files]
Source: "{#DeskBoxWebView2Installer}"; DestName: "DeskBox.WebView2RuntimeSetup.exe"; Flags: dontcopy

#endif

[Code]
function HasDeskBoxWebView2Runtime: Boolean;
var
  Version: String;
begin
  Result := False;
  if RegQueryStringValue(HKLM32, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) then
    Result := (Version <> '') and (Version <> '0.0.0.0');
  if not Result then
    if RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', Version) then
      Result := (Version <> '') and (Version <> '0.0.0.0');
end;

#if Int(DeskBoxBundledRuntime)
function PrepareDeskBoxWebView2(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if HasDeskBoxWebView2Runtime then
  begin
    Log('DeskBox WebView2 runtime is already installed.');
    Exit;
  end;
  ExtractTemporaryFile('DeskBox.WebView2RuntimeSetup.exe');
  if not Exec(ExpandConstant('{tmp}\DeskBox.WebView2RuntimeSetup.exe'), '/silent /install', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := ExpandConstant('{cm:DependencyInstallFailedSummary}');
    Exit;
  end;
  Log('DeskBox bundled WebView2 offline installer returned ' + IntToStr(ResultCode));
  if ResultCode = 3010 then
    NeedsRestart := True;
  if not HasDeskBoxWebView2Runtime then
    Result := ExpandConstant('{cm:DependencyVerificationFailed}');
end;
#endif
