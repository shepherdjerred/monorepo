<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Remembers which sessions began with the forum password.
 *
 * Staff access needs that mark, so it does not matter when or how a member became
 * staff: a session from anything else was never marked and is treated as a guest.
 */
final class AccountSession
{
    private const MARK = 'stormPasswordLogin';
    private const PENDING = 'stormPasswordPending';
    private const COOKIE = 'password_login';

    /** As long as XenForo's own "Stay logged in" cookie. */
    private const COOKIE_SECONDS = 365 * 86400;

    /** How long someone has to finish two-step verification after their password. */
    private const PENDING_SECONDS = 900;

    /** Shorter than any password hash, longer than an empty record. */
    private const SHORTEST_STORED_PASSWORD = 40;

    private static bool $storm = false;

    /** Nothing from before a Storm sign-in may count towards the session it starts. */
    public static function beginStormSignIn(): void
    {
        self::$storm = true;
        \XF::session()->set(self::PENDING, null);
        if (\XF::visitor()->user_id === 0) {
            self::forget();
        }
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
        // XenForo asks for two-step again when a browser it does not trust comes back after staying logged in.
        if (self::beganWithPassword($user->user_id)) {
            return true;
        }
        return is_array($pending)
            && ($pending['user'] ?? null) === $user->user_id
            && is_int($pending['time'] ?? null)
            && $pending['time'] >= time() - self::PENDING_SECONDS;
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
        return self::applies()
            && $visitor->user_id !== 0
            && AccountSignIn::isStaff($visitor)
            && !self::beganWithPassword($visitor->user_id);
    }

    /**
     * Keyed with the stored password hash, so a new password ends it.
     *
     * Null without a password: what XenForo stores then is the same for everyone,
     * so a cookie made from it could be forged.
     */
    private static function proof(int $userId, int $expires): ?string
    {
        $stored = \XF::db()->fetchOne(
            "SELECT data FROM xf_user_authenticate WHERE user_id = ? AND scheme_class <> 'XF:NoPassword'",
            $userId,
        );
        if (!is_string($stored) || strlen($stored) < self::SHORTEST_STORED_PASSWORD) {
            return null;
        }
        $key = $stored . AccountSignIn::clientSecret();
        return hash_hmac('sha256', "storm-forum-password-login {$userId} {$expires}", $key);
    }

    private static function applies(): bool
    {
        return AccountSignIn::origin() !== null && \XF::app() instanceof \XF\Pub\App;
    }
}
