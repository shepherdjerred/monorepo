<?php

declare(strict_types=1);

// Runs the messages about ended sessions without XenForo, for sessions-ended.test.ts.
// This contains no licensed application code.

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\SessionsEnded;
use StormForumSessions\Jobs;

require __DIR__ . '/fixtures/sessions-ended-xf.php';
if (getenv('FIXTURE_SLOW') === '1') {
    require __DIR__ . '/fixtures/slow-clock.php';
}
foreach (['ErrorBoundary', 'AccountSignIn', 'SessionsEnded'] as $file) {
    require_once dirname(__DIR__) . "/addon/Storm/Forum/Service/{$file}.php";
}
$spool = tempnam(sys_get_temp_dir(), 'storm-sessions-ended-');
if ($spool === false) {
    throw new RuntimeException('Cannot make a file for errors');
}
ErrorBoundary::setSpoolPathForTesting($spool);

$input = json_decode((string) getenv('FIXTURE_INPUT'), true, 16, JSON_THROW_ON_ERROR);
$output = [];
foreach (is_array($input) ? $input : [] as $step) {
    if (!is_array($step)) {
        throw new InvalidArgumentException('A step is an object');
    }
    [$user, $reason, $through] = [$step['user'] ?? null, $step['reason'] ?? null, $step['through'] ?? null];
    if (!is_int($user) || !is_string($reason) || !is_int($through)) {
        throw new InvalidArgumentException('A step needs a user, a reason and a time');
    }
    if (isset($step['now'], $step['nonce']) && is_int($step['now']) && is_string($step['nonce'])) {
        $output[] = SessionsEnded::message($user, $reason, $through, $step['now'], $step['nonce']);
    } elseif (isset($step['tries']) && is_int($step['tries'])) {
        $next = SessionsEnded::deliver($user, $reason, $through, $step['tries']);
        $output[] = $next === null ? null : $next - time();
    } else {
        SessionsEnded::queue($user, $reason);
    }
}
echo json_encode(['output' => $output, 'queued' => Jobs::$queued, 'errors' => file_get_contents($spool)], JSON_THROW_ON_ERROR);
unlink($spool);
