param([string]$Mode, [string]$ProcessIds)

Set-StrictMode -Version Latest

function Read-Cim([string]$ClassName, [string]$Filter) {
    if ($Filter) {
        Get-CimInstance -ClassName $ClassName -Filter $Filter
    } else {
        Get-CimInstance -ClassName $ClassName
    }
}

function Read-OptionalCim([string]$ClassName, [string]$Filter) {
    try {
        Read-Cim $ClassName $Filter
    } catch [Microsoft.Management.Infrastructure.CimException] {
        if ($_.Exception.StatusCode -ne 'InvalidClass') { throw }
    }
}

function Read-Process {
    param([string]$Ids)
    $processFilter = 'ProcessId > 0'
    $counterFilter = 'IDProcess > 0'
    if ($Ids) {
        $idsList = $Ids.Split(',') | ForEach-Object { [uint32]$_ }
        $processFilter = ($idsList | ForEach-Object { "ProcessId=$_" }) -join ' OR '
        $counterFilter = ($idsList | ForEach-Object { "IDProcess=$_" }) -join ' OR '
    }
    $processes = @(Read-Cim Win32_Process $processFilter)
    $counters = @{}
    foreach ($counter in @(Read-OptionalCim Win32_PerfFormattedData_PerfProc_Process $counterFilter)) {
        $counters[[int]$counter.IDProcess] = $counter
    }
    $now = [DateTime]::UtcNow
    $cores = [Environment]::ProcessorCount
    $rows = @(foreach ($process in $processes) {
            $counter = $counters[[int]$process.ProcessId]
            $start = $null
            if ($process.CreationDate) {
                $creation = $process.CreationDate.ToUniversalTime()
                $start = [DateTimeOffset]::new($creation).ToUnixTimeMilliseconds() / 1000.0
                # A PID can disappear and be reused between the metadata and counter queries.
                if ($counter -and [Math]::Abs(($now - $creation).TotalSeconds - $counter.ElapsedTime) -gt 5) {
                    $counter = $null
                }
            } else {
                $counter = $null
            }
            $cpu = $null
            $read = $null
            $write = $null
            if ($counter) {
                $percent = [double]$counter.PercentProcessorTime / $cores
                if ($percent -ge 0 -and $percent -le 100) { $cpu = $percent }
                $read = $counter.IOReadBytesPersec
                $write = $counter.IOWriteBytesPersec
            }
            @{
                pid       = $process.ProcessId
                name      = $process.Name
                startedAt = $start
                cpu       = $cpu
                memory    = $process.WorkingSetSize
                threads   = $process.ThreadCount
                handles   = $process.HandleCount
                read      = $read
                write     = $write
            }
        })
    ConvertTo-Json -InputObject $rows -Depth 3 -Compress
}

if ($Mode -eq 'processes') {
    Read-Process -Ids $ProcessIds
    return
}
if ($Mode -ne 'host') { throw 'Unknown Windows vitals collection mode.' }

$os = Read-Cim Win32_OperatingSystem
$cpu = Read-Cim Win32_PerfFormattedData_PerfOS_Processor "Name='_Total'"
$system = Read-OptionalCim Win32_PerfFormattedData_PerfOS_System
$process = Read-OptionalCim Win32_PerfFormattedData_PerfProc_Process "Name='_Total'"
$memory = Read-OptionalCim Win32_PerfFormattedData_PerfOS_Memory
$disks = @(Read-OptionalCim Win32_PerfFormattedData_PerfDisk_PhysicalDisk "Name<>'_Total'" |
        ForEach-Object {
            @{
                name  = $_.Name
                read  = $_.DiskReadBytesPersec
                write = $_.DiskWriteBytesPersec
                idle  = $_.PercentIdleTime
                queue = $_.CurrentDiskQueueLength
            }
        })
$volumes = @(Read-Cim Win32_LogicalDisk 'DriveType=3' |
        Where-Object { $_.Size -gt 0 -and $null -ne $_.FreeSpace } |
        ForEach-Object { @{ name = $_.DeviceID; size = $_.Size; free = $_.FreeSpace } })
$network = @(Read-OptionalCim Win32_PerfFormattedData_Tcpip_NetworkInterface |
        ForEach-Object {
            @{
                name         = $_.Name
                receive      = $_.BytesReceivedPersec
                send         = $_.BytesSentPersec
                packetErrors = $_.PacketsReceivedErrors + $_.PacketsOutboundErrors
            }
        })
$pageFiles = @(Read-OptionalCim Win32_PageFileUsage)
$pageUsed = $null
$pageTotal = $null
if ($pageFiles.Count) {
    $pageUsed = ($pageFiles | Measure-Object -Property CurrentUsage -Sum).Sum * 1MB
    $pageTotal = ($pageFiles | Measure-Object -Property AllocatedBaseSize -Sum).Sum * 1MB
}
$now = [DateTimeOffset]::UtcNow

@{
    sampledAt       = $now.ToUnixTimeMilliseconds() / 1000.0
    bootedAt        = [DateTimeOffset]::new($os.LastBootUpTime.ToUniversalTime()).ToUnixTimeMilliseconds() / 1000.0
    cpu             = $cpu.PercentProcessorTime
    memoryTotal     = $os.TotalVisibleMemorySize * 1KB
    memoryAvailable = $os.FreePhysicalMemory * 1KB
    committed       = if ($memory) { $memory.CommittedBytes } else { $null }
    commitLimit     = if ($memory) { $memory.CommitLimit } else { $null }
    volumes         = $volumes
    disks           = $disks
    network         = $network
    handles         = if ($process) { $process.HandleCount } else { $null }
    processes       = if ($system) { $system.Processes } else { $null }
    threads         = if ($system) { $system.Threads } else { $null }
    runQueue        = if ($system) { $system.ProcessorQueueLength } else { $null }
    pageUsed        = $pageUsed
    pageTotal       = $pageTotal
} | ConvertTo-Json -Depth 4 -Compress
