<?php

declare(strict_types=1);

// Runs against the installed add-on and its real disposable MariaDB schema.
require '/app/forum/src/XF.php';
XF::start('/app/forum');
set_exception_handler(static function (Throwable $error): void {
    fwrite(STDERR, (string) $error . "\n");
    exit(1);
});
$app = XF::setupApp('XF\\Cli\\App');
$app->start();
$db = $app->db();
$links = $app->service('Storm\\Forum:MinecraftLinks');
$check = static function (bool $ok, string $failure): void {
    if (!$ok) {
        throw new RuntimeException($failure);
    }
};

$user = $app->em()->find('XF:User', 1);
$other = $app->finder('XF:User')->where('user_id', '!=', 1)->order('user_id')->fetchOne();
$player = '11111111-1111-4111-8111-111111111111';
$name = 'MinecraftFixture';

$expired = $links->issue((int) $user->user_id);
$db->query('UPDATE xf_storm_minecraft_code SET expires_at = 1 WHERE user_id = ?', $user->user_id);
$check(!$links->redeem($expired, $player, $name), 'An expired code redeemed');
$replaced = $links->issue((int) $user->user_id);
$valid = $links->issue((int) $user->user_id);
$check(!$links->redeem($replaced, $player, $name), 'A replaced code redeemed');
$check($db->fetchOne('SELECT code_hash FROM xf_storm_minecraft_code WHERE user_id = ?', $user->user_id)
    === hash('sha256', $valid), 'The persisted code was not hashed');
$check($links->redeem($valid, $player, $name), 'A valid code did not create the link');
$check(!$links->redeem($valid, $player, $name), 'A spent code replayed');
$check($links->issue((int) $user->user_id) === null, 'A linked user received another code');
$check(
    $user->storm_minecraft_player['uuid'] === $player && $user->storm_minecraft_player['name'] === $name,
    'The native user entity omitted its verified Minecraft identity',
);

$second = $links->issue((int) $other->user_id);
$check(!$links->redeem($second, $player, 'OtherPlayer'), 'Another user claimed a linked UUID');
$check(
    $links->redeem($second, '22222222-2222-4222-8222-222222222222', 'OtherPlayer'),
    'A UUID conflict consumed the code',
);
echo "Verified native Minecraft account linking, code expiry, replay prevention and UUID exclusivity.\n";
