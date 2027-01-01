<?php

declare(strict_types=1);

namespace Storm\Forum\Job;

use Storm\Forum\Service\AccountSignIn;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

/** Tells a member by email that a Storm account now signs in as them. */
final class AccountLinked extends \XF\Job\AbstractJob
{
    /** @param float $maxRunTime */
    public function run($maxRunTime): \XF\Job\JobResult
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Job\JobResult {
            [$subject, $userId] = [$this->data['subject'] ?? null, $this->data['user'] ?? null];
            if (!is_string($subject) || !is_int($userId)) {
                throw new \UnexpectedValueException('The job names no link');
            }
            AccountSignIn::sendNotice($subject, $userId);
            return $this->complete();
        }, __FILE__, __LINE__);
    }

    public function getStatusMessage(): string
    {
        return 'Storm account email';
    }

    public function canCancel(): bool
    {
        return false;
    }

    public function canTriggerByChoice(): bool
    {
        return false;
    }
}
