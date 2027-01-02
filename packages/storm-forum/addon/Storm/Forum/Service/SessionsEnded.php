<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Tells the account site to end the Storm sessions that began with a forum user.
 *
 * The message is saved in XenForo's job queue with the change itself, and a job
 * sends it later, so a slow or missing account site never holds up the forum.
 * The same message twice is safe there.
 *
 * XenForo runs none of this for rows that are changed straight in the database.
 */
final class SessionsEnded
{
    public const BANNED = 'banned';
    public const PASSWORD_CHANGED = 'password_changed';
    public const DISABLED = 'disabled';
    public const SIGNED_OUT = 'signed_out';
    public const DELETED = 'deleted';

    /** An hour longer than the account site keeps a session that began with a forum user. */
    private const GIVE_UP_SECONDS = 13 * 3600;
    private const FIRST_WAIT = 60;
    private const LONGEST_WAIT = 600;

    /** After this many failures, about 15 minutes, someone should look. */
    private const REPORTED_TRY = 5;

    /** The account site has ended them, or had none. */
    private const DONE = 204;

    /** Set when nobody answers, so a queue of messages waits for one timeout and not for each. */
    private static bool $silent = false;

    public static function queue(int $userId, string $reason): void
    {
        if (AccountSignIn::origin() === null) {
            return;
        }
        // A key of its own: replacing a message while it is being sent would lose the new one.
        $key = 'stormSessionsEnded' . bin2hex(random_bytes(8));
        \XF::app()->jobManager()->enqueueUnique($key, 'Storm\Forum:SessionsEnded', [
            'user' => $userId,
            'reason' => $reason,
            'through' => time(),
            'tries' => 0,
        ], false);
    }

    /**
     * Sends one message. Returns when to try again, or null when it is finished.
     *
     * Every answer but 204 is tried again. A 404 can be an older account site, and
     * a 400 a wrong clock or key. Only the time it happened stays the same.
     *
     * @param int $tries how often this has failed before
     */
    public static function deliver(int $userId, string $reason, int $through, int $tries): ?int
    {
        $answer = self::send($userId, $reason, $through);
        if ($answer === self::DONE) {
            return null;
        }
        $failures = $tries + 1;
        $next = time() + min(self::LONGEST_WAIT, self::FIRST_WAIT << min($tries, 10));
        $givesUp = $next > $through + self::GIVE_UP_SECONDS;
        if ($givesUp || $failures === self::REPORTED_TRY) {
            $outcome = $givesUp ? 'was never told' : 'has not been told yet';
            $last = $answer === 0 ? 'no answer' : "HTTP {$answer}";
            ErrorBoundary::record(__METHOD__, new \RuntimeException("The Storm account site {$outcome} that forum sessions ended: {$last}"), __FILE__, __LINE__);
        }
        return $givesUp ? null : $next;
    }

    private static function send(int $userId, string $reason, int $through): int
    {
        // Sign-in may have been switched off since. It may come back before this is too old.
        if (self::$silent || AccountSignIn::origin() === null) {
            return 0;
        }
        $status = AccountSignIn::send('/login/forum/ended', self::message($userId, $reason, $through, time(), bin2hex(random_bytes(16))));
        self::$silent = $status === 0;
        return $status;
    }

    public static function message(int $userId, string $reason, int $through, int $now, string $nonce): string
    {
        return AccountSignIn::sign([
            'purpose' => 'storm-account-forum-ended',
            'sub' => $userId,
            'reason' => $reason,
            'through' => $through,
        ], $now, $nonce);
    }
}
