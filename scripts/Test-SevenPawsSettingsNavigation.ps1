$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class CatNavigation {
 public delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc fn,IntPtr p);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder text,int n);
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")]public static extern bool GetCursorPos(out POINT p);
 [DllImport("user32.dll")]static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 public struct RECT{public int Left,Top,Right,Bottom;}
 public struct POINT{public int X,Y;}
 public static IntPtr Find(uint target,string title){IntPtr found=IntPtr.Zero;EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);var text=new StringBuilder(128);GetWindowText(h,text,128);if(id==target&&text.ToString()==title)found=h;return true;},IntPtr.Zero);return found;}
 public static void RightClick(IntPtr hwnd){RECT r;GetWindowRect(hwnd,out r);SetForegroundWindow(hwnd);SetCursorPos(r.Left+(r.Right-r.Left)/2,r.Top+(r.Bottom-r.Top)/2);System.Threading.Thread.Sleep(400);mouse_event(8,0,0,0,UIntPtr.Zero);System.Threading.Thread.Sleep(50);mouse_event(16,0,0,0,UIntPtr.Zero);}
}
'@
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$fixture=Join-Path $repo ('.ui-tmp/cat-settings-navigation-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture|Out-Null
[IO.File]::WriteAllText((Join-Path $fixture settings.json),'{"x":300,"y":250,"scale":0.6,"alwaysOnTop":true,"showTrayIcon":false,"mcpEnabled":false,"purrPet":false}')
$info=[Diagnostics.ProcessStartInfo]::new((Join-Path $repo 'src/DeskBox/Assets/SevenPaws/native/喵咪.exe'))
$info.UseShellExecute=$false;$info.CreateNoWindow=$true;$info.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
$info.Environment['DESKBOX_SEVENPAWS_HOME']=$fixture
$info.Environment['WEBVIEW2_USER_DATA_FOLDER']=Join-Path $fixture webview2
$cursor=[CatNavigation+POINT]::new();[void][CatNavigation]::GetCursorPos([ref]$cursor)
$runtime=$null;$checks=[Collections.Generic.List[string]]::new()
function Check([bool]$ok,[string]$name){if(!$ok){throw $name};$checks.Add($name);Write-Output "PASS $name"}
try{
 $runtime=[Diagnostics.Process]::Start($info)
 $main=[IntPtr]::Zero
 for($i=0;$i -lt 40 -and $main -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 200;$main=[CatNavigation]::Find($runtime.Id,'喵咪')}
 Check ($main -ne [IntPtr]::Zero) 'Cat window starts in isolated local account'
 Start-Sleep -Milliseconds 1800
 [CatNavigation]::RightClick($main)
 $boxRequest=Join-Path $fixture open-box-settings.request
 for($i=0;$i -lt 30 -and !(Test-Path $boxRequest);$i++){Start-Sleep -Milliseconds 100}
 Check (Test-Path $boxRequest) 'Right click requests the Box cat settings page'
 Check ([CatNavigation]::Find($runtime.Id,'猫咪外观设置') -eq [IntPtr]::Zero) 'Right click does not open the appearance editor'
 $request=Join-Path $fixture open-appearance-settings.request
 [IO.File]::WriteAllText($request,[DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString())
 $editor=[IntPtr]::Zero
 for($i=0;$i -lt 40 -and $editor -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 150;$editor=[CatNavigation]::Find($runtime.Id,'猫咪外观设置')}
 Check ($editor -ne [IntPtr]::Zero) 'Box appearance request opens the existing editor window'
 Check (!(Test-Path $request)) 'Appearance request is consumed once'
 Start-Sleep -Milliseconds 3500
 $element=[Windows.Automation.AutomationElement]::FromHandle($editor)
 $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'毛色花纹')
 $names=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)|ForEach-Object {$_.Current.Name});$names|Set-Content -LiteralPath (Join-Path $repo '.ui-tmp/cat-navigation-editor-controls.txt') -Encoding utf8
 Check ($null -ne $element.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)) 'Appearance editor contains original coat and pattern controls'
 [IO.File]::WriteAllText($request,[DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString());Start-Sleep -Milliseconds 700
 Check ([CatNavigation]::Find($runtime.Id,'猫咪外观设置') -eq $editor) 'Repeated appearance requests reuse the editor and retain its draft'
 @{checks=@($checks);fixture=$fixture}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $repo '.ui-tmp/cat-settings-navigation-native.json') -Encoding utf8
}finally{
 [void][CatNavigation]::SetCursorPos($cursor.X,$cursor.Y)
 if($runtime -and !$runtime.HasExited){Stop-Process -Id $runtime.Id -Force}
}
