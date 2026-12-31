# Reads and sets Windows HDR per active display through the Windows 11 24H2
# DisplayConfig HDR API (DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO_2 and
# DISPLAYCONFIG_DEVICE_INFO_SET_HDR_STATE).
#
#   hdr.ps1                 # list displays and their HDR state as JSON
#   hdr.ps1 off             # turn HDR off on every display that has it on
#   hdr.ps1 on              # turn HDR on on every HDR-capable display
#
# Dot-source it to use Get-HdrDisplay and Set-HdrDisplay from another script.
param([ValidateSet('status', 'on', 'off')][string]$Action = 'status')

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not ('HdrNative' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class HdrNative {
    const uint QDC_ONLY_ACTIVE_PATHS = 2;
    const int GET_TARGET_NAME = 2;
    const int GET_ADVANCED_COLOR_INFO_2 = 15;
    const int SET_HDR_STATE = 16;

    [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint LowPart; public int HighPart; }

    [StructLayout(LayoutKind.Sequential)] struct PathSourceInfo { public LUID adapterId; public uint id; public uint modeInfoIdx; public uint statusFlags; }
    [StructLayout(LayoutKind.Sequential)] struct Rational { public uint Numerator; public uint Denominator; }
    [StructLayout(LayoutKind.Sequential)] struct PathTargetInfo {
        public LUID adapterId; public uint id; public uint modeInfoIdx; public uint outputTechnology; public uint rotation;
        public uint scaling; public Rational refreshRate; public uint scanLineOrdering; public int targetAvailable; public uint statusFlags;
    }
    [StructLayout(LayoutKind.Sequential)] struct PathInfo { public PathSourceInfo sourceInfo; public PathTargetInfo targetInfo; public uint flags; }
    [StructLayout(LayoutKind.Sequential)] struct ModeInfo {
        public uint infoType; public uint id; public LUID adapterId;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 48)] public byte[] modeInfo;
    }

    [StructLayout(LayoutKind.Sequential)] struct Header { public int type; public int size; public LUID adapterId; public uint id; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct TargetDeviceName {
        public Header header; public uint flags; public uint outputTechnology; public ushort edidManufactureId; public ushort edidProductCodeId;
        public uint connectorInstance;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string monitorFriendlyDeviceName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string monitorDevicePath;
    }
    [StructLayout(LayoutKind.Sequential)] struct AdvancedColorInfo2 {
        public Header header; public uint value; public uint colorEncoding; public uint bitsPerColorChannel; public uint activeColorMode;
    }
    [StructLayout(LayoutKind.Sequential)] struct SetHdrState { public Header header; public uint value; }

    [DllImport("user32.dll")] static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPaths, out uint numModes);
    [DllImport("user32.dll")] static extern int QueryDisplayConfig(uint flags, ref uint numPaths, [Out] PathInfo[] paths, ref uint numModes, [Out] ModeInfo[] modes, IntPtr topologyId);
    [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref TargetDeviceName info);
    [DllImport("user32.dll")] static extern int DisplayConfigGetDeviceInfo(ref AdvancedColorInfo2 info);
    [DllImport("user32.dll")] static extern int DisplayConfigSetDeviceInfo(ref SetHdrState info);

    public class Display {
        public string Name; public string DevicePath; public uint AdapterLow; public int AdapterHigh; public uint TargetId;
        public bool HdrSupported; public bool HdrEnabled; public uint ActiveColorMode;
    }

    static void Check(int rc, string what) {
        if (rc != 0) throw new System.ComponentModel.Win32Exception(rc, what + " failed with Win32 error " + rc);
    }

    public static List<Display> Query() {
        uint numPaths, numModes;
        PathInfo[] paths; ModeInfo[] modes;
        int rc;
        do {
            Check(GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, out numPaths, out numModes), "GetDisplayConfigBufferSizes");
            paths = new PathInfo[numPaths]; modes = new ModeInfo[numModes];
            rc = QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS, ref numPaths, paths, ref numModes, modes, IntPtr.Zero);
        } while (rc == 122); // ERROR_INSUFFICIENT_BUFFER: topology changed between calls
        Check(rc, "QueryDisplayConfig");

        var result = new List<Display>();
        for (int i = 0; i < numPaths; i++) {
            var t = paths[i].targetInfo;
            var name = new TargetDeviceName();
            name.header.type = GET_TARGET_NAME; name.header.size = Marshal.SizeOf(typeof(TargetDeviceName));
            name.header.adapterId = t.adapterId; name.header.id = t.id;
            Check(DisplayConfigGetDeviceInfo(ref name), "DisplayConfigGetDeviceInfo(target name)");

            var color = new AdvancedColorInfo2();
            color.header.type = GET_ADVANCED_COLOR_INFO_2; color.header.size = Marshal.SizeOf(typeof(AdvancedColorInfo2));
            color.header.adapterId = t.adapterId; color.header.id = t.id;
            Check(DisplayConfigGetDeviceInfo(ref color), "DisplayConfigGetDeviceInfo(advanced color 2)");

            result.Add(new Display {
                Name = name.monitorFriendlyDeviceName, DevicePath = name.monitorDevicePath,
                AdapterLow = t.adapterId.LowPart, AdapterHigh = t.adapterId.HighPart, TargetId = t.id,
                HdrSupported = (color.value & (1u << 4)) != 0,
                HdrEnabled = (color.value & (1u << 5)) != 0,
                ActiveColorMode = color.activeColorMode,
            });
        }
        return result;
    }

    public static void SetHdr(Display d, bool enable) {
        var s = new SetHdrState();
        s.header.type = SET_HDR_STATE; s.header.size = Marshal.SizeOf(typeof(SetHdrState));
        s.header.adapterId = new LUID { LowPart = d.AdapterLow, HighPart = d.AdapterHigh }; s.header.id = d.TargetId;
        s.value = enable ? 1u : 0u;
        Check(DisplayConfigSetDeviceInfo(ref s), "DisplayConfigSetDeviceInfo(HDR " + (enable ? "on" : "off") + ") for " + d.Name);
    }
}
'@
}

function Get-HdrDisplay { [HdrNative]::Query() }

function Set-HdrDisplay {
    [CmdletBinding(SupportsShouldProcess)]
    param([Parameter(Mandatory)][string]$DevicePath, [Parameter(Mandatory)][bool]$Enabled)
    $display = Get-HdrDisplay | Where-Object DevicePath -EQ $DevicePath
    if (-not $display) { throw "No active display has device path $DevicePath" }
    if (-not $display.HdrSupported) { throw "$($display.Name) does not support HDR" }
    if ($display.HdrEnabled -ne $Enabled -and $PSCmdlet.ShouldProcess($display.Name, "Set HDR to $Enabled")) { [HdrNative]::SetHdr($display, $Enabled) }
}

if ($MyInvocation.InvocationName -ne '.') {
    switch ($Action) {
        'status' { Get-HdrDisplay | Select-Object Name, DevicePath, HdrSupported, HdrEnabled | ConvertTo-Json -AsArray }
        'off' { Get-HdrDisplay | Where-Object HdrEnabled | ForEach-Object { Set-HdrDisplay $_.DevicePath $false } }
        'on' { Get-HdrDisplay | Where-Object HdrSupported | ForEach-Object { Set-HdrDisplay $_.DevicePath $true } }
    }
}
