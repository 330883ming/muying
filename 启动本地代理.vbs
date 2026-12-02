' Silent launcher for the local service (no console window).
' ASCII only on purpose: avoids code-page issues on Chinese Windows.
Dim sh, fso, base, nodeExe, cmd, running, exePath
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = base

' Skip when 8787 is already listening.
running = sh.Run("cmd /c netstat -ano -p tcp | findstr /R /C:"":8787 .*LISTENING"" >nul 2>&1", 0, True)
If running = 0 Then WScript.Quit 0

exePath = "E:\node\node.exe"
If fso.FileExists(exePath) Then
  nodeExe = """" & exePath & """"
Else
  nodeExe = "node"
End If

cmd = "cmd /c " & nodeExe & " proxy.js >> """ & base & "\proxy.log"" 2>&1"
sh.Run cmd, 0, False
