Set oWS = WScript.CreateObject(\" "WScript.Shell\)  
sLinkFile = \C:\Users\Atina\Desktop\Voice" Dictation App\Voice "Dictation.lnk\  
Set oLink = oWS.CreateShortcut(sLinkFile)  
oLink.TargetPath = \D:\VoiceDictation-App\win-unpacked\voice-dictation.exe\  
oLink.WorkingDirectory = \D:\VoiceDictation-App\win-unpacked\  
oLink.IconLocation = \D:\claude\voice-dictation\desktop\icon.ico" "0\  
oLink.Save  
