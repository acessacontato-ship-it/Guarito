# Abre o Guarito de verdade no Windows do GitHub e guarda capturas da janela (roda só fora da main).
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System; using System.Runtime.InteropServices; using System.Text;
public class W {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f,int x,int y,uint d,IntPtr e);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out R r);
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out R r);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr h,int i);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int c);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern int GetWindowThreadProcessId(IntPtr h,out int p);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
  public delegate bool F(IntPtr h,IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(F f,IntPtr l);
  public struct R { public int L,T,Rt,B; }
  public static IntPtr Achar(int pid){ IntPtr m=IntPtr.Zero; int a=0; EnumWindows((h,l)=>{int p;GetWindowThreadProcessId(h,out p);var s=new StringBuilder(99);GetWindowText(h,s,99);R r;GetWindowRect(h,out r);int k=(r.Rt-r.L)*(r.B-r.T);if(p==pid&&IsWindowVisible(h)&&s.ToString()=="Guarito"&&k>a){a=k;m=h;}return true;},IntPtr.Zero); return m; }
}
"@
[W]::SetProcessDPIAware() | Out-Null
$saida = New-Item -ItemType Directory -Force capturas
function Foto($n) { $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0,0,0,0,$i.Size); $i.Save("$saida/$n.png")
  # a captura também vai no log, em base64, para dar para ver sem baixar o artefato
  $m=New-Object IO.MemoryStream; $i.Save($m,[Drawing.Imaging.ImageFormat]::Jpeg); "FOTO $n " + [Convert]::ToBase64String($m.ToArray()); $g.Dispose(); $i.Dispose() }
function Ret { $r=New-Object W+R; [W]::GetWindowRect($h,[ref]$r)|Out-Null; $r }
function Diz($n) { $r=Ret; $c=New-Object W+R; [W]::GetClientRect($h,[ref]$c)|Out-Null; "{0}: {1},{2} {3}x{4} moldura={5} max={6} min={7} visivel={8}" -f $n,$r.L,$r.T,($r.Rt-$r.L),($r.B-$r.T),(($r.B-$r.T)-$c.B -gt 20),[W]::IsZoomed($h),[W]::IsIconic($h),[W]::IsWindowVisible($h) }
function Clica($x,$y) { [W]::SetCursorPos($x,$y)|Out-Null; Start-Sleep -m 150; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -m 60; [W]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep -m 1200 }
$p = Start-Process windows/src-tauri/target/release/Guarito.exe -PassThru
Start-Sleep 14
$h = [W]::Achar($p.Id); if ($h -eq [IntPtr]::Zero) { Foto erro; throw "a janela não abriu" }
[W]::SetForegroundWindow($h)|Out-Null; Start-Sleep 1
Diz "abriu"; Foto 1-abriu
# arrastar pela barra
$r=Ret; $x=$r.L+300; $y=$r.T+27; [W]::SetCursorPos($x,$y)|Out-Null; Start-Sleep -m 200; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -m 500
for($i=1;$i -le 10;$i++){ [W]::SetCursorPos($x-3*$i,$y+3*$i)|Out-Null; Start-Sleep -m 40 }
[W]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep 1; Diz "arrastou"; Foto 2-arrastou
$r=Ret; Clica ($r.Rt-80) ($r.T+27); Diz "maximizou"; Foto 3-maximizada
$r=Ret; Clica ($r.Rt-80) ($r.T+27); Diz "restaurou"
$r=Ret; Clica ($r.Rt-121) ($r.T+27); Diz "minimizou"; [W]::ShowWindow($h,9)|Out-Null; Start-Sleep 1; Diz "voltou"
# os dois modos: compacto, mudar de lugar, tela cheia e compacto de novo no mesmo lugar
$r=Ret; Clica ($r.Rt-180) ($r.T+27); Diz "compacto"; Foto 3b-compacto
$r=Ret; $x=$r.L+90; $y=$r.T+27; [W]::SetCursorPos($x,$y)|Out-Null; Start-Sleep -m 200; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -m 500
for($i=1;$i -le 10;$i++){ [W]::SetCursorPos($x-8*$i,$y+1*$i)|Out-Null; Start-Sleep -m 40 }
[W]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep 1; Diz "compacto arrastado"
$r=Ret; Clica ($r.Rt-180) ($r.T+27); Diz "tela cheia"; Foto 3c-tela-cheia
$r=Ret; Clica ($r.Rt-180) ($r.T+27); Diz "compacto de novo"
# puxar a beirada para mudar o tamanho
$r=Ret; [W]::SetCursorPos($r.Rt-6,$r.T+400)|Out-Null; Start-Sleep -m 200; [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); Start-Sleep -m 300
for($i=1;$i -le 10;$i++){ [W]::SetCursorPos($r.Rt-6-20*$i,$r.T+400)|Out-Null; Start-Sleep -m 40 }
[W]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep 1; Diz "estreitou"; Foto 4-estreita
$r=Ret; Clica ($r.Rt-39) ($r.T+27); Diz "fechou"
Stop-Process -Id $p.Id -Force; Start-Sleep 2
# segunda abertura: confere o ícone na barra de tarefas
$p = Start-Process windows/src-tauri/target/release/Guarito.exe -PassThru
Start-Sleep 10; $h = [W]::Achar($p.Id); Diz "segunda vez"; Foto 4b-segunda-vez
Stop-Process -Id $p.Id -Force; Start-Sleep 2
# sem a página: o Windows devolve a moldura
Add-Content "$env:SystemRoot\System32\drivers\etc\hosts" "`n127.0.0.1 acessacontato-ship-it.github.io"
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\br.guara.guarito" -ErrorAction SilentlyContinue
$p = Start-Process windows/src-tauri/target/release/Guarito.exe -PassThru
Start-Sleep 14
$h = [W]::Achar($p.Id); Diz "sem internet"; Foto 5-sem-internet
Stop-Process -Id $p.Id -Force
