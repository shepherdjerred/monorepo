<?php

declare(strict_types=1);

require '/app/forum/src/XF.php';
XF::start('/app/forum');
set_exception_handler(static function (Throwable $error): void {
    // Native exception text can contain credentials and user data.
    fwrite(STDERR, "Forum error import query failed\n");
    exit(1);
});
require_once __DIR__ . '/reportable-errors-lib.php';

$app = XF::setupApp('XF\Cli\App');
$app->start();
$db = $app->db();

$mode = null;
$afterId = null;
$boundaryAfter = null;
$boundaryAnchor = null;
$spoolPath = \Storm\Forum\Service\ErrorBoundary::DEFAULT_SPOOL_PATH;
$now = null;
$settleSeconds = 2;

for ($i = 1; $i < $argc; $i++) {
    $arg = $argv[$i];
    if ($arg === '--latest') {
        if ($mode !== null) {
            throw new InvalidArgumentException('Invalid error cursor');
        }
        $mode = 'latest';
    } elseif ($arg === '--after') {
        if ($mode !== null || !isset($argv[$i + 1]) || preg_match('/^(0|[1-9][0-9]*)$/D', $argv[$i + 1]) !== 1) {
            throw new InvalidArgumentException('Invalid error cursor');
        }
        $mode = 'after';
        $afterId = (int) $argv[++$i];
    } elseif ($arg === '--boundary-after') {
        if (!isset($argv[$i + 1]) || preg_match('/^[a-f0-9]{32}$/D', $argv[$i + 1]) !== 1) {
            throw new InvalidArgumentException('Invalid boundary cursor');
        }
        $boundaryAfter = $argv[++$i];
    } elseif ($arg === '--boundary-anchor') {
        if (!isset($argv[$i + 1]) || preg_match('/^[a-f0-9]{64}$/D', $argv[$i + 1]) !== 1) {
            throw new InvalidArgumentException('Invalid boundary anchor');
        }
        $boundaryAnchor = $argv[++$i];
    } elseif ($arg === '--spool') {
        if (!isset($argv[$i + 1])) {
            throw new InvalidArgumentException('Invalid spool path');
        }
        $candidate = str_replace('\\', '/', $argv[++$i]);
        if (str_contains($candidate, '..')
            || (!str_starts_with($candidate, '/var/lib/storm-forum/') && !str_starts_with($candidate, '/tmp/'))) {
            throw new InvalidArgumentException('Invalid spool path');
        }
        $spoolPath = $candidate;
    } elseif ($arg === '--now') {
        if (!isset($argv[$i + 1]) || preg_match('/^(0|[1-9][0-9]*)$/D', $argv[$i + 1]) !== 1) {
            throw new InvalidArgumentException('Invalid timestamp');
        }
        $now = (int) $argv[++$i];
    } elseif ($arg === '--settle-seconds') {
        if (!isset($argv[$i + 1]) || preg_match('/^(0|[1-9][0-9]*)$/D', $argv[$i + 1]) !== 1) {
            throw new InvalidArgumentException('Invalid settle window');
        }
        $settleSeconds = (int) $argv[++$i];
    } else {
        throw new InvalidArgumentException('Unknown error import option');
    }
}

if ($boundaryAnchor !== null && $boundaryAfter === null) {
    throw new InvalidArgumentException('Boundary anchor requires boundary cursor');
}

if ($mode === 'latest') {
    if ($boundaryAfter !== null || $now !== null || $settleSeconds !== 2) {
        throw new InvalidArgumentException('Invalid error cursor');
    }
    echo json_encode(
        stormForumLatestErrors($db, $spoolPath),
        JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES,
    ), "\n";
    exit(0);
}

if ($mode !== 'after' || $afterId === null) {
    throw new InvalidArgumentException('Invalid error cursor');
}

echo json_encode(
    stormForumReportableErrorsBatch(
        $db,
        $afterId,
        $boundaryAfter,
        $boundaryAnchor,
        $spoolPath,
        $now,
        $settleSeconds,
    ),
    JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES,
), "\n";
