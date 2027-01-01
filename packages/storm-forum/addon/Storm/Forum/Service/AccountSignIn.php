<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Sign-in between the forum and the Storm account site.
 *
 * Off unless the bootstrap supplies an https origin and both keys, and the
 * installed add-on carries the session check. No deployed stage supplies them.
 */
final class AccountSignIn
{
    public const PROVIDER_ID = 'storm_account';
    public const PASS_SECONDS = 60;
    public const STAFF_REFUSAL = 'Staff must sign in with their forum password.';

    /** XenForo's own administrator and moderator groups, which Configuration.php manages. */
    private const STAFF_GROUPS = [3, 4];

    /** The first add-on version that carries the session check. Older data must not enable sign-in. */
    private const MINIMUM_VERSION = 4011870;

    private static bool $read = false;
    private static ?string $origin = null;

    /** @var array<string, int> */
    private static array $reported = [];

    /** The account site, or null while sign-in is off. Callers check this before anything touches the session. */
    public static function origin(): ?string
    {
        if (!self::$read) {
            self::$read = true;
            self::$origin = self::readOrigin();
        }
        return self::$origin;
    }

    public static function requireOrigin(): string
    {
        return self::origin() ?? throw new \LogicException('Storm account sign-in is not configured');
    }

    public static function clientSecret(): string
    {
        return self::key('STORM_FORUM_ACCOUNT_CLIENT_SECRET');
    }

    /**
     * Whether a member has any staff access, however they were given it.
     *
     * `is_staff` is only a badge an administrator can hide, and a permission can be
     * given to one member, to a group or in one forum without setting any flag.
     * XenForo marks which permissions are for moderators, so this reads that mark.
     */
    public static function isStaff(\XF\Entity\User $user): bool
    {
        if ($user->is_staff || $user->is_admin || $user->is_moderator) {
            return true;
        }
        $groups = array_values(array_unique(array_map(intval(...), [$user->user_group_id, ...$user->secondary_group_ids])));
        if (array_intersect(self::STAFF_GROUPS, $groups) !== []) {
            return true;
        }
        $marks = implode(',', array_fill(0, count($groups), '?'));
        $entries = [];
        $values = [];
        foreach (['xf_permission_entry' => 'allow', 'xf_permission_entry_content' => 'content_allow'] as $table => $allowed) {
            $entries[] = "SELECT 1 FROM {$table} AS entry
                INNER JOIN xf_permission AS permission ON (permission.permission_group_id = entry.permission_group_id AND permission.permission_id = entry.permission_id)
                LEFT JOIN xf_permission_interface_group AS shown ON (shown.interface_group_id = permission.interface_group_id)
                WHERE (entry.user_id = ? OR entry.user_group_id IN ({$marks})) AND entry.permission_value = '{$allowed}'
                AND (shown.is_moderator = 1 OR permission.permission_id = 'stormViewStaffStats')";
            array_push($values, $user->user_id, ...$groups);
        }
        foreach (['xf_admin', 'xf_moderator', 'xf_moderator_content'] as $table) {
            $entries[] = "SELECT 1 FROM {$table} WHERE user_id = ?";
            $values[] = $user->user_id;
        }
        return (bool) \XF::db()->fetchOne('SELECT EXISTS (' . implode(' UNION ALL ', $entries) . ')', $values);
    }

    /**
     * Checks everyone a Storm account could sign in as, and links the member the
     * account site names. Throws a message for the visitor when it refuses.
     *
     * @param int|null $memberId the forum member the account site has on record
     */
    public static function admit(string $subject, ?int $memberId): void
    {
        self::requireOrigin();
        $links = \XF::app()->finder('XF:UserConnectedAccount')
            ->where('provider', self::PROVIDER_ID)
            ->where('provider_key', $subject)
            ->fetch();
        $owners = [];
        foreach ($links as $link) {
            $owners[] = $link->user_id;
        }
        $visitor = \XF::visitor();
        $visitors = $visitor->user_id === 0 ? [] : [$visitor->user_id];
        $named = $memberId === null ? [] : [$memberId];
        foreach (array_unique([...$visitors, ...$named, ...$owners]) as $userId) {
            $user = \XF::app()->find('XF:User', $userId);
            if ($user === null) {
                throw new \XF\PrintableException('The forum account linked to this Storm account no longer exists.');
            }
            if (self::isStaff($user)) {
                throw new \XF\PrintableException(self::STAFF_REFUSAL);
            }
        }
        AccountSession::beginStormSignIn();
        if ($memberId === null) {
            foreach ($owners as $userId) {
                self::report($subject, $userId);
            }
            return;
        }
        $strangers = array_diff([...$visitors, ...$owners], $named);
        if ($strangers !== []) {
            throw new \XF\PrintableException('This Storm account is linked to a different forum account.');
        }
        if ($owners === []) {
            self::link($subject, $memberId);
        }
    }

    /**
     * Tells the account site which member a Storm account is linked to.
     *
     * The same report twice is safe, and one that fails here is sent again at the
     * next sign-in. Only a refusal stops the link.
     */
    public static function report(string $subject, int $userId): void
    {
        $key = "{$subject} {$userId}";
        $status = self::$reported[$key] ??= self::send(self::sign([
            'purpose' => 'storm-account-forum-link',
            'sub' => $subject,
            'forum_user_id' => $userId,
        ]));
        if ($status === 400 || $status === 409) {
            throw new \XF\PrintableException('The Storm account site refused this link. Unlink the other account first.');
        }
    }

    /** A pass proves one thing to one site: who is signed in to the forum in this browser. */
    public static function issuePass(\XF\Entity\User $user, string $state): string
    {
        return self::sign([
            'purpose' => 'storm-account-login',
            'state' => $state,
            'sub' => $user->user_id,
            'username' => $user->username,
        ]);
    }

    /** @param array<string, int|string> $claims */
    private static function sign(array $claims): string
    {
        $now = time();
        $payload = self::encode(json_encode([
            'iss' => self::forumUrl(),
            'aud' => self::requireOrigin(),
            'nonce' => bin2hex(random_bytes(16)),
            'iat' => $now,
            'exp' => $now + self::PASS_SECONDS,
            ...$claims,
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
        return $payload . '.' . self::encode(hash_hmac('sha256', $payload, self::key('STORM_FORUM_ACCOUNT_PASS_KEY'), true));
    }

    /** The HTTP status, or 0 when the account site did not answer. */
    private static function send(string $report): int
    {
        $context = stream_context_create(['http' => [
            'method' => 'POST', 'timeout' => 5, 'follow_location' => 0, 'ignore_errors' => true,
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => http_build_query(['report' => $report]),
        ]]);
        $url = self::requireOrigin() . '/oauth/forum-link';
        // PHP warns when nobody answers, and XenForo would turn that into an error page.
        set_error_handler(static fn(): bool => true, E_WARNING);
        try {
            $body = file_get_contents($url, false, $context, 0, 4096);
        } finally {
            restore_error_handler();
        }
        $answered = $body !== false
            && preg_match('#\AHTTP/\S+ (\d{3})(?: |$)#', $http_response_header[0] ?? '', $match) === 1;
        return $answered ? (int) $match[1] : 0;
    }

    /** The account site has already seen this member prove who they are, so this takes its word for the link. */
    private static function link(string $subject, int $userId): void
    {
        // The account site replaces the subject when a link ends, so an older one here is dead.
        $old = \XF::app()->finder('XF:UserConnectedAccount')
            ->where('provider', self::PROVIDER_ID)
            ->where('user_id', $userId)
            ->fetch();
        foreach ($old as $link) {
            $link->delete();
        }
        self::$reported["{$subject} {$userId}"] = 204;
        $link = \XF::app()->em()->create('XF:UserConnectedAccount');
        $link->bulkSet(['user_id' => $userId, 'provider' => self::PROVIDER_ID, 'provider_key' => $subject]);
        $link->save();
    }

    private static function forumUrl(): string
    {
        return rtrim(\XF::options()->boardUrl, '/');
    }

    private static function readOrigin(): ?string
    {
        $origin = self::bootstrap('STORM_FORUM_ACCOUNT_ORIGIN');
        if ($origin === null
            || self::bootstrap('STORM_FORUM_ACCOUNT_CLIENT_SECRET') === null
            || self::bootstrap('STORM_FORUM_ACCOUNT_PASS_KEY') === null) {
            return null;
        }
        $local = '#\Ahttp://127\.0\.0\.1:\d+\z#';
        $exact = preg_match('#\Ahttps://[a-z0-9-]+(?:\.[a-z0-9-]+)+\z#', $origin) === 1
            || (preg_match($local, $origin) === 1 && preg_match($local, self::forumUrl()) === 1);
        if (!$exact) {
            return null;
        }
        $installed = \XF::db()->fetchOne('SELECT version_id FROM xf_addon WHERE addon_id = ? AND active = 1', 'Storm/Forum');
        return is_numeric($installed) && (int) $installed >= self::MINIMUM_VERSION ? $origin : null;
    }

    public static function encode(string $bytes): string
    {
        return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
    }

    private static function key(string $name): string
    {
        $value = self::bootstrap($name);
        if ($value === null || strlen($value) < 32) {
            throw new \RuntimeException("Missing or short runtime credential: {$name}");
        }
        return $value;
    }

    private static function bootstrap(string $name): ?string
    {
        $value = getenv($name);
        return $value === false || $value === '' ? null : $value;
    }
}
