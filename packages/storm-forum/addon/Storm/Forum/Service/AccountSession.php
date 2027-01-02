<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Remembers which sessions began with the forum password, or a passkey added with it.
 *
 * Staff access needs that mark, so it does not matter when or how a member became
 * staff: a session from anything else was never marked and is treated as a guest.
 */
final class AccountSession
{
    private const MARK = 'stormPasswordLogin';
    private const PENDING = 'stormPasswordPending';
    private const ANSWERED = 'stormAnswered';
    private const COOKIE = 'password_login';

    /** As long as XenForo's own "Stay logged in" cookie. */
    private const COOKIE_SECONDS = 365 * 86400;

    /** How long someone has to finish two-step verification after their password. */
    private const PENDING_SECONDS = 900;

    /** Shorter than any password hash, longer than an empty record. */
    private const SHORTEST_STORED_PASSWORD = 40;

    /** A minute less than the account site accepts a new link for after it has asked for proof. */
    private const LINK_SECONDS = 29 * 60;

    /** A sign-in through a link follows the answer at once, so an older one is a session that was kept. */
    private const SIGN_IN_SECONDS = 60;

    private const END_OTHERS_SECONDS = 60;

    private static bool $storm = false;
    private static bool $endingOthers = false;

    /** Nothing from before a Storm sign-in may count towards the session it starts. */
    public static function beginStormSignIn(): void
    {
        self::$storm = true;
        \XF::session()->set(self::PENDING, null);
        if (\XF::visitor()->user_id === 0) {
            self::forget();
        }
    }

    /** XenForo keeps the account site's answer in the session, so this notes when it came. */
    public static function stormAnswered(): void
    {
        \XF::session()->set(self::ANSWERED, time());
    }

    /** Once refused, an answer counts for nothing, however often XenForo reads it again. */
    public static function forgetAnswer(): void
    {
        \XF::session()->set(self::ANSWERED, null);
    }

    public static function canStillLink(): bool
    {
        return self::answeredWithin(self::LINK_SECONDS);
    }

    public static function justAnswered(): bool
    {
        return self::answeredWithin(self::SIGN_IN_SECONDS);
    }

    private static function answeredWithin(int $seconds): bool
    {
        $answered = \XF::session()->get(self::ANSWERED);
        return is_int($answered) && $answered >= time() - $seconds;
    }

    public static function passwordAccepted(int $userId): void
    {
        if (self::applies() && !self::$storm) {
            \XF::session()->set(self::PENDING, ['user' => $userId, 'time' => time()]);
        }
    }

    /** Whether the sign-in about to complete followed this member's password. Call once: signing in clears the session. */
    public static function takePasswordProof(\XF\Entity\User $user): bool
    {
        if (!self::applies()) {
            return false;
        }
        $pending = \XF::session()->get(self::PENDING);
        \XF::session()->set(self::PENDING, null);
        if (self::$storm) {
            return false;
        }
        if (self::usedPasskey($user->user_id)) {
            return true;
        }
        // XenForo asks for two-step again when a browser it does not trust comes back after staying logged in.
        if (self::beganWithPassword($user->user_id)) {
            return true;
        }
        return is_array($pending)
            && ($pending['user'] ?? null) === $user->user_id
            && is_int($pending['time'] ?? null)
            && $pending['time'] >= time() - self::PENDING_SECONDS;
    }

    /**
     * Whether the login form is completing with a passkey, which XenForo has checked by now.
     *
     * It counts like the password because adding one takes the password. Members
     * without a password cannot add one: see AccountPages.
     */
    private static function usedPasskey(int $userId): bool
    {
        $request = \XF::app()->request();
        return trim($request->getRoutePath(), '/') === 'login/login'
            && $request->filter('webauthn_payload', 'str') !== ''
            && self::storedPassword($userId) !== null;
    }

    /** Runs once a sign-in of any kind has passed every step. */
    public static function completed(\XF\Entity\User $user, bool $proven, bool $remember): void
    {
        self::forget();
        if (!$proven) {
            return;
        }
        \XF::session()->set(self::MARK, $user->user_id);
        $expires = time() + self::COOKIE_SECONDS;
        $proof = $remember ? self::proof($user->user_id, $expires) : null;
        if ($proof !== null) {
            \XF::app()->response()->setCookie(self::COOKIE, "{$expires}.{$proof}", self::COOKIE_SECONDS);
        }
    }

    public static function forget(): void
    {
        if (self::applies()) {
            \XF::session()->set(self::MARK, null);
            \XF::app()->response()->setCookie(self::COOKIE, false);
        }
    }

    /** Whether this browser gave the member's forum password, now or when it chose to stay logged in. */
    public static function beganWithPassword(int $userId): bool
    {
        $session = \XF::session();
        if ($session->get(self::MARK) === $userId) {
            return true;
        }
        $cookie = \XF::app()->request()->getCookie(self::COOKIE);
        if (!is_string($cookie) || preg_match('/\A(\d{1,10})\.([0-9a-f]{64})\z/', $cookie, $match) !== 1) {
            return false;
        }
        $expires = (int) $match[1];
        $proof = self::proof($userId, $expires);
        if ($expires <= time() || $proof === null || !hash_equals($proof, $match[2])) {
            return false;
        }
        $session->set(self::MARK, $userId);
        return true;
    }

    public static function refuses(\XF\Entity\User $visitor): bool
    {
        return $visitor->user_id !== 0
            && self::applies()
            && AccountSignIn::isStaff($visitor)
            && !self::beganWithPassword($visitor->user_id);
    }

    /** Null without a password. What XenForo stores then is the same for everyone. */
    public static function storedPassword(int $userId): ?string
    {
        $stored = \XF::db()->fetchOne(
            "SELECT data FROM xf_user_authenticate WHERE user_id = ? AND scheme_class <> 'XF:NoPassword'",
            $userId,
        );
        return is_string($stored) && strlen($stored) >= self::SHORTEST_STORED_PASSWORD ? $stored : null;
    }

    /** Keyed with the stored password hash, so a new password ends it. Null without one, as it could be forged, and without the key. */
    private static function proof(int $userId, int $expires): ?string
    {
        $stored = self::storedPassword($userId);
        if ($stored === null || !AccountSignIn::hasClientSecret()) {
            return null;
        }
        $key = $stored . AccountSignIn::clientSecret();
        return hash_hmac('sha256', "storm-forum-password-login {$userId} {$expires}", $key);
    }

    /** Before a password changes: whether this browser already proved the old one. */
    public static function isProvenVisitor(int $userId): bool
    {
        return self::applies() && \XF::visitor()->user_id === $userId && self::beganWithPassword($userId);
    }

    /** After a proven member changes their own password, so this browser counts for the new one as well. */
    public static function passwordChanged(int $userId): void
    {
        $session = \XF::session();
        $session->set(self::MARK, $userId);
        $expires = time() + self::COOKIE_SECONDS;
        $proof = is_string(\XF::app()->request()->getCookie(self::COOKIE)) ? self::proof($userId, $expires) : null;
        if ($proof !== null) {
            \XF::app()->response()->setCookie(self::COOKIE, "{$expires}.{$proof}", self::COOKIE_SECONDS);
        }
    }

    /**
     * Ends every other session and "Stay logged in" of a proven visitor.
     *
     * XenForo ends a session that is older than the member's last password change,
     * so this moves that date. This browser then logs out and in again, because a
     * plain second login keeps the session's ID, which may have been copied. Without
     * changeUser() that leaves a guest, as this request began signed in.
     *
     * Each time also queues a message for the account site, so a member can do it
     * once a minute. Returns false when that is too soon: a new password in that
     * time has ended the same sessions.
     */
    public static function endOthers(\XF\Entity\User $user, \XF\ControllerPlugin\Login $login): bool
    {
        $lock = "storm-end-others-{$user->user_id}";
        if (!(bool) \XF::db()->fetchOne('SELECT GET_LOCK(?, 0)', $lock)) {
            return false;
        }
        try {
            $last = \XF::db()->fetchOne('SELECT password_date FROM xf_user_profile WHERE user_id = ?', $user->user_id);
            if (!is_numeric($last) || (int) $last > time() - self::END_OTHERS_SECONDS) {
                return false;
            }
            self::signOutOthers($user, $login);
            return true;
        } finally {
            \XF::db()->query('SELECT RELEASE_LOCK(?)', $lock);
        }
    }

    private static function signOutOthers(\XF\Entity\User $user, \XF\ControllerPlugin\Login $login): void
    {
        $stays = \XF::app()->request()->getCookie('user') !== false;
        $profile = $user->Profile ?? throw new \RuntimeException('The member has no profile');
        $profile->password_date = max(time(), $profile->password_date + 1);
        self::$endingOthers = true;
        try {
            $profile->save();
        } finally {
            self::$endingOthers = false;
        }
        \XF::db()->query('DELETE FROM xf_user_remember WHERE user_id = ?', $user->user_id);
        $login->logoutVisitor();
        \XF::session()->changeUser($user);
        self::passwordAccepted($user->user_id);
        $login->completeLogin($user, $stays);
    }

    /** Whether the member's password date is moving without a new password. */
    public static function isEndingOthers(): bool
    {
        return self::$endingOthers;
    }

    private static function applies(): bool
    {
        return \XF::app() instanceof \XF\Pub\App && AccountSignIn::everUsed();
    }
}
