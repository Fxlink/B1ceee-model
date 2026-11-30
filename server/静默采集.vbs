' ============================================================
' 静默启动实盘采集器（无 cmd.exe、无黑色控制台窗口）
' 由 server/install_autostart.py 注册成计划任务使用。
' 单实例由 live_record.js 自己保证，重复运行不会起第二个。
' ============================================================
Option Explicit

Dim fso, sh, folder, script, node, cands, c, cmd, paths, parts, p, probe

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

folder = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(folder, "live_record.js")
If Not fso.FileExists(script) Then WScript.Quit 1

node = ""
cands = Array( _
    "D:\Tools\nodejs\node.exe", _
    "%ProgramFiles%\nodejs\node.exe", _
    "%ProgramFiles(x86)%\nodejs\node.exe", _
    "%LocalAppData%\Programs\nodejs\node.exe", _
    "%AppData%\nvm\current\node.exe", _
    "%LocalAppData%\nvs\node.exe" )

For Each c In cands
    c = sh.ExpandEnvironmentStrings(c)
    If node = "" Then
        If fso.FileExists(c) Then node = c
    End If
Next

If node = "" Then
    ' 再找 PATH 里的 node（直接遍历目录，不调用 cmd /c where）
    paths = sh.ExpandEnvironmentStrings("%PATH%")
    parts = Split(paths, ";")
    For Each p In parts
        If node = "" Then
            probe = fso.BuildPath(Trim(p), "node.exe")
            If fso.FileExists(probe) Then node = probe
        End If
    Next
End If

If node = "" Then WScript.Quit 2

sh.CurrentDirectory = folder
cmd = """" & node & """ """ & script & """"
' 0 = 隐藏窗口，False = 不等待返回
sh.Run cmd, 0, False
