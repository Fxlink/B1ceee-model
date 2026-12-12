Option Explicit
' ???????? PostgreSQL????? cmd ???? postgres ?????
' ??: wscript //nologo pg_hidden.vbs "<pg_ctl.exe>" "<PGDATA>" "<??>" "<??>"
Dim sh, pgctl, data, port, logf, cmd
If WScript.Arguments.Count < 4 Then WScript.Quit 1
Set sh = CreateObject("WScript.Shell")
pgctl = WScript.Arguments(0)
data = WScript.Arguments(1)
port = WScript.Arguments(2)
logf = WScript.Arguments(3)
cmd = """" & pgctl & """ -D """ & data & """ -l """ & logf & """ -o ""-p " & port & """ -w -t 60 start"
' 0 = ????, False = ???
sh.Run cmd, 0, False
