<?php

declare(strict_types=1);

// Values that a strict call no longer converts: native IDs an older registry map
// holds as strings, and reads that can return false. Each case must end as it did
// with weak types. Needs no licensed XenForo.

use Storm\Forum\Cli\Command\Announce;
use Storm\Forum\Cli\Command\Configure;
use Storm\Forum\Listener;
use Storm\Forum\Pub\Controller\Member;
use Storm\Forum\Pub\Controller\Thread;
use Storm\Forum\Service\Configuration;
use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\HistoryRecords;
use Storm\Forum\Service\MinecraftLinks;
use Storm\Forum\Service\SeasonPolicy;
use StormForumFixture\World;
use Symfony\Component\Console\Input\ArrayInput;
use Symfony\Component\Console\Output\NullOutput;
use XF\Mvc\ParameterBag;
use XF\Mvc\Reply\Redirect;

require __DIR__ . '/fixtures/missing-records-xf.php';
require __DIR__ . '/fixtures/native-integer.php';
foreach (['Service/ErrorBoundary', 'Service/HistoryRecords', 'Service/ThemeCatalog', 'Service/Configuration', 'Service/MinecraftLinks', 'Service/SeasonPolicy', 'Listener', 'Pub/Controller/Member', 'Pub/Controller/Thread', 'Cli/Command/InvalidAnnouncement', 'Cli/Command/Announce', 'Cli/Command/Configure'] as $file) {
    require_once dirname(__DIR__) . "/addon/Storm/Forum/{$file}.php";
}
require dirname(__DIR__) . '/runtime/style-archive.php';
set_error_handler(static function (int $level, string $message, string $file, int $line): never {
    throw new ErrorException($message, 0, $level, $file, $line);
});
ErrorBoundary::setSpoolPathForTesting('/tmp/storm-strict-types.ndjson');

$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};
$failure = static function (callable $action): string {
    try {
        $action();
    } catch (Throwable $error) {
        return get_class($error) . ': ' . $error->getMessage();
    }
    return 'no failure';
};

// The whole configuration release, with the stored map as ints and as strings.
/** @var callable(): array{nodes: list<array{key: string}>, reactions: list<array{key: string}>} $load */
$load = require dirname(__DIR__) . '/runtime/manifest.php';
$manifest = $load();
$keys = ['group:trusted', 'promotion:trusted', 'widget:recent'];
foreach ($manifest['nodes'] as $node) {
    $keys[] = 'node:' . $node['key'];
}
foreach ($manifest['reactions'] as $reaction) {
    $keys[] = 'reaction:' . $reaction['key'];
}
$map = ['reaction:like' => 1];
foreach ($keys as $index => $key) {
    $map[$key] ??= 100 + $index;
}
$types = ['group' => 'XF:UserGroup', 'promotion' => 'XF:UserGroupPromotion', 'widget' => 'XF:Widget', 'node' => 'XF:Node', 'reaction' => 'XF:Reaction'];
$configure = static function (array $stored) use ($map, $types, $manifest): array {
    World::reset(['stormForumMap' => $stored]);
    foreach ($map as $key => $id) {
        World::add($types[explode(':', $key)[0]] ?? throw new LogicException("Unknown managed record: {$key}"), $id, ['user_group_id' => $id, 'node_id' => $id]);
    }
    foreach ([1, 2, 3, 4] as $group) {
        World::add('XF:UserGroup', $group);
    }
    World::add('XF:Node', 1, ['title' => 'Main category', 'node_type_id' => 'Category']);
    World::add('XF:Node', 2, ['title' => 'Main forum', 'node_type_id' => 'Forum', 'parent_node_id' => 1]);
    World::add('XF:User', 1, ['user_id' => 1, 'username' => 'Jerred', 'is_admin' => true, 'email' => 'owner@example.com', 'user_state' => 'valid']);
    new Configuration(XF::app())->apply($manifest, 'prod');
    return [World::$registry['stormForumMap'] ?? null, World::$writes];
};
$expected = $configure($map);
$check($expected[0] === $map && World::$transactions === ['begin', 'commit'], 'The configuration release did not complete');
$check($configure(array_map(strval(...), $map)) === $expected, 'String IDs in the stored map changed what the configuration release writes');
$check(str_contains($failure(static fn() => $configure(['group:trusted' => 'x'] + $map)), 'Managed entity missing: group:trusted'), 'A malformed managed ID was accepted');

// An archived file or post belongs to a mapped account, or the import names it.
$check(HistoryRecords::owner('7', 'unused') === 7 && HistoryRecords::owner(7, 'unused') === 7, 'A stored account ID was refused');
$check(str_contains($failure(static fn() => HistoryRecords::owner(null, 'No account for file 3')), 'No account for file 3'), 'A file without an account was accepted');

// Archived profile and discussion addresses redirect to the native record.
$redirect = static function (Member|Thread $controller, string $registry, array $stored, string $route, ParameterBag $params): string {
    World::reset([$registry => $stored]);
    World::$input = ['route' => $route];
    $reply = $controller->actionIndex($params);
    return $reply instanceof Redirect ? $reply->getUrl() : 'no redirect';
};
$member = new ParameterBag();
$member->user_id = 7;
$textMember = new ParameterBag();
$textMember->user_id = '7';
$thread = new ParameterBag();
$thread->thread_id = 7;
foreach ([500, '500'] as $id) {
    $moved = ['userId' => $id, 'slugs' => ['archived']];
    $check($redirect(new Member(), 'stormForumHistoricalUsers', [7 => $moved], 'members/archived.7/', $member) === 'https://forum.test/members/500', 'An archived profile did not redirect');
    $check($redirect(new Member(), 'stormForumHistoricalUsers', [8 => $moved + ['retiredUserIds' => [7]]], 'members/archived.7/', $textMember) === 'https://forum.test/members/500', 'A retired profile did not redirect');
    $check($redirect(new Thread(), 'stormForumHistory', [7 => ['threadId' => $id, 'slug' => 'topic']], 'threads/topic.7/', $thread) === 'https://forum.test/threads/500', 'An archived discussion did not redirect');
}

// Every public page looks up the recovery forum, and passes null when it is gone.
$public = XF::app();
if (!$public instanceof XF\Pub\App) {
    throw new LogicException('The fixture has no public application');
}
foreach ([10, '10'] as $id) {
    foreach ([true, false] as $exists) {
        World::reset(['stormForumSeason' => 'normal', 'stormForumMap' => ['node:recovery' => $id]]);
        $forum = $exists ? World::add('XF:Forum', 10) : null;
        $params = [];
        Listener::publicPage($public, $params);
        $check(array_key_exists('stormRecoveryForum', $params) && $params['stormRecoveryForum'] === $forum, 'The public page did not find its recovery forum');
    }
}

// The default style is written only when it differs, whichever type the option has.
$apply = static function (int|string|null $default, array $styles): array {
    World::reset(['stormForumStyles' => $styles, 'stormForumSeason' => 'normal']);
    foreach (['light' => 1, 'dark' => 2, 'system' => 3] as $id) {
        World::add('XF:Style', $id, ['style_id' => $id, 'parent_id' => null, 'user_selectable' => true]);
        World::add('XF:Style', 10 + $id, ['style_id' => 10 + $id, 'parent_id' => $id, 'user_selectable' => true]);
    }
    XF::app()->options()->__set('defaultStyleId', $default);
    $changed = new SeasonPolicy(XF::app())->apply('normal', true);
    return [$changed, World::$writes, XF::app()->options()->__get('defaultStyleId')];
};
$styles = ['light:normal' => 1, 'dark:normal' => 2, 'system:normal' => 3, 'light:auto' => 11, 'dark:auto' => 12, 'system:auto' => 13];
foreach ([$styles, array_map(strval(...), $styles)] as $stored) {
    $check($apply(13, $stored) === [false, [], 13] && $apply('13', $stored) === [false, [], '13'], 'An unchanged default style was written again');
    foreach ([3, '3', null] as $default) {
        $check($apply($default, $stored) === [false, [['option', 'defaultStyleId', 13]], 13], 'A changed default style was not written');
    }
}

// The database returns text columns as strings, also when they hold digits.
World::reset([]);
World::$row = ['player_uuid' => '11111111-1111-4111-8111-111111111111', 'player_name' => '123'];
$check(new MinecraftLinks(XF::app())->linkedPlayer(5) === ['uuid' => '11111111-1111-4111-8111-111111111111', 'name' => '123', 'mapQuery' => '123'], 'The linked player changed');

// The smoke test gives this process an empty stdin.
$check(new Announce()->run(new ArrayInput([]), new NullOutput()) === 65, 'An empty announcement is no longer a rejected request');
$check($failure(static fn() => new Configure()->run(new ArrayInput([]), new NullOutput())) === 'RuntimeException: Stage or XenForo version does not match the release manifest.', 'A missing stage did not fail by name');

$archive = tempnam('/tmp', 'storm-style-');
if ($archive === false) {
    throw new LogicException('Cannot write the archive fixture');
}
unlink($archive);
$dependency = ['key' => 'flexile-light', 'sha256' => str_repeat('0', 64)];
$mismatch = 'RuntimeException: Private style archive checksum mismatch: flexile-light';
$check($failure(static fn() => stormValidateStyleArchive($archive, $dependency)) === $mismatch, 'A missing style archive did not fail its checksum');
file_put_contents($archive, 'not an archive');
$check($failure(static fn() => stormValidateStyleArchive($archive, $dependency)) === $mismatch, 'A changed style archive did not fail its checksum');
unlink($archive);

foreach ([[0, 0], ['0', 0], ['42', 42], [-1, -1]] as [$value, $integer]) {
    $check(stormNativeInteger($value) === $integer, 'A native count was not read as an int');
}
foreach ([null, false, true, '', '4x', 1.5] as $value) {
    $check(str_starts_with($failure(static fn() => stormNativeInteger($value)), 'RuntimeException: Expected an integer'), 'A value that is no count was accepted');
}
echo "Strict files accept stored string IDs and rejected reads as before.\n";
