<?php

declare(strict_types=1);

use Storm\Forum\Service\ErrorScrubber;
use Storm\Forum\Service\RequiredFile;

require_once dirname(__DIR__) . '/addon/Storm/Forum/Service/ErrorScrubber.php';
require_once dirname(__DIR__) . '/addon/Storm/Forum/Service/RequiredFile.php';

$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};

// Every language's copy of the policy passes these cases.
$cases = RequiredFile::json($argv[1] ?? '/app/packages/bugsink-config/contracts/scrub-cases.json');
if (!is_array($cases) || !is_array($cases['text'] ?? null) || !is_array($cases['keys'] ?? null)) {
    throw new RuntimeException('The scrub cases have no text or keys');
}
$check($cases['text'] !== [] && $cases['keys'] !== [], 'The scrub cases are empty');
foreach ($cases['text'] as $case) {
    if (!is_array($case) || !is_string($case['name'] ?? null) || !is_string($case['input'] ?? null) || !is_string($case['output'] ?? null)) {
        throw new RuntimeException('A text case has no name, input or output');
    }
    $actual = ErrorScrubber::scrubText($case['input']);
    $check($actual === $case['output'], "{$case['name']}: got {$actual}");
}

foreach (['secret' => true, 'plain' => false] as $kind => $isSecret) {
    $keys = $cases['keys'][$kind] ?? null;
    if (!is_array($keys) || $keys === []) {
        throw new RuntimeException("The scrub cases have no {$kind} keys");
    }
    foreach ($keys as $key) {
        $check(is_string($key) && ErrorScrubber::isSecretKey($key) === $isSecret, "A {$kind} key was misread");
    }
}

// Long text is cut before it is scanned, on a character boundary.
$long = ErrorScrubber::scrubText(str_repeat('a', 8191) . 'é' . str_repeat('b', 200_000));
$check($long === str_repeat('a', 8191) . '… [truncated]', 'Long text was not cut to 8 KiB');
$check(ErrorScrubber::scrubText("bad \xFF byte") === 'bad ? byte', 'Invalid UTF-8 must stay encodable');

// The scan stays linear on text that is all assignments or all escaped quotes.
foreach ([str_repeat('a=', 100_000), str_repeat('token=', 34_000), str_repeat('a', 200_000), 'token="' . str_repeat('\\"', 100_000)] as $text) {
    $started = hrtime(true);
    ErrorScrubber::scrubAssignments($text);
    $check(hrtime(true) - $started < 2_000_000_000, 'Scanning 200 KB took too long: ' . substr($text, 0, 12));
}

echo "Storm Forum error scrubber tests passed.\n";
