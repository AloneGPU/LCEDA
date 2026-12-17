{ Read-only Altium DelphiScript template. Prepare with altium_connect.ps1.
  It writes only its own handshake report; no design object is changed.
  Official references are in references/altium.md. Runtime not yet verified. }

Function TextToUtf16Hex(Value : WideString) : String;
Var
    Index : Integer;
Begin
    Result := '';
    For Index := 1 To Length(Value) Do
        Result := Result + IntToHex(Ord(Value[Index]), 4);
End;

Procedure RunPcbSkillProbe;
Var
    Report : TStringList;
    View : IServerDocumentView;
    Document : IServerDocument;
Begin
    Report := TStringList.Create;
    Try
        Report.Add('schema=pcb-skill-altium-probe-v1');
        Report.Add('probe_id=__PROBE_ID__');
        Report.Add('design_write_requested=false');
        If Client = Nil Then
            Report.Add('status=client_unavailable')
        Else
        Begin
            View := Client.GetCurrentView;
            If View = Nil Then
                Report.Add('status=client_available_no_view')
            Else
            Begin
                Document := View.GetOwnerDocument;
                If Document = Nil Then
                    Report.Add('status=client_available_no_document')
                Else
                Begin
                    Report.Add('status=document_observed');
                    Report.Add('document_path_utf16_hex=' + TextToUtf16Hex(Document.FileName));
                    Report.Add('document_kind_utf16_hex=' + TextToUtf16Hex(Document.Kind));
                End;
            End;
        End;
        Report.SaveToFile('__OUTPUT_FILE__');
    Finally
        Report.Free;
    End;
End;
