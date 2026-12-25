<?php

declare(strict_types=1);

// A record the add-on needs is missing. Each case must name it and never write a
// value made from nothing. A failure inside a transaction must roll it back; the
// others fail before the first write or after the last commit, and say so.
// Needs no licensed XenForo.

use Storm\Forum\Cli\Command\History;
use Storm\Forum\Pub\Controller\Theme;
use Storm\Forum\Service\Configuration;
use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\OwnedStyles;
use Storm\Forum\Service\UserMerge;
use StormForumFixture\World;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\NullOutput;

require __DIR__ . '/fixtures/missing-records-xf.php';
require __DIR__ . '/fixtures/history-source.php';
foreach (['Service/ErrorBoundary', 'Service/HistoryRecords', 'Service/ThemeCatalog', 'Service/UserMerge', 'Service/Configuration', 'Service/OwnedStyles', 'Pub/Controller/Theme', 'Cli/Command/History'] as $file) {
    require_once dirname(__DIR__) . "/addon/Storm/Forum/{$file}.php";
}
set_error_handler(static function (int $level, string $message, string $file, int $line): never {
    throw new ErrorException($message, 0, $level, $file, $line);
});
ErrorBoundary::setSpoolPathForTesting('/tmp/storm-missing-records.ndjson');

$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};
// $end is the last transaction call: 'rollback', 'commit', or false for none.
$fails = static function (string $case, string $expected, string|false $end, callable $action) use ($check): void {
    $actual = 'no failure';
    try {
        $action();
    } catch (Throwable $error) {
        $actual = get_class($error) . ': ' . $error->getMessage();
    }
    $check($actual === 'RuntimeException: ' . $expected, "{$case}\n  expected: {$expected}\n  actual:   {$actual}");
    $last = end(World::$transactions);
    $check($last === $end, "{$case}: the last transaction call was " . json_encode($last, JSON_THROW_ON_ERROR));
};
/** @param array<string, mixed> $value */
$hash = static fn(array $value): string => hash('sha256', json_encode($value, JSON_THROW_ON_ERROR));

// One archived discussion whose post links to every kind of mapped record.
$assets = glob('/opt/storm-forum/assets/history/attachment-*.png');
if ($assets === false || $assets === []) {
    throw new RuntimeException('The history assets have no attachment to test with');
}
$links = ['threads' => 'topic.42', 'members' => 'archived.1', 'posts' => '100', 'attachments' => 'map.9'];
$message = 'Archived text';
foreach ($links as $route => $target) {
    $message .= " [URL=http://ts-mc.net/xf/{$route}/{$target}/]{$route}[/URL]";
}
$asset = ['originalId' => 9, 'file' => basename($assets[0]), 'filename' => 'map.png', 'sha256' => hash_file('sha256', $assets[0])];
$identity = ['originalId' => 1, 'username' => 'Archived', 'aliases' => ['Archived'], 'slugs' => ['archived'], 'avatar' => null];
$users = [1 => ['userId' => 5, 'slugs' => ['archived'], 'aliases' => ['Archived'], 'metadataHash' => $hash(['identity' => $identity, 'avatarSha256' => null])]];
$map = [42 => [
    'threadId' => 420, 'slug' => 'topic', 'version' => 0, 'posts' => ['p1' => 700], 'messageHashes' => ['p1' => hash('sha256', $message)],
    'attachments' => ['p1' => [9 => 900]], 'attachmentHashes' => [9 => $hash($asset)],
]];
$GLOBALS['stormFixtureHistory'] = [
    'version' => 2, 'users' => [$identity], 'attachments' => [$asset],
    'threads' => [[
        'originalId' => 42, 'node' => 'news', 'title' => 'Topic', 'slug' => 'topic',
        'posts' => [['key' => 'p1', 'originalPostId' => 100, 'originalUserId' => 1, 'author' => 'Archived', 'date' => 1300000000, 'message' => $message, 'attachments' => [9]]],
    ]],
];
$import = static function (?string $deleted = null, int $lookups = 0, ?array $mapped = null, ?array $accounts = null, int $owner = 5, bool $migrate = false) use ($users, $map, $message): void {
    World::reset(['stormForumMap' => ['node:news' => 10], 'stormForumHistoricalUsers' => $accounts ?? $users, 'stormForumHistory' => $mapped ?? $map]);
    World::add('XF:Forum', 10, ['node_id' => 10]);
    World::add('XF:User', 5, ['user_id' => 5]);
    World::add('XF:Thread', 420, ['thread_id' => 420]);
    World::add('XF:Post', 700, ['post_id' => 700, 'thread_id' => 420, 'user_id' => $owner, 'username' => 'Archived', 'post_date' => 1300000000, 'message' => $message]);
    World::add('XF:Attachment', 900);
    World::$storedMessage = $message;
    if ($deleted !== null) {
        World::$deletedAfter[$deleted] = $lookups;
    }
    new History()->run(new ArrayInput($migrate ? ['--migrate' => true] : []), new NullOutput());
};

$rewritten = static fn(int $post): string => 'Archived text [URL=https://forum.test/threads/420]threads[/URL] [URL=https://forum.test/members/5]members[/URL]'
    . " [URL=https://forum.test/posts/{$post}]posts[/URL] [URL=https://forum.test/attachments/900]attachments[/URL]";
$import();
$check(World::value('XF:Post:700', 'message') === $rewritten(700), 'A complete import no longer rewrites archived links');

// Older registry maps can hold a native ID as a string of digits.
$textMap = [42 => ['posts' => ['p1' => '700'], 'attachments' => ['p1' => [9 => '900']]] + $map[42]];
$import(mapped: $textMap);
$check(World::value('XF:Post:700', 'message') === $rewritten(700), 'An import with string post and attachment IDs did not complete');
$textUsers = [1 => ['userId' => '5'] + $users[1]];
$import(accounts: $textUsers, owner: 0);
$check(World::value('XF:Post:700', 'message') === $rewritten(700) && World::value('XF:Post:700', 'user_id') === 5, 'A post without an owner did not take its string account ID');
$import(accounts: $textUsers);
$check(World::value('XF:Post:700', 'message') === $rewritten(700) && World::value('XF:Post:700', 'user_id') === 5, 'A post its string account ID already owns did not import');
$fails('History import, post owned by another account', 'Historical post has conflicting account ownership', 'rollback', static fn() => $import(accounts: $textUsers, owner: 6));
$check(World::value('XF:Post:700', 'user_id') === 6 && World::value('XF:Post:700', 'message') === $message, 'A post owned by another account was changed');
// The first checks compare a mapped post's thread by type, so this post is recovered by the run.
$import(mapped: [42 => ['threadId' => '420', 'posts' => []] + $textMap[42]], migrate: true);
$check(World::value('XF:Post:701', 'message') === $rewritten(701), 'An import with a string discussion ID did not complete');

// The import checks its records first, so each of these is deleted while it runs.
// The number is how many lookups still find the record.
$missing = 'Historical import needs a missing record: ';
foreach ([
    ['XF:Post:700', 1, 'XF:Post 700'],
    ['XF:Thread:420', 2, 'XF:Thread 420'],
    ['XF:Thread:420', 1, 'XF:Thread 420'],
    ['XF:User:5', 1, 'XF:User 5'],
    ['XF:Post:700', 2, 'XF:Post 700'],
    ['XF:Attachment:900', 0, 'XF:Attachment 900'],
] as [$record, $lookups, $name]) {
    $fails("History import, {$record} deleted after {$lookups} lookups", $missing . $name, 'rollback', static fn() => $import($record, $lookups));
    $check(World::value('XF:Post:700', 'message') === $message, "History import, {$record} deleted after {$lookups} lookups: the post was changed");
}
// The counters are rebuilt after the last commit, so the rewritten post stays.
$fails('History import, discussion deleted before the counter rebuild', $missing . 'XF:Thread 420', 'commit', static fn() => $import('XF:Thread:420', 3));
$check(World::value('XF:Post:700', 'message') === $rewritten(700), 'A failed counter rebuild lost the committed rewrite');
$fails('History import, malformed ID', $missing . 'XF:Attachment "9x"', 'rollback', static fn() => $import(mapped: [42 => ['attachments' => ['p1' => [9 => '9x']]] + $map[42]]));
$fails('History import, forum deleted', $missing . 'XF:Forum 10', 'rollback', static fn() => $import('XF:Forum:10', 1, []));

World::reset(['stormForumHistoricalUsers' => $users, 'stormForumHistory' => $map]);
World::add('XF:User', 5, ['user_id' => 5]);
World::add('XF:User', 1, ['user_id' => 1, 'user_state' => 'valid', 'email' => 'owner@example.com']);
World::add('XF:Thread', 420, ['thread_id' => 420, 'node_id' => 10, 'Forum' => null]);
$source = XF::app()->em()->find('XF:User', 5);
$target = XF::app()->em()->find('XF:User', 1);
if ($source === null || $target === null) {
    throw new LogicException('The merge fixture has no accounts');
}
$merger = new UserMerge(XF::app());
$merger->setSource($source);
$merger->setTarget($target);
$fails('Account merge, forum deleted', 'Historical merge has a missing forum: 10 of discussion 420.', 'rollback', static fn() => $merger->merge());
$check(World::$transactions === ['begin', 'rollback'], 'A failed merge was not rolled back');
$check(XF::app()->registry()->get('stormForumHistoricalUsers') === $users && XF::app()->registry()->get('stormForumHistoricalMerge') === null, 'A failed merge changed the archive mapping');

World::reset([]);
$fails('Configuration, user group deleted', 'Managed user group missing: 2', 'rollback', static fn() => new Configuration(XF::app())->apply([], 'beta'));

World::reset([]);
$parent = XF::app()->em()->create('XF:Style');
$styles = [];
$fails('Styles, frame stylesheet unreadable', 'Cannot read the Storm frame stylesheet', false, static function () use ($parent, &$styles): void {
    new OwnedStyles(XF::app())->apply($parent, 'light', $styles);
});

// A discussion without its forum has no card, like one the visitor cannot view.
World::reset([]);
World::add('XF:Thread', 420, ['title' => 'Topic', 'Forum' => null]);
World::$input = ['thread' => '420', 'theme' => 'normal'];
$check(new Theme()->actionCard()->getResponseCode() === 404, 'A discussion without a forum did not answer 404');
echo "Missing records are named and never written as empty values; open transactions roll back.\n";
