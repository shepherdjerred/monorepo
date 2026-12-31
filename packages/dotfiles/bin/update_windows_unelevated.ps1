# Runs one command outside an Administrator token.
# Winget returns 0x8A15007D for user-scope packages when the caller is elevated.
# The UAC linked token cannot be duplicated (DuplicateTokenEx access denied), so
# this copies the token from explorer.exe in the same session. That process is
# the interactive desktop and is not elevated.
param(
    [string] $PayloadPath,
    [switch] $Child,
    [switch] $CompileOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Test-Elevated {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Invoke-Payload {
    $payload = Get-Content -LiteralPath $PayloadPath -Raw | ConvertFrom-Json
    $argList = @($payload.args)
    & $payload.executable @argList 1> $payload.stdoutPath 2> $payload.stderrPath
    $code = $LASTEXITCODE
    if ($null -eq $code) {
        $code = 0
    }
    exit $code
}

if (-not $CompileOnly -and ($Child -or -not (Test-Elevated))) {
    if ([string]::IsNullOrWhiteSpace($PayloadPath)) {
        throw "PayloadPath is required"
    }
    Invoke-Payload
}

$source = @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class DotfilesUnelevatedProcess {
    const uint PROCESS_QUERY_INFORMATION = 0x0400;
    const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    const uint TOKEN_QUERY = 0x0008;
    const uint TOKEN_DUPLICATE = 0x0002;
    const uint TOKEN_ASSIGN_PRIMARY = 0x0001;
    const uint TOKEN_ADJUST_DEFAULT = 0x0080;
    const uint TOKEN_ADJUST_SESSIONID = 0x0100;
    const uint TOKEN_ADJUST_PRIVILEGES = 0x0020;
    const uint SE_PRIVILEGE_ENABLED = 0x00000002;
    const int TokenIntegrityLevel = 25;
    const int SecurityImpersonation = 2;
    const int TokenPrimary = 1;
    const int LOGON_WITH_PROFILE = 1;
    const uint CREATE_NO_WINDOW = 0x08000000;
    const uint INFINITE = 0xFFFFFFFF;
    const uint SECURITY_MANDATORY_HIGH_RID = 0x3000;

    [StructLayout(LayoutKind.Sequential)]
    struct LUID {
        public uint LowPart;
        public int HighPart;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct LUID_AND_ATTRIBUTES {
        public LUID Luid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_PRIVILEGES {
        public uint PrivilegeCount;
        public LUID_AND_ATTRIBUTES Privileges;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct SID_AND_ATTRIBUTES {
        public IntPtr Sid;
        public uint Attributes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TOKEN_MANDATORY_LABEL {
        public SID_AND_ATTRIBUTES Label;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, int processId);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool OpenProcessToken(IntPtr processHandle, uint desiredAccess, out IntPtr tokenHandle);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool LookupPrivilegeValue(string systemName, string name, out LUID luid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool AdjustTokenPrivileges(IntPtr tokenHandle, bool disableAllPrivileges, ref TOKEN_PRIVILEGES newState, int bufferLength, IntPtr previousState, IntPtr returnLength);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool GetTokenInformation(IntPtr tokenHandle, int tokenInformationClass, IntPtr tokenInformation, int tokenInformationLength, out int returnLength);

    [DllImport("advapi32.dll")]
    static extern IntPtr GetSidSubAuthority(IntPtr sid, uint subAuthority);

    [DllImport("advapi32.dll")]
    static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

    [DllImport("advapi32.dll", SetLastError = true)]
    static extern bool DuplicateTokenEx(IntPtr existingToken, uint desiredAccess, IntPtr tokenAttributes, int impersonationLevel, int tokenType, out IntPtr newToken);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessWithTokenW(IntPtr token, int logonFlags, string applicationName, string commandLine, uint creationFlags, IntPtr environment, string currentDirectory, ref STARTUPINFO startupInfo, out PROCESS_INFORMATION processInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);

    static void Require(bool ok, string action) {
        if (!ok) {
            int error = Marshal.GetLastWin32Error();
            throw new Win32Exception(error, action + " failed (" + error.ToString() + ")");
        }
    }

    static void EnablePrivilege(IntPtr token, string privilege) {
        LUID luid;
        Require(LookupPrivilegeValue(null, privilege, out luid), "LookupPrivilegeValue " + privilege);
        TOKEN_PRIVILEGES privileges = new TOKEN_PRIVILEGES();
        privileges.PrivilegeCount = 1;
        privileges.Privileges.Luid = luid;
        privileges.Privileges.Attributes = SE_PRIVILEGE_ENABLED;
        Require(AdjustTokenPrivileges(token, false, ref privileges, 0, IntPtr.Zero, IntPtr.Zero), "AdjustTokenPrivileges " + privilege);
        int error = Marshal.GetLastWin32Error();
        if (error != 0) {
            throw new Win32Exception(error, "AdjustTokenPrivileges " + privilege + " failed (" + error.ToString() + ")");
        }
    }

    static uint IntegrityRid(IntPtr token) {
        int needed;
        GetTokenInformation(token, TokenIntegrityLevel, IntPtr.Zero, 0, out needed);
        IntPtr buffer = Marshal.AllocHGlobal(needed);
        try {
            int returned;
            Require(GetTokenInformation(token, TokenIntegrityLevel, buffer, needed, out returned), "GetTokenInformation TokenIntegrityLevel");
            TOKEN_MANDATORY_LABEL label = (TOKEN_MANDATORY_LABEL)Marshal.PtrToStructure(buffer, typeof(TOKEN_MANDATORY_LABEL));
            IntPtr countPtr = GetSidSubAuthorityCount(label.Label.Sid);
            uint count = (uint)Marshal.ReadByte(countPtr);
            IntPtr ridPtr = GetSidSubAuthority(label.Label.Sid, count - 1);
            return (uint)Marshal.ReadInt32(ridPtr);
        } finally {
            Marshal.FreeHGlobal(buffer);
        }
    }

    public static int Run(string commandLine, string workingDirectory, int sourcePid) {
        IntPtr current = IntPtr.Zero;
        IntPtr sourceProcess = IntPtr.Zero;
        IntPtr sourceToken = IntPtr.Zero;
        IntPtr primary = IntPtr.Zero;
        try {
            Require(OpenProcessToken(GetCurrentProcess(), TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY, out current), "OpenProcessToken");
            EnablePrivilege(current, "SeImpersonatePrivilege");
            sourceProcess = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, sourcePid);
            if (sourceProcess == IntPtr.Zero) {
                sourceProcess = OpenProcess(PROCESS_QUERY_INFORMATION, false, sourcePid);
            }
            Require(sourceProcess != IntPtr.Zero, "OpenProcess");
            if (!OpenProcessToken(sourceProcess, TOKEN_DUPLICATE | TOKEN_QUERY, out sourceToken)) {
                CloseHandle(sourceProcess);
                sourceProcess = OpenProcess(PROCESS_QUERY_INFORMATION, false, sourcePid);
                Require(sourceProcess != IntPtr.Zero, "OpenProcess");
                Require(OpenProcessToken(sourceProcess, TOKEN_DUPLICATE | TOKEN_QUERY, out sourceToken), "OpenProcessToken source");
            }
            uint integrity = IntegrityRid(sourceToken);
            if (integrity >= SECURITY_MANDATORY_HIGH_RID) {
                throw new Win32Exception(5, "Source process is elevated (integrity " + integrity.ToString() + ")");
            }
            uint access = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT | TOKEN_ADJUST_SESSIONID;
            Require(DuplicateTokenEx(sourceToken, access, IntPtr.Zero, SecurityImpersonation, TokenPrimary, out primary), "DuplicateTokenEx");
            STARTUPINFO startup = new STARTUPINFO();
            startup.cb = Marshal.SizeOf(typeof(STARTUPINFO));
            PROCESS_INFORMATION process;
            bool created = CreateProcessWithTokenW(primary, LOGON_WITH_PROFILE, null, commandLine, CREATE_NO_WINDOW, IntPtr.Zero, workingDirectory, ref startup, out process);
            if (!created) {
                created = CreateProcessWithTokenW(primary, 0, null, commandLine, CREATE_NO_WINDOW, IntPtr.Zero, workingDirectory, ref startup, out process);
            }
            Require(created, "CreateProcessWithTokenW");
            WaitForSingleObject(process.hProcess, INFINITE);
            uint code;
            Require(GetExitCodeProcess(process.hProcess, out code), "GetExitCodeProcess");
            CloseHandle(process.hThread);
            CloseHandle(process.hProcess);
            return unchecked((int)code);
        } finally {
            if (primary != IntPtr.Zero) CloseHandle(primary);
            if (sourceToken != IntPtr.Zero) CloseHandle(sourceToken);
            if (sourceProcess != IntPtr.Zero) CloseHandle(sourceProcess);
            if (current != IntPtr.Zero) CloseHandle(current);
        }
    }
}
'@

if (-not ("DotfilesUnelevatedProcess" -as [type])) {
    Add-Type -TypeDefinition $source
}

if ($CompileOnly) {
    exit 0
}

$sessionId = (Get-Process -Id $PID).SessionId
$explorer = Get-Process -Name explorer -ErrorAction SilentlyContinue |
    Where-Object { $_.SessionId -eq $sessionId } |
    Select-Object -First 1
if ($null -eq $explorer) {
    throw "explorer.exe is not running in session $sessionId, so user-scope winget upgrades cannot leave the Administrator token."
}

$powershell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$quotedScript = '"' + $PSCommandPath + '"'
$quotedPayload = '"' + $PayloadPath + '"'
$commandLine = '"' + $powershell + '" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ' + $quotedScript + ' -PayloadPath ' + $quotedPayload + ' -Child'
$code = [DotfilesUnelevatedProcess]::Run($commandLine, $env:USERPROFILE, $explorer.Id)
$payload = Get-Content -LiteralPath $PayloadPath -Raw | ConvertFrom-Json
if (Test-Path -LiteralPath $payload.stdoutPath) {
    [Console]::Out.Write((Get-Content -LiteralPath $payload.stdoutPath -Raw))
}
if (Test-Path -LiteralPath $payload.stderrPath) {
    [Console]::Error.Write((Get-Content -LiteralPath $payload.stderrPath -Raw))
}
exit $code
