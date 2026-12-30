Attribute VB_Name = "SolidWorksStepLink"
Option Explicit

Public Sub main()
    On Error GoTo Failed
    Dim app As SldWorks.SldWorks
    Dim doc As SldWorks.ModelDoc2
    Dim target As String
    Dim errors As Long, warnings As Long
    Set app = Application.SldWorks
    Set doc = app.ActiveDoc
    If doc Is Nothing Then Exit Sub
    If doc.GetType <> 1 And doc.GetType <> 2 Then
        MsgBox "Open a part or assembly first."
        Exit Sub
    End If
    target = Trim$(InputBox("Absolute STEP output path", "LCEDA STEP Link", Environ$("USERPROFILE") & "\SolidWorksLink.step"))
    If Len(target) = 0 Then Exit Sub
    If Mid$(target, 2, 2) <> ":\" Or LCase$(Right$(target, 5)) <> ".step" Then
        MsgBox "Choose an absolute local .step path."
        Exit Sub
    End If
    If Len(Dir$(target)) > 0 Then
        If MsgBox("Replace existing STEP? " & target, vbYesNo) <> vbYes Then Exit Sub
    End If
    doc.ClearSelection2 True
    If Not doc.Extension.SaveAs3(target, 0, 1, Nothing, Nothing, errors, warnings) Then
        MsgBox "STEP export failed. Error " & errors
        Exit Sub
    End If
    MsgBox "Link or reload this STEP in the workbench: " & target & vbCrLf & "Warnings: " & warnings
    Exit Sub
Failed:
    MsgBox Err.Description
End Sub
