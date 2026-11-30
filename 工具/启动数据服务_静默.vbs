' ============================================================
' Stock Workbench - silent data service autostart
' 无 cmd.exe、无黑色控制台窗口。
' 单实例由 tdx_bridge.py 自己保证：端口已占用时它安静退出，
' 所以这里不再用 netstat 探测，避免每次开机闪黑框。
' ============================================================
Option Explicit

Dim objFSO, objShell, strFolder, strScript, strPy, strCmd, strUp
Dim arrKnown, p, paths, parts, probe

Set objFSO = CreateObject("Scripting.FileSystemObject")
Set objShell = CreateObject("WScript.Shell")

strFolder = objFSO.GetParentFolderName(WScript.ScriptFullName)
strScript = objFSO.BuildPath(strFolder, "server\tdx_bridge.py")

' 本脚本放在 工具\ 子目录时，向上找一层工作台根目录
If Not objFSO.FileExists(strScript) Then
    strUp = objFSO.GetParentFolderName(strFolder)
    If objFSO.FileExists(objFSO.BuildPath(strUp, "server\tdx_bridge.py")) Then
        strFolder = strUp
        strScript = objFSO.BuildPath(strFolder, "server\tdx_bridge.py")
    End If
End If

If Not objFSO.FileExists(strScript) Then WScript.Quit 1

' 优先 pythonw.exe（控制台程序也不弹窗），其次 python.exe
strPy = ""
arrKnown = Array( _
    "%LocalAppData%\Programs\Python\Python313\pythonw.exe", _
    "%LocalAppData%\Programs\Python\Python312\pythonw.exe", _
    "%LocalAppData%\Programs\Python\Python311\pythonw.exe", _
    "%LocalAppData%\Programs\Python\Python310\pythonw.exe", _
    "%ProgramFiles%\Python313\pythonw.exe", _
    "%ProgramFiles%\Python312\pythonw.exe", _
    "%ProgramFiles%\Python311\pythonw.exe" )

For Each p In arrKnown
    If strPy = "" Then
        If objFSO.FileExists(objShell.ExpandEnvironmentStrings(p)) Then
            strPy = objShell.ExpandEnvironmentStrings(p)
        End If
    End If
Next

If strPy = "" Then
    paths = objShell.ExpandEnvironmentStrings("%PATH%")
    parts = Split(paths, ";")
    For Each p In parts
        If strPy = "" Then
            probe = objFSO.BuildPath(Trim(p), "pythonw.exe")
            If objFSO.FileExists(probe) Then strPy = probe
        End If
    Next
End If

If strPy = "" Then
    For Each p In parts
        If strPy = "" Then
            probe = objFSO.BuildPath(Trim(p), "python.exe")
            If objFSO.FileExists(probe) Then strPy = probe
        End If
    Next
End If

If strPy = "" Then WScript.Quit 2

objShell.CurrentDirectory = strFolder
strCmd = """" & strPy & """ """ & strScript & """"
objShell.Run strCmd, 0, False
