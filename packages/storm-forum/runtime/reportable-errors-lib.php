<?php

declare(strict_types=1);

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\ErrorDetails;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/addon/Storm/Forum/Service/ErrorBoundary.php';
}

function stormForumErrorAnchorSql(): string
{
    return "SHA2(CONCAT(error_id, ':', exception_date, ':', filename, ':', line), 256)";
}

/** @param array{id:string,occurred_at:int,filename:string,line:int,entrypoint:string,origin:string,exception_class:string} $record */
function stormForumBoundaryAnchor(array $record): string
{
    return hash(
        'sha256',
        "{$record['id']}:{$record['occurred_at']}:{$record['filename']}:{$record['line']}:{$record['entrypoint']}:{$record['origin']}:{$record['exception_class']}",
    );
}

/** @return array{schema:int,id:string,occurred_at:int,filename:string,line:int,entrypoint:string,origin:string,exception_class:string,exceptions:list<array{type:string,message:string,frames:list<array{file:?string,line:int,function:?string}>}>} */
function stormForumParseSpoolLine(string $line): array
{
    $decoded = json_decode($line, true, 16, JSON_THROW_ON_ERROR);
    if (!is_array($decoded)) {
        throw new \RuntimeException('Spool record must be a JSON object');
    }
    $expected = ['schema', 'id', 'occurred_at', 'filename', 'line', 'entrypoint', 'origin', 'exception_class', 'exceptions'];
    // The spool outlives an update, so it can still hold records without exceptions.
    if (($decoded['schema'] ?? null) === 1 && !array_key_exists('exceptions', $decoded)) {
        $decoded['schema'] = 2;
        $decoded['exceptions'] = [];
    }
    $keys = array_keys($decoded);
    if (array_diff($expected, $keys) !== [] || array_diff($keys, $expected) !== []) {
        throw new \RuntimeException('Unexpected keys in spool record');
    }
    if ($decoded['schema'] !== 2
        || !is_string($decoded['id']) || preg_match('/^[a-f0-9]{32}$/D', $decoded['id']) !== 1
        || !is_int($decoded['occurred_at']) || $decoded['occurred_at'] < 0
        || !is_string($decoded['filename']) || preg_match(ErrorBoundary::FILENAME_PATTERN, $decoded['filename']) !== 1
        || !is_int($decoded['line']) || $decoded['line'] < 0
        || !is_string($decoded['entrypoint']) || preg_match(ErrorBoundary::ENTRYPOINT_PATTERN, $decoded['entrypoint']) !== 1
        || !in_array($decoded['origin'], ['addon', 'trace', 'entrypoint'], true)
        || !is_string($decoded['exception_class']) || preg_match(ErrorBoundary::EXCEPTION_CLASS_PATTERN, $decoded['exception_class']) !== 1) {
        throw new \RuntimeException('Invalid field in spool record');
    }
    $decoded['exceptions'] = ErrorDetails::parse($decoded['exceptions'] ?? null);
    return $decoded;
}

/** @return list<array{schema:int,id:string,occurred_at:int,filename:string,line:int,entrypoint:string,origin:string,exception_class:string,exceptions:list<array{type:string,message:string,frames:list<array{file:?string,line:int,function:?string}>}>}> */
function stormForumReadSpool(string $spoolPath): array
{
    if (!is_file($spoolPath)) {
        return [];
    }
    $handle = fopen($spoolPath, 'r');
    if ($handle === false) {
        throw new \RuntimeException('Cannot open addon error spool');
    }
    try {
        if (!flock($handle, LOCK_SH)) {
            throw new \RuntimeException('Cannot lock addon error spool');
        }
        try {
            $records = [];
            while (($line = fgets($handle)) !== false) {
                $trimmed = trim($line);
                if ($trimmed === '') {
                    continue;
                }
                $records[] = stormForumParseSpoolLine($trimmed);
            }
            return $records;
        } finally {
            flock($handle, LOCK_UN);
        }
    } finally {
        fclose($handle);
    }
}

function stormForumCompactSpool(
    string $spoolPath,
    string $keepId,
    string $keepAnchor,
    int $minRetainedPrefix = 200,
    int $windowSeconds = 60,
): void {
    if (!is_file($spoolPath)) {
        return;
    }
    $handle = fopen($spoolPath, 'c+');
    if ($handle === false) {
        return;
    }
    try {
        if (!flock($handle, LOCK_EX)) {
            return;
        }
        try {
            rewind($handle);
            $records = [];
            while (($line = fgets($handle)) !== false) {
                $trimmed = trim($line);
                if ($trimmed === '') {
                    continue;
                }
                $records[] = stormForumParseSpoolLine($trimmed);
            }
            $keepIdx = null;
            foreach ($records as $index => $record) {
                if ($record['id'] === $keepId && hash_equals(stormForumBoundaryAnchor($record), $keepAnchor)) {
                    $keepIdx = $index;
                    break;
                }
            }
            if ($keepIdx === null || $keepIdx < $minRetainedPrefix) {
                return;
            }
            $cursorAt = $records[$keepIdx]['occurred_at'];
            $retainFrom = $keepIdx;
            while ($retainFrom > 0 && $records[$retainFrom - 1]['occurred_at'] >= $cursorAt - $windowSeconds) {
                $retainFrom--;
            }
            if ($retainFrom <= 0) {
                return;
            }
            $retained = '';
            for ($i = $retainFrom, $count = count($records); $i < $count; $i++) {
                $retained .= json_encode($records[$i], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES) . "\n";
            }
            rewind($handle);
            ftruncate($handle, 0);
            fwrite($handle, $retained);
            fflush($handle);
        } finally {
            flock($handle, LOCK_UN);
        }
    } finally {
        fclose($handle);
    }
}

/**
 * Match boundary spool entries 1-to-1 against direct xf_error_log addon rows
 * sharing the exact filename and line within +/- 5 seconds.
 *
 * @param list<array{schema:int,id:string,occurred_at:int,filename:string,line:int,entrypoint:string,origin:string,exception_class:string,exceptions:list<array{type:string,message:string,frames:list<array{file:?string,line:int,function:?string}>}>}> $records
 * @return array<int, true>
 */
function stormForumDeduplicatedBoundaryIndices(object $db, array $records, int $startIdx, int $endIdx): array
{
    if ($startIdx >= $endIdx) {
        return [];
    }
    /** @var array<string, array{filename:string,line:int,minAt:int,maxAt:int}> */
    $buckets = [];
    for ($i = $startIdx; $i < $endIdx; $i++) {
        $record = $records[$i];
        $key = $record['filename'] . ':' . $record['line'];
        if (!isset($buckets[$key])) {
            $buckets[$key] = [
                'filename' => $record['filename'],
                'line' => $record['line'],
                'minAt' => $record['occurred_at'] - 5,
                'maxAt' => $record['occurred_at'] + 5,
            ];
        } else {
            $buckets[$key]['minAt'] = min($buckets[$key]['minAt'], $record['occurred_at'] - 5);
            $buckets[$key]['maxAt'] = max($buckets[$key]['maxAt'], $record['occurred_at'] + 5);
        }
    }

    $deduplicated = [];
    foreach ($buckets as $key => $bucket) {
        $xfRows = $db->fetchAll(
            'SELECT error_id, exception_date FROM xf_error_log WHERE filename = ? AND line = ? AND exception_date BETWEEN ? AND ? ORDER BY exception_date ASC, error_id ASC',
            [$bucket['filename'], $bucket['line'], $bucket['minAt'], $bucket['maxAt']],
        );
        if ($xfRows === []) {
            continue;
        }
        $spoolIndices = [];
        foreach ($records as $idx => $record) {
            if ($record['filename'] . ':' . $record['line'] === $key
                && $record['occurred_at'] >= $bucket['minAt']
                && $record['occurred_at'] <= $bucket['maxAt']) {
                $spoolIndices[] = $idx;
            }
        }
        $pairs = [];
        foreach ($spoolIndices as $spoolIdx) {
            $occurredAt = $records[$spoolIdx]['occurred_at'];
            foreach ($xfRows as $xfRow) {
                $delta = abs($occurredAt - (int) $xfRow['exception_date']);
                if ($delta <= 5) {
                    $pairs[] = [
                        'delta' => $delta,
                        'spoolIdx' => $spoolIdx,
                        'errorId' => (int) $xfRow['error_id'],
                    ];
                }
            }
        }
        usort($pairs, static fn(array $a, array $b): int
            => [$a['delta'], $a['spoolIdx'], $a['errorId']] <=> [$b['delta'], $b['spoolIdx'], $b['errorId']]);
        $usedSpool = [];
        $usedXf = [];
        foreach ($pairs as $pair) {
            if (isset($usedSpool[$pair['spoolIdx']]) || isset($usedXf[$pair['errorId']])) {
                continue;
            }
            $usedSpool[$pair['spoolIdx']] = true;
            $usedXf[$pair['errorId']] = true;
            if ($pair['spoolIdx'] >= $startIdx && $pair['spoolIdx'] < $endIdx) {
                $deduplicated[$pair['spoolIdx']] = true;
            }
        }
    }
    return $deduplicated;
}

/** @return array{latest:int,anchor:?string,boundary_latest:?string,boundary_anchor:?string} */
function stormForumLatestErrors(object $db, string $spoolPath = ErrorBoundary::DEFAULT_SPOOL_PATH): array
{
    $anchorSql = stormForumErrorAnchorSql();
    $latest = $db->fetchRow("SELECT error_id, $anchorSql AS anchor FROM xf_error_log ORDER BY error_id DESC LIMIT 1");
    $records = stormForumReadSpool($spoolPath);
    $last = $records === [] ? null : $records[array_key_last($records)];
    return [
        'latest' => (int) ($latest['error_id'] ?? 0),
        'anchor' => $latest['anchor'] ?? null,
        'boundary_latest' => $last === null ? null : $last['id'],
        'boundary_anchor' => $last === null ? null : stormForumBoundaryAnchor($last),
    ];
}

/** @return array{latest:int,anchor:?string,boundary_latest:?string,boundary_anchor:?string,errors:list<array<string,mixed>>} */
function stormForumReportableErrorsBatch(
    object $db,
    int $afterId,
    ?string $boundaryAfterId = null,
    ?string $boundaryAnchor = null,
    string $spoolPath = ErrorBoundary::DEFAULT_SPOOL_PATH,
    ?int $now = null,
    int $settleSeconds = 2,
): array {
    $now ??= time();
    $anchorSql = stormForumErrorAnchorSql();
    // Never select request_state, user_id or ip_address.
    $rows = $db->fetchAll(
        "SELECT error_id, exception_date, exception_type, message, filename, line, trace_string, $anchorSql AS anchor FROM xf_error_log WHERE error_id > ? AND filename LIKE ? ORDER BY error_id ASC LIMIT 10",
        [$afterId, 'src/addons/Storm/Forum/%'],
    );
    $xfErrors = [];
    foreach ($rows as $row) {
        $xfErrors[] = [
            'source' => 'xf_error_log',
            'error_id' => (int) $row['error_id'],
            'exception_date' => (int) $row['exception_date'],
            'filename' => (string) $row['filename'],
            'line' => (int) $row['line'],
            'exceptions' => ErrorDetails::fromLog($row),
            'anchor' => (string) $row['anchor'],
        ];
    }

    $records = stormForumReadSpool($spoolPath);
    $foundIdx = null;
    if ($boundaryAfterId !== null) {
        foreach ($records as $index => $record) {
            if ($record['id'] === $boundaryAfterId
                && ($boundaryAnchor === null || hash_equals(stormForumBoundaryAnchor($record), $boundaryAnchor))) {
                $foundIdx = $index;
                break;
            }
        }
        if ($foundIdx !== null && $foundIdx >= 200) {
            stormForumCompactSpool($spoolPath, $boundaryAfterId, stormForumBoundaryAnchor($records[$foundIdx]));
            $records = stormForumReadSpool($spoolPath);
            $foundIdx = null;
            foreach ($records as $index => $record) {
                if ($record['id'] === $boundaryAfterId
                    && ($boundaryAnchor === null || hash_equals(stormForumBoundaryAnchor($record), $boundaryAnchor))) {
                    $foundIdx = $index;
                    break;
                }
            }
        }
    }

    $startIdx = $foundIdx !== null ? $foundIdx + 1 : 0;
    $boundaryLatest = $foundIdx !== null ? $records[$foundIdx]['id'] : null;
    $currentBoundaryAnchor = $foundIdx !== null ? stormForumBoundaryAnchor($records[$foundIdx]) : null;

    $endIdx = $startIdx;
    $recordCount = count($records);
    while ($endIdx < $recordCount && $records[$endIdx]['occurred_at'] <= $now - $settleSeconds) {
        $endIdx++;
    }

    $deduplicated = stormForumDeduplicatedBoundaryIndices($db, $records, $startIdx, $endIdx);
    $remaining = 10 - count($xfErrors);
    $boundaryErrors = [];
    for ($i = $startIdx; $i < $endIdx; $i++) {
        $record = $records[$i];
        $anchor = stormForumBoundaryAnchor($record);
        if (isset($deduplicated[$i])) {
            $boundaryLatest = $record['id'];
            $currentBoundaryAnchor = $anchor;
            continue;
        }
        if ($remaining <= 0) {
            break;
        }
        $boundaryErrors[] = [
            'source' => 'addon_boundary',
            'boundary_id' => $record['id'],
            'exception_date' => $record['occurred_at'],
            'filename' => $record['filename'],
            'line' => $record['line'],
            'entrypoint' => $record['entrypoint'],
            'origin' => $record['origin'],
            'exception_class' => $record['exception_class'],
            'exceptions' => $record['exceptions'],
            'anchor' => $anchor,
        ];
        $remaining--;
        $boundaryLatest = $record['id'];
        $currentBoundaryAnchor = $anchor;
    }

    return [
        'latest' => (int) $db->fetchOne('SELECT COALESCE(MAX(error_id), 0) FROM xf_error_log'),
        'anchor' => $db->fetchOne("SELECT $anchorSql FROM xf_error_log WHERE error_id = ?", [$afterId]) ?: null,
        'boundary_latest' => $boundaryLatest,
        'boundary_anchor' => $currentBoundaryAnchor,
        'errors' => array_merge($xfErrors, $boundaryErrors),
    ];
}
