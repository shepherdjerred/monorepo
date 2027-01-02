<?php

declare(strict_types=1);

// Made-up members for the Storm account sign-in cases. Runs only in the disposable
// forum, from its directory.
$forum = getcwd();
require $forum . '/src/XF.php';
XF::start((string) $forum);
set_exception_handler(static function (Throwable $error): void {
    fwrite(STDERR, (string) $error . "\n");
    exit(1);
});
$given = $_SERVER['argv'] ?? null;
$arguments = array_slice(array_values(array_filter(is_array($given) ? $given : [], is_string(...))), 1);
$app = XF::setupApp(($arguments[0] ?? '') === 'public' ? 'XF\Pub\App' : 'XF\Cli\App');
if ($app instanceof XF\Cli\App) {
    $app->start();
}
$db = $app->db();
$argument = static fn(int $index): string => $arguments[$index] ?? throw new InvalidArgumentException("Missing argument {$index}");
$provider = Storm\Forum\Service\AccountSignIn::PROVIDER_ID;
$find = static fn(string $name) => $app->finder('XF:User')->where('username', $name)->fetchOne()
    ?? throw new RuntimeException("No such fixture member: {$name}");
$link = static function (int $userId, string $key) use ($app, $provider): void {
    $link = $app->em()->create('XF:UserConnectedAccount');
    $link->bulkSet(['user_id' => $userId, 'provider' => $provider, 'provider_key' => $key]);
    $link->save();
};
// A permission in one forum, for a member or a group. Nothing in the forum's own code runs for this one.
$grant = static function () use ($db, $find, $argument): bool {
    $holder = $argument(1);
    $db->query(
        "INSERT INTO xf_permission_entry_content (content_type, content_id, user_group_id, user_id, permission_group_id, permission_id, permission_value, permission_value_int)
            SELECT 'node', node_id, ?, ?, ?, ?, 'content_allow', 0 FROM xf_node WHERE node_name = ?
            ON DUPLICATE KEY UPDATE permission_value = 'content_allow'",
        [ctype_digit($holder) ? (int) $holder : 0, ctype_digit($holder) ? 0 : $find($holder)->user_id, $argument(2), $argument(3), $argument(4)],
    );
    return true;
};
/** @var array<string, callable(): mixed> $commands */
$commands = [
    'setup' => static function () use ($app, $link, $arguments): array {
        $app->repository('XF:Option')->updateOption('boardUrl', 'http://127.0.0.1:18796');
        $app->repository('XF:Option')->updateOption('captcha', '');
        $app->repository('XF:Option')->updateOption('registrationTimer', 0);
        $ids = [];
        foreach (array_slice($arguments, 1) as $name) {
            $user = $app->repository('XF:User')->setupBaseUser();
            $user->setOption('admin_edit', true);
            $user->bulkSet(['username' => $name, 'email' => strtolower($name) . '@example.com', 'user_state' => 'valid']);
            $user->Auth->setPassword((string) getenv('FIXTURE_PASSWORD'));
            $user->save();
            $link((int) $user->user_id, 'sub-' . $name);
            $ids[$name] = (int) $user->user_id;
        }
        return $ids;
    },
    'provider' => static fn(): array => [
        'rows' => $db->fetchAll("SELECT provider_id, provider_class, options FROM xf_connected_account_provider WHERE provider_class LIKE 'Storm%'"),
        'version' => $db->fetchOne('SELECT version_id FROM xf_addon WHERE addon_id = ?', 'Storm/Forum'),
    ],
    // As the last version before the add-on brought its own provider left the forum.
    // XenForo offers an upgrade only if the recorded file hash differs too.
    'before-upgrade' => static function () use ($db, $provider, $argument): bool {
        if ($argument(1) === 'without') {
            $db->delete('xf_connected_account_provider', 'provider_id = ?', $provider);
        }
        return $db->update('xf_addon', ['version_id' => 4012070, 'json_hash' => ''], 'addon_id = ?', 'Storm/Forum') === 1;
    },
    'flag' => static function () use ($find, $argument, $arguments): bool {
        $user = $find($argument(1));
        $user->setOption('admin_edit', true);
        $user->bulkSet([$argument(2) => ($arguments[3] ?? '1') === '1']);
        $user->save();
        return true;
    },
    // As if the password had last changed this many seconds ago.
    'age-password' => static function () use ($db, $find, $argument): bool {
        $db->update('xf_user_profile', ['password_date' => time() - (int) $argument(2)], 'user_id = ?', $find($argument(1))->user_id);
        return true;
    },
    'set' => static function () use ($find, $argument): bool {
        $user = $find($argument(1));
        $user->setOption('admin_edit', true);
        $user->bulkSet([$argument(2) => $argument(3)]);
        $user->save();
        return true;
    },
    // A new password from an administrator, or one that is never saved.
    'new-password' => static function () use ($db, $find, $argument): bool {
        $auth = $find($argument(1))->Auth;
        $db->beginTransaction();
        $auth->setPassword($argument(2));
        $auth->save();
        if ($argument(3) === 'keep') {
            $db->commit();
        } else {
            $db->rollback();
        }
        return true;
    },
    // The same password as a weaker hash, which XenForo replaces at the next login. Returns what is stored.
    'weaken-hash' => static function () use ($db, $find, $argument): bool {
        $hash = password_hash((string) getenv('FIXTURE_PASSWORD'), PASSWORD_BCRYPT, ['cost' => 4]);
        $db->update('xf_user_authenticate', ['data' => serialize(['hash' => $hash])], 'user_id = ?', $find($argument(1))->user_id);
        return true;
    },
    'stored-password' => static fn(): ?string => Storm\Forum\Service\AccountSession::storedPassword($find($argument(1))->user_id),
    // Makes every waiting message due now. Returns how many there are.
    'hurry' => static function () use ($db): int {
        $db->query("UPDATE xf_job SET trigger_date = 0 WHERE unique_key LIKE 'stormSessionsEnded%'");
        return count($db->fetchAll("SELECT job_id FROM xf_job WHERE unique_key LIKE 'stormSessionsEnded%'"));
    },
    'group' => static function () use ($app, $find, $argument): bool {
        $app->service('XF:User\UserGroupChange')
            ->addUserGroupChange($find($argument(1))->user_id, 'fixture-staff', [(int) $argument(2)]);
        return true;
    },
    // Passkeys need the forum to be on https.
    'board-url' => static function () use ($app, $argument): bool {
        $app->repository('XF:Option')->updateOption('boardUrl', $argument(1));
        return true;
    },
    'refusal' => static fn(): ?string => XF::asVisitor(
        $find($argument(1)),
        static fn(): ?string => Storm\Forum\Service\AccountPages::refusal($argument(2), ''),
    ),
    'new-group' => static function () use ($app, $argument): int {
        $group = $app->em()->create('XF:UserGroup');
        $group->bulkSet(['title' => $argument(1)]);
        $group->save();
        return (int) $group->getEntityId();
    },
    'no-password' => static function () use ($find, $argument): bool {
        $auth = $find($argument(1))->Auth;
        $auth->setNoPassword();
        return $auth->save();
    },
    // The "stay logged in" cookie an attacker would make for a member without a password.
    'forge-stay' => static function () use ($db, $find, $argument): string {
        $userId = $find($argument(1))->user_id;
        $expires = time() + 86400;
        $stored = $db->fetchOne('SELECT data FROM xf_user_authenticate WHERE user_id = ?', $userId);
        $key = (is_string($stored) ? $stored : '') . getenv('STORM_FORUM_ACCOUNT_CLIENT_SECRET');
        return $expires . '.' . hash_hmac('sha256', "storm-forum-password-login {$userId} {$expires}", $key);
    },
    'forum-permission' => $grant,
    // Whether the member would be staff with that permission. Changes nothing.
    'staff-with' => static function () use ($db, $find, $argument, $grant): bool {
        $db->beginTransaction();
        try {
            $grant();
            return Storm\Forum\Service\AccountSignIn::isStaff($find($argument(5)));
        } finally {
            $db->rollback();
        }
    },
    'contexts' => static function () use ($find, $argument): array {
        $visitor = $find($argument(1));
        $asMember = XF::asVisitor($visitor, static fn(): string => XF::visitor()->username);
        Storm\Forum\Listener::visitorSetup($visitor);
        return ['command' => $visitor->username, 'asMember' => $asMember];
    },
    // In the public app, which has not started, so it has no session.
    'public' => static function () use ($find, $argument): array {
        $visitor = $find($argument(1));
        Storm\Forum\Listener::visitorSetup($visitor);
        return ['visitor' => $visitor->username, 'origin' => Storm\Forum\Service\AccountSignIn::origin()];
    },
    'origin' => static function () use ($db, $arguments): ?string {
        $db->beginTransaction();
        try {
            if (isset($arguments[1])) {
                $db->update('xf_addon', ['version_id' => (int) $arguments[1]], 'addon_id = ?', 'Storm/Forum');
            }
            return Storm\Forum\Service\AccountSignIn::origin();
        } finally {
            $db->rollback();
        }
    },
    'link' => static function () use ($find, $link, $argument): bool {
        $link((int) $find($argument(1))->user_id, $argument(2));
        return true;
    },
    // Moves the time of the account site's answer back in every session, by this many seconds.
    'age-answer' => static function () use ($db, $argument): int {
        $changed = 0;
        foreach ($db->fetchAll("SELECT session_id, session_data FROM xf_session WHERE session_data LIKE '%stormAnswered%'") as $row) {
            [$id, $data] = [$row['session_id'] ?? null, $row['session_data'] ?? null];
            if (!is_string($id) || !is_string($data)) {
                continue;
            }
            $aged = preg_replace_callback('/(stormAnswered";i:)(\d{10})/', static fn(array $match): string => $match[1] . ((int) $match[2] - (int) $argument(1)), $data);
            $changed += $db->update('xf_session', ['session_data' => $aged], 'session_id = ?', $id);
        }
        return $changed;
    },
    'unlink' => static function () use ($app, $find, $argument): bool {
        foreach ($app->finder('XF:UserConnectedAccount')->where('user_id', $find($argument(1))->user_id)->fetch() as $link) {
            $link->delete();
        }
        return true;
    },
    'show' => static fn(): array => [
        'user' => array_first($db->fetchAll('SELECT user_id, username, email, user_state, is_banned, is_staff, is_admin, is_moderator FROM xf_user WHERE username = ?', $argument(1))),
        'links' => $db->fetchAll(
            'SELECT c.provider_key FROM xf_user_connected_account AS c INNER JOIN xf_user AS u ON (u.user_id = c.user_id) WHERE u.username = ? AND c.provider = ?',
            [$argument(1), $provider],
        ),
        'profile' => $db->fetchAll(
            'SELECT p.connected_accounts FROM xf_user_profile AS p INNER JOIN xf_user AS u ON (u.user_id = p.user_id) WHERE u.username = ?',
            $argument(1),
        ),
    ],
];
$command = $commands[$argument(0)] ?? throw new InvalidArgumentException('Unknown fixture command');
echo json_encode($command(), JSON_THROW_ON_ERROR) . "\n";
