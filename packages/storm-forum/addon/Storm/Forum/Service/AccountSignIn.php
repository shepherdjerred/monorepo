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
    private const SHORTEST_KEY = 32;
    public const STAFF_REFUSAL = 'Staff must sign in with their forum password.';

    public const NOT_CONFIGURED = 'Storm account sign-in is not configured, so it cannot be switched on. The forum needs the account site\'s address and both keys, each at least 32 characters long.';

    /** Set at the first Storm sign-in and never cleared, in XenForo's registry. */
    private const USED = 'stormAccountUsed';

    private const CONNECT_FIRST = 'Log in with your forum password, then connect your Storm account on your "Connected accounts" page. You only need to do this once.';
    public const START_AGAIN = 'That took too long. Start again with the Storm account button. Nothing has been created or connected.';
    private const MEANWHILE = ' Try again in a few minutes, or log in with your forum password. If you never set one, request one by email from the login page.';
    public const NO_ANSWER = 'The Storm account site did not answer, so you are not logged in.' . self::MEANWHILE;
    private const NOT_CONFIRMED = 'The Storm account site did not confirm this link, so you are not logged in.' . self::MEANWHILE;
    private const PASSWORD_FIRST = 'Request a forum password under "Password and security" before you connect a Storm account.';

    /** The account site has exactly this link. */
    private const ACCEPTED = 204;

    /** The account site says this link must not exist. */
    private const REFUSED = [400, 409];

    /** XenForo's own administrator and moderator groups, which Configuration.php manages. */
    private const STAFF_GROUPS = [3, 4];

    /** The first add-on version that carries the session check and tells the account site when sessions end. Older data must not enable sign-in. */
    private const MINIMUM_VERSION = 4012070;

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

    /**
     * Whether members see the sign-in: it is configured, and its provider is enabled.
     *
     * The account site's removal page answers only after its own switch is on, and
     * the provider is enabled after that and disabled before it. Everything that
     * protects members goes by origin() alone.
     */
    public static function isOffered(): bool
    {
        if (self::origin() === null) {
            return false;
        }
        $provider = \XF::app()->find('XF:ConnectedAccountProvider', self::PROVIDER_ID);
        return $provider !== null && self::isSwitchedOn($provider);
    }

    /** What an administrator chose, whether or not the forum has its settings. */
    public static function isSwitchedOn(\XF\Entity\ConnectedAccountProvider $provider): bool
    {
        return ($provider->options['enabled'] ?? '') === '1';
    }

    public static function requireOrigin(): string
    {
        return self::origin() ?? throw new \LogicException('Storm account sign-in is not configured');
    }

    /**
     * Whether any session may have come from a Storm account.
     *
     * Those sessions outlive the sign-in, so this stays true after it is switched off.
     */
    public static function everUsed(): bool
    {
        return self::origin() !== null || (bool) \XF::app()->registry()->get(self::USED);
    }

    public static function clientSecret(): string
    {
        return self::key('STORM_FORUM_ACCOUNT_CLIENT_SECRET');
    }

    public static function hasClientSecret(): bool
    {
        return self::bootstrap('STORM_FORUM_ACCOUNT_CLIENT_SECRET') !== null;
    }

    /** Where a member takes their forum user off a Storm account, even a stranger's. Needs a forum password login. */
    public static function removalUrl(): string
    {
        return self::requireOrigin() . '/accounts/forum/remove';
    }

    /**
     * Whether a member has any staff access, however they were given it.
     *
     * `is_staff` is only a badge an administrator can hide, and a permission can be
     * given to one member, to a group or in one forum without setting any flag.
     * XenForo marks which permissions are for moderators, so this reads that mark.
     * Seeing a staff forum, or other people's threads in a private one, counts too.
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
        $nodes = self::staffNodes();
        $nodeMarks = implode(',', array_fill(0, count($nodes), '?'));
        $entries[] = "SELECT 1 FROM xf_permission_entry_content WHERE content_type = 'node' AND content_id IN ({$nodeMarks})
            AND (user_id = ? OR user_group_id IN ({$marks})) AND permission_id IN ('viewNode', 'viewOthers') AND permission_value = 'content_allow'";
        array_push($values, ...$nodes, ...[$user->user_id, ...$groups]);
        foreach (['xf_admin', 'xf_moderator', 'xf_moderator_content'] as $table) {
            $entries[] = "SELECT 1 FROM {$table} WHERE user_id = ?";
            $values[] = $user->user_id;
        }
        return (bool) \XF::db()->fetchOne('SELECT EXISTS (' . implode(' UNION ALL ', $entries) . ')', $values);
    }

    /**
     * The forums that hold what only staff may read.
     *
     * @return non-empty-list<int>
     */
    private static function staffNodes(): array
    {
        $map = \XF::app()->registry()->get('stormForumMap');
        $definitions = RequiredFile::jsonArray('/opt/storm-forum/config/forum.json')['nodes'] ?? null;
        $nodes = [];
        foreach (is_array($definitions) ? $definitions : [] as $definition) {
            if (!is_array($definition) || !in_array($definition['access'] ?? null, ['author-staff', 'staff'], true)) {
                continue;
            }
            $key = is_string($definition['key'] ?? null) ? $definition['key'] : '';
            $nodes[] = HistoryRecords::id(is_array($map) ? $map["node:{$key}"] ?? null : null)
                ?? throw new \RuntimeException("Staff forum is not configured: {$key}");
        }
        return $nodes === [] ? throw new \RuntimeException('No staff forum is configured') : $nodes;
    }

    /**
     * Checks everyone a Storm account could sign in as. Throws a message for the
     * visitor when it refuses.
     *
     * It never links anyone. A new link takes the forum password, which XenForo asks
     * a member who is logged in for, so a stolen forum login cannot leave a way back in.
     *
     * XenForo keeps the account site's answer in the session for as long as that
     * lasts, so the answer alone proves nothing: the link may have been removed
     * since. Every sign-in through a link asks the account site again.
     *
     * @param int|null $memberId the forum member the account site had on record when it answered
     */
    public static function admit(string $subject, ?int $memberId): void
    {
        try {
            self::check($subject, $memberId);
        } catch (\XF\PrintableException $refusal) {
            AccountSession::forgetAnswer();
            throw $refusal;
        }
    }

    private static function check(string $subject, ?int $memberId): void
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
        $registry = \XF::app()->registry();
        if ((bool) $registry->get(self::USED) === false) {
            $registry->set(self::USED, true);
        }
        AccountSession::beginStormSignIn();
        if ($owners === [] ? !AccountSession::canStillLink() : !AccountSession::justAnswered()) {
            throw new \XF\PrintableException(self::START_AGAIN);
        }
        if ($visitors !== [] && $owners === [] && AccountSession::storedPassword($visitor->user_id) === null) {
            throw new \XF\PrintableException(self::PASSWORD_FIRST);
        }
        if ($memberId !== null) {
            if (array_diff([...$visitors, ...$owners], $named) !== []) {
                throw new \XF\PrintableException('This Storm account is linked to a different forum account.');
            }
            if ($owners === [] && $visitors === []) {
                throw new \XF\PrintableException(self::CONNECT_FIRST);
            }
        }
        foreach ($owners as $userId) {
            // The account site never heard of this link, so its owner could not have seen or removed it there.
            // Someone who joined with Storm has no password to confirm it with, and nobody else could have made it.
            if ($memberId === null && AccountSession::storedPassword($userId) !== null) {
                throw new \XF\PrintableException(self::CONNECT_FIRST);
            }
            if (self::report($subject, $userId) !== self::ACCEPTED) {
                throw new \XF\PrintableException(self::NOT_CONFIRMED);
            }
        }
    }

    /**
     * Tells the account site about a new link. Runs once the link is saved, so a slow account site cannot hold the database.
     */
    public static function announce(string $subject, int $userId): void
    {
        $link = self::findLink($subject, $userId);
        $user = \XF::app()->find('XF:User', $userId);
        if ($link === null || $user === null) {
            return;
        }
        if (in_array(self::report($subject, $userId), self::REFUSED, true)) {
            $link->delete();
            // XenForo still has the link in memory here, so it leaves its copy on the profile.
            $profile = $user->Profile;
            if ($profile !== null) {
                $profile->connected_accounts = array_diff_key($profile->connected_accounts, [self::PROVIDER_ID => '']);
                $profile->save();
            }
            return;
        }
    }

    /**
     * Queues the email about a new link together with the link, so it cannot be lost
     * if this page dies. The job sends nothing if the link is gone again by then.
     */
    public static function queueNotice(string $subject, int $userId): void
    {
        $user = \XF::app()->find('XF:User', $userId);
        // Someone who is still joining has just chosen this, and may have typed a stranger's address.
        if ($user === null || in_array($user->user_state, ['email_confirm', 'moderated'], true)) {
            return;
        }
        \XF::app()->jobManager()->enqueueUnique("stormAccountLinked{$userId}", 'Storm\Forum:AccountLinked', ['subject' => $subject, 'user' => $userId], false);
    }

    public static function sendNotice(string $subject, int $userId): void
    {
        $user = \XF::app()->find('XF:User', $userId);
        if ($user === null || self::findLink($subject, $userId) === null) {
            return;
        }
        $mail = \XF::mailer()->newMail();
        $mail->setToUser($user);
        $mail->setTemplate('storm_account_linked');
        $mail->send();
    }

    private static function findLink(string $subject, int $userId): ?\XF\Entity\UserConnectedAccount
    {
        return \XF::app()->finder('XF:UserConnectedAccount')
            ->where('provider', self::PROVIDER_ID)
            ->where('provider_key', $subject)
            ->where('user_id', $userId)
            ->fetchOne();
    }

    /**
     * Asks the account site to record this link, or to confirm it still has it.
     * The same report twice is safe. Returns the HTTP status, or 0 without an answer.
     */
    private static function report(string $subject, int $userId): int
    {
        $status = self::$reported["{$subject} {$userId}"] ??= self::send('/oauth/forum-link', self::sign([
            'purpose' => 'storm-account-forum-link',
            'sub' => $subject,
            'forum_user_id' => $userId,
        ]));
        if ($status !== self::ACCEPTED) {
            $answer = $status === 0 ? 'no answer' : "HTTP {$status}";
            ErrorBoundary::record(__METHOD__, new \RuntimeException("The Storm account site did not accept a link report: {$answer}"), __FILE__, __LINE__);
        }
        return $status;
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

    /**
     * @param array<string, int|string> $claims
     * @param int|null $now set only in tests, like the nonce
     */
    public static function sign(array $claims, ?int $now = null, ?string $nonce = null): string
    {
        $now ??= time();
        $payload = self::encode(json_encode([
            'iss' => self::forumUrl(),
            'aud' => self::requireOrigin(),
            'nonce' => $nonce ?? bin2hex(random_bytes(16)),
            'iat' => $now,
            'exp' => $now + self::PASS_SECONDS,
            ...$claims,
        ], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES));
        return $payload . '.' . self::encode(hash_hmac('sha256', $payload, self::key('STORM_FORUM_ACCOUNT_PASS_KEY'), true));
    }

    /** The HTTP status, or 0 when the account site did not answer. */
    public static function send(string $path, string $report): int
    {
        $context = stream_context_create(['http' => [
            'method' => 'POST', 'timeout' => 5, 'follow_location' => 0, 'ignore_errors' => true,
            'header' => "Content-Type: application/x-www-form-urlencoded\r\n",
            'content' => http_build_query(['report' => $report]),
        ]]);
        $url = self::requireOrigin() . $path;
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

    /**
     * Forgets links from before the account site replaced the subject. A live one
     * costs the member their forum password once to make again.
     */
    public static function dropLinks(int $userId): void
    {
        $old = \XF::app()->finder('XF:UserConnectedAccount')
            ->where('provider', self::PROVIDER_ID)
            ->where('user_id', $userId)
            ->fetch();
        foreach ($old as $link) {
            $link->delete();
        }
    }

    private static function forumUrl(): string
    {
        return rtrim(\XF::options()->boardUrl, '/');
    }

    private static function readOrigin(): ?string
    {
        $origin = self::bootstrap('STORM_FORUM_ACCOUNT_ORIGIN');
        if ($origin === null
            || strlen(self::bootstrap('STORM_FORUM_ACCOUNT_CLIENT_SECRET') ?? '') < self::SHORTEST_KEY
            || strlen(self::bootstrap('STORM_FORUM_ACCOUNT_PASS_KEY') ?? '') < self::SHORTEST_KEY) {
            return null;
        }
        $local = '#\Ahttp://127\.0\.0\.1:\d+\z#';
        $localForum = '#\Ahttps?://127\.0\.0\.1:\d+\z#';
        $exact = preg_match('#\Ahttps://[a-z0-9-]+(?:\.[a-z0-9-]+)+\z#', $origin) === 1
            || (preg_match($local, $origin) === 1 && preg_match($localForum, self::forumUrl()) === 1);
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
        if ($value === null || strlen($value) < self::SHORTEST_KEY) {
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
