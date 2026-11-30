' ============================================================
' Stock Workbench - silent live collector autostart
' Location: <workbench>\启动实盘采集_静默.vbs
'
' Behavior: start server/live_record.js in the background, no window.
'           Single-instance is handled by the script itself,
'           so running this twice is harmless.
'
' This file may also be COPIED into the Windows Startup folder by
' 安装后台采集.bat. In that case its own folder no longer contains
' server\live_record.js, so it falls back to reading workbench_path.txt
' (written next to the copy) to find the real workbench folder.
' ============================================================
Option Explicit

Dim fso, sh, folder, script, node, cmd, probe, cands, c, pf, txt, upFolder, paths, parts, p

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")

folder = fso.GetParentFolderName(WScript.ScriptFullName)
script = fso.BuildPath(folder, "server\live_record.js")

' ---- 放在 工具\ 子目录时，向上找一层工作台根目录 ----
If Not fso.FileExists(script) Then
    upFolder = fso.GetParentFolderName(folder)
    If fso.FileExists(fso.BuildPath(upFolder, "server\live_record.js")) Then
        folder = upFolder
        script = fso.BuildPath(folder, "server\live_record.js")
    End If
End If

' ---- fallback: copied into Startup folder ----
If Not fso.FileExists(script) Then
    pf = fso.BuildPath(folder, "workbench_path.txt")
    If fso.FileExists(pf) Then
        txt = ReadFirstLine(pf)
        If Len(txt) > 0 Then
            Do While Right(txt, 1) = "\" Or Right(txt, 1) = "/"
                txt = Left(txt, Len(txt) - 1)
            Loop
            folder = txt
            script = fso.BuildPath(folder, "server\live_record.js")
        End If
    End If
End If

If Not fso.FileExists(script) Then WScript.Quit 1

' ---- locate node.exe（不调用 cmd /c，避免开机闪黑窗口）----
node = ""
cands = Array( _
    "D:\Tools\nodejs\node.exe", _
    "%ProgramFiles%\nodejs\node.exe", _
    "%ProgramFiles(x86)%\nodejs\node.exe", _
    "%LocalAppData%\Programs\nodejs\node.exe", _
    "%AppData%\nvm\current\node.exe", _
    "%LocalAppData%\nvs\node.exe" )
For Each c In cands
    If node = "" Then
        If fso.FileExists(sh.ExpandEnvironmentStrings(c)) Then
            node = sh.ExpandEnvironmentStrings(c)
        End If
    End If
Next

If node = "" Then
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
sh.Run cmd, 0, False

' ------------------------------------------------------------
Function ReadFirstLine(path)
    Dim ts
    ReadFirstLine = ""
    On Error Resume Next
    Set ts = fso.OpenTextFile(path, 1, False, 0)   ' 0 = system ANSI
    If Err.Number = 0 Then
        ReadFirstLine = Trim(ts.ReadLine)
        ts.Close
    End If
    Err.Clear
    On Error GoTo 0
End Function
