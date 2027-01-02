<?php

declare(strict_types=1);

namespace Storm\Forum\Job;

use Storm\Forum\Service\AccountSignIn;

/** Tells a member by email that a Storm account now signs in as them. */
final class AccountLinked extends \XF\Job\AbstractJob
{
    use RecordedJob;

    private function work(): \XF\Job\JobResult
    {
        [$subject, $userId] = [$this->data['subject'] ?? null, $this->data['user'] ?? null];
        if (!is_string($subject) || !is_int($userId)) {
            throw new \UnexpectedValueException('The job names no link');
        }
        AccountSignIn::sendNotice($subject, $userId);
        return $this->complete();
    }

    public function getStatusMessage(): string
    {
        return 'Storm account email';
    }
}
