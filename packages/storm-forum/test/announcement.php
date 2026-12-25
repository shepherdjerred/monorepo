<?php

declare(strict_types=1);

require '/app/forum/src/XF.php';
XF::start('/app/forum');
$app = XF::setupApp('XF\Cli\App');
$app->start();
$console = require '/opt/storm-forum/runtime/console.php';
$welcome = file_get_contents('/opt/storm-forum/config/welcome-announcement.json');
$run = static function (string $payload, array $options = []) use ($console): string {
    $input = new Symfony\Component\Console\Input\ArrayInput($options);
    $input->setInteractive(false);
    $stream = fopen('php://memory', 'r+');
    fwrite($stream, $payload);
    rewind($stream);
    $input->setStream($stream);
    $output = new Symfony\Component\Console\Output\BufferedOutput();
    $code = $console->find('storm:announce')->run($input, $output);
    if ($code === 65) {
        $rejection = trim($output->fetch());
        if ($input->getOption('json') && $rejection !== 'Invalid forum announcement.') {
            throw new RuntimeException('The JSON rejection disclosed native validation details');
        }
        throw new DomainException('Invalid forum announcement.');
    }
    if ($code !== 0) {
        throw new RuntimeException('Announcement failed');
    }
    stormConsoleCleanup();
    return $output->fetch();
};
$rejects = static function (string $payload, string $case) use ($run): void {
    try {
        $run($payload, ['--publish' => true, '--json' => true]);
    } catch (DomainException) {
        return;
    }
    throw new RuntimeException('Accepted ' . $case);
};
$threads = static fn(): int => (int) $app->db()->fetchOne('SELECT COUNT(*) FROM xf_thread');
$before = $threads();
if (!str_contains($run($welcome), 'Preview only') || $threads() !== $before) {
    throw new RuntimeException('Preview mutated forum threads');
}
if (!str_contains($run($welcome, ['--publish' => true]), 'Published:')) {
    throw new RuntimeException('Native thread creation did not publish');
}
$thread = $app->registry()->get('stormForumAnnouncements')['welcome-2026'];
$saved = $app->em()->find('XF:Thread', $thread, ['FirstPost']);
$saved->FirstPost->message .= "\n\nA later editorial update.";
$saved->FirstPost->save();
if (!str_contains($run($welcome, ['--publish' => true]), 'Already published:') || $threads() !== $before + 1) {
    throw new RuntimeException('Repeat publication duplicated or removed threads');
}
$app->em()->clearEntityCache();
if (!str_contains($app->em()->find('XF:Thread', $thread, ['FirstPost'])->FirstPost->message, 'A later editorial update.')) {
    throw new RuntimeException('Repeat publication overwrote a native edit');
}

// Automation publishes arbitrary keyed announcements to any managed forum with --json receipts.
$event = ['key' => 'seasonal-test-2026', 'authorId' => 1, 'node' => 'general', 'title' => 'Test event starts', 'message' => 'The [B]test event[/B] is live.'];
$result = static fn(array $options): array => json_decode(trim($run(json_encode($event), $options + ['--json' => true])), true, 512, JSON_THROW_ON_ERROR);
if ($result([]) !== ['status' => 'preview', 'threadId' => null, 'url' => null] || $threads() !== $before + 1) {
    throw new RuntimeException('JSON preview was wrong or mutated forum threads');
}
$created = $result(['--publish' => true]);
$general = $app->registry()->get('stormForumMap')['node:general'];
if ($created['status'] !== 'created' || $app->em()->find('XF:Thread', $created['threadId'])?->node_id !== $general) {
    throw new RuntimeException('Keyed announcement was not created in its target forum');
}
if ($result(['--publish' => true]) !== ['status' => 'existing', 'threadId' => $created['threadId'], 'url' => $created['url']] || $threads() !== $before + 2) {
    throw new RuntimeException('Keyed announcement was not idempotent');
}
// Array union keeps left-hand values, so each override precedes the valid event.
$rejects(json_encode(['node' => 'news'] + $event), 'a recorded key retargeted to another forum');
$rejects(json_encode(['key' => 'missing-node', 'node' => 'missing'] + $event), 'an unmanaged node');
$rejects(json_encode(['key' => 'Bad Key'] + $event), 'a non-slug key');
$rejects(json_encode(['key' => "line-break\n"] + $event), 'a key with a trailing newline');
$rejects(json_encode(['key' => 'blank-title', 'title' => ' '] + $event), 'a blank title');
$rejects(json_encode(['key' => 'string-author', 'authorId' => '1'] + $event), 'a non-integer author');
$rejects(json_encode(['key' => 'missing-author', 'authorId' => PHP_INT_MAX] + $event), 'a missing native author');
$rejects(json_encode($event + ['extra' => true]), 'an unknown field');
$rejects('not json', 'malformed JSON');
if ($threads() !== $before + 2) {
    throw new RuntimeException('Rejected announcements created threads');
}
echo "Announcement preview, keyed publication, JSON receipts, repeatability, validation and edit preservation passed.\n";
