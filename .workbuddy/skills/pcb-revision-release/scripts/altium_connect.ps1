# Windows PowerShell 5.1+ / PowerShell 7. Read-only unless an action is explicit.
# This helper does not install software, execute arbitrary scripts, or edit designs.
[CmdletBinding()]
param(
    [string]$Action = 'Detect',
    [AllowEmptyString()][string]$ExePath,
    [AllowEmptyString()][string]$ProbeDirectory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$result = [ordered]@{
    schema = 'pcb-skill-altium-connect-v1'
    action = $Action
    status = 'not_started'
    platform = [Environment]::OSVersion.Platform.ToString()
    detected_executables = @()
    selected_executable = $null
    license = 'not_verified'
    connection = 'not_verified'
    design_modified = $false
    details = $null
}

function Finish([string]$Status, [int]$Code, $Details) {
    $result.status = $Status
    $result.details = $Details
    $result | ConvertTo-Json -Depth 8
    exit $Code
}

function Assert-LocalAbsolutePath([string]$Value, [string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Value)) { throw "$Name must not be empty." }
    if ($Value -notmatch '^[A-Za-z]:[\\/]' -or $Value -match '[<>|"*?\x00-\x1f]') {
        throw "$Name must be an absolute local Windows path without invalid characters."
    }
    if ($Value.Substring(2).Contains(':')) { throw "$Name must not contain an alternate data stream." }
}

function Describe-Executable([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    $item = Get-Item -LiteralPath $Path
    if ($item.Name -notin @('X2.exe', 'DXP.exe')) { return $null }
    $info = $item.VersionInfo
    if ($info.ProductName -notmatch 'Altium.*Designer') { return $null }
    return [pscustomobject]@{
        path = $item.FullName
        product = $info.ProductName
        product_version = $info.ProductVersion
        file_version = $info.FileVersion
        company = $info.CompanyName
    }
}

function Decode-Utf16Hex([string]$Value) {
    if ($Value.Length % 4 -ne 0 -or $Value -notmatch '^[0-9A-Fa-f]*$') {
        throw 'Malformed UTF-16 hexadecimal document metadata.'
    }
    $builder = New-Object System.Text.StringBuilder
    for ($index = 0; $index -lt $Value.Length; $index += 4) {
        [void]$builder.Append([char][Convert]::ToInt32($Value.Substring($index, 4), 16))
    }
    return $builder.ToString()
}

try {
    if ($Action -notin @('Detect', 'PrepareProbe', 'Launch', 'VerifyProbe')) {
        Finish 'invalid_input' 2 'Action must be Detect, PrepareProbe, Launch, or VerifyProbe.'
    }
    if ($PSBoundParameters.ContainsKey('ExePath')) { Assert-LocalAbsolutePath $ExePath 'ExePath' }
    if ($PSBoundParameters.ContainsKey('ProbeDirectory')) { Assert-LocalAbsolutePath $ProbeDirectory 'ProbeDirectory' }
    if ($Action -in @('PrepareProbe', 'VerifyProbe') -and -not $PSBoundParameters.ContainsKey('ProbeDirectory')) {
        Finish 'invalid_input' 2 'This action requires an explicit ProbeDirectory.'
    }
    if ($Action -eq 'Launch' -and -not $PSBoundParameters.ContainsKey('ExePath')) {
        Finish 'invalid_input' 2 'Launch requires an explicitly selected ExePath from Detect.'
    }
} catch { Finish 'invalid_input' 2 $_.Exception.Message }

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    Finish 'unsupported_platform' 3 'Altium Designer requires a supported Windows environment; macOS/Linux are not native AD hosts.'
}

try {
    # PrepareProbe creates a NEW isolated directory and does not start Altium.
    if ($Action -eq 'PrepareProbe') {
        if (Test-Path -LiteralPath $ProbeDirectory) {
            Finish 'output_already_exists' 2 'Choose a new probe directory; existing files will not be overwritten.'
        }
        $parent = Split-Path -Parent $ProbeDirectory
        if (-not (Test-Path -LiteralPath $parent -PathType Container)) {
            Finish 'invalid_input' 2 'The parent of ProbeDirectory must already exist.'
        }
        $templatePath = Join-Path $PSScriptRoot 'altium_probe.pas'
        if (-not (Test-Path -LiteralPath $templatePath -PathType Leaf)) {
            Finish 'missing_template' 4 $templatePath
        }
        $template = [IO.File]::ReadAllText($templatePath)
        foreach ($marker in @('__PROBE_ID__', '__OUTPUT_FILE__')) {
            if (-not $template.Contains($marker)) { throw "Template marker missing: $marker" }
        }
        $nonce = [Guid]::NewGuid().ToString('N')
        $reportPath = Join-Path $ProbeDirectory 'altium_probe_result.txt'
        $scriptPath = Join-Path $ProbeDirectory 'altium_probe.pas'
        # Escape the path as a Pascal string, never as a shell command.
        $source = $template.Replace('__PROBE_ID__', $nonce).Replace('__OUTPUT_FILE__', $reportPath.Replace("'", "''"))
        [void](New-Item -ItemType Directory -Path $ProbeDirectory)
        $utf8bom = New-Object System.Text.UTF8Encoding -ArgumentList $true
        [IO.File]::WriteAllText($scriptPath, $source, $utf8bom)
        $request = [ordered]@{
            schema = 'pcb-skill-altium-request-v1'
            probe_id = $nonce
            created_utc = [DateTime]::UtcNow.ToString('o')
            script_path = $scriptPath
            report_path = $reportPath
            script_sha256 = (Get-FileHash -LiteralPath $scriptPath -Algorithm SHA256).Hash
            procedure = 'RunPcbSkillProbe'
        }
        [IO.File]::WriteAllText((Join-Path $ProbeDirectory 'probe_request.json'), ($request | ConvertTo-Json), $utf8bom)
        Finish 'probe_prepared_not_executed' 0 ([ordered]@{
            request = $request
            next_step = 'Use Altium File > Run Script > Browse > From File; select this script and RunPcbSkillProbe. If the file filter requires a project, create an isolated Script Project in this directory and add this existing script. Then run VerifyProbe.'
        })
    }

    # VerifyProbe never trusts a process exit code as a completed handshake.
    if ($Action -eq 'VerifyProbe') {
        $requestPath = Join-Path $ProbeDirectory 'probe_request.json'
        $scriptPath = Join-Path $ProbeDirectory 'altium_probe.pas'
        $reportPath = Join-Path $ProbeDirectory 'altium_probe_result.txt'
        foreach ($path in @($requestPath, $scriptPath, $reportPath)) {
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { Finish 'probe_not_complete' 4 "Missing: $path" }
        }
        $request = Get-Content -LiteralPath $requestPath -Raw | ConvertFrom-Json
        if ($request.schema -ne 'pcb-skill-altium-request-v1' -or $request.probe_id -notmatch '^[0-9a-f]{32}$') {
            throw 'Invalid probe request schema or ID.'
        }
        if ((Get-FileHash -LiteralPath $scriptPath -Algorithm SHA256).Hash -ne $request.script_sha256) {
            throw 'Probe script changed after preparation. Prepare a new probe.'
        }
        if ((Get-Item -LiteralPath $reportPath).Length -gt 1048576) { throw 'Probe report exceeds the size limit.' }
        $fields = @{}
        foreach ($line in (Get-Content -LiteralPath $reportPath)) {
            if ([string]::IsNullOrWhiteSpace($line)) { continue }
            $pair = $line -split '=', 2
            if ($pair.Count -ne 2 -or $fields.ContainsKey($pair[0])) { throw 'Malformed or duplicate report field.' }
            $fields[$pair[0]] = $pair[1]
        }
        if ($fields['schema'] -ne 'pcb-skill-altium-probe-v1' -or $fields['probe_id'] -ne $request.probe_id -or $fields['design_write_requested'] -ne 'false') {
            throw 'Report does not match this read-only probe request.'
        }
        if ($fields['status'] -eq 'client_unavailable') { Finish 'client_unavailable' 4 $fields }
        if ($fields['status'] -notin @('client_available_no_view', 'client_available_no_document', 'document_observed')) {
            throw 'Unknown probe result status.'
        }
        $documentPath = $null
        $documentKind = $null
        if ($fields['status'] -eq 'document_observed') {
            if (-not $fields.ContainsKey('document_path_utf16_hex') -or -not $fields.ContainsKey('document_kind_utf16_hex')) {
                throw 'Document metadata is missing.'
            }
            $documentPath = Decode-Utf16Hex $fields['document_path_utf16_hex']
            $documentKind = Decode-Utf16Hex $fields['document_kind_utf16_hex']
        }
        $result.connection = 'readonly_script_handshake_observed'
        Finish 'readonly_handshake_observed' 0 ([ordered]@{
            probe_id = $request.probe_id
            probe_status = $fields['status']
            document_path = $documentPath
            document_kind = $documentKind
            scope = 'Read-only scripting handshake only. License, editing, saving, DRC and manufacturing exports remain unverified.'
        })
    }

    if ($PSBoundParameters.ContainsKey('ExePath')) {
        $selected = Describe-Executable $ExePath
        if ($null -eq $selected) { Finish 'executable_not_recognized' 4 'Path must point to an existing X2.exe/DXP.exe whose ProductName identifies Altium Designer.' }
        $result.detected_executables = @($selected)
        $result.selected_executable = $selected
    } else {
        $candidates = New-Object 'System.Collections.Generic.List[string]'
        foreach ($process in @(Get-Process -Name X2, DXP -ErrorAction SilentlyContinue)) {
            try { if ($process.Path) { $candidates.Add($process.Path) } } catch { }
        }
        foreach ($registryPath in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
            foreach ($entry in @(Get-ItemProperty -Path $registryPath -ErrorAction SilentlyContinue)) {
                if ($entry.PSObject.Properties['DisplayName'] -and $entry.DisplayName -match 'Altium.*Designer' -and $entry.PSObject.Properties['InstallLocation'] -and $entry.InstallLocation) {
                    $candidates.Add((Join-Path $entry.InstallLocation 'X2.exe'))
                    $candidates.Add((Join-Path $entry.InstallLocation 'DXP.exe'))
                }
            }
        }
        foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
            if ([string]::IsNullOrWhiteSpace($base)) { continue }
            $altiumRoot = Join-Path $base 'Altium'
            if (-not (Test-Path -LiteralPath $altiumRoot -PathType Container)) { continue }
            $candidates.Add((Join-Path $altiumRoot 'X2.exe'))
            foreach ($folder in @(Get-ChildItem -LiteralPath $altiumRoot -Directory -ErrorAction SilentlyContinue)) {
                $candidates.Add((Join-Path $folder.FullName 'X2.exe'))
                $candidates.Add((Join-Path $folder.FullName 'DXP.exe'))
            }
        }
        $detected = @()
        foreach ($candidate in @($candidates | Sort-Object -Unique)) {
            try { $item = Describe-Executable $candidate; if ($null -ne $item) { $detected += $item } } catch { }
        }
        $result.detected_executables = $detected
        if ($detected.Count -eq 0) { Finish 'not_detected' 4 'No recognized executable in bounded discovery locations. Supply the actual installation path; this does not prove Altium is absent.' }
        if ($detected.Count -eq 1) { $result.selected_executable = $detected[0] }
    }

    if ($Action -eq 'Launch') {
        $signature = Get-AuthenticodeSignature -LiteralPath $result.selected_executable.path
        if ($signature.Status -ne 'Valid' -or $null -eq $signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch 'Altium') {
            Finish 'publisher_not_verified' 4 'Launch was not attempted: verify the official executable and its signature. Detection remains available.'
        }
        $process = Start-Process -FilePath $result.selected_executable.path -PassThru
        Finish 'launch_requested_not_connected' 0 ([ordered]@{
            process_id = $process.Id
            next_step = 'Wait for the actual Altium UI and any account/license prompt, then perform the read-only probe. No script or design file was passed to the process.'
        })
    }
    Finish 'detected_not_connected' 0 'Executable metadata was read. No process was launched and no script, license, design or connection was verified.'
} catch { Finish 'operation_failed' 5 $_.Exception.Message }
