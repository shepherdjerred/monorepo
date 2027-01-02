<?php

declare(strict_types=1);

namespace Storm\Forum\Job;

use Storm\Forum\Service\SessionsEnded as Message;

/** Tells the account site that a forum user's sessions ended, until it says so or it no longer matters. */
final class SessionsEnded extends \XF\Job\AbstractJob
{
    use RecordedJob;

    private function work(): \XF\Job\JobResult
    {
        $userId = $this->data['user'] ?? null;
        $reason = $this->data['reason'] ?? null;
        $through = $this->data['through'] ?? null;
        $tries = $this->data['tries'] ?? null;
        if (!is_int($userId) || !is_string($reason) || !is_int($through) || !is_int($tries)) {
            throw new \UnexpectedValueException('The job names no forum user, reason or time');
        }
        $next = Message::deliver($userId, $reason, $through, $tries);
        if ($next === null) {
            return $this->complete();
        }
        $this->data['tries'] = $tries + 1;
        $later = $this->resume();
        $later->continueDate = $next;
        return $later;
    }

    public function getStatusMessage(): string
    {
        return 'Storm account sessions';
    }
}
