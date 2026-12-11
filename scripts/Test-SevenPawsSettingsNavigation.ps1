$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type @'
using System;using System.Text;using System.Runtime.InteropServices;
public static class CatNavigation {
 public delegate bool EnumProc(IntPtr h,IntPtr p);
 [DllImport("user32.dll")]static extern bool EnumWindows(EnumProc fn,IntPtr p);
 [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder text,int n);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetClassName(IntPtr h,StringBuilder text,int n);
 [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")]public static extern bool GetCursorPos(out POINT p);
 [DllImport("user32.dll")]static extern IntPtr SendMessage(IntPtr h,uint message,IntPtr w,IntPtr l);
 [DllImport("user32.dll")]static extern bool PostMessage(IntPtr h,uint message,IntPtr w,IntPtr l);
 [DllImport("user32.dll")]static extern int GetMenuItemCount(IntPtr menu);
 [DllImport("user32.dll")]static extern bool GetMenuItemRect(IntPtr window,IntPtr menu,uint item,out RECT rect);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetMenuString(IntPtr menu,uint item,StringBuilder text,int n,uint flags);
 [DllImport("user32.dll")]static extern void keybd_event(byte key,byte scan,uint flags,UIntPtr extra);
 [DllImport("user32.dll")]static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extra);
 public struct RECT{public int Left,Top,Right,Bottom;}
 public struct POINT{public int X,Y;}
 public static IntPtr Find(uint target,string title){IntPtr found=IntPtr.Zero;EnumWindows((h,p)=>{uint id;GetWindowThreadProcessId(h,out id);var text=new StringBuilder(128);GetWindowText(h,text,128);if(id==target&&text.ToString()==title)found=h;return true;},IntPtr.Zero);return found;}
 public static IntPtr FindMenu(uint target){
  IntPtr found=IntPtr.Zero;
  EnumWindows((h,p)=>{
   uint id;GetWindowThreadProcessId(h,out id);
   if(id!=target||!IsWindowVisible(h))return true;
   var name=new StringBuilder(32);GetClassName(h,name,name.Capacity);
   if(name.ToString()!="#32768")return true;
   found=h;return false;
  },IntPtr.Zero);
  return found;
 }
 public static string[] MenuLabels(IntPtr popup){
  IntPtr menu=SendMessage(popup,0x01e1,IntPtr.Zero,IntPtr.Zero);
  int count=GetMenuItemCount(menu);
  var labels=new string[Math.Max(count,0)];
  for(uint i=0;i<labels.Length;i++){
   var text=new StringBuilder(128);GetMenuString(menu,i,text,text.Capacity,0x400);
   labels[i]=text.ToString();
  }
  return labels;
 }
 public static void Key(byte key){keybd_event(key,0,0,UIntPtr.Zero);keybd_event(key,0,2,UIntPtr.Zero);}
 public static void Close(IntPtr hwnd){PostMessage(hwnd,0x0010,IntPtr.Zero,IntPtr.Zero);}
 public static void ClickMenuItem(IntPtr popup,uint index){
  IntPtr menu=SendMessage(popup,0x01e1,IntPtr.Zero,IntPtr.Zero);
  RECT rect;
  if(!GetMenuItemRect(IntPtr.Zero,menu,index,out rect))throw new InvalidOperationException("Could not locate menu item "+index);
  SetCursorPos((rect.Left+rect.Right)/2,(rect.Top+rect.Bottom)/2);
  System.Threading.Thread.Sleep(150);
  mouse_event(2,0,0,0,UIntPtr.Zero);
  System.Threading.Thread.Sleep(50);
  mouse_event(4,0,0,0,UIntPtr.Zero);
 }
 public static void RightClick(IntPtr hwnd){
  RECT rect;GetWindowRect(hwnd,out rect);
  SetForegroundWindow(hwnd);
  foreach(double y in new[]{0.5,0.42,0.58,0.65,0.35,0.75}){
   foreach(double x in new[]{0.5,0.4,0.6,0.3,0.7}){
    var point=new POINT{X=rect.Left+(int)((rect.Right-rect.Left)*x),Y=rect.Top+(int)((rect.Bottom-rect.Top)*y)};
    SetCursorPos(point.X,point.Y);
    System.Threading.Thread.Sleep(160);
    if(GetAncestor(WindowFromPoint(point),2)!=hwnd)continue;
    mouse_event(8,0,0,0,UIntPtr.Zero);
    System.Threading.Thread.Sleep(50);
    mouse_event(16,0,0,0,UIntPtr.Zero);
    return;
   }
  }
  throw new InvalidOperationException("No clickable point found in the cat window.");
 }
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
function Open-CatMenu {
 $menu=[IntPtr]::Zero
 for($attempt=0;$attempt -lt 2 -and $menu -eq [IntPtr]::Zero;$attempt++){
  [CatNavigation]::RightClick($main)
  for($i=0;$i -lt 15 -and $menu -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 100;$menu=[CatNavigation]::FindMenu($runtime.Id)}
 }
 return $menu
}
try{
 [CatNavigation]::Key(0x1B)
 $runtime=[Diagnostics.Process]::Start($info)
 $main=[IntPtr]::Zero
 for($i=0;$i -lt 40 -and $main -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 200;$main=[CatNavigation]::Find($runtime.Id,'喵咪')}
 Check ($main -ne [IntPtr]::Zero) 'Cat window starts in isolated local account'
 Start-Sleep -Milliseconds 1800
 $menu=Open-CatMenu
 Check ($menu -ne [IntPtr]::Zero) 'Right click opens the native cat menu'
 $labels=[CatNavigation]::MenuLabels($menu)
 Check (($labels -join '|') -ceq 'BOX控制面板|喝水|猫咪外观') "Menu order matches requested labels ($($labels -join ', '))"
 $boxRequest=Join-Path $fixture open-box-settings.request
 Check (!(Test-Path $boxRequest)) 'Opening the menu does not request the Box panel'
 [CatNavigation]::ClickMenuItem($menu,0)
 for($i=0;$i -lt 30 -and !(Test-Path $boxRequest);$i++){Start-Sleep -Milliseconds 100}
 Check (Test-Path $boxRequest) 'First item requests the Box cat settings page'
 Check ([CatNavigation]::Find($runtime.Id,'猫咪外观设置') -eq [IntPtr]::Zero) 'First item opens only the Box panel'

 $menu=Open-CatMenu
 Check ($menu -ne [IntPtr]::Zero) 'Menu reopens for the water action'
 [CatNavigation]::ClickMenuItem($menu,1)
 $water=[IntPtr]::Zero
 for($i=0;$i -lt 40 -and $water -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 150;$water=[CatNavigation]::Find($runtime.Id,'喵咪 · 喝水提醒')}
 Check ($water -ne [IntPtr]::Zero) 'Second item opens the water reminder window'
 [CatNavigation]::Close($water)
 for($i=0;$i -lt 20 -and [CatNavigation]::Find($runtime.Id,'喵咪 · 喝水提醒') -ne [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 100}

 $menu=Open-CatMenu
 Check ($menu -ne [IntPtr]::Zero) 'Menu reopens for appearance'
 [CatNavigation]::ClickMenuItem($menu,2)
 $request=Join-Path $fixture open-appearance-settings.request
 $editor=[IntPtr]::Zero
 for($i=0;$i -lt 40 -and $editor -eq [IntPtr]::Zero;$i++){Start-Sleep -Milliseconds 150;$editor=[CatNavigation]::Find($runtime.Id,'猫咪外观设置')}
 Check ($editor -ne [IntPtr]::Zero) 'Third item opens the existing appearance editor'
 Start-Sleep -Milliseconds 3500
 $element=[Windows.Automation.AutomationElement]::FromHandle($editor)
 $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,'毛色花纹')
 $names=@($element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)|ForEach-Object {$_.Current.Name});$names|Set-Content -LiteralPath (Join-Path $repo '.ui-tmp/cat-navigation-editor-controls.txt') -Encoding utf8
 Check ($null -ne $element.FindFirst([Windows.Automation.TreeScope]::Descendants,$condition)) 'Appearance editor contains original coat and pattern controls'
 [IO.File]::WriteAllText($request,[DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString());Start-Sleep -Milliseconds 700
 Check (!(Test-Path $request)) 'Box appearance request is consumed once'
 Check ([CatNavigation]::Find($runtime.Id,'猫咪外观设置') -eq $editor) 'Repeated appearance requests reuse the editor and retain its draft'
 @{checks=@($checks);fixture=$fixture}|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $repo '.ui-tmp/cat-settings-navigation-native.json') -Encoding utf8
}finally{
 [void][CatNavigation]::SetCursorPos($cursor.X,$cursor.Y)
 if($runtime -and !$runtime.HasExited){Stop-Process -Id $runtime.Id -Force}
}
