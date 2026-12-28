<?php

declare(strict_types=1);

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\ErrorDetails;

require_once dirname(__DIR__) . '/addon/Storm/Forum/Service/ErrorBoundary.php';

$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};

// Every exception keeps its type and message, from the deepest cause to the caught one.
$cause = new InvalidArgumentException('Unknown player Steve, password=hunter2');
$anonymous = new class ('The page failed', 0, $cause) extends RuntimeException {};
$exceptions = ErrorDetails::fromChain([$anonymous, $cause]);
$check(array_column($exceptions, 'type') === ['InvalidArgumentException', 'RuntimeException@anonymous'], 'The chain has the wrong order or types');
$check(array_column($exceptions, 'message') === ['Unknown player Steve, password=[REDACTED]', 'The page failed'], 'A message lost more than its credential');
$check($exceptions === ErrorDetails::parse(json_decode(json_encode($exceptions, JSON_THROW_ON_ERROR), true, 16, JSON_THROW_ON_ERROR)), 'The spool changed the exceptions');

// Frames run from the oldest call to the throw, name the function they are in, and drop its arguments.
function stormTestThrow(string $argument): never
{
    throw new LogicException('Boom of ' . strlen($argument));
}
$thrownAt = __LINE__ - 2;
$stack = null;
try {
    stormTestThrow('positional-secret');
} catch (LogicException $error) {
    $stack = ErrorDetails::fromChain([$error]);
}
$calledAt = __LINE__ - 4;
$check($stack === [[
    'type' => 'LogicException',
    'message' => 'Boom of 17',
    'frames' => [
        ['file' => __FILE__, 'line' => $calledAt, 'function' => null],
        ['file' => __FILE__, 'line' => $thrownAt, 'function' => 'stormTestThrow'],
    ],
]], 'The stack has the wrong frames');

// A row of XenForo's error log says the same from its text trace.
$row = [
    'exception_type' => 'TypeError',
    'message' => 'Unknown portal for player Steve, api_key=hunter2',
    'filename' => 'src/addons/Storm/Forum/Pub/Controller/Portal.php',
    'line' => '28',
    'trace_string' => "#0 src/XF/Mvc/Dispatcher.php(362): Storm\\Forum\\Pub\\Controller\\Portal->actionIndex('positional-secr...')\n#1 [internal function]: XF\\Mvc\\Dispatcher->dispatchClass()\n#2 {main}",
];
$check(ErrorDetails::fromLog($row) === [[
    'type' => 'TypeError',
    'message' => 'Unknown portal for player Steve, api_key=[REDACTED]',
    'frames' => [
        ['file' => null, 'line' => 0, 'function' => null],
        ['file' => 'src/XF/Mvc/Dispatcher.php', 'line' => 362, 'function' => 'XF\\Mvc\\Dispatcher->dispatchClass'],
        ['file' => 'src/addons/Storm/Forum/Pub/Controller/Portal.php', 'line' => 28, 'function' => 'Storm\\Forum\\Pub\\Controller\\Portal->actionIndex'],
    ],
]], 'The error log row was misread');

foreach ([
    'text',
    [['type' => 'TypeError', 'message' => 'x']],
    [['type' => 'TypeError', 'message' => 'x', 'frames' => [], 'request' => 'x']],
    [['type' => 'TypeError', 'message' => 7, 'frames' => []]],
    [['type' => 'TypeError', 'message' => 'x', 'frames' => [['file' => null, 'line' => -1, 'function' => null]]]],
] as $corrupt) {
    $rejected = false;
    try {
        ErrorDetails::parse($corrupt);
    } catch (RuntimeException) {
        $rejected = true;
    }
    $check($rejected, 'A corrupt spool record was accepted: ' . json_encode($corrupt, JSON_THROW_ON_ERROR));
}

echo "Storm Forum error details tests passed.\n";
